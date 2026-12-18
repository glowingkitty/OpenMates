"""Development diagnostic: log where the API event loop is blocked.

A daemon thread pings the loop every 50 ms. When a ping is not answered within
the threshold, it captures the loop thread's current Python stack once and logs
file:line:function frames only (no locals, arguments or payloads), so request
and chat content never reaches the log. Enabled only in development.
"""

from __future__ import annotations

import asyncio
import logging
import sys
import threading
import time
import traceback

logger = logging.getLogger(__name__)

STALL_THRESHOLD_SECONDS = 0.1
PING_INTERVAL_SECONDS = 0.05
MAX_FRAMES = 14


def _stack_summary(frame) -> str:
    frames = traceback.extract_stack(frame)[-MAX_FRAMES:]
    return " < ".join(
        f"{entry.filename.rsplit('/backend/', 1)[-1]}:{entry.lineno}:{entry.name}"
        for entry in reversed(frames)
    )


def start_event_loop_stall_probe(loop: asyncio.AbstractEventLoop) -> threading.Thread:
    """Start the probe for the running loop; returns the daemon thread."""
    loop_thread_id = threading.get_ident()

    def watch() -> None:
        while not loop.is_closed():
            answered = threading.Event()
            sent_at = time.monotonic()
            try:
                loop.call_soon_threadsafe(answered.set)
            except RuntimeError:
                return  # The loop closed between checks.
            if answered.wait(STALL_THRESHOLD_SECONDS):
                time.sleep(PING_INTERVAL_SECONDS)
                continue
            frame = sys._current_frames().get(loop_thread_id)
            stack = _stack_summary(frame) if frame is not None else "unavailable"
            answered.wait()
            logger.warning("Event loop stall stall_ms=%.0f stack=%s",
                           (time.monotonic() - sent_at) * 1000, stack)

    thread = threading.Thread(target=watch, name="event-loop-stall-probe", daemon=True)
    thread.start()
    return thread
