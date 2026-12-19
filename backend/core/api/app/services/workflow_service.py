# backend/core/api/app/services/workflow_service.py
#
# Workflow persistence, graph validation, ownership, and capability service.
# The in-memory repository keeps focused tests and local dev usable before the
# Directus collection bootstrap has been applied; route callers still go through
# this service so Directus-backed storage can replace the repository cleanly.
#
# Spec: docs/specs/workflows-v1/spec.yml

from __future__ import annotations

import asyncio
import concurrent.futures
import hashlib
import json
import logging
import os
import threading
import time
import uuid
from copy import deepcopy
from datetime import date, datetime
from typing import Any, Protocol

import httpx
from backend.core.api.app.services.directus import items_gateway_routing
from backend.core.api.app.services.directus.team_methods import TeamPermissionError, hash_id

from backend.core.api.app.services.feature_availability_service import (
    FeatureAvailabilityService,
    FeatureDefinition,
)
from backend.core.api.app.services.workflow_models import (
    WorkflowCapability,
    WorkflowDetail,
    WorkflowGraph,
    WorkflowLifecycle,
    WorkflowMissingInputError,
    WorkflowNodeType,
    WorkflowRunDetail,
    WorkflowRunContentRetention,
    WorkflowRunContentStorage,
    WorkflowRunStatus,
    WorkflowStatus,
    WorkflowSummary,
    WorkflowValidationError,
    WorkflowVersionDetail,
    WorkflowVersionSummary,
    validate_workflow_composition_refs,
    validate_workflow_readiness,
    validate_workflow_return_output_types,
)
from backend.core.api.app.services.workflow_identity_service import (
    DEFAULT_WORKFLOW_CATEGORY,
    DEFAULT_WORKFLOW_ICON,
    normalize_workflow_identity,
    resolve_deterministic_workflow_identity,
)
from backend.core.api.app.services.workflow_scheduler_service import WorkflowSchedulerService
from backend.core.api.app.utils.encryption import EncryptionService
from backend.shared.python_utils.encrypted_slug_metadata import (
    DuplicateObjectSlugError,
    is_slug_unique_violation,
    validate_encrypted_slug_metadata,
)


WORKFLOW_PLATFORM_FEATURE = "platform:workflows"
WORKFLOW_EPHEMERAL_RUN_CONTENT_TTL_SECONDS = 7 * 24 * 60 * 60
WORKFLOW_DURABLE_RUN_CONTENT_LIMIT = 5
WORKFLOW_TEMPORARY_TTL_SECONDS = 7 * 24 * 60 * 60
WORKFLOW_AUTHORING_MUTATION_TTL_SECONDS = 7 * 24 * 60 * 60
WORKFLOW_VERSION_HISTORY_LIMIT = 25

logger = logging.getLogger(__name__)


def _hash_owner_id(user_id: str) -> str:
    return "user_sha256:" + hashlib.sha256(user_id.encode("utf-8")).hexdigest()


def validate_workflow_return_outputs(graph: WorkflowGraph, selected: Any) -> None:
    """Validate a bounded, typed caller projection before waiving Send readiness."""
    if not isinstance(selected, dict) or len(selected) > 12:
        raise ValueError("Too many workflow invocation routes")
    if not selected:
        return
    node_by_id = {node.id: node for node in graph.nodes}
    outgoing: dict[str, set[str]] = {node.id: set() for node in graph.nodes}
    for edge in graph.edges:
        outgoing[edge.from_node].add(edge.to_node)

    def descendants(start: str | None) -> set[str]:
        seen: set[str] = set()
        pending = [start] if start is not None else []
        while pending:
            node_id = pending.pop()
            if node_id in seen:
                continue
            seen.add(node_id)
            pending.extend(outgoing[node_id])
        return seen

    incoming = {edge.to_node for edge in graph.edges}
    roots = [node.id for node in graph.nodes if node.id not in incoming]
    entry = graph.trigger_node_id or (roots[0] if len(roots) == 1 else None)
    reachable = descendants(entry)
    loop_body: set[str] = set()
    for loop in (node for node in graph.nodes if node.type == WorkflowNodeType.FOR_EACH):
        loop_edges = [edge for edge in graph.edges if edge.from_node == loop.id]
        body = next((edge.to_node for edge in loop_edges if edge.branch == "body"), None)
        continuation = next((edge.to_node for edge in loop_edges if edge.branch is None), None)
        loop_body.update(descendants(body) - descendants(continuation))
    for name, typed_ref in selected.items():
        if not isinstance(name, str) or not 1 <= len(name) <= 80 or not name.replace("_", "").isalnum():
            raise ValueError("Invalid returned output name")
        if not isinstance(typed_ref, dict) or set(typed_ref) != {"ref", "type"}:
            raise ValueError("Returned outputs require a typed reference")
        ref = typed_ref["ref"]
        value_type = typed_ref["type"]
        if not isinstance(ref, str) or len(ref) > 250 or not ref.startswith("$nodes.") or not isinstance(value_type, str) or value_type not in {"string", "number", "integer", "boolean", "object", "array"}:
            raise ValueError("Invalid returned output reference")
        parts = ref.split(".")
        if len(parts) < 4 or parts[1] not in node_by_id or parts[2] != "output" or any(not part for part in parts[3:]):
            raise ValueError("Returned output must reference a graph node output")
        if parts[1] not in reachable:
            raise ValueError("Returned output must reference a reachable graph node")
        if parts[1] in loop_body:
            raise ValueError("Returned output must use the For each aggregate, not a loop body step")
    validate_workflow_return_output_types(graph, selected)


def _hash_project_id(project_id: str) -> str:
    return hashlib.sha256(project_id.encode("utf-8")).hexdigest()


def _hash_team_id(team_id: str) -> str:
    return hashlib.sha256(team_id.encode("utf-8")).hexdigest()


def _trigger_storage_type(node_type: str) -> str:
    return node_type.removesuffix("_trigger")


def _event_project_hash(event_config: dict[str, Any]) -> str | None:
    scope = event_config.get("scope")
    if not isinstance(scope, dict):
        raise WorkflowValidationError("Event trigger nodes require event.scope")
    project_hash = scope.get("project_hash") or scope.get("hashed_project_id")
    if project_hash is not None:
        if not isinstance(project_hash, str) or len(project_hash) != 64 or any(character not in "0123456789abcdef" for character in project_hash.lower()):
            raise WorkflowValidationError("Event trigger project hash must be a SHA256 hex digest")
        return project_hash.lower()
    project_id = scope.get("project_id")
    if project_id is None:
        return None
    if not isinstance(project_id, str) or not project_id:
        raise WorkflowValidationError("Event trigger project_id must be a non-empty string")
    return _hash_project_id(project_id)


def _stable_json_default(value: Any) -> str:
    """Encode temporal workflow values using their canonical ISO representation."""
    if isinstance(value, (date, datetime)):
        return value.isoformat()
    raise TypeError(f"Object of type {value.__class__.__name__} is not JSON serializable")


def _stable_json(value: Any) -> str:
    return json.dumps(
        value,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=True,
        default=_stable_json_default,
    )


def _workflow_list_sort_key(record: dict[str, Any]) -> tuple[int, int, int]:
    """Put enabled scheduled workflows first without obscuring recent manual/draft work."""
    next_run_at = record.get("next_run_at")
    if record.get("enabled") and isinstance(next_run_at, int):
        return (0, next_run_at, 0)
    return (1, 0, -int(record.get("updated_at") or 0))


class WorkflowPayloadCipher(Protocol):
    requires_vault_key_id: bool

    def encrypt_json(self, payload: Any, vault_key_id: str | None) -> dict[str, str]:
        """Encrypt a JSON payload and return persisted blob fields."""

    def decrypt_json(self, blob: dict[str, Any], vault_key_id: str | None) -> Any:
        """Decrypt persisted blob fields into a JSON payload."""


class VaultWorkflowPayloadCipher:
    """Vault Transit backed workflow payload encryption."""

    requires_vault_key_id = True

    def __init__(self, encryption_service: EncryptionService | None = None) -> None:
        self.encryption_service = encryption_service or EncryptionService()

    def encrypt_json(self, payload: Any, vault_key_id: str | None) -> dict[str, str]:
        if not vault_key_id:
            raise RuntimeError("Workflow payload encryption requires a user Vault key id")
        plaintext = _stable_json(payload)
        checksum = "sha256:" + hashlib.sha256(plaintext.encode("utf-8")).hexdigest()
        ciphertext, key_version = _run_async_blocking(self.encryption_service.encrypt_with_user_key(plaintext, vault_key_id))
        return {
            "ciphertext": ciphertext,
            "checksum": checksum,
            "vault_key_ref": vault_key_id,
            "key_version": key_version,
        }

    def encrypt_json_many(self, payloads: list[Any], vault_key_id: str | None) -> list[dict[str, str]]:
        if not vault_key_id:
            raise RuntimeError("Workflow payload encryption requires a user Vault key id")
        plaintexts = [_stable_json(payload) for payload in payloads]
        encrypted = _run_async_blocking(self.encryption_service.encrypt_many_with_user_key(plaintexts, vault_key_id))
        if len(encrypted) != len(plaintexts):
            raise RuntimeError("Vault returned an incomplete workflow encryption batch")
        return [
            {"ciphertext": ciphertext, "checksum": "sha256:" + hashlib.sha256(plaintext.encode("utf-8")).hexdigest(),
             "vault_key_ref": vault_key_id, "key_version": key_version}
            for plaintext, (ciphertext, key_version) in zip(plaintexts, encrypted)
        ]

    def decrypt_json(self, blob: dict[str, Any], vault_key_id: str | None) -> Any:
        key_ref = blob.get("vault_key_ref") or vault_key_id
        if not key_ref:
            raise RuntimeError("Workflow payload decryption requires a user Vault key id")
        plaintext = _run_async_blocking(self.encryption_service.decrypt_with_user_key(blob["ciphertext"], str(key_ref)))
        if plaintext is None:
            raise RuntimeError("Vault returned no plaintext for workflow payload")
        checksum = "sha256:" + hashlib.sha256(plaintext.encode("utf-8")).hexdigest()
        if blob.get("checksum") and blob["checksum"] != checksum:
            raise RuntimeError("Workflow payload checksum mismatch")
        return json.loads(plaintext)


def _run_async_blocking(coro: Any) -> Any:
    """Run an async Vault call from sync workflow service code without reusing event loops."""
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(coro)
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as executor:
        return executor.submit(lambda: asyncio.run(coro)).result()


class WorkflowNotFoundError(KeyError):
    """Raised when a workflow or run does not exist for the current owner."""


class WorkflowFeatureDisabledError(PermissionError):
    """Raised when platform:workflows is disabled."""


class WorkflowRunNotCancellableError(ValueError):
    """Raised when an owner requests cancellation for a terminal workflow run."""


class WorkflowVersionCurrentError(ValueError):
    """Raised when an owner attempts to restore the version already in use."""


class WorkflowAuthoringConflictError(ValueError):
    """A workflow head changed before a complete authoring batch could commit."""


class WorkflowTeamExecutionUnavailableError(ValueError):
    """A Team workflow cannot be activated until Team execution is supported."""

    def __init__(self) -> None:
        super().__init__("Team workflows cannot be enabled until Team execution is available.")


class WorkflowBindingRequirementsUnresolvedError(ValueError):
    """Raised when an imported workflow is enabled before its local bindings exist."""

    def __init__(self, unresolved_binding_requirements: list[dict[str, Any]]) -> None:
        self.unresolved_binding_requirements = unresolved_binding_requirements
        super().__init__("Imported workflow has unresolved binding requirements")


class WorkflowBindingRequirementUnresolvedError(ValueError):
    """Raised when the server cannot verify one imported binding requirement."""

    def __init__(self, reason: str) -> None:
        self.reason = reason
        super().__init__(reason)


