"""Revocation epochs that let a warm Project session keep its checked rights.

A warm session verifies focus, upload consent and Project sources once and
records the epochs below. Every write that can revoke or change those rights
bumps the owner's epoch (consent, focus changes, account deletion) or the
Project's epoch (settings, archive, delete, move, sources). A per-edit compare
of two Redis keys then replaces three Directus reads. Any Redis error reads as
"unknown", which callers must treat as a full re-check.
"""

from __future__ import annotations

import hashlib
import logging
from dataclasses import dataclass
from typing import Any

from redis.exceptions import RedisError

logger = logging.getLogger(__name__)

EPOCH_TTL_SECONDS = 7 * 24 * 3600
WarmRightsEpoch = tuple[str, str]


@dataclass(frozen=True, slots=True)
class WarmProjectRights:
    """Rights checked at an epoch: the verified Personal focus identity.

    ``focus_rows`` are the Project and settings rows the full check authorized,
    keyed by the exact live focus entry they were read for (focus_read_key).
    They stand for those reads only while the epochs are unchanged.
    """

    epoch: WarmRightsEpoch
    focus: tuple[str, ...]
    focus_rows: tuple[str, dict, dict] | None = None


def _digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def _user_key(user_id: str) -> str:
    return f"warm_rights_epoch:v1:user:{_digest(user_id)}"


def _project_key(project_id: str) -> str:
    return f"warm_rights_epoch:v1:project:{_digest(project_id)}"


async def _bump(cache: Any, key: str) -> None:
    if cache is None:
        # A service built without a cache has no warm sessions to invalidate.
        return
    try:
        client = await cache.client
        async with client.pipeline(transaction=True) as pipe:
            pipe.incr(key)
            pipe.expire(key, EPOCH_TTL_SECONDS)
            await pipe.execute()
    except RedisError:
        # The write that revoked the right is already durable. Warm turns still
        # pass the routing admission, the focus-key compare and the durable claim.
        logger.error("Warm rights epoch bump failed; warm sessions may keep stale rights until idle expiry")


async def bump_user_rights(cache: Any, user_id: str) -> None:
    """Invalidate every warm session's cached rights for this account."""
    await _bump(cache, _user_key(user_id))


async def bump_project_rights(cache: Any, project_id: str) -> None:
    """Invalidate every warm session's cached rights for this Project."""
    await _bump(cache, _project_key(project_id))


async def read_rights_epoch(cache: Any, user_id: str, project_id: str) -> WarmRightsEpoch | None:
    """Return the current epochs, or None when they cannot be read (fail closed)."""
    try:
        client = await cache.client
        user, project = await client.mget(_user_key(user_id), _project_key(project_id))
    except RedisError:
        return None
    return _text(user), _text(project)


def _text(value: Any) -> str:
    return value.decode() if isinstance(value, bytes) else str(value or 0)
