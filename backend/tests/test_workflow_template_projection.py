# backend/tests/test_workflow_template_projection.py
#
# Focused contract coverage for the persistent client-encrypted Workflow template
# projection. The service receives opaque client ciphertext only; template
# plaintext is validated locally at import before a new runtime workflow exists.
#
# Spec: docs/specs/workflows-v1/spec.yml (T-PYTEST-008, TASK-5)

from __future__ import annotations

import copy
import json

import pytest

from backend.core.api.app.services.workflow_service import (
    DirectusWorkflowRepository,
    InMemoryWorkflowRepository,
    WorkflowBindingRequirementsUnresolvedError,
    WorkflowNotFoundError,
)
from backend.tests.test_workflows_models import FakeDirectusClient
from backend.core.api.app.services.workflow_template_service import (
    WorkflowTemplateImportError,
    WorkflowTemplateProjectionRevokedError,
    WorkflowTemplateProjectionNotFoundError,
    WorkflowTemplateProjectionService,
    WorkflowTemplateProjectionStaleError,
)
from backend.tests.test_workflows_models import rain_graph
from backend.tests.workflow_test_utils import workflow_service


def template_payload() -> dict[str, object]:
    graph = rain_graph()
    return {
        "template_version": 1,
        "title": "Daily rain alert",
        "description": "Notify me when rain is likely.",
        "trigger_template": graph["nodes"][0],
        "node_templates": graph["nodes"][1:],
        "edge_templates": graph["edges"],
        "variables_schema": {},
        "required_capabilities": ["weather", "weather.forecast"],
        "binding_requirements": [
            {"type": "schedule", "node_id": "trigger"},
            {"type": "app_skill", "node_id": "weather", "app_id": "weather", "skill_id": "forecast"},
            {"type": "notification_preferences", "node_id": "notify"},
            {"type": "notification_preferences", "node_id": "email"},
        ],
    }


def projection_service() -> tuple[WorkflowTemplateProjectionService, object]:
    repository = InMemoryWorkflowRepository()
    runtime_service = workflow_service(repository=repository)
    return WorkflowTemplateProjectionService(runtime_service), runtime_service


# contract-test: infrastructure
def test_projection_persists_opaque_client_ciphertext_and_rejects_stale_snapshots() -> None:
    service, runtime_service = projection_service()
    workflow = runtime_service.create_workflow("alice", "Daily rain alert", rain_graph(), enabled=True)
    runtime_before = copy.deepcopy(runtime_service.repository.workflows[workflow.id])

    projection = service.upsert_projection(
        workflow.id,
        "alice",
        template_id="template-rain-v1",
        source_version=workflow.version,
        ciphertext="client:aes-gcm:ciphertext",
        ciphertext_checksum="sha256:opaque-ciphertext",
        owner_wrapped_key="owner:wrapped-template-key",
        projection_schema_version=1,
    )

    assert projection.template_id == "template-rain-v1"
    assert projection.source_version == workflow.version
    assert projection.ciphertext == "client:aes-gcm:ciphertext"
    assert projection.owner_wrapped_key == "owner:wrapped-template-key"
    assert runtime_service.repository.workflows[workflow.id] == runtime_before
    assert "Daily rain alert" not in json.dumps(runtime_service.repository.template_projections, sort_keys=True)

    recovered = service.get_owner_projection(workflow.id, "alice")
    assert recovered.template_id == "template-rain-v1"
    assert recovered.owner_wrapped_key == "owner:wrapped-template-key"
    with pytest.raises(WorkflowNotFoundError):
        service.get_owner_projection(workflow.id, "bob")
    another = runtime_service.create_workflow("alice", "Unshared", rain_graph())
    with pytest.raises(WorkflowTemplateProjectionNotFoundError):
        service.get_owner_projection(another.id, "alice")

    runtime_service.update_workflow(workflow.id, "alice", title="Updated rain alert")
    with pytest.raises(WorkflowTemplateProjectionStaleError):
        service.upsert_projection(
            workflow.id,
            "alice",
            template_id="template-rain-v1",
            source_version=workflow.version,
            ciphertext="client:aes-gcm:new-ciphertext",
            ciphertext_checksum="sha256:new-opaque-ciphertext",
            owner_wrapped_key="owner:new-wrapped-template-key",
            projection_schema_version=1,
        )


