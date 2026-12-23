# backend/core/api/app/routes/handlers/websocket_handlers/focus_mode_rejected_handler.py
#
# Handles WebSocket requests to reject a focus mode during the countdown.
# 
# When the user clicks the focus mode embed or presses ESC during the 4-second
# countdown, the client sends a "focus_mode_rejected" message. This handler:
#   1. Atomically gets and deletes the pending focus activation context (GETDEL)
#   2. If context exists (auto-confirm hasn't fired yet):
#      - Fires a new Celery task WITHOUT focus prompt (plain continuation)
#   3. If context is None (auto-confirm already ran):
#      - Falls back to deactivating the already-active focus mode
#   4. Sends acknowledgment to client
#
# System messages for rejection are persisted by the client via chat_system_message_added.

import logging
import os
from typing import Any, Dict, Optional

import yaml
from fastapi import WebSocket

from backend.core.api.app.routes.connection_manager import ConnectionManager
from backend.core.api.app.services.cache import CacheService
from backend.core.api.app.services.directus import DirectusService
from backend.core.api.app.utils.encryption import EncryptionService

from backend.shared.python_utils.voice_call_admission import resumed_voice_delivery

logger = logging.getLogger(__name__)


def _load_ask_skill_config_from_app_yml() -> Dict[str, Any]:
    """
    Load the 'ask' skill's configuration from the AI app's app.yml.
    
    Returns:
        Dictionary containing the skill_config for the 'ask' skill, or empty dict on failure.
    """
    # This handler is at: backend/core/api/app/routes/handlers/websocket_handlers/
    # AI app.yml is at: backend/apps/ai/app.yml
    # Path: websocket_handlers(1) → handlers(2) → routes(3) → app(4) → api(5) → core(6) → backend(7)
    current_file_dir = os.path.dirname(os.path.abspath(__file__))
    backend_dir = os.path.dirname(os.path.dirname(os.path.dirname(
        os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(current_file_dir)))))))
    app_yml_path = os.path.join(backend_dir, "apps", "ai", "app.yml")
    
    if not os.path.exists(app_yml_path):
        logger.error(f"[FOCUS_MODE] AI app.yml not found at {app_yml_path}")
        return {}
    
    try:
        with open(app_yml_path, 'r', encoding='utf-8') as f:
            app_config = yaml.safe_load(f)
        
        if not app_config:
            return {}
        
        skills = app_config.get("skills", [])
        for skill in skills:
            if skill.get("id", "").strip() == "ask":
                return skill.get("skill_config", {})
        
        return {}
    except Exception as e:
        logger.error(f"[FOCUS_MODE] Error loading skill config: {e}", exc_info=True)
        return {}


