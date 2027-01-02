# backend/apps/ai/assistant_speech/streaming.py
#
# Dispatch immutable paragraph snapshots alongside authoritative text events.
# Speech tasks are intentionally detached from the text stream so provider work
# cannot delay, mutate, or fail normal assistant text persistence.
# Only content-free, safe status events are yielded for dispatch failures.

from __future__ import annotations

import asyncio
import hashlib
import hmac
import logging
import re
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator

from backend.apps.ai.assistant_speech.projection import (
    project_streaming_speech_segment, voice_speech_source_boundaries,
)
from backend.shared.python_utils.generated_assets.service import _token_secret

DispatchSpeech = Callable[[dict[str, object]], Awaitable[None]]
InvalidateSpeech = Callable[[dict[str, object]], Awaitable[None]]
ReportSpeechStatus = Callable[[dict[str, object]], Awaitable[None]]
FinalizeSpeech = Callable[[dict[str, object]], Awaitable[None]]
SAFE_DISPATCH_ERROR = "Speech is temporarily unavailable."
MAX_AUTOMATIC_PARAGRAPH_LENGTH = 2_000
FAST_CALL_SPOKEN_CHARACTER_LIMIT = 440
logger = logging.getLogger(__name__)


class ImmutableSpeechBoundaryTracker:
    """Detach one stable speech task per cumulative assistant-text boundary."""

    def __init__(
        self,
        *,
        metadata: dict[str, object],
        dispatch_speech: DispatchSpeech,
        invalidate_speech: InvalidateSpeech | None = None,
        report_status: ReportSpeechStatus | None = None,
        finalize_speech: FinalizeSpeech | None = None,
        enabled: bool = True,
        sequence_offset: int = 0,
        fast_call: bool = False,
    ) -> None:
        self._voice_mode = metadata.get("voice_mode") is True
        self._voice_committed_source = ""
        self._voice_character_budget = FAST_CALL_SPOKEN_CHARACTER_LIMIT if fast_call and self._voice_mode else None
        self._metadata = dict(metadata)
        self._dispatch_speech = dispatch_speech
        self._invalidate_speech = invalidate_speech
        self._report_status = report_status
        self._finalize_speech = finalize_speech
        self._enabled = enabled
        self._sequence_offset = sequence_offset
        self._dispatched: dict[int, dict[str, object]] = {}
        self._pending_tasks: list[asyncio.Task[None]] = []
        self._last_scheduled_task: asyncio.Task[None] | None = None
        self._finalization_task: asyncio.Task[None] | None = None
        self._status_utterances = 0

    @property
    def has_response_segments(self) -> bool:
        """Whether real response speech has been scheduled, excluding preludes."""
        return any(sequence >= 0 for sequence in self._dispatched)

    def has_new_boundary(self, content: str) -> bool:
        """Return whether observing this snapshot will dispatch immutable speech."""
        if self._voice_mode:
            return any(project_streaming_speech_segment(raw, voice_mode=True)
                       for _, raw in self._voice_boundaries(content, is_final=False))
        paragraphs = _project_bounded_paragraphs(_complete_paragraphs(content), str(self._metadata.get("language") or "en"))
        for index, (kind, paragraph) in enumerate(paragraphs):
            sequence = index + self._sequence_offset
            segment = self._segment(sequence, paragraph, kind=kind)
            previous = self._dispatched.get(sequence)
            if segment and (not previous or previous["source_hash"] != segment["source_hash"]):
                return True
        return False

    def observe(self, content: str, *, is_final: bool = False) -> None:
        """Schedule only immutable paragraph snapshots without awaiting speech work."""
        if not self._enabled:
            return
        if self._voice_mode:
            self._observe_voice(content, is_final=is_final)
            return
        paragraphs = _complete_paragraphs(content)
        if is_final:
            remainder = _final_paragraph(content, paragraphs)
            if remainder:
                paragraphs.append(remainder)

        bounded_paragraphs = _project_bounded_paragraphs(paragraphs, str(self._metadata.get("language") or "en"))
        for index, (kind, paragraph) in enumerate(bounded_paragraphs):
            sequence = index + self._sequence_offset
            segment = self._segment(sequence, paragraph, kind=kind)
            if not segment:
                continue
            previous = self._dispatched.get(sequence)
            if previous and previous["source_hash"] == segment["source_hash"]:
                continue
            if previous and self._invalidate_speech is not None:
                self._schedule(self._invalidate_speech(previous), sequence)
                segment["replaces_segment_id"] = previous["segment_id"]
            self._dispatched[sequence] = segment
            self._schedule(self._dispatch_speech(segment), sequence)

        if is_final:
            for sequence in tuple(self._dispatched):
                if sequence < len(bounded_paragraphs) + self._sequence_offset:
                    continue
                previous = self._dispatched.pop(sequence)
                if self._invalidate_speech is not None:
                    self._schedule(self._invalidate_speech(previous), sequence)
            if self._finalize_speech is not None and self._finalization_task is None:
                self._finalization_task = asyncio.create_task(self._finalize_after_dispatch())
                self._finalization_task.add_done_callback(
                    lambda completed: _consume_detached_exception(completed, -1, self._report_status)
                )

    def _voice_boundaries(self, content: str, *, is_final: bool) -> list[tuple[int, str]]:
        """Freeze only append-only source spans, never revised already-spoken text."""
        committed = self._voice_committed_source
        if self._voice_character_budget == 0 or not content.startswith(committed):
            return []
        offset = len(committed)
        return [(offset + end, raw) for end, raw in voice_speech_source_boundaries(
            content[offset:], is_final=is_final)]

    def _voice_segments(self, content: str, *, is_final: bool) -> Iterator[tuple[int, dict[str, object]]]:
        for end, raw in self._voice_boundaries(content, is_final=is_final):
            self._voice_committed_source = content[:end]
            projected = project_streaming_speech_segment(raw, voice_mode=True)
            if projected is None:
                continue
            _, text = projected
            if self._voice_character_budget is not None:
                # Match the provider's text accounting, including the clause join.
                # Stop at an immutable boundary instead of cutting a spoken sentence.
                next_budget = self._voice_character_budget - len(text) - 1
                self._voice_character_budget = max(0, next_budget)
                if next_budget < 0:
                    break
            kind = "voice_prose_clause"
            sequence = self._sequence_offset + sum(sequence >= 0 for sequence in self._dispatched)
            segment = self._segment(sequence, text, kind=kind)
            self._dispatched[sequence] = segment
            yield sequence, segment

    async def enqueue_call_opening(self, content: str, *, is_final: bool = False) -> None:
        """Hand already-vetted text to its live track in the current task."""
        for _, segment in self._voice_segments(content, is_final=is_final):
            await self._dispatch_speech(segment)

    def _observe_voice(self, content: str, *, is_final: bool) -> None:
        for sequence, segment in self._voice_segments(content, is_final=is_final):
            self._schedule(self._dispatch_speech(segment), sequence)
        if is_final and self._finalize_speech is not None and self._finalization_task is None:
            self._finalization_task = asyncio.create_task(self._finalize_after_dispatch())
            self._finalization_task.add_done_callback(
                lambda completed: _consume_detached_exception(completed, -1, self._report_status)
            )

    def dispatch_projected_segment(self, *, sequence: int, kind: str, speakable_text: str) -> None:
        """Schedule one deterministic non-prose segment without blocking text."""
        if not self._enabled:
            return
        if self._voice_mode and kind in {"code_summary", "table_summary", "embed_summary"}:
            return
        segment = self._segment(sequence, speakable_text, kind=kind)
        if not segment:
            return
        self._dispatched[sequence] = segment
        self._schedule(self._dispatch_speech(segment), sequence)

    def dispatch_status_utterance(self, text: str) -> None:
        """Speak a call status line in order with the answer, outside its transcript.

        Status lines are never recorded as response segments, so sequence numbers,
        sealed membership and heard boundaries of the written answer stay intact.
        """
        if not self._enabled or not self._voice_mode or not text.strip():
            return
        from backend.apps.ai.assistant_speech.voice_status import voice_status_segment

        segment = voice_status_segment(self._metadata, text, self._status_utterances)
        self._status_utterances += 1
        self._schedule(self._dispatch_speech(segment), int(segment["sequence"]))

    def _segment(self, sequence: int, text: str, *, kind: str | None = None) -> dict[str, object]:
        if kind is None:
            projected = project_streaming_speech_segment(text, str(self._metadata.get("language") or "en"))
            if projected is None:
                return {}
            kind, speakable_text = projected
        else:
            speakable_text = text.strip()
            if not speakable_text:
                return {}
        source_hash = _speech_source_identity(speakable_text)
        source_version = int(self._metadata["source_version"])
        chat_id = str(self._metadata["chat_id"])
        assistant_message_id = str(self._metadata["assistant_message_id"])
        identity = f"{chat_id}:{assistant_message_id}:{source_version}:{sequence}:{source_hash}"
        if self._voice_mode:
            identity += f":voice-call:{self._metadata.get('voice_call_id') or 'voice'}"
        segment_id = hashlib.sha256(identity.encode("utf-8")).hexdigest()
        return {
            **self._metadata,
            "segment_id": segment_id,
            "sequence": sequence,
            "kind": kind,
            "playback_class": "passive_prelude" if kind in {"app_use_announcement", "waiting_confirmation"} else "replayable_response_track",
            "source_hash": source_hash,
            "speakable_text": speakable_text,
        }

    def _schedule(self, coroutine: Awaitable[None], sequence: int) -> None:
        previous = self._last_scheduled_task

        async def run_in_order() -> None:
            if previous is not None:
                try:
                    await previous
                except Exception:
                    pass
            await coroutine

        task = asyncio.create_task(run_in_order())
        self._last_scheduled_task = task
        self._pending_tasks.append(task)
        task.add_done_callback(lambda completed: _consume_detached_exception(completed, sequence, self._report_status))

    async def _finalize_after_dispatch(self) -> None:
        handoffs = await asyncio.gather(*tuple(self._pending_tasks), return_exceptions=True)
        await self._finalize_speech({
            **self._metadata,
            "handoff_failed": any(isinstance(result, BaseException) for result in handoffs),
            "segment_ids": [segment["segment_id"] for segment in self._dispatched.values()],
            "segments": [
                {field: segment[field] for field in ("segment_id", "sequence", "kind", "source_version")}
                for segment in sorted(self._dispatched.values(), key=lambda item: item["sequence"])
                if segment["kind"] == "voice_prose_clause"
            ],
        })

    async def wait_for_handoff(self) -> None:
        """Finish durable queue handoffs before the owning Celery event loop closes."""
        tasks: tuple[asyncio.Task[None], ...]
        if self._finalization_task is not None:
            tasks = (self._finalization_task,)
        else:
            tasks = tuple(self._pending_tasks)
        if tasks:
            # Dispatch/status failures are reported by each task callback and must
            # not turn a successful text response into a failed chat request.
            await asyncio.gather(*tasks, return_exceptions=True)


