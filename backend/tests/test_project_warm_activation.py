"""Warm-up requests at Project focus activation and Project chat open."""
# contract-test-file: infrastructure

from uuid import uuid4

import pytest
from fakeredis.aioredis import FakeRedis

from backend.core.api.app.services import project_warm_activation as activation
from backend.core.api.app.services.project_warm_session_directory import (
    WarmProjectLease,
    WarmProjectSessionDirectory,
    WarmWorkerAddress,
)


class Cache:
    def __init__(self, redis, active_task=None):
        self._redis = redis
        self._active_task = active_task

    async def get_active_ai_task(self, chat_id):
        return self._active_task

    @property
    async def client(self):
        return self._redis


def personal_focus():
    return {"project_id": str(uuid4()), "activation_id": str(uuid4()), "focus_id": "focus",
            "instruction_revision": "revision-1"}


@pytest.fixture
def sent(monkeypatch):
    calls = []
    from backend.core.api.app.tasks import celery_config

    monkeypatch.setattr(celery_config.app, "send_task", lambda name, args, queue: calls.append((name, args, queue)))
    monkeypatch.setenv("SERVER_ENVIRONMENT", "development")
    monkeypatch.setenv("OPENMATES_DEV_WARM_PROJECT_TRANSPORT", "true")
    return calls


@pytest.mark.asyncio
async def test_one_warm_up_per_focus_while_reads_repeat(sent):
    user, chat, focus = str(uuid4()), str(uuid4()), personal_focus()
    async with FakeRedis() as redis:
        cache = Cache(redis)
        assert await activation.request_warm_project_session(cache, user_id=user, chat_id=chat, focus=focus)
        # Clients read the focus several times per send: one request covers them.
        assert not await activation.request_warm_project_session(cache, user_id=user, chat_id=chat, focus=focus)
    assert sent == [("apps.ai.tasks.warm_project_session",
                     [user, chat, focus["project_id"], focus["activation_id"], True], "app_ai")]


@pytest.mark.asyncio
async def test_while_a_turn_runs_only_the_sandbox_is_prepared(sent):
    """The activation turn retains the session itself; meanwhile its keyed sandbox is prepared once."""
    user, chat, focus = str(uuid4()), str(uuid4()), personal_focus()
    async with FakeRedis() as redis:
        running = Cache(redis, active_task="task")
        assert await activation.request_warm_project_session(running, user_id=user, chat_id=chat, focus=focus)
        assert not await activation.request_warm_project_session(running, user_id=user, chat_id=chat, focus=focus)
        # After the turn a read may still ask for a kept session (e.g. when that turn was not a Project turn).
        assert await activation.request_warm_project_session(Cache(redis), user_id=user, chat_id=chat, focus=focus)
    args = [user, chat, focus["project_id"], focus["activation_id"]]
    assert sent == [("apps.ai.tasks.warm_project_session", [*args, False], "app_ai"),
                    ("apps.ai.tasks.warm_project_session", [*args, True], "app_ai")]


@pytest.mark.asyncio
@pytest.mark.parametrize("scenario", ["live_session", "team", "source", "transport_off", "incomplete"])
async def test_no_warm_up_without_a_personal_focus_or_with_a_live_session(sent, monkeypatch, scenario):
    user, chat, focus = str(uuid4()), str(uuid4()), personal_focus()
    if scenario == "team":
        focus["team_id"] = "team"
    if scenario == "source":
        focus["source_id"] = "source"
    if scenario == "incomplete":
        focus.pop("instruction_revision")
    if scenario == "transport_off":
        monkeypatch.setenv("SERVER_ENVIRONMENT", "production")
    async with FakeRedis() as redis:
        if scenario == "live_session":
            scope = activation.warm_up_scope(user, chat, focus)
            directory = WarmProjectSessionDirectory(redis)
            assert await directory.claim(scope, WarmProjectLease.create(WarmWorkerAddress(uuid4(), uuid4()), scope))
        assert not await activation.request_warm_project_session(Cache(redis), user_id=user, chat_id=chat, focus=focus)
    assert sent == []
