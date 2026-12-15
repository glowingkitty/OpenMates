"""Development-only report of code that holds the API's single event loop.

The API serves every socket of a server from one asyncio loop. On the dev
server even a ``ping`` frame waited 0.8 s during the warm-edit benchmark
(TASK-4218), so something ran on the loop without yielding. This watchdog
answers what: a loop task records a heartbeat every 50 ms, and a daemon thread
logs the loop thread's current stack once when the heartbeat is late by more
than the threshold. Stacks contain code locations only, never variables.

It runs only when ``SERVER_ENVIRONMENT`` is ``development``; production never
starts the thread.
"""

from __future__ import annotations

import asyncio
import logging
import os
import sys
import threading
import time
import traceback

logger = logging.getLogger(__name__)

HEARTBEAT_SECONDS = 0.05
DEFAULT_THRESHOLD_MS = 250.0


class EventLoopWatchdog:
    """Heartbeat on the loop plus a sampler thread that reports one stack per stall."""

    def __init__(self, threshold_ms: float = DEFAULT_THRESHOLD_MS) -> None:
        self.threshold = threshold_ms / 1000
        self._beat = time.monotonic()
        self._loop_thread_id: int | None = None
        self._stop = threading.Event()
        self._task: asyncio.Task[None] | None = None
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        self._loop_thread_id = threading.get_ident()
        self._beat = time.monotonic()
        self._task = asyncio.get_running_loop().create_task(self._heartbeat())
        self._thread = threading.Thread(target=self._watch, name="event-loop-watchdog", daemon=True)
        self._thread.start()

    async def stop(self) -> None:
        self._stop.set()
        if self._task is not None:
            self._task.cancel()
            await asyncio.gather(self._task, return_exceptions=True)

    async def _heartbeat(self) -> None:
        while True:
            self._beat = time.monotonic()
            await asyncio.sleep(HEARTBEAT_SECONDS)

    def stalled_stack(self) -> str | None:
        """The loop thread's stack when the heartbeat is late, else None."""
        if time.monotonic() - self._beat < self.threshold or self._loop_thread_id is None:
            return None
        frame = sys._current_frames().get(self._loop_thread_id)
        if frame is None:
            return None
        return "".join(traceback.format_stack(frame, limit=25))

    def _watch(self) -> None:
        reported_beat = None
        while not self._stop.wait(HEARTBEAT_SECONDS):
            beat = self._beat
            if beat == reported_beat:
                continue
            stack = self.stalled_stack()
            if stack is not None:
                reported_beat = beat
                logger.warning("Event loop held for over %.0f ms; loop thread stack:\n%s",
                               self.threshold * 1000, stack)


def start_dev_event_loop_watchdog() -> EventLoopWatchdog | None:
    if os.getenv("SERVER_ENVIRONMENT", "").strip().lower() != "development":
        return None
    watchdog = EventLoopWatchdog()
    watchdog.start()
    logger.info("Event loop watchdog started (threshold %.0f ms)", watchdog.threshold * 1000)
    return watchdog
