"""Report event-loop stalls of the warm Project listener with the blocking code location.

Development and CI only (the turn timeline gate). A side thread watches a
heartbeat the loop updates every 50 ms; when the loop misses it for longer
than the threshold, the thread logs where the loop thread is executing:
file, line and function names only, never values, so no content is logged.
"""

from __future__ import annotations

import asyncio
import logging
import sys
import threading
import time
import traceback

from backend.shared.python_utils import turn_timeline

logger = logging.getLogger(__name__)

_BEAT_SECONDS = 0.05
_STALL_SECONDS = 0.25
_FRAMES = 14


def _where(thread_id: int) -> str:
    frame = sys._current_frames().get(thread_id)
    if frame is None:
        return "unknown"
    stack = traceback.extract_stack(frame)
    # The innermost frames show what blocks; the nearest of our own frames show who called it.
    ours = [entry for entry in stack if "/backend/" in entry.filename][-_FRAMES:]
    picked = stack[-4:] + ours

    def name(entry: traceback.FrameSummary) -> str:
        return f"{entry.name}@{entry.filename.rsplit('/', 2)[-1]}:{entry.lineno}"

    return " < ".join(name(entry) for entry in reversed(stack[-4:])) + " || " + " < ".join(
        name(entry) for entry in reversed(ours)) if picked else "unknown"


async def watch_loop_stalls(name: str) -> None:
    """Run beside a loop until cancelled; logs each stall once, with its duration."""
    if not turn_timeline.enabled():
        return
    loop_thread = threading.get_ident()
    last_beat = time.monotonic()
    stop = threading.Event()

    def watch() -> None:
        reported = None
        while not stop.wait(_BEAT_SECONDS):
            stalled = time.monotonic() - last_beat
            if stalled > _STALL_SECONDS and reported != last_beat:
                reported = last_beat
                logger.info("[loop_stall] loop=%s stalled_ms=%d at=%s", name, round(stalled * 1000), _where(loop_thread))

    watcher = threading.Thread(target=watch, name=f"loop-stall-{name}", daemon=True)
    watcher.start()
    try:
        while True:
            started = time.monotonic()
            await asyncio.sleep(_BEAT_SECONDS)
            last_beat = time.monotonic()
            late = last_beat - started - _BEAT_SECONDS
            if late > _STALL_SECONDS:
                logger.info("[loop_stall] loop=%s resumed_after_ms=%d", name, round(late * 1000))
    finally:
        stop.set()
