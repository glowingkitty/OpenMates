# backend/tests/test_workflows_models.py
#
# Contract tests for Workflows V1 graph validation, feature gating, ownership,
# and capability metadata.
#
# Spec: docs/specs/workflows-v1/spec.yml

import hashlib
import json
import time
from copy import deepcopy
from typing import Any

import pytest
from pydantic import ValidationError

from backend.core.api.app.services.feature_availability_service import FeatureAvailabilityService, FeatureDefinition
from backend.core.api.app.services.workflow_models import (
    WorkflowGraph,
    WorkflowLifecycle,
    WorkflowMissingInputError,
    WorkflowTemplateSensitiveFieldError,
    build_workflow_template_share_payload,
)
from backend.core.api.app.services.workflow_service import (
    DirectusWorkflowRepository,
    InMemoryWorkflowRepository,
    VaultWorkflowPayloadCipher,
    WORKFLOW_PLATFORM_FEATURE,
    WORKFLOW_TEMPORARY_TTL_SECONDS,
    WorkflowFeatureDisabledError,
    WorkflowService,
    WorkflowTeamExecutionUnavailableError,
    _hash_owner_id,
)
from backend.core.api.app.utils.encryption import EncryptionService
from backend.core.api.app.services.directus.team_methods import TeamPermissionError
from backend.tests.workflow_test_utils import workflow_service


@pytest.fixture
def filesystem_capabilities(monkeypatch: pytest.MonkeyPatch) -> None:
    from backend.core.api.app.services.workflow_capability_registry import (
        WorkflowCapabilityRegistry,
        _FilesystemWorkflowMetadataRegistry,
    )

    registry = _FilesystemWorkflowMetadataRegistry()
    monkeypatch.setattr(WorkflowCapabilityRegistry, "_registry", lambda self: registry)


class FakeDirectusResponse:
    def __init__(self, status_code: int, data: Any = None) -> None:
        self.status_code = status_code
        self._data = data
        self.text = json.dumps(data or {})

    def json(self) -> Any:
        return self._data

    def raise_for_status(self) -> None:
        raise AssertionError(f"Unexpected fake Directus status: {self.status_code}")