async def _trigger_continuation_without_focus(
    cache_service: CacheService,
    directus_service: DirectusService,
    encryption_service: EncryptionService,
    pending_context: Dict[str, Any],
    log_prefix: str,
) -> None:
    """
    Fire a new ask_skill Celery task that continues processing WITHOUT focus mode.
    
    This is the rejection path: the user rejected focus mode during the countdown,
    so we re-process the message without injecting focus instructions.
    
    Args:
        cache_service: CacheService instance
        directus_service: DirectusService instance
        encryption_service: EncryptionService instance
        pending_context: The consumed pending activation context
        log_prefix: Log prefix for consistent logging
    """
    from backend.shared.python_utils.focus_continuation_history import (
        FocusContinuationHistoryError, current_focus_source_turn, publish_current_focus_continuation_failure,
        rebuild_focus_continuation_history, resolve_continuation_embed_references, source_user_message_id,
    )
    from backend.shared.python_utils.recent_work_summary_client import restore_private_context_payload
    pending_context = await restore_private_context_payload(pending_context)
    chat_id = pending_context.get("chat_id")
    user_id = pending_context.get("user_id")
    user_id_hash = pending_context.get("user_id_hash", "")
    try:
        message_id = source_user_message_id(pending_context)
    except FocusContinuationHistoryError:
        logger.warning(f"{log_prefix} Pending Focus source turn is missing")
        return
    mate_id = pending_context.get("mate_id")
    chat_has_title = pending_context.get("chat_has_title", False)
    is_incognito = pending_context.get("is_incognito", False)
    original_task_id = pending_context.get("task_id", "unknown")
    
    logger.info(f"{log_prefix} Triggering continuation without focus mode (original task: {original_task_id})")
    
    # Get user's vault key for decryption
    user_vault_key_id = await cache_service.get_user_vault_key_id(user_id)
    if not user_vault_key_id:
        try:
            user_profile_result = await directus_service.get_user_profile(user_id)
            if user_profile_result and user_profile_result[0]:
                user_vault_key_id = user_profile_result[1].get("vault_key_id")
        except Exception as e:
            logger.error(f"{log_prefix} Error fetching user profile: {e}", exc_info=True)
    
    if not user_vault_key_id:
        logger.error(f"{log_prefix} Cannot decrypt messages without vault_key_id")
        await publish_current_focus_continuation_failure(cache_service, pending_context)
        return
    try:
        message_history = await rebuild_focus_continuation_history(
            cache_service=cache_service, encryption_service=encryption_service,
            pending_context=pending_context, user_vault_key_id=user_vault_key_id,
        )
    except FocusContinuationHistoryError as exc:
        logger.warning(f"{log_prefix} Focus rejection history unavailable: {exc.code}")
        await publish_current_focus_continuation_failure(cache_service, pending_context)
        return
    from backend.core.api.app.services.embed_service import EmbedService
    embed_file_path_index = await resolve_continuation_embed_references(
        message_history,
        embed_service=EmbedService(cache_service=cache_service, directus_service=directus_service,
                                   encryption_service=encryption_service),
        user_vault_key_id=user_vault_key_id, log_prefix=log_prefix,
    )
    
    logger.info(f"{log_prefix} Retrieved and decrypted {len(message_history)} messages")
    
    # Fire a new ask_skill Celery task WITHOUT focus mode
    try:
        from backend.apps.ai.tasks.ask_skill_task import process_ai_skill_ask_task
        
        skill_config_dict = _load_ask_skill_config_from_app_yml()
        
        if not skill_config_dict or "default_llms" not in skill_config_dict:
            logger.error(f"{log_prefix} Failed to load ask skill config — continuation may fail")
        
        request_data_dict = {
            "chat_id": chat_id,
            "message_id": message_id,
            "user_id": user_id,
            "user_id_hash": user_id_hash,
            "message_history": message_history,
            "embed_file_path_index": embed_file_path_index or None,
            "preprocessing_resume_ref": pending_context.get("preprocessing_resume_ref"),
            "chat_has_title": chat_has_title,
            "is_incognito": is_incognito,
            "mate_id": mate_id,
            "agentic_context_ref": pending_context.get("agentic_context_ref"),
            "agentic_context_request_id": pending_context.get("agentic_context_request_id"),
            "agentic_context_turn_id": pending_context.get("agentic_context_turn_id"),
            "active_focus_id": None,  # Explicitly NO focus mode
            **{key: pending_context.get(key, []) for key in (
                "accepted_plan_context", "project_focus_catalog", "custom_rule_documents", "memory_catalog",
                "project_context_documents", "related_task_candidates", "project_focus_candidates",
            )},
            "recovery_inference_task_id": pending_context.get("recovery_inference_task_id"),
            "recovery_preflight_id": pending_context.get("recovery_preflight_id"),
            "recovery_turn_id": pending_context.get("recovery_turn_id"),
            "recovery_public_key": pending_context.get("recovery_public_key"),
            "chat_key_version": pending_context.get("chat_key_version"),
            "parent_id": pending_context.get("parent_id"),
            "is_sub_chat": bool(pending_context.get("is_sub_chat")),
            "orchestration_id": pending_context.get("orchestration_id"),
            "root_chat_id": pending_context.get("root_chat_id"),
            "root_turn_id": pending_context.get("root_turn_id"),
            "sub_chat_depth": pending_context.get("sub_chat_depth", 0),
            "orchestration_dispatch_token": pending_context.get("orchestration_dispatch_token"),
            "orchestration_descendant_limit": pending_context.get("orchestration_descendant_limit", 3),
            "orchestration_credit_limit": pending_context.get("orchestration_credit_limit", 2_000),
            "orchestration_approved": bool(pending_context.get("orchestration_approved")),
            "budget_limit": pending_context.get("budget_limit"),
            "budget_spent": pending_context.get("budget_spent", 0),
            "team_id": pending_context.get("team_id"),
            "team_id_hash": pending_context.get("team_id_hash"),
            "team_workspace_type": pending_context.get("team_workspace_type", "chat"),
            "team_object_id_hash": pending_context.get("team_object_id_hash"),
            "client_capabilities": list(pending_context.get("client_capabilities") or []),
            # Signal that this is a continuation after focus mode rejection
            "is_focus_mode_continuation": True,
            # Continuation creates its own assistant message. Client merges for display when previous was focus activation.
            # A call turn stays spoken; an ended call continues as a text turn.
            **await resumed_voice_delivery(cache_service, pending_context, user_id=user_id, chat_id=chat_id),
        }
        
        from backend.shared.python_utils.recent_work_summary_client import seal_private_context_payload
        request_data_dict = await seal_private_context_payload(request_data_dict, request_id=pending_context.get("embed_id", ""))
        if not await current_focus_source_turn(cache_service, pending_context):
            logger.info(f"{log_prefix} Focus source turn changed before continuation dispatch")
            return
        from backend.shared.python_utils.focus_continuation_history import prepare_focus_continuation_authority
        child_task_id = await prepare_focus_continuation_authority(cache_service, pending_context, request_data_dict)
        task = process_ai_skill_ask_task.apply_async(
            task_id=child_task_id,
            kwargs={
                "request_data_dict": request_data_dict,
                "skill_config_dict": skill_config_dict,
            },
            queue="app_ai",
            exchange="app_ai",
            routing_key="app_ai"
        )
        
        logger.info(f"{log_prefix} Fired continuation task {task.id} WITHOUT focus mode")
    except Exception as e:
        logger.error(f"{log_prefix} Failed to fire continuation task: {e}", exc_info=True)
        await publish_current_focus_continuation_failure(cache_service, pending_context)