def _consume_detached_exception(
    task: asyncio.Task[None],
    sequence: int,
    report_status: ReportSpeechStatus | None,
) -> None:
    """Retrieve detached speech failures so they cannot affect text streaming."""
    try:
        task.result()
    except Exception:
        # Do not include the exception: dependencies can include transient text
        # in their errors, and this work must never alter the text stream.
        logger.warning("Detached assistant speech dispatch failed")
        if report_status is not None:
            follow_up = asyncio.create_task(report_status(_error_status(sequence)))
            follow_up.add_done_callback(lambda completed: _consume_status_exception(completed))


def _consume_status_exception(task: asyncio.Task[None]) -> None:
    try:
        task.result()
    except Exception:
        logger.warning("Assistant speech status delivery failed")


def _speech_source_identity(speakable_text: str) -> str:
    """Return a server-secret identity for transient source text."""
    return hmac.new(_token_secret(), speakable_text.encode("utf-8"), hashlib.sha256).hexdigest()


async def stream_text_with_speech_dispatch(
    text_events: AsyncIterator[dict[str, object]],
    *,
    dispatch_speech: DispatchSpeech,
) -> AsyncIterator[dict[str, object]]:
    """Yield text unchanged while independently dispatching completed paragraphs."""
    dispatched_count = 0
    tasks: list[tuple[int, asyncio.Task[None]]] = []

    async for event in text_events:
        content = event.get("content")
        if isinstance(content, str):
            complete_paragraphs = _complete_paragraphs(content)
            for paragraph in complete_paragraphs[dispatched_count:]:
                sequence = dispatched_count
                dispatched_count += 1
                segment = _segment(sequence, paragraph)
                if segment:
                    tasks.append((sequence, asyncio.create_task(dispatch_speech(segment))))

            if event.get("type") == "final":
                # A final single paragraph has no earlier boundary to freeze. Once
                # boundaries exist, leave the trailing mutable snapshot to the
                # stream integration that owns final message revision semantics.
                remaining = _final_paragraph(content, complete_paragraphs)
                if remaining and not complete_paragraphs:
                    sequence = dispatched_count
                    dispatched_count += 1
                    segment = _segment(sequence, remaining)
                    if segment:
                        tasks.append((sequence, asyncio.create_task(dispatch_speech(segment))))
                async for status in _completed_statuses(tasks, wait=True):
                    yield status
                tasks.clear()
            else:
                async for status in _completed_statuses(tasks, wait=False):
                    yield status

        yield event