class FakeDirectusClient:
    def __init__(self) -> None:
        self.collections: dict[str, dict[str, dict[str, Any]]] = {}
        self.requests: list[tuple[str, str]] = []

    def request(self, method: str, url: str, **kwargs: Any) -> FakeDirectusResponse:
        if "/workflow-authoring-transaction" in url:
            return self._authoring_transaction(method, url, kwargs)
        collection, item_id = self._parse_url(url)
        self.requests.append((method, collection))
        rows = self.collections.setdefault(collection, {})
        if method == "GET":
            filters = json.loads(kwargs.get("params", {}).get("filter", "{}"))
            data = [row for row in rows.values() if self._matches(row, filters)]
            limit = int(kwargs.get("params", {}).get("limit", 100))
            return FakeDirectusResponse(200, {"data": data if limit == -1 else data[:limit]})
        if method == "POST":
            values = kwargs["json"] if isinstance(kwargs["json"], list) else [kwargs["json"]]
            created = []
            for value in values:
                payload = dict(value)
                payload.setdefault("id", payload.get("ref") or f"fake-{len(rows) + 1}")
                rows[payload["id"]] = payload
                created.append(payload)
            return FakeDirectusResponse(200, {"data": created if isinstance(kwargs["json"], list) else created[0]})
        if method == "PATCH" and item_id:
            rows[item_id].update(kwargs["json"])
            return FakeDirectusResponse(200, {"data": rows[item_id]})
        if method == "DELETE" and item_id:
            rows.pop(item_id, None)
            return FakeDirectusResponse(204, {})
        return FakeDirectusResponse(500, {"error": "unsupported fake request"})

    def post(self, url: str, **kwargs: Any) -> FakeDirectusResponse:
        return FakeDirectusResponse(200, {"data": {"access_token": "fake-token"}})

    def _authoring_transaction(self, method: str, url: str, kwargs: dict[str, Any]) -> FakeDirectusResponse:
        """Mirror the token-guarded workflow-authoring-transaction extension.

        Supports the ``/receipt`` lookup and the ``/`` batch commit with the
        extension's row mapping (head, versions, trigger, blobs, mutations and
        the operation receipt) so the real repository code path is exercised.
        """
        headers = kwargs.get("headers") or {}
        if not headers.get("x-internal-service-token"):
            return FakeDirectusResponse(401, {"error": {"code": "internal_auth_failed"}})
        path = "/" + url.split("/workflow-authoring-transaction", 1)[1].lstrip("/")
        body = kwargs.get("json") or {}
        receipts = self.collections.setdefault("workflow_authoring_operations", {})
        prior = next((row for row in receipts.values() if row["operation_id"] == body.get("operation_id")), None)
        if prior and (prior["hashed_user_id"] != body.get("owner_hash") or prior["request_hash"] != body.get("request_hash")):
            return FakeDirectusResponse(409, {"error": {"code": "operation_conflict"}})
        if method != "POST" or path not in {"/receipt", "/"}:
            return FakeDirectusResponse(500, {"error": "unsupported fake authoring request"})

        def receipt_result(row: dict[str, Any]) -> dict[str, Any]:
            return {"operation_id": row["operation_id"], "owner_hash": row["hashed_user_id"],
                    "request_hash": row["request_hash"], "outcomes": json.loads(row["outcomes_json"])}

        if path == "/receipt":
            return FakeDirectusResponse(200, {"data": {"found": True, **receipt_result(prior)} if prior else {"found": False}})
        if prior:
            return FakeDirectusResponse(200, {"data": receipt_result(prior)})

        heads = self.collections.setdefault("workflows", {})
        for write in body["writes"]:
            row = heads.get(write["workflow_id"])
            if write["expected_version"] is None:
                conflict = row is not None
            else:
                conflict = (row is None or row["hashed_user_id"] != body["owner_hash"]
                            or int(row["version"]) != write["expected_version"])
            if conflict:
                return FakeDirectusResponse(409, {"error": {"code": "head_conflict"}})
        blobs = self.collections.setdefault("workflow_encrypted_blobs", {})
        for blob in body["blobs"]:
            blobs[f"blob-{len(blobs) + 1}"] = {
                "id": f"blob-{len(blobs) + 1}", "ref": blob["ref"], "hashed_user_id": body["owner_hash"],
                "kind": blob["kind"], "ciphertext": blob["ciphertext"], "checksum": blob["checksum"],
                "vault_key_ref": blob.get("vault_key_ref"), "key_version": blob.get("key_version"),
                "expires_at": blob.get("expires_at"), "created_at": blob["created_at"],
            }
        versions = self.collections.setdefault("workflow_versions", {})
        triggers = self.collections.setdefault("workflow_triggers", {})
        for write in body["writes"]:
            record = write["record"]
            for version in record["versions"]:
                if any(row["version_id"] == version["id"] for row in versions.values()):
                    continue
                versions[f"version-{len(versions) + 1}"] = {
                    "id": f"version-{len(versions) + 1}", "version_id": version["id"],
                    "workflow_id": record["id"], "hashed_user_id": body["owner_hash"],
                    "version_number": version.get("version_number", 1),
                    "graph_json": {"encrypted_graph_ref": version["encrypted_graph_ref"]},
                    "graph_hash": version["encrypted_graph_checksum"],
                    "encrypted_graph_secrets": version["encrypted_graph_ref"],
                    "created_by_client": version.get("created_by_client") or record.get("source") or "system",
                    "restored_from_version_id": version.get("restored_from_version_id"),
                    "pruned_at": version.get("pruned_at"), "created_at": version.get("created_at") or record["created_at"],
                }
            heads[record["id"]] = {
                "id": record["id"], "workflow_id": record["id"], "hashed_user_id": record["owner_hash"],
                "hashed_team_id": record.get("hashed_team_id"),
                "encrypted_title": record["encrypted_title_ref"],
                "encrypted_description": record.get("encrypted_description_ref"),
                "encrypted_category": record.get("encrypted_category_ref"),
                "encrypted_icon": record.get("encrypted_icon_ref"),
                "encrypted_slug": record.get("encrypted_slug"), "slug_lookup_hash": record.get("slug_lookup_hash"),
                "status": record["status"], "enabled": bool(record.get("enabled")),
                "version": record["version"], "current_version_id": record["current_version_id"],
                "record_json": deepcopy(record), "created_at": record["created_at"], "updated_at": record["updated_at"],
            }
            for trigger_key, existing in list(triggers.items()):
                if existing["workflow_id"] == record["id"]:
                    triggers.pop(trigger_key)
            trigger = write["trigger"]
            if trigger:
                triggers[f"trigger-{len(triggers) + 1}"] = {
                    "id": f"trigger-{len(triggers) + 1}", "trigger_id": trigger["trigger_id"],
                    "workflow_id": trigger["workflow_id"], "version_id": trigger["version_id"],
                    "hashed_user_id": trigger["owner_hash"], "owner_user_id": trigger["owner_user_id"],
                    "hashed_project_id": trigger.get("hashed_project_id"), "trigger_type": trigger["trigger_type"],
                    "source": trigger.get("source"), "event_type": trigger.get("event_type"),
                    "encrypted_schedule_config_ref": trigger.get("encrypted_schedule_config_ref"),
                    "encrypted_event_predicate_ref": trigger.get("encrypted_event_predicate_ref"),
                    "encrypted_webhook_config_ref": trigger.get("encrypted_webhook_config_ref"),
                    "encrypted_required_start_input_schema_ref": trigger.get("encrypted_required_start_input_schema_ref"),
                    "enabled": bool(trigger.get("enabled")), "next_run_at": trigger.get("next_run_at"),
                    "claim_status": trigger.get("claim_status"), "claim_token_hash": trigger.get("claim_token_hash"),
                    "claim_generation": trigger.get("claim_generation") or 0,
                    "claimed_at": trigger.get("claimed_at"), "claim_expires_at": trigger.get("claim_expires_at"),
                    "created_at": trigger["created_at"], "updated_at": trigger["updated_at"],
                }
        mutations = self.collections.setdefault("workflow_input_mutations", {})
        for mutation in body["mutations"]:
            mutations[mutation["id"]] = deepcopy(mutation)
        for ref in body.get("obsolete_refs") or []:
            for blob_key, blob in list(blobs.items()):
                if blob["ref"] == ref and blob["hashed_user_id"] == body["owner_hash"]:
                    blobs.pop(blob_key)
        row = {"id": f"operation-{len(receipts) + 1}", "operation_id": body["operation_id"],
               "hashed_user_id": body["owner_hash"], "request_hash": body["request_hash"],
               "session_id": body.get("session_id"), "undo_of_operation_id": body.get("undo_of_operation_id"),
               "outcomes_json": json.dumps(body["outcomes"]), "created_at": int(time.time())}
        receipts[row["id"]] = row
        return FakeDirectusResponse(200, {"data": receipt_result(row)})

    def _parse_url(self, url: str) -> tuple[str, str | None]:
        path = url.split("/items/", 1)[1]
        parts = path.split("/", 1)
        return parts[0], parts[1] if len(parts) > 1 else None

    def _matches(self, row: dict[str, Any], filters: dict[str, Any]) -> bool:
        if "_and" in filters:
            return all(self._matches(row, item) for item in filters["_and"])
        for field, condition in filters.items():
            if condition.get("_eq") is not None and row.get(field) != condition["_eq"]:
                return False
            if condition.get("_neq") is not None and row.get(field) == condition["_neq"]:
                return False
            if condition.get("_null") is True and row.get(field) is not None:
                return False
        return True


