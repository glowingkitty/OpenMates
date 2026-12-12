"""Warm Project sessions: after-turn tails run off the session, rights are cached per epoch."""
# contract-test-file: infrastructure

import asyncio
import hashlib
import logging
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fakeredis.aioredis import FakeRedis
from redis.exceptions import RedisError

from backend.apps.ai.skills.ask_skill import AskSkillRequest
from backend.apps.ai.tasks import warm_project_turn
from backend.core.api.app.services import project_warm_rights_epoch as epochs
from backend.core.api.app.services import project_warm_worker as worker
from backend.core.api.app.services.project_warm_session_directory import (
    WarmProjectLease,
    WarmProjectScope,
    WarmProjectSessionDirectory,
    WarmWorkerAddress,
)
from backend.core.api.app.services.project_warm_turn_envelope import WarmProjectTurn
from backend.shared.python_utils.tracing.ai_observability import AICompletionTiming


class Resources:
    def __init__(self):
        self.closed = asyncio.Event()

    async def aclose(self):
        self.closed.set()


def _signal(scope, lease, turn):
    return ":".join((scope.key, lease.session_id.hex, turn.task_id.hex, turn.outbox_id.hex, turn.turn_id.hex))


def _turn():
    return WarmProjectTurn(uuid4(), uuid4(), uuid4())


async def _retained(redis, run):
    directory = WarmProjectSessionDirectory(redis)
    receiver = worker.WarmProjectWorker(directory, WarmWorkerAddress(uuid4(), uuid4()), run)
    scope = WarmProjectScope(uuid4(), uuid4(), uuid4(), uuid4())
    resources = Resources()
    assert await receiver.retain(scope, resources)
    return receiver, directory, scope, resources, await directory.locate(scope)


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
def test_final_marker_hook_runs_once():
    calls = []
    timing = AICompletionTiming.start()
    timing.on_final_marker = lambda: calls.append(1)
    timing.mark_final_marker()
    timing.mark_final_marker()
    assert calls == [1]


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_next_turn_is_accepted_while_previous_tail_runs():
    tail_done = asyncio.Event()
    started = []

    async def run(session, turn):
        started.append(turn)
        session.release_foreground()
        if len(started) == 1:
            await tail_done.wait()
        return True

    async with FakeRedis() as redis:
        receiver, _, scope, resources, lease = await _retained(redis, run)
        first, second = _turn(), _turn()
        assert await receiver.receive(_signal(scope, lease, first))
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        assert await receiver.receive(_signal(scope, lease, second))
        await asyncio.sleep(0)
        assert started == [first, second]
        assert not resources.closed.is_set()
        tail_done.set()
        await receiver.wait_for_turn()
        assert await directory_lease(redis, scope) == lease
        await receiver.aclose()
        assert resources.closed.is_set()


async def directory_lease(redis, scope):
    return await WarmProjectSessionDirectory(redis).locate(scope)


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_foreground_turn_still_blocks_a_second_turn_before_release():
    gate = asyncio.Event()
    declined = []

    async def run(session, turn):
        await gate.wait()
        return True

    async with FakeRedis() as redis:
        directory = WarmProjectSessionDirectory(redis)

        async def decline(session, turn):
            declined.append(turn)

        receiver = worker.WarmProjectWorker(directory, WarmWorkerAddress(uuid4(), uuid4()), run, decline)
        scope = WarmProjectScope(uuid4(), uuid4(), uuid4(), uuid4())
        assert await receiver.retain(scope, Resources())
        lease = await directory.locate(scope)
        assert await receiver.receive(_signal(scope, lease, _turn()))
        second = _turn()
        assert not await receiver.receive(_signal(scope, lease, second))
        assert declined == [second]
        gate.set()
        await receiver.aclose()


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_tail_error_is_logged_and_retires_the_session(caplog):
    async def run(session, turn):
        session.release_foreground()
        await asyncio.sleep(0)
        raise RuntimeError("billing tail failed")

    async with FakeRedis() as redis:
        receiver, _, scope, resources, lease = await _retained(redis, run)
        with caplog.at_level(logging.ERROR, logger=worker.logger.name):
            assert await receiver.receive(_signal(scope, lease, _turn()))
            await receiver.wait_for_turn()
            await asyncio.sleep(0)
        assert "Warm Project worker operation failed (RuntimeError)" in caplog.text
        assert resources.closed.is_set()
        assert await directory_lease(redis, scope) is None
        await receiver.aclose()


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_shutdown_cancels_a_tail_that_does_not_finish(monkeypatch):
    monkeypatch.setattr(worker, "TAIL_SHUTDOWN_SECONDS", 0.05)

    async def run(session, turn):
        session.release_foreground()
        await asyncio.sleep(60)
        return True

    async with FakeRedis() as redis:
        receiver, _, scope, resources, lease = await _retained(redis, run)
        assert await receiver.receive(_signal(scope, lease, _turn()))
        await asyncio.sleep(0)
        await receiver.aclose()
        assert resources.closed.is_set()


