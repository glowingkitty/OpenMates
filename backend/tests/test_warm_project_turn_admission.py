"""Verify direct Project delivery goes through current admission and Focus fences."""
# contract-test-file: infrastructure

import hashlib
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from backend.apps.ai.skills.ask_skill import AskSkillRequest
from backend.apps.ai.tasks import warm_project_turn
from backend.apps.ai.tasks.warm_chat_reply import saved_warm_chat_scope
from backend.core.api.app.services.project_warm_session_directory import (
    WarmChatScope,
    WarmProjectLease,
    WarmProjectScope,
    WarmWorkerAddress,
)
from backend.core.api.app.services.project_warm_turn_envelope import WarmProjectTurn
from backend.core.api.app.services.project_warm_worker import WarmProjectSession


# contract-test: supporting surface=gui.web assertions=chats.send.warm-personal-worker
@pytest.mark.parametrize("override", [
    {"client_context_pending": False},
    {"team_id": str(uuid4())},
    {"is_incognito": True},
    {"voice_mode": True},
    {"is_focus_mode_continuation": True},
    {"is_async_skill_continuation": True},
    {"admission_context": {"context_revision": "server-admission-v1", "active_project_id": str(uuid4())}},
    {"admission_context": {"context_revision": "untrusted"}},
])
def test_saved_chat_lease_requires_ordinary_personal_admission(override):
    owner, chat = uuid4(), uuid4()
    request = AskSkillRequest(
        user_id=str(owner), user_id_hash=hashlib.sha256(str(owner).encode()).hexdigest(),
        chat_id=str(chat), message_id=str(uuid4()),
        message_history=[], client_context_pending=True, recovery_task_id=str(uuid4()),
        recovery_preflight_id=str(uuid4()), admission_context={"context_revision": "server-admission-v1"},
    )
    assert saved_warm_chat_scope(request) == WarmChatScope(owner, chat)
    assert saved_warm_chat_scope(request.model_copy(update=override)) is None


@pytest.mark.asyncio
async def test_saved_chat_lease_still_requires_exact_durable_claim(monkeypatch):
    scope = WarmChatScope(uuid4(), uuid4())
    owner = str(scope.owner_id)
    turn = WarmProjectTurn(uuid4(), uuid4(), uuid4())
    request = AskSkillRequest(
        user_id=owner, user_id_hash=hashlib.sha256(owner.encode()).hexdigest(),
        chat_id=str(scope.chat_id), message_id=str(uuid4()), message_history=[],
        client_context_pending=True, recovery_task_id=str(turn.task_id),
        recovery_turn_id=str(turn.turn_id), recovery_preflight_id=str(uuid4()),
        admission_context={"context_revision": "server-admission-v1"},
    )
    lease = WarmProjectLease.create(WarmWorkerAddress(uuid4(), uuid4()), scope)
    dispatch = AsyncMock()
    bound = warm_project_turn.WarmProjectClaim(WarmProjectSession(scope, lease, None), turn, dispatch)
    durable = {"claimed": True, "state": "RUNNING"}
    claim = AsyncMock(return_value=durable)
    monkeypatch.setattr("backend.core.api.app.services.chat_recovery_service.ChatRecoveryService.execute", claim)
    directus = AsyncMock()

    dispatch.directory.locate.return_value = None
    assert not (await bound.execute(directus, request, str(turn.task_id)))["claimed"]
    claim.assert_not_awaited()
    dispatch.acknowledge_claim.assert_not_awaited()

    dispatch.directory.locate.return_value = lease
    assert await bound.execute(directus, request, str(turn.task_id)) == durable
    claim.assert_awaited_once_with("claim_inference", {
        "protocol_version": 1,
        "inference_task_id": str(turn.task_id),
        "expected_preflight_id": request.recovery_preflight_id,
        "expected_chat_id": str(scope.chat_id),
        "expected_owner_hash": request.user_id_hash,
        "expected_turn_id": str(turn.turn_id),
        "expected_outbox_id": str(turn.outbox_id),
    })
    dispatch.acknowledge_claim.assert_awaited_once_with(turn, scope, lease, durable)


