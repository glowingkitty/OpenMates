"""
Internal client for durable sub-chat orchestration transactions.

The API and workers authorize first-party chat operations, then this service
delegates root limits and atomic child preparation to Directus. Payloads contain
identifiers and counters only; private prompts, titles, summaries, and keys are
forbidden by the transaction extension and are never logged here.
"""

from __future__ import annotations

import logging
import os
from collections.abc import Mapping
from functools import lru_cache
from typing import Any

from backend.core.api.app.services.data_layer_client import LoopBoundClient, create_client


logger = logging.getLogger(__name__)


@lru_cache(maxsize=1)
def _personal_charge_reader() -> LoopBoundClient | None:
    return create_client("OPENMATES_PERSONAL_CHARGE_READ_BACKEND", "OPENMATES_DATA_PERSONAL_CHARGE_READ_TOKEN")


@lru_cache(maxsize=1)
def _personal_charge_writer() -> LoopBoundClient | None:
    return create_client("OPENMATES_PERSONAL_CHARGE_WRITE_BACKEND", "OPENMATES_DATA_PERSONAL_CHARGE_WRITE_TOKEN")


@lru_cache(maxsize=1)
def _personal_refund_writer() -> LoopBoundClient | None:
    return create_client("OPENMATES_PERSONAL_REFUND_BACKEND", "OPENMATES_DATA_PERSONAL_REFUND_TOKEN")

@lru_cache(maxsize=1)
def _orchestration_backend() -> LoopBoundClient | None:
    return create_client("OPENMATES_SUB_CHAT_ORCHESTRATION_BACKEND", "OPENMATES_DATA_SUB_CHAT_ORCHESTRATION_TOKEN")


# Operations the Rust data layer serves; the rest stay on the Directus extension.
RUST_ORCHESTRATION_OPERATIONS = frozenset({
    "health_check",
    "create_root",
    "approve_root_limits",
    "prepare_batch",
    "claim_child",
    "transition_child",
    "transition_root",
    "claim_parent_continuation",
    "fail_research_verification",
    "mark_parent_continuation_dispatched",
    "get_root_state",
    "reserve_operation",
    "checkpoint_ai_operation",
    "fail_operation",
    "cleanup_expired_reservations",
    "reserve_personal_credits",
    "reserve_team_credits",
    "record_billing_reservation_intent",
    "release_billing_reservation",
    # reconcile_billing_reservations stays on Directus: the extension commits each
    # candidate on its own, the Rust function still runs the whole batch in one transaction.
    "create_or_reuse_pending_settlement",
    "get_pending_settlement",
    "replay_pending_settlement",
    "complete_pending_settlement",
    "transition_pending_settlement_to_manual_review",
    "commit_team_charge",
    "commit_team_credit_add",
})

@lru_cache(maxsize=1)
def _storage_billing_backend() -> LoopBoundClient | None:
    return create_client("OPENMATES_STORAGE_BILLING_BACKEND", "OPENMATES_DATA_STORAGE_BILLING_TOKEN")


# Storage billing operations the Rust data layer serves (personal and Team);
# unit selection (freeze_*_storage_warning_units, list_storage_warning_units)
# and expiry application (apply_*_storage_expiry) stay on the Directus extension.
RUST_STORAGE_BILLING_OPERATIONS = frozenset({
    "freeze_storage_period",
    "list_storage_debt",
    "mark_storage_period_paid",
    "claim_storage_warning",
    "acknowledge_storage_warning",
    "record_storage_delivery_receipt",
    "inspect_storage_expiry",
    "close_storage_billing_for_deleted_account",
    "mark_storage_warning_manual_review",
    "freeze_team_storage_period",
    "list_team_storage_debt",
    "commit_team_storage_charge",
    "claim_team_storage_warning",
    "list_team_storage_recipients",
    "list_team_storage_warning_units",
    "acknowledge_team_storage_warning",
    "record_team_storage_delivery_receipt",
    "mark_team_storage_warning_manual_review",
    "set_team_storage_notice_hold",
    "inspect_team_storage_expiry",
})

