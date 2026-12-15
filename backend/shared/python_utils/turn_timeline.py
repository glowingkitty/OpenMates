"""One latency timeline per chat turn, for dev and CI benchmarks.

Browser marks, API frame logs and worker logs used three keys (turn hash, task
id, browser clock), so no single run could say where the time of a Project edit
went (docs/proposals/project-edit-latency.md, step 0). This module records
server marks for one turn under its turn id, as wall-clock epoch milliseconds,
so a benchmark can join them with its own browser marks on the same host.

Only the first value of a mark is kept, so a mark inside a loop records its
first occurrence. Marks carry stage names and times only, never content. The
timeline is written only in development runtimes (the dev server and the
isolated CI stack); everywhere else every call is a no-op. It is ephemeral
benchmark data in the cache with a short lifetime and has no database copy:
a missing timeline only means the benchmark prints fewer server marks.

Usage: bind the turn once per task (``bind_turn``), then call ``mark(name)``
anywhere in that task tree. ``mark`` never blocks the caller; the write runs
in the background and a failed write is logged.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import os
import re
import time
from contextvars import ContextVar
from typing import Any

logger = logging.getLogger(__name__)

KEY_PREFIX = "turn_timeline:v1:"
TTL_SECONDS = 900
MAX_MARKS = 192
OWNER_FIELD = "_owner"
# A message id whose turn has its own id points at that turn (clients such as the
# Rust core use separate turn and message ids; a benchmark knows the message id).
TURN_FIELD = "_turn"
_MARK_NAME = re.compile(r"^[a-z][a-z0-9_:]{0,63}$")
_ENABLED_ENVIRONMENTS = frozenset({"development", "dev"})

_current: ContextVar[tuple[str, str] | None] = ContextVar("turn_timeline_current", default=None)
_pending: set[asyncio.Task[Any]] = set()
_cache: Any = None


def enabled() -> bool:
    """True only in development runtimes (dev server and the isolated CI stack)."""
    return os.getenv("SERVER_ENVIRONMENT") in _ENABLED_ENVIRONMENTS


def owner_digest(user_id: str) -> str:
    """The owner check stores a digest, never the user id itself."""
    return hashlib.sha256(f"turn-timeline:{user_id}".encode()).hexdigest()[:32]


def now_ms() -> int:
    return int(time.time() * 1000)


def monotonic_to_ms(monotonic_at: float) -> int:
    """Convert a ``time.monotonic()`` stamp taken in this process to epoch ms."""
    return int((time.time() - (time.monotonic() - monotonic_at)) * 1000)


def perf_counter_to_ms(perf_at: float) -> int:
    """Convert a ``time.perf_counter()`` stamp taken in this process to epoch ms."""
    return int((time.time() - (time.perf_counter() - perf_at)) * 1000)


def request_turn_id(request: Any) -> str | None:
    """The turn id of an AI request, with the precedence the turn metadata uses."""
    return (getattr(request, "client_context_turn_id", None) or getattr(request, "recovery_turn_id", None)
            or getattr(request, "message_id", None))


def bind_request(request: Any) -> None:
    """Bind the current task to the turn of an AI request."""
    bind_turn(request_turn_id(request), getattr(request, "user_id", None))


def bind_turn(turn_id: str | None, user_id: str | None) -> None:
    """Bind the current task (and the tasks it starts later) to one turn."""
    if not enabled() or not turn_id or not user_id:
        return
    _current.set((str(turn_id), owner_digest(str(user_id))))


def bound_turn_id() -> str | None:
    current = _current.get()
    return current[0] if current else None


def mark(name: str, at_ms: int | None = None, *, turn_id: str | None = None, user_id: str | None = None) -> None:
    """Record ``name`` for the bound turn (or the given one) without blocking."""
    if not enabled():
        return
    if turn_id and user_id:
        target = (str(turn_id), owner_digest(str(user_id)))
    else:
        target = _current.get()
    if target is None:
        return
    if not _MARK_NAME.match(name):
        raise ValueError(f"Invalid turn timeline mark name: {name!r}")
    stamp = at_ms if at_ms is not None else now_ms()
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        logger.debug("Turn timeline mark %s skipped: no running event loop", name)
        return
    task = loop.create_task(_write(target[0], target[1], name, stamp))
    _pending.add(task)
    task.add_done_callback(_settle)


def alias(message_id: str, turn_id: str, user_id: str) -> None:
    """Let the owner read the turn's timeline by its user message id, without blocking."""
    if not enabled() or str(message_id) == str(turn_id):
        return
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        logger.debug("Turn timeline alias skipped: no running event loop")
        return
    task = loop.create_task(_write(str(message_id), owner_digest(str(user_id)), TURN_FIELD, str(turn_id)))
    _pending.add(task)
    task.add_done_callback(_settle)