class FakeVaultEncryptionService:
    def __init__(self) -> None:
        self.encrypted: dict[str, tuple[str, str]] = {}
        self.encrypt_calls: list[tuple[str, str]] = []
        self.decrypt_calls: list[tuple[str, str]] = []

    async def encrypt_with_user_key(self, plaintext: str, key_id: str) -> tuple[str, str]:
        ciphertext = f"vault:v1:{len(self.encrypted) + 1}"
        self.encrypted[ciphertext] = (plaintext, key_id)
        self.encrypt_calls.append((plaintext, key_id))
        return ciphertext, "1"

    async def decrypt_with_user_key(self, ciphertext: str, key_id: str) -> str | None:
        self.decrypt_calls.append((ciphertext, key_id))
        stored = self.encrypted.get(ciphertext)
        if stored is None or stored[1] != key_id:
            return None
        return stored[0]

    async def encrypt_many_with_user_key(self, plaintexts: list[str], key_id: str) -> list[tuple[str, str]]:
        return [await self.encrypt_with_user_key(plaintext, key_id) for plaintext in plaintexts]


def rain_graph() -> dict:
    return {
        "version": 1,
        "trigger_node_id": "trigger",
        "nodes": [
            {
                "id": "trigger",
                "type": "schedule_trigger",
                "config": {"schedule": {"type": "daily", "time": "07:00", "timezone": "Europe/Berlin"}},
            },
            {
                "id": "weather",
                "type": "app_skill_action",
                "config": {"app_id": "weather", "skill_id": "forecast", "input": {"location": "Berlin", "days": 1}},
            },
            {
                "id": "decision",
                "type": "decision",
                "config": {"predicate": {"left": "$nodes.weather.output.rain_probability", "op": "gte", "right": 60}},
            },
            {"id": "notify", "type": "send_notification", "config": {"title": "Rain today", "body": "Take an umbrella."}},
            {"id": "email", "type": "send_email_notification", "config": {"title": "Rain today", "body": "Take an umbrella."}},
        ],
        "edges": [
            {"from": "trigger", "to": "weather"},
            {"from": "weather", "to": "decision"},
            {"from": "decision", "to": "notify", "branch": "yes"},
            {"from": "notify", "to": "email"},
        ],
    }


def disabled_workflow_service():
    return workflow_service(
        feature_availability=FeatureAvailabilityService(
            definitions=[FeatureDefinition(id=WORKFLOW_PLATFORM_FEATURE, kind="platform", default_enabled=False)],
            config={},
        )
    )


# contract-test: supporting surface=rest_api assertions=workflows.activation.reachable-side-effect
def test_workflow_graph_requires_exactly_one_trigger() -> None:
    graph = rain_graph()
    graph["nodes"].append({"id": "manual", "type": "manual_trigger", "config": {}})

    with pytest.raises(ValidationError, match="exactly one trigger"):
        WorkflowGraph.model_validate(graph)


# contract-test: supporting surface=rest_api assertions=workflows.control.check
def test_decision_predicates_reject_arbitrary_code_operator() -> None:
    graph = rain_graph()
    graph["nodes"][2]["config"]["predicate"] = {"op": "eval", "left": "__import__('os')", "right": True}

    with pytest.raises(ValidationError, match="Unsupported decision operator"):
        WorkflowGraph.model_validate(graph)


# contract-test: supporting surface=rest_api assertions=workflows.actions.skill-contract
def test_app_skill_action_graph_validation_defers_capability_availability_to_registry() -> None:
    graph = rain_graph()
    graph["nodes"][1]["config"] = {"app_id": "calendar", "skill_id": "list_events", "input": {}}

    parsed = WorkflowGraph.model_validate(graph)

    assert parsed.nodes[1].config["app_id"] == "calendar"


# contract-test: supporting surface=rest_api assertions=workflows.mvp.steps
def test_repeat_nodes_require_safety_bounds() -> None:
    graph = rain_graph()
    graph["nodes"].append({"id": "repeat", "type": "repeat", "config": {"max_iterations": 10}})
    graph["edges"].append({"from": "email", "to": "repeat"})

    with pytest.raises(ValidationError, match="max_duration_seconds"):
        WorkflowGraph.model_validate(graph)


# contract-test: supporting surface=rest_api assertions=workflows.mvp.steps
def test_future_custom_code_node_is_not_executable_in_v1() -> None:
    graph = rain_graph()
    graph["nodes"].append({"id": "code", "type": "custom_code", "config": {"runtime": "python"}})

    with pytest.raises(ValidationError, match="future UI only"):
        WorkflowGraph.model_validate(graph)