def _speech_blocks(content: str) -> tuple[list[str], str]:
    """Keep fences atomic and hold unfinished prose/fences until immutable."""
    blocks: list[str] = []
    cursor = 0
    for match in re.finditer(r"```[\s\S]*?```|\n\n+", content):
        prefix = content[cursor:match.start()]
        if "```" in prefix:  # A still-open fence can contain blank lines.
            break
        if prefix.strip():
            blocks.append(prefix.strip())
        if match.group().startswith("```"):
            blocks.append(match.group())
        cursor = match.end()
    return blocks, content[cursor:].strip()


def _complete_paragraphs(content: str) -> list[str]:
    return _speech_blocks(content)[0]


def _final_paragraph(content: str, complete_paragraphs: list[str]) -> str:
    return _speech_blocks(content)[1]


def _split_automatic_paragraph(paragraph: str) -> list[str]:
    """Prefer sentences, then whitespace, and hard-split only an oversized token."""
    if len(paragraph) <= MAX_AUTOMATIC_PARAGRAPH_LENGTH:
        return [paragraph]
    chunks: list[str] = []
    remainder = paragraph
    while len(remainder) > MAX_AUTOMATIC_PARAGRAPH_LENGTH:
        sentences = list(re.finditer(r'''[.!?。！？]["'”’)\]]*(?:\s+|$)''', remainder[:MAX_AUTOMATIC_PARAGRAPH_LENGTH + 1]))
        boundary = sentences[-1].start() + len(sentences[-1].group().rstrip()) if sentences else 0
        if boundary <= 0 or boundary > MAX_AUTOMATIC_PARAGRAPH_LENGTH:
            boundary = remainder.rfind(" ", 0, MAX_AUTOMATIC_PARAGRAPH_LENGTH + 1)
        if boundary <= 0:
            boundary = MAX_AUTOMATIC_PARAGRAPH_LENGTH
        chunks.append(remainder[:boundary].strip())
        remainder = remainder[boundary:].lstrip()
    if remainder:
        chunks.append(remainder)
    return chunks