async def resolve_turn(message_id: str, user_id: str) -> str:
    """The turn a user message id was aliased to by its owner, else the message id itself."""
    if not enabled():
        return str(message_id)
    client = await _client()
    if client is None:
        return str(message_id)
    owner, target = await client.hmget(f"{KEY_PREFIX}{message_id}", OWNER_FIELD, TURN_FIELD)
    owner = owner.decode() if isinstance(owner, bytes) else owner
    target = target.decode() if isinstance(target, bytes) else target
    if owner != owner_digest(str(user_id)) or not target:
        return str(message_id)
    return target


def _settle(task: asyncio.Task[Any]) -> None:
    _pending.discard(task)
    if not task.cancelled() and task.exception() is not None:
        logger.warning("Turn timeline write failed: %s", type(task.exception()).__name__)


async def _client() -> Any:
    global _cache
    if _cache is None:
        from backend.core.api.app.services.cache_base import CacheServiceBase

        _cache = CacheServiceBase()
    return await _cache.client


async def _write(turn_id: str, owner: str, name: str, stamp: int | str) -> None:
    client = await _client()
    if client is None:
        logger.debug("Turn timeline mark %s skipped: cache unavailable", name)
        return
    key = f"{KEY_PREFIX}{turn_id}"
    pipe = client.pipeline(transaction=False)
    pipe.hsetnx(key, OWNER_FIELD, owner)
    pipe.hsetnx(key, name, stamp)
    pipe.hlen(key)
    pipe.expire(key, TTL_SECONDS)
    _, _, size, _ = await pipe.execute()
    if size > MAX_MARKS + 1:
        await client.hdel(key, name)


async def read(turn_id: str, user_id: str, *, _following: bool = False) -> dict[str, int] | None:
    """Return the turn's marks for its owner, or None (unknown turn or other owner).

    ``turn_id`` may also be the turn's user message id when an alias was recorded.
    """
    if not enabled():
        return None
    client = await _client()
    if client is None:
        raise RuntimeError("cache unavailable")
    raw = await client.hgetall(f"{KEY_PREFIX}{turn_id}")
    fields = {key.decode() if isinstance(key, bytes) else key: value for key, value in raw.items()}
    owner = fields.pop(OWNER_FIELD, None)
    owner = owner.decode() if isinstance(owner, bytes) else owner
    if owner is None or owner != owner_digest(user_id):
        return None
    target = fields.pop(TURN_FIELD, None)
    marks = {name: int(value) for name, value in fields.items()}
    if target is not None and not _following:
        # Voice records endpoint and transcription under the server-issued
        # message id before the client admits the turn under its own id.
        target = target.decode() if isinstance(target, bytes) else target
        turn_marks = await read(target, user_id, _following=True)
        if turn_marks is None:
            return None
        return {**turn_marks, **{name: min(stamp, turn_marks.get(name, stamp)) for name, stamp in marks.items()}}
    return marks


async def flush() -> None:
    """Wait for pending writes (tests and graceful shutdown)."""
    if _pending:
        await asyncio.gather(*list(_pending), return_exceptions=True)
