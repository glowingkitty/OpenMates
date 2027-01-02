"""Voxtral realtime speech windows for a logical voice call.

The first-party call outlives its upstream streams. Each quiet window ends
provider input, drains remaining text, and leaves no idle PCM clock running.
"""
from __future__ import annotations

import asyncio
from collections import deque
from dataclasses import dataclass
import json
import logging
from time import monotonic
from typing import Any

import aiohttp

from backend.shared.providers.live_voice import LiveVoiceCapabilities
from backend.shared.providers.voice_websocket_proxy import isolated_voice_websocket_proxy

VOXTRAL_VOICE_URL = "wss://api.mistral.ai/v1/audio/transcriptions/realtime"
VOXTRAL_VOICE_MODEL = "voxtral-mini-transcribe-realtime-3-0"
STREAMING_DELAY_MS = 480
FAST_STREAMING_DELAY_MS = 240
FAST_MIN_SILENCE_MS = 320
# Allow trailing words after local silence, with time for the provider response.
LOCAL_TRANSCRIPT_GRACE_SECONDS = STREAMING_DELAY_MS / 1000 + 0.11
# A new speech window can begin while the previous stream drains its last words.
MAX_CONCURRENT_WINDOWS = 3
STREAM_ACK_TIMEOUT = 4.0
STREAM_RECEIVE_TIMEOUT = 35.0
STREAM_CLOSE_TIMEOUT = 2.0
WARM_WINDOW_MAX_IDLE_SECONDS = 8.0
# A failed speech window is replaced in-call; repeated failures end the call
# with a clear error instead of retrying forever.
MAX_WINDOW_RECOVERIES = 3
WINDOW_RECOVERY_PERIOD_SECONDS = 60.0
_WINDOW_FAILURES = (RuntimeError, aiohttp.ClientError, OSError, ValueError)
logger = logging.getLogger(__name__)


class VoxtralVoiceError(RuntimeError):
    """Provider failure with bounded diagnostics and no upstream payload text."""

    def __init__(self, provider_code: int | None = None) -> None:
        super().__init__("Voice transcription failed")
        self.provider_code = provider_code
        self.provider_category = "idle_timeout" if provider_code == 3804 else "provider_error"


@dataclass
class _SpeechWindow:
    socket: aiohttp.ClientWebSocketResponse
    finishing: bool = False
    last_input_frame: int = 0
    transcript: str = ""