async def handle_focus_mode_rejected(
    websocket: WebSocket,
    manager: ConnectionManager,
    user_id: str,
    device_fingerprint_hash: str,
    payload: Dict[str, Any],
    cache_service: Optional[CacheService] = None,
    directus_service: Optional[DirectusService] = None,
    encryption_service: Optional[EncryptionService] = None,
    user_otel_attrs: dict = None,):
    """
    Handle user rejection of focus mode during the countdown.

    Atomically consumes the pending activation context. If it exists,
    fires a continuation task without focus mode. If it's already been
    consumed by the auto-confirm task, falls back to the standard
    deactivation path.

    Payload:
    {
        "chat_id": "uuid-of-the-chat",
        "focus_id": "jobs-career_insights"
    }
    """
    _otel_span, _otel_token = None, None
    try:
        from backend.shared.python_utils.tracing.ws_span_helper import start_ws_handler_span
        _otel_span, _otel_token = start_ws_handler_span("focus_mode_rejected", user_id, payload, user_otel_attrs)
    except Exception:
        pass
    try:
        chat_id = payload.get("chat_id")
        focus_id = payload.get("focus_id", "unknown")
        log_prefix = f"[FocusModeRejected][User: {user_id[:6]}][Device: {device_fingerprint_hash[:6]}]"

        if not chat_id:
            logger.warning(f"{log_prefix} 'chat_id' not provided in focus_mode_rejected payload")
            await manager.send_personal_message(
                message={
                    "type": "error",
                    "payload": {
                        "message": "chat_id is required to reject focus mode.",
                        "details": "missing_chat_id"
                    }
                },
                user_id=user_id,
                device_fingerprint_hash=device_fingerprint_hash
            )
            return

        logger.info(f"{log_prefix} User rejected focus mode '{focus_id}' for chat {chat_id}")

        try:
            if not cache_service:
                cache_service = CacheService()
            if not directus_service:
                directus_service = DirectusService()
                from backend.core.api.app.services.directus import items_gateway_routing
                await items_gateway_routing.prefetch_legacy_credentials(directus_service)
            if not encryption_service:
                encryption_service = EncryptionService()

            # Atomically get and delete the pending context
            # If auto-confirm already consumed it, this returns None
            pending_context = await cache_service.get_and_delete_pending_focus_activation(
                chat_id, user_id=user_id, focus_id=focus_id,
                embed_id=payload.get("embed_id"),
            )

            if pending_context:
                # Happy path: we got the context before auto-confirm
                # Fire a continuation task WITHOUT focus mode
                logger.info(f"{log_prefix} Consumed pending context — firing continuation without focus mode")
                await _trigger_continuation_without_focus(
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    pending_context=pending_context,
                    log_prefix=log_prefix,
                )
            else:
                if await cache_service.peek_pending_focus_activation(chat_id):
                    # A different live proposal still exists. This rejection did
                    # not match its identity, so it must not change current state.
                    return
                from backend.core.api.app.services.project_write_authorization_service import ProjectWriteAuthorizationService
                specialist_key = ProjectWriteAuthorizationService._specialist_key(user_id, chat_id)
                specialist = await cache_service.get(specialist_key)
                if isinstance(specialist, dict):
                    if specialist.get("focus_id") != focus_id or payload.get("embed_id") and specialist.get("request_id") != payload["embed_id"]:
                        return
                    await cache_service.delete(specialist_key)
                # Auto-confirm already consumed it — focus mode is already active
                # Fall back to the standard deactivation path
                logger.info(f"{log_prefix} Pending context already consumed — falling back to deactivation")
            
                # Clear focus mode from cache
                await cache_service.update_chat_active_focus_id(
                    user_id=user_id,
                    chat_id=chat_id,
                    encrypted_focus_id=None
                )
            
                # Clear in Directus via Celery task
                try:
                    from backend.core.api.app.tasks.celery_config import app as celery_app_instance
                    celery_app_instance.send_task(
                        'app.tasks.persistence_tasks.persist_chat_active_focus_id',
                        kwargs={
                            "chat_id": chat_id,
                            "encrypted_active_focus_id": None
                        },
                        queue='persistence'
                    )
                except Exception as celery_error:
                    logger.error(f"{log_prefix} Error dispatching deactivation task: {celery_error}", exc_info=True)

            # Acknowledge the rejection to the client
            await manager.send_personal_message(
                message={
                    "type": "focus_mode_rejected_ack",
                    "payload": {
                        "chat_id": chat_id,
                        "focus_id": focus_id,
                        "status": "rejected",
                        # Let the client know if we caught it before auto-confirm
                        "caught_before_activation": pending_context is not None,
                    }
                },
                user_id=user_id,
                device_fingerprint_hash=device_fingerprint_hash
            )

        except Exception as e:
            logger.error(f"{log_prefix} Error handling focus mode rejection: {e}", exc_info=True)
            await manager.send_personal_message(
                message={
                    "type": "error",
                    "payload": {
                        "message": "Failed to reject focus mode.",
                        "details": str(e)
                    }
                },
                user_id=user_id,
                device_fingerprint_hash=device_fingerprint_hash
            )

    finally:
        if _otel_span is not None:
            try:
                from backend.shared.python_utils.tracing.ws_span_helper import end_ws_handler_span as _end_span
                _end_span(_otel_span, _otel_token)
            except Exception:
                pass