# contract-test: infrastructure
def test_public_projection_retrieval_excludes_keys_and_respects_owner_revocation() -> None:
    service, runtime_service = projection_service()
    workflow = runtime_service.create_workflow("alice", "Daily rain alert", rain_graph())
    service.upsert_projection(
        workflow.id,
        "alice",
        template_id="template-rain-v1",
        source_version=workflow.version,
        ciphertext="client:aes-gcm:ciphertext",
        ciphertext_checksum="sha256:opaque-ciphertext",
        owner_wrapped_key="owner:wrapped-template-key",
        projection_schema_version=1,
    )

    response = service.get_public_projection("template-rain-v1").model_dump()

    assert response == {
        "template_id": "template-rain-v1",
        "ciphertext": "client:aes-gcm:ciphertext",
        "ciphertext_checksum": "sha256:opaque-ciphertext",
        "projection_schema_version": 1,
    }
    assert "owner_wrapped_key" not in response
    assert "Daily rain alert" not in json.dumps(response, sort_keys=True)

    with pytest.raises(WorkflowNotFoundError):
        service.revoke_projection(workflow.id, "bob")

    service.revoke_projection(workflow.id, "alice")
    with pytest.raises(WorkflowTemplateProjectionRevokedError):
        service.get_public_projection("template-rain-v1")

    service.unrevoke_projection(workflow.id, "alice")
    assert service.get_public_projection("template-rain-v1").ciphertext == "client:aes-gcm:ciphertext"


# contract-test: infrastructure
def test_projection_revocation_is_durable_in_directus_projection_storage(monkeypatch) -> None:
    monkeypatch.setenv("INTERNAL_API_SHARED_TOKEN", "test-internal-token")
    repository = DirectusWorkflowRepository(base_url="http://directus.test", token="test-token")
    directus = FakeDirectusClient()
    setattr(repository, "_client", directus)
    runtime_service = workflow_service(repository=repository)
    service = WorkflowTemplateProjectionService(runtime_service)
    workflow = runtime_service.create_workflow("alice", "Daily rain alert", rain_graph())
    service.upsert_projection(
        workflow.id,
        "alice",
        template_id="template-rain-v1",
        source_version=workflow.version,
        ciphertext="client:aes-gcm:ciphertext",
        ciphertext_checksum="sha256:opaque-ciphertext",
        owner_wrapped_key="owner:wrapped-template-key",
        projection_schema_version=1,
    )

    service.revoke_projection(workflow.id, "alice")
    stored_projection = next(iter(directus.collections["workflow_template_projections"].values()))
    assert isinstance(stored_projection["revoked_at"], int)

    service.unrevoke_projection(workflow.id, "alice")
    assert stored_projection["revoked_at"] is None


# contract-test: infrastructure
def test_imported_workflow_cannot_enable_from_an_unverified_binding_completion_claim() -> None:
    service, runtime_service = projection_service()
    imported = service.import_template("bob", template_payload())

    with pytest.raises(WorkflowBindingRequirementsUnresolvedError) as exc_info:
        runtime_service.update_workflow(imported.workflow.id, "bob", enabled=True)
    assert exc_info.value.unresolved_binding_requirements == imported.binding_requirements
    stored_workflow = runtime_service.repository.workflows[imported.workflow.id]
    assert stored_workflow["binding_requirements"] == imported.binding_requirements

    assert not hasattr(runtime_service, "complete_import_binding")


# contract-test: infrastructure
def test_template_import_rejects_runtime_fields_and_creates_disabled_recipient_workflow() -> None:
    service, runtime_service = projection_service()
    unsafe_payload = template_payload()
    unsafe_payload["node_templates"][0]["config"]["connected_account_id"] = "sender-account"

    with pytest.raises(WorkflowTemplateImportError, match="connected_account_id"):
        service.import_template("bob", unsafe_payload)

    imported = service.import_template("bob", template_payload())

    assert imported.workflow.id != "template-rain-v1"
    assert imported.workflow.enabled is False
    assert imported.workflow.status.value == "disabled"
    assert imported.workflow.source == "import"
    assert imported.workflow.title == "Daily rain alert"
    assert {requirement["type"] for requirement in imported.binding_requirements} == {
        "schedule",
        "app_skill",
        "notification_preferences",
    }
    assert runtime_service.list_workflows("alice") == []
    assert runtime_service.list_workflows("bob")[0].id == imported.workflow.id
    assert imported.workflow.graph.trigger_node_id != "trigger"


@pytest.mark.parametrize(
    "field_name",
    ["workflow_id", "version_id", "next_run_at", "claim_token", "wait_id", "output", "provider_response", "grant"],
)
# contract-test: infrastructure
def test_template_import_rejects_recursive_runtime_and_sensitive_fields(field_name: str) -> None:
    service, _runtime_service = projection_service()
    payload = template_payload()
    payload["node_templates"][0]["config"][field_name] = "forbidden"

    with pytest.raises(WorkflowTemplateImportError, match=field_name):
        service.import_template("bob", payload)