class EpochCache:
    def __init__(self, redis, task_id=None):
        self._redis = redis
        self.get = AsyncMock()
        self.get_user_vault_key_id = AsyncMock(return_value="vault-key")
        # The routing turn check needs this turn to be the chat's active task.
        self.get_active_ai_task = AsyncMock(return_value=task_id)

    @property
    async def client(self):
        return self._redis


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_revocation_bumps_move_the_epoch_and_redis_errors_read_as_unknown():
    async with FakeRedis() as redis:
        cache = EpochCache(redis)
        before = await epochs.read_rights_epoch(cache, "user", "project")
        await epochs.bump_user_rights(cache, "user")
        after_user = await epochs.read_rights_epoch(cache, "user", "project")
        await epochs.bump_project_rights(cache, "project")
        after_project = await epochs.read_rights_epoch(cache, "user", "project")
        assert len({before, after_user, after_project}) == 3
        assert await epochs.read_rights_epoch(cache, "other", "project") != after_project

    class Broken:
        @property
        async def client(self):
            raise RedisError("down")

    assert await epochs.read_rights_epoch(Broken(), "user", "project") is None


@pytest.fixture
def warm(monkeypatch):
    scope = WarmProjectScope(uuid4(), uuid4(), uuid4(), uuid4())
    turn = _turn()
    owner = str(scope.owner_id)
    focus = {"project_id": str(scope.project_id), "activation_id": str(scope.activation_id),
             "focus_id": str(uuid4()), "instruction_revision": "revision-1"}
    request = AskSkillRequest(
        user_id=owner, user_id_hash=hashlib.sha256(owner.encode()).hexdigest(),
        chat_id=str(scope.chat_id), message_id=str(uuid4()), chat_has_title=True,
        current_user_content="Change the heading.", message_history=[], active_project_focus=focus,
        client_capabilities=["project_file_jobs"], recovery_task_id=str(turn.task_id),
        recovery_preflight_id=str(uuid4()), recovery_turn_id=str(turn.turn_id),
        admission_context={"context_revision": "server-admission-v1",
                           "active_project_id": focus["project_id"],
                           "active_project_activation_id": focus["activation_id"]},
    )
    lookup = AsyncMock(return_value=(dict(focus), {"project_id": focus["project_id"]}, {"id": "settings"}))
    consent = AsyncMock(return_value=True)
    monkeypatch.setattr(warm_project_turn.ProjectWriteAuthorizationService, "get_active_focus_with_project", lookup)
    monkeypatch.setattr(warm_project_turn, "sandbox_applies_to_project", consent)
    # Routing classification is covered by the admission tests; these tests are about rights.
    monkeypatch.setattr(warm_project_turn, "direct_project_scope", lambda _: scope)
    monkeypatch.setattr("backend.core.api.app.services.chat_recovery_service.ChatRecoveryService.execute",
                        AsyncMock(return_value={"authorized": True}))
    envelope = AsyncMock()
    envelope.load.return_value = {"request_data_dict": request.model_dump(mode="json"), "skill_config_dict": {}}
    directus = SimpleNamespace(project=SimpleNamespace(list_sources=AsyncMock(return_value=[])))
    session = worker.WarmProjectSession(
        scope, WarmProjectLease.create(WarmWorkerAddress(uuid4(), uuid4()), scope), AsyncMock())
    return SimpleNamespace(scope=scope, turn=turn, focus=focus, lookup=lookup, consent=consent,
                           envelope=envelope, directus=directus, session=session)