class VoxtralVoiceSession:
    """Open a provider stream only on speech and keep its events in capture order."""

    model = VOXTRAL_VOICE_MODEL
    capabilities = LiveVoiceCapabilities()

    def __init__(self, key: str, *, fast_endpoint: bool = False) -> None:
        self._key = key
        self._fast_endpoint = fast_endpoint
        self._http: aiohttp.ClientSession | None = None
        self._send_lock = asyncio.Lock()
        self._windows: deque[_SpeechWindow] = deque()
        self._available = asyncio.Event()
        self._active: _SpeechWindow | None = None
        self._primed: tuple[_SpeechWindow, float] | None = None
        self._primed_expiry: asyncio.TimerHandle | None = None
        self._next_warmup: asyncio.Task[None] | None = None
        self._closing = False
        self._pending_final_frame: int | None = None
        self._sent_frames = 0
        self._retiring: deque[asyncio.Task[None]] = deque()
        self._context_bias: list[str] = []
        self._recoveries: deque[float] = deque()

    def _allow_recovery(self, stage: str, error: BaseException) -> bool:
        """Count a window failure; False once the call keeps failing."""
        now = monotonic()
        while self._recoveries and now - self._recoveries[0] > WINDOW_RECOVERY_PERIOD_SECONDS:
            self._recoveries.popleft()
        if self._closing or len(self._recoveries) >= MAX_WINDOW_RECOVERIES:
            return False
        self._recoveries.append(now)
        # Category only: never audio or transcript text.
        logger.warning("Voxtral speech window failed stage=%s category=%s recovery=%d",
                       stage, type(error).__name__, len(self._recoveries))
        return True

    async def set_context_bias(self, terms: list[str]) -> None:
        """Keep caller terms in memory and apply them to the next speech window."""
        async with self._send_lock:
            if terms == self._context_bias:
                return
            replace_primed = self._primed is not None
            self._retire_primed_window()
            self._context_bias = list(terms)
        if replace_primed:
            # Fresh terms can arrive after Ready. Replace the stale window
            # while the user is still listening or the mic starts buffering.
            self._warm_next_window()

    async def open(self) -> None:
        """Prepare transport without opening a provider stream during silence."""
        self._http = aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=None, sock_connect=4))

    async def prewarm_first_window(self) -> None:
        """Negotiate the first window without sending microphone data."""
        await self._prewarm_window(first_only=True)

    async def _prewarm_window(self, *, first_only: bool) -> None:
        async with self._send_lock:
            if (self._closing or self._http is None or self._active is not None or self._primed is not None
                    or (first_only and self._sent_frames)):
                return
            try:
                self._primed = (await self._open_window(), monotonic())
            except (RuntimeError, aiohttp.ClientError, OSError, ValueError) as error:
                logger.info("Voxtral window warmup unavailable category=%s", type(error).__name__)
            else:
                self._primed_expiry = asyncio.get_running_loop().call_later(
                    WARM_WINDOW_MAX_IDLE_SECONDS, self._retire_primed_window,
                )

    def _warm_next_window(self) -> None:
        if (self._fast_endpoint and not self._closing and not self._windows
                and (self._next_warmup is None or self._next_warmup.done())):
            self._next_warmup = asyncio.create_task(self._prewarm_window(first_only=False))

    def _clear_primed_expiry(self) -> None:
        if self._primed_expiry is not None:
            self._primed_expiry.cancel()
            self._primed_expiry = None

    def _retire_primed_window(self) -> None:
        self._clear_primed_expiry()
        if self._primed is not None:
            window, _ = self._primed
            self._primed = None
            self._retiring.append(asyncio.create_task(self._close_window(window)))

    async def _open_window(self) -> _SpeechWindow:
        if self._http is None or len(self._windows) >= MAX_CONCURRENT_WINDOWS:
            raise RuntimeError("Voice transcription unavailable")
        socket = await self._http.ws_connect(
            f"{VOXTRAL_VOICE_URL}?model={self.model}",
            headers={"Authorization": f"Bearer {self._key}"}, heartbeat=20,
            max_msg_size=2 * 1024 * 1024, proxy=isolated_voice_websocket_proxy(),
        )
        try:
            if (await asyncio.wait_for(self._read(socket), STREAM_ACK_TIMEOUT))["type"] != "session.created":
                raise RuntimeError("Voice transcription session unavailable")
            settings: dict[str, Any] = {
                "audio_format": {"encoding": "pcm_s16le", "sample_rate": 16000},
                "target_streaming_delay_ms": FAST_STREAMING_DELAY_MS if self._fast_endpoint else STREAMING_DELAY_MS,
                "turn_detection": {"min_silence_ms": FAST_MIN_SILENCE_MS} if self._fast_endpoint else {},
            }
            if self._context_bias:
                settings["context_bias"] = self._context_bias
            await socket.send_json({"type": "session.update", "session": settings})
            if (await asyncio.wait_for(self._read(socket), STREAM_ACK_TIMEOUT))["type"] != "session.updated":
                raise RuntimeError("Voice transcription settings unavailable")
        except (RuntimeError, asyncio.CancelledError, aiohttp.ClientError, OSError, ValueError):
            await socket.close()
            raise
        return _SpeechWindow(socket)

    async def send_audio(self, encoded_pcm: str) -> None:
        """Write the next captured frame, opening a window if input has resumed."""
        async with self._send_lock:
            if self._active is None:
                if self._primed is not None and monotonic() - self._primed[1] < WARM_WINDOW_MAX_IDLE_SECONDS:
                    self._active, _ = self._primed
                    self._primed = None
                    self._clear_primed_expiry()
                else:
                    self._retire_primed_window()
                    self._active = await self._open_window()
                self._windows.append(self._active)
                self._available.set()
            try:
                await self._active.socket.send_json({"type": "input_audio.append", "audio": encoded_pcm})
            except _WINDOW_FAILURES as error:
                if not self._allow_recovery("send", error):
                    raise
                # The broken window stays queued so receive() drains what it
                # already heard, then retires it. The frame goes to a new window.
                self._active.finishing = True
                self._active = await self._open_window()
                self._windows.append(self._active)
                await self._active.socket.send_json({"type": "input_audio.append", "audio": encoded_pcm})
            self._sent_frames += 1
            self._active.last_input_frame = self._sent_frames

    async def end_audio(self) -> None:
        """Flush real audio, without adding synthetic PCM or ending the call."""
        async with self._send_lock:
            if self._active is None:
                return
            window = self._active
            window.finishing = True
            await window.socket.send_json({"type": "input_audio.end"})
            self._active = None

    @staticmethod
    async def _read(socket: aiohttp.ClientWebSocketResponse) -> dict[str, Any]:
        message = await socket.receive()
        if message.type != aiohttp.WSMsgType.TEXT:
            raise RuntimeError("Voice transcription disconnected")
        event = json.loads(message.data)
        if not isinstance(event, dict) or not isinstance(event.get("type"), str):
            raise RuntimeError("Voice transcription failed")
        if event["type"] == "error":
            details = event.get("error")
            code = details.get("code") if isinstance(details, dict) else None
            if type(code) is not int or not 0 <= code <= 999999:
                code = None
            error = VoxtralVoiceError(code)
            logger.warning("Voxtral transcription failed provider_code=%s category=%s",
                           error.provider_code, error.provider_category)
            raise error
        return event

    @staticmethod
    async def _close_window(window: _SpeechWindow) -> None:
        try:
            async with asyncio.timeout(STREAM_CLOSE_TIMEOUT):
                await window.socket.close()
        except TimeoutError:
            logger.info("Voxtral speech window close handshake timed out")

    async def _retire(self, window: _SpeechWindow) -> None:
        # Deliver the drained words without waiting for the network close.
        # Bound the number of closing sockets even when speech windows arrive
        # faster than the provider acknowledges their close handshakes.
        if len(self._retiring) >= MAX_CONCURRENT_WINDOWS:
            await asyncio.shield(self._retiring[0])
            self._retiring.popleft()
        async with self._send_lock:
            self._windows.popleft()
            if self._active is window:
                self._active = None
            if not self._windows:
                self._available.clear()
            self._retiring.append(asyncio.create_task(self._close_window(window)))

    async def receive(self) -> dict[str, Any]:
        """Return events in audio order, waiting locally between provider windows."""
        if self._pending_final_frame is not None:
            frame, self._pending_final_frame = self._pending_final_frame, None
            return {"type": "turn.end", "drained_input_frame": frame}
        await self._available.wait()
        window = self._windows[0]
        while True:
            try:
                event = await asyncio.wait_for(self._read(window.socket), STREAM_RECEIVE_TIMEOUT)
            except TimeoutError:
                # An inactive provider window can stop emitting without closing.
                # Retire it so the logical call can accept the next speech.
                logger.info("Voxtral speech window received no events before its deadline")
                await self._retire(window)
                return {"type": "turn.end"}
            except VoxtralVoiceError as error:
                if error.provider_category != "idle_timeout" and not self._allow_recovery("receive", error):
                    raise
                await self._retire(window)
                return self._recovered_turn_end(window, error)
            except _WINDOW_FAILURES as error:
                if not self._allow_recovery("receive", error):
                    raise
                await self._retire(window)
                return self._recovered_turn_end(window, error)
            kind = event["type"]
            if kind == "session.updated":
                continue
            if kind == "transcription.text.delta" and isinstance(event.get("text"), str):
                window.transcript += event["text"]
            if kind == "transcription.done" and window.finishing:
                await self._retire(window)
                # The final transcript can leave immediately. The next provider
                # handshake runs while the assistant prepares or plays its reply.
                self._warm_next_window()
                final = event.get("text")
                if isinstance(final, str) and final.startswith(window.transcript):
                    tail = final[len(window.transcript):]
                    if tail:
                        self._pending_final_frame = window.last_input_frame
                        return {"type": "transcription.text.delta", "text": tail}
                    return {"type": "turn.end", "drained_input_frame": window.last_input_frame}
                if self._fast_endpoint and isinstance(final, str):
                    # Voxtral's done text is the transcript of record. Keep the
                    # window identity so the caller can replace only this span.
                    self._pending_final_frame = window.last_input_frame
                    return {"type": "transcription.text.revision", "previous_text": window.transcript,
                            "text": final}
                return {"type": "turn.end"}
            # Frame identities belong to the local audio writer.
            event.pop("drained_input_frame", None)
            return event

    def _recovered_turn_end(self, window: _SpeechWindow, error: BaseException) -> dict[str, Any]:
        """End the turn on the words already heard; the next speech opens a fresh window."""
        self._warm_next_window()
        if isinstance(error, VoxtralVoiceError) and error.provider_category == "idle_timeout":
            return {"type": "turn.end"}
        return {"type": "turn.end", "drained_input_frame": window.last_input_frame, "recovered": True}

    async def close(self) -> None:
        """Release all upstream resources when the first-party call ends."""
        self._closing = True
        if self._next_warmup is not None:
            self._next_warmup.cancel()
            await asyncio.gather(self._next_warmup, return_exceptions=True)
            self._next_warmup = None
        async with self._send_lock:
            self._retire_primed_window()
            windows = list(self._windows)
            self._windows.clear()
            self._active = None
            self._available.clear()
            http, self._http = self._http, None
            self._key = ""
            self._context_bias.clear()
            retiring, self._retiring = self._retiring, deque()
        try:
            await asyncio.gather(*retiring, *(self._close_window(window) for window in windows))
        finally:
            if http is not None:
                await http.close()
