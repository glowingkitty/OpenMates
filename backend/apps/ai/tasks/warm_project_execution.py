"""Run an admitted Project turn on the owning worker's retained event loop."""

from __future__ import annotations

import asyncio
from typing import Any

from backend.apps.ai.processing.warm_speculation import start_warm_speculation
from backend.apps.ai.tasks.warm_project_prime import take_primed_speculation
from backend.apps.ai.tasks.warm_project_turn import (
    WarmProjectClaim,
    open_verified_project_turn,
)
from backend.core.api.app.services.project_warm_turn_dispatch import WarmProjectTurnDispatch
from backend.core.api.app.services.project_warm_turn_envelope import WarmProjectTurn
from backend.core.api.app.services.project_warm_worker import WarmProjectSession
from backend.shared.providers.e2b_project_sandbox import ProjectDaemonConnections
from backend.shared.python_utils.chat_failure_notifications import notify_chat_failure
from backend.shared.python_utils.chat_recovery_context import active_recovery_output_context
from backend.shared.python_utils.saved_chat_turn_authority import (
    SavedChatDeleted,
    prepare_saved_chat_turn,
)



async def execute_warm_project_turn(
    session: WarmProjectSession, turn: WarmProjectTurn, dispatch: WarmProjectTurnDispatch,
    cache: Any, directus: Any,
) -> bool:
    """Use the common inference pipeline, with terminal cleanup only by its durable winner."""
    from backend.apps.ai.tasks import ask_skill_task as standard

    if not isinstance(session.resources, ProjectDaemonConnections):
        return False
    verified = await open_verified_project_turn(session, turn, dispatch.envelope, cache, directus)
    if verified is None:
        return False
    request, config = verified
    task_id = str(turn.task_id)
    try:
        await prepare_saved_chat_turn(request, directus)
    except SavedChatDeleted:
        return False
    output = standard._required_recovery_output_context(request)
    if output is None:
        return False
    claim = WarmProjectClaim(session, turn, dispatch)
    timing = standard.AICompletionTiming.start()
    # Once the response is published the session takes the next edit while
    # billing, suggestions and cache writes finish as this turn's tail. The tail
    # needs no sandbox call: the daemon connections are a shared pool, safe to
    # use from the next turn's task, and the session is only closed after the
    # last running turn ends.
    timing.on_final_marker = session.release_foreground
    speculation = None
    token = active_recovery_output_context.set(output)
    try:
        with standard.ai_phase_span("turn") as span:
            terminal = "worker_interrupted"
            try:
                async with asyncio.timeout(300), session.resources.activate():
                    # The model call starts now and stays buffered; the pipeline
                    # below takes it only at its own call with identical inputs.
                    speculation = await take_primed_speculation(session, request) or start_warm_speculation(
                        session, request, cache_service=cache, directus_service=directus,
                        is_output=lambda item: isinstance(item, str) and bool(item),
                    )
                    request._warm_speculation = speculation
                    # The next turn's prime predicts its request from this one (worker memory only).
                    session.last_request = request
                    result = await standard._async_process_ai_skill_ask_task(
                        task_id, request, config, completion_timing=timing, direct_project_claim=claim,
                    )
                if not claim.owns_turn:
                    terminal = "duplicate_delivery"
                    return False
                from backend.apps.ai.utils.preprocessing_history import STANDARDIZED_USER_ERROR_MESSAGE

                terminal = standard.classify_terminal_result(result, STANDARDIZED_USER_ERROR_MESSAGE)
                if result.get("interrupted_by_revocation"):
                    await standard._mark_recovery_inference_failed(request, task_id, "user_cancelled")
                if alert_stage := standard.failure_stage(result, STANDARDIZED_USER_ERROR_MESSAGE):
                    await notify_chat_failure(f"{request.chat_id}:{request.message_id}", stage=alert_stage)
            except SavedChatDeleted:
                terminal = "revoked"
            except Exception as exc:
                # The worker boundary must settle errors after the shared claim,
                # while a pre-claim failure leaves the broker outbox available.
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
        if speculation is not None:
            await speculation.close()
    return claim.owns_turn


async def _settle_direct_failure(
    standard: Any, request: Any, config: Any, task_id: str, error: Exception,
) -> str:
    """Settle a direct delivery with the same durable failure and cancellation paths."""
    timeout = isinstance(error, TimeoutError)
    stopped = await standard._was_task_cancelled(request, task_id, after_soft_limit=timeout)
    if stopped:
        category, terminal = "user_cancelled", "revoked"
    elif timeout:
        category, terminal = "soft_time_limit", "soft_limited"
    else:
        category, terminal = "runtime_error", "failed_during_main"
    try:
        await standard._cleanup_on_task_failure(
            task_id=task_id, chat_id=request.chat_id, message_id=request.message_id,
            user_id=request.user_id, user_id_hash=request.user_id_hash, user_vault_key_id=None,
            error_message=category, request_data=request, skill_config_dict=config.model_dump(),
            use_cancelled_status=stopped,
            terminal_failure_code="client_context_unavailable"
            if not stopped and standard._is_client_context_unavailable(error) else None,
        )
        if not stopped:
            await notify_chat_failure(
                f"{request.chat_id}:{request.message_id}",
                stage="inference" if timeout else "finalization",
                category="timeout" if timeout else "unexpected_error",
            )
    finally:
        await standard._mark_recovery_inference_failed(request, task_id, category)
    return terminal