# contract-test: supporting surface=rest_api assertions=workflows.access.boundaries
def test_event_trigger_nodes_require_scoped_rate_limited_metadata() -> None:
    graph = rain_graph()
    graph["nodes"][0] = {"id": "trigger", "type": "event_trigger", "config": {}}

    with pytest.raises(ValidationError, match="event.source"):
        WorkflowGraph.model_validate(graph)

    graph["nodes"][0]["config"] = {"event": {"source": "chat_message", "scope": {}, "filters": {"phrase": "rain"}, "rate_limit": {"max_per_hour": 1}}}
    with pytest.raises(ValidationError, match="event.scope"):
        WorkflowGraph.model_validate(graph)

    graph["nodes"][0]["config"] = {"event": {"source": "chat_message", "scope": {"chat_id": "chat-1", "project_id": "project-1"}, "filters": {}, "rate_limit": {"max_per_hour": 1}}}
    with pytest.raises(ValidationError, match="event.filters"):
        WorkflowGraph.model_validate(graph)

    graph["nodes"][0]["config"] = {"event": {"source": "chat_message", "scope": {"chat_id": "chat-1", "project_id": "project-1"}, "filters": {"phrase": "rain"}, "rate_limit": {"max_per_hour": 0}}}
    with pytest.raises(ValidationError, match="event.rate_limit"):
        WorkflowGraph.model_validate(graph)

    graph["nodes"][0]["config"] = {
        "event": {
            "source": "chat_message",
            "scope": {"chat_id": "chat-1", "project_id": "project-1"},
            "filters": {"phrase": "rain"},
            "rate_limit": {"max_per_hour": 1},
        }
    }
    assert WorkflowGraph.model_validate(graph).nodes[0].type == "event_trigger"


# contract-test: supporting surface=rest_api assertions=workflows.access.boundaries
def test_workflow_service_blocks_when_platform_feature_disabled() -> None:
    service = disabled_workflow_service()

    with pytest.raises(WorkflowFeatureDisabledError):
        service.create_workflow("alice", "Rain", rain_graph())


# contract-test: supporting surface=rest_api assertions=workflows.access.boundaries
def test_workflow_service_enforces_owner_isolation() -> None:
    service = workflow_service()
    workflow = service.create_workflow("alice", "Rain", rain_graph())

    assert service.get_workflow(workflow.id, "alice").id == workflow.id
    with pytest.raises(KeyError):
        service.get_workflow(workflow.id, "bob")


# contract-test: direct surface=rest_api assertions=teams.context.full-switch-local
def test_workflow_creation_is_scoped_to_selected_team() -> None:
    service = workflow_service()
    personal = service.create_workflow("alice", "Personal", rain_graph())
    team_a = service.create_workflow("alice", "Team A", rain_graph(), team_id="team-a")
    team_b = service.create_workflow("alice", "Team B", rain_graph(), team_id="team-b")

    assert [item.id for item in service.list_workflows("alice")] == [personal.id]
    assert [item.id for item in service.list_workflows("alice", team_id="team-a")] == [team_a.id]
    assert [item.id for item in service.list_workflows("alice", team_id="team-b")] == [team_b.id]
    with pytest.raises(KeyError):
        service.get_workflow(team_a.id, "alice")
    with pytest.raises(KeyError):
        service.get_workflow(team_a.id, "alice", team_id="team-b")
    assert service.get_workflow(team_a.id, "alice", team_id="team-a").id == team_a.id
    assert service.get_workflow(team_a.id, "bob", team_id="team-a").id == team_a.id
    edited = service.update_workflow(team_a.id, "bob", title="Shared workflow", team_id="team-a")
    assert edited.title == "Shared workflow"
    assert service.get_workflow(team_a.id, "alice", team_id="team-a").title == "Shared workflow"
    service.delete_workflow(team_a.id, "bob", team_id="team-a")
    assert service.list_workflows("alice", team_id="team-a") == []


# contract-test: direct surface=rest_api assertions=teams.context.full-switch-local
def test_team_workflow_activation_refuses_without_changing_record_or_trigger() -> None:
    repository = InMemoryWorkflowRepository()
    service = workflow_service(repository=repository)
    workflow = service.create_workflow("alice", "Team schedule", rain_graph(), team_id="team-a")
    before_record = deepcopy(repository.workflows[workflow.id])
    before_trigger = deepcopy(repository.triggers)

    with pytest.raises(WorkflowTeamExecutionUnavailableError):
        service.update_workflow(workflow.id, "alice", enabled=True, team_id="team-a")
    assert repository.workflows[workflow.id] == before_record
    assert repository.triggers == before_trigger
    with pytest.raises(WorkflowTeamExecutionUnavailableError):
        service.create_workflow("alice", "Second schedule", rain_graph(), enabled=True, team_id="team-a")
    assert [item.id for item in service.list_workflows("alice", team_id="team-a")] == [workflow.id]

    # A previously moved enabled Team record can still be disabled safely.
    repository.workflows[workflow.id]["enabled"] = True
    disabled = service.update_workflow(workflow.id, "alice", enabled=False, team_id="team-a")
    assert disabled.enabled is False
    assert next(trigger for trigger in repository.triggers.values()
                if trigger["workflow_id"] == workflow.id)["enabled"] is False


# contract-test: supporting surface=rest_api assertions=workflows.content.encrypted-retained
def test_workflow_definition_rows_store_sensitive_content_as_encrypted_blob_refs() -> None:
    repository = InMemoryWorkflowRepository()
    service = workflow_service(repository=repository)

    workflow = service.create_workflow("alice", "Daily rain alert", rain_graph())
    raw_workflow_rows = json.dumps(repository.workflows, sort_keys=True)
    raw_blob_rows = json.dumps(repository.encrypted_blobs, sort_keys=True)

    assert service.get_workflow(workflow.id, "alice").title == "Daily rain alert"
    assert "Daily rain alert" not in raw_workflow_rows
    assert "Berlin" not in raw_workflow_rows
    assert "weather" not in raw_workflow_rows
    assert "alice" not in raw_workflow_rows
    assert "encrypted_graph_ref" in raw_workflow_rows
    assert "Daily rain alert" not in raw_blob_rows
    assert "Berlin" not in raw_blob_rows
    assert "weather" not in raw_blob_rows
    assert "alice" not in raw_blob_rows


