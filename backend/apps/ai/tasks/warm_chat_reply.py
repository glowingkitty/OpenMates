"""Reuse a worker for saved Personal replies after ordinary durable admission."""

from __future__ import annotations

import asyncio
import hashlib
from typing import TYPE_CHECKING, Any
from uuid import UUID

from pydantic import ValidationError

from backend.core.api.app.services.project_warm_session_directory import WarmChatScope
from backend.shared.python_utils import turn_timeline
from backend.shared.python_utils.chat_failure_notifications import notify_chat_failure
from backend.shared.python_utils.chat_recovery_context import active_recovery_output_context
from backend.shared.python_utils.saved_chat_turn_authority import SavedChatDeleted, prepare_saved_chat_turn

if TYPE_CHECKING:
    from backend.apps.ai.skills.ask_skill import AskSkillRequest
    from backend.core.api.app.services.project_warm_turn_dispatch import WarmProjectTurnDispatch
    from backend.core.api.app.services.project_warm_turn_envelope import WarmProjectTurn
    from backend.core.api.app.services.project_warm_worker import WarmProjectSession


_EXCLUDED = (
    "team_id", "team_id_hash", "is_external", "is_anonymous", "is_incognito", "voice_mode",
    "is_sub_chat", "is_sub_chat_continuation", "is_async_skill_continuation", "is_focus_mode_continuation",
    "is_app_settings_memories_continuation", "is_connected_account_permission_continuation",
    "is_e2b_upload_consent_continuation", "active_project_focus", "active_input_parallel_source",
    "active_input_reply", "user_task_id",
)


def saved_warm_chat_scope(request: AskSkillRequest, *, trace: str | None = None) -> WarmChatScope | None:
    """Only transport ordinary, first-party, durably admitted Personal turns."""
    def mark(reason: str) -> None:
        if trace is not None:
            turn_timeline.mark(f"{trace}_warm_chat_{reason}", turn_id=turn_timeline.request_turn_id(request),
                               user_id=request.user_id)

    if not request.recovery_task_id or not request.recovery_preflight_id:
        mark("missing_durable_identity")
        return None
    if not request.client_context_pending:
        mark("missing_context_binding")
        return None
    excluded = next((field for field in _EXCLUDED if getattr(request, field, None)), None)
    if excluded is not None:
        mark(f"excluded_{excluded.removesuffix('_continuation')}")
        return None
    admission = request.admission_context
    if (not isinstance(admission, dict) or admission.get("context_revision") != "server-admission-v1"
            or admission.get("active_project_id") or admission.get("active_project_activation_id")):
        mark("unconfirmed_personal_scope")
        return None
    try:
        owner_id, chat_id = UUID(request.user_id), UUID(request.chat_id)
    except (AttributeError, ValueError):
        mark("invalid_scope_identity")
        return None
    if owner_id.int == 0 or chat_id.int == 0 or str(owner_id) != request.user_id or str(chat_id) != request.chat_id:
        mark("invalid_scope_identity")
        return None
    mark("scope_ready")
    return WarmChatScope(owner_id, chat_id)


async def execute_warm_chat_reply(
    session: WarmProjectSession, turn: WarmProjectTurn, dispatch: WarmProjectTurnDispatch, cache: Any, directus: Any,
) -> bool:
    """Run one complete, freshly claimed reply with no speculative model call."""
    from backend.apps.ai.skills.ask_skill import AskSkillDefaultConfig, AskSkillRequest
    from backend.apps.ai.tasks import ask_skill_task as standard
    from backend.apps.ai.tasks.warm_project_execution import _settle_direct_failure
    from backend.apps.ai.tasks.warm_project_turn import WarmProjectClaim
    from backend.apps.ai.utils.preprocessing_history import STANDARDIZED_USER_ERROR_MESSAGE

    scope = session.scope
    owner = str(scope.owner_id)
    task_id = str(turn.task_id)
    vault_key = await cache.get_user_vault_key_id(owner)
    if not vault_key:
        return False
    invocation = await dispatch.envelope.load(turn, scope, session.lease, vault_key)
    if invocation is None or set(invocation) != {"request_data_dict", "skill_config_dict"}:
        return False
    try:
        request = AskSkillRequest.model_validate(invocation["request_data_dict"])
        config = AskSkillDefaultConfig.model_validate(invocation["skill_config_dict"])
    except ValidationError:
        return False
    if (saved_warm_chat_scope(request) != scope or request.recovery_task_id != task_id
            or request.recovery_turn_id != str(turn.turn_id)
            or request.user_id_hash != hashlib.sha256(owner.encode()).hexdigest()):
        return False
    try:
        await prepare_saved_chat_turn(request, directus)
    except SavedChatDeleted:
        return False
    output = standard._required_recovery_output_context(request)
    if output is None:
        return False

    claim = WarmProjectClaim(session, turn, dispatch)
    timing = standard.AICompletionTiming.start()
    token = active_recovery_output_context.set(output)
    terminal = "worker_interrupted"
    try:
        with standard.ai_phase_span("turn") as span:
            try:
                async with asyncio.timeout(300):
                    result = await standard._async_process_ai_skill_ask_task(
                        task_id, request, config, completion_timing=timing, direct_chat_claim=claim,
                    )
                if not claim.owns_turn:
                    terminal = "duplicate_delivery"
                    return False
                terminal = standard.classify_terminal_result(result, STANDARDIZED_USER_ERROR_MESSAGE)
                if result.get("interrupted_by_revocation"):
                    await standard._mark_recovery_inference_failed(request, task_id, "user_cancelled")
                if alert_stage := standard.failure_stage(result, STANDARDIZED_USER_ERROR_MESSAGE):
                    await notify_chat_failure(f"{request.chat_id}:{request.message_id}", stage=alert_stage)
            except SavedChatDeleted:
                terminal = "revoked"
            except Exception as exc:
                if standard._was_account_recovery_fenced(exc):
                    terminal = "revoked"
                    return claim.owns_turn
                if claim.owns_turn:
                    terminal = await _settle_direct_failure(standard, request, config, task_id, exc)
                raise
            finally:
                standard.record_ai_completion_timing(
                    span, first_token_ms=timing.first_token_ms, final_marker_ms=timing.final_marker_ms,
                    worker_tail_ms=timing.worker_tail_ms(), terminal_class=terminal,
                )
    finally:
        active_recovery_output_context.reset(token)
    return claim.owns_turn
