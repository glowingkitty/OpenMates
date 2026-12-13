"""Hand a just-received Project edit message to its warm worker before admission.

The API calls `offer_warm_prime` the moment a saved Personal edit frame
arrives, beside the durable admission. The worker owning the chat's warm
session may start the model call early from that message ("prime"); the
admitted turn later adopts that call only when every model input is
identical, and shows nothing before its own durable claim. A prime therefore
grants no authority: it carries only the user's own message, sealed with the
user's Vault key, and is fenced to the exact live lease like a turn envelope.
"""
from __future__ import annotations

import hashlib
import json
import logging
from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4

from redis.exceptions import RedisError

from backend.core.api.app.services.project_warm_session_directory import (
    WarmProjectLease,
    WarmProjectScope,
    WarmProjectSessionDirectory,
)

logger = logging.getLogger(__name__)

PRIME_SIGNAL = "prime:"
_MAX_CONTENT_CHARS = 32_000
_TTL_SECONDS = 30
_PUT = """
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
return redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[3], 'NX')
"""
_TAKE = """
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return nil end
return redis.call('GETDEL', KEYS[2])
"""


@dataclass(frozen=True, slots=True)
class WarmPrime:
    """The user's message as offered to the worker; no identity beyond the frame's."""

    message_id: str
    content: str


def _key(prime_id: UUID) -> str:
    return "ai:{warm-project}:prime:" + prime_id.hex


def _binding(scope: WarmProjectScope, lease: WarmProjectLease, prime_id: UUID, message_id: str) -> dict[str, str]:
    return {"scope": scope.key, "lease": lease.record, "prime": prime_id.hex,
            "message": hashlib.sha256(message_id.encode()).hexdigest()}


def prime_signal(scope: WarmProjectScope, lease: WarmProjectLease, prime_id: UUID) -> str:
    return PRIME_SIGNAL + ":".join((scope.key, lease.session_id.hex, prime_id.hex))


def parse_prime_signal(signal: str) -> tuple[str, str, UUID] | None:
    """Return (scope key, session id hex, prime id) of a prime signal, else None."""
    if not signal.startswith(PRIME_SIGNAL):
        return None
    try:
        scope_key, session_id, prime_id = signal[len(PRIME_SIGNAL):].rsplit(":", 2)
        return scope_key, session_id, UUID(prime_id)
    except ValueError:
        return None


async def _focus_scope(cache: Any, user_id: str, chat_id: str) -> WarmProjectScope | None:
    from backend.core.api.app.services.project_write_authorization_service import (
        ProjectWriteAuthorizationService,
    )

    binding = await cache.get(ProjectWriteAuthorizationService._focus_key(user_id, chat_id))
    if not isinstance(binding, dict) or binding.get("team_id"):
        return None
    try:
        return WarmProjectScope(UUID(user_id), UUID(chat_id), UUID(str(binding.get("project_id"))),
                                UUID(str(binding.get("activation_id"))))
    except ValueError:
        return None


async def offer_warm_prime(
    cache: Any, encryption: Any, *, user_id: str, chat_id: str, message_id: str, content: object,
) -> bool:
    """Seal the message for the chat's warm worker and signal it; False when there is none."""
    from backend.apps.ai.processing.project_edit_prefetch import named_edit_path
    from backend.apps.ai.tasks.warm_project_turn import warm_project_transport_enabled

    if (not warm_project_transport_enabled() or not isinstance(content, str)
            or not content or len(content) > _MAX_CONTENT_CHARS or not named_edit_path(content)):
        return False
    try:
        scope = await _focus_scope(cache, user_id, chat_id)
        if scope is None:
            return False
        directory = WarmProjectSessionDirectory(await cache.client)
        lease = await directory.locate(scope)
        vault_key = await cache.get_user_vault_key_id(user_id) if lease is not None else None
        if lease is None or not vault_key:
            return False
        prime_id = uuid4()
        plaintext = json.dumps({"binding": _binding(scope, lease, prime_id, message_id),
                                "message_id": message_id, "content": content},
                               separators=(",", ":"), allow_nan=False)
        ciphertext, _version = await encryption.encrypt_with_user_key(plaintext, vault_key)
        if not isinstance(ciphertext, str) or not ciphertext.startswith("vault:v"):
            return False
        if not await directory.redis.eval(_PUT, 2, scope.key, _key(prime_id), lease.record,
                                          ciphertext, _TTL_SECONDS):
            return False
        return await directory.publish_if_owned(scope, lease, lease.address.channel,
                                                prime_signal(scope, lease, prime_id))
    except RedisError as error:
        # Priming is optional: the admitted turn runs the ordinary path without it.
        logger.info("[project_warm_session] prime unavailable cause=%s", type(error).__name__)
        return False


async def take_warm_prime(
    redis: Any, encryption: Any, scope: WarmProjectScope, lease: WarmProjectLease,
    prime_id: UUID, vault_key_id: str,
) -> WarmPrime | None:
    """Open a prime once, only for the exact live lease it was sealed for."""
    if not vault_key_id or lease.activation_id != scope.activation_id:
        return None
    ciphertext = await redis.eval(_TAKE, 2, scope.key, _key(prime_id), lease.record)
    if isinstance(ciphertext, bytes):
        ciphertext = ciphertext.decode("ascii", "replace")
    if not isinstance(ciphertext, str) or not ciphertext.startswith("vault:v"):
        return None
    plaintext = await encryption.decrypt_with_user_key(ciphertext, vault_key_id)
    try:
        sealed = json.loads(plaintext) if isinstance(plaintext, str) else None
    except (ValueError, RecursionError):
        return None
    if not isinstance(sealed, dict):
        return None
    message_id, content = sealed.get("message_id"), sealed.get("content")
    if (not isinstance(message_id, str) or not isinstance(content, str)
            or sealed.get("binding") != _binding(scope, lease, prime_id, message_id)):
        return None
    return WarmPrime(message_id, content)