# contract-test: supporting surface=rest_api assertions=workflows.content.encrypted-retained
def test_directus_workflow_repository_persists_workflow_records_without_plaintext(monkeypatch) -> None:
    repository = DirectusWorkflowRepository(base_url="http://directus.test", token="test-token")
    fake_client = FakeDirectusClient()
    setattr(repository, "_client", fake_client)
    transaction = InMemoryWorkflowRepository()
    atomic_commits = []

    def fake_authoring_request(method, path, *, payload=None):
        result = transaction.authoring_request(method, path, payload=payload)
        if path == "/":
            atomic_commits.append(payload)
            for item in payload["writes"]:
                record = item["record"]
                fake_client.collections.setdefault("workflows", {})[record["id"]] = {
                    "id": record["id"], "workflow_id": record["id"],
                    "hashed_user_id": record["owner_hash"], "status": record["status"],
                    "record_json": record,
                }
            for blob in payload["blobs"]:
                fake_client.collections.setdefault("workflow_encrypted_blobs", {})[blob["ref"]] = {
                    "id": blob["ref"], "ref": blob["ref"], "hashed_user_id": blob["owner_hash"],
                    "kind": blob["kind"], "ciphertext": blob["ciphertext"],
                    "checksum": blob["checksum"], "vault_key_ref": blob.get("vault_key_ref"),
                    "key_version": blob.get("key_version"), "created_at": blob["created_at"],
                }
        return result

    monkeypatch.setattr(repository, "authoring_request", fake_authoring_request)
    service = workflow_service(repository=repository)

    workflow = service.create_workflow("alice", "Daily rain alert", rain_graph(), enabled=True)
    assert len(atomic_commits) == 1
    assert not [request for request in fake_client.requests if request[0] == "POST"]
    loaded = service.get_workflow(workflow.id, "alice")
    raw_workflow_rows = json.dumps(fake_client.collections["workflows"], sort_keys=True)
    raw_blob_rows = json.dumps(fake_client.collections["workflow_encrypted_blobs"], sort_keys=True)

    assert loaded.id == workflow.id
    assert service.list_workflows("alice")[0].title == "Daily rain alert"
    assert "Daily rain alert" not in raw_workflow_rows
    assert "Berlin" not in raw_workflow_rows
    assert "Daily rain alert" not in raw_blob_rows
    assert "Berlin" not in raw_blob_rows


# contract-test: direct surface=rest_api assertions=teams.context.full-switch-local
def test_team_member_durable_edit_preserves_creator_owner_and_each_blob_vault_key(monkeypatch) -> None:
    repository = DirectusWorkflowRepository(base_url="http://directus.test", token="test-token")
    fake_client = FakeDirectusClient()
    setattr(repository, "_client", fake_client)
    transaction = InMemoryWorkflowRepository()
    encryption = FakeVaultEncryptionService()

    def fake_authoring_request(method, path, *, payload=None):
        result = transaction.authoring_request(method, path, payload=payload)
        if path == "/":
            for item in payload["writes"]:
                record = item["record"]
                fake_client.collections.setdefault("workflows", {})[record["id"]] = {
                    "id": record["id"], "workflow_id": record["id"],
                    "hashed_user_id": record["owner_hash"], "hashed_team_id": record.get("hashed_team_id"),
                    "status": record["status"], "record_json": record,
                }
            for blob in payload["blobs"]:
                fake_client.collections.setdefault("workflow_encrypted_blobs", {})[blob["ref"]] = {
                    "id": blob["ref"], "ref": blob["ref"], "hashed_user_id": blob["owner_hash"],
                    "kind": blob["kind"], "ciphertext": blob["ciphertext"],
                    "checksum": blob["checksum"], "vault_key_ref": blob.get("vault_key_ref"),
                    "key_version": blob.get("key_version"), "created_at": blob["created_at"],
                }
        return result

    monkeypatch.setattr(repository, "authoring_request", fake_authoring_request)
    service = WorkflowService(repository=repository, payload_cipher=VaultWorkflowPayloadCipher(encryption))
    blank_graph = {"version": 1, "trigger_node_id": None, "nodes": [], "edges": []}
    created = service.create_workflow("alice", "Shared", blank_graph, vault_key_id="alice-key", team_id="team-a")
    old_ref = fake_client.collections["workflows"][created.id]["record_json"]["encrypted_title_ref"]
    updated = service.update_workflow(created.id, "bob", title="Edited by Bob", vault_key_id="bob-key", team_id="team-a")

    assert updated.title == "Edited by Bob"
    assert service.get_workflow(created.id, "alice", "alice-key", "team-a").title == "Edited by Bob"
    assert service.get_workflow(created.id, "bob", "bob-key", "team-a").title == "Edited by Bob"
    record = fake_client.collections["workflows"][created.id]["record_json"]
    blobs = fake_client.collections["workflow_encrypted_blobs"]
    assert record["owner_hash"] == _hash_owner_id("alice")
    assert {blob["hashed_user_id"] for blob in blobs.values()} == {_hash_owner_id("alice")}
    assert blobs[old_ref]["vault_key_ref"] == "alice-key"
    assert blobs[record["encrypted_title_ref"]]["vault_key_ref"] == "bob-key"
    with pytest.raises(KeyError):
        service.get_workflow(created.id, "alice", "alice-key")
    with pytest.raises(KeyError):
        service.get_workflow(created.id, "bob", "bob-key")
    with pytest.raises(KeyError):
        service.get_workflow(created.id, "bob", "bob-key", "team-b")