def _project_bounded_paragraphs(paragraphs: list[str], language: str = "en") -> list[tuple[str, str]]:
    """Project paragraphs and collapse repeated non-prose announcements."""
    projected_segments: list[tuple[str, str]] = []
    semantic_summaries: set[tuple[str, str]] = set()
    for paragraph in paragraphs:
        projected = project_streaming_speech_segment(paragraph, language)
        if projected is None:
            continue
        kind, speakable_text = projected
        identity = (kind, speakable_text)
        if kind == "embed_summary":
            if identity in semantic_summaries:
                continue
            semantic_summaries.add(identity)
        for chunk in _split_automatic_paragraph(speakable_text):
            projected_segments.append((kind, chunk))
    return projected_segments


def _segment(sequence: int, text: str) -> dict[str, object]:
    projected = project_streaming_speech_segment(text)
    if projected is None:
        return {}
    kind, speakable_text = projected
    return {"sequence": sequence, "kind": kind, "speakable_text": speakable_text}


async def _completed_statuses(
    tasks: list[tuple[int, asyncio.Task[None]]],
    *,
    wait: bool,
) -> AsyncIterator[dict[str, object]]:
    remaining: list[tuple[int, asyncio.Task[None]]] = []
    for sequence, task in tasks:
        if wait:
            try:
                await task
            except Exception:
                yield _error_status(sequence)
        elif task.done():
            try:
                task.result()
            except Exception:
                yield _error_status(sequence)
        else:
            remaining.append((sequence, task))
    tasks[:] = remaining


def _error_status(sequence: int) -> dict[str, object]:
    return {
        "type": "assistant_speech_status",
        "status": "error",
        "sequence": sequence,
        "error": SAFE_DISPATCH_ERROR,
    }