ORCHESTRATION_OPERATIONS = {
    "health_check",
    "create_root",
    "approve_root_limits",
    "prepare_batch",
    "claim_child",
    "transition_child",
    "transition_root",
    "claim_parent_continuation",
    "fail_research_verification",
    "mark_parent_continuation_dispatched",
    "get_root_state",
    "reserve_operation",
    "checkpoint_ai_operation",
    "fail_operation",
    "cleanup_expired_reservations",
    "reserve_personal_credits",
    "reserve_team_credits",
    "record_billing_reservation_intent",
    "release_billing_reservation",
    "reconcile_billing_reservations",
    "commit_personal_charge",
    "commit_personal_refund",
    "get_personal_charge",
    "create_or_reuse_pending_settlement",
    "get_pending_settlement",
    "replay_pending_settlement",
    "complete_pending_settlement",
    "transition_pending_settlement_to_manual_review",
    "commit_team_charge",
    "commit_team_credit_add",
    "freeze_storage_period",
    "list_storage_debt",
    "mark_storage_period_paid",
    "claim_storage_warning",
    "acknowledge_storage_warning",
    "record_storage_delivery_receipt",
    "inspect_storage_expiry",
    "close_storage_billing_for_deleted_account",
    "mark_storage_warning_manual_review",
    "freeze_storage_warning_units",
    "list_storage_warning_units",
    "apply_storage_expiry",
    "freeze_team_storage_period",
    "list_team_storage_debt",
    "commit_team_storage_charge",
    "claim_team_storage_warning",
    "list_team_storage_recipients",
    "freeze_team_storage_warning_units",
    "list_team_storage_warning_units",
    "acknowledge_team_storage_warning",
    "record_team_storage_delivery_receipt",
    "mark_team_storage_warning_manual_review",
    "set_team_storage_notice_hold",
    "inspect_team_storage_expiry",
    "apply_team_storage_expiry",
}


class SubChatOrchestrationProtocolError(RuntimeError):
    def __init__(self, status_code: int, code: str, details: dict[str, Any] | None = None) -> None:
        self.status_code = status_code
        self.code = code
        self.details = details or {}
        super().__init__(f"Sub-chat orchestration operation failed: {code}")


class SubChatOrchestrationService:
    def __init__(self, directus_service: Any) -> None:
        self._directus = directus_service

    async def execute(self, operation: str, data: Mapping[str, Any]) -> dict[str, Any]:
        if operation not in ORCHESTRATION_OPERATIONS:
            raise ValueError("Unsupported sub-chat orchestration operation")
        if not isinstance(data, Mapping):
            raise TypeError("Sub-chat orchestration operation data must be a mapping")
        if operation == "get_personal_charge" and (reader := _personal_charge_reader()) is not None:
            response = await reader.post("/internal/v1/personal-charge-receipt", json=dict(data))
        elif operation == "commit_personal_charge" and (writer := _personal_charge_writer()) is not None:
            response = await writer.post("/internal/v1/personal-charge", json=dict(data))
        elif operation == "commit_personal_refund" and (writer := _personal_refund_writer()) is not None:
            response = await writer.post("/internal/v1/personal-refund", json=dict(data))
        elif operation in RUST_ORCHESTRATION_OPERATIONS and (backend := _orchestration_backend()) is not None:
            response = await backend.post(
                "/internal/v1/sub-chat-orchestration", json={"operation": operation, "data": dict(data)}
            )
        elif operation in RUST_STORAGE_BILLING_OPERATIONS and (billing := _storage_billing_backend()) is not None:
            response = await billing.post(
                "/internal/v1/storage-billing", json={"operation": operation, "data": dict(data)}
            )
        else:
            internal_token = os.getenv("INTERNAL_API_SHARED_TOKEN")
            if not internal_token:
                raise RuntimeError("INTERNAL_API_SHARED_TOKEN is required for sub-chat orchestration")
            response = await self._directus._make_api_request(
                "POST",
                f"{self._directus.base_url.rstrip('/')}/sub-chat-orchestration-transaction",
                headers={"X-Internal-Service-Token": internal_token},
                json={"operation": operation, "data": dict(data)},
            )
        try:
            payload = response.json()
        except (TypeError, ValueError) as exc:
            raise RuntimeError("Sub-chat orchestration extension returned malformed JSON") from exc

        if response.status_code != 200:
            error = payload.get("error") if isinstance(payload, dict) else None
            code = error.get("code") if isinstance(error, dict) else None
            safe_code = code if isinstance(code, str) and code else "transaction_failed"
            logger.warning(
                "Sub-chat orchestration rejected: operation=%s code=%s status=%s",
                operation,
                safe_code,
                response.status_code,
            )
            raise SubChatOrchestrationProtocolError(
                response.status_code, safe_code, error if isinstance(error, dict) else None
            )

        result = payload.get("data") if isinstance(payload, dict) else None
        if not isinstance(result, dict):
            raise RuntimeError("Sub-chat orchestration extension returned malformed success data")
        return result