# contract-test: direct surface=rest_api assertions=teams.context.full-switch-local
def test_queued_workflow_commit_requires_current_team_write_role() -> None:
    repository = DirectusWorkflowRepository(base_url="http://directus.test", token="test-token")
    client = FakeDirectusClient()
    repository._client = client
    team_hash = hashlib.sha256(b"team-a").hexdigest()
    user_hash = hashlib.sha256(b"alice").hexdigest()
    membership = {"id": "member-1", "hashed_team_id": team_hash, "hashed_user_id": user_hash,
                  "status": "active", "role": "member"}
    team = {"id": "team-1", "hashed_team_id": team_hash, "status": "active"}
    client.collections["team_memberships"] = {"member-1": membership}
    client.collections["teams"] = {"team-1": team}
    repository.require_team_write_role("team-a", "alice")
    membership["role"] = "viewer"
    with pytest.raises(TeamPermissionError):
        repository.require_team_write_role("team-a", "alice")
    membership["role"] = "member"
    team["status"] = "deleted"
    with pytest.raises(TeamPermissionError):
        repository.require_team_write_role("team-a", "alice")


# contract-test: supporting surface=rest_api assertions=workflows.execution.lifecycle-visible
def test_directus_workflow_repository_updates_accepted_run_by_public_run_id(monkeypatch) -> None:
    repository = DirectusWorkflowRepository(base_url="http://directus.test", token="test-token")
    fake_client = FakeDirectusClient()
    setattr(repository, "_client", fake_client)
    fake_client.collections["workflow_runs"] = {
        "directus-row": {"id": "directus-row", "run_id": "accepted-run"}
    }

    def fake_transaction(target, **data):
        assert target is repository
        assert data["action"] == "save_run"
        assert data["run_id"] == "accepted-run"
        assert data["hashed_user_id"] == "user_sha256:owner"
        row = next(row for row in fake_client.collections["workflow_runs"].values() if row["run_id"] == data["run_id"])
        row.update({key: value for key, value in data["run"].items() if key != "id"})
        return {"status": "saved"}
    monkeypatch.setattr("backend.core.api.app.services.workflow_delivery_history.runtime_transaction", fake_transaction)

    repository.save_run(
        {
            "id": "accepted-run",
            "workflow_id": "workflow-1",
            "version_id": "version-1",
            "owner_hash": "user_sha256:owner",
            "trigger_type": "schedule",
            "status": "completed",
            "started_at": 100,
            "finished_at": 101,
            "cost_summary": {},
            "content_retention_mode": "last_5",
            "content_available": False,
            "content_storage": "durable",
        }
    )

    rows = fake_client.collections["workflow_runs"]
    assert list(rows) == ["directus-row"]
    assert rows["directus-row"]["run_id"] == "accepted-run"
    assert rows["directus-row"]["status"] == "completed"


# contract-test: supporting surface=rest_api assertions=workflows.execution.lifecycle-visible
def test_directus_workflow_repository_lists_runtime_accepted_run_without_record_json() -> None:
    repository = DirectusWorkflowRepository(base_url="http://directus.test", token="test-token")
    fake_client = FakeDirectusClient()
    setattr(repository, "_client", fake_client)
    fake_client.collections["workflow_runs"] = {
        "directus-row": {
            "id": "directus-row",
            "run_id": "accepted-run",
            "workflow_id": "workflow-1",
            "version_id": "version-1",
            "hashed_user_id": repository.workflow_owner_hash("alice"),
            "trigger_type": "manual",
            "status": "queued",
            "content_retention_mode": "last_5",
            "content_available": False,
        }
    }

    assert repository.list_runs("workflow-1", "alice") == [
        {
            "id": "accepted-run",
            "workflow_id": "workflow-1",
            "version_id": "version-1",
            "owner_hash": repository.workflow_owner_hash("alice"),
            "trigger_id": None,
            "trigger_type": "manual",
            "status": "queued",
            "accepted_at": None,
            "started_at": None,
            "finished_at": None,
            "error_summary": None,
            "cost_summary": {},
            "content_retention_mode": "last_5",
            "content_available": False,
            "content_storage": None,
            "content_expires_at": None,
            "encrypted_content_ref": None,
            "encrypted_invocation_ref": None,
            "encrypted_content_checksum": None,
            "cancellation_requested_at": None,
            "cancelled_at": None,
        }
    ]


# contract-test: supporting surface=rest_api assertions=workflows.content.encrypted-retained
def test_workflow_cipher_uses_existing_vault_encryption_service() -> None:
    repository = InMemoryWorkflowRepository()
    encryption = FakeVaultEncryptionService()
    service = WorkflowService(
        repository=repository,
        payload_cipher=VaultWorkflowPayloadCipher(encryption),
    )

    workflow = service.create_workflow("alice", "Daily rain alert", rain_graph(), vault_key_id="vault-key-alice")
    loaded = service.get_workflow(workflow.id, "alice", vault_key_id="vault-key-alice")
    raw_workflow_rows = json.dumps(repository.workflows, sort_keys=True)
    raw_blob_rows = json.dumps(repository.encrypted_blobs, sort_keys=True)

    assert loaded.title == "Daily rain alert"
    assert encryption.encrypt_calls
    assert encryption.decrypt_calls
    assert {call[1] for call in encryption.encrypt_calls} == {"vault-key-alice"}
    assert "Daily rain alert" not in raw_workflow_rows
    assert "Berlin" not in raw_workflow_rows
    assert "Daily rain alert" not in raw_blob_rows
    assert "Berlin" not in raw_blob_rows
    assert all(blob["ciphertext"].startswith("vault:v1:") for blob in repository.encrypted_blobs.values())


