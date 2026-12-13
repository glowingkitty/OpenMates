"""Read synchronous provider SDK streams without blocking the event loop.

Provider SDK clients that are synchronous (Anthropic direct, Bedrock) wait on the
network inside each call and each stream read. Run there, they stall every other
task of the loop (turn handoff, Project reads, the safety check beside the stream).
"""

from __future__ import annotations

import asyncio
from typing import Any, AsyncIterator

_STREAM_END = object()


async def events_off_loop(stream: Any) -> AsyncIterator[Any]:
    """Yield a synchronous stream's events, reading each one in a worker thread.

    Events keep their order: the next read starts only after the previous event
    was consumed. A stream left early (cancel, error) is closed.
    """
    events = iter(stream)
    try:
        while (event := await asyncio.to_thread(next, events, _STREAM_END)) is not _STREAM_END:
            yield event
    finally:
        close = getattr(stream, "close", None)
        if callable(close):
            await asyncio.to_thread(close)
