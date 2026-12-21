"""Internal rendezvous for an existing worker's warm Project session.

Redis holds only opaque ownership and expiry records. A notification carries
an outbox task ID, never task inputs or proof of authorization. Its consumer
must still obtain the same durable inference claim as the broker consumer.
"""
from __future__ import annotations

import hashlib
from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4

_PREFIX = "ai:{warm-project}:"
WARM_PROJECT_IDLE_SECONDS = 8 * 60
_IDLE_MS = WARM_PROJECT_IDLE_SECONDS * 1000
WARM_PROJECT_MAX_PER_WORKER = 2
_MAX_PER_HOST = 6
WARM_CHAT_IDLE_SECONDS = 3 * 60
_CHAT_LEASE_MS = 9 * 60 * 1000
_MAX_CHATS_PER_HOST = 8

_CLAIM = """
local now = redis.call('TIME')
local ms = tonumber(now[1]) * 1000 + math.floor(tonumber(now[2]) / 1000)
local old = redis.call('GET', KEYS[1])
-- Another live lease of the same activation keeps the route. A lease of another
-- activation yields: callers claim only right after verifying the live focus (a new
-- retention, or a renewal after a turn that passed that check), so the claimer's
-- activation is the current one and the older lease can never serve a turn again.
if old and old ~= ARGV[1] and string.match(old, '^[^:]*:[^:]*:([^:]*):') == ARGV[5] then return 0 end
for i = 2, 3 do
    redis.call('ZREMRANGEBYSCORE', KEYS[i], '-inf', ms)
    if old ~= ARGV[1] and not redis.call('ZSCORE', KEYS[i], KEYS[1])
            and redis.call('ZCARD', KEYS[i]) >= tonumber(ARGV[i + 1]) then return 0 end
end
redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
for i = 2, 3 do
    redis.call('ZADD', KEYS[i], ms + tonumber(ARGV[2]), KEYS[1])
    redis.call('PEXPIRE', KEYS[i], ARGV[2])
end
return 1
"""

_RELEASE = """
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
redis.call('DEL', KEYS[1])
redis.call('ZREM', KEYS[2], KEYS[1])
redis.call('ZREM', KEYS[3], KEYS[1])
return 1
"""

_NOTIFY = """
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
return redis.call('PUBLISH', ARGV[2], ARGV[3])
"""


@dataclass(frozen=True, slots=True)
class WarmProjectScope:
    """Bind ownership to one exact active Personal Project focus."""

    owner_id: UUID
    chat_id: UUID
    project_id: UUID
    activation_id: UUID

    @property
    def key(self) -> str:
        # Keep one owner for the stable chat/Project pair, even during activation changes.
        scope = self.owner_id.bytes + self.chat_id.bytes + self.project_id.bytes
        return _PREFIX + "route:" + hashlib.sha256(scope).hexdigest()


@dataclass(frozen=True, slots=True)
class WarmChatScope:
    """Reserve a worker for one saved Personal chat, with fresh authority each turn."""

    owner_id: UUID
    chat_id: UUID

    @property
    def key(self) -> str:
        return _PREFIX + "chat-route:" + hashlib.sha256(self.owner_id.bytes + self.chat_id.bytes).hexdigest()

    @property
    def activation_id(self) -> UUID:
        """Use the chat identity as the stable lease scope."""
        return self.chat_id


WarmTurnScope = WarmProjectScope | WarmChatScope


@dataclass(frozen=True, slots=True)
class WarmWorkerAddress:
    """Identify a host and a worker process incarnation."""

    host_id: UUID
    worker_id: UUID

    @property
    def channel(self) -> str:
        return _PREFIX + "worker-inbox:" + self.worker_id.hex


@dataclass(frozen=True, slots=True)
class WarmProjectLease:
    """Fence both worker restarts and later sessions on the same worker."""

    address: WarmWorkerAddress
    activation_id: UUID
    session_id: UUID

    @classmethod
    def create(cls, address: WarmWorkerAddress, scope: WarmTurnScope) -> WarmProjectLease:
        return cls(address, scope.activation_id, uuid4())

    @property
    def record(self) -> str:
        return ":".join(part.hex for part in (
            self.address.host_id, self.address.worker_id, self.activation_id, self.session_id,
        ))

    @classmethod
    def parse(cls, record: bytes | str) -> WarmProjectLease:
        if isinstance(record, bytes):
            record = record.decode("ascii")
        host, worker, activation, session = map(UUID, record.split(":"))
        return cls(WarmWorkerAddress(host, worker), activation, session)


class WarmProjectSessionDirectory:
    """Sticky worker ownership and best-effort direct signals over existing Redis."""

    def __init__(self, redis: Any) -> None:
        self.redis = redis

    @staticmethod
    def _keys(scope: WarmTurnScope, address: WarmWorkerAddress) -> tuple[str, str, str]:
        kind = "chat-" if isinstance(scope, WarmChatScope) else ""
        return (
            scope.key, _PREFIX + kind + "host:" + address.host_id.hex,
            _PREFIX + kind + "worker:" + address.worker_id.hex,
        )

    async def claim(self, scope: WarmTurnScope, lease: WarmProjectLease) -> bool:
        """Register or refresh an idle lease for this exact incarnation."""
        if lease.activation_id != scope.activation_id:
            return False
        ttl, host_cap = (_CHAT_LEASE_MS, _MAX_CHATS_PER_HOST) if isinstance(scope, WarmChatScope) else (
            _IDLE_MS, _MAX_PER_HOST,
        )
        return bool(await self.redis.eval(
            _CLAIM, 3, *self._keys(scope, lease.address), lease.record,
            ttl, host_cap, WARM_PROJECT_MAX_PER_WORKER, lease.activation_id.hex,
        ))

    async def locate(self, scope: WarmTurnScope) -> WarmProjectLease | None:
        """Resolve the current lease for this activation."""
        record = await self.redis.get(scope.key)
        if record is None:
            return None
        try:
            lease = WarmProjectLease.parse(record)
        except (UnicodeError, ValueError):
            return None
        return lease if lease.activation_id == scope.activation_id else None

    async def release(self, scope: WarmTurnScope, lease: WarmProjectLease) -> bool:
        """Release only this session's own lease."""
        if lease.activation_id != scope.activation_id:
            return False
        return bool(await self.redis.eval(
            _RELEASE, 3, *self._keys(scope, lease.address), lease.record,
        ))

    async def notify(
        self, scope: WarmTurnScope, lease: WarmProjectLease,
        task_id: UUID, outbox_id: UUID, turn_id: UUID,
    ) -> bool:
        """Signal only the worker still owning the exact activation and session."""
        signal = ":".join((scope.key, lease.session_id.hex, task_id.hex, outbox_id.hex, turn_id.hex))
        return await self.publish_if_owned(scope, lease, lease.address.channel, signal)

    async def publish_if_owned(
        self, scope: WarmTurnScope, lease: WarmProjectLease, channel: str, message: bytes | str,
    ) -> bool:
        """Publish a content-free signal conditioned on the exact live lease."""
        if lease.activation_id != scope.activation_id:
            return False
        return bool(await self.redis.eval(_NOTIFY, 1, scope.key, lease.record, channel, message))