@pytest.mark.asyncio
@pytest.mark.parametrize("changed", [None, "owner", "activation", "revision", "foreground", "admission", "turn", "consent", "machine"])
async def test_worker_accepts_only_the_current_personal_admitted_project_turn(monkeypatch, changed):
    scope = WarmProjectScope(uuid4(), uuid4(), uuid4(), uuid4())
    turn = WarmProjectTurn(uuid4(), uuid4(), uuid4())
    owner = str(scope.owner_id)
    chat = str(scope.chat_id)
    focus = {
        "project_id": str(scope.project_id),
        "activation_id": str(scope.activation_id),
        "focus_id": str(uuid4()),
        "instruction_revision": "settings-revision",
    }
    request = AskSkillRequest(
        user_id=owner, user_id_hash=hashlib.sha256(owner.encode()).hexdigest(),
        chat_id=chat, message_id=str(uuid4()), chat_has_title=True,
        current_user_content='Change the heading in index.html to "Kitchen renovation".',
        message_history=[], active_project_focus=focus,
        client_capabilities=["project_file_jobs"],
        recovery_task_id=str(turn.task_id), recovery_preflight_id=str(uuid4()),
        recovery_turn_id=str(turn.turn_id),
        admission_context={
            "context_revision": "server-admission-v1",
            "active_project_id": focus["project_id"],
            "active_project_activation_id": focus["activation_id"],
        },
    )
    assert warm_project_turn.direct_project_scope(request) == scope
    lease = WarmProjectLease.create(WarmWorkerAddress(uuid4(), uuid4()), scope)
    session = WarmProjectSession(scope, lease, AsyncMock())
    wire = request.model_dump(mode="json")
    if changed == "owner":
        wire["user_id_hash"] = "0" * 64
    if changed == "turn":
        turn = replace(turn, turn_id=uuid4())
    cache, directus, envelope = AsyncMock(), AsyncMock(), AsyncMock()
    cache.get_user_vault_key_id.return_value = "vault-key"
    monkeypatch.setattr(warm_project_turn, "read_rights_epoch", AsyncMock(return_value=("0", "0")))
    cache.get_active_ai_task.return_value = str(uuid4() if changed == "foreground" else turn.task_id)
    directus.project.list_sources.return_value = [{"status": "active"}] if changed == "machine" else []
    monkeypatch.setattr(warm_project_turn, "sandbox_applies_to_project",
                        AsyncMock(return_value=changed != "consent"))
    envelope.load.return_value = {"request_data_dict": wire, "skill_config_dict": {}}
    current = dict(focus)
    if changed == "activation":
        current["activation_id"] = str(uuid4())
    if changed == "revision":
        current["instruction_revision"] = "new-settings-revision"
    lookup = AsyncMock(return_value=(current, {"project_id": focus["project_id"]}, {"id": "settings"}))
    monkeypatch.setattr(warm_project_turn.ProjectWriteAuthorizationService, "get_active_focus_with_project", lookup)
    admission = AsyncMock(return_value={"authorized": changed != "admission"})
    monkeypatch.setattr("backend.core.api.app.services.chat_recovery_service.ChatRecoveryService.execute", admission)

    accepted = await warm_project_turn.open_verified_project_turn(session, turn, envelope, cache, directus)

    envelope.load.assert_awaited_once_with(turn, scope, lease, "vault-key")
    if changed is None:
        assert accepted is not None
        assert accepted[0].recovery_task_id == str(turn.task_id)
        lookup.assert_awaited_once_with(user_id=owner, chat_id=chat)
        assert admission.await_args.args[0] == "verify_routing_admission"
        assert admission.await_args.args[1]["turn_id"] == str(turn.turn_id)

        dispatch = AsyncMock()
        dispatch.directory.locate.return_value = None
        bound = warm_project_turn.WarmProjectClaim(session, turn, dispatch)
        assert not (await bound.execute(directus, request, str(turn.task_id)))["claimed"]
        assert admission.await_count == 1
        dispatch.directory.locate.return_value = lease
        durable = {"claimed": True, "state": "RUNNING"}
        admission.return_value = durable
        assert await bound.execute(directus, request, str(turn.task_id)) == durable
        operation, payload = admission.await_args.args
        assert operation == "claim_inference"
        assert payload["expected_outbox_id"] == str(turn.outbox_id)
        assert payload["expected_turn_id"] == str(turn.turn_id)
        assert payload["expected_chat_id"] == str(scope.chat_id)
        dispatch.acknowledge_claim.assert_awaited_once_with(turn, scope, lease, durable)
    else:
        assert accepted is None


