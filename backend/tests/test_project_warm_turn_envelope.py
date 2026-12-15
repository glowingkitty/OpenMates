"""Check the exact encrypted handoff contract independently of broker dispatch."""
# contract-test-file: infrastructure
from dataclasses import replace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fakeredis.aioredis import FakeRedis

from backend.core.api.app.services.project_warm_session_directory import (
    WarmProjectLease,
    WarmProjectScope,
    WarmProjectSessionDirectory,
    WarmWorkerAddress,
)
from backend.core.api.app.services.project_warm_turn_envelope import (
    WarmProjectTurn,
    WarmProjectTurnEnvelope,
)


@pytest.mark.asyncio
async def test_encrypted_invocation_is_immutable_and_bound_to_the_exact_worker():
    scope = WarmProjectScope(uuid4(), uuid4(), uuid4(), uuid4())
    worker = WarmWorkerAddress(uuid4(), uuid4())
    lease = WarmProjectLease.create(worker, scope)
    turn = WarmProjectTurn(uuid4(), uuid4(), uuid4())
    invocation = {"request_data_dict": {"message": "synthetic input"}, "skill_config_dict": {}}
    vault = AsyncMock()
    vault.encrypt_with_user_key.return_value = ("vault:v1:encrypted", "v1")

    async with FakeRedis() as redis:
        envelope = WarmProjectTurnEnvelope(redis, vault)
        assert not await envelope.put(turn, scope, lease, "", invocation)
        assert not await envelope.put(turn, scope, lease, "project-owner-key", invocation)
        directory = WarmProjectSessionDirectory(redis)
        assert await directory.claim(scope, lease)
        assert await envelope.put(turn, scope, lease, "project-owner-key", invocation)
        assert await redis.get(turn.key) == b"vault:v1:encrypted"
        assert 0 < await redis.ttl(turn.key) <= 30
        serialized, key_used = vault.encrypt_with_user_key.await_args.args
        assert key_used == "project-owner-key"
        assert "synthetic input" in serialized

        vault.encrypt_with_user_key.return_value = ("vault:v1:replacement", "v1")
        assert not await envelope.put(turn, scope, lease, "project-owner-key", {})
        assert await redis.get(turn.key) == b"vault:v1:encrypted"
        vault.decrypt_with_user_key.return_value = serialized
        assert await envelope.load(turn, scope, lease, "project-owner-key") == invocation
        assert await envelope.load(replace(turn, outbox_id=uuid4()), scope, lease, "project-owner-key") is None
        assert await envelope.load(turn, scope, WarmProjectLease.create(worker, scope), "project-owner-key") is None
        assert await envelope.load(turn, replace(scope, owner_id=uuid4()), lease, "project-owner-key") is None
        assert await envelope.load(turn, replace(scope, activation_id=uuid4()), lease, "project-owner-key") is None

        assert await directory.release(scope, lease)
        assert await envelope.load(turn, scope, lease, "project-owner-key") is None
        successor = WarmProjectLease.create(worker, scope)
        assert await directory.claim(scope, successor)
        assert await envelope.load(turn, scope, successor, "project-owner-key") is None
        await redis.expire(turn.key, 0)
        assert await envelope.load(turn, scope, successor, "project-owner-key") is None