async def _open(warm, cache):
    return await warm_project_turn.open_verified_project_turn(
        warm.session, warm.turn, warm.envelope, cache, warm.directus)


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_cached_rights_skip_directus_until_a_revocation_bump(warm):
    async with FakeRedis() as redis:
        cache = EpochCache(redis, str(warm.turn.task_id))
        cache.get.return_value = dict(warm.focus)
        assert await _open(warm, cache) is not None
        assert warm.lookup.await_count == 1 and warm.consent.await_count == 1
        assert await _open(warm, cache) is not None
        assert warm.lookup.await_count == 1 and warm.consent.await_count == 1
        assert warm.directus.project.list_sources.await_count == 1
        await epochs.bump_user_rights(cache, str(warm.scope.owner_id))
        assert await _open(warm, cache) is not None
        assert warm.lookup.await_count == 2 and warm.consent.await_count == 2
        warm.consent.return_value = False
        await epochs.bump_project_rights(cache, str(warm.scope.project_id))
        assert await _open(warm, cache) is None


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_authorized_focus_rows_reach_a_turn_only_for_the_same_entry_and_epoch(warm):
    from backend.core.api.app.services.focus_read_memo import focus_read_key

    owner, chat = str(warm.scope.owner_id), str(warm.scope.chat_id)
    async with FakeRedis() as redis:
        cache = EpochCache(redis, str(warm.turn.task_id))
        cache.get.return_value = dict(warm.focus)
        first = await _open(warm, cache)
        rows = (focus_read_key(owner, chat, warm.focus), {"project_id": warm.focus["project_id"]}, {"id": "settings"})
        assert first[0]._warm_focus_rows == rows
        cached = await _open(warm, cache)
        assert warm.lookup.await_count == 1 and cached[0]._warm_focus_rows == rows
        # Same identity, different live entry: the turn passes but reads the rows itself.
        cache.get.return_value = {**warm.focus, "activated_at": 2}
        changed = await _open(warm, cache)
        assert changed is not None and getattr(changed[0], "_warm_focus_rows", None) is None
        # A bump forces the full check, whose fresh rows replace the kept ones.
        await epochs.bump_project_rights(cache, str(warm.scope.project_id))
        warm.lookup.return_value = (dict(warm.focus), {"project_id": warm.focus["project_id"]}, {"id": "new"})
        fresh = await _open(warm, cache)
        assert warm.lookup.await_count == 2 and fresh[0]._warm_focus_rows[2] == {"id": "new"}
        assert warm.session.rights.focus_rows[2] == {"id": "new"}


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_cached_rights_decline_when_the_focus_binding_changed(warm):
    async with FakeRedis() as redis:
        cache = EpochCache(redis, str(warm.turn.task_id))
        cache.get.return_value = dict(warm.focus)
        assert await _open(warm, cache) is not None
        cache.get.return_value = None
        assert await _open(warm, cache) is None
        cache.get.return_value = {**warm.focus, "activation_id": str(uuid4())}
        assert await _open(warm, cache) is None


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_unreadable_epoch_fails_closed_to_full_verification(warm):
    class Broken(EpochCache):
        @property
        async def client(self):
            raise RedisError("down")

    cache = Broken(None, str(warm.turn.task_id))
    for expected in (1, 2):
        assert await _open(warm, cache) is not None
        assert warm.lookup.await_count == expected
    assert warm.session.rights is None
