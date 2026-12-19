"""Helpers that let independent main-processor prelude reads overlap.

The main processor awaits several independent reads (pending memories, diffable
embed detection, reply references) one after another. These helpers start a read
early and let the consumer await its result at the original position, so the
consumer order and error propagation stay unchanged.
"""

import asyncio
import logging
from typing import Any, Awaitable, Callable, Mapping

logger = logging.getLogger(__name__)


def start_prelude_read(coro: Awaitable[Any], *, name: str, log_prefix: str) -> "asyncio.Future[Any]":
    """Start `coro` now; its exception is raised where the result is awaited.

    If the turn ends before the result is awaited, the exception is logged
    instead of being lost as an unretrieved task exception.
    """
    task = asyncio.ensure_future(coro)

    def _report_unawaited(done: "asyncio.Future[Any]") -> None:
        if done.cancelled():
            return
        error = done.exception()
        if error is not None and not getattr(done, "_prelude_result_awaited", False):
            logger.warning("%s Prelude read %s failed before it was awaited: %s", log_prefix, name, error)

    task.add_done_callback(_report_unawaited)
    return task


async def await_prelude_read(task: "asyncio.Future[Any]") -> Any:
    """Await a started read; marks it consumed so its error is raised, not logged."""
    task._prelude_result_awaited = True  # type: ignore[attr-defined]  # marker read by the done callback
    return await task


async def decrypt_entries_concurrently(
    entries: Mapping[str, Any], decrypt_one: Callable[[str, Any], Awaitable[Any]],
) -> list[tuple[str, Any]]:
    """Run per-entry decrypts together; results come back in entry order.

    `decrypt_one` owns its own error handling, exactly as the serial loop did.
    """
    keys = list(entries)
    results = await asyncio.gather(*(decrypt_one(key, entries[key]) for key in keys))
    return list(zip(keys, results))
