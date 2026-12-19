"""Read-only catalogue reads of a turn, started while Stage 1 routing runs.

The private Project Focus catalogue and the saved Workflow metadata depend only
on the request, chat and user, never on Stage 1's output. They used to run after
Stage 1 one after the other; they now start just before it and are awaited at the
same place they ran before, so a failing read raises (or is handled) exactly where
it did. Nothing here grants authority: the reads only list candidates.

When Stage 1 shows the reads are not needed (the empty-context fast path) or the
turn exits early, ``discard`` cancels them, retrieves their exceptions and puts
the discovery-complete flags back to what they were, so no task leaks and no
flag outlives a read the turn did not use.
"""

from __future__ import annotations

import asyncio
from typing import Any, Awaitable, Callable, Dict

_FLAGS = ("_private_focus_candidates_discovery_complete", "_workflow_metadata_discovery_complete")
_ABSENT = object()


class CatalogPrefetch:
    """Named read tasks started early, claimed once, and always cleaned up."""

    def __init__(self) -> None:
        self._tasks: Dict[str, asyncio.Task[Any]] = {}
        self._request: Any = None
        self._flags: Dict[str, Any] = {}
        self._flag_tasks: set[str] = set()

    def start(self, name: str, read: Awaitable[Any], request: Any, *, touches_flags: bool = True,
              eager: bool = False) -> None:
        """Start a read now. ``touches_flags`` is False for reads that never set a discovery flag.

        ``eager`` runs a coroutine to its first suspension before returning, so its
        first step precedes reads started earlier and still waiting for the loop.
        """
        if name in self._tasks:
            raise RuntimeError(f"The {name} read of this turn was already started")
        if self._request is None:
            self._request = request
            self._flags = {flag: getattr(request, flag, _ABSENT) for flag in _FLAGS}
        if touches_flags:
            self._flag_tasks.add(name)
        self._tasks[name] = (
            asyncio.Task(read, loop=asyncio.get_running_loop(), eager_start=True) if eager else asyncio.ensure_future(read)
        )

    def claim_or(self, name: str, make_read: Callable[[], Awaitable[Any]]) -> Awaitable[Any]:
        """Take the started read, or build the read inline when it was not started."""
        started = self._tasks.pop(name, None)
        return started if started is not None else make_read()

    def peek(self, name: str) -> Any:
        """The started read without taking it, or None."""
        return self._tasks.get(name)

    def claim(self, name: str) -> Any:
        """Take the started read (an awaitable) or None when it was not started."""
        return self._tasks.pop(name, None)

    @property
    def pending_names(self) -> list[str]:
        return sorted(self._tasks)

    async def discard(self) -> None:
        """Cancel unclaimed reads and restore the flags they may have set."""
        tasks = list(self._tasks.values())
        restore_flags = any(name in self._flag_tasks for name in self._tasks)
        self._tasks.clear()
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        if restore_flags:
            for flag, value in self._flags.items():
                if value is _ABSENT:
                    # Absent reads as False everywhere it is consulted.
                    setattr(self._request, flag, False)
                else:
                    setattr(self._request, flag, value)
