"""Contract checks for an existing worker's background retention eligibility."""
# contract-test-file: infrastructure

from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from backend.apps.ai.tasks import warm_project_runtime as runtime
from backend.core.api.app.services.project_warm_session_directory import (
    WarmChatScope,
    WarmProjectScope,
    WarmWorkerAddress,
)


@pytest.mark.asyncio
async def test_runtime_keeps_only_the_saved_chat_lease():
    scope = WarmChatScope(uuid4(), uuid4())
    service = runtime.WarmProjectRuntime(WarmWorkerAddress(uuid4(), uuid4()))
    service._worker = AsyncMock()
    service._cache = AsyncMock()
    service._directus = AsyncMock()
    service._sandbox = AsyncMock()

    await service._offer(scope)

    service._worker.retain.assert_awaited_once_with(scope, None)
    assert not service._sandbox.mock_calls
    assert not service._directus.mock_calls


@pytest.mark.asyncio
@pytest.mark.parametrize("scenario", ["keyed", "cold", "revoked", "changed_focus", "machine", "owned"])
async def test_runtime_retains_only_live_already_keyed_personal_sandbox(monkeypatch, scenario):
    scope = WarmProjectScope(uuid4(), uuid4(), uuid4(), uuid4())
    service = runtime.WarmProjectRuntime(WarmWorkerAddress(uuid4(), uuid4()))
    service._worker = AsyncMock()
    service._worker.directory.locate.return_value = object() if scenario == "owned" else None
    service._worker.retain.return_value = True
    service._cache = AsyncMock()
    service._directus = AsyncMock()
    service._directus.project.list_sources.return_value = [{"status": "active"}] if scenario == "machine" else []
    service._sandbox = AsyncMock()
    service._sandbox.prepare_warm_attach.return_value = None if scenario == "cold" else SimpleNamespace()
    live = {
        "activation_id": str(uuid4() if scenario == "changed_focus" else scope.activation_id),
        "project_id": str(scope.project_id),
        "focus_id": "focus", "instruction_revision": "revision-1",
    }
    project, settings = {"project_id": str(scope.project_id)}, {"id": "settings"}
    monkeypatch.setattr(runtime.ProjectWriteAuthorizationService, "get_active_focus_with_project",
                        AsyncMock(return_value=(live, project, settings)))
    service._cache.get.return_value = dict(live)
    monkeypatch.setattr(runtime, "read_rights_epoch", AsyncMock(return_value=("1", "2")))
    monkeypatch.setattr(runtime, "sandbox_applies_to_project", AsyncMock(return_value=scenario != "revoked"))

    await service._offer(scope)

    if scenario == "keyed":
        service._sandbox.prepare_warm_attach.assert_awaited_once()
        service._worker.retain.assert_awaited_once()
        retained_scope, resources, rights, seed = service._worker.retain.await_args.args
        assert retained_scope == scope and seed is None
        # The retained rights carry the rows this check authorized, for the exact live entry.
        assert rights.focus_rows == (
            runtime.focus_read_key(str(scope.owner_id), str(scope.chat_id), live), project, settings)
        assert isinstance(resources, runtime.ProjectDaemonConnections)
        await resources.aclose()
    else:
        service._worker.retain.assert_not_awaited()
        if scenario != "cold":
            service._sandbox.prepare_warm_attach.assert_not_awaited()
    # Without warm-up a turn's retention never starts a sandbox or asks for the key.
    service._sandbox.ensure_ready.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("scenario", ["no_sandbox", "prepare_only", "no_files", "revoked", "device_unavailable"])
async def test_warm_up_prepares_a_keyed_sandbox_only_for_a_live_consented_focus(monkeypatch, scenario):
    """Warm-up at activation or chat open: same checks, then the first operation's own setup."""
    scope = WarmProjectScope(uuid4(), uuid4(), uuid4(), uuid4())
    service = runtime.WarmProjectRuntime(WarmWorkerAddress(uuid4(), uuid4()))
    service._worker = AsyncMock()
    service._worker.directory.locate.return_value = None
    service._worker.retain.return_value = True
    service._cache = AsyncMock()
    service._directus = AsyncMock()
    service._directus.project.list_sources.return_value = []
    service._directus.project.has_hosted_file.return_value = scenario != "no_files"
    service._sandbox = AsyncMock()
    # No keyed sandbox yet; after the setup the attach finds the keyed one.
    service._sandbox.prepare_warm_attach.side_effect = [None, SimpleNamespace()]
    if scenario == "device_unavailable":
        service._sandbox.ensure_ready.side_effect = runtime_unavailable()
    live = {"activation_id": str(scope.activation_id), "project_id": str(scope.project_id),
            "focus_id": "focus", "instruction_revision": "revision-1"}
    monkeypatch.setattr(runtime.ProjectWriteAuthorizationService, "get_active_focus_with_project",
                        AsyncMock(return_value=(live, {"project_id": str(scope.project_id)}, {"id": "settings"})))
    service._cache.get.return_value = dict(live)
    monkeypatch.setattr(runtime, "read_rights_epoch", AsyncMock(return_value=("1", "2")))
    monkeypatch.setattr(runtime, "sandbox_applies_to_project", AsyncMock(return_value=scenario != "revoked"))

    if scenario == "device_unavailable":
        with pytest.raises(type(runtime_unavailable())):
            await service._offer(scope, warm_up=True)
    else:
        # prepare_only: a turn still runs in the chat and retains the session itself afterwards.
        await service._offer(scope, warm_up=True, keep=scenario != "prepare_only")

    if scenario == "prepare_only":
        service._sandbox.ensure_ready.assert_awaited_once()
        service._worker.retain.assert_not_awaited()
    elif scenario == "no_sandbox":
        service._sandbox.ensure_ready.assert_awaited_once()
        assert service._sandbox.ensure_ready.await_args.kwargs["team_id"] is None
        service._worker.retain.assert_awaited_once()
        await service._worker.retain.await_args.args[1].aclose()
    else:
        service._worker.retain.assert_not_awaited()
        if scenario in {"no_files", "revoked"}:
            service._sandbox.ensure_ready.assert_not_awaited()


def runtime_unavailable():
    from backend.core.api.app.services.project_sandbox_service import ProjectSandboxUnavailable

    return ProjectSandboxUnavailable("no_device")


def test_runtime_requires_dev_feature_flag_and_stable_host_identity(monkeypatch):
    launched = []

    def start(runtime_instance):
        launched.append(runtime_instance.address.host_id)

    monkeypatch.setattr(runtime.WarmProjectRuntime, "start", start)
    monkeypatch.setattr(runtime.WarmProjectRuntime, "stop", lambda _: None)
    monkeypatch.setattr(runtime, "_runtime", None)
    monkeypatch.setenv("OPENMATES_DEV_WARM_PROJECT_TRANSPORT", "true")
    monkeypatch.setenv("SERVER_ENVIRONMENT", "production")
    monkeypatch.delenv("OPENMATES_DEV_WARM_PROJECT_HOST_ID", raising=False)
    runtime.start_warm_project_runtime()
    monkeypatch.setenv("SERVER_ENVIRONMENT", "development")
    runtime.start_warm_project_runtime()
    assert launched == []
    host_id = uuid4()
    monkeypatch.setenv("OPENMATES_DEV_WARM_PROJECT_HOST_ID", str(host_id))
    try:
        runtime.start_warm_project_runtime()
        runtime.start_warm_project_runtime()
        assert launched == [host_id]
    finally:
        runtime.stop_warm_project_runtime()
