"""Per-connection lane for client-encrypted post-processing metadata writes.

A socket handles its frames one after another. The previous turn's
post-processing metadata (follow-up suggestions, tags, summary) usually arrives
at the moment the user sends the next message, and its durable Directus write
takes most of a second. Read-only send preparation on the same socket (the
privacy snapshot and the chat model preference) must not queue behind it.

The lane runs those writes (and a recovered metadata job's write, which
touches the same chat metadata) in the background, one after another. Only the frames in
``FRAMES_THAT_MAY_PASS`` are handled while a write is still running; every
other frame first waits for the lane, so chat metadata and every other chat
mutation keep the exact order the client sent them in.

A turn's own frames (``TURN_FRAMES``) also pass: admission never reads the
lane's writes, which are client ciphertext with their own ``metadata_v`` and
``title_v`` and never touch ``messages_v``. A frame that does wait blocks the
receive loop, so the lane only takes writes the next turn would otherwise wait
for inline anyway. A failed write closes the socket, as an inline failure did.

``store_embed`` and ``store_embed_diff`` writes join the lane (after
``store_embed_keys``, in client order) because admission never reads them:
they write only the embeds / embed_diffs rows and their cache entries, never
chat ``messages_v`` or chat metadata versions, which are all admission checks
and locks. The one chat-facing step, closing a direct-skill intent
(``complete_authorized_direct_by_embed``), flips only that intent's state and
the admission transaction does not read it. A ``store_embed`` that carries a
recovery bundle (``recovery_record_id``, key wrappers or message id) is
different: it runs the recovery transaction against the chat and its message,
so it is handled inline after ``drain()`` (see ``carries_recovery_bundle``).
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable

logger = logging.getLogger(__name__)

# Durable chat metadata writes that run on the lane, in the order received:
# the previous turn's post-processing result and a recovered metadata job.
# Wrapped embed key writes (``store_embed_keys``) arrive after each turn and
# take one to three seconds; admission reads only the wrappers carried inside
# its own message, never these rows, so the next turn's frames may pass them.
LANE_FRAMES = frozenset({"update_post_processing_metadata", "metadata_job_persist", "store_embed_keys",
                        "store_embed", "store_embed_diff"})
# Read-only (or independent per-user preference) frames that never touch chat
# versions or chat metadata. The warmups only fill read caches. The lifecycle
# and active-chat frames change presence, foreground state and the last-opened
# chat; holding them also held the privacy snapshot queued behind them on the
# socket (1.7 s before a warm Project edit, TASK-4218).
FRAMES_THAT_MAY_PASS = frozenset({
    "personal_send_context_snapshot",
    "get_chat_model_preference",
    "update_chat_model_preference",
    "chat_metadata_warmup",
    "workflow_metadata_warmup",
    "native_client_lifecycle",
    "set_active_chat",
    "ping",
})
# A sent turn's admission and context frames; they never wait for a lane write.
TURN_FRAMES = frozenset({"chat_turn_admit", "chat_turn_context_ready", "chat_turn_context_failed"})
RECOVERY_BUNDLE_FIELDS = ("recovery_record_id", "recovery_key_wrappers", "recovery_message_id")


def carries_recovery_bundle(payload: object) -> bool:
    """True when a store_embed frame runs the chat recovery transaction."""
    return isinstance(payload, dict) and any(payload.get(field) is not None for field in RECOVERY_BUNDLE_FIELDS)


class BackgroundMetadataLane:
    """Serial background writes that later chat frames wait for."""

    def __init__(self, on_failure: Callable[[BaseException], Awaitable[None]]) -> None:
        self._tail: asyncio.Task[None] | None = None
        self._on_failure = on_failure

    def submit(self, write: Callable[[], Awaitable[None]]) -> None:
        previous = self._tail

        async def run() -> None:
            if previous is not None:
                await previous
            await write()

        task = asyncio.ensure_future(run())
        task.add_done_callback(self._report)
        self._tail = task

    def _report(self, task: asyncio.Task[None]) -> None:
        if task.cancelled() or task.exception() is None:
            return
        # A chained task re-raises its predecessor's failure; close once.
        if task is not self._tail:
            return
        error = task.exception()
        logger.error("Background post-processing metadata write failed: %s", error, exc_info=error)
        asyncio.ensure_future(self._on_failure(error))

    async def drain(self) -> None:
        """Wait for every pending write, for a frame that must stay ordered after them."""
        await self.before(None)

    async def before(self, message_type: str | None) -> None:
        """Wait for pending writes unless this frame may pass them."""
        if (self._tail is None or message_type in FRAMES_THAT_MAY_PASS
                or message_type in TURN_FRAMES or message_type in LANE_FRAMES):
            return
        tail = self._tail
        if not tail.done():
            started = time.perf_counter()
            await asyncio.shield(tail)
            logger.info("Metadata lane held frame type=%s ms=%.1f", message_type,
                        (time.perf_counter() - started) * 1000)
        if self._tail is tail:
            self._tail = None
        if tail.exception() is not None:
            raise tail.exception()
