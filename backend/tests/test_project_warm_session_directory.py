"""Exercise worker leases and their notification fence against the Redis protocol."""
# contract-test-file: infrastructure
from dataclasses import replace
from uuid import uuid4

import pytest
from fakeredis.aioredis import FakeRedis

from backend.core.api.app.services import project_warm_session_directory as warm


def scope():
    return warm.WarmProjectScope(uuid4(), uuid4(), uuid4(), uuid4())


def address(host=None):
    return warm.WarmWorkerAddress(host or uuid4(), uuid4())


@pytest.mark.asyncio
async def test_sticky_owner_and_activation_are_fenced():
    async with FakeRedis() as redis:
        directory = warm.WarmProjectSessionDirectory(redis)
        current = scope()
        owner = warm.WarmProjectLease.create(address(), current)
        competing = warm.WarmProjectLease.create(address(), current)
        assert await directory.claim(current, owner)
        assert await directory.claim(current, owner)
        assert not await directory.claim(current, competing)
        assert await directory.locate(current) == owner

        changed = replace(current, activation_id=uuid4())
        assert await directory.locate(changed) is None
        assert not await directory.release(changed, owner)
        assert not await directory.notify(changed, owner, uuid4(), uuid4(), uuid4())
        assert await directory.release(current, owner)
        assert await directory.claim(current, competing)
        assert not await directory.release(current, owner)
        assert not await directory.notify(current, owner, uuid4(), uuid4(), uuid4())
        assert await directory.locate(current) == competing


@pytest.mark.asyncio
async def test_worker_and_host_capacity_are_enforced_independently():
    async with FakeRedis() as redis:
        directory = warm.WarmProjectSessionDirectory(redis)
        host = uuid4()
        workers = [address(host) for _ in range(4)]
        admitted = []
        for worker in workers[:3]:
            for _ in range(2):
                new_scope = scope()
                lease = warm.WarmProjectLease.create(worker, new_scope)
                assert await directory.claim(new_scope, lease)
                admitted.append((new_scope, lease))
            extra_scope = scope()
            assert not await directory.claim(extra_scope, warm.WarmProjectLease.create(worker, extra_scope))

        extra_scope = scope()
        extra = warm.WarmProjectLease.create(workers[-1], extra_scope)
        assert not await directory.claim(extra_scope, extra)
        assert await directory.claim(extra_scope, warm.WarmProjectLease.create(address(), extra_scope))
        other = scope()
        assert await directory.release(*admitted.pop())
        assert await directory.claim(other, warm.WarmProjectLease.create(workers[-1], other))


@pytest.mark.asyncio
async def test_expired_session_and_lost_listener_fall_back():
    async with FakeRedis() as redis:
        directory = warm.WarmProjectSessionDirectory(redis)
        current = scope()
        owner = warm.WarmProjectLease.create(address(), current)
        task_id, outbox_id, turn_id = (uuid4() for _ in range(3))
        assert await directory.claim(current, owner)
        assert not await directory.notify(current, owner, task_id, outbox_id, turn_id)

        async with redis.pubsub() as subscriber:
            await subscriber.subscribe(owner.address.channel)
            assert (await subscriber.get_message(timeout=1))["type"] == "subscribe"
            assert await directory.notify(current, owner, task_id, outbox_id, turn_id)
            received = await subscriber.get_message(ignore_subscribe_messages=True, timeout=1)
            assert received["data"].decode() == f"{current.key}:{owner.session_id.hex}:{task_id.hex}:{outbox_id.hex}:{turn_id.hex}"
            await redis.pexpire(current.key, 0)
            assert await directory.locate(current) is None
            assert not await directory.notify(current, owner, task_id, outbox_id, turn_id)
            assert not await directory.release(current, owner)
            replacement = warm.WarmProjectLease.create(address(), current)
            assert await directory.claim(current, replacement)
