"""Voice-call turns may use the warm Personal worker; the call start leases it."""
# contract-test-file: infrastructure

import hashlib
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest

from backend.apps.ai.skills.ask_skill import AskSkillRequest
from backend.apps.ai.tasks.warm_chat_reply import saved_warm_chat_scope
from backend.core.api.app.services import project_warm_activation as activation
from backend.core.api.app.services.project_warm_session_directory import WarmChatScope


def _request(owner, chat, **extra):
    return AskSkillRequest(
        user_id=str(owner), user_id_hash=hashlib.sha256(str(owner).encode()).hexdigest(),
        chat_id=str(chat), message_id=str(uuid4()), message_history=[], client_context_pending=True,
        recovery_task_id=str(uuid4()), recovery_preflight_id=str(uuid4()),
        admission_context={"context_revision": "server-admission-v1", **extra.pop("admission", {})}, **extra,
    )


# contract-test: supporting surface=rest_api assertions=chats.send.warm-personal-worker,video-call.chat.fast-voice-handoff
def test_voice_mode_turn_gets_a_warm_chat_scope():
    owner, chat = uuid4(), uuid4()
    assert saved_warm_chat_scope(_request(owner, chat, voice_mode=True)) == WarmChatScope(owner, chat)


# contract-test: supporting surface=rest_api assertions=chats.send.warm-personal-worker
def test_project_voice_turn_gets_no_warm_chat_scope():
    request = _request(uuid4(), uuid4(), voice_mode=True, admission={"active_project_id": str(uuid4())})
    assert saved_warm_chat_scope(request) is None


def _cache(located):
    redis = MagicMock()
    redis.set = AsyncMock(return_value=True)
    cache = MagicMock()
    cache.client = AsyncMock(return_value=redis)()
    return cache, redis


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
async def test_call_start_primes_chat_lease_only_when_flag_is_on(monkeypatch):
    from backend.apps.ai.tasks import warm_project_turn
    from backend.core.api.app.tasks import celery_config

    sent = MagicMock()
    monkeypatch.setattr(celery_config.app, "send_task", sent)
    monkeypatch.setattr(activation.WarmProjectSessionDirectory, "locate", AsyncMock(return_value=None))
    user, chat = str(uuid4()), str(uuid4())

    monkeypatch.setattr(warm_project_turn, "warm_chat_transport_enabled", lambda: False)
    cache, _ = _cache(None)
    assert await activation.request_warm_chat_session(cache, user_id=user, chat_id=chat) is False
    sent.assert_not_called()

    monkeypatch.setattr(warm_project_turn, "warm_chat_transport_enabled", lambda: True)
    cache, _ = _cache(None)
    assert await activation.request_warm_chat_session(cache, user_id=user, chat_id=chat) is True
    assert sent.call_args.kwargs["args"] == [user, chat]


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
async def test_call_start_does_not_prime_a_live_or_recent_lease(monkeypatch):
    from backend.apps.ai.tasks import warm_project_turn
    from backend.core.api.app.tasks import celery_config

    sent = MagicMock()
    monkeypatch.setattr(celery_config.app, "send_task", sent)
    monkeypatch.setattr(warm_project_turn, "warm_chat_transport_enabled", lambda: True)
    user, chat = str(uuid4()), str(uuid4())
    cache, redis = _cache(None)
    monkeypatch.setattr(activation.WarmProjectSessionDirectory, "locate", AsyncMock(return_value=object()))
    assert await activation.request_warm_chat_session(cache, user_id=user, chat_id=chat) is False
    monkeypatch.setattr(activation.WarmProjectSessionDirectory, "locate", AsyncMock(return_value=None))
    # A recent request's debounce marker already exists (a fresh cache: its client is awaited once per call).
    cache, redis = _cache(None)
    redis.set = AsyncMock(return_value=None)
    assert await activation.request_warm_chat_session(cache, user_id=user, chat_id=chat) is False
    sent.assert_not_called()
