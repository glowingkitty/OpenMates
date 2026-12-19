"""Speech transcribed on the caller's own device (the Apple app's on-device model).

Specification: specifications/features/video-call/specification.yml
Assertions: video-call.audio.on-device-transcription

The Apple app transcribes the caller's speech on the phone and sends only text
over the call socket (`device_transcript` events). No audio reaches the server,
so no speech provider is opened and no transcription is billed. This session
stands in for the speech provider: it turns the device's utterance updates into
the same internal events a streaming provider emits (`turn.start`,
`transcription.text.delta`, `transcription.text.revision`, `turn.end`), so
endpointing, the completion check, barge-in, echo filtering and the fast voice
layer run unchanged.

Each update carries the utterance's whole text so far. An update that extends
the previous text becomes a delta; one that changes earlier words becomes a
revision (fast voice layer) or, without revisions, waits until the words are
committed. The final update of an utterance ends the turn with every word
already delivered, so the trailing-word grace period is skipped.
"""
from __future__ import annotations

import asyncio
import re
import time
from typing import Any

from backend.shared.providers.live_voice import LiveVoiceCapabilities

DEVICE_VOICE_MODEL = "on-device"
MAX_DEVICE_TEXT_CHARS = 8_000
# Voz updates about twice a second; this leaves room for jitter, not for floods.
MAX_UPDATES_PER_SECOND = 20
MAX_QUEUED_EVENTS = 256
UTTERANCE_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


class DeviceTranscriptError(ValueError):
    """A device transcript update is malformed or arrives too fast."""


class DeviceTranscriptionSession:
    """In-process stand-in for a speech provider; it never touches audio."""

    capabilities = LiveVoiceCapabilities(audio_input=False, text_input=True)
    model = DEVICE_VOICE_MODEL

    def __init__(self, *, revisions: bool) -> None:
        self._revisions = revisions
        self._events: asyncio.Queue[dict[str, Any]] = asyncio.Queue(MAX_QUEUED_EVENTS)
        self._utterance: str | None = None
        # Text of the current utterance already delivered to the call loop.
        self._sent = ""
        self._finished: set[str] = set()
        self._window_start = 0.0
        self._window_count = 0

    async def open(self) -> None:
        return None

    async def send_audio(self, encoded_pcm: str) -> None:
        raise DeviceTranscriptError("Audio is transcribed on the device in this call")

    async def end_audio(self) -> None:
        return None

    async def receive(self) -> dict[str, Any]:
        return await self._events.get()

    async def close(self) -> None:
        return None

    def _emit(self, kind: str, **fields: Any) -> None:
        if self._events.full():
            raise DeviceTranscriptError("Device transcript backlog exceeds limit")
        self._events.put_nowait({"type": kind, **fields})

    def _admit_rate(self) -> None:
        now = time.monotonic()
        if now - self._window_start >= 1.0:
            self._window_start, self._window_count = now, 0
        self._window_count += 1
        if self._window_count > MAX_UPDATES_PER_SECOND:
            raise DeviceTranscriptError("Device transcript updates exceed rate")

    def feed(self, event: dict[str, Any]) -> bool:
        """Apply one `device_transcript` client event. Returns True when it held words."""
        utterance, text, final = event.get("utterance_id"), event.get("text"), event.get("final")
        committed = event.get("committed", "")
        if (not isinstance(utterance, str) or not UTTERANCE_ID.fullmatch(utterance)
                or not isinstance(text, str) or len(text) > MAX_DEVICE_TEXT_CHARS
                or not isinstance(committed, str) or len(committed) > len(text) or type(final) is not bool):
            raise DeviceTranscriptError("Invalid device transcript")
        self._admit_rate()
        if utterance in self._finished:
            # A repeated final (retry after a dropped reply) changes nothing.
            return False
        if utterance != self._utterance:
            if len(self._finished) >= 4096:
                raise DeviceTranscriptError("Too many device utterances")
            self._utterance, self._sent = utterance, ""
        text = " ".join(text.split())
        # Without revisions only words the device will not change again are sent.
        visible = text if (self._revisions or final) else " ".join(committed.split())
        if visible and not self._sent:
            self._emit("turn.start")
        if visible.startswith(self._sent):
            delta = visible[len(self._sent):]
            if delta:
                self._emit("transcription.text.delta", text=delta)
                self._sent = visible
        elif self._revisions:
            self._emit("transcription.text.revision", previous_text=self._sent, text=visible)
            self._sent = visible
        # Without revisions, committed words never change on the device; a
        # final that disagrees keeps the words already delivered.
        if final:
            self._finished.add(utterance)
            self._utterance = None
            if self._sent:
                self._emit("turn.end", device_final=True)
            self._sent = ""
        return bool(text)
