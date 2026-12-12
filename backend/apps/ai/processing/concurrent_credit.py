"""The live credit check of a warm Project edit, run beside the read-only setup.

On a warm edit in a focused Project chat the personal or team credit check
(about 0.4 s: the durable, Vault-encrypted balance) used to run before the
read-only preprocessing setup that follows it. The check itself is unchanged;
only its timing moves: it starts where it ran before and is joined before the
first step that may cost money or show a result:

- before a URL safety model call,
- before the Jev decision starts,
- and when preprocessing returns, whatever path it took.

A claimed warm edit starts the check right after its durable claim
(``preprocessor.start_early_credit_check``); preprocessing then joins that same
check instead of starting a second one, and cancels it if no path joined it.

A rejection found at any join replaces the preprocessing result, so main
processing never starts for a turn the check refused. An unexpected error of
the check propagates exactly as before.
"""

from __future__ import annotations

import asyncio
from typing import Any, Awaitable, Optional


class ConcurrentCredit:
    """One credit check per preprocessing run, started early and joined once."""

    def __init__(self) -> None:
        self._task: Optional[asyncio.Task[Any]] = None
        self._rejection: Any = None
        self._settled = False

    def start(self, check: Awaitable[Any]) -> None:
        if self._task is not None or self._settled:
            raise RuntimeError("The credit check of this turn was already started")
        self._task = asyncio.ensure_future(check)

    @property
    def pending(self) -> bool:
        return self._task is not None and not self._settled

    async def settle(self) -> Any:
        """Wait for the check; return its rejection result, or None when it passed."""
        if self._task is None or self._settled:
            return self._rejection
        self._rejection = await self._task
        self._settled = True
        return self._rejection

    def cancel(self) -> None:
        """Stop a check that nobody will join (the run failed before its end)."""
        if self._task is not None and not self._task.done():
            self._task.cancel()
