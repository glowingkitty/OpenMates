"""Contract checks for the direct channel's durable claim receipt."""
# contract-test-file: infrastructure

import asyncio
import hashlib
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fakeredis.aioredis import FakeRedis

from backend.core.api.app.services import project_warm_turn_dispatch as direct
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
async def test_delivery_needs_exact_durable_receipt():
    async with FakeRedis() as redis:
        directory = WarmProjectSessionDirectory(redis)
        vault = AsyncMock()
        vault.encrypt_with_user_key.return_value = ("vault:v1:encrypted", "v1")
        dispatch = direct.WarmProjectTurnDispatch(directory, WarmProjectTurnEnvelope(redis, vault))
        scope = WarmProjectScope(uuid4(), uuid4(), uuid4(), uuid4())
        lease = WarmProjectLease.create(WarmWorkerAddress(uuid4(), uuid4()), scope)
        turn = WarmProjectTurn(uuid4(), uuid4(), uuid4())
        assert not await dispatch.dispatch(turn, scope, "vault-key", {})
        vault.encrypt_with_user_key.assert_not_called()
        assert await directory.claim(scope, lease)
        async with redis.pubsub() as inbox:
            await inbox.subscribe(lease.address.channel)
            assert (await inbox.get_message(timeout=1))["type"] == "subscribe"
            pending = asyncio.create_task(dispatch.dispatch(turn, scope, "vault-key", {}))
            try:
                received = await inbox.get_message(ignore_subscribe_messages=True, timeout=1)
                assert received is not None
                assert not pending.done()
                claim = {
                    "claimed": True,
                    "state": "RUNNING",
                    "hashed_user_id": hashlib.sha256(str(scope.owner_id).encode()).hexdigest(),
                    "chat_id": str(scope.chat_id),
                    "inference_task_id": str(turn.task_id),
                    "outbox_id": str(turn.outbox_id),
                    "turn_id": str(turn.turn_id),
                }
                assert not await dispatch.acknowledge_claim(turn, scope, lease, {**claim, "claimed": False})
                assert not await dispatch.acknowledge_claim(turn, scope, lease, {**claim, "outbox_id": str(uuid4())})
                assert not await dispatch.acknowledge_claim(turn, scope, lease, {**claim, "hashed_user_id": "x"})
                assert not pending.done()
                assert await dispatch.acknowledge_claim(turn, scope, lease, claim)
                assert await pending
            finally:
                pending.cancel()
                await asyncio.gather(pending, return_exceptions=True)


@pytest.mark.asyncio
async def test_lost_worker_and_unacknowledged_signal_request_fallback(monkeypatch):
    monkeypatch.setattr(direct, "_RECEIPT_BUDGET_SECONDS", 0.05)
    async with FakeRedis() as redis:
        directory = WarmProjectSessionDirectory(redis)
        vault = AsyncMock()
        vault.encrypt_with_user_key.return_value = ("vault:v1:encrypted", "v1")
        dispatch = direct.WarmProjectTurnDispatch(directory, WarmProjectTurnEnvelope(redis, vault))
        scope = WarmProjectScope(uuid4(), uuid4(), uuid4(), uuid4())
        lease = WarmProjectLease.create(WarmWorkerAddress(uuid4(), uuid4()), scope)
        assert await directory.claim(scope, lease)
        lost = WarmProjectTurn(uuid4(), uuid4(), uuid4())
        assert not await dispatch.dispatch(lost, scope, "vault-key", {})
        async with redis.pubsub() as inbox:
            await inbox.subscribe(lease.address.channel)
            assert (await inbox.get_message(timeout=1))["type"] == "subscribe"
            unclaimed = WarmProjectTurn(uuid4(), uuid4(), uuid4())
            assert not await dispatch.dispatch(unclaimed, scope, "vault-key", {})
            assert (await inbox.get_message(ignore_subscribe_messages=True, timeout=1)) is not None


@pytest.mark.asyncio
async def test_exact_worker_decline_releases_api_to_broker_without_waiting_for_timeout(monkeypatch):
    monkeypatch.setattr(direct, "_RECEIPT_BUDGET_SECONDS", 3)
    async with FakeRedis() as redis:
        directory = WarmProjectSessionDirectory(redis)
        vault = AsyncMock()
        vault.encrypt_with_user_key.return_value = ("vault:v1:encrypted", "v1")
        dispatch = direct.WarmProjectTurnDispatch(directory, WarmProjectTurnEnvelope(redis, vault))
        scope = WarmProjectScope(uuid4(), uuid4(), uuid4(), uuid4())
        lease = WarmProjectLease.create(WarmWorkerAddress(uuid4(), uuid4()), scope)
        stale = WarmProjectLease.create(lease.address, scope)
        turn = WarmProjectTurn(uuid4(), uuid4(), uuid4())
        assert await directory.claim(scope, lease)
        async with redis.pubsub() as inbox:
            await inbox.subscribe(lease.address.channel)
            assert (await inbox.get_message(timeout=1))["type"] == "subscribe"
            pending = asyncio.create_task(dispatch.dispatch(turn, scope, "vault-key", {}))
            try:
                assert (await inbox.get_message(ignore_subscribe_messages=True, timeout=1)) is not None
                assert not await dispatch.decline(turn, scope, stale)
                assert not pending.done()
                assert await dispatch.decline(turn, scope, lease)
                assert await asyncio.wait_for(pending, 1) is False
            finally:
                pending.cancel()
                await asyncio.gather(pending, return_exceptions=True)
