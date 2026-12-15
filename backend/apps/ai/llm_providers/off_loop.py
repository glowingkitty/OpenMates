"""Read synchronous provider SDK streams without blocking the event loop.

Provider SDK clients that are synchronous (Anthropic direct, Bedrock) wait on the
network inside each call and each stream read. Run there, they stall every other
task of the loop (turn handoff, Project reads, the safety check beside the stream).
"""

from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
import contextvars
import functools
from typing import Any, AsyncIterator, Callable, TypeVar

_STREAM_END = object()
_T = TypeVar("_T")

# Each open stream holds one thread while it waits for its next event. The
# loop's default pool has only CPU count + 4 threads and is shared with all
# other `to_thread` work, so a few concurrent streams of one turn (answer,
# speculative edit, safety check, title, suggestions) made a new call wait for
# a free thread before it was even sent. These threads only wait on the
# network, so a large pool of its own costs little.
_PROVIDER_IO = ThreadPoolExecutor(max_workers=64, thread_name_prefix="provider-io")


async def call_off_loop(function: Callable[..., _T], /, *args: Any, **kwargs: Any) -> _T:
    """Run a blocking provider call in the provider pool, like `asyncio.to_thread`.

    The caller's context variables are visible in the call, as with `to_thread`.
    """
    loop = asyncio.get_running_loop()
    context = contextvars.copy_context()
    return await loop.run_in_executor(
        _PROVIDER_IO, functools.partial(context.run, function, *args, **kwargs))


async def events_off_loop(stream: Any) -> AsyncIterator[Any]:
    """Yield a synchronous stream's events, reading each one in a worker thread.

    Events keep their order: the next read starts only after the previous event
    was consumed. A stream left early (cancel, error) is closed.
    """
    events = iter(stream)
    try:
        while (event := await call_off_loop(next, events, _STREAM_END)) is not _STREAM_END:
            yield event
    finally:
        close = getattr(stream, "close", None)
        if callable(close):
            await call_off_loop(close)
