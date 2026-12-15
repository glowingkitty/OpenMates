"""Per-connection queue for the encrypted chat model preference frames.

A socket handles its frames one after another. Choosing a model (also through
an ``@model`` mention in the composer) saves the encrypted preference just
before the user sends; that save checks chat scope and writes Directus, which
held the socket for about a second, and the send's privacy snapshot and turn
admission queued behind it (TASK-4218).

The preference is opaque ciphertext the server never reads: a turn carries its
model selection in its own request, and the stored row is a versioned
compare-and-set record for the user/chat pair. So its get and update frames run
here, off the receive loop, one after another in the order the client sent
them; every other frame goes on at once. The handler answers each frame itself,
including its errors and version conflicts.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable

logger = logging.getLogger(__name__)

PREFERENCE_FRAMES = frozenset({"get_chat_model_preference", "update_chat_model_preference"})


class ChatModelPreferenceLane:
    """Serial background handling of one socket's frames of one kind, off its receive loop."""

    def __init__(self, label: str = "Chat model preference") -> None:
        self._tail: asyncio.Task[None] | None = None
        self._label = label

    def submit(self, handle: Callable[[], Awaitable[None]]) -> asyncio.Task[None]:
        previous = self._tail

        async def run() -> None:
            if previous is not None:
                # The earlier frame already answered its client; its outcome
                # never changes this one.
                await asyncio.wait([previous])
            await handle()

        task = asyncio.ensure_future(run())
        task.add_done_callback(lambda done: _log_failure(done, self._label))
        self._tail = task
        return task


def _log_failure(task: asyncio.Task[None], label: str) -> None:
    if task.cancelled() or task.exception() is None:
        return
    error = task.exception()
    logger.error("%s frame failed outside its handler: %s", label, error, exc_info=error)
