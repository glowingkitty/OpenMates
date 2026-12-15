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


class HeldRequest:
    """Stands in for an admitted request: only its serialized size matters here."""

    def __init__(self, size):
        self.size = size

    def model_dump_json(self):
        return "x" * self.size


@pytest.mark.asyncio
@pytest.mark.parametrize("scenario", ["same_rights", "epoch_moved", "focus_changed", "oversized_request"])
async def test_seed_from_a_turn_is_kept_only_for_the_same_rights_and_within_the_memory_cap(scenario):
    from types import SimpleNamespace

    from backend.core.api.app.services.project_warm_rights_epoch import WarmProjectRights
    from backend.core.api.app.services.project_warm_state import WARM_PROJECT_MAX_STATE_BYTES, WarmSessionSeed

    async def run(session, turn):
        return True

    identity = ("project", "activation", "focus", "revision-1")
    verified = WarmProjectRights(("1", "2"), identity, ("entry", {}, {}))
    seed_rights = {
        "epoch_moved": WarmProjectRights(("1", "1"), identity),
        "focus_changed": WarmProjectRights(("1", "2"), ("project", "other", "focus", "revision-1")),
    }.get(scenario, WarmProjectRights(("1", "2"), identity))
    prompt = SimpleNamespace(options={"system_prompt": "You are a helpful assistant.", "model_id": "model"})
    request = HeldRequest(WARM_PROJECT_MAX_STATE_BYTES + 1 if scenario == "oversized_request" else 2048)
    async with FakeRedis() as redis:
        receiver = worker.WarmProjectWorker(WarmProjectSessionDirectory(redis), WarmWorkerAddress(uuid4(), uuid4()), run)
        project = scope()
        assert await receiver.retain(project, RetainedResources(), verified,
                                     WarmSessionSeed(seed_rights, prompt, request))
        session = receiver._sessions[project.key]
        if scenario == "same_rights":
            assert session.prompt is prompt and session.last_request is request
        elif scenario == "oversized_request":
            # The request is dropped to stay within the cap; the small prompt stays.
            assert session.prompt is prompt and session.last_request is None
        else:
            assert session.prompt is None and session.last_request is None
        await receiver.aclose()
        # A closed session holds nothing.
        assert session.prompt is None and session.last_request is None


@pytest.mark.asyncio
@pytest.mark.parametrize("scenario", ["same_rights", "epoch_moved", "already_seeded"])
async def test_a_session_warmed_before_its_first_turn_adopts_that_turns_seed(scenario):
    """Warmed at chat open, then the activation turn finishes: its seed primes the live session."""
    from types import SimpleNamespace

    from backend.core.api.app.services.project_warm_rights_epoch import WarmProjectRights
    from backend.core.api.app.services.project_warm_state import WarmSessionSeed

    async def run(session, turn):
        return True

    identity = ("project", "activation", "focus", "revision-1")
    verified = WarmProjectRights(("1", "2"), identity, ("entry", {}, {}))
    earlier = SimpleNamespace(options={"model_id": "earlier"})
    prompt = SimpleNamespace(options={"system_prompt": "You are a helpful assistant.", "model_id": "model"})
    request = HeldRequest(2048)
    seed_epoch = ("1", "1") if scenario == "epoch_moved" else ("1", "2")
    async with FakeRedis() as redis:
        receiver = worker.WarmProjectWorker(WarmProjectSessionDirectory(redis), WarmWorkerAddress(uuid4(), uuid4()), run)
        project = scope()
        initial = WarmSessionSeed(WarmProjectRights(("1", "2"), identity), earlier) if scenario == "already_seeded" else None
        assert await receiver.retain(project, RetainedResources(), verified, initial)
        adopted = receiver.adopt_seed(project, WarmSessionSeed(WarmProjectRights(seed_epoch, identity), prompt, request))
        session = receiver._sessions[project.key]
        assert adopted is (scenario == "same_rights")
        if scenario == "same_rights":
            assert session.prompt is prompt and session.last_request is request
        elif scenario == "already_seeded":
            assert session.prompt is earlier and session.last_request is None
        else:
            assert session.prompt is None and session.last_request is None
        # No session for another scope: nothing to adopt into.
        assert not receiver.adopt_seed(scope(), WarmSessionSeed(verified, prompt, request))
        await receiver.aclose()
