"""Read one socket's frames ahead of its serial handler loop.

The main socket handles frames one at a time, and a frame such as a draft
delete or an embed store can take a second or more. A sent turn's own context
frames (routing and details) are sent right after the turn and its side frames,
so in strict order they wait behind all of them before the model can start.

This reader keeps receiving while a handler runs. The loop still takes frames
in order, except that a turn context frame is taken before ordinary frames
received ahead of it. It never passes a ``chat_turn_admit`` frame, so a context
frame is never handled before the turn it belongs to; it goes through the same
handler and checks as before. Delivery of a receive failure (disconnect, bad
frame) keeps its place after the frames read before it.
"""

from __future__ import annotations

import asyncio
import time
from collections import deque
from typing import Any, Awaitable, Callable

CONTEXT_FRAMES = frozenset({"chat_turn_context_ready", "chat_turn_context_failed"})
TURN_FRAMES = frozenset({"chat_turn_admit"})
READ_AHEAD_LIMIT = 64


def _frame_type(frame: Any) -> Any:
    return frame.get("type") if isinstance(frame, dict) else None


class FrameReadAhead:
    """Receives frames in the background; ``next`` hands them to the loop."""

    def __init__(self, receive: Callable[[], Awaitable[Any]], limit: int = READ_AHEAD_LIMIT) -> None:
        self._receive = receive
        self._limit = limit
        self._frames: deque[Any] = deque()
        self._failure: BaseException | None = None
        self._arrived = asyncio.Event()
        self._room = asyncio.Event()
        self._task: asyncio.Task[None] | None = None
        # Epoch ms each queued frame came off the socket, by frame identity, so
        # a latency timeline can separate socket wait from handler time.
        self._received_ms: dict[int, int] = {}
        self.last_received_ms: int | None = None

    def start(self) -> None:
        if self._task is None:
            self._task = asyncio.create_task(self._read())

    async def _read(self) -> None:
        try:
            while True:
                while len(self._frames) >= self._limit:
                    self._room.clear()
                    await self._room.wait()
                frame = await self._receive()
                self._received_ms[id(frame)] = int(time.time() * 1000)
                self._frames.append(frame)
                self._arrived.set()
        except asyncio.CancelledError:
            raise
        except BaseException as failure:  # handed to the loop in order, never swallowed
            self._failure = failure
            self._arrived.set()

    def _next_index(self) -> int:
        for index, frame in enumerate(self._frames):
            kind = _frame_type(frame)
            if kind in TURN_FRAMES:
                break
            if kind in CONTEXT_FRAMES:
                return index
        return 0

    async def next(self) -> Any:
        """Return the next frame to handle, or raise the receive failure."""
        self.start()
        while True:
            if self._frames:
                index = self._next_index()
                frame = self._frames[index]
                del self._frames[index]
                self.last_received_ms = self._received_ms.pop(id(frame), None)
                self._room.set()
                return frame
            if self._failure is not None:
                raise self._failure
            self._arrived.clear()
            await self._arrived.wait()

    async def close(self) -> None:
        if self._task is not None and not self._task.done():
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
