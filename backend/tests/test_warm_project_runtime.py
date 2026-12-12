"""Contract checks for an existing worker's background retention eligibility."""
# contract-test-file: infrastructure

from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from backend.apps.ai.tasks import warm_project_runtime as runtime
from backend.core.api.app.services.project_warm_session_directory import (
    WarmProjectScope,
    WarmWorkerAddress,
)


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
        retained_scope, resources, rights = service._worker.retain.await_args.args
        assert retained_scope == scope
        # The retained rights carry the rows this check authorized, for the exact live entry.
        assert rights.focus_rows == (
            runtime.focus_read_key(str(scope.owner_id), str(scope.chat_id), live), project, settings)
        assert isinstance(resources, runtime.ProjectDaemonConnections)
        await resources.aclose()
    else:
        service._worker.retain.assert_not_awaited()
        if scenario != "cold":
            service._sandbox.prepare_warm_attach.assert_not_awaited()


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
