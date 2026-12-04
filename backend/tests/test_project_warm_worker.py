"""Contract checks for an existing worker's retained Project resources."""
# contract-test-file: infrastructure

import asyncio
from dataclasses import replace
from uuid import uuid4

import pytest
from fakeredis.aioredis import FakeRedis

from backend.core.api.app.services import project_warm_worker as worker
from backend.core.api.app.services.project_warm_session_directory import (
    WarmProjectScope,
    WarmProjectSessionDirectory,
    WarmWorkerAddress,
)
from backend.core.api.app.services.project_warm_turn_envelope import WarmProjectTurn


class RetainedResources:
    def __init__(self):
        self.closed = asyncio.Event()

    async def aclose(self):
        self.closed.set()


def scope():
    return WarmProjectScope(uuid4(), uuid4(), uuid4(), uuid4())


def signal(project, lease, turn):
    return ":".join((project.key, lease.session_id.hex,
                     turn.task_id.hex, turn.outbox_id.hex, turn.turn_id.hex))


@pytest.mark.asyncio
async def test_exact_session_executes_only_one_direct_turn_at_a_time():
    started = asyncio.Event()
    release = asyncio.Event()
    calls = []
    declines = []

    async def run(session, turn):
        calls.append((session.scope, session.resources, turn))
        started.set()
        await release.wait()
        return True

    async def decline(session, turn):
        declines.append((session.scope, turn))

    async with FakeRedis() as redis:
        directory = WarmProjectSessionDirectory(redis)
        receiver = worker.WarmProjectWorker(directory, WarmWorkerAddress(uuid4(), uuid4()), run, decline)
        project, other = scope(), scope()
        resources, other_resources = RetainedResources(), RetainedResources()
        assert await receiver.retain(project, resources)
        assert await receiver.retain(other, other_resources)
        unused = RetainedResources()
        assert not await receiver.retain(scope(), unused)
        assert not unused.closed.is_set()
        lease, other_lease = await directory.locate(project), await directory.locate(other)
        turn = WarmProjectTurn(uuid4(), uuid4(), uuid4())
        assert not await receiver.receive(signal(project, replace(lease, session_id=uuid4()), turn))
        assert not await receiver.receive(signal(other, lease, turn))
        assert not await receiver.receive(b"invalid")
        assert await receiver.receive(signal(project, lease, turn).encode())
        await asyncio.wait_for(started.wait(), 1)
        assert not await receiver.receive(signal(other, other_lease, turn))
        assert declines == [(other, turn)]
        release.set()
        await receiver.wait_for_turn()
        assert calls == [(project, resources, turn)]
        assert await directory.locate(project) == lease
        await receiver.aclose()
        assert resources.closed.is_set() and other_resources.closed.is_set()
        assert await directory.locate(project) is None
        assert not await receiver.receive(signal(project, lease, turn))


@pytest.mark.asyncio
async def test_idle_deadline_removes_handles_and_lease(monkeypatch):
    async def run(session, turn):
        pytest.fail("No turn should run when the session is idle")

    monkeypatch.setattr(worker, "WARM_PROJECT_IDLE_SECONDS", 0.01)
    async with FakeRedis() as redis:
        directory = WarmProjectSessionDirectory(redis)
        receiver = worker.WarmProjectWorker(directory, WarmWorkerAddress(uuid4(), uuid4()), run)
        project = scope()
        resources = RetainedResources()
        assert await receiver.retain(project, resources)
        lease = await directory.locate(project)
        await asyncio.wait_for(resources.closed.wait(), 1)
        await receiver.aclose()
        assert await directory.locate(project) is None
        assert not await receiver.receive(signal(project, lease, WarmProjectTurn(uuid4(), uuid4(), uuid4())))