# contract-test: supporting surface=rest_api assertions=workflows.content.encrypted-retained
@pytest.mark.asyncio
async def test_workflow_vault_batch_encrypts_with_one_owner_key_request() -> None:
    encryption = object.__new__(EncryptionService)
    encryption.transit_mount = "transit"
    requests: list[tuple[str, str, dict[str, Any]]] = []

    async def vault_request(method: str, path: str, payload: dict[str, Any]) -> dict[str, Any]:
        requests.append((method, path, payload))
        return {"data": {"batch_results": [
            {"ciphertext": f"vault:v1:{index}"} for index in range(len(payload["batch_input"]))
        ]}}

    encryption._vault_request = vault_request
    encrypted = await encryption.encrypt_many_with_user_key(["first", "second"], "alice-key")

    assert encrypted == [("vault:v1:0", "v1"), ("vault:v1:1", "v1")]
    assert len(requests) == 1
    assert requests[0][0:2] == ("post", "transit/encrypt/alice-key")
    assert len(requests[0][2]["batch_input"]) == 2
    assert all(item["context"] == "YWxpY2Uta2V5" for item in requests[0][2]["batch_input"])


# contract-test: supporting surface=rest_api assertions=workflows.content.encrypted-retained,workflows.access.boundaries
def test_workflow_vault_cipher_fails_closed_without_vault_key_id() -> None:
    service = WorkflowService(
        repository=InMemoryWorkflowRepository(),
        payload_cipher=VaultWorkflowPayloadCipher(FakeVaultEncryptionService()),
    )

    with pytest.raises(RuntimeError, match="Vault key id"):
        service.create_workflow("alice", "Daily rain alert", rain_graph())


# contract-test: supporting surface=rest_api assertions=workflows.content.encrypted-retained
def test_workflow_run_content_retention_defaults_updates_and_rejects_unknown_values() -> None:
    service = workflow_service()
    workflow = service.create_workflow("alice", "Daily rain alert", rain_graph())

    assert workflow.run_content_retention == "last_5"
    assert service.update_workflow(workflow.id, "alice", run_content_retention="none").run_content_retention == "none"
    with pytest.raises(ValueError, match="not_a_mode"):
        service.update_workflow(workflow.id, "alice", run_content_retention="not_a_mode")


# contract-test: supporting surface=rest_api assertions=workflows.activation.reachable-side-effect,workflows.mvp.steps
def test_graph_completes_without_explicit_end_node() -> None:
    graph = WorkflowGraph.model_validate(rain_graph())

    assert {node.id for node in graph.nodes} == {"trigger", "weather", "decision", "notify", "email"}


# contract-test: supporting surface=rest_api assertions=workflows.content.encrypted-retained,workflows.access.boundaries
def test_workflow_template_export_excludes_runtime_context_and_imports_disabled() -> None:
    service = workflow_service()
    workflow = service.create_workflow(
        "alice",
        "Daily rain alert",
        rain_graph(),
        enabled=True,
        source="chat",
        source_chat_id="chat-1",
    )

    payload = build_workflow_template_share_payload(workflow)
    serialized = json.dumps(payload.model_dump(mode="json"), sort_keys=True)

    assert payload.title == "Daily rain alert"
    assert payload.import_enabled is False
    assert payload.binding_requirements
    assert "weather" in payload.required_app_capabilities
    assert "source_chat_id" not in serialized
    assert "next_run_at" not in serialized
    assert "workflow_run" not in serialized
    assert "connected_account" not in serialized
    assert "access_token" not in serialized


# contract-test: supporting surface=rest_api assertions=workflows.content.encrypted-retained,workflows.access.boundaries
def test_workflow_template_export_excludes_notification_destinations() -> None:
    graph = rain_graph()
    graph["nodes"][3]["config"].update({"recipient": "alice@example.com", "channel": "push-device-1"})
    workflow = workflow_service().create_workflow("alice", "Notify me", graph)

    payload = build_workflow_template_share_payload(workflow)
    serialized = json.dumps(payload.model_dump(mode="json"), sort_keys=True)

    assert "alice@example.com" not in serialized
    assert "push-device-1" not in serialized
    assert "recipient" not in serialized
    assert "channel" not in serialized


# contract-test: supporting surface=rest_api assertions=workflows.content.encrypted-retained,workflows.access.boundaries
def test_workflow_template_export_rejects_sensitive_recursive_keys() -> None:
    graph = rain_graph()
    graph["nodes"][1]["config"]["input"]["access_token"] = "secret-token"
    workflow = workflow_service().create_workflow("alice", "Unsafe", graph)

    with pytest.raises(WorkflowTemplateSensitiveFieldError, match="access_token"):
        build_workflow_template_share_payload(workflow)