class InMemoryWorkflowRepository:
    """Small repository used by tests and as a dev fallback before Directus setup."""

    def __init__(self) -> None:
        self.workflows: dict[str, dict[str, Any]] = {}
        self.runs: dict[str, dict[str, Any]] = {}
        self.encrypted_blobs: dict[str, dict[str, Any]] = {}
        self.triggers: dict[str, dict[str, Any]] = {}
        self.template_projections: dict[str, dict[str, Any]] = {}
        self.authoring_receipts: dict[str, dict[str, Any]] = {}
        self.authoring_mutations: dict[str, list[dict[str, Any]]] = {}
        self._authoring_lock = threading.RLock()

    def authoring_request(self, method: str, path: str, *, payload: dict[str, Any] | None = None) -> dict[str, Any]:
        payload = payload or {}
        operation_id = str(payload.get("operation_id") or "")
        with self._authoring_lock:
            if path == "/receipt" and method == "POST":
                receipt = self.authoring_receipts.get(operation_id)
                if receipt and (receipt["owner_hash"] != payload.get("owner_hash") or receipt["request_hash"] != payload.get("request_hash")):
                    raise WorkflowAuthoringConflictError("Workflow authoring operation id was reused")
                return {"found": bool(receipt), **deepcopy(receipt or {})}
            if path == "/operation" and method == "POST":
                receipt = self.authoring_receipts.get(operation_id)
                if not receipt or receipt["owner_hash"] != payload.get("owner_hash"):
                    return {"found": False}
                return {"found": True, **deepcopy(receipt), "mutations": deepcopy(self.authoring_mutations[operation_id])}
            if path != "/" or method != "POST":
                raise ValueError("Unsupported in-memory authoring transaction request")
            receipt = self.authoring_receipts.get(operation_id)
            if receipt:
                if receipt["owner_hash"] != payload.get("owner_hash") or receipt["request_hash"] != payload.get("request_hash"):
                    raise WorkflowAuthoringConflictError("Workflow authoring operation id was reused")
                return deepcopy(receipt)
            if payload.get("undo_of_operation_id"):
                original_id = payload["undo_of_operation_id"]
                original = self.authoring_receipts.get(original_id)
                prior_mutations = self.authoring_mutations.get(original_id) or []
                expected_outcomes = {item["workflow_id"]: item["version"] for item in (original or {}).get("outcomes", [])}
                if (not original or original["owner_hash"] != payload["owner_hash"]
                        or len(prior_mutations) != len(payload["writes"])
                        or any(item.get("undone_at") is not None for item in prior_mutations)
                        or any(expected_outcomes.get(item["workflow_id"]) != item["expected_version"]
                               for item in payload["writes"])):
                    raise WorkflowAuthoringConflictError("Workflow undo conflict")
            for item in payload["writes"]:
                existing = self.workflows.get(item["workflow_id"])
                expected = item["expected_version"]
                if expected is None:
                    if existing:
                        raise WorkflowAuthoringConflictError("Workflow already exists")
                elif not existing or existing.get("owner_hash") != payload["owner_hash"] or int(existing.get("version") or 0) != expected:
                    raise WorkflowAuthoringConflictError("Workflow version changed")
            for blob in payload["blobs"]:
                if blob["owner_hash"] != payload["owner_hash"]:
                    raise PermissionError("Encrypted blob owner mismatch")
            for blob in payload["blobs"]:
                self.encrypted_blobs[blob["ref"]] = deepcopy(blob)
            for item in payload["writes"]:
                self.workflows[item["workflow_id"]] = deepcopy(item["record"])
                trigger = item["trigger"]
                for trigger_id, prior in list(self.triggers.items()):
                    if prior["workflow_id"] == item["workflow_id"]:
                        self.triggers.pop(trigger_id)
                if trigger:
                    self.triggers[trigger["trigger_id"]] = deepcopy(trigger)
            for ref in payload.get("obsolete_refs") or []:
                self.encrypted_blobs.pop(ref, None)
            mutations = deepcopy(payload["mutations"])
            self.authoring_mutations[operation_id] = mutations
            receipt = {"operation_id": operation_id, "owner_hash": payload["owner_hash"],
                       "request_hash": payload["request_hash"], "outcomes": deepcopy(payload["outcomes"])}
            self.authoring_receipts[operation_id] = receipt
            if payload.get("undo_of_operation_id"):
                for mutation in self.authoring_mutations[payload["undo_of_operation_id"]]:
                    mutation["undone_at"] = int(time.time())
            return deepcopy(receipt)

    def save_workflow(self, record: dict[str, Any], *, expected_version: int | None = None) -> dict[str, Any]:
        validate_encrypted_slug_metadata(record, record_label="Workflow")
        with self._authoring_lock:
            if expected_version is not None:
                current = self.workflows.get(record["id"])
                if not current or current.get("owner_hash") != record.get("owner_hash") or int(current["version"]) != expected_version:
                    raise WorkflowAuthoringConflictError("Workflow metadata changed")
                record = deepcopy(record)
                record["version"] = expected_version + 1
            self.workflows[record["id"]] = deepcopy(record)
        return deepcopy(record)

    def list_workflows(self, user_id: str, team_id: str | None = None) -> list[dict[str, Any]]:
        owner_hash = _hash_owner_id(user_id)
        if team_id is not None:
            team_hash = _hash_team_id(team_id)
            return [
                deepcopy(record)
                for record in self.workflows.values()
                if record.get("hashed_team_id") == team_hash and record["status"] != WorkflowStatus.DELETED.value
            ]
        return [
            deepcopy(record)
            for record in self.workflows.values()
            if record["owner_hash"] == owner_hash
            and not record.get("hashed_team_id")
            and record["status"] != WorkflowStatus.DELETED.value
        ]

    def list_all_workflow_records(self, user_id: str | None = None) -> list[dict[str, Any]]:
        owner_hash = _hash_owner_id(user_id) if user_id else None
        return [
            deepcopy(record)
            for record in self.workflows.values()
            if (owner_hash is None or record["owner_hash"] == owner_hash) and record["status"] != WorkflowStatus.DELETED.value
        ]

    def get_workflow(self, workflow_id: str, user_id: str, team_id: str | None = None) -> dict[str, Any] | None:
        record = self.workflows.get(workflow_id)
        if not record or record["status"] == WorkflowStatus.DELETED.value:
            return None
        if team_id is not None:
            return deepcopy(record) if record.get("hashed_team_id") == _hash_team_id(team_id) else None
        if record["owner_hash"] != _hash_owner_id(user_id) or record.get("hashed_team_id"):
            return None
        return deepcopy(record)

    def get_workflow_including_deleted(self, workflow_id: str, user_id: str, team_id: str | None = None) -> dict[str, Any] | None:
        record = self.workflows.get(workflow_id)
        if not record:
            return None
        if team_id is not None:
            return deepcopy(record) if record.get("hashed_team_id") == _hash_team_id(team_id) else None
        if record["owner_hash"] != _hash_owner_id(user_id) or record.get("hashed_team_id"):
            return None
        return deepcopy(record)

    def save_run(self, record: dict[str, Any]) -> dict[str, Any]:
        if self.runs.get(record["id"], {}).get("status") == "deleted":
            raise WorkflowNotFoundError(record["id"])
        self.runs[record["id"]] = deepcopy(record)
        return deepcopy(record)

    def prune_run_content(self, workflow_id: str, run_id: str, user_id: str, content_ref: str) -> bool:
        with self._authoring_lock:
            record = self.runs.get(run_id)
            if not record or record["workflow_id"] != workflow_id or record["owner_hash"] != _hash_owner_id(user_id):
                raise WorkflowNotFoundError(run_id)
            if record.get("status") not in {"completed", "failed", "cancelled"}:
                raise ValueError("Only terminal workflow run content can be pruned")
            if record.get("encrypted_content_ref") != content_ref:
                return False
            record.update(content_available=False, content_storage=WorkflowRunContentStorage.DELETED.value,
                          content_expires_at=None, encrypted_content_ref=None, encrypted_content_checksum=None)
            return True

    def update_workflow_run_status(self, workflow_id: str, owner_hash: str, run_id: str, status: str, updated_at: int) -> None:
        with self._authoring_lock:
            record = self.workflows.get(workflow_id)
            if not record or record.get("owner_hash") != owner_hash or record.get("status") == WorkflowStatus.DELETED.value:
                raise WorkflowNotFoundError(workflow_id)
            record["last_run_id"] = run_id
            record["last_run_status"] = status
            record["updated_at"] = max(int(record.get("updated_at") or 0), updated_at)

    def prune_expired_authoring_mutations(self, cutoff: int, owner_hash: str | None = None) -> int:
        with self._authoring_lock:
            pruned = 0
            for operation_id, rows in list(self.authoring_mutations.items()):
                receipt = self.authoring_receipts.get(operation_id)
                if (not receipt or not rows or (owner_hash and receipt["owner_hash"] != owner_hash)
                        or any(int(row["created_at"]) > cutoff for row in rows)):
                    continue
                for row in rows:
                    for field in ("encrypted_before_ref", "encrypted_after_ref"):
                        if row.get(field):
                            self.encrypted_blobs.pop(row[field], None)
                for outcome in receipt["outcomes"]:
                    outcome["after_ref"] = None
                    outcome["expired"] = True
                self.authoring_mutations.pop(operation_id)
                pruned += len(rows)
            return pruned

    def list_runs(self, workflow_id: str, user_id: str) -> list[dict[str, Any]]:
        owner_hash = _hash_owner_id(user_id)
        return [
            deepcopy(record)
            for record in self.runs.values()
            if record["workflow_id"] == workflow_id and record["owner_hash"] == owner_hash and record.get("status") != "deleted"
        ]

    def list_run_records_for_workflow(self, workflow_id: str) -> list[dict[str, Any]]:
        return [deepcopy(record) for record in self.runs.values() if record["workflow_id"] == workflow_id]

    def get_run(self, workflow_id: str, run_id: str, user_id: str) -> dict[str, Any] | None:
        record = self.runs.get(run_id)
        if not record or record.get("status") == "deleted" or record["workflow_id"] != workflow_id or record["owner_hash"] != _hash_owner_id(user_id):
            return None
        return deepcopy(record)

    def request_run_cancellation(self, workflow_id: str, run_id: str, user_id: str) -> dict[str, Any] | None:
        record = self.get_run(workflow_id, run_id, user_id)
        if not record:
            return None
        if record.get("status") not in {
            WorkflowRunStatus.QUEUED.value,
            WorkflowRunStatus.RUNNING.value,
            WorkflowRunStatus.WAITING.value,
            WorkflowRunStatus.CANCELLATION_REQUESTED.value,
        }:
            raise WorkflowRunNotCancellableError(run_id)
        if record.get("status") != WorkflowRunStatus.CANCELLATION_REQUESTED.value:
            record["status"] = WorkflowRunStatus.CANCELLATION_REQUESTED.value
            record["cancellation_requested_at"] = int(time.time())
            self.save_run(record)
        return record

    def save_encrypted_blob(self, blob: dict[str, Any]) -> dict[str, Any]:
        self.encrypted_blobs[blob["ref"]] = deepcopy(blob)
        return deepcopy(blob)

    def get_encrypted_blob(self, ref: str) -> dict[str, Any] | None:
        blob = self.encrypted_blobs.get(ref)
        return deepcopy(blob) if blob else None

    def get_encrypted_blobs(self, refs: list[str]) -> dict[str, dict[str, Any]]:
        return {ref: deepcopy(self.encrypted_blobs[ref]) for ref in refs if ref in self.encrypted_blobs}

    def save_trigger(self, record: dict[str, Any]) -> dict[str, Any]:
        self.triggers[record["trigger_id"]] = deepcopy(record)
        return deepcopy(record)

    def project_workflow_next_runs(self, records: list[dict[str, Any]]) -> list[dict[str, Any]]:
        from backend.core.api.app.services.workflow_trigger_projection import project_workflow_next_runs
        return project_workflow_next_runs(records, list(self.triggers.values()))

    def get_trigger_for_workflow(self, workflow_id: str, user_id: str) -> dict[str, Any] | None:
        owner_hash = _hash_owner_id(user_id)
        return self.get_trigger_for_workflow_owner_hash(workflow_id, owner_hash)

    def get_trigger_for_workflow_owner_hash(self, workflow_id: str, owner_hash: str) -> dict[str, Any] | None:
        for record in self.triggers.values():
            if record["workflow_id"] == workflow_id and record["owner_hash"] == owner_hash:
                return self._trigger_for_service(record)
        return None

    def list_event_triggers(self, owner_hash: str, hashed_project_id: str, source: str, event_type: str) -> list[dict[str, Any]]:
        return [
            self._trigger_for_service(record)
            for record in self.triggers.values()
            if record.get("enabled")
            and record.get("owner_hash") == owner_hash
            and record.get("hashed_project_id") == hashed_project_id
            and record.get("source") == source
            and record.get("event_type") == event_type
            and record.get("trigger_type") == "event"
        ]

    @staticmethod
    def _trigger_for_service(record: dict[str, Any]) -> dict[str, Any]:
        """Keep the scheduler-only raw owner reference out of service callers."""
        trigger = deepcopy(record)
        trigger.pop("owner_user_id", None)
        return trigger

    def delete_trigger_for_workflow(self, workflow_id: str, user_id: str) -> dict[str, Any] | None:
        return self.delete_trigger_for_workflow_owner_hash(workflow_id, _hash_owner_id(user_id))

    def delete_trigger_for_workflow_owner_hash(self, workflow_id: str, owner_hash: str) -> dict[str, Any] | None:
        trigger = next(
            (
                deepcopy(record)
                for record in self.triggers.values()
                if record["workflow_id"] == workflow_id and record["owner_hash"] == owner_hash
            ),
            None,
        )
        if trigger:
            self.triggers.pop(trigger["trigger_id"], None)
        return trigger

    def delete_encrypted_blob(self, ref: str) -> None:
        self.encrypted_blobs.pop(ref, None)

    def delete_workflow_record(self, workflow_id: str) -> None:
        self.workflows.pop(workflow_id, None)

    def delete_run_record(self, run_id: str) -> None:
        self.runs.pop(run_id, None)

    def update_trigger_next_run(self, trigger_id: str, next_run_at: int, updated_at: int) -> dict[str, Any] | None:
        record = self.triggers.get(trigger_id)
        if not record:
            return None
        record["next_run_at"] = next_run_at
        record["updated_at"] = updated_at
        self.triggers[trigger_id] = deepcopy(record)
        return self._trigger_for_service(record)

    def get_user_vault_key_id(self, user_id: str) -> str | None:
        del user_id
        return None

    def workflow_owner_hash(self, user_id: str) -> str:
        return _hash_owner_id(user_id)

    def save_template_projection(self, record: dict[str, Any]) -> dict[str, Any]:
        existing = self.template_projections.get(record["template_id"])
        if existing and existing["workflow_id"] != record["workflow_id"]:
            raise ValueError("template_id is already assigned to another workflow")
        self.template_projections[record["template_id"]] = deepcopy(record)
        return deepcopy(record)

    def get_template_projection_for_workflow(self, workflow_id: str, user_id: str) -> dict[str, Any] | None:
        owner_hash = _hash_owner_id(user_id)
        for record in self.template_projections.values():
            if record["workflow_id"] == workflow_id and record["owner_hash"] == owner_hash:
                return deepcopy(record)
        return None

    def get_template_projection(self, template_id: str, user_id: str) -> dict[str, Any] | None:
        record = self.template_projections.get(template_id)
        if not record or record["owner_hash"] != _hash_owner_id(user_id):
            return None
        return deepcopy(record)

    def get_public_template_projection(self, template_id: str) -> dict[str, Any] | None:
        record = self.template_projections.get(template_id)
        return deepcopy(record) if record else None


