"""Ordered provider failover for one live-call speech turn.

Presents the same session interface as a single provider. When the active
provider cannot connect, errors, runs out of quota or produces no audio soon
after a flush, the next provider takes over and receives the text that has no
audio yet, so a call does not go silent.
"""
from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from contextlib import suppress
from dataclasses import dataclass, replace
from time import monotonic
from typing import Any

CONNECT_TIMEOUT_SECONDS = 2.0
FIRST_AUDIO_TIMEOUT_SECONDS = 2.5
POLL_SECONDS = 0.1
QUOTA_COOLDOWN_SECONDS = 600.0
FAILURE_COOLDOWN_SECONDS = 30.0
logger = logging.getLogger(__name__)
# What a provider session raises for connection, protocol and configuration failures.
PROVIDER_ERRORS = (OSError, RuntimeError, TimeoutError, ValueError)
MP3_BYTES_PER_MS = 16
# Provider name -> monotonic time until which this process tries it last.
_cooldown_until: dict[str, float] = {}


class SpeechFailoverError(RuntimeError):
    """Every configured provider failed."""

    code = "all_providers_failed"


@dataclass(frozen=True)
class FailoverEvent:
    audio_bytes: bytes = b""
    alignment: Any = None
    final: bool = False
    first_pcm_at_ms: int | None = None


