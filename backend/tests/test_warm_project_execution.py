"""Contract checks for the direct worker's common execution and failure fence."""
# contract-test-file: infrastructure

from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from backend.apps.ai.skills.ask_skill import AskSkillDefaultConfig, AskSkillRequest
from backend.apps.ai.tasks import ask_skill_task, warm_project_execution
from backend.core.api.app.services.project_warm_session_directory import (
    WarmProjectLease,
    WarmProjectScope,
    WarmWorkerAddress,
)
from backend.core.api.app.services.project_warm_turn_envelope import WarmProjectTurn
from backend.core.api.app.services.project_warm_worker import WarmProjectSession
from backend.shared.providers.e2b_project_sandbox import ProjectDaemonConnections
from backend.shared.python_utils.chat_recovery_context import active_recovery_output_context


@pytest.mark.asyncio
@pytest.mark.parametrize("owns_turn", [False, True])
async def test_direct_failure_settles_only_its_durable_claim(monkeypatch, owns_turn):
    scope = WarmProjectScope(uuid4(), uuid4(), uuid4(), uuid4())
    turn = WarmProjectTurn(uuid4(), uuid4(), uuid4())
    lease = WarmProjectLease.create(WarmWorkerAddress(uuid4(), uuid4()), scope)
    request = AskSkillRequest(
        user_id=str(scope.owner_id), user_id_hash="0" * 64, chat_id=str(scope.chat_id),
        message_id=str(uuid4()), message_history=[], recovery_task_id=str(turn.task_id),
    )
    config = AskSkillDefaultConfig()
    output_authority = SimpleNamespace()
    monkeypatch.setattr(warm_project_execution, "open_verified_project_turn",
                        AsyncMock(return_value=(request, config)))
    monkeypatch.setattr(warm_project_execution, "prepare_saved_chat_turn", AsyncMock())
    monkeypatch.setattr(ask_skill_task, "_required_recovery_output_context", lambda _: output_authority)

    async def execute(task_id, prepared_request, prepared_config, *, completion_timing, direct_project_claim):
        assert task_id == str(turn.task_id)
        assert prepared_request is request and prepared_config is config
        assert active_recovery_output_context.get() is output_authority
        direct_project_claim.owns_turn = owns_turn
        raise RuntimeError("synthetic execution error")

    monkeypatch.setattr(ask_skill_task, "_async_process_ai_skill_ask_task", execute)
    cleanup, terminal, alert = AsyncMock(), AsyncMock(), AsyncMock()
    monkeypatch.setattr(ask_skill_task, "_was_task_cancelled", AsyncMock(return_value=False))
    monkeypatch.setattr(ask_skill_task, "_cleanup_on_task_failure", cleanup)
    monkeypatch.setattr(ask_skill_task, "_mark_recovery_inference_failed", terminal)
    monkeypatch.setattr(warm_project_execution, "notify_chat_failure", alert)

    resources = ProjectDaemonConnections()
    try:
        session = WarmProjectSession(scope, lease, resources)
        dispatch = SimpleNamespace(envelope=object())
        with pytest.raises(RuntimeError, match="synthetic execution error"):
            await warm_project_execution.execute_warm_project_turn(
                session, turn, dispatch, object(), object(),
            )
        assert active_recovery_output_context.get() is None
        if owns_turn:
            cleanup.assert_awaited_once()
            alert.assert_awaited_once()
            terminal.assert_awaited_once_with(request, str(turn.task_id), "runtime_error")
        else:
            cleanup.assert_not_awaited()
            terminal.assert_not_awaited()
            alert.assert_not_awaited()
    finally:
        await resources.aclose()