class DirectusWorkflowRepository:
    """Durable workflow repository backed by Directus custom collections."""

    WORKFLOWS = "workflows"
    RUNS = "workflow_runs"
    BLOBS = "workflow_encrypted_blobs"
    TRIGGERS = "workflow_triggers"
    VERSIONS = "workflow_versions"
    TEMPLATE_PROJECTIONS = "workflow_template_projections"

    def authoring_request(self, method: str, path: str, *, payload: dict[str, Any] | None = None) -> dict[str, Any]:
        """Use only the private, token-guarded Directus transaction endpoint."""
        token = os.getenv("INTERNAL_API_SHARED_TOKEN")
        if not token:
            raise RuntimeError("Workflow authoring transaction requires INTERNAL_API_SHARED_TOKEN")
        response = self._client.request(
            method, f"{self.base_url}/workflow-authoring-transaction{path}",
            headers={"x-internal-service-token": token, "Cache-Control": "no-store"},
            json=payload, timeout=30.0,
        )
        if response.status_code == 409:
            raise WorkflowAuthoringConflictError("Workflow changed while the edit was being prepared. Reload and retry.")
        if not (200 <= response.status_code < 300):
            logger.error("Workflow authoring transaction failed: %s", response.status_code)
            response.raise_for_status()
        data = response.json().get("data")
        if not isinstance(data, dict):
            raise RuntimeError("Workflow authoring transaction returned invalid data")
        if path in {"/", "/legacy-head"} and payload:
            try:
                import redis
                scope = payload.get("hashed_team_id") or (payload.get("record") or {}).get("hashed_team_id") or payload.get("owner_hash")
                if isinstance(scope, str) and scope:
                    from backend.core.api.app.services.cache import CacheService
                    settings = CacheService()
                    with redis.Redis(host=settings.host, port=settings.port,
                                     password=settings.DRAGONFLY_PASSWORD,
                                     socket_connect_timeout=0.2, socket_timeout=0.2) as client:
                        # Discovery snapshots now have sliding two-hour retention.
                        # A generation must not expire and make an older snapshot
                        # reachable again; only the encrypted snapshots expire.
                        epoch_key = f"workflow:discovery:epoch:v2:{scope}"
                        with client.pipeline() as pipe:
                            pipe.incr(epoch_key).persist(epoch_key).execute()
            except Exception:
                logger.debug("Workflow discovery cache invalidation unavailable", exc_info=True)
        return data

    def update_workflow_run_status(self, workflow_id: str, owner_hash: str, run_id: str, status: str, updated_at: int) -> None:
        self.authoring_request("POST", "/run-status", payload={
            "workflow_id": workflow_id, "owner_hash": owner_hash, "run_id": run_id,
            "status": status, "updated_at": updated_at,
        })

    def expire_temporary_workflow(self, record: dict[str, Any], cutoff: int) -> None:
        self.authoring_request("POST", "/expire-temporary", payload={
            "workflow_id": record["id"], "owner_hash": record["owner_hash"],
            "hashed_team_id": record.get("hashed_team_id"),
            "expected_version": int(record["version"]), "cutoff": cutoff,
        })

    def purge_chat_embed_workflow(self, record: dict[str, Any], source_chat_id: str) -> None:
        self.authoring_request("POST", "/purge-chat-embed", payload={
            "workflow_id": record["id"], "owner_hash": record["owner_hash"],
            "hashed_team_id": None, "expected_version": int(record["version"]),
            "source_chat_id": source_chat_id, "cutoff": int(time.time()),
        })

    def prune_expired_authoring_mutations(self, cutoff: int, owner_hash: str | None = None) -> int:
        result = self.authoring_request("POST", "/prune-mutations", payload={
            "cutoff": cutoff, "owner_hash": owner_hash,
        })
        return int(result["pruned"])

    def __init__(self, base_url: str | None = None, token: str | None = None) -> None:
        self.base_url = (base_url or os.getenv("CMS_URL") or "http://cms:8055").rstrip("/")
        self.token = token or os.getenv("DIRECTUS_TOKEN")
        self.admin_email = os.getenv("DATABASE_ADMIN_EMAIL")
        self.admin_password = os.getenv("DATABASE_ADMIN_PASSWORD")
        self._admin_token: str | None = None
        self._client = httpx.Client(timeout=5.0)

    def save_workflow(self, record: dict[str, Any], *, expected_version: int | None = None) -> dict[str, Any]:
        validate_encrypted_slug_metadata(record, record_label="Workflow")
        if expected_version is None:
            raise ValueError("Durable workflow metadata writes require an expected version")
        result = self.authoring_request("POST", "/legacy-head", payload={
            "owner_hash": record["owner_hash"], "workflow_id": record["id"],
            "expected_version": expected_version, "record": record,
        })
        persisted = result.get("record")
        if not isinstance(persisted, dict):
            raise RuntimeError("Workflow metadata transaction returned no record")
        return persisted

    def list_workflows(self, user_id: str, team_id: str | None = None) -> list[dict[str, Any]]:
        return self.list_all_workflow_records(user_id=None if team_id else user_id, team_id=team_id)

    def require_team_write_role(self, team_id: str, user_id: str) -> None:
        """Recheck active Team write access at queued authoring commit time."""
        team_hash = _hash_team_id(team_id)
        membership = self._find_one("team_memberships", {"_and": [
            {"hashed_team_id": {"_eq": team_hash}},
            {"hashed_user_id": {"_eq": hash_id(user_id)}},
            {"status": {"_eq": "active"}},
        ]})
        if not membership or membership.get("role") not in {"owner", "admin", "member"}:
            raise TeamPermissionError("Team permission denied")
        team = self._find_one("teams", {"_and": [
            {"hashed_team_id": {"_eq": team_hash}}, {"status": {"_eq": "active"}},
        ]})
        if not team:
            raise TeamPermissionError("Team permission denied")

    def list_all_workflow_records(self, user_id: str | None = None, team_id: str | None = None) -> list[dict[str, Any]]:
        filters: dict[str, Any] = {"status": {"_neq": WorkflowStatus.DELETED.value}}
        if team_id is not None:
            filters["hashed_team_id"] = {"_eq": _hash_team_id(team_id)}
        elif user_id is not None:
            filters["hashed_user_id"] = {"_eq": _hash_owner_id(user_id)}
            filters["hashed_team_id"] = {"_null": True}
        items = self._get_items(self.WORKFLOWS, filters, sort="-updated_at", limit=-1)
        return [deepcopy(item["record_json"]) for item in items if isinstance(item.get("record_json"), dict)]

    def get_workflow(self, workflow_id: str, user_id: str, team_id: str | None = None) -> dict[str, Any] | None:
        context_filter = {"hashed_team_id": {"_eq": _hash_team_id(team_id)}} if team_id is not None else {"hashed_user_id": {"_eq": _hash_owner_id(user_id)}, "hashed_team_id": {"_null": True}}
        item = self._find_one(
            self.WORKFLOWS,
            {"_and": [{"id": {"_eq": workflow_id}}, context_filter]},
        )
        if not item or not isinstance(item.get("record_json"), dict):
            return None
        record = item["record_json"]
        if record.get("status") == WorkflowStatus.DELETED.value:
            return None
        return deepcopy(record)

    def get_workflow_including_deleted(self, workflow_id: str, user_id: str, team_id: str | None = None) -> dict[str, Any] | None:
        context_filter = {"hashed_team_id": {"_eq": _hash_team_id(team_id)}} if team_id is not None else {"hashed_user_id": {"_eq": _hash_owner_id(user_id)}, "hashed_team_id": {"_null": True}}
        item = self._find_one(
            self.WORKFLOWS,
            {"_and": [{"id": {"_eq": workflow_id}}, context_filter]},
        )
        if not item or not isinstance(item.get("record_json"), dict):
            return None
        return deepcopy(item["record_json"])

    def save_run(self, record: dict[str, Any]) -> dict[str, Any]:
        payload = {
            "id": record["id"],
            "run_id": record["id"],
            "workflow_id": record["workflow_id"],
            "version_id": record["version_id"],
            "hashed_user_id": record["owner_hash"],
            "trigger_id": record.get("trigger_id"),
            "trigger_type": record.get("trigger_type"),
            "status": record.get("status"),
            "started_at": record.get("started_at"),
            "finished_at": record.get("finished_at"),
            "cancellation_requested_at": record.get("cancellation_requested_at"),
            "cancelled_at": record.get("cancelled_at"),
            "cancelled_by_hash": record["owner_hash"] if record.get("status") == WorkflowRunStatus.CANCELLED.value else None,
            "cost_summary": record.get("cost_summary"),
            "error_summary": record.get("error_summary"),
            "encrypted_input": None,
            "encrypted_invocation_ref": record.get("encrypted_invocation_ref"),
            "encrypted_output_summary": record.get("encrypted_content_ref"),
            "content_retention_mode": record.get("content_retention_mode"),
            "content_available": record.get("content_available"),
            "content_storage": record.get("content_storage"),
            "content_expires_at": record.get("content_expires_at"),
            "record_json": record,
        }
        from backend.core.api.app.services.workflow_delivery_history import runtime_transaction
        runtime_transaction(self, action="save_run", workflow_id=record["workflow_id"],
                            run_id=record["id"], hashed_user_id=record["owner_hash"], run=payload)
        return deepcopy(record)

    def prune_run_content(self, workflow_id: str, run_id: str, user_id: str, content_ref: str) -> bool:
        from backend.core.api.app.services.workflow_delivery_history import runtime_transaction
        result = runtime_transaction(self, action="prune_run_content", workflow_id=workflow_id,
                                     run_id=run_id, hashed_user_id=_hash_owner_id(user_id), content_ref=content_ref)
        return result.get("pruned") is True

    def list_runs(self, workflow_id: str, user_id: str) -> list[dict[str, Any]]:
        items = self._get_items(
            self.RUNS,
            {"_and": [{"workflow_id": {"_eq": workflow_id}}, {"hashed_user_id": {"_eq": _hash_owner_id(user_id)}}, {"status": {"_neq": "deleted"}}]},
            sort="-started_at",
            limit=-1,
        )
        return [
            deepcopy(item["record_json"]) if isinstance(item.get("record_json"), dict) else self._run_record_from_item(item)
            for item in items
        ]

    def list_run_records_for_workflow(self, workflow_id: str) -> list[dict[str, Any]]:
        items = self._get_items(self.RUNS, {"workflow_id": {"_eq": workflow_id}}, sort="-started_at", limit=-1)
        return [
            deepcopy(item["record_json"]) if isinstance(item.get("record_json"), dict) else self._run_record_from_item(item)
            for item in items
        ]

    def get_run(self, workflow_id: str, run_id: str, user_id: str) -> dict[str, Any] | None:
        item = self._find_one(
            self.RUNS,
            {
                "_and": [
                    {"run_id": {"_eq": run_id}},
                    {"workflow_id": {"_eq": workflow_id}},
                    {"hashed_user_id": {"_eq": _hash_owner_id(user_id)}},
                ]
            },
        )
        if not item or item.get("status") == "deleted":
            return None
        if isinstance(item.get("record_json"), dict):
            return deepcopy(item["record_json"])
        return self._run_record_from_item(item)

    def request_run_cancellation(self, workflow_id: str, run_id: str, user_id: str) -> dict[str, Any] | None:
        item = self._find_one(
            self.RUNS,
            {
                "_and": [
                    {"run_id": {"_eq": run_id}},
                    {"workflow_id": {"_eq": workflow_id}},
                    {"hashed_user_id": {"_eq": _hash_owner_id(user_id)}},
                ]
            },
        )
        if not item:
            return None
        status = item.get("status")
        if status not in {
            WorkflowRunStatus.QUEUED.value,
            WorkflowRunStatus.RUNNING.value,
            WorkflowRunStatus.WAITING.value,
            WorkflowRunStatus.CANCELLATION_REQUESTED.value,
        }:
            raise WorkflowRunNotCancellableError(run_id)
        if status != WorkflowRunStatus.CANCELLATION_REQUESTED.value:
            self._patch_item(
                self.RUNS,
                item["id"],
                {
                    "status": WorkflowRunStatus.CANCELLATION_REQUESTED.value,
                    "cancellation_requested_at": int(time.time()),
                },
            )
            item["status"] = WorkflowRunStatus.CANCELLATION_REQUESTED.value
        return self._run_record_from_item(item)

    @staticmethod
    def _run_record_from_item(item: dict[str, Any]) -> dict[str, Any]:
        """Map an accepted runtime row before the runner writes encrypted content."""
        return {
            "id": item["run_id"],
            "workflow_id": item["workflow_id"],
            "version_id": item["version_id"],
            "owner_hash": item["hashed_user_id"],
            "trigger_id": item.get("trigger_id"),
            "trigger_type": item.get("trigger_type") or "manual",
            "status": item.get("status") or WorkflowRunStatus.QUEUED.value,
            "accepted_at": item.get("accepted_at"),
            "started_at": item.get("started_at"),
            "finished_at": item.get("finished_at"),
            "error_summary": item.get("error_summary"),
            "cost_summary": item.get("cost_summary") or {},
            "content_retention_mode": item.get("content_retention_mode") or WorkflowRunContentRetention.LAST_5.value,
            "content_available": bool(item.get("content_available")),
            "content_storage": item.get("content_storage"),
            "content_expires_at": item.get("content_expires_at"),
            "encrypted_content_ref": item.get("encrypted_output_summary"),
            "encrypted_invocation_ref": item.get("encrypted_invocation_ref"),
            "encrypted_content_checksum": item.get("encrypted_content_checksum"),
            "cancellation_requested_at": item.get("cancellation_requested_at"),
            "cancelled_at": item.get("cancelled_at"),
        }

    def save_encrypted_blob(self, blob: dict[str, Any]) -> dict[str, Any]:
        payload = self._encrypted_blob_item(blob)
        existing = self._find_one(self.BLOBS, {"ref": {"_eq": blob["ref"]}}, fields="id")
        if existing:
            self._patch_item(self.BLOBS, existing["id"], payload)
        else:
            self._create_item(self.BLOBS, payload)
        return deepcopy(blob)

    def create_encrypted_blob(self, blob: dict[str, Any]) -> dict[str, Any]:
        """Create a blob whose reference was just generated by this request."""
        self._create_item(self.BLOBS, self._encrypted_blob_item(blob))
        return deepcopy(blob)

    def create_encrypted_blobs(self, blobs: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """Create newly generated encrypted refs in one Directus request."""
        if blobs:
            self._request("POST", f"/items/{self.BLOBS}", json=[self._encrypted_blob_item(blob) for blob in blobs])
        return deepcopy(blobs)

    @staticmethod
    def _encrypted_blob_item(blob: dict[str, Any]) -> dict[str, Any]:
        payload = {
            "ref": blob["ref"],
            "hashed_user_id": blob["owner_hash"],
            "kind": blob["kind"],
            "ciphertext": blob["ciphertext"],
            "checksum": blob["checksum"],
            "vault_key_ref": blob.get("vault_key_ref"),
            "key_version": blob.get("key_version"),
            "expires_at": blob.get("expires_at"),
            "created_at": blob["created_at"],
        }
        return payload

    def get_encrypted_blob(self, ref: str) -> dict[str, Any] | None:
        item = self._find_one(self.BLOBS, {"ref": {"_eq": ref}})
        if not item:
            return None
        return {
            "ref": item["ref"],
            "owner_hash": item["hashed_user_id"],
            "kind": item["kind"],
            "ciphertext": item["ciphertext"],
            "checksum": item["checksum"],
            "vault_key_ref": item.get("vault_key_ref"),
            "key_version": item.get("key_version"),
            "expires_at": item.get("expires_at"),
            "created_at": item["created_at"],
        }

    def get_encrypted_blobs(self, refs: list[str]) -> dict[str, dict[str, Any]]:
        """Fetch only requested title/description blobs in one bounded Directus read."""
        if not refs:
            return {}
        items = self._get_items(self.BLOBS, {"ref": {"_in": refs}},
                                fields="ref,hashed_user_id,kind,ciphertext,checksum,vault_key_ref,expires_at",
                                limit=len(refs))
        return {item["ref"]: {**item, "owner_hash": item["hashed_user_id"]}
                for item in items if isinstance(item.get("ref"), str)}

    def save_trigger(self, record: dict[str, Any]) -> dict[str, Any]:
        payload = {
            "trigger_id": record["trigger_id"],
            "workflow_id": record["workflow_id"],
            "version_id": record["version_id"],
            "hashed_user_id": record["owner_hash"],
            "owner_user_id": record["owner_user_id"],
            "hashed_project_id": record.get("hashed_project_id"),
            "trigger_type": record["trigger_type"],
            "source": record.get("source"),
            "event_type": record.get("event_type"),
            "encrypted_schedule_config_ref": record.get("encrypted_schedule_config_ref"),
            "encrypted_event_predicate_ref": record.get("encrypted_event_predicate_ref"),
            "encrypted_webhook_config_ref": record.get("encrypted_webhook_config_ref"),
            "encrypted_required_start_input_schema_ref": record.get("encrypted_required_start_input_schema_ref"),
            "enabled": record["enabled"],
            "next_run_at": record.get("next_run_at"),
            "claim_status": record.get("claim_status"),
            "claim_token_hash": record.get("claim_token_hash"),
            "claim_generation": int(record.get("claim_generation") or 0),
            "claimed_at": record.get("claimed_at"),
            "claim_expires_at": record.get("claim_expires_at"),
            "created_at": record["created_at"],
            "updated_at": record["updated_at"],
        }
        existing = self._find_one(self.TRIGGERS, {"trigger_id": {"_eq": record["trigger_id"]}}, fields="id")
        if existing:
            self._patch_item(self.TRIGGERS, existing["id"], payload)
        else:
            self._create_item(self.TRIGGERS, payload)
        return deepcopy(record)

    def project_workflow_next_runs(self, records: list[dict[str, Any]]) -> list[dict[str, Any]]:
        from backend.core.api.app.services.workflow_trigger_projection import project_workflow_next_runs
        if not records:
            return []
        triggers = self._get_items(self.TRIGGERS, {"_and": [
            {"workflow_id": {"_in": [record["id"] for record in records]}},
            {"hashed_user_id": {"_in": list({record["owner_hash"] for record in records})}},
        ]}, limit=-1)
        return project_workflow_next_runs(records, triggers)

    def get_trigger_for_workflow(self, workflow_id: str, user_id: str) -> dict[str, Any] | None:
        return self.get_trigger_for_workflow_owner_hash(workflow_id, _hash_owner_id(user_id))

    def get_trigger_for_workflow_owner_hash(self, workflow_id: str, owner_hash: str) -> dict[str, Any] | None:
        item = self._find_one(
            self.TRIGGERS,
            {"_and": [{"workflow_id": {"_eq": workflow_id}}, {"hashed_user_id": {"_eq": owner_hash}}]},
        )
        if not item:
            return None
        return self._trigger_from_item(item)

    def list_event_triggers(self, owner_hash: str, hashed_project_id: str, source: str, event_type: str) -> list[dict[str, Any]]:
        items = self._get_items(
            self.TRIGGERS,
            {
                "_and": [
                    {"hashed_user_id": {"_eq": owner_hash}},
                    {"hashed_project_id": {"_eq": hashed_project_id}},
                    {"source": {"_eq": source}},
                    {"event_type": {"_eq": event_type}},
                    {"trigger_type": {"_eq": "event"}},
                    {"enabled": {"_eq": True}},
                ]
            },
            limit=-1,
        )
        return [self._trigger_from_item(item) for item in items]

    @staticmethod
    def _trigger_from_item(item: dict[str, Any]) -> dict[str, Any]:
        return {
            "trigger_id": item["trigger_id"],
            "workflow_id": item["workflow_id"],
            "version_id": item["version_id"],
            "owner_hash": item["hashed_user_id"],
            "hashed_project_id": item.get("hashed_project_id"),
            "trigger_type": item["trigger_type"],
            "source": item.get("source"),
            "event_type": item.get("event_type"),
            "encrypted_schedule_config_ref": item.get("encrypted_schedule_config_ref"),
            "encrypted_event_predicate_ref": item.get("encrypted_event_predicate_ref"),
            "encrypted_webhook_config_ref": item.get("encrypted_webhook_config_ref"),
            "encrypted_required_start_input_schema_ref": item.get("encrypted_required_start_input_schema_ref"),
            "enabled": bool(item.get("enabled")),
            "next_run_at": item.get("next_run_at"),
            "claim_status": item.get("claim_status"),
            "claim_token_hash": item.get("claim_token_hash"),
            "claim_generation": int(item.get("claim_generation") or 0),
            "claimed_at": item.get("claimed_at"),
            "claim_expires_at": item.get("claim_expires_at"),
            "created_at": item["created_at"],
            "updated_at": item["updated_at"],
        }

    def delete_trigger_for_workflow(self, workflow_id: str, user_id: str) -> dict[str, Any] | None:
        return self.delete_trigger_for_workflow_owner_hash(workflow_id, _hash_owner_id(user_id))

    def delete_trigger_for_workflow_owner_hash(self, workflow_id: str, owner_hash: str) -> dict[str, Any] | None:
        item = self._find_one(
            self.TRIGGERS,
            {"_and": [{"workflow_id": {"_eq": workflow_id}}, {"hashed_user_id": {"_eq": owner_hash}}]},
        )
        if not item:
            return None
        record = {
            "trigger_id": item["trigger_id"],
            "workflow_id": item["workflow_id"],
            "version_id": item["version_id"],
            "owner_hash": item["hashed_user_id"],
            "hashed_project_id": item.get("hashed_project_id"),
            "trigger_type": item["trigger_type"],
            "source": item.get("source"),
            "event_type": item.get("event_type"),
            "encrypted_schedule_config_ref": item.get("encrypted_schedule_config_ref"),
            "encrypted_event_predicate_ref": item.get("encrypted_event_predicate_ref"),
            "encrypted_webhook_config_ref": item.get("encrypted_webhook_config_ref"),
            "encrypted_required_start_input_schema_ref": item.get("encrypted_required_start_input_schema_ref"),
            "enabled": bool(item.get("enabled")),
            "next_run_at": item.get("next_run_at"),
            "claim_status": item.get("claim_status"),
            "claim_token_hash": item.get("claim_token_hash"),
            "claim_generation": int(item.get("claim_generation") or 0),
            "claimed_at": item.get("claimed_at"),
            "claim_expires_at": item.get("claim_expires_at"),
            "created_at": item["created_at"],
            "updated_at": item["updated_at"],
        }
        self._delete_item(self.TRIGGERS, item["id"])
        return record

    def update_trigger_next_run(self, trigger_id: str, next_run_at: int, updated_at: int) -> dict[str, Any] | None:
        item = self._find_one(self.TRIGGERS, {"trigger_id": {"_eq": trigger_id}}, fields="id,trigger_id")
        if not item:
            return None
        self._patch_item(self.TRIGGERS, item["id"], {"next_run_at": next_run_at, "updated_at": updated_at})
        updated = self._find_one(self.TRIGGERS, {"trigger_id": {"_eq": trigger_id}})
        return self._trigger_from_item(updated) if updated else None

    def delete_encrypted_blob(self, ref: str) -> None:
        item = self._find_one(self.BLOBS, {"ref": {"_eq": ref}}, fields="id")
        if item:
            self._delete_item(self.BLOBS, item["id"])

    def delete_workflow_record(self, workflow_id: str) -> None:
        raise RuntimeError("Durable workflow deletion requires the atomic expiration transaction")

    def delete_run_record(self, run_id: str) -> None:
        item = self._find_one(self.RUNS, {"run_id": {"_eq": run_id}}, fields="id")
        if item:
            self._delete_item(self.RUNS, item["id"])

    def get_user_vault_key_id(self, user_id: str) -> str | None:
        response = self._request("GET", f"/users/{user_id}", params={"fields": "vault_key_id"})
        vault_key_id = response.json().get("data", {}).get("vault_key_id")
        return str(vault_key_id) if vault_key_id else None

    def workflow_owner_hash(self, user_id: str) -> str:
        return _hash_owner_id(user_id)

    def save_template_projection(self, record: dict[str, Any]) -> dict[str, Any]:
        payload = {
            "template_id": record["template_id"],
            "workflow_id": record["workflow_id"],
            "hashed_user_id": record["owner_hash"],
            "source_version": record["source_version"],
            "projection_schema_version": record["projection_schema_version"],
            "ciphertext": record["ciphertext"],
            "ciphertext_checksum": record["ciphertext_checksum"],
            "owner_wrapped_key": record["owner_wrapped_key"],
            "revoked_at": record.get("revoked_at"),
            "created_at": record["created_at"],
            "updated_at": record["updated_at"],
        }
        existing = self._find_one(self.TEMPLATE_PROJECTIONS, {"workflow_id": {"_eq": record["workflow_id"]}}, fields="id,template_id")
        if existing and existing["template_id"] != record["template_id"]:
            raise ValueError("A workflow projection must keep its stable template_id")
        if existing:
            self._patch_item(self.TEMPLATE_PROJECTIONS, existing["id"], payload)
        else:
            self._create_item(self.TEMPLATE_PROJECTIONS, payload)
        return deepcopy(record)

    def get_template_projection_for_workflow(self, workflow_id: str, user_id: str) -> dict[str, Any] | None:
        item = self._find_one(
            self.TEMPLATE_PROJECTIONS,
            {"_and": [{"workflow_id": {"_eq": workflow_id}}, {"hashed_user_id": {"_eq": _hash_owner_id(user_id)}}]},
        )
        return self._template_projection_from_item(item) if item else None

    def get_template_projection(self, template_id: str, user_id: str) -> dict[str, Any] | None:
        item = self._find_one(
            self.TEMPLATE_PROJECTIONS,
            {"_and": [{"template_id": {"_eq": template_id}}, {"hashed_user_id": {"_eq": _hash_owner_id(user_id)}}]},
        )
        return self._template_projection_from_item(item) if item else None

    def get_public_template_projection(self, template_id: str) -> dict[str, Any] | None:
        item = self._find_one(self.TEMPLATE_PROJECTIONS, {"template_id": {"_eq": template_id}})
        return self._template_projection_from_item(item) if item else None

    @staticmethod
    def _template_projection_from_item(item: dict[str, Any]) -> dict[str, Any]:
        return {
            "template_id": item["template_id"],
            "workflow_id": item["workflow_id"],
            "owner_hash": item["hashed_user_id"],
            "source_version": item["source_version"],
            "projection_schema_version": item["projection_schema_version"],
            "ciphertext": item["ciphertext"],
            "ciphertext_checksum": item["ciphertext_checksum"],
            "owner_wrapped_key": item["owner_wrapped_key"],
            "revoked_at": item.get("revoked_at"),
            "created_at": item["created_at"],
            "updated_at": item["updated_at"],
        }

    def _find_one(self, collection: str, filters: dict[str, Any], fields: str = "*") -> dict[str, Any] | None:
        items = self._get_items(collection, filters, fields=fields, limit=1)
        return items[0] if items else None

    def _get_items(
        self,
        collection: str,
        filters: dict[str, Any],
        *,
        fields: str = "*",
        sort: str | None = None,
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        params: dict[str, Any] = {"filter": json.dumps(filters), "fields": fields, "limit": limit, "_ts": str(time.time_ns())}
        if sort:
            params["sort"] = sort
        response = self._request("GET", f"/items/{collection}", params=params)
        data = response.json().get("data")
        if not isinstance(data, list):
            raise RuntimeError(f"Directus returned invalid list response for {collection}")
        return data

    def _create_item(self, collection: str, payload: dict[str, Any]) -> None:
        self._request("POST", f"/items/{collection}", json=payload)

    def _patch_item(self, collection: str, item_id: str, payload: dict[str, Any]) -> None:
        patch_payload = {key: value for key, value in payload.items() if key != "id"}
        self._request("PATCH", f"/items/{collection}/{item_id}", json=patch_payload)

    def _delete_item(self, collection: str, item_id: str) -> None:
        self._request("DELETE", f"/items/{collection}/{item_id}")

    def _request(self, method: str, path: str, **kwargs: Any) -> httpx.Response:
        headers = dict(kwargs.pop("headers", {}) or {})
        # Runtime transactions write through Knex, outside Directus cache invalidation.
        # Fresh reads are required for claim CAS, run deletion fences and delivery ACKs.
        if method.upper() == "GET":
            headers["Cache-Control"] = "no-store"
        # The Rust items gateway (TASK-5733) serves routed collections from PostgreSQL
        # with its own service token: always fresh, no Directus login.
        routed = items_gateway_routing.resolve_sync(method, f"{self.base_url}{path}", self.base_url)
        if routed is None:
            headers.setdefault("Authorization", f"Bearer {self._token()}")
        # Retry only safe reads, including Directus' explicit load-shedding 503.
        # Never replay runtime transaction POSTs or writes after ambiguous errors.
        read_only = method.upper() in {"GET", "HEAD", "OPTIONS"}
        refreshed_auth = False
        for attempt in range(3):
            try:
                if routed is not None:
                    response = routed[0].request(method, routed[1], headers=headers, **kwargs)
                else:
                    response = self._client.request(method, f"{self.base_url}{path}", headers=headers, **kwargs)
                if response.status_code == 401 and not refreshed_auth and routed is None:
                    self._admin_token = None
                    self.token = None
                    headers["Authorization"] = f"Bearer {self._admin_login_token()}"
                    refreshed_auth = True
                    response = self._client.request(method, f"{self.base_url}{path}", headers=headers, **kwargs)
            except httpx.TransportError as exc:
                if not read_only or attempt == 2:
                    raise
                logger.warning("Directus workflow read transport failed (%s); retry %s/2", type(exc).__name__, attempt + 1)
                time.sleep(2 ** (attempt + 1))
                continue
            if 200 <= response.status_code < 300:
                return response
            if read_only and response.status_code in {502, 503, 504} and attempt < 2:
                logger.warning("Directus workflow read returned HTTP %s; retry %s/2", response.status_code, attempt + 1)
                time.sleep(2 ** (attempt + 1))
                continue
            break
        logger.error("Directus workflow request failed: %s %s -> %s %s", method, path, response.status_code, response.text[:500])
        if is_slug_unique_violation(response.text):
            raise DuplicateObjectSlugError("Workflow slug already exists in this workspace")
        response.raise_for_status()
        return response

    def _token(self) -> str:
        if self.token:
            return self.token
        return self._admin_login_token()

    def _admin_login_token(self) -> str:
        if self._admin_token:
            return self._admin_token
        if not self.admin_email or not self.admin_password:
            raise RuntimeError("Directus workflow repository requires DIRECTUS_TOKEN or admin credentials")
        response = self._client.post(
            f"{self.base_url}/auth/login",
            json={"email": self.admin_email, "password": self.admin_password},
        )
        if not (200 <= response.status_code < 300):
            raise RuntimeError(f"Directus admin login failed for workflow repository: {response.status_code}")
        token = response.json().get("data", {}).get("access_token")
        if not token:
            raise RuntimeError("Directus admin login did not return an access token")
        self._admin_token = str(token)
        return self._admin_token


class WorkflowService:
    def __init__(
        self,
        repository: Any | None = None,
        feature_availability: FeatureAvailabilityService | None = None,
        payload_cipher: WorkflowPayloadCipher | None = None,
    ) -> None:
        self.repository = repository or InMemoryWorkflowRepository()
        self.payload_cipher = payload_cipher or VaultWorkflowPayloadCipher()
        self.feature_availability = feature_availability or FeatureAvailabilityService(
            definitions=[FeatureDefinition(id=WORKFLOW_PLATFORM_FEATURE, kind="platform", default_enabled=True)],
            config={"feature_overrides": {"enabled": [WORKFLOW_PLATFORM_FEATURE], "disabled": []}},
        )

    def ensure_enabled(self) -> None:
        if not self.feature_availability.is_enabled(WORKFLOW_PLATFORM_FEATURE):
            raise WorkflowFeatureDisabledError("FEATURE_DISABLED")

    def resolve_user_vault_key_id(self, user_id: str, vault_key_id: str | None = None) -> str | None:
        """Return the Vault Transit key id required for workflow blob encryption."""
        return self._vault_key_id_for_user(user_id, vault_key_id)

    def apply_authoring_batch(
        self,
        user_id: str,
        operations: list[dict[str, Any]],
        operation_id: str,
        vault_key_id: str | None = None,
        before_snapshots: list[dict[str, Any] | None] | None = None,
        session_id: str | None = None,
        *,
        undo_of_operation_id: str | None = None,
        team_id: str | None = None,
    ) -> list[WorkflowDetail | None]:
        """Prepare encrypted edits, then atomically publish all heads and undo rows.

        The Directus endpoint is mandatory for durable repositories. Every
        existing target needs an expected metadata version, and the endpoint
        repeats those checks under row locks before changing any target.
        """
        from backend.core.api.app.services.workflow_authoring_transaction import StagedWorkflowRepository

        self.ensure_enabled()
        if not isinstance(operation_id, str) or not operation_id or len(operation_id) > 160:
            raise ValueError("Workflow authoring requires a bounded operation id")
        if not isinstance(operations, list) or not operations or len(operations) > 32:
            raise ValueError("Workflow authoring requires one to 32 operations")
        if before_snapshots is not None and len(before_snapshots) != len(operations):
            raise ValueError("Workflow authoring before snapshots must align with operations")
        vault_key_id = self._vault_key_id_for_user(user_id, vault_key_id)
        normalized: list[dict[str, Any]] = []
        targets: set[str] = set()
        for raw in operations:
            if not isinstance(raw, dict):
                raise ValueError("Workflow authoring operation must be an object")
            op = deepcopy(raw)
            if isinstance(op.get("graph"), WorkflowGraph):
                op["graph"] = op["graph"].model_dump(mode="json", by_alias=True)
            kind = op.get("type")
            if kind not in {"create", "update", "delete", "restore_deleted"}:
                raise ValueError("Unsupported workflow authoring operation")
            if team_id and kind == "restore_deleted" and op.get("enabled") is True:
                raise WorkflowTeamExecutionUnavailableError()
            if op.get("team_id") not in {None, team_id}:
                raise ValueError("Workflow operation Team does not match its authoring context")
            if team_id and kind in {"create", "update"}:
                op["team_id"] = team_id
            workflow_id = op.get("workflow_id")
            if not isinstance(workflow_id, str) or not workflow_id:
                raise ValueError("Each workflow authoring operation needs a workflow id")
            if workflow_id in targets:
                raise ValueError("A workflow can be edited only once per authoring batch")
            targets.add(workflow_id)
            if kind != "create" and (not isinstance(op.get("expected_record_version"), int)
                                     or isinstance(op["expected_record_version"], bool)
                                     or op["expected_record_version"] < 1):
                raise ValueError("Every existing workflow edit needs an expected record version")
            if kind == "create" and not isinstance(op.get("initial_version_id"), str):
                raise ValueError("Workflow create requires a stable initial version id")
            normalized.append(op)
        owner_hash = _hash_owner_id(user_id)
        if team_id:
            existing_owners = {
                record["owner_hash"]
                for op in normalized if op["type"] != "create"
                if (record := self.repository.get_workflow_including_deleted(
                    op["workflow_id"], user_id, team_id=team_id
                )) is not None
            }
            if len(existing_owners) > 1:
                raise ValueError("A Team authoring batch must have one storage owner")
            if existing_owners:
                owner_hash = existing_owners.pop()
            if owner_hash != _hash_owner_id(user_id) and any(op["type"] == "create" for op in normalized):
                raise ValueError("A Team batch cannot create and edit workflows with different storage owners")
        request_identity = {"owner_hash": owner_hash, "operations": normalized,
                            "session_id": session_id, "undo_of": undo_of_operation_id}
        if team_id:
            request_identity["actor_hash"] = _hash_owner_id(user_id)
        request_hash = "sha256:" + hashlib.sha256(_stable_json(request_identity).encode()).hexdigest()
        receipt = self.repository.authoring_request("POST", "/receipt", payload={
            "owner_hash": owner_hash, "operation_id": operation_id, "request_hash": request_hash,
        })
        if receipt.get("found"):
            return self._authoring_receipt_details(receipt, vault_key_id)

        stage = StagedWorkflowRepository(self.repository, owner_hash=owner_hash)
        staged_service = WorkflowService(stage, self.feature_availability, self.payload_cipher)
        results: list[WorkflowDetail | None] = []
        writes: list[dict[str, Any]] = []
        mutations: list[dict[str, Any]] = []
        outcomes: list[dict[str, Any]] = []
        for index, op in enumerate(normalized):
            kind = op["type"]
            workflow_id = op["workflow_id"]
            prior_record = self.repository.get_workflow_including_deleted(workflow_id, user_id, team_id=team_id)
            expected = op.get("expected_record_version")
            if kind == "create":
                if prior_record is not None:
                    replay = self.repository.authoring_request("POST", "/receipt", payload={
                        "owner_hash": owner_hash, "operation_id": operation_id, "request_hash": request_hash,
                    })
                    if replay.get("found"):
                        return self._authoring_receipt_details(replay, vault_key_id)
                    raise WorkflowAuthoringConflictError("Workflow already exists")
            elif prior_record is None or prior_record.get("status") == WorkflowStatus.DELETED.value and kind != "restore_deleted":
                replay = self.repository.authoring_request("POST", "/receipt", payload={
                    "owner_hash": owner_hash, "operation_id": operation_id, "request_hash": request_hash,
                })
                if replay.get("found"):
                    return self._authoring_receipt_details(replay, vault_key_id)
                raise WorkflowAuthoringConflictError("Workflow no longer exists")
            elif int(prior_record.get("version") or 0) != expected:
                replay = self.repository.authoring_request("POST", "/receipt", payload={
                    "owner_hash": owner_hash, "operation_id": operation_id, "request_hash": request_hash,
                })
                if replay.get("found"):
                    return self._authoring_receipt_details(replay, vault_key_id)
                raise WorkflowAuthoringConflictError("Workflow changed while the edit was being prepared")

            before = (self._detail_from_record(prior_record, vault_key_id).model_dump(mode="json")
                      if prior_record and prior_record.get("status") != WorkflowStatus.DELETED.value else None)
            if kind == "create":
                kwargs = {key: value for key, value in op.items() if key not in {"type", "expected_record_version"}}
                kwargs["vault_key_id"] = vault_key_id
                result = staged_service.create_workflow(user_id=user_id, **kwargs)
            elif kind == "update":
                kwargs = {key: value for key, value in op.items() if key not in {
                    "type", "workflow_id", "_restore_null_description", "_restore_encrypted_slug", "_restore_slug_lookup_hash",
                }}
                kwargs["vault_key_id"] = vault_key_id
                result = staged_service.update_workflow(workflow_id, user_id, **kwargs)
                if any(key in op for key in ("_restore_null_description", "_restore_encrypted_slug", "_restore_slug_lookup_hash")):
                    corrected = stage.get_workflow_including_deleted(workflow_id, user_id)
                    assert corrected is not None
                    if op.get("_restore_null_description"):
                        corrected["encrypted_description_ref"] = None
                        corrected["encrypted_description_checksum"] = None
                    if "_restore_encrypted_slug" in op:
                        corrected["encrypted_slug"] = op["_restore_encrypted_slug"]
                        corrected["slug_lookup_hash"] = op["_restore_slug_lookup_hash"]
                    stage.save_workflow(corrected)
                    result = staged_service._detail_from_record(corrected, vault_key_id)
            elif kind == "delete":
                staged_service.delete_workflow(workflow_id, user_id, team_id=team_id)
                deleted = stage.get_workflow_including_deleted(workflow_id, user_id)
                assert deleted is not None
                deleted["version"] = expected + 1
                stage.save_workflow(deleted)
                result = None
            else:
                if prior_record is None or prior_record.get("status") != WorkflowStatus.DELETED.value:
                    raise WorkflowAuthoringConflictError("Workflow is not deleted")
                restored = deepcopy(prior_record)
                restored["version"] = expected + 1
                restored["status"] = str(op.get("status") or WorkflowStatus.DISABLED.value)
                restored["enabled"] = bool(op.get("enabled"))
                restored["updated_at"] = int(time.time())
                stage.save_workflow(restored)
                graph = WorkflowGraph.model_validate(staged_service._load_encrypted_blob(restored["encrypted_graph_ref"], vault_key_id))
                staged_service._sync_workflow_trigger(restored, graph, user_id, vault_key_id, replace_config_refs=True)
                stage.save_workflow(restored)
                result = staged_service._detail_from_record(restored, vault_key_id)

            record = stage.get_workflow_including_deleted(workflow_id, user_id, team_id=team_id)
            assert record is not None
            after = result.model_dump(mode="json") if result is not None else None
            snapshot_expiry = int(time.time()) + WORKFLOW_AUTHORING_MUTATION_TTL_SECONDS
            before_blob = staged_service._save_encrypted_blob(user_id, "workflow_input_mutation", before, expires_at=snapshot_expiry, vault_key_id=vault_key_id) if before else None
            after_blob = staged_service._save_encrypted_blob(user_id, "workflow_input_mutation", after, expires_at=snapshot_expiry, vault_key_id=vault_key_id) if after else None
            mutation = {
                "id": str(uuid.uuid5(uuid.NAMESPACE_URL, f"workflow-authoring:{operation_id}:{index}")),
                "operation_id": operation_id,
                "session_id": session_id,
                "hashed_user_id": owner_hash,
                "type": f"{kind}_workflow",
                "target_type": "workflow",
                "target_id": workflow_id,
                "encrypted_before_ref": before_blob["ref"] if before_blob else None,
                "encrypted_before_checksum": before_blob["checksum"] if before_blob else None,
                "encrypted_after_ref": after_blob["ref"] if after_blob else None,
                "encrypted_after_checksum": after_blob["checksum"] if after_blob else None,
                "undone_at": None,
                "created_at": int(time.time()),
            }
            mutations.append(mutation)
            outcomes.append({"workflow_id": workflow_id, "version": record["version"],
                             "after_ref": after_blob["ref"] if after_blob else None})
            writes.append({"workflow_id": workflow_id, "expected_version": expected,
                           "record": record, "trigger": stage.triggers.get(workflow_id) or None})
            results.append(result)

        self.repository.authoring_request("POST", "/", payload={
            "owner_hash": owner_hash, "operation_id": operation_id, "request_hash": request_hash,
            "hashed_team_id": _hash_team_id(team_id) if team_id else None,
            "session_id": session_id, "undo_of_operation_id": undo_of_operation_id,
            "writes": writes, "blobs": list(stage.blobs.values()), "mutations": mutations,
            "outcomes": outcomes, "obsolete_refs": sorted(stage.deleted_blob_refs),
        })
        return results

    def _authoring_receipt_details(self, receipt: dict[str, Any], vault_key_id: str | None) -> list[WorkflowDetail | None]:
        results: list[WorkflowDetail | None] = []
        for outcome in receipt.get("outcomes") or []:
            if outcome.get("expired"):
                raise WorkflowAuthoringConflictError("Workflow authoring receipt has expired")
            ref = outcome.get("after_ref")
            try:
                results.append(WorkflowDetail.model_validate(self._load_encrypted_blob(ref, vault_key_id)) if ref else None)
            except WorkflowNotFoundError as exc:
                raise WorkflowAuthoringConflictError("Workflow authoring receipt has expired") from exc
        return results

    def undo_authoring_batch(
        self,
        user_id: str,
        operation_id: str,
        vault_key_id: str | None = None,
        *,
        session_id: str | None = None,
        team_id: str | None = None,
        workflow_id: str | None = None,
    ) -> list[WorkflowDetail | None]:
        """Undo every target or none, guarded by each postcommit version."""
        vault_key_id = self._vault_key_id_for_user(user_id, vault_key_id)
        owner_hash = _hash_owner_id(user_id)
        if team_id:
            if not workflow_id:
                raise ValueError("Team workflow undo requires a target workflow")
            record = self.repository.get_workflow_including_deleted(workflow_id, user_id, team_id=team_id)
            if record is None:
                raise WorkflowNotFoundError(workflow_id)
            owner_hash = record["owner_hash"]
        undo_id = f"undo:{uuid.uuid5(uuid.NAMESPACE_URL, operation_id)}"
        completed_undo = self.repository.authoring_request("POST", "/operation", payload={
            "operation_id": undo_id, "owner_hash": owner_hash,
        })
        if completed_undo.get("found"):
            return self._authoring_receipt_details(completed_undo, vault_key_id)
        operation = self.repository.authoring_request("POST", "/operation", payload={
            "operation_id": operation_id, "owner_hash": owner_hash,
        })
        if not operation.get("found"):
            raise WorkflowNotFoundError(operation_id)
        mutations = operation.get("mutations") or []
        outcomes = operation.get("outcomes") or []
        if not mutations or len(mutations) != len(outcomes) or any(item.get("undone_at") is not None for item in mutations):
            raise WorkflowAuthoringConflictError("This workflow edit is no longer available to undo")
        outcome_by_id = {item["workflow_id"]: item for item in outcomes}
        inverse: list[dict[str, Any]] = []
        for mutation in mutations:
            workflow_id = mutation["target_id"]
            outcome = outcome_by_id.get(workflow_id)
            if not outcome:
                raise WorkflowAuthoringConflictError("Workflow undo ledger is incomplete")
            prior_ref = mutation.get("encrypted_before_ref")
            prior = self._load_encrypted_blob(prior_ref, vault_key_id) if prior_ref else None
            expected = int(outcome["version"])
            if mutation["type"] == "create_workflow":
                inverse.append({"type": "delete", "workflow_id": workflow_id,
                                "expected_record_version": expected})
            elif mutation["type"] == "update_workflow" and isinstance(prior, dict):
                inverse.append({
                    "type": "update", "workflow_id": workflow_id,
                    "expected_record_version": expected,
                    "new_version_id": str(uuid.uuid5(uuid.NAMESPACE_URL, f"workflow-undo:{operation_id}:{workflow_id}")),
                    "title": prior["title"], "description": prior.get("description"),
                    "category": prior["category"], "icon": prior["icon"],
                    "graph": prior["graph"], "enabled": prior["enabled"],
                    "run_content_retention": prior["run_content_retention"],
                    "allow_data_dependencies": True,
                    "_restore_null_description": prior.get("description") is None,
                    "_restore_encrypted_slug": prior.get("encrypted_slug"),
                    "_restore_slug_lookup_hash": prior.get("slug_lookup_hash"),
                })
            elif mutation["type"] == "delete_workflow" and isinstance(prior, dict):
                inverse.append({"type": "restore_deleted", "workflow_id": workflow_id,
                                "expected_record_version": expected, "status": prior["status"],
                                "enabled": prior["enabled"]})
            else:
                raise WorkflowAuthoringConflictError("Workflow undo ledger contains an unsupported mutation")
        return self.apply_authoring_batch(
            user_id, inverse, undo_id, vault_key_id,
            session_id=session_id, undo_of_operation_id=operation_id, team_id=team_id,
        )

    def list_workflows(self, user_id: str, vault_key_id: str | None = None, team_id: str | None = None) -> list[WorkflowSummary]:
        self.ensure_enabled()
        vault_key_id = self._vault_key_id_for_user(user_id, vault_key_id)
        records = self._list_persisted_workflow_records(user_id, team_id)
        return [self._summary_from_record(record, vault_key_id) for record in records]

    def list_discovery_metadata(
        self, user_id: str, vault_key_id: str | None = None, team_id: str | None = None,
        limit: int = 20, *, include_all: bool = False,
    ) -> list[dict[str, Any]]:
        """Preserve library order while loading only shortlisted title/description blobs.

        include_all lifts the 20-row cap for internal in-memory use (chat
        Recommendations awareness); the decrypted rows must never be cached or logged.
        """
        self.ensure_enabled()
        if not include_all and not 1 <= limit <= 20:
            raise ValueError("Workflow discovery limit is invalid")
        vault_key_id = self._vault_key_id_for_user(user_id, vault_key_id)
        records = self._list_persisted_workflow_records(user_id, team_id)
        if not include_all:
            records = records[:limit]
        refs = list(dict.fromkeys(ref for record in records
            for ref in (record.get("encrypted_title_ref"), record.get("encrypted_description_ref")) if ref))
        owners_by_ref = {ref: record.get("owner_hash") for record in records
                         for ref in (record.get("encrypted_title_ref"), record.get("encrypted_description_ref")) if ref}
        blobs = self.repository.get_encrypted_blobs(refs)
        now = int(time.time())
        blobs = {ref: blob for ref, blob in blobs.items()
                 if ref in owners_by_ref
                 and (not owners_by_ref[ref] or blob.get("owner_hash") == owners_by_ref[ref])
                 and (blob.get("expires_at") is None or blob["expires_at"] > now)}
        if isinstance(self.payload_cipher, VaultWorkflowPayloadCipher):
            decoded = {}
            grouped: dict[str, list[str]] = {}
            for ref in refs:
                if ref in blobs:
                    grouped.setdefault(blobs[ref].get("vault_key_ref") or vault_key_id, []).append(ref)
            for key_ref, group_refs in grouped.items():
                plaintexts = _run_async_blocking(self.payload_cipher.encryption_service.decrypt_many_with_user_key(
                    [blobs[ref]["ciphertext"] for ref in group_refs], key_ref))
                if len(plaintexts) != len(group_refs):
                    raise RuntimeError("Workflow discovery decryption incomplete")
                for ref, value in zip(group_refs, plaintexts):
                    if value is None:
                        continue
                    if blobs[ref].get("checksum") and "sha256:" + hashlib.sha256(value.encode()).hexdigest() != blobs[ref]["checksum"]:
                        continue
                    try:
                        decoded[ref] = json.loads(value)
                    except (TypeError, ValueError):
                        continue
        else:
            decoded = {}
            for ref in refs:
                if ref in blobs:
                    try:
                        decoded[ref] = self.payload_cipher.decrypt_json(blobs[ref], vault_key_id)
                    except Exception:
                        continue
        return [{"workflow_id": record["id"], "title": str(decoded[record["encrypted_title_ref"]])[:200],
                 "description": str(decoded[record["encrypted_description_ref"]])[:1000]
                    if record.get("encrypted_description_ref") else "",
                 "enabled": bool(record["enabled"]), "status": record["status"],
                 "current_version_id": record["current_version_id"],
                 "updated_at": int(record.get("updated_at") or 0)} for record in records
                if record.get("encrypted_title_ref") in decoded
                and (not record.get("encrypted_description_ref") or record["encrypted_description_ref"] in decoded)]

    def list_workflows_page(
        self, user_id: str, vault_key_id: str | None = None, team_id: str | None = None,
        app_id: str | None = None, offset: int = 0, limit: int = 20,
    ) -> tuple[list[WorkflowSummary], bool]:
        """Page account-owned saved workflows, matching app use from their encrypted current graph."""
        self.ensure_enabled()
        if offset < 0 or not 1 <= limit <= 50:
            raise ValueError("Workflow page offset or limit is invalid")
        vault_key_id = self._vault_key_id_for_user(user_id, vault_key_id)
        records = self._list_persisted_workflow_records(user_id, team_id)
        if app_id is not None:
            records = [record for record in records if self._workflow_uses_app(record, vault_key_id, app_id)]
        records = sorted(records, key=lambda record: (_workflow_list_sort_key(record), str(record["id"])))
        page = records[offset:offset + limit + 1]
        return [self._summary_from_record(record, vault_key_id) for record in page[:limit]], len(page) > limit

    def _list_persisted_workflow_records(self, user_id: str, team_id: str | None) -> list[dict[str, Any]]:
        records = [
            record
            for record in self.repository.list_workflows(user_id, team_id=team_id)
            if record.get("lifecycle", WorkflowLifecycle.PERSISTED.value) == WorkflowLifecycle.PERSISTED.value
        ]
        return sorted(self.repository.project_workflow_next_runs(records), key=_workflow_list_sort_key)

    def _workflow_uses_app(self, record: dict[str, Any], vault_key_id: str | None, app_id: str) -> bool:
        graph = WorkflowGraph.model_validate(self._load_encrypted_blob(record["encrypted_graph_ref"], vault_key_id))
        return any(
            node.type == WorkflowNodeType.APP_SKILL_ACTION and node.config.get("app_id") == app_id
            for node in graph.nodes
        )

    def list_temporary_workflows(self, user_id: str, vault_key_id: str | None = None) -> list[WorkflowSummary]:
        self.ensure_enabled()
        vault_key_id = self._vault_key_id_for_user(user_id, vault_key_id)
        records = [
            record
            for record in self.repository.list_workflows(user_id)
            if record.get("lifecycle") == WorkflowLifecycle.TEMPORARY.value
        ]
        records = sorted(self.repository.project_workflow_next_runs(records), key=_workflow_list_sort_key)
        return [self._summary_from_record(record, vault_key_id) for record in records]

    def get_workflow(self, workflow_id: str, user_id: str, vault_key_id: str | None = None, team_id: str | None = None) -> WorkflowDetail:
        self.ensure_enabled()
        vault_key_id = self._vault_key_id_for_user(user_id, vault_key_id)
        record = self.repository.get_workflow(workflow_id, user_id, team_id=team_id)
        if not record:
            raise WorkflowNotFoundError(workflow_id)
        record = self.repository.project_workflow_next_runs([record])[0]
        return self._detail_from_record(record, vault_key_id)

    def save_chat_embed_as_reusable(
        self, workflow_id: str, user_id: str, idempotency_key: str,
        vault_key_id: str | None = None,
    ) -> WorkflowDetail:
        """Copy an owner-scoped immutable chat definition into a new disabled workflow."""
        source = self.get_workflow(workflow_id, user_id, vault_key_id)
        if source.lifecycle != WorkflowLifecycle.CHAT_EMBED:
            raise ValueError("Only chat-owned workflows can be saved as reusable")
        if not idempotency_key or len(idempotency_key) > 255:
            raise ValueError("IDEMPOTENCY_KEY_REQUIRED")
        copy_id = str(uuid.uuid5(uuid.NAMESPACE_URL, f"workflow-copy:{user_id}:{workflow_id}:{idempotency_key}"))
        version_id = str(uuid.uuid5(uuid.NAMESPACE_URL, f"workflow-copy-version:{copy_id}"))
        return self.create_workflow(
            user_id, source.title, source.graph, enabled=False,
            run_content_retention=source.run_content_retention,
            lifecycle=WorkflowLifecycle.PERSISTED, source="chat_embed_copy",
            source_chat_id=None, created_by_assistant=source.created_by_assistant,
            vault_key_id=vault_key_id, description=source.description,
            category=source.category, icon=source.icon,
            workflow_id=copy_id, initial_version_id=version_id,
            allow_data_dependencies=True,
        )

    def cleanup_chat_owned_workflows(self, user_id: str, chat_id: str) -> int:
        """Fence and purge only the definitions owned by a deleted source chat."""
        if not chat_id:
            return 0
        owned = [record for record in self.repository.list_workflows(user_id)
                 if record.get("lifecycle") == WorkflowLifecycle.CHAT_EMBED.value
                 and record.get("source_chat_id") == chat_id]
        deleted = 0
        for record in owned:
            workflow_id = record["id"]
            for run in self.repository.list_runs(workflow_id, user_id):
                if run.get("status") in {"queued", "running", "waiting", "cancellation_requested"}:
                    try:
                        self.repository.request_run_cancellation(workflow_id, run["id"], user_id)
                    except WorkflowRunNotCancellableError:
                        pass
            if isinstance(self.repository, DirectusWorkflowRepository):
                self.repository.purge_chat_embed_workflow(record, chat_id)
            else:
                refs = {record.get(key) for key in (
                    "encrypted_title_ref", "encrypted_description_ref", "encrypted_category_ref",
                    "encrypted_icon_ref", "encrypted_graph_ref")}
                refs.update(version.get("encrypted_graph_ref") for version in record.get("versions") or [])
                for run in self.repository.list_run_records_for_workflow(workflow_id):
                    refs.update(run.get(key) for key in ("encrypted_content_ref", "encrypted_invocation_ref"))
                    self.repository.delete_run_record(run["id"])
                trigger = self.repository.delete_trigger_for_workflow_owner_hash(workflow_id, record["owner_hash"])
                if trigger:
                    refs.update(trigger.get(key) for key in (
                        "encrypted_schedule_config_ref", "encrypted_event_predicate_ref",
                        "encrypted_webhook_config_ref", "encrypted_required_start_input_schema_ref"))
                for ref in refs - {None}:
                    self.repository.delete_encrypted_blob(ref)
                self.repository.delete_workflow_record(workflow_id)
            deleted += 1
        return deleted

    def save_run_invocation_blob(
        self, user_id: str, invocation: dict[str, Any], vault_key_id: str | None = None,
    ) -> str:
        """Keep chat IDs and selected output references outside plaintext run rows."""
        resolved_key = self._vault_key_id_for_user(user_id, vault_key_id)
        return self._save_encrypted_blob(user_id, "workflow_run_invocation", invocation, vault_key_id=resolved_key)["ref"]

    def load_run_invocation(
        self, workflow_id: str, run_id: str, user_id: str,
        vault_key_id: str | None = None,
    ) -> dict[str, Any]:
        if not self.repository.get_workflow(workflow_id, user_id):
            raise WorkflowNotFoundError(workflow_id)
        run = self.repository.get_run(workflow_id, run_id, user_id)
        if not run:
            raise WorkflowNotFoundError(run_id)
        ref = run.get("encrypted_invocation_ref")
        if not ref:
            return {}
        result = self._load_encrypted_blob(ref, self._vault_key_id_for_user(user_id, vault_key_id))
        if not isinstance(result, dict):
            raise ValueError("Invalid workflow invocation")
        return result

    def get_workflow_version(
        self,
        workflow_id: str,
        user_id: str,
        version_id: str,
        vault_key_id: str | None = None,
        team_id: str | None = None,
    ) -> WorkflowDetail:
        """Load the immutable graph pinned when an execution was accepted."""
        self.ensure_enabled()
        vault_key_id = self._vault_key_id_for_user(user_id, vault_key_id)
        record = self.repository.get_workflow(workflow_id, user_id, team_id=team_id)
        if not record:
            raise WorkflowNotFoundError(workflow_id)
        version = next((item for item in record.get("versions") or [] if item.get("id") == version_id), None)
        if not version or version.get("pruned_at") is not None:
            raise WorkflowNotFoundError(version_id)
        pinned_record = deepcopy(record)
        pinned_record["encrypted_graph_ref"] = version["encrypted_graph_ref"]
        pinned_record["encrypted_graph_checksum"] = version["encrypted_graph_checksum"]
        return self._detail_from_record(pinned_record, vault_key_id)

    def list_workflow_versions(
        self,
        workflow_id: str,
        user_id: str,
        vault_key_id: str | None = None,
        team_id: str | None = None,
    ) -> list[WorkflowVersionSummary]:
        self.ensure_enabled()
        vault_key_id = self._vault_key_id_for_user(user_id, vault_key_id)
        record = self.repository.get_workflow(workflow_id, user_id, team_id=team_id)
        if not record:
            raise WorkflowNotFoundError(workflow_id)
        del vault_key_id
        versions = [version for version in record.get("versions") or [] if version.get("pruned_at") is None]
        return [self._version_summary(version, record["current_version_id"]) for version in sorted(versions, key=lambda item: int(item["version_number"]), reverse=True)]

    def get_workflow_version_detail(
        self,
        workflow_id: str,
        user_id: str,
        version_id: str,
        vault_key_id: str | None = None,
        team_id: str | None = None,
    ) -> WorkflowVersionDetail:
        workflow = self.get_workflow_version(workflow_id, user_id, version_id, vault_key_id, team_id)
        record = self.repository.get_workflow(workflow_id, user_id, team_id=team_id)
        if not record:
            raise WorkflowNotFoundError(workflow_id)
        version = next((item for item in record.get("versions") or [] if item.get("id") == version_id and item.get("pruned_at") is None), None)
        if not version:
            raise WorkflowNotFoundError(version_id)
        return WorkflowVersionDetail(**self._version_summary(version, record["current_version_id"]).model_dump(), graph=workflow.graph)

    def restore_workflow_version(
        self,
        workflow_id: str,
        user_id: str,
        version_id: str,
        vault_key_id: str | None = None,
        team_id: str | None = None,
    ) -> WorkflowDetail:
        self.ensure_enabled()
        record = self.repository.get_workflow(workflow_id, user_id, team_id=team_id)
        if not record:
            raise WorkflowNotFoundError(workflow_id)
        if record["current_version_id"] == version_id:
            raise WorkflowVersionCurrentError("Workflow version is already current")
        historical = self.get_workflow_version(workflow_id, user_id, version_id, vault_key_id, team_id)
        return self.update_workflow(
            workflow_id,
            user_id,
            graph=historical.graph,
            vault_key_id=vault_key_id,
            restored_from_version_id=version_id,
            team_id=team_id,
        )

    def restore_workflow_version_from_history(
        self,
        workflow_id: str,
        user_id: str,
        version_id: str,
        vault_key_id: str | None = None,
    ) -> WorkflowDetail:
        self.ensure_enabled()
        record_loader = getattr(self.repository, "get_workflow_including_deleted", None)
        record = record_loader(workflow_id, user_id) if callable(record_loader) else self.repository.get_workflow(workflow_id, user_id)
        if not record:
            raise WorkflowNotFoundError(workflow_id)
        if record.get("status") == WorkflowStatus.DELETED.value:
            expected_version = int(record["version"])
            record["status"] = WorkflowStatus.DISABLED.value
            record["enabled"] = False
            record["updated_at"] = int(time.time())
            self.repository.save_workflow(record, expected_version=expected_version)
        return self.restore_workflow_version(workflow_id, user_id, version_id, vault_key_id)

    def decrypt_schedule_config(
        self,
        user_id: str,
        encrypted_schedule_config_ref: str,
        vault_key_id: str | None = None,
    ) -> dict[str, Any]:
        """Decrypt an owner-scoped recurrence only after the runtime claim."""
        vault_key_id = self._vault_key_id_for_user(user_id, vault_key_id)
        blob = self.repository.get_encrypted_blob(encrypted_schedule_config_ref)
        if not blob or blob.get("owner_hash") != _hash_owner_id(user_id):
            raise WorkflowNotFoundError(encrypted_schedule_config_ref)
        config = self.payload_cipher.decrypt_json(blob, vault_key_id)
        if not isinstance(config, dict):
            raise ValueError("Workflow schedule configuration must be an object")
        return config

    def decrypt_event_predicate(
        self,
        user_id: str,
        encrypted_event_predicate_ref: str,
        vault_key_id: str | None = None,
    ) -> dict[str, Any]:
        """Decrypt event predicate/config transiently during authenticated dispatch."""
        vault_key_id = self._vault_key_id_for_user(user_id, vault_key_id)
        blob = self.repository.get_encrypted_blob(encrypted_event_predicate_ref)
        if not blob or blob.get("owner_hash") != _hash_owner_id(user_id):
            raise WorkflowNotFoundError(encrypted_event_predicate_ref)
        config = self.payload_cipher.decrypt_json(blob, vault_key_id)
        if not isinstance(config, dict):
            raise ValueError("Workflow event predicate configuration must be an object")
        return config

    def create_workflow(
        self,
        user_id: str,
        title: str,
        graph: dict[str, Any] | WorkflowGraph,
        enabled: bool = False,
        run_content_retention: WorkflowRunContentRetention = WorkflowRunContentRetention.LAST_5,
        lifecycle: WorkflowLifecycle | str = WorkflowLifecycle.PERSISTED,
        source: str = "manual",
        source_chat_id: str | None = None,
        created_by_assistant: bool = False,
        auto_delete_at: int | None = None,
        vault_key_id: str | None = None,
        description: str | None = None,
        encrypted_slug: str | None = None,
        slug_lookup_hash: str | None = None,
        category: str | None = None,
        icon: str | None = None,
        workflow_id: str | None = None,
        initial_version_id: str | None = None,
        initial_binding_requirements: list[dict[str, Any]] | None = None,
        allow_data_dependencies: bool = False,
        team_id: str | None = None,
    ) -> WorkflowDetail:
        if team_id and enabled:
            raise WorkflowTeamExecutionUnavailableError()
        if team_id and WorkflowLifecycle(lifecycle) != WorkflowLifecycle.PERSISTED:
            raise ValueError("Team workflows must be persisted")
        if WorkflowLifecycle(lifecycle) == WorkflowLifecycle.CHAT_EMBED:
            chat_graph = WorkflowGraph.model_validate(graph)
            if not isinstance(source_chat_id, str) or not source_chat_id.strip():
                raise ValueError("Chat-owned workflows require a source chat")
            if enabled or auto_delete_at is not None:
                raise ValueError("Chat-owned workflows must be disabled without an expiry")
            trigger = next((node for node in chat_graph.nodes if node.id == chat_graph.trigger_node_id), None)
            if trigger is not None and trigger.type != WorkflowNodeType.MANUAL_TRIGGER:
                raise ValueError("Chat-owned workflows require a manual trigger")
        if isinstance(self.repository, DirectusWorkflowRepository):
            workflow_id = workflow_id or str(uuid.uuid4())
            initial_version_id = initial_version_id or str(uuid.uuid4())
            result = self.apply_authoring_batch(user_id, [{
                "type": "create", "workflow_id": workflow_id, "initial_version_id": initial_version_id,
                "title": title, "graph": graph, "enabled": enabled,
                "run_content_retention": run_content_retention, "lifecycle": lifecycle,
                "source": source, "source_chat_id": source_chat_id,
                "created_by_assistant": created_by_assistant, "auto_delete_at": auto_delete_at,
                "description": description, "encrypted_slug": encrypted_slug,
                "slug_lookup_hash": slug_lookup_hash, "category": category, "icon": icon,
                "initial_binding_requirements": initial_binding_requirements,
                "allow_data_dependencies": allow_data_dependencies or WorkflowGraph.model_validate(graph).version >= 2,
            }], f"single-create:{workflow_id}:{initial_version_id}", vault_key_id, team_id=team_id)[0]
            assert result is not None
            return result
        self.ensure_enabled()
        if workflow_id is not None:
            existing = self.repository.get_workflow(workflow_id, user_id, team_id=team_id)
            if existing is not None:
                if existing.get("source") != source or existing.get("current_version_id") != initial_version_id:
                    raise ValueError("Workflow idempotency key conflicts with an existing workflow")
                # The first attempt may have saved the workflow record and then
                # failed while saving its separately persisted trigger.
                vault_key_id = self._vault_key_id_for_user(user_id, vault_key_id)
                graph = WorkflowGraph.model_validate(
                    self._load_encrypted_blob(existing["encrypted_graph_ref"], vault_key_id)
                )
                previous_next_run_at = existing.get("next_run_at")
                self._sync_workflow_trigger(existing, graph, user_id, vault_key_id, replace_config_refs=True)
                if existing.get("next_run_at") != previous_next_run_at:
                    existing = self.repository.save_workflow(existing)
                return self._detail_from_record(existing, vault_key_id)
        validate_encrypted_slug_metadata(
            {"encrypted_slug": encrypted_slug, "slug_lookup_hash": slug_lookup_hash},
            record_label="Workflow",
        )
        self._ensure_workflow_slug_lookup_available(user_id, slug_lookup_hash, team_id=team_id)
        vault_key_id = self._vault_key_id_for_user(user_id, vault_key_id)
        workflow_graph = graph if isinstance(graph, WorkflowGraph) else WorkflowGraph.model_validate(graph)
        validate_workflow_composition_refs(
            workflow_graph, allow_data_dependencies=allow_data_dependencies or workflow_graph.version >= 2,
        )
        if enabled:
            validate_workflow_readiness(workflow_graph, require_schedule=True)
        identity = (
            normalize_workflow_identity(category, icon)
            if category is not None or icon is not None
            else resolve_deterministic_workflow_identity(workflow_graph)
            or normalize_workflow_identity(None, None)
        )
        retention = WorkflowRunContentRetention(run_content_retention)
        workflow_lifecycle = WorkflowLifecycle(lifecycle)
        now = int(time.time())
        if workflow_lifecycle == WorkflowLifecycle.TEMPORARY:
            minimum_auto_delete_at = now + WORKFLOW_TEMPORARY_TTL_SECONDS
            if auto_delete_at is None:
                auto_delete_at = minimum_auto_delete_at
            elif auto_delete_at < minimum_auto_delete_at:
                raise ValueError("temporary workflows must auto-delete no sooner than seven days after creation")
        if workflow_lifecycle == WorkflowLifecycle.PERSISTED and auto_delete_at is not None:
            raise ValueError("auto_delete_at is only valid for temporary workflows")
        workflow_id = workflow_id or str(uuid.uuid4())
        version_id = initial_version_id or str(uuid.uuid4())
        if initial_binding_requirements is not None and (source != "import" or enabled):
            raise ValueError("Initial binding requirements require a disabled imported workflow")
        graph_payload = workflow_graph.model_dump(mode="json", by_alias=True)
        payloads: list[tuple[str, Any]] = [("workflow_title", title)]
        if description is not None:
            payloads.append(("workflow_description", description))
        payloads.extend([
            ("workflow_category", identity.category),
            ("workflow_icon", identity.icon),
            ("workflow_graph", graph_payload),
        ])
        saved_blobs = self._save_encrypted_blobs(user_id, payloads, vault_key_id)
        title_blob = saved_blobs["workflow_title"]
        description_blob = saved_blobs.get("workflow_description")
        category_blob = saved_blobs["workflow_category"]
        icon_blob = saved_blobs["workflow_icon"]
        graph_blob = saved_blobs["workflow_graph"]
        record = {
            "id": workflow_id,
            "owner_hash": _hash_owner_id(user_id),
            "hashed_team_id": _hash_team_id(team_id) if team_id else None,
            "encrypted_title_ref": title_blob["ref"],
            "encrypted_title_checksum": title_blob["checksum"],
            "encrypted_slug": encrypted_slug,
            "slug_lookup_hash": slug_lookup_hash,
            "encrypted_description_ref": description_blob["ref"] if description_blob else None,
            "encrypted_description_checksum": description_blob["checksum"] if description_blob else None,
            "encrypted_category_ref": category_blob["ref"],
            "encrypted_category_checksum": category_blob["checksum"],
            "encrypted_icon_ref": icon_blob["ref"],
            "encrypted_icon_checksum": icon_blob["checksum"],
            "status": WorkflowStatus.ACTIVE.value if enabled else WorkflowStatus.DISABLED.value,
            "enabled": enabled,
            "lifecycle": workflow_lifecycle.value,
            "source": source,
            "source_chat_id": source_chat_id,
            "created_by_assistant": created_by_assistant,
            "binding_requirements": deepcopy(initial_binding_requirements or []),
            "completed_binding_requirements": [],
            "auto_delete_at": auto_delete_at,
            "kept_at": None,
            "version": 1,
            "trigger_summary": self._trigger_summary(workflow_graph),
            "next_run_at": None,
            "last_run_status": None,
            "run_content_retention": retention.value,
            "current_version_id": version_id,
            "encrypted_graph_ref": graph_blob["ref"],
            "encrypted_graph_checksum": graph_blob["checksum"],
            "versions": [
                {
                    "id": version_id,
                    "version_number": 1,
                    "encrypted_graph_ref": graph_blob["ref"],
                    "encrypted_graph_checksum": graph_blob["checksum"],
                    "created_at": now,
                    "created_by_client": source,
                    "restored_from_version_id": None,
                    "pruned_at": None,
                }
            ],
            "created_at": now,
            "updated_at": now,
        }
        saved_record = self.repository.save_workflow(record)
        previous_next_run_at = saved_record.get("next_run_at")
        self._sync_workflow_trigger(saved_record, workflow_graph, user_id, vault_key_id, replace_config_refs=True)
        if saved_record.get("next_run_at") != previous_next_run_at:
            saved_record = self.repository.save_workflow(saved_record)
        return self._detail_from_record(
            saved_record, vault_key_id,
            known_payloads={"title": title, "description": description,
                            "category": identity.category, "icon": identity.icon,
                            "graph": graph_payload},
        )

    def update_workflow(
        self,
        workflow_id: str,
        user_id: str,
        *,
        title: str | None = None,
        graph: dict[str, Any] | WorkflowGraph | None = None,
        enabled: bool | None = None,
        run_content_retention: WorkflowRunContentRetention | None = None,
        vault_key_id: str | None = None,
        description: str | None = None,
        restored_from_version_id: str | None = None,
        encrypted_slug: str | None = None,
        slug_lookup_hash: str | None = None,
        category: str | None = None,
        icon: str | None = None,
        expected_record_version: int | None = None,
        known_prior: WorkflowDetail | None = None,
        new_version_id: str | None = None,
        allow_data_dependencies: bool = False,
        team_id: str | None = None,
    ) -> WorkflowDetail:
        if isinstance(self.repository, DirectusWorkflowRepository):
            prior_record = self.repository.get_workflow(workflow_id, user_id, team_id=team_id)
            if prior_record is None:
                raise WorkflowNotFoundError(workflow_id)
            if team_id and (enabled is True or (enabled is None and prior_record.get("enabled"))):
                raise WorkflowTeamExecutionUnavailableError()
            if prior_record.get("lifecycle") == WorkflowLifecycle.CHAT_EMBED.value:
                raise ValueError("Chat-owned workflow definitions are immutable")
            expected = expected_record_version if expected_record_version is not None else int(prior_record["version"])
            new_version_id = new_version_id or str(uuid.uuid4())
            result = self.apply_authoring_batch(user_id, [{
                "type": "update", "workflow_id": workflow_id,
                "expected_record_version": expected, "new_version_id": new_version_id,
                "title": title, "graph": graph, "enabled": enabled,
                "run_content_retention": run_content_retention, "description": description,
                "restored_from_version_id": restored_from_version_id,
                "encrypted_slug": encrypted_slug, "slug_lookup_hash": slug_lookup_hash,
                "category": category, "icon": icon,
                "allow_data_dependencies": allow_data_dependencies or (
                    graph is not None and WorkflowGraph.model_validate(graph).version >= 2
                ),
            }], f"single-update:{workflow_id}:{new_version_id}", vault_key_id, team_id=team_id)[0]
            assert result is not None
            return result
        self.ensure_enabled()
        validate_encrypted_slug_metadata(
            {"encrypted_slug": encrypted_slug, "slug_lookup_hash": slug_lookup_hash},
            record_label="Workflow",
        )
        vault_key_id = self._vault_key_id_for_user(user_id, vault_key_id)
        record = self.repository.get_workflow(workflow_id, user_id, team_id=team_id)
        if not record:
            raise WorkflowNotFoundError(workflow_id)
        if team_id and (enabled is True or (enabled is None and record.get("enabled"))):
            raise WorkflowTeamExecutionUnavailableError()
        if record.get("lifecycle") == WorkflowLifecycle.CHAT_EMBED.value:
            raise ValueError("Chat-owned workflow definitions are immutable")
        if new_version_id is not None and record.get("current_version_id") == new_version_id:
            if expected_record_version is not None and int(record.get("version") or 0) != expected_record_version + 1:
                raise ValueError("Workflow changed after the AI edit was saved. Reload it and retry.")
            graph = WorkflowGraph.model_validate(self._load_encrypted_blob(record["encrypted_graph_ref"], vault_key_id))
            previous_next_run_at = record.get("next_run_at")
            self._sync_workflow_trigger(record, graph, user_id, vault_key_id, replace_config_refs=True)
            if record.get("next_run_at") != previous_next_run_at:
                record = self.repository.save_workflow(record)
            return self._detail_from_record(record, vault_key_id)
        if expected_record_version is not None and int(record.get("version") or 0) != expected_record_version:
            raise ValueError("Workflow changed while the AI edit was being prepared. Reload it and retry.")
        if known_prior is not None and (known_prior.id != workflow_id or known_prior.version != int(record.get("version") or 0)):
            raise ValueError("The selected workflow snapshot is no longer current. Reload it and retry.")
        workflow_graph = graph if isinstance(graph, WorkflowGraph) else WorkflowGraph.model_validate(graph) if graph is not None else None
        if workflow_graph is not None:
            prior_graph = known_prior.graph if known_prior is not None else WorkflowGraph.model_validate(
                self._load_encrypted_blob(record["encrypted_graph_ref"], vault_key_id)
            )
            validate_workflow_composition_refs(
                workflow_graph, prior_graph,
                allow_data_dependencies=allow_data_dependencies or workflow_graph.version >= 2,
            )
        effective_enabled = record["enabled"] if enabled is None else enabled
        if effective_enabled:
            validate_workflow_readiness(
                workflow_graph
                or WorkflowGraph.model_validate(self._load_encrypted_blob(record["encrypted_graph_ref"], vault_key_id)),
                require_schedule=True,
            )
        if slug_lookup_hash is not None:
            self._ensure_workflow_slug_lookup_available(user_id, slug_lookup_hash, team_id=team_id, exclude_workflow_id=workflow_id)
            record["encrypted_slug"] = encrypted_slug
            record["slug_lookup_hash"] = slug_lookup_hash

        if title is not None:
            title_blob = self._save_encrypted_blob(user_id, "workflow_title", title, vault_key_id=vault_key_id)
            self.repository.delete_encrypted_blob(record["encrypted_title_ref"])
            record["encrypted_title_ref"] = title_blob["ref"]
            record["encrypted_title_checksum"] = title_blob["checksum"]
        if description is not None:
            description_blob = self._save_encrypted_blob(user_id, "workflow_description", description, vault_key_id=vault_key_id)
            if record.get("encrypted_description_ref"):
                self.repository.delete_encrypted_blob(record["encrypted_description_ref"])
            record["encrypted_description_ref"] = description_blob["ref"]
            record["encrypted_description_checksum"] = description_blob["checksum"]
        if category is not None:
            identity = normalize_workflow_identity(category, icon or DEFAULT_WORKFLOW_ICON)
            category_blob = self._save_encrypted_blob(user_id, "workflow_category", identity.category, vault_key_id=vault_key_id)
            if record.get("encrypted_category_ref"):
                self.repository.delete_encrypted_blob(record["encrypted_category_ref"])
            record["encrypted_category_ref"] = category_blob["ref"]
            record["encrypted_category_checksum"] = category_blob["checksum"]
        if icon is not None:
            existing_category = (
                str(self._load_encrypted_blob(record["encrypted_category_ref"], vault_key_id))
                if record.get("encrypted_category_ref")
                else DEFAULT_WORKFLOW_CATEGORY
            )
            identity = normalize_workflow_identity(category or existing_category, icon)
            icon_blob = self._save_encrypted_blob(user_id, "workflow_icon", identity.icon, vault_key_id=vault_key_id)
            if record.get("encrypted_icon_ref"):
                self.repository.delete_encrypted_blob(record["encrypted_icon_ref"])
            record["encrypted_icon_ref"] = icon_blob["ref"]
            record["encrypted_icon_checksum"] = icon_blob["checksum"]
        if graph is not None:
            assert workflow_graph is not None
            version_id = new_version_id or str(uuid.uuid4())
            graph_payload = workflow_graph.model_dump(mode="json", by_alias=True)
            graph_blob = self._save_encrypted_blob(user_id, "workflow_graph", graph_payload, vault_key_id=vault_key_id)
            versions = list(record.get("versions") or [])
            versions.append(
                {
                    "id": version_id,
                    "version_number": max((int(version.get("version_number") or 0) for version in versions), default=0) + 1,
                    "encrypted_graph_ref": graph_blob["ref"],
                    "encrypted_graph_checksum": graph_blob["checksum"],
                    "created_at": int(time.time()),
                    "created_by_client": str(record.get("source") or "system"),
                    "restored_from_version_id": restored_from_version_id,
                    "pruned_at": None,
                }
            )
            record["encrypted_graph_ref"] = graph_blob["ref"]
            record["encrypted_graph_checksum"] = graph_blob["checksum"]
            record["current_version_id"] = version_id
            record["versions"] = versions
            record["trigger_summary"] = self._trigger_summary(workflow_graph)
            self._apply_workflow_version_retention(record)
        if enabled:
            self._ensure_import_binding_requirements_resolved(record)
        if enabled is not None:
            record["enabled"] = enabled
            record["status"] = WorkflowStatus.ACTIVE.value if enabled else WorkflowStatus.DISABLED.value
        if run_content_retention is not None:
            record["run_content_retention"] = WorkflowRunContentRetention(run_content_retention).value
        record["version"] = int(record.get("version") or 1) + 1
        record["updated_at"] = int(time.time())
        saved_record = self.repository.save_workflow(record)
        previous_next_run_at = saved_record.get("next_run_at")
        trigger_graph = workflow_graph if graph is not None else WorkflowGraph.model_validate(
            self._load_encrypted_blob(saved_record["encrypted_graph_ref"], vault_key_id)
        )
        self._sync_workflow_trigger(
            saved_record,
            trigger_graph,
            user_id,
            vault_key_id,
            replace_config_refs=graph is not None,
        )
        if saved_record.get("next_run_at") != previous_next_run_at:
            saved_record = self.repository.save_workflow(saved_record)
        known_payloads = None
        if known_prior is not None and all(value is None for value in (title, description, category, icon)):
            known_payloads = {
                "title": known_prior.title, "description": known_prior.description,
                "category": known_prior.category, "icon": known_prior.icon,
                "graph": (workflow_graph or known_prior.graph).model_dump(mode="json", by_alias=True),
            }
        return self._detail_from_record(saved_record, vault_key_id, known_payloads=known_payloads)

    def initialize_import_binding_requirements(
        self,
        workflow_id: str,
        user_id: str,
        binding_requirements: list[dict[str, Any]],
    ) -> None:
        """Persist the template-declared bindings that must be recreated by the recipient."""
        self.ensure_enabled()
        record = self.repository.get_workflow(workflow_id, user_id)
        if not record:
            raise WorkflowNotFoundError(workflow_id)
        if record.get("source") != "import":
            raise ValueError("Only imported workflows have template binding requirements")
        expected_version = int(record["version"])
        record["binding_requirements"] = deepcopy(binding_requirements)
        record["completed_binding_requirements"] = []
        record["updated_at"] = int(time.time())
        self.repository.save_workflow(record, expected_version=expected_version)

    def get_import_binding_requirement(
        self,
        workflow_id: str,
        user_id: str,
        binding_type: str,
        node_id: str,
    ) -> dict[str, Any]:
        """Return the exact imported binding requirement, never a client-provided substitute."""
        self.ensure_enabled()
        record = self.repository.get_workflow(workflow_id, user_id)
        if not record:
            raise WorkflowNotFoundError(workflow_id)
        if record.get("source") != "import":
            raise ValueError("Only imported workflows have template binding requirements")
        requirement = next(
            (
                item
                for item in record.get("binding_requirements") or []
                if item.get("type") == binding_type and item.get("node_id") == node_id
            ),
            None,
        )
        if not isinstance(requirement, dict):
            raise WorkflowBindingRequirementUnresolvedError("BINDING_REQUIREMENT_NOT_FOUND")
        return deepcopy(requirement)

    def ensure_import_bindings_resolved(self, workflow_id: str, user_id: str) -> None:
        """Fence manual runs as well as scheduled activation for imported drafts."""
        record = self.repository.get_workflow(workflow_id, user_id)
        if not record:
            raise WorkflowNotFoundError(workflow_id)
        self._ensure_import_binding_requirements_resolved(record)

    def complete_chat_destination_binding(
        self,
        workflow_id: str,
        user_id: str,
        node_id: str,
        *,
        chat_id: str | None = None,
        new_chat: bool = False,
        vault_key_id: str | None = None,
    ) -> dict[str, Any]:
        """Complete a destination only after the saved graph reflects the choice."""
        requirement = self.get_import_binding_requirement(workflow_id, user_id, "chat_destination", node_id)
        if bool(chat_id) == bool(new_chat):
            raise WorkflowBindingRequirementUnresolvedError("CHAT_DESTINATION_SELECTION_REQUIRED")
        workflow = self.get_workflow(workflow_id, user_id, vault_key_id)
        node = next((item for item in workflow.graph.nodes if item.id == node_id), None)
        if node is None or node.type != WorkflowNodeType.SEND_CHAT_MESSAGE or node.config.get("destination_required") is not True:
            raise WorkflowBindingRequirementUnresolvedError("CHAT_DESTINATION_NOT_PENDING")
        if chat_id:
            if node.config.get("chat_id") != chat_id:
                raise WorkflowBindingRequirementUnresolvedError("CHAT_DESTINATION_NOT_SAVED")
        elif node.config.get("chat_id") or not str(node.config.get("title") or "").strip():
            raise WorkflowBindingRequirementUnresolvedError("NEW_CHAT_DESTINATION_NOT_SAVED")
        graph_data = workflow.graph.model_dump(mode="json", by_alias=True)
        for item in graph_data["nodes"]:
            if item["id"] == node_id:
                item["config"].pop("destination_required", None)
                break
        self.update_workflow(workflow_id, user_id, graph=graph_data, vault_key_id=vault_key_id,
                             expected_record_version=workflow.version, allow_data_dependencies=True)
        return self.complete_import_binding_requirement(workflow_id, user_id, requirement)

    def validate_schedule_binding_requirement(
        self,
        workflow_id: str,
        user_id: str,
        node_id: str,
        vault_key_id: str | None = None,
    ) -> dict[str, Any]:
        requirement = self.get_import_binding_requirement(workflow_id, user_id, "schedule", node_id)
        workflow = self.get_workflow(workflow_id, user_id, vault_key_id)
        node = next((item for item in workflow.graph.nodes if item.id == node_id), None)
        schedule = node.config.get("schedule") if node is not None else None
        try:
            WorkflowSchedulerService.next_run_at_from_schedule({"schedule": schedule})
        except (AttributeError, TypeError, ValueError) as exc:
            raise WorkflowBindingRequirementUnresolvedError("SCHEDULE_NOT_VALIDATED") from exc
        return requirement

    def validate_app_skill_binding_requirement(
        self,
        workflow_id: str,
        user_id: str,
        node_id: str,
        registry: Any,
        vault_key_id: str | None = None,
    ) -> dict[str, Any]:
        requirement = self.get_import_binding_requirement(workflow_id, user_id, "app_skill", node_id)
        app_id = requirement.get("app_id")
        skill_id = requirement.get("skill_id")
        workflow = self.get_workflow(workflow_id, user_id, vault_key_id)
        node = next((item for item in workflow.graph.nodes if item.id == node_id), None)
        if (node is None or node.type != WorkflowNodeType.APP_SKILL_ACTION
                or node.config.get("app_id") != app_id or node.config.get("skill_id") != skill_id):
            raise WorkflowBindingRequirementUnresolvedError("APP_SKILL_CHANGED")
        if not isinstance(app_id, str) or not isinstance(skill_id, str) or not registry.is_skill_available(app_id, skill_id):
            raise WorkflowBindingRequirementUnresolvedError("APP_SKILL_UNAVAILABLE")
        return requirement

    def complete_import_binding_requirement(
        self,
        workflow_id: str,
        user_id: str,
        requirement: dict[str, Any],
    ) -> dict[str, Any]:
        """Store a server-validated binding completion idempotently."""
        expected = self.get_import_binding_requirement(
            workflow_id,
            user_id,
            str(requirement.get("type") or ""),
            str(requirement.get("node_id") or ""),
        )
        record = self.repository.get_workflow(workflow_id, user_id)
        if not record:
            raise WorkflowNotFoundError(workflow_id)
        completed = list(record.get("completed_binding_requirements") or [])
        key = (expected["type"], expected["node_id"])
        if not any((item.get("type"), item.get("node_id")) == key for item in completed if isinstance(item, dict)):
            expected_version = int(record["version"])
            completed.append(expected)
            record["completed_binding_requirements"] = completed
            record["updated_at"] = int(time.time())
            self.repository.save_workflow(record, expected_version=expected_version)
        return expected

    @staticmethod
    def _ensure_import_binding_requirements_resolved(record: dict[str, Any]) -> None:
        if record.get("source") != "import":
            return
        completed = {
            (str(item.get("type") or ""), str(item.get("node_id") or ""))
            for item in record.get("completed_binding_requirements") or []
        }
        unresolved = [
            deepcopy(item)
            for item in record.get("binding_requirements") or []
            if (str(item.get("type") or ""), str(item.get("node_id") or "")) not in completed
        ]
        if unresolved:
            raise WorkflowBindingRequirementsUnresolvedError(unresolved)

    def keep_temporary_workflow(self, workflow_id: str, user_id: str, vault_key_id: str | None = None) -> WorkflowDetail:
        self.ensure_enabled()
        vault_key_id = self._vault_key_id_for_user(user_id, vault_key_id)
        record = self.repository.get_workflow(workflow_id, user_id)
        if not record:
            raise WorkflowNotFoundError(workflow_id)
        if record.get("lifecycle") != WorkflowLifecycle.TEMPORARY.value:
            raise ValueError("Only temporary workflows can be kept")
        expected_version = int(record["version"])
        now = int(time.time())
        record["lifecycle"] = WorkflowLifecycle.PERSISTED.value
        record["auto_delete_at"] = None
        record["kept_at"] = now
        record["updated_at"] = now
        return self._detail_from_record(self.repository.save_workflow(record, expected_version=expected_version), vault_key_id)

    def cleanup_expired_temporary_workflows(self, user_id: str | None = None, now: int | None = None) -> int:
        self.ensure_enabled()
        cutoff = now if now is not None else int(time.time())
        deleted = 0
        records = self.repository.list_all_workflow_records(user_id=user_id)
        for record in records:
            if user_id is not None and record.get("owner_hash") != _hash_owner_id(user_id):
                continue
            if record.get("lifecycle") != WorkflowLifecycle.TEMPORARY.value:
                continue
            auto_delete_at = record.get("auto_delete_at")
            if not isinstance(auto_delete_at, int) or auto_delete_at > cutoff:
                continue
            workflow_id = record["id"]
            if isinstance(self.repository, DirectusWorkflowRepository):
                try:
                    self.repository.expire_temporary_workflow(record, cutoff)
                except WorkflowAuthoringConflictError:
                    continue
                deleted += 1
                continue
            for ref_key in (
                "encrypted_title_ref",
                "encrypted_description_ref",
                "encrypted_category_ref",
                "encrypted_icon_ref",
                "encrypted_graph_ref",
            ):
                ref = record.get(ref_key)
                if ref:
                    self.repository.delete_encrypted_blob(ref)
            self._delete_workflow_trigger(workflow_id, record.get("owner_hash"), user_id)
            for run_record in self.repository.list_run_records_for_workflow(workflow_id):
                if run_record.get("workflow_id") != workflow_id:
                    continue
                ref = run_record.get("encrypted_content_ref")
                if ref:
                    self.repository.delete_encrypted_blob(ref)
                self.repository.delete_run_record(run_record["id"])
            self.repository.delete_workflow_record(workflow_id)
            deleted += 1
        self.repository.prune_expired_authoring_mutations(
            cutoff - WORKFLOW_AUTHORING_MUTATION_TTL_SECONDS,
            _hash_owner_id(user_id) if user_id is not None else None,
        )
        return deleted

    def delete_workflow(self, workflow_id: str, user_id: str, team_id: str | None = None) -> bool:
        if isinstance(self.repository, DirectusWorkflowRepository):
            record = self.repository.get_workflow(workflow_id, user_id, team_id=team_id)
            if not record:
                raise WorkflowNotFoundError(workflow_id)
            self.apply_authoring_batch(user_id, [{"type": "delete", "workflow_id": workflow_id,
                "expected_record_version": int(record["version"])}], str(uuid.uuid4()), team_id=team_id)
            return True
        self.ensure_enabled()
        record = self.repository.get_workflow(workflow_id, user_id, team_id=team_id)
        if not record:
            raise WorkflowNotFoundError(workflow_id)
        record["status"] = WorkflowStatus.DELETED.value
        record["enabled"] = False
        record["updated_at"] = int(time.time())
        self.repository.save_workflow(record)
        for state_id, state in list(getattr(self.repository, "_website_state", {}).items()):
            if state["workflow_id"] == workflow_id:
                self.repository.delete_encrypted_blob(state["encrypted_ref"])
                self.repository._website_state.pop(state_id)
        self._delete_workflow_trigger(workflow_id, record.get("owner_hash"), user_id)
        return True

    def save_run(self, user_id: str, run: WorkflowRunDetail, vault_key_id: str | None = None) -> WorkflowRunDetail:
        vault_key_id = self._vault_key_id_for_user(user_id, vault_key_id)
        workflow = self.repository.get_workflow(run.workflow_id, user_id)
        if not workflow:
            raise WorkflowNotFoundError(run.workflow_id)

        previous = self.repository.get_run(run.workflow_id, run.id, user_id)
        retention = WorkflowRunContentRetention(workflow.get("run_content_retention") or WorkflowRunContentRetention.LAST_5.value)
        if run.trigger_type == "step_test":
            retention = WorkflowRunContentRetention.NONE
        record = run.model_dump(mode="json", exclude={"node_runs", "output_summary", "completion_notification"})
        if previous and previous.get("encrypted_invocation_ref"):
            record["encrypted_invocation_ref"] = previous["encrypted_invocation_ref"]
        record["owner_hash"] = _hash_owner_id(user_id)
        record["content_retention_mode"] = retention.value
        record["saved_at"] = time.time_ns()
        record["node_statuses"] = [node.model_dump(mode="json", exclude={"input_summary", "output_summary", "error_summary", "skipped_reason"}) for node in run.node_runs]

        run_content = {
            "node_runs": [node.model_dump(mode="json") for node in run.node_runs],
            "output_summary": run.output_summary,
        }
        now = int(time.time())
        if retention == WorkflowRunContentRetention.NONE:
            if run.trigger_type != "step_test":
                self._delete_existing_ephemeral_run_content(run.workflow_id, user_id)
            blob = self._save_encrypted_blob(
                user_id,
                "workflow_run_content_ephemeral",
                run_content,
                expires_at=now + WORKFLOW_EPHEMERAL_RUN_CONTENT_TTL_SECONDS,
                vault_key_id=vault_key_id,
            )
            record["content_available"] = True
            record["content_storage"] = WorkflowRunContentStorage.EPHEMERAL.value
            record["content_expires_at"] = blob["expires_at"]
            record["encrypted_content_ref"] = blob["ref"]
            record["encrypted_content_checksum"] = blob["checksum"]
        else:
            blob = self._save_encrypted_blob(user_id, "workflow_run_content", run_content, vault_key_id=vault_key_id)
            record["content_available"] = True
            record["content_storage"] = WorkflowRunContentStorage.DURABLE.value
            record["content_expires_at"] = None
            record["encrypted_content_ref"] = blob["ref"]
            record["encrypted_content_checksum"] = blob["checksum"]

        try:
            self.repository.save_run(record)
        except Exception:
            self.repository.delete_encrypted_blob(blob["ref"])
            raise
        if previous and previous.get("encrypted_content_ref") and previous["encrypted_content_ref"] != blob["ref"]:
            self.repository.delete_encrypted_blob(previous["encrypted_content_ref"])
        self._apply_run_content_retention(run.workflow_id, user_id)

        self.repository.update_workflow_run_status(run.workflow_id, _hash_owner_id(user_id), run.id, run.status.value, now)
        return self.get_run(run.workflow_id, run.id, user_id, vault_key_id=vault_key_id)

    def delete_run(self, workflow_id: str, run_id: str, user_id: str, vault_key_id: str | None = None) -> dict[str, str]:
        """Forget run-owned results and fence late deliveries without deleting sent chats."""
        self.ensure_enabled()
        if not self.repository.get_workflow(workflow_id, user_id):
            raise WorkflowNotFoundError(workflow_id)
        from backend.core.api.app.services.workflow_delivery_history import WorkflowDeliveryHistory, runtime_transaction
        WorkflowDeliveryHistory(self)
        if hasattr(self.repository, "_request"):
            result = runtime_transaction(self.repository, action="delete_run", workflow_id=workflow_id,
                                         run_id=run_id, hashed_user_id=_hash_owner_id(user_id))
            for ref in result.pop("content_refs", []):
                self.repository.delete_encrypted_blob(ref)
            return result
        with self.repository._delivery_history_lock:
            run = self.repository.get_run(workflow_id, run_id, user_id)
            if not run:
                raise WorkflowNotFoundError(run_id)
            if run.get("encrypted_content_ref"):
                self.repository.delete_encrypted_blob(run["encrypted_content_ref"])
            for state_id, state in list(getattr(self.repository, "_website_state", {}).items()):
                if state["workflow_id"] == workflow_id and state["origin_run_id"] == run_id:
                    self.repository.delete_encrypted_blob(state["encrypted_ref"])
                    self.repository._website_state.pop(state_id)
            self.repository._delivery_history[:] = [r for r in self.repository._delivery_history if r["run_id"] != run_id]
            self.repository.runs[run_id] = {"id": run_id, "workflow_id": workflow_id,
                                         "owner_hash": _hash_owner_id(user_id), "status": "deleted"}
            return {"run_id": run_id, "status": "deleted"}

    def list_runs(self, workflow_id: str, user_id: str, vault_key_id: str | None = None,
                  team_id: str | None = None) -> list[WorkflowRunDetail]:
        self.ensure_enabled()
        vault_key_id = self._vault_key_id_for_user(user_id, vault_key_id)
        workflow = self.repository.get_workflow(workflow_id, user_id, team_id=team_id)
        if not workflow:
            raise WorkflowNotFoundError(workflow_id)
        records = (self.repository.list_run_records_for_workflow(workflow_id) if team_id
                   else self.repository.list_runs(workflow_id, user_id))
        records = sorted((item for item in records if item.get("owner_hash") == workflow["owner_hash"]
                          and item.get("status") != "deleted"), key=lambda item: item.get("started_at") or 0, reverse=True)
        statuses = {} if team_id else self._delivery_statuses_for_workflow(workflow_id, user_id)
        return [self._run_detail_from_record(record, vault_key_id, statuses.get(record["id"])) for record in records]

    def get_run(self, workflow_id: str, run_id: str, user_id: str, vault_key_id: str | None = None,
                team_id: str | None = None) -> WorkflowRunDetail:
        self.ensure_enabled()
        vault_key_id = self._vault_key_id_for_user(user_id, vault_key_id)
        if team_id:
            workflow = self.repository.get_workflow(workflow_id, user_id, team_id=team_id)
            if not workflow:
                raise WorkflowNotFoundError(workflow_id)
            record = next((item for item in self.repository.list_run_records_for_workflow(workflow_id)
                           if item.get("id") == run_id and item.get("owner_hash") == workflow["owner_hash"]
                           and item.get("status") != "deleted"), None)
        else:
            record = self.repository.get_run(workflow_id, run_id, user_id)
        if not record:
            raise WorkflowNotFoundError(run_id)
        statuses = {} if team_id else self._delivery_statuses_for_workflow(workflow_id, user_id)
        return self._run_detail_from_record(record, vault_key_id, statuses.get(run_id))

    def request_run_cancellation(self, workflow_id: str, run_id: str, user_id: str) -> WorkflowRunDetail:
        """Record an owner cancellation request without altering the pinned run definition."""
        self.ensure_enabled()
        record = self.repository.request_run_cancellation(workflow_id, run_id, user_id)
        if not record:
            raise WorkflowNotFoundError(run_id)
        return self._run_detail_from_record(record, vault_key_id=None)

    def is_run_cancellation_requested(self, workflow_id: str, run_id: str, user_id: str) -> bool:
        """Read only cancellation state so the runner can stop at safe boundaries."""
        record = self.repository.get_run(workflow_id, run_id, user_id)
        if not record:
            raise WorkflowNotFoundError(run_id)
        return record.get("status") in {
            WorkflowRunStatus.CANCELLATION_REQUESTED.value,
            WorkflowRunStatus.CANCELLED.value,
        }

    def validate_manual_run_input(
        self, workflow: WorkflowDetail, input_payload: dict[str, Any] | None,
        *, allow_return_outputs: bool = False,
    ) -> None:
        from backend.core.api.app.services.workflow_models import validate_manual_run_input

        self._ensure_import_binding_requirements_resolved({
            "source": workflow.source,
            "binding_requirements": workflow.binding_requirements,
            "completed_binding_requirements": workflow.completed_binding_requirements,
        })
        try:
            validate_manual_run_input(workflow.graph, input_payload, allow_return_outputs=allow_return_outputs)
        except WorkflowMissingInputError:
            raise

    def capabilities(self, user_id: str | None = None, vault_key_id: str | None = None) -> list[WorkflowCapability]:
        node_capabilities = [
            WorkflowCapability(type="node", id="schedule_trigger", title="Schedule", metadata={"category": "trigger"}),
            WorkflowCapability(type="node", id="app_skill_action", title="Use App", metadata={"category": "action"}),
            WorkflowCapability(type="node", id="check", title="Check", metadata={"category": "check"}),
            WorkflowCapability(type="node", id="send_chat_message", title="Send message", metadata={"category": "action"}),
            *[WorkflowCapability(type="node", id=node_id, title=title, enabled=False,
                reason="Legacy step is available for inspection; migrate explicitly to current workflow actions")
              for node_id, title in [("manual_trigger", "Manual trigger"), ("decision", "Decision"), ("repeat", "Repeat"),
                ("create_chat_report", "Create chat report"), ("start_new_chat", "Start new chat"),
                ("send_notification", "Push notification"), ("send_email_notification", "Email notification")]],
            WorkflowCapability(type="node", id="event_trigger", title="Event trigger", enabled=False, reason="Event triggers require scoped event matching before execution"),
            WorkflowCapability(type="node", id="custom_code", title="Run custom code", enabled=False, reason="Custom code nodes are planned for a later E2B-gated slice"),
        ]
        from backend.core.api.app.services.workflow_capability_registry import WorkflowCapabilityRegistry

        registry = WorkflowCapabilityRegistry()
        node_capabilities.extend(registry.list_control_capabilities())
        app_skill_capabilities = registry.list_capabilities(user_id)
        workflow_capabilities: list[WorkflowCapability] = []
        if user_id is not None:
            vault_key_id = self._vault_key_id_for_user(user_id, vault_key_id)
            workflow_capabilities = [
                WorkflowCapability(
                    type="workflow",
                    id=f"workflow:{record['id']}",
                    title=str(self._load_encrypted_blob(record["encrypted_title_ref"], vault_key_id)),
                    metadata={
                        "workflow_id": record["id"],
                        "lifecycle": record.get("lifecycle", WorkflowLifecycle.PERSISTED.value),
                        "trigger_type": record.get("trigger_type") or self._trigger_type_from_record(record, vault_key_id),
                        "requires_input": self._workflow_requires_start_input(record, vault_key_id),
                    },
                )
                for record in self.repository.list_workflows(user_id)
                if record.get("lifecycle", WorkflowLifecycle.PERSISTED.value) == WorkflowLifecycle.PERSISTED.value
            ]
        return node_capabilities + app_skill_capabilities + workflow_capabilities

    def _summary_from_record(
        self, record: dict[str, Any], vault_key_id: str | None, known_payloads: dict[str, Any] | None = None,
    ) -> WorkflowSummary:
        known = known_payloads or {}
        return WorkflowSummary(
            id=record["id"],
            version=int(record.get("version") or 1),
            title=str(known["title"] if "title" in known else self._load_encrypted_blob(record["encrypted_title_ref"], vault_key_id)),
            description=(
                str(known["description"] if "description" in known else self._load_encrypted_blob(record["encrypted_description_ref"], vault_key_id))
                if record.get("encrypted_description_ref")
                else None
            ),
            category=(
                str(known["category"] if "category" in known else self._load_encrypted_blob(record["encrypted_category_ref"], vault_key_id))
                if record.get("encrypted_category_ref")
                else DEFAULT_WORKFLOW_CATEGORY
            ),
            icon=(
                str(known["icon"] if "icon" in known else self._load_encrypted_blob(record["encrypted_icon_ref"], vault_key_id))
                if record.get("encrypted_icon_ref")
                else DEFAULT_WORKFLOW_ICON
            ),
            encrypted_slug=record.get("encrypted_slug"),
            slug_lookup_hash=record.get("slug_lookup_hash"),
            status=WorkflowStatus(record["status"]),
            enabled=bool(record["enabled"]),
            lifecycle=WorkflowLifecycle(record.get("lifecycle", WorkflowLifecycle.PERSISTED.value)),
            source=record.get("source") or "manual",
            # Team workflows are shared resources, but their source chat may be
            # participant-private. Keep the stored origin for internal cleanup
            # while omitting it from every shared summary/detail projection.
            source_chat_id=None if record.get("hashed_team_id") else record.get("source_chat_id"),
            created_by_assistant=bool(record.get("created_by_assistant")),
            auto_delete_at=record.get("auto_delete_at"),
            kept_at=record.get("kept_at"),
            trigger_summary=record.get("trigger_summary"),
            next_run_at=record.get("next_run_at"),
            last_run_status=WorkflowRunStatus(record["last_run_status"]) if record.get("last_run_status") else None,
            run_content_retention=WorkflowRunContentRetention(record.get("run_content_retention") or WorkflowRunContentRetention.LAST_5.value),
            current_version_id=record["current_version_id"],
            created_at=record["created_at"],
            updated_at=record["updated_at"],
        )

    def _detail_from_record(
        self, record: dict[str, Any], vault_key_id: str | None, known_payloads: dict[str, Any] | None = None,
    ) -> WorkflowDetail:
        known = known_payloads or {}
        graph_payload = known["graph"] if "graph" in known else self._load_encrypted_blob(record["encrypted_graph_ref"], vault_key_id)
        return WorkflowDetail(
            **self._summary_from_record(record, vault_key_id, known).model_dump(),
            graph=WorkflowGraph.model_validate(graph_payload),
            binding_requirements=deepcopy(record.get("binding_requirements") or []),
            completed_binding_requirements=deepcopy(record.get("completed_binding_requirements") or []),
        )

    def _ensure_workflow_slug_lookup_available(
        self,
        user_id: str,
        slug_lookup_hash: str | None,
        *,
        team_id: str | None = None,
        exclude_workflow_id: str | None = None,
    ) -> None:
        if not slug_lookup_hash:
            return
        for record in self.repository.list_workflows(user_id, team_id=team_id):
            if record.get("id") == exclude_workflow_id:
                continue
            if record.get("slug_lookup_hash") == slug_lookup_hash:
                raise DuplicateObjectSlugError("Workflow slug already exists in this workspace")

    @staticmethod
    def _version_summary(version: dict[str, Any], current_version_id: str) -> WorkflowVersionSummary:
        return WorkflowVersionSummary(
            version_id=version["id"],
            version_number=int(version["version_number"]),
            created_at=int(version.get("created_at") or 0),
            created_by_client=str(version.get("created_by_client") or "system"),
            graph_hash=str(version["encrypted_graph_checksum"]),
            restored_from_version_id=version.get("restored_from_version_id"),
            current=version["id"] == current_version_id,
        )

    def _apply_workflow_version_retention(self, record: dict[str, Any]) -> None:
        """Prune only unreferenced historical definitions; retained runs keep their pins."""
        versions = record.get("versions") or []
        active = [version for version in versions if version.get("pruned_at") is None]
        active.sort(key=lambda version: int(version.get("version_number") or 0), reverse=True)
        protected = {record["current_version_id"]}
        protected.update(
            run.get("version_id")
            for run in self.repository.list_run_records_for_workflow(record["id"])
            if isinstance(run.get("version_id"), str)
        )
        retained = {version["id"] for version in active[:WORKFLOW_VERSION_HISTORY_LIMIT]} | protected
        now = int(time.time())
        for version in active:
            if version["id"] not in retained:
                version["pruned_at"] = now

    def _delivery_statuses_for_workflow(self, workflow_id: str, user_id: str) -> dict[str, dict[str, dict[str, Any]]]:
        """Batch routing/status metadata only; never load old result payloads for memory."""
        if hasattr(self.repository, "_request"):
            filters = {"workflow_id": {"_eq": workflow_id}, "hashed_user_id": {"_eq": hashlib.sha256(user_id.encode()).hexdigest()}}
            deliveries = self.repository._get_items("workflow_chat_deliveries", filters,
                fields="delivery_id,run_id,node_id,status,chat_id,message_id,client_persisted_at", limit=-1)
            members = self.repository._get_items("workflow_delivery_history", {
                "workflow_id": {"_eq": workflow_id}, "hashed_user_id": {"_eq": _hash_owner_id(user_id)}},
                fields="delivery_id,status", limit=-1)
        else:
            repository = getattr(self.repository, "_workflow_deliveries", None)
            deliveries = [dict(delivery_id=d.delivery_id,run_id=d.run_id,node_id=d.node_id,status=d.status,
                chat_id=d.chat_id,message_id=d.message_id,client_persisted_at=d.client_persistence.persisted_at if d.client_persistence else None)
                for d in (repository._deliveries.values() if repository else []) if d.workflow_id == workflow_id and d.owner_id == user_id]
            members = getattr(self.repository, "_delivery_history", [])
        counts: dict[str, dict[str, int]] = {}
        for member in members:
            count = counts.setdefault(member["delivery_id"], {"reserved": 0, "delivered": 0})
            if member["status"] in count:
                count[member["status"]] += 1
        result: dict[str, dict[str, dict[str, Any]]] = {}
        for delivery in deliveries:
            count = counts.get(delivery["delivery_id"], {})
            result.setdefault(delivery["run_id"], {})[delivery["node_id"]] = {
                "type": "send_chat_message", "status": delivery["status"],
                "delivery_id": delivery["delivery_id"], "chat_id": delivery["chat_id"], "message_id": delivery["message_id"],
                "client_persisted": delivery.get("client_persisted_at") is not None,
                "delivered_result_count": count.get("delivered", 0), "pending_result_count": count.get("reserved", 0),
            }
        return result

    def _run_detail_from_record(self, record: dict[str, Any], vault_key_id: str | None,
                                delivery_statuses: dict[str, dict[str, Any]] | None = None) -> WorkflowRunDetail:
        hydrated = deepcopy(record)
        hydrated["node_runs"] = hydrated.pop("node_statuses", [])
        hydrated["output_summary"] = {}
        if hydrated.get("content_available") and hydrated.get("encrypted_content_ref"):
            blob = self.repository.get_encrypted_blob(hydrated["encrypted_content_ref"])
            if blob and (blob.get("expires_at") is None or blob["expires_at"] > int(time.time())):
                content = self.payload_cipher.decrypt_json(blob, vault_key_id)
                hydrated["node_runs"] = content.get("node_runs") or []
                hydrated["output_summary"] = content.get("output_summary") or {}
            else:
                hydrated["content_available"] = False
                hydrated["content_storage"] = WorkflowRunContentStorage.DELETED.value
                hydrated["encrypted_content_ref"] = None
                hydrated["encrypted_content_checksum"] = None
        if hydrated.get("status") in {WorkflowRunStatus.FAILED.value, WorkflowRunStatus.CANCELLED.value}:
            for node in hydrated["node_runs"]:
                if node.get("status") == "running":
                    node["status"] = "skipped" if hydrated["status"] == WorkflowRunStatus.CANCELLED.value else "failed"
                    node["finished_at"] = hydrated.get("finished_at")
                    if hydrated["status"] == WorkflowRunStatus.FAILED.value:
                        node["error_code"] = "WORKFLOW_RUN_TIMEOUT"
                        node["error_summary"] = hydrated.get("error_summary") or "Workflow execution timed out"
                    else:
                        node["skipped_reason"] = "Workflow cancelled"
        if delivery_statuses:
            for node in hydrated["node_runs"]:
                if node["node_id"] in delivery_statuses:
                    node["output_summary"] = {**(node.get("output_summary") or {}), **delivery_statuses[node["node_id"]]}
            hydrated["output_summary"]["deliveries"] = delivery_statuses
        return WorkflowRunDetail.model_validate(hydrated)

    def _save_encrypted_blob(self, user_id: str, kind: str, payload: Any, expires_at: int | None = None, vault_key_id: str | None = None) -> dict[str, Any]:
        encrypted = self.payload_cipher.encrypt_json(payload, vault_key_id)
        blob = {
                "ref": f"vault://workflows/{kind}/{uuid.uuid4()}",
                "owner_hash": _hash_owner_id(user_id),
                "kind": kind,
                "ciphertext": encrypted["ciphertext"],
                "checksum": encrypted["checksum"],
                "vault_key_ref": encrypted.get("vault_key_ref"),
                "key_version": encrypted.get("key_version"),
                "expires_at": expires_at,
                "created_at": int(time.time()),
            }
        create_blob = getattr(self.repository, "create_encrypted_blob", None)
        return create_blob(blob) if callable(create_blob) else self.repository.save_encrypted_blob(blob)

    def _save_encrypted_blobs(
        self, user_id: str, payloads: list[tuple[str, Any]], vault_key_id: str | None,
    ) -> dict[str, dict[str, Any]]:
        encrypt_many = getattr(self.payload_cipher, "encrypt_json_many", None)
        create_many = getattr(self.repository, "create_encrypted_blobs", None)
        if not callable(encrypt_many) or not callable(create_many):
            return {kind: self._save_encrypted_blob(user_id, kind, value, vault_key_id=vault_key_id)
                    for kind, value in payloads}
        encrypted = encrypt_many([value for _, value in payloads], vault_key_id)
        if len(encrypted) != len(payloads):
            raise RuntimeError("Workflow payload encryption batch was incomplete")
        now = int(time.time())
        owner_hash = _hash_owner_id(user_id)
        blobs = [
            {"ref": f"vault://workflows/{kind}/{uuid.uuid4()}", "owner_hash": owner_hash,
             "kind": kind, "ciphertext": fields["ciphertext"], "checksum": fields["checksum"],
             "vault_key_ref": fields.get("vault_key_ref"), "key_version": fields.get("key_version"),
             "expires_at": None, "created_at": now}
            for (kind, _), fields in zip(payloads, encrypted)
        ]
        saved = create_many(blobs)
        if len(saved) != len(blobs):
            raise RuntimeError("Workflow encrypted blob batch was incomplete")
        return {kind: blob for (kind, _), blob in zip(payloads, saved)}

    def _load_encrypted_blob(self, ref: str, vault_key_id: str | None) -> Any:
        blob = self.repository.get_encrypted_blob(ref)
        if not blob:
            raise WorkflowNotFoundError(ref)
        if blob.get("expires_at") is not None and blob["expires_at"] <= int(time.time()):
            raise WorkflowNotFoundError(ref)
        return self.payload_cipher.decrypt_json(blob, vault_key_id)

    def _vault_key_id_for_user(self, user_id: str, vault_key_id: str | None = None) -> str | None:
        if not self.payload_cipher.requires_vault_key_id:
            return vault_key_id
        resolved = vault_key_id
        if not resolved and hasattr(self.repository, "get_user_vault_key_id"):
            resolved = self.repository.get_user_vault_key_id(user_id)
        if not resolved:
            raise RuntimeError("Workflow encryption requires the user's Vault key id")
        return resolved

    def _delete_existing_ephemeral_run_content(self, workflow_id: str, user_id: str) -> None:
        for run_record in self.repository.list_runs(workflow_id, user_id):
            if (run_record.get("content_storage") != WorkflowRunContentStorage.EPHEMERAL.value
                    or run_record.get("status") not in {"completed", "failed", "cancelled"}):
                continue
            ref = run_record.get("encrypted_content_ref")
            if ref and self.repository.prune_run_content(workflow_id, run_record["id"], user_id, ref):
                self.repository.delete_encrypted_blob(ref)

    def _apply_run_content_retention(self, workflow_id: str, user_id: str) -> None:
        durable_runs = [
            record
            for record in self.repository.list_runs(workflow_id, user_id)
            if (record.get("content_storage") == WorkflowRunContentStorage.DURABLE.value
                and record.get("encrypted_content_ref") and record.get("status") in {"completed", "failed", "cancelled"})
        ]
        durable_runs.sort(key=lambda item: (item.get("saved_at") or 0, item.get("started_at") or 0, item["id"]), reverse=True)
        for stale_run in durable_runs[WORKFLOW_DURABLE_RUN_CONTENT_LIMIT:]:
            ref = stale_run["encrypted_content_ref"]
            if self.repository.prune_run_content(workflow_id, stale_run["id"], user_id, ref):
                self.repository.delete_encrypted_blob(ref)

    def _sync_workflow_trigger(
        self,
        workflow_record: dict[str, Any],
        graph: WorkflowGraph,
        user_id: str,
        vault_key_id: str | None,
        *,
        replace_config_refs: bool,
    ) -> None:
        """Persist the one executable trigger separately from the encrypted graph."""
        if graph.trigger_node_id is None:
            self._delete_workflow_trigger(workflow_record["id"], workflow_record["owner_hash"], user_id)
            workflow_record["next_run_at"] = None
            return
        trigger_node = next(node for node in graph.nodes if node.id == graph.trigger_node_id)
        existing = self.repository.get_trigger_for_workflow(workflow_record["id"], user_id)
        should_replace_refs = replace_config_refs or existing is None
        now = int(time.time())
        trigger_type = _trigger_storage_type(trigger_node.type.value)
        trigger = {
            "trigger_id": existing["trigger_id"] if existing else str(uuid.uuid4()),
            "workflow_id": workflow_record["id"],
            "version_id": workflow_record["current_version_id"],
            "owner_hash": workflow_record["owner_hash"],
            "owner_user_id": existing.get("owner_user_id", user_id) if existing else user_id,
            "hashed_project_id": None,
            "trigger_type": trigger_type,
            "source": None,
            "event_type": None,
            "encrypted_schedule_config_ref": None,
            "encrypted_event_predicate_ref": None,
            "encrypted_webhook_config_ref": None,
            "encrypted_required_start_input_schema_ref": None,
            "enabled": bool(workflow_record["enabled"]),
            "next_run_at": None,
            "claim_status": None,
            "claim_token_hash": None,
            "claim_generation": 0,
            "claimed_at": None,
            "claim_expires_at": None,
            "created_at": existing["created_at"] if existing else now,
            "updated_at": now,
        }
        if existing:
            for field in (
                "encrypted_schedule_config_ref",
                "encrypted_event_predicate_ref",
                "encrypted_webhook_config_ref",
                "encrypted_required_start_input_schema_ref",
                "claim_status",
                "claim_token_hash",
                "claim_generation",
                "claimed_at",
                "claim_expires_at",
            ):
                trigger[field] = existing.get(field)
        if should_replace_refs:
            for field in (
                "encrypted_schedule_config_ref",
                "encrypted_event_predicate_ref",
                "encrypted_webhook_config_ref",
                "encrypted_required_start_input_schema_ref",
            ):
                trigger[field] = None

        if trigger_type == "schedule":
            schedule_config = trigger_node.config.get("schedule")
            if not isinstance(schedule_config, dict):
                raise WorkflowValidationError("Schedule trigger nodes require schedule configuration")
            if should_replace_refs:
                blob = self._save_encrypted_blob(
                    user_id,
                    "workflow_schedule_config",
                    {"schedule": schedule_config},
                    vault_key_id=vault_key_id,
                )
                trigger["encrypted_schedule_config_ref"] = blob["ref"]
            if trigger["enabled"]:
                trigger["next_run_at"] = WorkflowSchedulerService.initial_next_run_at_from_schedule({"schedule": schedule_config})
        elif trigger_type == "event":
            event_config = trigger_node.config.get("event") if isinstance(trigger_node.config.get("event"), dict) else trigger_node.config
            source = event_config.get("source")
            event_type = event_config.get("event_type") or source
            if not isinstance(source, str) or not source or not isinstance(event_type, str) or not event_type:
                raise WorkflowValidationError("Event trigger nodes require event.source and event.event_type")
            trigger["source"] = source
            trigger["event_type"] = event_type
            trigger["hashed_project_id"] = _event_project_hash(event_config)
            if should_replace_refs:
                blob = self._save_encrypted_blob(
                    user_id,
                    "workflow_event_predicate",
                    event_config,
                    vault_key_id=vault_key_id,
                )
                trigger["encrypted_event_predicate_ref"] = blob["ref"]
        elif trigger_type == "manual":
            schema = trigger_node.config.get("required_start_input_schema")
            if schema is not None and should_replace_refs:
                blob = self._save_encrypted_blob(
                    user_id,
                    "workflow_required_start_input_schema",
                    schema,
                    vault_key_id=vault_key_id,
                )
                trigger["encrypted_required_start_input_schema_ref"] = blob["ref"]
        elif trigger_type == "webhook" and should_replace_refs:
            blob = self._save_encrypted_blob(
                user_id,
                "workflow_webhook_config",
                trigger_node.config,
                vault_key_id=vault_key_id,
            )
            trigger["encrypted_webhook_config_ref"] = blob["ref"]

        self.repository.save_trigger(trigger)
        if should_replace_refs and existing:
            self._delete_replaced_trigger_config_blobs(existing, trigger)
        workflow_record["next_run_at"] = trigger["next_run_at"]

    def _delete_replaced_trigger_config_blobs(self, previous: dict[str, Any], current: dict[str, Any]) -> None:
        for field in (
            "encrypted_schedule_config_ref",
            "encrypted_event_predicate_ref",
            "encrypted_webhook_config_ref",
            "encrypted_required_start_input_schema_ref",
        ):
            previous_ref = previous.get(field)
            if previous_ref and previous_ref != current.get(field):
                self.repository.delete_encrypted_blob(previous_ref)

    def _delete_workflow_trigger(self, workflow_id: str, owner_hash: str | None, user_id: str | None = None) -> None:
        if owner_hash and hasattr(self.repository, "delete_trigger_for_workflow_owner_hash"):
            trigger = self.repository.delete_trigger_for_workflow_owner_hash(workflow_id, owner_hash)
        elif user_id:
            trigger = self.repository.delete_trigger_for_workflow(workflow_id, user_id)
        else:
            raise RuntimeError("Workflow trigger deletion requires an owner")
        if trigger:
            self._delete_replaced_trigger_config_blobs(trigger, {})

    def _trigger_summary(self, graph: WorkflowGraph) -> str:
        if graph.trigger_node_id is None:
            return "draft"
        trigger = next(node for node in graph.nodes if node.id == graph.trigger_node_id)
        if trigger.type.value == "schedule_trigger":
            schedule = trigger.config.get("schedule") or {}
            schedule_type = schedule.get("type") or "schedule"
            time_value = schedule.get("time")
            if time_value:
                return f"{schedule_type} at {time_value}"
            return str(schedule_type)
        return trigger.type.value

    def _trigger_type_from_record(self, record: dict[str, Any], vault_key_id: str | None) -> str:
        try:
            graph = WorkflowGraph.model_validate(self._load_encrypted_blob(record["encrypted_graph_ref"], vault_key_id))
            return next(node.type.value for node in graph.nodes if node.id == graph.trigger_node_id)
        except Exception:
            return "unknown"

    def _workflow_requires_start_input(self, record: dict[str, Any], vault_key_id: str | None) -> bool:
        try:
            graph = WorkflowGraph.model_validate(self._load_encrypted_blob(record["encrypted_graph_ref"], vault_key_id))
            trigger = next(node for node in graph.nodes if node.id == graph.trigger_node_id)
            schema = trigger.config.get("required_start_input_schema") or {}
            return bool(schema.get("required"))
        except Exception:
            return False
