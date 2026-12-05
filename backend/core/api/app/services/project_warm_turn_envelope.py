"""Short-lived Vault ciphertext for a direct, already-admitted Project turn.

The durable outbox still owns turn identity and recovery. The worker must
validate the live Focus and use the existing durable claim before inference.
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from backend.core.api.app.services.project_warm_session_directory import (
    WarmProjectLease,
    WarmProjectScope,
)

_MAX_BYTES = 512 * 1024
_TTL_SECONDS = 30

_PUT = """
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
return redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[3], 'NX')
"""

_LOAD = """
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return nil end
return redis.call('GET', KEYS[2])
"""


@dataclass(frozen=True, slots=True)
class WarmProjectTurn:
    task_id: UUID
    outbox_id: UUID
    turn_id: UUID

    @property
    def key(self) -> str:
        return "ai:{warm-project}:turn:" + self.task_id.hex

    def binding(self, scope: WarmProjectScope, lease: WarmProjectLease) -> dict[str, str]:
        return {
            "scope": scope.key,
            "lease": lease.record,
            "task_id": self.task_id.hex,
            "outbox_id": self.outbox_id.hex,
            "turn_id": self.turn_id.hex,
        }


class WarmProjectTurnEnvelope:
    """Supply the retained worker with an exact copy of the prepared invocation."""

    def __init__(self, redis: Any, encryption: Any) -> None:
        self.redis = redis
        self.encryption = encryption

    async def put(
        self, turn: WarmProjectTurn, scope: WarmProjectScope, lease: WarmProjectLease,
        vault_key_id: str, invocation: dict[str, Any],
    ) -> bool:
        if not vault_key_id or lease.activation_id != scope.activation_id:
            return False
        envelope = json.dumps(
            {"binding": turn.binding(scope, lease), "invocation": invocation},
            separators=(",", ":"), allow_nan=False,
        )
        if len(envelope.encode()) > _MAX_BYTES:
            return False
        ciphertext, _version = await self.encryption.encrypt_with_user_key(envelope, vault_key_id)
        if not isinstance(ciphertext, str) or not ciphertext.startswith("vault:v"):
            return False
        return bool(await self.redis.eval(
            _PUT, 2, scope.key, turn.key, lease.record, ciphertext, _TTL_SECONDS,
        ))

    async def load(
        self, turn: WarmProjectTurn, scope: WarmProjectScope, lease: WarmProjectLease,
        vault_key_id: str,
    ) -> dict[str, Any] | None:
        if not vault_key_id or lease.activation_id != scope.activation_id:
            return None
        ciphertext = await self.redis.eval(_LOAD, 2, scope.key, turn.key, lease.record)
        if isinstance(ciphertext, bytes):
            try:
                ciphertext = ciphertext.decode("ascii")
            except UnicodeError:
                return None
        if not isinstance(ciphertext, str) or not ciphertext.startswith("vault:v"):
            return None
        plaintext = await self.encryption.decrypt_with_user_key(ciphertext, vault_key_id)
        if not isinstance(plaintext, str) or len(plaintext.encode()) > _MAX_BYTES:
            return None
        try:
            envelope = json.loads(plaintext)
        except (ValueError, RecursionError):
            return None
        if not isinstance(envelope, dict) or envelope.get("binding") != turn.binding(scope, lease):
            return None
        invocation = envelope.get("invocation")
        return invocation if isinstance(invocation, dict) else None