@pytest.mark.parametrize("field_name", ["authToken", "bearer_token", "account_id", "connection_id", "provider_user_id"])
# contract-test: supporting surface=rest_api assertions=workflows.content.encrypted-retained,workflows.access.boundaries
def test_workflow_template_export_rejects_sensitive_key_variants(field_name: str) -> None:
    graph = rain_graph()
    graph["nodes"][1]["config"]["input"][field_name] = "private-runtime-value"
    workflow = workflow_service().create_workflow("alice", "Unsafe", graph)

    with pytest.raises(WorkflowTemplateSensitiveFieldError, match=field_name):
        build_workflow_template_share_payload(workflow)


# contract-test: supporting surface=rest_api assertions=workflows.execution.lifecycle-visible,workflows.content.encrypted-retained
def test_temporary_workflow_lifecycle_can_be_kept_and_cleaned_up() -> None:
    repository = InMemoryWorkflowRepository()
    service = workflow_service(repository=repository)
    workflow = service.create_workflow(
        "alice",
        "Temporary rain reminder",
        rain_graph(),
        lifecycle=WorkflowLifecycle.TEMPORARY,
        source="chat",
        source_chat_id="chat-1",
        created_by_assistant=True,
    )

    assert workflow.lifecycle == WorkflowLifecycle.TEMPORARY
    assert workflow.auto_delete_at is not None
    assert workflow.auto_delete_at - workflow.created_at >= WORKFLOW_TEMPORARY_TTL_SECONDS
    assert service.list_workflows("alice") == []
    assert service.list_temporary_workflows("alice")[0].id == workflow.id

    with pytest.raises(ValueError, match="no sooner than seven days"):
        service.create_workflow(
            "alice",
            "Too short",
            rain_graph(),
            lifecycle=WorkflowLifecycle.TEMPORARY,
            auto_delete_at=workflow.created_at + WORKFLOW_TEMPORARY_TTL_SECONDS - 1,
        )

    kept = service.keep_temporary_workflow(workflow.id, "alice")

    assert kept.lifecycle == WorkflowLifecycle.PERSISTED
    assert kept.auto_delete_at is None
    assert kept.kept_at is not None
    assert service.list_workflows("alice")[0].id == workflow.id


# contract-test: supporting surface=rest_api assertions=workflows.execution.lifecycle-visible,workflows.content.encrypted-retained
def test_expired_temporary_workflows_are_deleted_by_cleanup_not_by_run() -> None:
    repository = InMemoryWorkflowRepository()
    service = workflow_service(repository=repository)
    workflow = service.create_workflow(
        "alice",
        "Expired temporary workflow",
        rain_graph(),
        lifecycle="temporary",
    )
    assert workflow.auto_delete_at is not None

    assert service.get_workflow(workflow.id, "alice").id == workflow.id
    assert service.cleanup_expired_temporary_workflows("alice", now=workflow.auto_delete_at - 1) == 0
    assert service.get_workflow(workflow.id, "alice").id == workflow.id

    assert service.cleanup_expired_temporary_workflows("alice", now=workflow.auto_delete_at + 1) == 1
    with pytest.raises(KeyError):
        service.get_workflow(workflow.id, "alice")


# contract-test: supporting surface=rest_api assertions=workflows.activation.reachable-side-effect,workflows.control.typed-data
def test_manual_runs_validate_required_start_input_schema() -> None:
    graph = rain_graph()
    graph["nodes"][0] = {
        "id": "trigger",
        "type": "manual_trigger",
        "config": {
            "required_start_input_schema": {
                "type": "object",
                "properties": {"city": {"type": "string"}},
                "required": ["city"],
            }
        },
    }
    service = workflow_service()
    workflow = service.create_workflow("alice", "Manual city workflow", graph)

    with pytest.raises(WorkflowMissingInputError, match="city"):
        service.validate_manual_run_input(workflow, {})

    service.validate_manual_run_input(workflow, {"city": "Berlin"})


# contract-test: supporting surface=rest_api assertions=workflows.actions.skill-contract,workflows.mvp.steps
def test_capabilities_include_safe_v1_app_skills_and_disabled_custom_code(filesystem_capabilities: None) -> None:
    service = workflow_service()
    capabilities = {item.id: item for item in service.capabilities()}

    assert capabilities["weather.forecast"].enabled is True
    assert capabilities["news.search"].enabled is True
    assert capabilities["web.search"].enabled is True
    assert capabilities["events.search"].enabled is True
    assert capabilities["ai.ask"].enabled is True
    assert capabilities["custom_code"].enabled is False
    assert capabilities["for_each"].enabled is True
    assert capabilities["for_each"].metadata["items_type"] == "typed_array_reference"
    options = capabilities["check.ai.options"]
    assert options.enabled is True
    assert options.metadata["node_type"] == "check"
    assert options.metadata["selection_modes"] == ["single", "multiple"]
    assert "selected_options" in options.metadata["outputs"]
    assert "matched" not in options.metadata["outputs"]


# contract-test: supporting surface=rest_api assertions=workflows.access.boundaries
def test_capabilities_include_owner_scoped_persisted_workflows_only(filesystem_capabilities: None) -> None:
    service = workflow_service()
    persisted = service.create_workflow("alice", "Weekly AI news", rain_graph())
    service.create_workflow("alice", "Temporary chat workflow", rain_graph(), lifecycle="temporary")
    service.create_workflow("bob", "Bob workflow", rain_graph())

    capabilities = {item.id: item for item in service.capabilities(user_id="alice")}

    assert f"workflow:{persisted.id}" in capabilities
    assert capabilities[f"workflow:{persisted.id}"].title == "Weekly AI news"
    assert all(item.title != "Temporary chat workflow" for item in capabilities.values())
    assert all(item.title != "Bob workflow" for item in capabilities.values())
