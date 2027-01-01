"""One transient, incremental speech owner for a canonical assistant turn.

Only released immutable prose enters its bounded in-memory queue. Dependencies
are injected; provider work and delivery never run on the text-yield path.
No text mailbox, generated audio file or asset is created by this module.
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import logging
import re
from collections.abc import Awaitable, Callable, Mapping
from time import monotonic
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from backend.apps.ai.assistant_speech.projection import VOICE_DELIVERY_CUES
from backend.shared.python_utils import turn_timeline
from backend.shared.python_utils.assistant_speech_audio import LIVE_PCM_BYTES_PER_MS, LIVE_PCM_MIME_TYPE
from backend.shared.python_utils.fast_voice_settings import fast_voice_model

if TYPE_CHECKING:
    from backend.apps.audio.assistant_speech.call_credit import CallSpeechCredit
    from backend.shared.providers.elevenlabs.call_realtime import ElevenLabsCallSocket

MAX_TURN_CHARACTERS = 10_000
MAX_TURN_AUDIO_BYTES = 16 * 1024 * 1024
MAX_TURN_SECONDS = 600
MAX_TURN_PCM_BYTES = MAX_TURN_SECONDS * 1000 * LIVE_PCM_BYTES_PER_MS
MAX_PENDING_SPANS = 64
AUTHORITY_INTERVAL_SECONDS = 0.5
PUBLISH_TIMEOUT_SECONDS = 1.0
# Checks run ahead of their audio spans. Give the classifier time to return its
# verdict under load while keeping unchecked or unavailable speech fail-closed.
AUDIO_CHUNK_BYTES = 32 * 1024
MAX_WORD_STARTS_PER_EVENT = 512
# mp3_44100_128 is constant-bitrate: 16 bytes per millisecond.
MP3_BYTES_PER_MS = 16
SAFE_ERROR = "Speech is temporarily unavailable."
# Delivery tags ("[curious]") steer the provider's voice but are never shown in
# the written answer, so word highlighting must not count them as words.
_DELIVERY_CUE_TAG = re.compile(r"\[(?:" + "|".join(map(re.escape, VOICE_DELIVERY_CUES)) + r")\]")
logger = logging.getLogger(__name__)

# Diagnostic values are fixed categories, never exception bodies or provider text.
_PROVIDER_FAILURE_CODES = frozenset({
    "audio_limit", "cancelled", "concurrent_receive", "credentials_unavailable",
    "handshake_failed", "input_limit", "invalid_alignment", "invalid_audio",
    "invalid_configuration", "invalid_event", "invalid_input", "invalid_state",
    "keepalive_failed", "provider_error", "receive_timeout", "send_failed",
    "session_timeout", "transport_failed", "truncated_stream", "unexpected_final",
    "quota_exceeded", "all_providers_failed",
})
_SPEECH_FAILURE_CODES = {
    "Speech safeguard denied": "safeguard_denied",
    "Speech audio bound exceeded": "audio_limit",
    "Speech provider did not complete": "incomplete_stream",
    "Speech delivery unavailable": "publication_failed",
    "Speech clause registration unavailable": "registration_failed",
    "Speech track lease unavailable": "lease_unavailable",
    "Speech track lease renewal unavailable": "lease_renewal_failed",
}


def _failure_diagnostic(error: BaseException) -> tuple[str, str]:
    """Allowlist classifications; even an unexpected provider code stays private."""
    if isinstance(error, asyncio.CancelledError):
        return "cancelled", "none"
    if isinstance(error, TimeoutError):
        return "timeout", "none"
    provider_code = getattr(error, "code", None)
    if isinstance(provider_code, str):
        return "provider", provider_code if provider_code in _PROVIDER_FAILURE_CODES else "unknown"
    if isinstance(error, RealtimeTurnUnavailable):
        return "speech", _SPEECH_FAILURE_CODES.get(str(error), "unavailable")
    if isinstance(error, PermissionError):
        return "authority", "denied"
    return "unexpected", "none"


class RealtimeTurnUnavailable(RuntimeError):
    """A content-free terminal delivery failure; paid input is never retried."""


class RealtimeSpeechTurn:
    """A single writer and reader share exactly one provider WebSocket.

    ``enqueue`` performs bounded handoff only. ``finish_input`` schedules EOS;
    ``wait`` belongs after canonical persistence/final output, never before it.
    Missing provider alignment deliberately produces no claimed heard positions.
    """

    def __init__(self, *, context: Mapping[str, object], provider_factory: Callable[[], Any],
                 prepare: Callable[[], Awaitable[int]], ensure_active: Callable[[], Awaitable[None]],
                 credit_check: Callable[[int], Awaitable[None]],
                 publish_event: Callable[[str, dict[str, object]], Awaitable[object]],
                 finalize: Callable[[bool, int], Awaitable[None]],
                 max_seconds: float = MAX_TURN_SECONDS,
                 on_first_audio: Callable[[], Awaitable[None]] | None = None,
                 admit_live_playback: Callable[[], Awaitable[None]] | None = None,
                 verify_live_call: Callable[[], Awaitable[None]] | None = None, raw_pcm: bool = False) -> None:
        self.context = dict(context)
        self.track_id = str(context["segment_id"])
        self._provider_factory, self._prepare = provider_factory, prepare
        self._ensure_active, self._credit_check = ensure_active, credit_check
        self._publish, self._finalize = publish_event, finalize
        self._queue: asyncio.Queue[tuple[str, bool, asyncio.Future[bool] | None] | None] = asyncio.Queue(MAX_PENDING_SPANS + 1)
        self._admit_live_playback = admit_live_playback
        self._verify_live_call = verify_live_call
        self._live_admission: asyncio.Task[None] | None = None
        self._prepare_task: asyncio.Task[int] | None = None
        self._credit_checks: list[asyncio.Task[None]] = []
        self._first_released = False
        # Sound may have been made ahead; nothing is sent on before the first clause was handed over here.
        self._first_text_passed = asyncio.Event()
        self._first_audio_task: asyncio.Task[None] | None = None
        self._task: asyncio.Task[None] | None = None
        self._provider: Any = None
        self._input_finished = False
        self._closed = False
        self._queued_characters = 0
        self._seen: set[str] = set()
        self._unregistered_clauses: set[str] = set()
        self._chunk_index = self._audio_bytes = 0
        self._mime_type = LIVE_PCM_MIME_TYPE if raw_pcm else "audio/mpeg"
        self._audio_limit = MAX_TURN_PCM_BYTES if raw_pcm else MAX_TURN_AUDIO_BYTES
        self._audio_bytes_per_ms = LIVE_PCM_BYTES_PER_MS if raw_pcm else MP3_BYTES_PER_MS
        self._audio_started = False
        self._attempt_id = str(uuid4())
        self._max_seconds = max_seconds
        self._started = monotonic()
        self._execution_version = 1
        self.failed = False
        self.is_mock = False
        self._on_first_audio = on_first_audio
        self._finalized = False
        self._cancelled_for_timeout = False
        self._open_task: asyncio.Task[None] | None = None
        self._authority_checked_at: float | None = None
        # Display-only word progress: exact submitted text, a cursor matching
        # provider alignment characters into it, and the running timeline.
        self._spoken_source = ""
        self._hidden_spans: list[tuple[int, int]] = []
        self._event_audio_bytes = 0
        self._alignment_cursor = 0
        self._alignment_words = 0
        self._alignment_timeline_ms: float | None = None

    def prewarm(self) -> None:
        """Open the provider transport before the first released span.

        Only the connection is opened: no text, credits or track state are
        involved until ``enqueue``. An unused transport closes on cancel/wait.
        """
        if self._provider is not None or self._closed:
            return
        self._provider = self._provider_factory()
        self._open_task = asyncio.create_task(self._open_provider(self._provider))
        self._open_task.add_done_callback(lambda task: task.cancelled() or task.exception())

    def reusable_prewarm(self) -> bool:
        """A failed speculative connection should not replace a fresh attempt."""
        task = self._open_task
        return (not self._closed and task is not None
                and (not task.done() or (not task.cancelled() and task.exception() is None)))

    def uses(self, provider: Any) -> bool:
        """True while this turn owns the given provider session."""
        return self._provider is provider

    def has_queued_speech(self) -> bool:
        """The owner has accepted at least one authorised text span."""
        return bool(self._seen)

    async def _open_provider(self, provider: Any) -> None:
        turn_timeline.mark("voice_tts_connect_start")
        await provider.open()
        turn_timeline.mark("voice_tts_connected")
        name = getattr(provider, "provider_name", None)
        if name in ("assemblyai", "elevenlabs"):
            turn_timeline.mark(f"voice_tts_provider_{name}")

    async def _close_unused_prewarm(self) -> None:
        if self._task is not None or self._provider is None:
            return
        if self._open_task is not None:
            self._open_task.cancel()
            await asyncio.gather(self._open_task, return_exceptions=True)
        provider, self._provider = self._provider, None
        try:
            await provider.cancel()
        except Exception:
            logger.warning("Realtime speech prewarmed transport cleanup failed")

    def _sync_prepare(self) -> bool:
        """Adopt the durable claim once its background write finished (raises on failure)."""
        task = self._prepare_task
        if task is None or not task.done():
            return False
        self._execution_version = task.result()
        return True

    def _start_prepare(self) -> None:
        """Start the durable claim once; its failure is surfaced at first-audio release."""
        if self._prepare_task is not None:
            return
        if self._admit_live_playback is not None:
            self._live_admission = asyncio.create_task(self._admit_live_playback())

        async def persist() -> int:
            turn_timeline.mark("voice_tts_claim_start")
            if self._live_admission is not None:
                await asyncio.shield(self._live_admission)
            version = await self._prepare()
            turn_timeline.mark("voice_tts_claim_done")
            return version

        self._prepare_task = asyncio.create_task(persist())
        self._prepare_task.add_done_callback(lambda task: task.cancelled() or task.exception())

    async def _run_first_audio_hook(self) -> None:
        if self._on_first_audio is None:
            return
        try:
            await self._on_first_audio()
        except Exception:
            logger.warning("Realtime speech waiting-speech stop failed", exc_info=True)

    async def _await_first_release(self) -> None:
        """First audio requires credit headroom and exclusive playback authority."""
        if self._first_released:
            return
        await self._credit_checks[0]
        assert self._prepare_task is not None
        if self._live_admission is not None:
            await asyncio.shield(self._live_admission)
        else:
            self._execution_version = await self._prepare_task
        self._first_released = True

    async def _ensure_recently_active(self) -> None:
        """Authority check for hot paths; the watcher re-checks every interval.

        Fast playback checks the call while its durable record is pending.
        """
        now = monotonic()
        if self._authority_checked_at is not None and now - self._authority_checked_at < AUTHORITY_INTERVAL_SECONDS:
            return
        if self._live_admission is not None and not self._audio_started and self._verify_live_call is not None:
            await self._verify_live_call()
        elif self._sync_prepare():
            await self._ensure_active()
        elif self._verify_live_call is not None:
            await self._verify_live_call()
        else:
            return
        self._authority_checked_at = monotonic()

    async def prepare(self) -> None:
        """Start the durable claim early without waiting for it."""
        self._start_prepare()

    def claim_early(self) -> None:
        """Claim the track once it is the turn's final track, before any text.

        The claim needs no text and sends nothing to the provider; paid input
        still waits for each clause's registration and credit check. Starting it
        while the model is still thinking keeps the claim's store round trips
        off the path to first audio. An unused claim is released by ``wait``.
        """
        if self._closed or self._input_finished:
            return
        self._start_prepare()

    async def _release_unused_claim(self) -> None:
        """Finish a claim no provider work used, so the track is not left generating."""
        if self._prepare_task is None or self._finalized:
            return
        outcome = (await asyncio.gather(asyncio.shield(self._prepare_task), return_exceptions=True))[0]
        if isinstance(outcome, BaseException) or self._finalized:
            return
        self._finalized = True
        try:
            await self._finalize(False, 0)
        except Exception:
            logger.warning("Realtime speech unstarted claim cleanup unavailable")

    async def enqueue(
        self, segment: Mapping[str, object], *, register: Callable[[], Awaitable[None]] | None = None,
    ) -> None:
        """Check one immutable span while its registration runs; send only after it lands."""
        if self._closed or self._input_finished:
            raise RealtimeTurnUnavailable("Speech turn is closed")
        identity = str(segment["segment_id"])
        if identity in self._seen:
            if register is not None and identity in self._unregistered_clauses:
                # The canonical text publisher can register the exact early
                # clause after it was already accepted by this live owner.
                self._unregistered_clauses.remove(identity)
                registered = False
                try:
                    await register()
                    registered = True
                finally:
                    if not registered:
                        self._unregistered_clauses.add(identity)
            return
        text = str(segment["speakable_text"])
        # Preserve exact submitted characters; the space separates independently
        # projected clauses and is included in credit accounting.
        submitted = text + " "
        if (not text or len(self._seen) >= 1024
                or self._queued_characters + len(submitted) > MAX_TURN_CHARACTERS
                or self._queue.qsize() >= MAX_PENDING_SPANS):
            await self.cancel()
            raise RealtimeTurnUnavailable("Speech input bound exceeded")
        if not self._seen:
            turn_timeline.mark("voice_tts_first_enqueued")
        self._seen.add(identity)
        if register is None and segment.get("kind") == "voice_prose_clause":
            self._unregistered_clauses.add(identity)
        self._queued_characters += len(submitted)
        # Status lines (acknowledgements, recaps) are spoken but are not part of
        # the written answer, so they never advance its word highlighting.
        hidden = segment.get("kind") == "voice_status"
        credit = asyncio.create_task(self._credit_check(self._queued_characters))
        credit.add_done_callback(lambda done: done.cancelled() or done.exception())
        self._credit_checks.append(credit)
        self._start_prepare()
        registered = asyncio.get_running_loop().create_future() if register is not None else None
        self._queue.put_nowait((submitted, hidden, registered))
        if self._task is None:
            self._task = asyncio.create_task(self._run())
        if register is not None and registered is not None:
            succeeded = False
            first = len(self._seen) == 1
            try:
                await register()
                succeeded = True
            finally:
                if first:
                    turn_timeline.mark("voice_tts_first_registration_done")
                registered.set_result(succeeded)

    def finish_input(self) -> None:
        """Append EOS after all handoffs without waiting for audio drain."""
        if self._input_finished or self._closed:
            return
        self._input_finished = True
        # One extra reserved queue slot guarantees EOS never waits on paid work.
        self._queue.put_nowait(None)

    async def finish_registration(self) -> bool:
        """Let the async speech lease join before the durable manifest is sealed."""
        if self._live_admission is not None and self._prepare_task is not None:
            outcome = (await asyncio.gather(asyncio.shield(self._prepare_task), return_exceptions=True))[0]
            return not isinstance(outcome, BaseException)
        return True

    async def _emit(self, phase: str, audio: bytes | None = None,
                    word_starts: list[list[int]] | None = None) -> None:
        payload = {**self.context, "execution_version": self._execution_version,
                   "attempt_id": self._attempt_id, "phase": phase,
                   "chunk_index": self._chunk_index, "mime_type": self._mime_type}
        owner = payload.pop("user_id_hash")
        if audio is not None:
            payload["audio_data"] = base64.b64encode(audio).decode("ascii")
        if word_starts is not None:
            payload["word_starts"] = word_starts
        envelope = {"type": "assistant_speech_audio", "chat_id": payload["chat_id"],
                    "message_id": payload["message_id"], "user_id_hash": owner, "payload": payload}
        try:
            result = await asyncio.wait_for(
                self._publish(f"chat_stream::{payload['chat_id']}", envelope), PUBLISH_TIMEOUT_SECONDS,
            )
            if result is False:
                raise RealtimeTurnUnavailable("Speech delivery unavailable")
        except asyncio.CancelledError:
            raise
        except Exception:
            raise RealtimeTurnUnavailable("Speech delivery unavailable") from None

    async def _write(self) -> None:
        index = 0
        while True:
            item = await self._queue.get()
            if item is None:
                await self._provider.finish_input()
                self._first_text_passed.set()
                return
            text, hidden, registered = item
            if registered is not None and self._live_admission is None:
                # Registration also orders the browser's status before any audio.
                # The existing track claim fences a retry from further paid input.
                assert self._prepare_task is not None
                await asyncio.shield(self._prepare_task)
                if not await asyncio.shield(registered):
                    raise RealtimeTurnUnavailable("Speech clause registration unavailable")
            if index == 0:
                turn_timeline.mark("voice_tts_first_registered")
            await self._ensure_recently_active()
            if index == 0:
                turn_timeline.mark("voice_tts_first_authority_checked")
            if index == 0 and self._live_admission is not None:
                await self._await_first_release()
            elif index > 0:
                await self._credit_checks[index]
            if index == 0:
                turn_timeline.mark("voice_tts_first_text")
            elif index == 1:
                # After a call opening, the second clause is the main answer's first.
                turn_timeline.mark("voice_tts_second_text")
            index += 1
            await self._provider.append_text(text)
            offset = len(self._spoken_source)
            if hidden:
                self._hidden_spans.append((offset, offset + len(text)))
            else:
                self._hidden_spans.extend(
                    (offset + match.start(), offset + match.end()) for match in _DELIVERY_CUE_TAG.finditer(text)
                )
            self._spoken_source += text
            self._first_text_passed.set()
            await self._provider.flush()
            if index == 1:
                turn_timeline.mark("voice_tts_first_flush")

    async def _read(self) -> None:
        completed = False
        async for event in self._provider.audio_events():
            await self._first_text_passed.wait()
            if event.audio_bytes and not self._audio_started:
                pcm_at = getattr(event, "first_pcm_at_ms", None)
                if pcm_at is not None:
                    turn_timeline.mark("voice_tts_first_provider_pcm", pcm_at)
                turn_timeline.mark("voice_tts_first_byte")
            await self._ensure_recently_active()
            await self._await_first_release()
            self._event_audio_bytes = len(event.audio_bytes or b"")
            if event.audio_bytes:
                audio = event.audio_bytes
                if (not isinstance(audio, bytes) or self._audio_bytes + len(audio) > self._audio_limit
                        or (self._mime_type == LIVE_PCM_MIME_TYPE and len(audio) % 2)):
                    raise RealtimeTurnUnavailable("Speech audio bound exceeded")
                if not self._audio_started:
                    turn_timeline.mark("voice_tts_first_publish")
                    await self._emit("start")
                    self._audio_started = True
                self._audio_bytes += len(audio)
                for offset in range(0, len(audio), AUDIO_CHUNK_BYTES):
                    await self._emit("chunk", audio[offset:offset + AUDIO_CHUNK_BYTES])
                    self._chunk_index += 1
                if self._first_audio_task is None:
                    self._first_audio_task = asyncio.create_task(self._run_first_audio_hook())
            # Heard boundaries never use alignment. Word starts below are a
            # display-only estimate for highlighting spoken text.
            word_starts = self._word_starts(getattr(event, "alignment", None))
            if word_starts and self._audio_started:
                await self._emit("words", word_starts=word_starts)
            if event.final:
                completed = True
                break
        if not completed or not self._input_finished or not self._audio_bytes:
            raise RealtimeTurnUnavailable("Speech provider did not complete")
        # The turn is only complete once its background writes landed.
        if self._first_audio_task is not None:
            await self._first_audio_task
        if not await self.finish_registration():
            raise RealtimeTurnUnavailable("Speech track lease unavailable")
        await self._ensure_active()
        await self._emit("end")

    def _word_starts(self, alignment: Any) -> list[list[int]]:
        """Map one provider alignment event onto [word_index, start_ms] pairs.

        Real Eleven v4 events restart at 0 ms and can omit leading characters,
        so start times accumulate per event from the first aligned audio offset
        and characters are matched forward into the exact submitted text.
        """
        if alignment is None:
            return []
        chars, starts = alignment.chars, alignment.char_start_times_ms
        ends = [start + duration for start, duration in zip(starts, alignment.char_durations_ms)]
        # "turn" times already count from the turn's first audio; other events restart at 0.
        absolute = getattr(alignment, "timebase", "") == "turn"
        if self._alignment_timeline_ms is None:
            self._alignment_timeline_ms = (self._audio_bytes - self._event_audio_bytes) / self._audio_bytes_per_ms
        base = 0 if absolute else self._alignment_timeline_ms
        source, cursor, rows = self._spoken_source, self._alignment_cursor, []
        for char, start in zip(chars, starts):
            position = source.find(char, cursor, cursor + 64)
            if position < 0:
                continue
            for index in range(cursor, position + len(char)):
                if any(begin <= index < end for begin, end in self._hidden_spans):
                    continue
                if not source[index].isspace() and (index == 0 or source[index - 1].isspace()):
                    if index == position and len(rows) < MAX_WORD_STARTS_PER_EVENT:
                        rows.append([self._alignment_words, int(base + start)])
                    self._alignment_words = min(self._alignment_words + 1, 65_535)
            cursor = position + len(char)
        self._alignment_cursor = cursor
        if not absolute:
            self._alignment_timeline_ms += max(ends, default=0)
        return rows

    async def _watch_authority(self) -> None:
        while True:
            await self._ensure_recently_active()
            await asyncio.sleep(AUTHORITY_INTERVAL_SECONDS)

    async def _run(self) -> None:
        success = False
        children: list[asyncio.Task[Any]] = []
        stage = "authority"
        try:
            async with asyncio.timeout(self._max_seconds):
                stage = "provider_setup"
                if self._provider is None:
                    self._provider = self._provider_factory()
                    self._open_task = asyncio.create_task(self._open_provider(self._provider))
                authority = asyncio.create_task(self._watch_authority())
                opening = self._open_task
                children = [opening, authority]
                stage = "opening"
                done, _ = await asyncio.wait(children, return_when=asyncio.FIRST_COMPLETED)
                for child in done:
                    stage = "authority" if child is authority else "opening"
                    child.result()
                await opening
                writer = asyncio.create_task(self._write())
                reader = asyncio.create_task(self._read())
                children.extend([writer, reader])
                # Authority is intentionally infinite. Any child failure stops
                # paid work immediately; successful writer waits for the reader.
                pending = {writer, reader, authority}
                stages = {writer: "writing", reader: "reading", authority: "authority"}
                while reader in pending or writer in pending:
                    stage = "streaming"
                    done, pending = await asyncio.wait(pending, return_when=asyncio.FIRST_COMPLETED)
                    for child in done:
                        stage = stages[child]
                        child.result()
                success = True
        except (Exception, asyncio.CancelledError) as error:
            self.failed = True
            cause, code = _failure_diagnostic(error)
            if cause == "cancelled" and self._cancelled_for_timeout:
                cause = "timeout"
            # Track identity is a server-issued hash; no chat/user text, settings,
            # URLs, raw provider event shape or exception messages enter logs.
            track = self.track_id if len(self.track_id) == 64 and all(
                char in "0123456789abcdef" for char in self.track_id) else "unavailable"
            logger.log(logging.INFO if cause == "cancelled" else logging.WARNING,
                       "Realtime speech terminated track=%s stage=%s cause=%s code=%s "
                       "audio_started=%s chunks=%d input_finished=%s",
                       track, stage, cause, code, self._audio_started,
                       self._chunk_index, self._input_finished)
            if self._live_admission is None or self._first_released:
                try:
                    await self._emit("error")
                except RealtimeTurnUnavailable:
                    pass
        finally:
            self._closed = True
            for child in children:
                child.cancel()
            if children:
                await asyncio.gather(*children, return_exceptions=True)
            if self._provider is not None:
                try:
                    await self._provider.cancel()
                except Exception:
                    logger.warning("Realtime speech transport cleanup failed")
            while not self._queue.empty():
                self._queue.get_nowait()
            for pending_task in (*self._credit_checks, self._first_audio_task):
                if pending_task is not None and not pending_task.done():
                    pending_task.cancel()
            prepared = False
            if self._prepare_task is not None:
                outcome = (await asyncio.gather(self._prepare_task, return_exceptions=True))[0]
                prepared = not isinstance(outcome, BaseException)
                if not prepared:
                    self.failed = True
                    success = False
                    logger.warning("Realtime speech background writes failed: %s", type(outcome).__name__)
                else:
                    self._execution_version = outcome
            try:
                submitted = int(self._provider.submitted_characters) if success and self._provider else 0
                if not prepared:
                    return
                self._finalized = True
                await self._finalize(success, submitted)
            except Exception:
                # Safe metadata only; durable ready rows retain billing-sweep
                # recovery if the billing queue handoff alone failed.
                self.failed = True
                logger.warning("Realtime speech completion metadata unavailable")

    async def cancel(self, *, timed_out: bool = False) -> None:
        """Stop the provider without draining or granting completion/heard state."""
        was_closed = self._closed
        self._closed = True
        self._cancelled_for_timeout = self._cancelled_for_timeout or timed_out
        if self._task is not None:
            if not was_closed:
                self._task.cancel()
            # Another stop or an expiring waiter must not cancel the durable
            # finalizer while it decides whether to settle the credit hold.
            await asyncio.gather(asyncio.shield(self._task), return_exceptions=True)
        else:
            # Registration may succeed before a later semantic handoff fails, and
            # an early claim may land before any text. Release the durable claim
            # even though no provider was opened.
            await self._release_unused_claim()
        await self._close_unused_prewarm()

    async def wait(self) -> None:
        """Keep the request loop alive only after canonical final work finished."""
        if self._task is None:
            # A response with no speakable prose never used its prewarmed transport
            # or its early claim.
            await self._close_unused_prewarm()
            await self._release_unused_claim()
        if self._task is not None:
            remaining = max(0.01, self._max_seconds - (monotonic() - self._started))
            try:
                await asyncio.wait_for(asyncio.shield(self._task), remaining)
            except TimeoutError:
                await self.cancel(timed_out=True)
            except asyncio.CancelledError:
                await self.cancel()
                raise


def create_realtime_call_provider(profile: Any, language: str, secrets_manager: Any,
                                  call_socket: ElevenLabsCallSocket | None = None, *, raw_pcm: bool = False) -> Any:
    """Create the configured live-call provider with the same bounds for warm and cold turns."""
    from backend.apps.audio.assistant_speech.speech_providers import create_call_speech_session

    return create_call_speech_session(
        profile=profile, language=language, secrets_manager=secrets_manager,
        max_session_seconds=MAX_TURN_SECONDS, max_input_characters=MAX_TURN_CHARACTERS,
        max_audio_bytes=MAX_TURN_PCM_BYTES if raw_pcm else MAX_TURN_AUDIO_BYTES,
        call_socket=call_socket, raw_pcm=raw_pcm,
    )


def create_realtime_speech_turn(*, metadata: Mapping[str, object], user_id: str,
                                voice_profile: Mapping[str, object], directus: Any,
                                cache: Any, secrets_manager: Any,
                                live_mock_context: Mapping[str, object] | None = None,
                                on_first_audio: Callable[[], Awaitable[None]] | None = None,
                                admit_before_store: bool = False,
                                call_socket: ElevenLabsCallSocket | None = None,
                                prepared_provider: Any = None,
                                call_credit: CallSpeechCredit | None = None,
                                publish_call_event: Callable[[dict[str, Any]], Awaitable[None]] | None = None,
                                raw_pcm: bool = False,
                                ) -> RealtimeSpeechTurn:
    """Bind the in-request owner to the existing audio authority and ledger."""
    from datetime import datetime, timedelta, timezone
    from backend.apps.audio.assistant_speech.persistence import (
        LEASE_TTL_SECONDS, claim_speech_segment_execution, create_manifest_and_segments,
        finalize_speech_segment_execution, get_speech_segment,
    )
    from backend.apps.audio.assistant_speech.voice_profiles import resolve_assistant_voice_profile
    from backend.shared.python_utils.voice_call_registry import claim_live_playback
    from backend.apps.audio.pricing import calculate_assistant_response_speech_credits, estimate_speech_duration_seconds
    from backend.shared.python_utils.voice_call_admission import require_active_voice_dispatch

    from backend.apps.audio.assistant_speech.live_mock import assistant_speech_live_mock_audio
    mock_audio = assistant_speech_live_mock_audio(dict(live_mock_context or {}))
    if raw_pcm and (publish_call_event is None or mock_audio is not None):
        raise ValueError("PCM needs a negotiated direct call owner")
    profile = resolve_assistant_voice_profile(str(voice_profile["key"]), version=int(voice_profile["version"]))
    if profile.version != 3 or profile.provider != "elevenlabs":
        raise ValueError("Realtime call profile unavailable")
    identity = f"{metadata['voice_call_id']}:{metadata['assistant_message_id']}:{metadata['source_version']}:{profile.key}:v3:turn-track"
    track_id = hashlib.sha256(identity.encode()).hexdigest()
    lease_id = uuid4().hex
    claim: dict[str, Any] = {}
    last_renewed = monotonic()
    context = {
        "chat_id": str(metadata["chat_id"]), "message_id": str(metadata["assistant_message_id"]),
        "voice_call_id": str(metadata["voice_call_id"]), "source_version": int(metadata["source_version"]),
        "segment_id": track_id, "sequence": 0, "kind": "voice_prose_turn",
        "user_id_hash": hashlib.sha256(user_id.encode()).hexdigest(),
    }

    async def status(state: str, *, error: bool = False) -> None:
        event = {
            "type": "assistant_speech_status", "chat_id": context["chat_id"],
            "message_id": context["message_id"], "user_id_hash": context["user_id_hash"],
            "payload": {**{key: value for key, value in context.items() if key != "user_id_hash"},
                        "execution_version": int(claim.get("execution_version") or 1), "status": state,
                        **({"error": SAFE_ERROR, "retryable": False} if error else {})},
        }
        if publish_call_event is not None:
            await publish_call_event(event)
            return
        result = await cache.publish_event(f"chat_stream::{context['chat_id']}", event)
        if result is False:
            raise RealtimeTurnUnavailable("Speech status delivery unavailable")

    async def active_call() -> None:
        await require_active_voice_dispatch(cache, {
            "voice_mode": True, "user_id": user_id, "chat_id": metadata["chat_id"],
            "message_id": metadata["voice_turn_id"], "voice_turn_id": metadata["voice_turn_id"],
            "voice_call_id": metadata["voice_call_id"],
        })

    async def admit_live_playback() -> None:
        await active_call()
        if not await claim_live_playback(
            cache, user_id=user_id, chat_id=str(context["chat_id"]), call_id=str(context["voice_call_id"]),
            message_id=str(metadata["voice_turn_id"]), track_id=track_id,
        ):
            raise RealtimeTurnUnavailable("Speech track already owned")
        # Announce the same call-scoped track before sending its first bytes.
        await active_call()
        await status("queued")

    async def prepare() -> int:
        await active_call()
        initial_lease = lease_id if fast_voice_model() else None
        if not initial_lease and await get_speech_segment(directus, track_id) is not None:
            # A prior delivery/continuation is not permission for an automatic
            # paid replay, including after a failed or cancelled provider call.
            raise RealtimeTurnUnavailable("Speech track already attempted")
        registered = await create_manifest_and_segments(
            directus, user_id=user_id, chat_id=str(context["chat_id"]),
            assistant_message_id=str(context["message_id"]), source_version=int(context["source_version"]),
            voice_profile=voice_profile, voice_call_id=str(context["voice_call_id"]),
            segments=[{"segment_id": track_id, "sequence": 0, "kind": "voice_prose_turn",
                       "source_hash": hashlib.sha256(identity.encode()).hexdigest(),
                       **({"live_billing_charge_id": call_credit.key} if call_credit else {})}],
            live_track_lease_id=initial_lease,
        )
        if initial_lease:
            acquired = ({"manifest_id": registered["manifest_id"], "execution_version": 1}
                        if track_id in registered["dispatch_segment_ids"] else None)
        else:
            acquired = await claim_speech_segment_execution(directus, track_id, lease_id=lease_id)
        if acquired is None:
            raise RealtimeTurnUnavailable("Speech track already owned")
        claim.update(acquired)
        if not admit_before_store:
            await status("queued")
        return int(claim["execution_version"])

    async def ensure_active() -> None:
        nonlocal last_renewed
        await active_call()
        current = await get_speech_segment(directus, track_id)
        if (not current or current.get("status") != "generating" or current.get("lease_id") != lease_id
                or current.get("execution_version") != claim.get("execution_version")):
            raise RealtimeTurnUnavailable("Speech track lease unavailable")
        if monotonic() - last_renewed > 30:
            updated = await directus.update_item_if_version(
                "assistant_speech_segments", str(current.get("id") or track_id),
                {"lease_expires_at": (datetime.now(timezone.utc) + timedelta(seconds=LEASE_TTL_SECONDS)).isoformat()},
                int(claim["execution_version"]), version_field="execution_version",
                extra_filters={"lease_id": lease_id, "status": "generating"},
            )
            if not updated:
                raise RealtimeTurnUnavailable("Speech track lease renewal unavailable")
            last_renewed = monotonic()

    async def credits(characters: int) -> None:
        if mock_audio is not None:
            return
        estimate = calculate_assistant_response_speech_credits(submitted_characters=characters, model=profile.model)
        if call_credit is not None:
            if estimate > call_credit.quoted_credits:
                raise RealtimeTurnUnavailable("Speech exceeded its scoped credit reserve")
            return
        from backend.apps.audio.tasks.common import ensure_audio_credit_headroom
        await ensure_audio_credit_headroom(
            user_id=user_id,
            estimated_credits=estimate,
            operation_name="assistant response speech", log_prefix="[assistant-speech turn]",
        )

    def provider_factory() -> Any:
        if mock_audio is not None:
            return _ReplayTurnSession(mock_audio)
        if prepared_provider is not None:
            return prepared_provider
        return create_realtime_call_provider(
            profile, str(metadata.get("language") or ""), secrets_manager, call_socket, raw_pcm=raw_pcm,
        )

    async def finalize(success: bool, characters: int) -> None:
        from backend.core.api.app.tasks.celery_config import app
        finalized = await finalize_speech_segment_execution(
            directus, track_id,
            {"status": "ready" if success else "error", "kind": "voice_prose_turn",
             **({"billable_character_count": characters,
                 "duration_seconds": estimate_speech_duration_seconds(" " * characters)} if success else
                {"error": SAFE_ERROR, "retryable": False})},
            lease_id=lease_id, execution_version=int(claim["execution_version"]), completed_live=success,
        )
        if finalized and success and mock_audio is None:
            if call_credit is not None and characters > 0:
                call_credit.durable_usage = True
            # Existing durable metadata and idempotent billing sweep recover a
            # queue-send failure; no audio or source text enters the ledger.
            app.send_task("apps.audio.tasks.assistant_speech_billing",
                          kwargs={"arguments": {"manifest_id": str(claim["manifest_id"])}}, queue="app_music")
        # Publication needs current authority; successful accounting may still
        # settle when hangup won this race, without sending stale ready events.
        try:
            await active_call()
            await status("ready" if success and finalized else "error", error=not (success and finalized))
        except (ValueError, RuntimeError):
            pass

    async def publish_audio(channel: str, envelope: dict[str, Any]) -> bool | None:
        if publish_call_event is not None:
            await publish_call_event(envelope)
            return True
        return await cache.publish_event(channel, envelope)

    owner = RealtimeSpeechTurn(
        context=context, provider_factory=provider_factory, prepare=prepare, ensure_active=ensure_active,
        credit_check=credits, publish_event=publish_audio, finalize=finalize,
        on_first_audio=on_first_audio,
        admit_live_playback=admit_live_playback if admit_before_store else None,
        verify_live_call=active_call if admit_before_store else None,
        raw_pcm=raw_pcm,
    )
    owner.is_mock = mock_audio is not None
    return owner


class CallSpeechFiniteClient:
    """The finite waiting prelude of a call, with provider failover and no saved audio."""

    def __init__(self, *, secrets_manager: Any, profile: Any, language: str | None = None) -> None:
        self._secrets_manager, self._profile, self._language = secrets_manager, profile, language

    async def stream_text_to_speech(self, *, text: str, voice_id: str, model: str):
        from backend.apps.audio.assistant_speech.speech_providers import create_call_speech_session
        provider = create_call_speech_session(
            profile=self._profile, language=self._language, secrets_manager=self._secrets_manager,
            max_session_seconds=MAX_TURN_SECONDS, max_input_characters=MAX_TURN_CHARACTERS,
            max_audio_bytes=4 * 1024 * 1024,
        )
        try:
            await provider.open()
            await provider.append_text(text)
            await provider.flush()
            await provider.finish_input()
            complete = False
            async for event in provider.audio_events():
                if event.audio_bytes:
                    yield event.audio_bytes
                if event.final:
                    complete = True
                    break
            if not complete:
                raise RealtimeTurnUnavailable("Speech provider did not complete")
        finally:
            await provider.cancel()


class _ReplayTurnSession:
    """Exact authorized CI binary replay through the continuous-turn owner."""

    def __init__(self, audio_path: Any) -> None:
        from backend.apps.audio.assistant_speech.live_mock import AssistantSpeechReplayStreamClient
        self._client = AssistantSpeechReplayStreamClient(audio_path)
        self._first_input = asyncio.Event()
        self._finished = asyncio.Event()
        self.submitted_characters = 0

    async def open(self) -> None:
        return None

    async def append_text(self, text: str) -> None:
        self.submitted_characters += len(text)
        self._first_input.set()

    async def flush(self) -> None:
        return None

    async def finish_input(self) -> None:
        self._finished.set()

    async def cancel(self) -> None:
        self._finished.set()

    async def audio_events(self):
        from types import SimpleNamespace
        await self._first_input.wait()
        async for audio in self._client.stream_text_to_speech():
            yield SimpleNamespace(audio_bytes=audio, alignment=None, final=False)
        await self._finished.wait()
        yield SimpleNamespace(audio_bytes=b"", alignment=None, final=True)
