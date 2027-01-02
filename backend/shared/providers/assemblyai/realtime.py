"""Single-turn AssemblyAI streaming text-to-speech transport.

Official API: https://www.assemblyai.com/docs/tts/api-reference/websocket-api
The socket returns raw PCM. The caller can receive native 24 kHz mono PCM16 or
use the existing 44.1 kHz MP3 encoder for clients that need it. Audio is yielded
without persistence.
"""
from __future__ import annotations

import asyncio
import base64
import json
import os
from array import array
from contextlib import suppress
from dataclasses import dataclass, field
from time import time_ns
from typing import Any, AsyncIterator
from urllib.parse import urlencode

import aiohttp

from backend.shared.providers.voice_websocket_proxy import isolated_voice_websocket_proxy

ASSEMBLYAI_TTS_MODEL = "assemblyai-tts-1"
# EU endpoint: the servers are in the EU. Override with ASSEMBLYAI_TTS_URL.
ASSEMBLYAI_TTS_URL = "wss://tts.eu.assemblyai.com/v1/ws"
SAMPLE_RATE = 44_100
NATIVE_SAMPLE_RATE = 24_000
MAX_GENERATE_CHARACTERS = 2000
MAX_EVENT_BYTES = 1024 * 1024
# The MP3 encoder holds back about a quarter second until more input arrives.
# Silence after each flushed request releases the clause's last word.
FLUSH_PADDING_MS = 250
FLUSH_PADDING = b"\x00\x00" * (SAMPLE_RATE * FLUSH_PADDING_MS // 1000)
# The provider puts about 90 ms of near silence before the first word, which a caller hears as waiting. Native PCM
# starts shortly before the first sample above 0.3 % of full scale; what is dropped is inaudible and bounded.
LEADING_QUIET_LEVEL = 100
LEADING_QUIET_KEPT_SAMPLES = NATIVE_SAMPLE_RATE * 10 // 1000
MAX_LEADING_QUIET_SAMPLES = NATIVE_SAMPLE_RATE * 200 // 1000
ENCODER_COMMAND = (
    "ffmpeg", "-hide_banner", "-loglevel", "error", "-fflags", "nobuffer",
    "-probesize", "32", "-analyzeduration", "0", "-f", "s16le", "-ar", str(SAMPLE_RATE),
    "-ac", "1", "-i", "pipe:0", "-c:a", "libmp3lame", "-b:a", "128k", "-write_xing", "0",
    "-id3v2_version", "0", "-flush_packets", "1", "-f", "mp3", "pipe:1",
)


TRANSPORT_ERRORS = (aiohttp.ClientError, OSError, RuntimeError, TimeoutError, TypeError, ValueError)


class AssemblyAIRealtimeError(RuntimeError):
    """Content-free failure category; never retains upstream exceptions/bodies."""

    def __init__(self, code: str) -> None:
        self.code = code
        super().__init__("AssemblyAI realtime speech failed: " + code)


@dataclass(frozen=True)
class AssemblyAIWordTimings:
    """Spoken words with start times on the whole turn's audio, for highlighting."""

    chars: tuple[str, ...] = field(repr=False)
    char_start_times_ms: tuple[float, ...]
    char_durations_ms: tuple[float, ...]
    timebase: str = "turn"


@dataclass(frozen=True)
class AssemblyAIRealtimeEvent:
    audio_bytes: bytes = field(default=b"", repr=False)
    final: bool = False
    first_pcm_at_ms: int | None = None
    # Exact submitted characters whose audio is complete (set after a flush).
    covered_characters: int | None = None
    alignment: AssemblyAIWordTimings | None = None


class LeadingQuiet:
    """Drops the near silence before the first word of one turn's native PCM."""

    def __init__(self) -> None:
        self._held = b""
        self._started = False
        self.dropped_samples = 0

    def pass_on(self, pcm: bytes) -> bytes:
        """Return what can be played now; empty while only near silence has arrived."""
        if self._started:
            return pcm
        self._held += pcm
        samples = array("h", self._held)
        loud = next((index for index, sample in enumerate(samples) if abs(sample) > LEADING_QUIET_LEVEL), None)
        if loud is None and len(samples) < MAX_LEADING_QUIET_SAMPLES:
            return b""
        self._started = True
        quiet = len(samples) if loud is None else loud
        self.dropped_samples = max(0, min(quiet, MAX_LEADING_QUIET_SAMPLES) - LEADING_QUIET_KEPT_SAMPLES)
        held, self._held = self._held, b""
        return held[self.dropped_samples * 2:]

    def rest(self) -> bytes:
        """Return near silence still held when the turn ends before any word."""
        held, self._held = self._held, b""
        return held

    @property
    def dropped_ms(self) -> float:
        return self.dropped_samples * 1000 / NATIVE_SAMPLE_RATE


def _error_code(message: dict[str, Any]) -> str:
    error_type = message.get("error_type")
    if error_type == "insufficient_funds":
        return "quota_exceeded"
    if error_type == "unauthorized":
        return "credentials_unavailable"
    return "provider_error"


class AssemblyAIRealtimeSession:
    """One transport and voice per assistant turn; one reader plus one writer."""

    model = ASSEMBLYAI_TTS_MODEL
    mime_type = "audio/mpeg"

    def __init__(self, *, voice_id: str, language: str | None = None, api_key: str | None = None,
                 secrets_manager: Any = None, connect_timeout_seconds: float = 5,
                 raw_pcm: bool = False) -> None:
        self._voice_id, self._language = voice_id, language
        self._api_key, self._secrets_manager = api_key, secrets_manager
        self._connect_timeout = connect_timeout_seconds
        self._raw_pcm = raw_pcm
        self.mime_type = "audio/pcm" if raw_pcm else "audio/mpeg"
        self._http: aiohttp.ClientSession | None = None
        self._socket: aiohttp.ClientWebSocketResponse | None = None
        self._encoder: asyncio.subprocess.Process | None = None
        self._tasks: list[asyncio.Task] = []
        self._events: asyncio.Queue[AssemblyAIRealtimeEvent | AssemblyAIRealtimeError] = asyncio.Queue()
        self._flush_marks: list[int] = []
        self._padding_before: dict[Any, int] = {}
        self._first_pcm_at_ms: int | None = None
        self._first_audio_sent = False
        self._leading_quiet = LeadingQuiet()
        self.submitted_characters = 0

    async def _credentials(self) -> str:
        key = self._api_key
        if not key and self._secrets_manager is not None:
            key = await self._secrets_manager.get_secret(
                secret_path="kv/data/providers/assemblyai", secret_key="api_key")
        key = key or os.getenv("SECRET__ASSEMBLYAI__API_KEY")
        if not isinstance(key, str) or not key.strip() or key == "IMPORTED_TO_VAULT":
            raise AssemblyAIRealtimeError("credentials_unavailable")
        return key.strip()

    async def open(self) -> None:
        key = await self._credentials()
        query = {"voice_id": self._voice_id, "model_id": ASSEMBLYAI_TTS_MODEL,
                 "sample_rate": NATIVE_SAMPLE_RATE if self._raw_pcm else SAMPLE_RATE,
                 "encoding": "pcm_s16le", "word_boundaries": "true"}
        if self._language:
            query["language"] = self._language
        url = (os.getenv("ASSEMBLYAI_TTS_URL") or ASSEMBLYAI_TTS_URL) + "?" + urlencode(query)
        try:
            async with asyncio.timeout(self._connect_timeout):
                self._http = aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=None))
                self._socket = await self._http.ws_connect(
                    url, headers={"Authorization": key}, max_msg_size=MAX_EVENT_BYTES,
                    proxy=isolated_voice_websocket_proxy())
                begin = self._parse(await self._socket.receive())
                if begin.get("type") != "Begin":
                    raise AssemblyAIRealtimeError(_error_code(begin))
                if not self._raw_pcm:
                    self._encoder = await asyncio.create_subprocess_exec(
                        *ENCODER_COMMAND, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                        stderr=asyncio.subprocess.DEVNULL)
        except asyncio.CancelledError:
            await self.cancel()
            raise
        except AssemblyAIRealtimeError:
            await self.cancel()
            raise
        except TRANSPORT_ERRORS:
            await self.cancel()
            raise AssemblyAIRealtimeError("handshake_failed") from None
        self._tasks = [asyncio.create_task(self._pump_socket())]
        if self._encoder is not None:
            self._tasks.append(asyncio.create_task(self._pump_encoder()))

    @staticmethod
    def _parse(message: aiohttp.WSMessage) -> dict[str, Any]:
        if message.type != aiohttp.WSMsgType.TEXT:
            raise AssemblyAIRealtimeError("truncated_stream")
        try:
            value = json.loads(message.data)
        except ValueError:
            raise AssemblyAIRealtimeError("invalid_event") from None
        if not isinstance(value, dict):
            raise AssemblyAIRealtimeError("invalid_event")
        return value

    def _word_timings(self, value: dict[str, Any]) -> AssemblyAIWordTimings | None:
        """Place one request's word times on the turn's audio, including added padding.

        Times arrive in milliseconds on the provider's continuous session audio,
        which lacks the silence appended after each earlier flush here and still
        has the near silence dropped before the first word.
        """
        padding_ms = self._padding_before.get(value.get("flush_id"))
        words = value.get("words")
        if padding_ms is None or not isinstance(words, list):
            return None
        rows = [(row["word"], row["start"], row["end"]) for row in words
                if isinstance(row, dict) and isinstance(row.get("word"), str)
                and isinstance(row.get("start"), int) and isinstance(row.get("end"), int)
                and row["end"] > row["start"]]
        if not rows:
            return None
        return AssemblyAIWordTimings(
            chars=tuple(word for word, _, _ in rows),
            char_start_times_ms=tuple(max(0, start + padding_ms - self._leading_quiet.dropped_ms) for _, start, _ in rows),
            char_durations_ms=tuple(end - start for _, start, end in rows))

    async def _pump_socket(self) -> None:
        assert self._socket is not None
        pipe = self._encoder.stdin if self._encoder is not None else None
        try:
            while True:
                value = self._parse(await self._socket.receive())
                kind = value.get("type")
                if kind == "Audio":
                    pcm = base64.b64decode(str(value.get("audio") or ""), validate=True)
                    if not pcm:
                        continue
                    if len(pcm) % 2:
                        raise AssemblyAIRealtimeError("invalid_audio")
                    if self._first_pcm_at_ms is None:
                        self._first_pcm_at_ms = time_ns() // 1_000_000
                    if pipe is None:
                        self._queue_native(self._leading_quiet.pass_on(pcm))
                    else:
                        pipe.write(pcm)
                        await pipe.drain()
                elif kind == "FlushDone":
                    if pipe is None:
                        self._queue_native(self._leading_quiet.rest())
                    self._padding_before[value.get("flush_id")] = len(self._padding_before) * (
                        FLUSH_PADDING_MS if pipe is not None else 0
                    )
                    if pipe is not None:
                        pipe.write(FLUSH_PADDING)
                        await pipe.drain()
                    index = value.get("flush_id")
                    if isinstance(index, int) and 0 <= index < len(self._flush_marks):
                        self._events.put_nowait(AssemblyAIRealtimeEvent(
                            covered_characters=self._flush_marks[index]))
                elif kind == "WordBoundaries":
                    timings = self._word_timings(value)
                    if timings is not None:
                        self._events.put_nowait(AssemblyAIRealtimeEvent(alignment=timings))
                elif kind == "Termination":
                    if pipe is None:
                        self._events.put_nowait(AssemblyAIRealtimeEvent(final=True))
                    else:
                        pipe.close()
                    return
                elif kind == "Error":
                    raise AssemblyAIRealtimeError(_error_code(value))
        except asyncio.CancelledError:
            raise
        except AssemblyAIRealtimeError as error:
            self._events.put_nowait(error)
        except TRANSPORT_ERRORS:
            self._events.put_nowait(AssemblyAIRealtimeError("transport_failed"))

    def _queue_native(self, pcm: bytes) -> None:
        if pcm:
            self._events.put_nowait(AssemblyAIRealtimeEvent(
                pcm, first_pcm_at_ms=None if self._first_audio_sent else self._first_pcm_at_ms))
            self._first_audio_sent = True

    async def _pump_encoder(self) -> None:
        assert self._encoder is not None and self._encoder.stdout
        first_chunk = True
        while chunk := await self._encoder.stdout.read(65_536):
            self._events.put_nowait(AssemblyAIRealtimeEvent(
                chunk, first_pcm_at_ms=self._first_pcm_at_ms if first_chunk else None,
            ))
            first_chunk = False
        if await self._encoder.wait() == 0:
            self._events.put_nowait(AssemblyAIRealtimeEvent(final=True))
        else:
            self._events.put_nowait(AssemblyAIRealtimeError("invalid_audio"))

    async def _send(self, payload: dict[str, str]) -> None:
        if self._socket is None:
            raise AssemblyAIRealtimeError("invalid_state")
        try:
            await asyncio.wait_for(self._socket.send_json(payload), self._connect_timeout)
        except asyncio.CancelledError:
            raise
        except TRANSPORT_ERRORS:
            raise AssemblyAIRealtimeError("send_failed") from None

    async def append_text(self, text: str) -> None:
        for offset in range(0, len(text), MAX_GENERATE_CHARACTERS):
            await self._send({"type": "Generate", "text": text[offset:offset + MAX_GENERATE_CHARACTERS]})
        self.submitted_characters += len(text)

    async def flush(self) -> None:
        self._flush_marks.append(self.submitted_characters)
        await self._send({"type": "Flush"})

    async def keep_alive(self) -> None:
        """Restart the provider's two-minute idle timer. Sends no text and is not billed."""
        if not self._tasks or any(task.done() for task in self._tasks):
            raise AssemblyAIRealtimeError("transport_failed")
        await self._send({"type": "KeepAlive"})

    async def finish_input(self) -> None:
        await self._send({"type": "Terminate"})

    async def audio_events(self) -> AsyncIterator[AssemblyAIRealtimeEvent]:
        finished = False
        try:
            while not finished:
                event = await self._events.get()
                if isinstance(event, AssemblyAIRealtimeError):
                    raise event
                finished = event.final
                yield event
        finally:
            if not finished:
                await self.cancel()

    async def cancel(self) -> None:
        """Abort without draining. Safe to call repeatedly."""
        tasks, self._tasks = self._tasks, []
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        encoder, self._encoder = self._encoder, None
        if encoder is not None and encoder.returncode is None:
            with suppress(ProcessLookupError):
                encoder.kill()
            await encoder.wait()
        socket, self._socket = self._socket, None
        http, self._http = self._http, None
        for resource in (socket, http):
            if resource is not None:
                with suppress(Exception):
                    await asyncio.wait_for(resource.close(), 2)
        self._api_key = None
