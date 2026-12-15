"""A call-scoped ElevenLabs transport with one independently drained stream per reply."""
from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from contextlib import suppress
import json
from time import monotonic
from typing import Any
from uuid import uuid4

import aiohttp

from backend.shared.providers.elevenlabs.realtime import (
    ELEVENLABS_REALTIME_PCM_URL,
    ELEVENLABS_REALTIME_URL,
    MAX_EVENT_BYTES,
    ElevenLabsRealtimeError,
)
from backend.shared.providers.voice_websocket_proxy import isolated_voice_websocket_proxy

MULTI_CONTEXT_URL = ELEVENLABS_REALTIME_URL.replace("/stream-input", "/multi-stream-input")
MULTI_CONTEXT_PCM_URL = ELEVENLABS_REALTIME_PCM_URL.replace("/stream-input", "/multi-stream-input")
MAX_CONTEXTS = 2
MAX_PENDING_EVENTS = 32


class ElevenLabsCallSocket:
    """Keep the provider connection, and fence output by an unrepeatable context ID."""

    def __init__(self, *, raw_pcm: bool = False) -> None:
        self._url = MULTI_CONTEXT_PCM_URL if raw_pcm else MULTI_CONTEXT_URL
        self._http: aiohttp.ClientSession | None = None
        self._socket: aiohttp.ClientWebSocketResponse | None = None
        self._reader: asyncio.Task[None] | None = None
        self._contexts: dict[str, asyncio.Queue[str | None]] = {}
        self._closing: dict[str, float] = {}
        self._write_lock = asyncio.Lock()
        self._connection_lock = asyncio.Lock()

    async def open(self, credentials: Callable[[], Awaitable[str]]) -> None:
        """Warm the authenticated provider connection without submitting speech."""
        async with self._connection_lock:
            if self._socket is not None and not self._socket.closed:
                return
            await self._close_connection()
            http = aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=None))
            opened = False
            try:
                api_key = await credentials()
                socket = await asyncio.wait_for(http.ws_connect(
                    self._url, headers={"xi-api-key": api_key}, heartbeat=10,
                    max_msg_size=MAX_EVENT_BYTES, proxy=isolated_voice_websocket_proxy(),
                ), timeout=10)
                opened = True
            finally:
                if not opened:
                    await http.close()
            self._http, self._socket = http, socket
            self._reader = asyncio.create_task(self._read(socket))

    async def create_context(self, voice_id: str) -> tuple[str, asyncio.Queue[str | None]]:
        """Start a reply with its authorized Mate voice and an isolated event queue."""
        if any(monotonic() - started > 5 for started in self._closing.values()):
            await self.close()
            raise ElevenLabsRealtimeError("cancelled_context_stalled")
        if len(self._contexts) + len(self._closing) >= MAX_CONTEXTS:
            raise ElevenLabsRealtimeError("call_context_capacity")
        context_id = uuid4().hex
        events: asyncio.Queue[str | None] = asyncio.Queue(MAX_PENDING_EVENTS)
        self._contexts[context_id] = events
        initialized = False
        try:
            await self.send(context_id, {"voices": [voice_id]})
            initialized = True
        finally:
            if not initialized:
                self._contexts.pop(context_id, None)
        return context_id, events

    async def send(self, context_id: str, payload: dict[str, Any]) -> None:
        async with self._write_lock:
            if self._socket is None or self._socket.closed or context_id not in self._contexts:
                raise ElevenLabsRealtimeError("call_context_unavailable")
            try:
                await asyncio.wait_for(self._socket.send_json({**payload, "context_id": context_id}), 10)
            except (TimeoutError, aiohttp.ClientError, OSError, RuntimeError) as error:
                raise ElevenLabsRealtimeError("send_failed") from error

    async def finish(self, context_id: str) -> None:
        await self.send(context_id, {"close_context": True})

    async def release(self, context_id: str, *, closing: bool) -> None:
        """Discard cancelled bytes immediately and allow the provider to drain."""
        if context_id not in self._contexts:
            return
        try:
            if not closing:
                await self.finish(context_id)
        finally:
            # A terminal frame can arrive while the close frame is written.
            if self._contexts.pop(context_id, None) is not None:
                self._closing[context_id] = monotonic()

    async def _read(self, socket: aiohttp.ClientWebSocketResponse) -> None:
        try:
            async for message in socket:
                if message.type != aiohttp.WSMsgType.TEXT:
                    break
                try:
                    event = json.loads(message.data)
                except (TypeError, ValueError):
                    break
                if not isinstance(event, dict):
                    break
                context_id = event.pop("context_id", None)
                if not isinstance(context_id, str):
                    break
                final = event.get("is_final") is True
                queue = self._contexts.get(context_id)
                if queue is not None:
                    try:
                        queue.put_nowait(json.dumps(event, separators=(",", ":"), ensure_ascii=False))
                    except asyncio.QueueFull:
                        break
                if final:
                    self._contexts.pop(context_id, None)
                    self._closing.pop(context_id, None)
        finally:
            # A bounded queue terminal also covers provider errors and disconnects.
            for queue in self._contexts.values():
                if queue.full():
                    queue.get_nowait()
                queue.put_nowait(None)
            self._contexts.clear()
            self._closing.clear()
            with suppress(aiohttp.ClientError, OSError, TimeoutError):
                await asyncio.wait_for(socket.close(), 2)

    async def _close_connection(self) -> None:
        reader, self._reader = self._reader, None
        if reader is not None:
            reader.cancel()
            with suppress(asyncio.CancelledError):
                await reader
        http, self._http = self._http, None
        socket, self._socket = self._socket, None
        if socket is not None and not socket.closed:
            with suppress(aiohttp.ClientError, OSError, TimeoutError):
                await asyncio.wait_for(socket.close(), 2)
        if http is not None:
            await http.close()

    async def close(self) -> None:
        """End the provider connection on hangup without persisting audio."""
        async with self._connection_lock:
            await self._close_connection()