class FailoverSpeechSession:
    def __init__(self, candidates: list[tuple[str, Callable[[], Any]]], *,
                 connect_timeout: float = CONNECT_TIMEOUT_SECONDS,
                 first_audio_timeout: float = FIRST_AUDIO_TIMEOUT_SECONDS,
                 audio_bytes_per_ms: int = MP3_BYTES_PER_MS) -> None:
        if not candidates:
            raise ValueError("No speech provider configured")
        now = monotonic()
        # Stable sort: cooling providers move to the end but remain available.
        self._candidates = sorted(candidates, key=lambda item: _cooldown_until.get(item[0], 0) > now)
        self._connect_timeout, self._first_audio_timeout = connect_timeout, first_audio_timeout
        self._audio_bytes_per_ms = audio_bytes_per_ms
        self._next = 0
        self._active: Any = None
        self.provider_name = ""
        self._generation = 0
        self._lock = asyncio.Lock()
        self._text = ""
        self._flushed = 0
        self._ahead = ""
        self._finished = False
        self._cancelled = False
        self._awaiting_since: float | None = None
        # Replay bookkeeping: offset the active provider started at, and what it has voiced.
        self._base = self._aligned = self._covered = self._sent_at_audio = 0
        self._yielded = self._audio_before = 0

    @property
    def submitted_characters(self) -> int:
        """Distinct characters of the turn; a replay is never billed twice."""
        return len(self._text)

    async def open(self) -> None:
        async with self._lock:
            if self._active is None:
                await self._connect()

    async def _connect(self) -> None:
        while self._next < len(self._candidates) and not self._cancelled:
            name, factory = self._candidates[self._next]
            self._next += 1
            session = None
            try:
                session = factory()
                await asyncio.wait_for(session.open(), self._connect_timeout)
            except PROVIDER_ERRORS as error:
                self._mark_failed(name, error)
                if session is not None:
                    await session.cancel()
                continue
            self._active, self.provider_name = session, name
            return
        raise SpeechFailoverError("Speech is unavailable from every provider")

    def _mark_failed(self, name: str, error: BaseException | None) -> None:
        code = getattr(error, "code", None) or ("timeout" if isinstance(error, TimeoutError) else "error")
        long = code in ("quota_exceeded", "credentials_unavailable")
        _cooldown_until[name] = monotonic() + (QUOTA_COOLDOWN_SECONDS if long else FAILURE_COOLDOWN_SECONDS)
        logger.warning("Call speech provider failed provider=%s code=%s", name, code)

    def _resume_offset(self) -> int:
        if self._aligned:
            offset = self._base + self._aligned
        else:
            offset = max(self._covered, self._sent_at_audio)
        offset = min(offset, len(self._text))
        # Restart at a word boundary; repeating part of a word beats dropping it.
        while 0 < offset < len(self._text) and not self._text[offset - 1].isspace():
            offset -= 1
        return offset

    async def _switch(self, generation: int, error: BaseException | None) -> None:
        async with self._lock:
            if generation != self._generation or self._cancelled:
                return
            self._mark_failed(self.provider_name, error)
            offset = self._resume_offset()
            old, self._active = self._active, None
            if old is not None:
                await old.cancel()
            while True:
                await self._connect()
                self._generation += 1
                self._base, self._aligned = offset, 0
                self._audio_before = self._yielded
                self._covered = self._sent_at_audio = offset
                try:
                    pending = self._text[offset:]
                    if pending.strip():
                        await self._active.append_text(pending)
                        if self._flushed > offset:
                            await self._active.flush()
                            self._awaiting_since = monotonic()
                    else:
                        self._awaiting_since = None
                    if self._finished:
                        await self._active.finish_input()
                    return
                except PROVIDER_ERRORS as replay_error:
                    self._mark_failed(self.provider_name, replay_error)
                    await self._active.cancel()

    async def _forward(self, call: Callable[[Any], Any]) -> None:
        """Send one operation; a failed send replays the whole tail on the next provider."""
        await self.open()
        async with self._lock:
            generation, session = self._generation, self._active
        if session is None:
            raise SpeechFailoverError("Speech is unavailable from every provider")
        try:
            await call(session)
        except PROVIDER_ERRORS as error:
            await self._switch(generation, error)

    async def begin_ahead(self, text: str) -> None:
        """Voice an opening that is not approved yet; its sound waits here until someone reads it.

        The owner later appends the same text, which is then not sent again, or cancels the session.
        """
        await self.append_text(text)
        await self.flush()
        self._ahead = text

    async def append_text(self, text: str) -> None:
        if self._ahead:
            if not self._ahead.startswith(text):
                raise SpeechFailoverError("Speech differs from its prepared opening")
            self._ahead = self._ahead[len(text):]
            return
        # Record first: a switch during the send replays this text.
        await self.open()
        generation = self._generation
        self._text += text
        if generation == self._generation:
            await self._forward(lambda session: session.append_text(text))

    async def flush(self) -> None:
        if self._text and self._flushed == len(self._text):
            return
        self._flushed = len(self._text)
        if self._awaiting_since is None:
            self._awaiting_since = monotonic()
        await self._forward(lambda session: session.flush())

    async def keep_alive(self) -> None:
        """Hold an opened, still unused session ready. A lost one raises, so its owner replaces it."""
        session = self._active
        if session is None:
            raise SpeechFailoverError("Speech session is not open")
        hold = getattr(session, "keep_alive", None)
        if hold is None:
            # ElevenLabs ends a quiet reply context by itself, so an old one must not count as ready.
            raise SpeechFailoverError("Speech session cannot be held open")
        await hold()

    async def finish_input(self) -> None:
        self._finished = True
        await self._forward(lambda session: session.finish_input())

    async def audio_events(self):
        await self.open()
        completed = False
        receive: asyncio.Task | None = None
        try:
            while not completed:
                generation, session = self._generation, self._active
                if session is None:
                    raise SpeechFailoverError("Speech is unavailable from every provider")
                iterator = session.audio_events().__aiter__()
                while generation == self._generation:
                    receive = receive or asyncio.ensure_future(iterator.__anext__())
                    done, _ = await asyncio.wait({receive}, timeout=POLL_SECONDS)
                    if generation != self._generation:
                        break
                    if not done:
                        if (self._awaiting_since is not None
                                and monotonic() - self._awaiting_since >= self._first_audio_timeout):
                            await self._switch(generation, TimeoutError())
                        continue
                    task, receive = receive, None
                    try:
                        event = task.result()
                    except (*PROVIDER_ERRORS, StopAsyncIteration) as error:
                        await self._switch(generation, error)
                        break
                    if event.audio_bytes:
                        self._yielded += len(event.audio_bytes)
                        self._awaiting_since = None
                        self._sent_at_audio = len(self._text)
                    alignment = getattr(event, "alignment", None)
                    if alignment is not None:
                        if getattr(alignment, "timebase", "") != "turn":
                            self._aligned += len(alignment.chars)
                        elif self._audio_before:
                            # Words are timed from this provider's first audio; earlier audio precedes it.
                            shift = self._audio_before // self._audio_bytes_per_ms
                            alignment = replace(alignment, char_start_times_ms=tuple(
                                start + shift for start in alignment.char_start_times_ms))
                    covered = getattr(event, "covered_characters", None)
                    if covered is not None:
                        self._covered = self._base + covered
                    completed = event.final
                    yield FailoverEvent(
                        audio_bytes=event.audio_bytes, alignment=alignment, final=event.final,
                        first_pcm_at_ms=getattr(event, "first_pcm_at_ms", None),
                    )
                    if completed:
                        break
                if receive is not None:
                    receive.cancel()
                    with suppress(BaseException):
                        await receive
                    receive = None
        finally:
            if receive is not None:
                receive.cancel()
                with suppress(BaseException):
                    await receive
            if not completed:
                await self.cancel()

    async def cancel(self) -> None:
        self._cancelled = True
        self._generation += 1
        session, self._active = self._active, None
        if session is not None:
            await session.cancel()