@pytest.mark.asyncio
async def test_api_dispatch_requires_explicit_dev_and_in_process_released_outbox(monkeypatch):
    scope = WarmProjectScope(uuid4(), uuid4(), uuid4(), uuid4())
    turn = WarmProjectTurn(uuid4(), uuid4(), uuid4())
    request = SimpleNamespace(recovery_turn_id=str(turn.turn_id))

    class Cache:
        get_user_vault_key_id = AsyncMock(return_value="vault-key")

        @property
        async def client(self):
            return object()

    cache = Cache()
    claim = AsyncMock(return_value=True)
    monkeypatch.setattr(warm_project_turn, "direct_project_scope", lambda _: scope)
    monkeypatch.setattr(warm_project_turn.WarmProjectTurnDispatch, "dispatch", claim)
    monkeypatch.setenv("OPENMATES_DEV_WARM_PROJECT_TRANSPORT", "true")
    monkeypatch.setenv("SERVER_ENVIRONMENT", "production")
    ids = str(turn.task_id), str(turn.outbox_id), str(turn.turn_id)
    with warm_project_turn.bind_released_warm_project_turn(*ids, cache):
        assert await warm_project_turn.try_warm_project_dispatch(request, ids[0], {}) is None
    monkeypatch.setenv("SERVER_ENVIRONMENT", "development")
    assert await warm_project_turn.try_warm_project_dispatch(request, ids[0], {}) is None
    claim.assert_not_awaited()

    invocation = {"request_data_dict": {}, "skill_config_dict": {}}
    with warm_project_turn.bind_released_warm_project_turn(*ids, cache):
        assert await warm_project_turn.try_warm_project_dispatch(request, str(uuid4()), {}) is None
        assert await warm_project_turn.try_warm_project_dispatch(request, ids[0], invocation) is True
    claim.assert_awaited_once_with(turn, scope, "vault-key", invocation, None)
    assert await warm_project_turn.try_warm_project_dispatch(request, ids[0], {}) is None


@pytest.mark.asyncio
async def test_broker_fallback_losing_claim_does_not_publish_queue_or_focus(monkeypatch):
    from backend.apps.ai.skills.ask_skill import AskSkillDefaultConfig
    from backend.apps.ai.tasks import ask_skill_task, async_skill_continuation
    from backend.shared.python_utils import focus_continuation_history

    task_id = str(uuid4())
    secret_services = SimpleNamespace(initialize=AsyncMock())
    fallback = SimpleNamespace(execute=AsyncMock(return_value={"claimed": False, "state": "RUNNING"}))
    queue = AsyncMock()
    focus = AsyncMock()
    monkeypatch.setattr(ask_skill_task, "SecretsManager", lambda: secret_services)
    monkeypatch.setattr(ask_skill_task.celery_config, "get_worker_cache_service", AsyncMock())
    monkeypatch.setattr(ask_skill_task, "EncryptionService", lambda **_: object())
    monkeypatch.setattr(ask_skill_task, "DirectusService", lambda **_: AsyncMock())
    monkeypatch.setattr(async_skill_continuation, "claim_queued_turn_as_latest", queue)
    monkeypatch.setattr(focus_continuation_history, "bind_focus_execution", focus)
    request = AskSkillRequest(
        user_id=str(uuid4()), user_id_hash="0" * 64, chat_id=str(uuid4()), message_id=str(uuid4()),
        message_history=[], recovery_task_id=task_id,
    )
    result = await ask_skill_task._async_process_ai_skill_ask_task(
        task_id, request, AskSkillDefaultConfig(), warm_broker_fallback=fallback,
    )
    assert result["status"] == "duplicate_recovery_task_ignored"
    fallback.execute.assert_awaited_once()
    queue.assert_not_awaited()
    focus.assert_not_awaited()
