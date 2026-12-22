"""
Internal client for atomic Workflow runtime transactions.

Workers authorize Workflow operations, then this client delegates claims and
event acceptance to Directus so the database, rather than process memory,
enforces idempotency. Trigger ciphertext is never logged by this boundary.

Spec: docs/specs/workflows-v1/spec.yml
"""

from __future__ import annotations

import logging
import os
from collections.abc import Mapping
from functools import lru_cache
from typing import Any

from backend.core.api.app.services.data_layer_client import LoopBoundClient, create_client


logger = logging.getLogger(__name__)
_RUN_ADMISSION_OPERATIONS = frozenset({"accept_manual_run", "start_accepted_run", "request_run_cancellation"})
_RUNTIME_OPERATIONS = frozenset(
    {
        "list_due_triggers",
        "claim_due_trigger",
        "start_claimed_run",
        "advance_claimed_trigger",
        "accept_event_trigger",
        "reconcile_stale_workflow_state",
    }
)
WORKFLOW_RUNTIME_OPERATIONS = frozenset(
    {
        "list_due_triggers",
        "claim_due_trigger",
        "accept_manual_run",
        "start_accepted_run",
        "request_run_cancellation",
        "start_claimed_run",
        "advance_claimed_trigger",
        "accept_event_trigger",
        "reconcile_stale_workflow_state",
    }
)


@lru_cache(maxsize=1)
def _run_admission_writer() -> LoopBoundClient | None:
    return create_client("OPENMATES_WORKFLOW_RUN_ADMISSION_BACKEND", "OPENMATES_DATA_WORKFLOW_RUN_ADMISSION_TOKEN")


@lru_cache(maxsize=1)
def _runtime_writer() -> LoopBoundClient | None:
    return create_client("OPENMATES_WORKFLOW_RUNTIME_BACKEND", "OPENMATES_DATA_WORKFLOW_RUNTIME_TOKEN")


class WorkflowRuntimeProtocolError(RuntimeError):
    """Typed rejection returned by the atomic Workflow Directus endpoint."""

    def __init__(self, status_code: int, code: str) -> None:
        self.status_code = status_code
        self.code = code
        super().__init__(f"Workflow runtime operation failed: {code}")


class WorkflowRuntimeService:
    """Delegates durable Workflow claims and receipts to Directus."""

    def __init__(self, directus_service: Any) -> None:
        self._directus = directus_service

    async def execute(self, operation: str, data: Mapping[str, Any]) -> dict[str, Any]:
        if operation not in WORKFLOW_RUNTIME_OPERATIONS:
            raise ValueError("Unsupported workflow runtime operation")
        if not isinstance(data, Mapping):
            raise TypeError("Workflow runtime operation data must be a mapping")

        body = {"protocol_version": 1, **dict(data)}
        if operation in _RUN_ADMISSION_OPERATIONS and (writer := _run_admission_writer()) is not None:
            response = await writer.post(f"/internal/v1/workflow-run-admission/{operation}", json=body)
        elif operation in _RUNTIME_OPERATIONS and (runtime_writer := _runtime_writer()) is not None:
            response = await runtime_writer.post(f"/internal/v1/workflow-runtime/{operation}", json=body)
        else:
            internal_token = os.getenv("INTERNAL_API_SHARED_TOKEN")
            if not internal_token:
                raise RuntimeError("INTERNAL_API_SHARED_TOKEN is required for workflow runtime transactions")
            response = await self._directus._make_api_request(
                "POST",
                f"{self._directus.base_url.rstrip('/')}/workflow-runtime-transaction",
                headers={"X-Internal-Service-Token": internal_token},
                json={"operation": operation, "data": body},
            )
        try:
            payload = response.json()
        except (TypeError, ValueError) as exc:
            raise RuntimeError("Workflow runtime extension returned malformed JSON") from exc

        if response.status_code != 200:
            error = payload.get("error") if isinstance(payload, dict) else None
            code = error.get("code") if isinstance(error, dict) else None
            safe_code = code if isinstance(code, str) and code else "transaction_failed"
            logger.warning(
                "Workflow runtime transaction rejected: operation=%s code=%s status=%s",
                operation,
                safe_code,
                response.status_code,
            )
            raise WorkflowRuntimeProtocolError(response.status_code, safe_code)

        result = payload.get("data") if isinstance(payload, dict) else None
        if not isinstance(result, dict):
            raise RuntimeError("Workflow runtime extension returned malformed success data")
        return result
