import logging
import hashlib
import json
import asyncio # Added asyncio
from functools import partial
import time
import uuid
import os
from typing import Any, Callable, Optional
from fastapi import APIRouter, WebSocket, WebSocketDisconnect, Depends, status, FastAPI, HTTPException
from starlette.websockets import WebSocketState
from backend.core.api.app.utils.websocket_lifecycle import (
    SessionAuthorityCloseCategory, log_session_authority_close, receive_json_or_disconnect,
)
# Import necessary services and utilities
from backend.core.api.app.services.live_items import LIVE_ITEM_MESSAGE_TYPES
from backend.core.api.app.services.cache import CacheService
from backend.core.api.app.services.cache_user_mixin import canonical_session_user_id
from backend.core.api.app.services.chat_unread_counter import UNREAD_COUNT_UPDATED_EVENT
from backend.core.api.app.services.pair_session_deadline import get_pair_deadline_hash
from backend.core.api.app.services.session_security_state import get_session_lineage_state
from backend.core.api.app.services.storage_archive_client_compatibility import (
    REQUIRED_CAPABILITY, archive_phase_active, declares_archive_capability, invalidate_runtime_proof,
)

from backend.core.api.app.services.directus import DirectusService
from backend.core.api.app.services.directus.user.device_management import _normalize_device_list
from backend.core.api.app.services.directus.team_methods import TeamPermissionError
from backend.core.api.app.services.chat_recovery_cutover import ChatRecoveryCutoverController
from backend.core.api.app.services.personal_send_context_snapshot import fresh_personal_project_candidates
from backend.core.api.app.services.personal_privacy_snapshot import (
    PersonalPrivacySocketState, PersonalPrivacyReceiptCapacityError,
    privacy_v2_request, read_personal_privacy_snapshot,
)
from backend.core.api.app.services.notification_event_service import NotificationEventService
from backend.shared.python_utils import turn_timeline
from backend.shared.python_utils.independent_chat_reply import (
    PARALLEL_CHAT_TURNS_CAPABILITY, supports_parallel_chat_turns,
)
from backend.core.api.app.utils.encryption import EncryptionService
from .connection_manager import (
    ConnectionManager,
    manager,
    permits_canonical_embed_write,
    refresh_volatile_ai_live_session,
    register_volatile_ai_live_session,
    revoke_volatile_ai_live_session,
    should_rediscover_recovery_on_lifecycle,
)
from .auth_ws import get_current_user_ws
from .auth_routes.auth_common import session_country_changed
from .auth_routes.auth_session import _load_fresh_personal_memories
from .handlers.websocket_handlers.title_update_handler import handle_update_title
from .handlers.websocket_handlers.draft_update_handler import handle_update_draft
from .handlers.websocket_handlers.message_received_handler import handle_message_received
from .handlers.websocket_handlers.revise_queued_message_handler import handle_revise_queued_message
from .handlers.websocket_handlers.active_chat_handler import (
    AI_STREAM_SNAPSHOT_TTL_SECONDS,
    ai_stream_snapshot_cache_key,
    handle_set_active_chat,
)
from .handlers.websocket_handlers.delete_chat_handler import handle_delete_chat, handle_delete_empty_call_chat
from .handlers.websocket_handlers.delete_message_handler import handle_delete_message
from .handlers.websocket_handlers.replace_withdrawn_message_handler import handle_replace_withdrawn_message
from .handlers.websocket_handlers.message_highlight_handlers import (
    handle_add_message_highlight,
    handle_update_message_highlight,
    handle_remove_message_highlight,
)
from .handlers.websocket_handlers.code_run_output_handlers import (
    handle_upsert_code_run_output,
    handle_request_code_run_output,
)
from .handlers.websocket_handlers.notebook_run_output_handlers import (
    handle_upsert_notebook_run_output,
    handle_request_notebook_run_output,
)
from .handlers.websocket_handlers.offline_sync_handler import handle_sync_offline_changes
from .handlers.websocket_handlers.get_chat_messages_handler import handle_get_chat_messages
from .handlers.websocket_handlers.delete_draft_handler import handle_delete_draft
from .handlers.websocket_handlers.delete_draft_embed_handler import handle_delete_draft_embed
from .handlers.websocket_handlers.cancel_pdf_processing_handler import handle_cancel_pdf_processing # Handler for cancelling in-progress PDF OCR tasks
from .handlers.websocket_handlers.chat_content_batch_handler import handle_chat_content_batch # New handler
from .handlers.websocket_handlers.cancel_ai_task_handler import handle_cancel_ai_task # New handler for cancelling AI tasks
from .handlers.websocket_handlers.cancel_skill_handler import handle_cancel_skill # Handler for cancelling individual skill executions
from .handlers.websocket_handlers.focus_mode_deactivate_handler import handle_focus_mode_deactivate # Handler for focus mode deactivation
from .handlers.websocket_handlers.focus_mode_rejected_handler import handle_focus_mode_rejected # Handler for focus mode rejection during countdown
from .handlers.websocket_handlers.project_focus_decision_handler import handle_project_focus_decision
from .handlers.websocket_handlers.project_focus_catalog_handler import handle_project_focus_catalog_result
from .handlers.websocket_handlers.project_create_result_handler import handle_project_create_result
from backend.core.api.app.services.project_create_request_service import outbound_create_event
from backend.core.api.app.services.plan_create_request_service import (
    PLAN_CREATE_EVENT, PLAN_CREATE_RESULT_MESSAGE, handle_plan_create_result, outbound_plan_create_event,
)
from .handlers.websocket_handlers.workflow_metadata_warmup_handler import (
    accept_workflow_warmup_request, warm_workflow_metadata,
)

from .handlers.websocket_handlers.sub_chat_confirmation_handler import handle_sub_chat_confirmation # Handler for large sub-chat batch approval
from .handlers.websocket_handlers.sub_chat_stop_handler import handle_sub_chat_stop # Handler for stopping sequential sub-chat queues
from .handlers.websocket_handlers.ai_response_completed_handler import handle_ai_response_completed # Handler for completed AI responses
from .handlers.websocket_handlers.call_message_completed_handler import (
    handle_call_message_completed, relay_local_agent_message,
)
from .handlers.websocket_handlers.encrypted_chat_metadata_handler import (
    handle_encrypted_chat_metadata, handle_voice_call_chat_prepare,
)
from .handlers.websocket_handlers.chat_turn_preflight_handler import handle_chat_turn_preflight
from .handlers.websocket_handlers.chat_turn_admit_handler import ContextAdmissionLane, handle_chat_turn_admit
from .handlers.websocket_handlers.assistant_speech_handler import handle_assistant_speech_event
from .handlers.websocket_handlers.chat_metadata_recovery_handlers import (
    handle_metadata_recovery, send_available_metadata_jobs, filter_generated_metadata_storage,
)
from .handlers.websocket_handlers.chat_recovery_job_handlers import (
    begin_initial_recovery_discovery,
    _bound_recovery_inventory_manager,
    handle_recovery_job_claim,
    handle_recovery_job_persist,
    handle_recovery_job_renew,
    handle_recovery_output_get,
    handle_recovery_output_status,
    handle_recovery_output_persist_message,
    handle_recovery_output_persist_summary,
    handle_recovery_output_ack_checkpoint,
    handle_recovery_output_ack_embed,
    send_available_recovery_jobs,
    send_available_recovery_outputs,
)
from .handlers.websocket_handlers.workflow_chat_delivery_handlers import (
    handle_workflow_chat_delivery_ack,
    handle_workflow_chat_delivery_claim,
    handle_workflow_chat_delivery_persist,
    send_available_workflow_chat_deliveries,
)
from .handlers.websocket_handlers.chat_orchestration_job_handlers import (
    handle_chat_orchestration_job_claim,
    handle_chat_orchestration_job_result,
    handle_orchestrator_message,
    handle_orchestrator_call_news,
    handle_orchestrator_route,
    offer_job_to_devices,
    send_pending_chat_orchestration_jobs,
)
from .handlers.websocket_handlers.memory_write_job_handlers import (
    handle_memory_write_job_claim,
    handle_memory_write_job_result,
)
from .handlers.websocket_handlers.task_update_job_handlers import (
    handle_task_update_job_claim,
    handle_task_update_job_event_confirmed,
    handle_task_update_job_persist,
    send_available_task_update_jobs,
)
from .handlers.websocket_handlers.post_processing_metadata_handler import handle_post_processing_metadata # Handler for post-processing metadata sync
from .handlers.websocket_handlers.suggested_followup_metadata_handler import handle_suggested_followup_metadata
from .handlers.websocket_handlers.phased_sync_handler import handle_phased_sync_request, handle_sync_status_request # Handlers for phased sync
from .handlers.websocket_handlers.app_settings_memories_confirmed_handler import handle_app_settings_memories_confirmed # Handler for app settings/memories confirmations
from .handlers.websocket_handlers.connected_account_permission_confirmed_handler import handle_connected_account_permission_confirmed
from .handlers.websocket_handlers.e2b_upload_consent_answer_handler import handle_e2b_upload_consent_answer
from .handlers.websocket_handlers.project_sandbox_key_grant_handler import handle_project_sandbox_key_answer
from .handlers.websocket_handlers.store_app_settings_memories_handler import handle_store_app_settings_memories_entry # Handler for storing app settings/memories entries to Directus
from .handlers.websocket_handlers.delete_app_settings_memories_handler import handle_delete_app_settings_memories_entry # Handler for deleting app settings/memories entries with cross-device sync
from .handlers.websocket_handlers.store_embed_handler import handle_store_embed # Handler for storing encrypted embeds
from .handlers.websocket_handlers.store_embed_keys_handler import handle_store_embed_keys # Handler for storing embed key wrappers
from .handlers.websocket_handlers.store_embed_diff_handler import handle_store_embed_diff # Handler for storing encrypted embed diff rows
from .handlers.websocket_handlers.commit_embed_revision_handler import handle_commit_embed_revision
from .handlers.websocket_handlers.slides_present_state_handler import handle_slides_present_state
from .handlers.websocket_handlers.commit_chat_diagram_revision_handler import handle_commit_chat_diagram_revision
from .handlers.websocket_handlers.delete_new_chat_suggestion_handler import handle_delete_new_chat_suggestion # Handler for deleting new chat suggestions
from .handlers.websocket_handlers.system_message_handler import handle_chat_system_message_added # Handler for system messages (app settings/memories response, etc.)
from backend.core.api.app.services.chat_email_notification_service import enqueue_chat_email
from backend.core.api.app.services.notification_presence import (
    classify_lifecycle_client, clear_presence, mark_message_viewed, refresh_legacy_apple_presence_on_message,
    report_presence,
)
from backend.core.api.app.routes.handlers.websocket_handlers.notification_preview_handler import (
    handle_team_notification_preview_capabilities, handle_team_notification_preview_stage,
)
from backend.core.api.app.routes.handlers.websocket_handlers.notification_read_receipt_handler import handle_notification_read_receipt
from backend.core.api.app.routes.handlers.websocket_handlers.frame_read_ahead import FrameReadAhead
from .handlers.websocket_handlers.email_notification_settings_handler import (
    handle_email_notification_settings, handle_email_notification_settings_get,
)
from backend.core.api.app.services.chat_sync_feed_service import (
    STARTUP_OPENED_CAPABILITY,
    socket_uses_opened_startup,
)
from .handlers.websocket_handlers.load_more_chats_handler import handle_load_more_chats # Handler for loading additional older chats on demand
from .handlers.websocket_handlers.sync_metadata_chats_handler import handle_sync_metadata_chats # Handler for syncing metadata-only chats 101–1000
from .handlers.websocket_handlers.inspiration_viewed_handler import handle_inspiration_viewed # Handler for daily inspiration view tracking
from .handlers.websocket_handlers.inspiration_received_handler import handle_inspiration_received  # ACK handler for pending inspiration delivery
from .handlers.websocket_handlers.sync_inspiration_chat_handler import handle_sync_inspiration_chat  # Handler for syncing inspiration-created chats across devices
from .handlers.websocket_handlers.project_remote_access_handlers import (
    handle_project_remote_access_complete,
    handle_project_remote_access_disconnect,
    handle_project_remote_access_heartbeat,
    handle_project_remote_access_register,
)
from .handlers.websocket_handlers.project_file_operation_handlers import (
    handle_project_file_operation_claim,
    handle_project_file_operation_reject,
    handle_project_file_operation_result,
    send_available_project_file_operations,
)
from .handlers.websocket_handlers.remote_command_handlers import (
    handle_remote_command_claim,
    handle_remote_command_discover,
    handle_remote_command_event,
    handle_remote_command_prepare,
    handle_remote_command_recover,
    handle_remote_command_reject,
    handle_remote_command_revalidate,
    handle_remote_command_source_completion,
    handle_remote_command_stop,
)
from .handlers.websocket_handlers.remote_command_origin_completion_handler import (
    handle_remote_command_origin_completion,
)
from .handlers.websocket_handlers.update_chat_pinned_handler import handle_update_chat_pinned  # Handler for pin/unpin chat (cross-device sync)
from .handlers.websocket_handlers.key_received_handler import handle_key_received  # Handler for key delivery acknowledgment (SYNC-01)
from .handlers.websocket_handlers.chat_compression_checkpoint_handler import (
    handle_get_compressed_chat_old_messages,
    handle_store_chat_compression_checkpoint,
)
from .handlers.websocket_handlers.chat_model_preference_handler import handle_chat_model_preference
from .handlers.websocket_handlers.background_metadata_lane import BackgroundMetadataLane, carries_recovery_bundle
from .handlers.websocket_handlers.chat_model_preference_lane import ChatModelPreferenceLane
from backend.core.api.app.services.chat_timeline import MAX_WAITING_CARDS, answer_timeline_card

logger = logging.getLogger(__name__)
# Frames that hold the serial receive loop at least this long are logged.
SLOW_FRAME_LOG_MS = 150.0
_workflow_metadata_warmup_tasks: set[asyncio.Task] = set()


def _one_frame_send_keeps_draft(websocket: WebSocket) -> bool:
    """Whether browsers may send a turn that keeps the composer draft in one frame."""
    config = getattr(websocket.app.state, "config_manager", None)
    flags = (config.get_backend_config().get("feature_flags") or {}) if config else {}
    return flags.get("one_frame_send_keeps_draft") is True


async def _send_initial_server_capabilities(
    websocket: WebSocket,
    manager: ConnectionManager,
    inventory_request_id: str | None = None,
    *,
    supports_opened_startup: bool = False,
    keeps_draft: bool = False,
) -> bool:
    """Send the startup frame, releasing registration if startup cannot continue."""
    sent = False
    reason = "Initial capability send failed"
    try:
        payload = {"capabilities": [
            "chat_turn_admit_v1", "chat_turn_context_v1", "chat_turn_context_failure_v1",
            "chat_turn_context_selection_details_v2", "suggested_followup_message_v1",
            "personal_memory_snapshot_v1", "personal_send_context_snapshot_v1", "personal_send_context_snapshot_v2",
            "personal_project_routing_directory_v1", "personal_privacy_only_snapshot_v1",
            "chat_turn_project_activation_v1", "chat_turn_admit_inline_context_v1",
            "chat_turn_admit_inline_unfocused_v1",
        ]}
        if keeps_draft:
            payload["capabilities"].append("chat_turn_admit_keeps_draft_v1")
        if supports_opened_startup and socket_uses_opened_startup(websocket, None):
            payload["capabilities"].append(STARTUP_OPENED_CAPABILITY)
        if inventory_request_id is not None:
            payload["inventory_request_id"] = inventory_request_id
        await websocket.send_json({"type": "server_capabilities", "payload": payload})
        sent = True
        return True
    except WebSocketDisconnect as exc:
        reason = f"Client closed during startup - Code: {exc.code}"
        logger.debug("WebSocket closed during initial capability send (code=%s)", exc.code)
        return False
    finally:
        if not sent:
            # No presence, discovery, or watcher tasks exist at this boundary.
            # disconnect revokes this socket's nonce and preserves the ordinary
            # metadata grace period, including a replacement socket's identity.
            try:
                try:
                    manager.disconnect(websocket, reason=reason)
                finally:
                    manager.mark_volatile_session_unavailable(websocket)
            except Exception:
                # Preserve a genuine send exception/cancellation while making
                # an independent cleanup failure visible to operators.
                logger.error("Could not clean up failed WebSocket startup", exc_info=True)


router = APIRouter(
    prefix="/v1/ws",
    tags=["websockets"],
)

_PERSONAL_SNAPSHOT_RATE_SCRIPT = """
local session_count = redis.call('INCR', KEYS[1])
if session_count == 1 then redis.call('EXPIRE', KEYS[1], 60) end
local user_count = redis.call('INCR', KEYS[2])
if user_count == 1 then redis.call('EXPIRE', KEYS[2], 60) end
if session_count > 30 or user_count > 60 then return 0 end
return 1
"""


async def _personal_snapshot_rate_admission(cache_service: CacheService, auth_data: dict) -> str:
    """Atomically bound reconnects across workers before any Directus reads."""
    user_id = auth_data.get("user_id")
    session_hash = auth_data.get("session_hash")
    if (not isinstance(user_id, str) or not user_id
            or not isinstance(session_hash, str) or len(session_hash) != 64
            or any(character not in "0123456789abcdef" for character in session_hash)):
        return "unavailable"
    try:
        client = await cache_service.client
        if client is None:
            return "unavailable"
        user_hash = hashlib.sha256(user_id.encode()).hexdigest()
        admitted = await client.eval(
            _PERSONAL_SNAPSHOT_RATE_SCRIPT, 2,
            f"personal-memory:snapshot:session:{session_hash}",
            f"personal-memory:snapshot:user:{user_hash}",
        )
        if admitted == 1:
            return "accepted"
        if admitted == 0:
            return "rate_limited"
    except Exception:
        logger.warning("Personal memory snapshot rate admission unavailable", exc_info=True)
    return "unavailable"


def _personal_snapshot_request_id(payload: object) -> str | None:
    """Accept only the narrow, correlation-only first-party request envelope."""
    if not isinstance(payload, dict) or set(payload) != {"request_id"}:
        return None
    request_id = payload.get("request_id")
    if not isinstance(request_id, str):
        return None
    try:
        return request_id if str(uuid.UUID(request_id)) == request_id else None
    except ValueError:
        return None


async def _fresh_personal_snapshot_authority(
    *, cache_service: CacheService, directus_service: DirectusService,
    auth_data: dict,
) -> bool:
    """Recheck the opening socket's exact session before releasing fresh ciphertext.

    The ten-second socket watcher is only a close mechanism, not an
    authorization cache for this owner-only read.
    """
    user_id = auth_data.get("user_id")
    session_hash = auth_data.get("session_hash")
    device_hash = auth_data.get("upgrade_device_hash")
    if (not isinstance(user_id, str) or not user_id
            or not isinstance(session_hash, str) or len(session_hash) != 64
            or any(character not in "0123456789abcdef" for character in session_hash)
            or not isinstance(device_hash, str) or not device_hash):
        return False

    now = time.time()
    for deadline_name in ("session_expires_at", "pair_expires_at"):
        deadline = auth_data.get(deadline_name)
        if deadline is not None:
            try:
                if isinstance(deadline, bool):
                    return False
                if isinstance(deadline, int):
                    deadline_value = deadline
                elif isinstance(deadline, str) and deadline.isascii() and deadline.isdecimal():
                    deadline_value = int(deadline)
                else:
                    return False
                if deadline_value <= now:
                    return False
            except (OverflowError, ValueError):
                return False

    # The durable ledger is the revocation/risk fence and follows refresh-token
    # rotation of this socket's own logical session; the cache link of the live
    # member selects the owner. Neither may be replaced by the opening result.
    # The device and token reads do not depend on the lineage, so they run
    # alongside it (one Directus round trip less per send); all still gate.
    lineage, device_profile, token_map = await asyncio.gather(
        get_session_lineage_state(directus_service, cache_service, session_hash,
                                  user_id=user_id, allow_risk=False),
        directus_service.get_user_fields_direct(user_id, ["id", "connected_devices"], no_cache=True),
        cache_service.get(f"user_tokens:{user_id}"),
        return_exceptions=True,
    )
    for result in (lineage, device_profile, token_map):
        if isinstance(result, BaseException):
            raise result
    if lineage is None:
        return False
    current_hash, state = lineage
    link, current_pair_deadline = await asyncio.gather(
        cache_service.get(f"session:{current_hash}"),
        get_pair_deadline_hash(directus_service, cache_service, current_hash),
    )
    if canonical_session_user_id(link) != user_id:
        return False
    if state.get("user_id") != user_id:
        return False
    if current_pair_deadline is not None and current_pair_deadline <= time.time():
        return False
    if (not isinstance(device_profile, dict) or device_profile.get("id") != user_id
            or "connected_devices" not in device_profile):
        return False
    known_devices = _normalize_device_list(device_profile["connected_devices"])
    if device_hash not in {row.get("hash") for row in known_devices}:
        return False

    session_metadata = token_map.get(current_hash) if isinstance(token_map, dict) else None
    previous_country = (
        session_metadata.get("security_country_code") or session_metadata.get("country_code")
        if isinstance(session_metadata, dict) else None
    )
    if session_country_changed(previous_country, auth_data.get("upgrade_country_code")):
        return False
    return True


async def handle_personal_memory_snapshot(
    *, websocket: WebSocket, payload: object, auth_data: dict,
    cache_service: CacheService, directus_service: DirectusService,
    already_used: bool = False,
) -> None:
    """Reply on this socket only; no user/device broadcast can cross requests."""
    request_id = _personal_snapshot_request_id(payload)
    if already_used:
        await websocket.send_json({"type": "personal_memory_snapshot_result", "payload": {
            "request_id": request_id, "success": False, "error": {"code": "already_used"},
        }})
        return
    if request_id is None:
        await websocket.send_json({"type": "personal_memory_snapshot_result", "payload": {
            "request_id": None, "success": False, "error": {"code": "invalid_request"},
        }})
        return

    admission = await _personal_snapshot_rate_admission(cache_service, auth_data)
    if admission != "accepted":
        await websocket.send_json({"type": "personal_memory_snapshot_result", "payload": {
            "request_id": request_id, "success": False, "error": {"code": admission},
        }})
        return

    try:
        authorized = await _fresh_personal_snapshot_authority(
            cache_service=cache_service, directus_service=directus_service,
            auth_data=auth_data,
        )
        if not authorized:
            error_code = "unauthorized"
        else:
            snapshot = await _load_fresh_personal_memories(directus_service, auth_data["user_id"])
            await websocket.send_json({"type": "personal_memory_snapshot_result", "payload": {
                "request_id": request_id, "success": True,
                "personal_memories": snapshot.model_dump(mode="json"),
            }})
            return
    except HTTPException as exc:
        error_code = "unauthorized" if exc.status_code in (401, 403) else "unavailable"
    except Exception:
        logger.warning("Personal memory snapshot unavailable", exc_info=True)
        error_code = "unavailable"
    await websocket.send_json({"type": "personal_memory_snapshot_result", "payload": {
        "request_id": request_id, "success": False, "error": {"code": error_code},
    }})


async def handle_personal_send_context_snapshot_v2(
    *, websocket: WebSocket, payload: object, auth_data: dict,
    cache_service: CacheService, directus_service: DirectusService,
    socket_state: PersonalPrivacySocketState,
) -> None:
    """First-party owner-only, no credits, per-request rate and durable authority."""
    request = privacy_v2_request(payload)
    result = {"request_id": request["request_id"] if request else None, "success": False}
    error_code = "invalid_request"
    if request:
        error_code = "already_used" if request["purpose"] == "prepare" and socket_state.prepared else None
        if request["purpose"] == "prepare":
            socket_state.prepared = True
        if error_code is None:
            admission = await _personal_snapshot_rate_admission(cache_service, auth_data)
            error_code = None if admission == "accepted" else admission
        if error_code is None and request["purpose"] == "send" and not socket_state.can_issue():
            error_code = "receipt_capacity"
        if error_code is None:
            try:
                started = time.perf_counter()
                authorized = await _fresh_personal_snapshot_authority(
                    cache_service=cache_service, directus_service=directus_service, auth_data=auth_data,
                )
                auth_ms = (time.perf_counter() - started) * 1000
                if not authorized:
                    error_code = "unauthorized"
                else:
                    started = time.perf_counter()
                    user_id = auth_data["user_id"]
                    known_generation = request.get("known_generation")
                    if request.get("omit_project_directory") is True:
                        # The typed browser retrieves routing candidates through its separate directory.
                        candidates = []
                        privacy = await read_personal_privacy_snapshot(directus_service, user_id, known_generation)
                    else:
                        privacy, candidates = await asyncio.gather(
                            read_personal_privacy_snapshot(directus_service, user_id, known_generation),
                            fresh_personal_project_candidates(directus_service, user_id),
                        )
                    if privacy is None:
                        snapshot = await _load_fresh_personal_memories(directus_service, auth_data["user_id"], durable_snapshot=False)
                        privacy = {"privacy_generation": None, "unchanged": False,
                                   "personal_memories": snapshot.model_dump(mode="json")}
                    read_ms = (time.perf_counter() - started) * 1000
                    serialize_started = time.perf_counter()
                    result.update(success=True, privacy_generation=privacy["privacy_generation"],
                                  unchanged=privacy["unchanged"], turn_id=request["turn_id"],
                                  receipt_id=(socket_state.issue(request=request, auth=auth_data,
                                              generation=privacy["privacy_generation"])
                                              if request["purpose"] == "send" else None),
                                  project_candidates=candidates)
                    if not privacy["unchanged"]:
                        result["personal_memories"] = privacy["personal_memories"]
                    await websocket.send_json({"type": "personal_send_context_snapshot_result", "payload": result})
                    logger.info("Personal privacy phases auth_ms=%.2f read_ms=%.2f serialization_ms=%.2f unchanged=%s directory_omitted=%s source_phases=%s",
                                auth_ms, read_ms, (time.perf_counter()-serialize_started)*1000,
                                privacy["unchanged"], request.get("omit_project_directory") is True,
                                privacy.get("phase_durations_ms", {}))
                    return
            except PersonalPrivacyReceiptCapacityError:
                error_code = "receipt_capacity"
            except HTTPException as exc:
                error_code = "unauthorized" if exc.status_code in (401, 403) else "unavailable"
            except Exception:
                logger.warning("Personal privacy snapshot unavailable", exc_info=True)
                error_code = "unavailable"
    # Fixed category only (no ids or content): shows why a send, such as a spoken
    # call turn, never reached the server (NRUV9).
    logger.info("Personal send-context snapshot refused code=%s purpose=%s", error_code,
                request["purpose"] if request else "invalid")
    result["error"] = {"code": error_code}
    await websocket.send_json({"type": "personal_send_context_snapshot_result", "payload": result})


async def handle_personal_send_context_snapshot(
    *, websocket: WebSocket, payload: object, auth_data: dict,
    cache_service: CacheService, directus_service: DirectusService,
    already_used: bool = False,
) -> None:
    """Return one fresh Personal Memory and Project directory result on this socket."""
    request_id = _personal_snapshot_request_id(payload)
    result_type = "personal_send_context_snapshot_result"
    if already_used or request_id is None:
        await websocket.send_json({"type": result_type, "payload": {
            "request_id": request_id, "success": False,
            "error": {"code": "already_used" if already_used else "invalid_request"},
        }})
        return
    admission = await _personal_snapshot_rate_admission(cache_service, auth_data)
    if admission != "accepted":
        await websocket.send_json({"type": result_type, "payload": {
            "request_id": request_id, "success": False, "error": {"code": admission},
        }})
        return
    try:
        authorized = await _fresh_personal_snapshot_authority(
            cache_service=cache_service, directus_service=directus_service, auth_data=auth_data,
        )
        if not authorized:
            error_code = "unauthorized"
        else:
            memories, candidates = await asyncio.gather(
                _load_fresh_personal_memories(directus_service, auth_data["user_id"]),
                fresh_personal_project_candidates(directus_service, auth_data["user_id"]),
            )
            await websocket.send_json({"type": result_type, "payload": {
                "request_id": request_id, "success": True,
                "personal_memories": memories.model_dump(mode="json"),
                "project_candidates": candidates,
            }})
            return
    except HTTPException as exc:
        error_code = "unauthorized" if exc.status_code in (401, 403) else "unavailable"
    except Exception:
        logger.warning("Personal send context snapshot unavailable", exc_info=True)
        error_code = "unavailable"
    await websocket.send_json({"type": result_type, "payload": {
        "request_id": request_id, "success": False, "error": {"code": error_code},
    }})


def _reconcile_recovery_lifecycle_discovery(
    *,
    initial_tasks: list[asyncio.Task],
    foreground_task: asyncio.Task | None,
    is_foreground: bool,
    lifecycle_seen_before: bool,
    should_discover: bool,
    supports_typed_outputs: bool,
    schedule: Callable[[], None],
) -> None:
    """Keep legacy v1 job discovery alive until foreground work can receive it."""
    if not is_foreground:
        for task in initial_tasks:
            if not task.done():
                task.cancel()
        if foreground_task is not None and not foreground_task.done():
            foreground_task.cancel()
        return
    if should_discover and (supports_typed_outputs or lifecycle_seen_before or not initial_tasks):
        schedule()


def _validated_inventory_request_id(value: object) -> str | None:
    """Accept only canonical v4 IDs from this authenticated connection request."""
    if not isinstance(value, str) or len(value) != 36:
        return None
    try:
        parsed = uuid.UUID(value)
    except (ValueError, AttributeError):
        return None
    return value if parsed.version == 4 and str(parsed) == value else None


async def _discover_foreground_recovery(
    *, manager: ConnectionManager, cache_service: CacheService,
    directus_service: DirectusService, user_id: str, user_id_hash: str,
    device_fingerprint_hash: str, supports_typed_recovery_outputs: bool,
    user_otel_attrs: dict,
    request_id: str | None = None,
    inventory_empty_ack: bool = False,
    inventory_request_id: str | None = None,
) -> None:
    manager = _bound_recovery_inventory_manager(manager, user_id, device_fingerprint_hash, inventory_request_id)
    discovery = {"request_id": request_id} if request_id else {}
    if inventory_request_id is not None:
        discovery["inventory_request_id"] = inventory_request_id
    # Work offers require the authoritative epoch; opt-in absence is read-only.
    try:
        epoch = await ChatRecoveryCutoverController(
            cache_service, directus_service,
        ).get_epoch(authoritative=True)
    except Exception:
        logger.exception("Foreground recovery discovery epoch read failed")
        if manager.is_connection_completion_capable(user_id, device_fingerprint_hash):
            await manager.send_personal_message(
                {"type": "recovery_outputs_discovery_complete", "payload": {"status": "failed", **discovery}},
                user_id, device_fingerprint_hash,
            )
        return
    if not manager.is_connection_completion_capable(user_id, device_fingerprint_hash):
        return
    if epoch < 1:
        if inventory_empty_ack and inventory_request_id is not None and epoch == 0:
            try:
                await send_available_recovery_jobs(
                    manager=manager, directus_service=directus_service,
                    user_id=user_id, user_id_hash=user_id_hash,
                    device_fingerprint_hash=device_fingerprint_hash,
                    user_otel_attrs=user_otel_attrs, empty_only=True,
                    **discovery,
                )
            except Exception:
                # Missing schema/columns and read outages cannot imply absence.
                # Preserve the disabled fence; without a jobs ACK the SDK falls back.
                logger.exception("Paused recovery inventory read unavailable")
            if not manager.is_connection_completion_capable(user_id, device_fingerprint_hash):
                return
        await manager.send_personal_message(
            {"type": "recovery_outputs_discovery_complete", "payload": {"status": "disabled", **discovery}},
            user_id, device_fingerprint_hash,
        )
        return
    # Job discovery must finish before the typed output completion fence.
    try:
        discovered = await send_available_recovery_jobs(
            manager=manager, directus_service=directus_service,
            user_id=user_id, user_id_hash=user_id_hash,
            device_fingerprint_hash=device_fingerprint_hash,
            user_otel_attrs=user_otel_attrs,
            **discovery,
        )
        if discovered is False:
            raise RuntimeError("Completion job discovery did not finish")
    except Exception:
        logger.exception("Foreground recovery job discovery failed")
        if manager.is_connection_completion_capable(user_id, device_fingerprint_hash):
            await manager.send_personal_message(
                {"type": "recovery_outputs_discovery_complete", "payload": {"status": "failed", **discovery}},
                user_id, device_fingerprint_hash,
            )
        return
    if not supports_typed_recovery_outputs:
        return
    try:
        await send_available_recovery_outputs(
            manager=manager, directus_service=directus_service,
            user_id=user_id, user_id_hash=user_id_hash,
            device_fingerprint_hash=device_fingerprint_hash,
            **discovery,
        )
    except Exception:
        logger.exception("Foreground recovery output discovery failed")


SAFE_ASSISTANT_SPEECH_STATUS_FIELDS = (
    "segment_id",
    "status",
    "generated_asset_id",
    "duration_seconds",
    "error",
    "retryable",
    "sequence",
    "kind",
    "language",
    "voice_call_id", "turn_track_id",
    "source_version",
    "execution_version",
)
SAFE_ASSISTANT_SPEECH_STATUSES = {"queued", "ready", "error", "sealed"}
SAFE_ASSISTANT_SPEECH_ACKNOWLEDGEMENT_FIELDS = ("clip_id", "audio_url", "voice_call_id")
MAX_PENDING_EMBED_REPLAY_PER_CONNECTION = 20


def _safe_payload_summary(payload: object) -> str:
    """Return a metadata-only payload summary for logging."""
    if isinstance(payload, dict):
        keys = sorted(payload.keys())
        return f"keys={keys}, key_count={len(keys)}"
    if isinstance(payload, list):
        return f"list_len={len(payload)}"
    return f"type={type(payload).__name__}"


async def _send_available_recovery_jobs_for_final_stream(
    *,
    manager: ConnectionManager,
    directus_service: DirectusService,
    user_id: str,
    user_id_hash: str,
    device_fingerprint_hash: str,
    websocket: WebSocket,
    device_ordinal: int,
) -> bool:
    """Require origin-bound first-party discovery before forwarding a final frame."""
    # Directus is the only authoritative recovery-job state. Do not synthesize
    # AVAILABLE jobs from Redis final-frame metadata; another tab may already
    # hold the lease, which creates noisy lease_conflict rejections.
    origin = _bound_recovery_inventory_manager(
        manager, user_id, device_fingerprint_hash, None,
        websocket=websocket, require_origin=True,
    )

    class RequiredDiscoveryDelivery:
        """Void-returning typed discovery must still fail closed on a failed send."""

        def __getattr__(self, name: str) -> Any:
            return getattr(origin, name)

        async def send_personal_message(self, message: dict, user_id: str, device_fingerprint_hash: str) -> bool:
            sent = await origin.send_personal_message(message, user_id, device_fingerprint_hash)
            if sent is not True:
                raise RuntimeError("Final recovery discovery delivery failed")
            return True

    manager = RequiredDiscoveryDelivery()
    _trace_final_stream_delivery("jobs_begin", device_ordinal)
    try:
        jobs_sent = await send_available_recovery_jobs(
            manager=manager,
            directus_service=directus_service,
            user_id=user_id,
            user_id_hash=user_id_hash,
            device_fingerprint_hash=device_fingerprint_hash,
        )
    except Exception as exc:
        _trace_final_stream_delivery("jobs_result", device_ordinal, False, exc)
        raise
    jobs_ready = jobs_sent is True and manager.is_connection_completion_capable(user_id, device_fingerprint_hash)
    _trace_final_stream_delivery("jobs_result", device_ordinal, jobs_ready)
    if not jobs_ready:
        return False
    _trace_final_stream_delivery("outputs_begin", device_ordinal)
    try:
        await send_available_recovery_outputs(
            manager=manager, directus_service=directus_service,
            user_id=user_id, user_id_hash=user_id_hash,
            device_fingerprint_hash=device_fingerprint_hash,
        )
    except Exception as exc:
        _trace_final_stream_delivery("outputs_result", device_ordinal, False, exc)
        raise
    outputs_ready = manager.is_connection_completion_capable(user_id, device_fingerprint_hash)
    _trace_final_stream_delivery("outputs_result", device_ordinal, outputs_ready)
    return outputs_ready


def _trace_final_stream_delivery(
    stage: str, device_ordinal: int = 0, success: bool | None = None,
    error: Exception | None = None,
) -> None:
    """Emit only fixed CI diagnostic categories, never response or owner data."""
    if os.getenv("OPENMATES_CI_ISOLATED") != "1":
        return
    if stage not in {"final_received", "jobs_begin", "jobs_result", "outputs_begin", "outputs_result", "final_send"}:
        return
    exception = "none" if error is None else type(error).__name__
    if exception not in {"none", "RuntimeError", "ValueError", "TypeError", "PermissionError", "TimeoutError",
                         "ConnectionError", "WebSocketDisconnect", "ChatRecoveryProtocolError",
                         "ReadTimeout", "PoolTimeout", "WriteTimeout", "ConnectTimeout", "ConnectError",
                         "ReadError", "RemoteProtocolError", "AttributeError", "KeyError", "IndexError",
                         "JSONDecodeError", "HTTPException"}:
        exception = "other"
    code = getattr(error, "code", "none") if error is not None else "none"
    if not isinstance(code, str) or code not in {"none", "forbidden", "not_found", "invalid_request", "lease_conflict", "transaction_failed"}:
        code = "other"
    ordinal = max(0, min(device_ordinal, 128)) if type(device_ordinal) is int else 0
    logger.info(
        "Final stream delivery stage=%s device=%s success=%s exception=%s code=%s",
        stage, ordinal, "true" if success is True else "false" if success is False else "none", exception, code,
    )


# =============================================================================
# OFFLINE NOTIFICATIONS (PUSH + EMAIL) FOR OFFLINE USERS
# =============================================================================

async def _check_user_offline_and_send_email(
    app: FastAPI,
    manager: ConnectionManager,
    user_id: str,
    chat_id: str,
    response_preview: str,
    task_id: Optional[str] = None,
    max_attempts: int = 3,
    delay_seconds: int = 5,
    model_name: Optional[str] = None,
    category: Optional[str] = None,
    message_id: Optional[str] = None,
    chat_title: Optional[str] = None,
) -> None:
    """
    Check if user is offline with retries, then notify via push notification and/or email.

    Flow after AI response completes and user has no active WebSocket:
      1. Wait up to 15 s (3 × 5 s) for user to reconnect.
      2. If still offline:
         a. Queue AI response for pending delivery on reconnect (60-day TTL).
         b. If user has push_notification_enabled → send push immediately.
            Then wait 60 s more; if still offline → send email (if enabled).
         c. If user has NO push subscription → send email immediately (existing behaviour).

    Args:
        app: FastAPI app instance (for accessing services)
        manager: ConnectionManager instance for checking active connections
        user_id: The user's UUID
        chat_id: The chat ID where the AI response was delivered
        response_preview: Preview of the AI response for the email
        task_id: Processing task identity; continuations can have a different message ID
        message_id: Exact completed assistant message identity from the stream event
        max_attempts: Number of connection check attempts (default 3)
        delay_seconds: Delay between attempts in seconds (default 5)
    """
    log_prefix = f"[OFFLINE_NOTIFY user={user_id} chat={chat_id}]"

    # Skip if response is an error message
    if response_preview and isinstance(response_preview, str):
        if "[ERROR" in response_preview or response_preview == "chat.an_error_occured":
            logger.debug(f"{log_prefix} Skipping notification - response contains error")
            return

    # Retry loop: suppress only when a foreground client is visibly viewing this chat.
    for attempt in range(1, max_attempts + 1):
        if manager.has_foreground_connection_for_chat(user_id, chat_id):
            logger.debug(f"{log_prefix} Chat became foreground-visible (attempt {attempt}/{max_attempts}), skipping notification")
            return

        if attempt < max_attempts:
            logger.debug(f"{log_prefix} User still offline (attempt {attempt}/{max_attempts}), waiting {delay_seconds}s...")
            await asyncio.sleep(delay_seconds)

    # User is still offline after all attempts.
    logger.info(f"{log_prefix} User offline after {max_attempts} attempts — queuing pending delivery + notifications")

    # 1. Queue the AI response for delivery when no foreground client can persist it.
    try:
        if hasattr(app.state, 'cache_service') and not manager.is_user_completion_capable_active(user_id):
            cache_service: CacheService = app.state.cache_service
            delivery_payload = {
                "type": "ai_response",  # Distinguishes from "reminder" system messages
                "chat_id": chat_id,
                "message_id": message_id or task_id or str(uuid.uuid4()),
                "content": response_preview,  # Full AI response plaintext
                "user_id": user_id,
                "fired_at": int(time.time()),
            }
            if model_name:
                delivery_payload["model_name"] = model_name
            if category:
                delivery_payload["category"] = category
            await cache_service.add_pending_reminder_delivery(
                user_id=user_id,
                delivery_payload=delivery_payload
            )
            logger.info(f"{log_prefix} Queued AI response for pending delivery")
    except Exception as e:
        logger.error(f"{log_prefix} Failed to queue AI response for pending delivery: {e}")

    # Create a safe notification event for API/SSE consumers. This event keeps
    # routing metadata only; assistant content remains out of notification APIs.
    try:
        if hasattr(app.state, 'cache_service'):
            await NotificationEventService(app.state.cache_service).create_chat_assistant_message_event(
                user_id=user_id,
                chat_id=chat_id,
                has_encrypted_preview=False,
            )
    except Exception as e:
        logger.error(f"{log_prefix} Failed to create notification event: {e}", exc_info=True)

    # 2. Decide push vs. immediate email
    try:
        await _send_push_notification_if_enabled(
            app=app,
            user_id=user_id,
            chat_id=chat_id,
            response_preview=response_preview,
            message_id=message_id,
            chat_title=chat_title,
            task_id=task_id,
        )
    except Exception as e:
        logger.error(f"{log_prefix} Push notification attempt failed: {e}", exc_info=True)



PUSH_TITLE_WAIT_SECONDS = 20.0


async def _wait_for_generated_title(
    app: FastAPI, cache_service: Any, user_id: str, chat_id: str, task_id: str, cached_user: dict,
) -> Optional[str]:
    """A new chat's title is generated beside the answer; wait briefly for its sealed hand-off."""
    from backend.core.api.app.services.notification_headline_handoff import lookup_vault_key_id, read_title

    try:
        vault_key_id = cached_user.get("vault_key_id") or await lookup_vault_key_id(
            cache_service, app.state.directus_service, user_id,
        )
        title = await read_title(
            cache_service=cache_service, encryption_service=app.state.encryption_service,
            vault_key_id=vault_key_id, user_id=user_id, chat_id=chat_id, task_id=task_id,
            wait_seconds=PUSH_TITLE_WAIT_SECONDS,
        )
    except Exception as exc:  # Optional title: the push still goes out with the answer text.
        logger.warning("[PUSH_NOTIFY] Generated chat title unavailable (%s)", type(exc).__name__)
        return None
    logger.info("[PUSH_NOTIFY] Generated chat title for push found=%s", bool(title))
    return title


async def _send_push_notification_if_enabled(
    app: FastAPI,
    user_id: str,
    chat_id: str,
    response_preview: str,
    message_id: Optional[str] = None,
    chat_title: Optional[str] = None,
    task_id: Optional[str] = None,
) -> bool:
    """
    Look up user's push subscription from cache and dispatch push Celery task if enabled.

    Returns True if a push notification was successfully dispatched, False otherwise.
    """
    log_prefix = f"[PUSH_NOTIFY user={user_id} chat={chat_id}]"

    if not hasattr(app.state, 'cache_service'):
        logger.warning(f"{log_prefix} Cache service not available")
        return False

    cache_service: CacheService = app.state.cache_service
    from backend.core.api.app.services.notification_presence import has_active_human

    if await has_active_human(cache_service, user_id, chat_id):
        logger.debug(f"{log_prefix} Foreground human session active, skipping push")
        return False
    cached_user = await cache_service.get_user_by_id(user_id)
    if not cached_user:
        # Native registration invalidates this profile after saving its targets.
        # Completion may arrive before another request repopulates the cache.
        directus_service = getattr(app.state, "directus_service", None)
        if directus_service is None:
            logger.warning(f"{log_prefix} Durable push settings unavailable")
            return False
        cached_user = await directus_service.get_user_fields_direct(
            user_id,
            [
                "push_notification_enabled",
                "push_notification_subscription",
                "push_notification_preferences",
                "language",
            ],
        )
        if not isinstance(cached_user, dict):
            logger.debug(f"{log_prefix} No durable push settings, skipping push")
            return False
        # Keep this narrow projection local; writing it as a complete user cache
        # would overwrite unrelated profile fields or a concurrent cache refill.

    push_enabled = cached_user.get("push_notification_enabled", False)
    if not push_enabled:
        logger.debug(f"{log_prefix} Push notifications not enabled for user")
        return False

    subscription_json = cached_user.get("push_notification_subscription")
    if not subscription_json:
        logger.debug(f"{log_prefix} No push subscription stored for user")
        return False

    push_prefs = cached_user.get("push_notification_preferences", {}) or {}
    if isinstance(push_prefs, str):
        try:
            push_prefs = json.loads(push_prefs)
        except ValueError:
            logger.warning("[PUSH_NOTIFY] Assistant completion skipped reason=preferences_invalid")
            return False
    if not isinstance(push_prefs, dict):
        logger.warning("[PUSH_NOTIFY] Assistant completion skipped reason=preferences_invalid")
        return False
    if not push_prefs.get("aiResponses", True):
        logger.debug(f"{log_prefix} AI response push notifications disabled in preferences")
        return False
    if "quietHours" in push_prefs:
        from backend.core.api.app.services.notification_email_preferences import quiet_hours_hold_push

        if await quiet_hours_hold_push(
            push_prefs, user_id, profile=cached_user, directus=getattr(app.state, "directus_service", None),
            cache=cache_service, task_id=task_id,
        ):
            logger.info(f"{log_prefix} Quiet hours of the user, push dropped")
            return False

    # Chat metadata decides two things: hidden chats never get content in a
    # notification, and the reply workspace comes from durable chat authority
    # (never inferred from absent metadata or a client profile URL).
    workspace = None
    hidden = False
    visibility = "unknown"
    directus_service = getattr(app.state, "directus_service", None)
    if directus_service is not None:
        try:
            metadata = await directus_service.chat.get_chat_metadata(chat_id, admin_required=True)
            hidden = not isinstance(metadata, dict) or bool(metadata.get("is_hidden") or metadata.get("is_hidden_candidate"))
            visibility = "unknown" if not isinstance(metadata, dict) else "hidden" if hidden else "visible"
            if message_id:
                from backend.core.api.app.services.push_reply_context import reply_workspace

                workspace = reply_workspace(metadata, user_id, chat_id)
        except Exception:
            # Unknown hidden state must not leak content: stay generic.
            hidden = True
            logger.warning("[PUSH_NOTIFY] Chat metadata unavailable; sending generic text without reply routing")

    from backend.core.api.app.services.push_notification_service import notification_preview_text
    from backend.core.api.app.services.push_notification_content import compose_push_content
    from backend.core.api.app.services.notification_email_preferences import push_preview_enabled
    language = str(cached_user.get("language") or "en")
    if not chat_title and not hidden and task_id:
        chat_title = await _wait_for_generated_title(app, cache_service, user_id, chat_id, task_id, cached_user)
    # Compose the private chat title and answer preview (no Mate name) for device sealing.
    content = compose_push_content(
        preferences=push_prefs, chat_title=chat_title, hidden=hidden,
        preview_text=notification_preview_text(response_preview, lang=language) if push_preview_enabled(push_prefs) else "",
    )
    push_url = f"/?chat={chat_id}"
    push_tag = f"ai-response-{chat_id}"

    if await has_active_human(cache_service, user_id, chat_id):
        return False

    try:
        from backend.core.api.app.tasks.celery_config import app as celery_app

        celery_app.send_task(
            name='app.tasks.push_notification_task.send_push_notification',
            kwargs={
                "subscription_json": subscription_json,
                "title": content.title,
                "body": content.body,
                "url": push_url,
                "tag": push_tag,
                "chat_id": chat_id,
                "category": "OPENMATES_CHAT_MESSAGE",
                "user_id": user_id,
                "message_id": message_id,
                "workspace": workspace,
                "chat_title": content.sealed_title,
                "chat_context": content.context,
                "language": language,
            },
            queue="push",
        )
        logger.info(
            "%s Dispatched push notification task visibility=%s title=%s answer=%s answer_enabled=%s",
            log_prefix, visibility, bool(content.sealed_title), bool(content.body), push_preview_enabled(push_prefs),
        )
        return True
    except Exception as e:
        logger.error(f"{log_prefix} Failed to dispatch push task: {e}", exc_info=True)
        return False


def email_eligible_completion(payload: dict) -> bool:
    """Only final user-visible messages, excluding internal/workflow continuations."""
    return bool(
        payload.get("is_final_chunk") and payload.get("full_content_so_far")
        and not any(payload.get(key) for key in (
            "external_request", "workflow_id", "workflow_run_id", "step_test",
            "interrupted_by_revocation", "rejection_reason", "is_anonymous", "is_incognito", "awaiting_focus_mode_continuation",
            "awaiting_async_skill_continuation", "awaiting_sub_chats_completion",
        ))
    )


def may_notify_when_unseen(payload: dict) -> bool:
    """A finished answer may be kept for delivery and pushed. Never one of an Incognito chat: it is saved nowhere."""
    return bool(payload.get("is_final_chunk")) and not any(
        payload.get(key) for key in ("external_request", "interrupted_by_revocation", "is_incognito")
    )


async def _send_offline_email_notification(
    app: FastAPI, user_id: str, chat_id: str, response_preview: str,
    message_id: str | None = None, sender_name: str = "Mate", chat_title: str | None = None,
    mate_category: str | None = None, *, viewing_connection: bool, task_id: str | None = None,
) -> None:
    if not message_id:
        return
    if viewing_connection:
        # The final reply was delivered to a foreground socket with this chat
        # selected (web tab, Apple app, or a CLI/TUI/SDK send awaiting it, even
        # if it disconnects right afterwards): the initiator received this exact
        # response. Record the per-message view so the delayed worker skips the
        # initiator's email, matching the push gate. Other Team members keep
        # their own notifications.
        await mark_message_viewed(app.state.cache_service, user_id, chat_id, message_id)
    from backend.core.api.app.services.team_chat_notification_service import queue_completed_team_mate_response
    if await queue_completed_team_mate_response(
        directus=app.state.directus_service, cache=app.state.cache_service,
        encryption=app.state.encryption_service, initiating_user_id=user_id,
        chat_id=chat_id, message_id=message_id, mate_category=mate_category,
        preview=response_preview, title=chat_title,
    ):
        return
    await enqueue_chat_email(
        cache_service=app.state.cache_service,
        directus_service=app.state.directus_service,
        encryption_service=app.state.encryption_service,
        user_id=user_id, chat_id=chat_id, message_id=message_id,
        sender_name=sender_name, preview=response_preview, title=chat_title, mate_category=mate_category,
        task_id=task_id,
    )


# --- Redis Pub/Sub Listener for Cache Events ---
# This function will be imported and started by main.py
async def listen_for_cache_events(app: FastAPI):
    """Listens to Redis Pub/Sub for cache-related events and notifies clients via WebSocket."""
    # Ensure services are available on app.state, initialized by main.py's lifespan
    if not hasattr(app.state, 'cache_service'):
        logger.critical("Cache service not found on app.state. Pub/Sub listener cannot start.")
        return
    
    cache_service: CacheService = app.state.cache_service
    logger.debug("Starting Redis Pub/Sub listener for cache events...")
    
    # Ensure the client is connected before starting the subscription loop
    # This should have been handled during CacheService initialization in main.py
    # but an extra check or await client won't hurt if client is a property.
    await cache_service.client # Make sure connection is established

    async for message in cache_service.subscribe_to_channel("user_cache_events:*"):
        try:
            if message and isinstance(message.get("data"), dict):
                channel_str = message.get("channel", "") # e.g., "user_cache_events:some_user_id"
                event_data = message["data"]
                event_type = event_data.get("event_type")
                payload = event_data.get("payload")

                parts = channel_str.split(":")
                if len(parts) == 2 and parts[0] == "user_cache_events":
                    user_id = parts[1]
                    logger.debug(
                        f"Redis Listener: Received '{event_type}' for user {user_id}. "
                        f"Payload summary: {_safe_payload_summary(payload)}"
                    )

                    if event_type == "phase_1_last_chat_ready":
                        await manager.broadcast_to_user_specific_event(
                            user_id=user_id,
                            event_name="phase_1_last_chat_ready",
                            payload=payload
                        )
                        logger.debug(f"Redis Listener: Sent 'phase_1_last_chat_ready' WebSocket to user {user_id}.")
                    elif event_type == "phase_2_last_20_chats_ready":
                        await manager.broadcast_to_user_specific_event(
                            user_id=user_id,
                            event_name="phase_2_last_20_chats_ready",
                            payload=payload
                        )
                        logger.debug(f"Redis Listener: Sent 'phase_2_last_20_chats_ready' WebSocket to user {user_id}.")
                    elif event_type == "phase_3_last_100_chats_ready":
                        await manager.broadcast_to_user_specific_event(
                            user_id=user_id,
                            event_name="phase_3_last_100_chats_ready",
                            payload=payload
                        )
                        logger.debug(f"Redis Listener: Sent 'phase_3_last_100_chats_ready' WebSocket to user {user_id}.")
                    elif event_type == "cache_primed":
                        await manager.broadcast_to_user_specific_event(
                            user_id=user_id,
                            event_name="cache_primed",
                            payload=payload
                        )
                        logger.debug(f"Redis Listener: Sent 'cache_primed' WebSocket to user {user_id}.")
                    elif event_type == "send_app_settings_memories_request":
                        # Send app settings/memories request to client via WebSocket
                        # This is triggered from Celery tasks via Redis pub/sub
                        # IMPORTANT: Forward ALL fields from the payload - client requires:
                        # - request_id, chat_id, requested_keys, yaml_content, message_id
                        #
                        # Send to ALL connected devices (not just the first) so the request
                        # reaches the user regardless of which tab/device they are on.
                        # The client-side handler is idempotent — duplicate deliveries are safe
                        # because pendingPermissionRequests is keyed by request_id.
                        request_id = payload.get("request_id")
                        chat_id = payload.get("chat_id")
                        requested_keys = payload.get("requested_keys", [])
                        yaml_content = payload.get("yaml_content", "")
                        message_id = payload.get("message_id")
                        
                        if request_id and chat_id and requested_keys:
                            user_connections = manager.get_connections_for_user(user_id)
                            if user_connections:
                                device_ids = list(user_connections.keys())
                                for device_id in device_ids:
                                    try:
                                        await manager.send_personal_message(
                                            {
                                                "type": "request_app_settings_memories",
                                                "payload": {
                                                    "request_id": request_id,
                                                    "chat_id": chat_id,
                                                    "requested_keys": requested_keys,
                                                    "yaml_content": yaml_content,
                                                    "message_id": message_id
                                                }
                                            },
                                            user_id,
                                            device_id
                                        )
                                    except Exception as e:
                                        logger.error(f"Redis Listener: FAILED to send app_settings_memories request {request_id} to device {device_id[:12]}...: {e}")
                                logger.info(f"Redis Listener: Sent app_settings_memories request {request_id} to user {user_id} (chat: {chat_id}) via WebSocket ({len(device_ids)} device(s))")
                            else:
                                logger.warning(f"Redis Listener: User {user_id} has no active connections for app_settings_memories request {request_id}")
                    elif event_type == "send_project_sandbox_key_request":
                        # Frame goes to every device; the first one holding the Project key answers.
                        for device_id in list(manager.get_connections_for_user(user_id) or {}):
                            await manager.send_personal_message(
                                {"type": "project_sandbox_key_request", "payload": payload}, user_id, device_id)
                    elif event_type == "send_embed_revision_committed":
                        # A hosted-sandbox commit: every device refreshes the file like after a device commit.
                        for device_id in list(manager.get_connections_for_user(user_id) or {}):
                            await manager.send_personal_message(
                                {"type": "embed_revision_committed", "payload": payload}, user_id, device_id)
                    elif event_type in ("send_e2b_upload_consent_request", "send_e2b_upload_consent_updated"):
                        # request_e2b_upload_consent / e2b_upload_consent_updated to every device.
                        # Mapped inline: the listener must not depend on module globals.
                        consent_frame_type = (
                            "request_e2b_upload_consent"
                            if event_type == "send_e2b_upload_consent_request"
                            else "e2b_upload_consent_updated"
                        )
                        for device_id in list(manager.get_connections_for_user(user_id) or {}):
                            try:
                                await manager.send_personal_message(
                                    {"type": consent_frame_type, "payload": payload},
                                    user_id,
                                    device_id,
                                )
                            except Exception as e:
                                logger.error(f"Redis Listener: FAILED to send {event_type} to device {device_id[:12]}...: {e}")
                    elif event_type == "send_connected_account_permission_request":
                        request_id = payload.get("request_id")
                        chat_id = payload.get("chat_id")
                        if request_id and chat_id:
                            user_connections = manager.get_connections_for_user(user_id)
                            if user_connections:
                                device_ids = list(user_connections.keys())
                                for device_id in device_ids:
                                    try:
                                        await manager.send_personal_message(
                                            {
                                                "type": "request_connected_account_permission",
                                                "payload": payload,
                                            },
                                            user_id,
                                            device_id,
                                        )
                                    except Exception as e:
                                        logger.error(f"Redis Listener: FAILED to send connected-account permission request {request_id} to device {device_id[:12]}...: {e}")
                                logger.info(f"Redis Listener: Sent connected-account permission request {request_id} to user {user_id} (chat: {chat_id}) via WebSocket ({len(device_ids)} device(s))")
                            else:
                                logger.warning(f"Redis Listener: User {user_id} has no active connections for connected-account permission request {request_id}")
                    elif event_type == "send_voice_call_permission_prompt":
                        # Spoken "needs your tap" lines of a call: static clip URLs only.
                        clips = payload.get("clips")
                        prompt_payload = {
                            "chat_id": payload.get("chat_id"),
                            "request_id": payload.get("request_id"),
                            "voice_call_id": payload.get("voice_call_id"),
                            "kind": payload.get("kind"),
                            "clips": clips,
                        }
                        if (
                            isinstance(prompt_payload["chat_id"], str) and isinstance(prompt_payload["request_id"], str)
                            and prompt_payload["kind"] in {"memory", "approval"} and isinstance(clips, dict)
                            and set(clips) <= {"request", "reminder", "thanks", "timeout"}
                            and all(
                                isinstance(url, str) and url.startswith("/audio/assistant-acknowledgements/")
                                and ".." not in url
                                for url in clips.values()
                            )
                        ):
                            for device_id in list(manager.get_connections_for_user(user_id).keys()):
                                await manager.send_personal_message(
                                    {"type": "voice_call_permission_prompt", "payload": prompt_payload},
                                    user_id,
                                    device_id,
                                )
                        else:
                            logger.warning("Redis Listener: Dropped malformed voice call permission prompt")
                    elif event_type == "send_connected_account_action_receipt":
                        chat_id = payload.get("chat_id")
                        action_id = payload.get("action_id")
                        if chat_id and action_id:
                            user_connections = manager.get_connections_for_user(user_id)
                            if user_connections:
                                device_ids = list(user_connections.keys())
                                for device_id in device_ids:
                                    try:
                                        await manager.send_personal_message(
                                            {
                                                "type": "connected_account_action_receipt",
                                                "payload": payload,
                                            },
                                            user_id,
                                            device_id,
                                        )
                                    except Exception as e:
                                        logger.error(f"Redis Listener: FAILED to send connected-account receipt {action_id} to device {device_id[:12]}...: {e}")
                                logger.info(f"Redis Listener: Sent connected-account receipt {action_id} to user {user_id} (chat: {chat_id}) via WebSocket ({len(device_ids)} device(s))")
                            else:
                                logger.warning(f"Redis Listener: User {user_id} has no active connections for connected-account receipt {action_id}")
                    elif event_type in ("chat_context_applied", "project_authoring_available"):
                        # These transient, owner-scoped events are encrypted by the
                        # receiving client before any durable chat persistence.
                        if payload.get("chat_id"):
                            await manager.broadcast_to_user(
                                message={"type": event_type, "payload": payload}, user_id=user_id,
                            )
                    elif event_type == "wellbeing_scores_updated":
                        # Owner-scoped and transient: the client encrypts the history before storing it.
                        if payload.get("chat_id"):
                            await manager.broadcast_to_user(
                                message={"type": event_type, "payload": payload}, user_id=user_id,
                            )
                    elif event_type == "focus_phases_updated":
                        if payload.get("chat_id") and isinstance(payload.get("states"), dict):
                            await manager.broadcast_to_user(
                                message={"type": event_type, "payload": payload}, user_id=user_id,
                            )
                    elif event_type == "focus_mode_continuation_failed":
                        # The worker already fenced this exact source turn against the
                        # latest accepted user message. Forward only fixed error fields.
                        if (isinstance(payload, dict)
                                and isinstance(payload.get("chat_id"), str)
                                and isinstance(payload.get("user_message_id"), str)):
                            from backend.apps.ai.tasks.async_skill_continuation import async_skill_latest_user_turn_key
                            latest = await cache_service.get(
                                async_skill_latest_user_turn_key(user_id, payload["chat_id"])
                            )
                            if latest == payload["user_message_id"]:
                                for device_id in manager.get_connections_for_user(user_id):
                                    await manager.send_personal_message(
                                        message={"type": "error", "payload": {
                                            "code": "focus_mode_continuation_failed",
                                            "message": "Focus continuation could not complete. Please try again.",
                                            "chat_id": payload["chat_id"],
                                            "user_message_id": payload["user_message_id"],
                                        }},
                                        user_id=user_id, device_fingerprint_hash=device_id,
                                    )
                    elif event_type == "project_focus_catalog_requested":
                        # Route the selected Project's metadata request only to an
                        # owner device that currently holds this chat's executor.
                        if isinstance(payload, dict) and all(isinstance(payload.get(key), str)
                                and 0 < len(payload[key]) <= 128 for key in ("chat_id", "request_id", "project_id")):
                            outbound = {key: payload[key] for key in ("chat_id", "request_id", "project_id")}
                            outbound["team_id"] = payload.get("team_id") if isinstance(payload.get("team_id"), str) else None
                            for device_id in manager.get_connections_for_user(user_id):
                                if manager.can_execute_project_file_job(user_id, device_id, outbound["chat_id"]):
                                    await manager.send_personal_message(
                                        {"type": event_type, "payload": outbound}, user_id, device_id,
                                    )
                    elif event_type == "project_create_requested":
                        # Only this chat's capable executor device creates the Project.
                        outbound = outbound_create_event(payload)
                        for device_id in (manager.get_connections_for_user(user_id) if outbound else []):
                            if manager.can_execute_project_create(user_id, device_id, outbound["chat_id"]):
                                await manager.send_personal_message(
                                    {"type": event_type, "payload": outbound}, user_id, device_id,
                                )
                    elif event_type == PLAN_CREATE_EVENT:
                        # Any foreground device that advertises plan_create_requests may create the Plan.
                        outbound = outbound_plan_create_event(payload)
                        for device_id in (manager.get_connections_for_user(user_id) if outbound else []):
                            if manager.can_execute_plan_create(user_id, device_id):
                                await manager.send_personal_message(
                                    {"type": event_type, "payload": outbound}, user_id, device_id,
                                )
                    elif event_type in ("focus_mode_activated", "focus_mode_pending"):
                        # Focus mode was auto-confirmed after countdown. Push the activation
                        # event to all connected devices so the client can update its local
                        # metadata (e.g., context menu focus indicator) in real-time.
                        chat_id = payload.get("chat_id")
                        focus_id = payload.get("focus_id")
                        
                        if chat_id and focus_id:
                            user_connections = manager.get_connections_for_user(user_id)
                            if user_connections:
                                device_ids = list(user_connections.keys())
                                for device_id in device_ids:
                                    try:
                                        pending_fields = {}
                                        if event_type == "focus_mode_pending":
                                            pending_fields = {"embed_id": payload.get("embed_id"),
                                                              "expires_at": payload.get("expires_at")}
                                            policy = payload.get("activation_policy")
                                            if policy in {"delayed", "immediate", "approval"}:
                                                pending_fields["activation_policy"] = policy
                                            selected = payload.get("selected_specialist")
                                            if (isinstance(selected, dict)
                                                    and all(isinstance(selected.get(key), str) for key in
                                                            ("focus_id", "item_id", "revision", "title"))
                                                    and selected["focus_id"].startswith("project-focus:")
                                                    and len(selected["focus_id"]) <= 128
                                                    and len(selected["item_id"]) <= 128
                                                    and len(selected["revision"]) == 64
                                                    and len(selected["title"]) <= 180):
                                                pending_fields["selected_specialist"] = {
                                                    key: selected[key] for key in ("focus_id", "item_id", "revision", "title")}
                                            if payload.get("selected_specialists") and isinstance(focus_id, str) and focus_id.startswith("project-"):
                                                from backend.core.api.app.services.project_focus_request_service import (
                                                    project_specialist_selection,
                                                )
                                                selected_group = project_specialist_selection(
                                                    payload["selected_specialists"], focus_id.removeprefix("project-"),
                                                )
                                                if len(selected_group) > 1:
                                                    pending_fields["selected_specialists"] = selected_group
                                        await manager.send_personal_message(
                                            {
                                                "type": event_type,
                                                "payload": {
                                                    "chat_id": chat_id,
                                                    "focus_id": focus_id,
                                                    **pending_fields,
                                                }
                                            },
                                            user_id,
                                            device_id
                                        )
                                    except Exception as e:
                                        logger.error(f"Redis Listener: FAILED to send focus_mode_activated to device {device_id[:12]}...: {e}")
                                logger.info(f"Redis Listener: Sent focus_mode_activated to user {user_id} for chat {chat_id} (focus: {focus_id})")
                            else:
                                logger.debug(f"Redis Listener: User {user_id} has no active connections for focus_mode_activated event")
                    elif event_type == "dismiss_app_settings_memories_dialog":
                        # User sent a new message without responding to the permission dialog
                        # Auto-reject the previous request and tell client to dismiss the dialog
                        chat_id = payload.get("chat_id")
                        request_id = payload.get("request_id")
                        reason = payload.get("reason", "unknown")
                        message_id = payload.get("message_id")
                        
                        if chat_id:
                            user_connections = manager.get_connections_for_user(user_id)
                            if user_connections:
                                # Send to ALL connected devices (dialog may be shown on any)
                                for device_id in user_connections.keys():
                                    await manager.send_personal_message(
                                        {
                                            "type": "dismiss_app_settings_memories_dialog",
                                            "payload": {
                                                "chat_id": chat_id,
                                                "request_id": request_id,
                                                "reason": reason,
                                                "message_id": message_id
                                            }
                                        },
                                        user_id,
                                        device_id
                                    )
                                logger.info(f"Redis Listener: Sent dismiss_app_settings_memories_dialog to user {user_id} for chat {chat_id} (reason: {reason})")
                            else:
                                logger.debug(f"Redis Listener: User {user_id} has no active connections for dismiss event")
                    else:
                        logger.warning(f"Redis Listener: Unknown event_type '{event_type}' for user {user_id}.")
                else:
                    logger.warning(f"Redis Listener: Could not parse user_id from channel: {channel_str}")

            elif message and message.get("error") == "json_decode_error":
                logger.error(
                    "Redis Listener: JSON decode error from channel "
                    f"'{message.get('channel')}' (data_summary={_safe_payload_summary(message.get('data'))})"
                )
            elif message:
                logger.debug(
                    "Redis Listener: Received non-data message or timeout "
                    f"(summary: {_safe_payload_summary(message)})"
                )

        except Exception as e:
            logger.error(f"Redis Listener: Error processing message: {e}", exc_info=True)
            await asyncio.sleep(1) # Prevent tight loop on continuous errors


async def listen_for_ai_chat_streams(app: FastAPI):
    """Listens to Redis Pub/Sub for AI chat stream events and forwards them to relevant users."""
    if not hasattr(app.state, 'cache_service'):
        logger.critical("Cache service not found on app.state. AI chat stream listener cannot start.")
        return
    
    cache_service: CacheService = app.state.cache_service
    directus_service: DirectusService | None = getattr(app.state, "directus_service", None)
    logger.debug("Starting Redis Pub/Sub listener for AI chat stream events (channel: chat_stream::*)...")

    await cache_service.client # Ensure connection

    async for message in cache_service.subscribe_to_channel("chat_stream::*"): # Subscribes to chat_stream::{chat_id}
        logger.debug(
            "AI Stream Listener: Received pubsub message on chat_stream::* "
            f"(summary: {_safe_payload_summary(message)})"
        )
        try:
            if message and isinstance(message.get("data"), dict):
                # The 'data' field from cache_service.subscribe_to_channel is already a dict if it was JSON
                redis_payload = message["data"]
                redis_channel_name = message.get("channel", "") # e.g., "chat_stream::some_chat_id"

                if redis_payload.get("type") == "assistant_speech_audio":
                    # Internal transient bytes: authenticated exact live-call
                    # session only. Never use active-chat/public/sync routing or
                    # the content-free assistant_speech_status whitelist below.
                    from backend.shared.python_utils.assistant_speech_audio import route_assistant_speech_audio
                    audio_route = await route_assistant_speech_audio(
                        envelope=redis_payload, channel=redis_channel_name,
                        manager=manager, cache=cache_service,
                    )
                    if audio_route != "delivered":
                        logger.debug("AI Stream Listener: Speech audio not delivered category=%s", audio_route)
                    continue
                
                # Validate payload structure (basic check)
                if not all(k in redis_payload for k in ["type", "chat_id", "user_id_hash", "message_id"]):
                    logger.warning(
                        "AI Stream Listener: Received malformed payload on channel "
                        f"'{redis_channel_name}' (summary: {_safe_payload_summary(redis_payload)})"
                    )
                    continue

                event_type = redis_payload.get("type")
                if event_type in ("spawn_sub_chats", "sub_chat_confirmation_required", "awaiting_sub_chats_completion", "sub_chat_completed", "sub_chat_progress", "awaiting_user_input", "recovery_output_paused"):
                    user_id_uuid = redis_payload.get("user_id_uuid")
                    chat_id_from_payload = redis_payload.get("parent_id") or redis_payload.get("chat_id")
                    
                    if not user_id_uuid:
                        logger.warning(
                            f"AI Stream Listener: Missing user_id_uuid in sub-chat payload from channel "
                            f"'{redis_channel_name}' (summary: {_safe_payload_summary(redis_payload)})"
                        )
                        continue
                    
                    user_connections = manager.get_connections_for_user(user_id_uuid)
                    if event_type == "awaiting_user_input":
                        for device_hash, websocket_conn in user_connections.items():
                            await manager.send_personal_message(
                                message={"type": event_type, "payload": redis_payload},
                                user_id=user_id_uuid,
                                device_fingerprint_hash=device_hash
                            )
                            logger.info(f"AI Stream Listener: Forwarded '{event_type}' to {user_id_uuid}/{device_hash}")

                        if not manager.is_user_active(user_id_uuid):
                            question_preview = redis_payload.get("question") or "A sub-chat needs your input."
                            await _send_push_notification_if_enabled(
                                app=app,
                                user_id=user_id_uuid,
                                chat_id=redis_payload.get("chat_id"),
                                response_preview=question_preview,
                            )
                        continue

                    for device_hash, websocket_conn in user_connections.items():
                        if not manager.is_connection_completion_capable(user_id_uuid, device_hash):
                            logger.debug(
                                f"AI Stream Listener: Skipping backgrounded/non-completion-capable device {user_id_uuid}/{device_hash}."
                            )
                            continue
                        active_chat_on_device = manager.get_active_chat(user_id_uuid, device_hash)
                        if chat_id_from_payload == active_chat_on_device:
                            await manager.send_personal_message(
                                message={"type": event_type, "payload": redis_payload},
                                user_id=user_id_uuid,
                                device_fingerprint_hash=device_hash
                            )
                            logger.info(f"AI Stream Listener: Forwarded '{event_type}' to active chat on {user_id_uuid}/{device_hash}")
                    continue

                if event_type in {"assistant_speech_status", "assistant_speech_acknowledgement"}:
                    chat_id = redis_payload["chat_id"]
                    message_id = redis_payload["message_id"]
                    user_id_hash = redis_payload["user_id_hash"]
                    speech_payload = redis_payload.get("payload")
                    if not isinstance(speech_payload, dict):
                        logger.warning(
                            "AI Stream Listener: Malformed assistant speech event on channel "
                            f"'{redis_channel_name}' (summary: {_safe_payload_summary(redis_payload)})"
                        )
                        continue
                    if (
                        event_type == "assistant_speech_status"
                        and speech_payload.get("status") not in SAFE_ASSISTANT_SPEECH_STATUSES
                    ):
                        logger.warning(
                            "AI Stream Listener: Invalid assistant speech status on channel "
                            f"'{redis_channel_name}' (summary: {_safe_payload_summary(redis_payload)})"
                        )
                        continue
                    if event_type == "assistant_speech_acknowledgement" and (
                        not isinstance(speech_payload.get("clip_id"), str)
                        or not str(speech_payload.get("audio_url") or "").startswith(
                            "/audio/assistant-acknowledgements/"
                        )
                    ):
                        logger.warning(
                            "AI Stream Listener: Invalid assistant speech acknowledgement on channel "
                            f"'{redis_channel_name}' (summary: {_safe_payload_summary(redis_payload)})"
                        )
                        continue
                    owner_ids = [
                        connected_user_id
                        for connected_user_id in manager.active_connections
                        if hashlib.sha256(connected_user_id.encode()).hexdigest() == user_id_hash
                    ]
                    if len(owner_ids) != 1:
                        logger.warning(
                            "AI Stream Listener: Could not uniquely route assistant speech event "
                            f"for chat {chat_id}."
                        )
                        continue
                    safe_fields = (
                        SAFE_ASSISTANT_SPEECH_STATUS_FIELDS
                        if event_type == "assistant_speech_status"
                        else SAFE_ASSISTANT_SPEECH_ACKNOWLEDGEMENT_FIELDS
                    )
                    client_payload = {
                        "chat_id": chat_id,
                        "message_id": message_id,
                        **{
                            field: speech_payload[field]
                            for field in safe_fields
                            if field in speech_payload
                        },
                    }
                    if (event_type == "assistant_speech_acknowledgement" and speech_payload.get("voice_call_id")
                            and speech_payload.get("work_cue") is True):
                        client_payload["work_cue"] = True
                    if event_type == "assistant_speech_status" and speech_payload.get("status") == "sealed":
                        from backend.shared.python_utils.assistant_speech_audio import validate_assistant_speech_sealed_segments
                        try:
                            client_payload["segments"] = validate_assistant_speech_sealed_segments(speech_payload)
                        except ValueError:
                            logger.warning("AI Stream Listener: Invalid sealed speech membership")
                            continue
                    owner_id = owner_ids[0]
                    call_id = speech_payload.get("voice_call_id")
                    call_session = None
                    if call_id is not None:
                        from backend.shared.python_utils.voice_call_registry import active_call_session
                        try:
                            call_session = await active_call_session(
                                cache_service, user_id=owner_id, chat_id=chat_id, call_id=call_id,
                            )
                        except Exception as exc:
                            logger.warning("AI Stream Listener: Call speech authority unavailable category=%s",
                                           type(exc).__name__)
                            continue
                        if call_session is None:
                            continue
                    for device_hash, connection in manager.get_connections_for_user(owner_id).items():
                        if call_id is not None:
                            # A minimized call keeps its audio owner independently
                            # from visible-chat navigation and other signed-in devices.
                            scope = getattr(connection, "scope", {})
                            if scope.get("voice_call_session_id") != call_session:
                                continue
                        elif chat_id != manager.get_active_chat(owner_id, device_hash):
                            continue
                        await manager.send_personal_message(
                            message={"type": event_type, "payload": client_payload},
                            user_id=owner_id,
                            device_fingerprint_hash=device_hash,
                        )
                    continue

                if event_type == "chat_orchestration_job_available":
                    # Job payloads stay Vault-encrypted in Redis; decrypt only to deliver
                    # to the owner's capable devices (first claim wins).
                    orchestration_user = redis_payload.get("user_id_uuid")
                    orchestration_job = redis_payload.get("job_id")
                    if orchestration_user and orchestration_job:
                        await offer_job_to_devices(
                            manager=manager, cache_service=cache_service,
                            encryption_service=app.state.encryption_service,
                            user_id=orchestration_user, job_id=orchestration_job,
                        )
                    continue

                if event_type == "memory_write_job_available":
                    # Cleartext Memory document for the owner's capable device(s) with this
                    # chat open only; the first claim wins (memory_write_tool.py).
                    user_id_uuid = redis_payload.get("user_id_uuid")
                    chat_id_from_payload = redis_payload.get("chat_id")
                    if not user_id_uuid or not chat_id_from_payload:
                        continue
                    payload = {key: value for key, value in redis_payload.items()
                               if key not in {"type", "user_id_uuid", "user_id_hash"}}
                    for device_hash in list(manager.get_connections_for_user(user_id_uuid)):
                        if (manager.supports_memory_write_jobs(user_id_uuid, device_hash)
                                and chat_id_from_payload == manager.get_active_chat(user_id_uuid, device_hash)):
                            await manager.send_personal_message(
                                message={"type": event_type, "payload": payload},
                                user_id=user_id_uuid,
                                device_fingerprint_hash=device_hash,
                            )
                    continue

                if event_type in ("task_event", "task_update_jobs_available"):
                    user_id_uuid = redis_payload.get("user_id_uuid")
                    chat_id_from_payload = redis_payload.get("chat_id")
                    if not user_id_uuid or not chat_id_from_payload:
                        logger.warning(
                            "AI Stream Listener: Malformed task payload on channel "
                            f"'{redis_channel_name}' (summary: {_safe_payload_summary(redis_payload)})"
                        )
                        continue
                    for device_hash, websocket_conn in manager.get_connections_for_user(user_id_uuid).items():
                        if not manager.supports_task_update_jobs(user_id_uuid, device_hash):
                            continue
                        if chat_id_from_payload == manager.get_active_chat(user_id_uuid, device_hash):
                            payload = {key: value for key, value in redis_payload.items() if key not in {"type", "user_id_uuid", "user_id_hash"}}
                            await manager.send_personal_message(
                                message={"type": event_type, "payload": payload},
                                user_id=user_id_uuid,
                                device_fingerprint_hash=device_hash,
                            )
                    continue

                elif event_type == "ai_message_chunk":
                    if redis_payload.get("is_final_chunk", False):
                        _trace_final_stream_delivery("final_received")
                    user_id_uuid = redis_payload.get("user_id_uuid") # Use UUID for ConnectionManager
                    user_id_hash_for_logging = redis_payload.get("user_id_hash") # Keep for logging if needed
                    chat_id_from_payload = redis_payload.get("chat_id")

                    if not user_id_uuid:
                        logger.warning(
                            "AI Stream Listener: Missing user_id_uuid in payload from channel "
                            f"'{redis_channel_name}' (summary: {_safe_payload_summary(redis_payload)})"
                        )
                        continue
                    
                    # CRITICAL: Skip WebSocket forwarding for external requests (REST API)
                    # These requests use the Redis stream for their own response, but we don't
                    # want them broadcasted to the web app's WebSockets.
                    if redis_payload.get("external_request"):
                        logger.debug(f"AI Stream Listener: External request detected for chat {chat_id_from_payload}. Skipping WebSocket broadcast.")
                        continue

                    snapshot_key = ai_stream_snapshot_cache_key(chat_id_from_payload)
                    if redis_payload.get("independent_reply") is True:
                        # Leave the foreground's reconnect snapshot alone. The
                        # separate durable turn recovers through its sealed job.
                        pass
                    elif redis_payload.get("is_final_chunk", False):
                        try:
                            if hasattr(cache_service, "delete"):
                                await cache_service.delete(snapshot_key)
                        except Exception as snapshot_error:
                            logger.debug(
                                f"AI Stream Listener: Failed to delete stream snapshot for chat {chat_id_from_payload}: {snapshot_error}"
                            )
                    else:
                        try:
                            await cache_service.set(
                                snapshot_key,
                                redis_payload,
                                ttl=AI_STREAM_SNAPSHOT_TTL_SECONDS,
                            )
                        except Exception as snapshot_error:
                            logger.debug(
                                f"AI Stream Listener: Failed to cache stream snapshot for chat {chat_id_from_payload}: {snapshot_error}"
                            )

                    logger.debug(f"AI Stream Listener: Received '{event_type}' for user_id_uuid {user_id_uuid} (hash: {user_id_hash_for_logging}), chat_id {chat_id_from_payload} from Redis channel '{redis_channel_name}'. Processing for selective forwarding.")
                    logger.debug(
                        "AI Stream Listener: Redis payload summary: "
                        f"{_safe_payload_summary(redis_payload)}"
                    )

                    # Iterate over all connections for this user (using UUID)
                    user_connections = list(manager.get_connections_for_user(user_id_uuid).items())
                    # Bound independent final discovery so a slow peer does not hold
                    # up another device, while preserving each peer's event order.
                    should_announce_final_recovery_job = (
                        directus_service is not None
                        and redis_payload.get("is_final_chunk", False)
                        and (
                            redis_payload.get("recovery_protocol_version") == 1
                            or redis_payload.get("recovery_provisional") is False
                        )
                    )

                    delivery_limit = asyncio.Semaphore(4)

                    # Devices that received this final reply while the chat was
                    # selected on a foreground socket (web/Apple viewer or a CLI/SDK
                    # send awaiting it). Keyed on actual delivery, not later state.
                    final_viewer_devices: set[str] = set()

                    async def deliver_to_device(device_ordinal: int, device_hash: str, websocket_conn: WebSocket) -> None:
                        def connection_ready() -> bool:
                            return (
                                manager.get_connections_for_user(user_id_uuid).get(device_hash) is websocket_conn
                                and manager.is_connection_completion_capable(user_id_uuid, device_hash)
                            )

                        async with delivery_limit:
                            final_sent = False
                            try:
                                if not connection_ready():
                                    if redis_payload.get("is_final_chunk", False):
                                        _trace_final_stream_delivery("final_send", device_ordinal, False)
                                    logger.debug(
                                        f"AI Stream Listener: Skipping backgrounded/non-completion-capable device {user_id_uuid}/{device_hash}."
                                    )
                                    return
                                if (redis_payload.get("independent_reply") is True
                                        and not supports_parallel_chat_turns(websocket_conn)):
                                    # Single-stream clients discover this separately encrypted turn
                                    # without changing their live foreground presentation.
                                    if should_announce_final_recovery_job:
                                        await _send_available_recovery_jobs_for_final_stream(
                                            manager=manager, directus_service=directus_service,
                                            user_id=user_id_uuid, user_id_hash=redis_payload.get("user_id_hash"),
                                            device_fingerprint_hash=device_hash, websocket=websocket_conn,
                                            device_ordinal=device_ordinal,
                                        )
                                    return
                                active_chat_on_device = manager.get_active_chat(user_id_uuid, device_hash)

                                if chat_id_from_payload == active_chat_on_device:
                                    # Check for errors in the stream content (both old "[ERROR:" format and new standardized format)
                                    full_content = redis_payload.get("full_content_so_far", "")
                                    standardized_error = "The AI service encountered an error while processing your request. Please try again in a moment."
                                    if full_content and isinstance(full_content, str):
                                        if "[ERROR" in full_content:
                                            logger.warning(
                                                "AI Stream Listener: Detected error marker in stream "
                                                f"for chat {chat_id_from_payload}. Replacing with generic key."
                                            )
                                            # Overwrite with a generic key for the frontend
                                            redis_payload["full_content_so_far"] = "chat.an_error_occured"
                                        elif full_content.strip() == standardized_error:
                                            # New standardized error format - already user-friendly, but convert to translation key for consistency
                                            logger.warning(f"AI Stream Listener: Detected standardized error in stream for chat {chat_id_from_payload}")
                                            redis_payload["full_content_so_far"] = "chat.an_error_occured"

                                    # The final frame lets the browser/test proceed to logout, so recovery
                                    # discovery must be ordered before it instead of racing in the background.
                                    if should_announce_final_recovery_job:
                                        if not await _send_available_recovery_jobs_for_final_stream(
                                            manager=manager,
                                            directus_service=directus_service,
                                            user_id=user_id_uuid,
                                            user_id_hash=redis_payload.get("user_id_hash"),
                                            device_fingerprint_hash=device_hash,
                                            websocket=websocket_conn, device_ordinal=device_ordinal,
                                        ):
                                            _trace_final_stream_delivery("final_send", device_ordinal, False)
                                            return

                                    if not connection_ready():
                                        if redis_payload.get("is_final_chunk", False):
                                            _trace_final_stream_delivery("final_send", device_ordinal, False)
                                        return
                                    # CRITICAL: Send immediately - websocket.send_json() is fast (just queues message)
                                    # This ensures chunks are forwarded as soon as they arrive from Redis
                                    sent = await manager.send_personal_message(
                                        message={"type": "ai_message_update", "payload": redis_payload},
                                        user_id=user_id_uuid, # Use UUID
                                        device_fingerprint_hash=device_hash,
                                        expected_websocket=websocket_conn,
                                    )
                                    if redis_payload.get("is_final_chunk", False):
                                        final_sent = sent is True
                                        _trace_final_stream_delivery("final_send", device_ordinal, final_sent)
                                        if final_sent:
                                            final_viewer_devices.add(device_hash)
                                    logger.debug(f"AI Stream Listener: Sent 'ai_message_update' to active chat on {user_id_uuid}/{device_hash} (seq: {redis_payload.get('sequence', 'unknown')}).")
                                else:
                                    # Chat is not active on this device.
                                    # For background processing: only send completed response when final marker arrives
                                    is_final_marker = redis_payload.get("is_final_chunk", False)

                                    if is_final_marker:
                                        # For inactive devices, send the completed AI response as a background update
                                        # This allows AI processing to continue in the background
                                        # Client will store the completed message and show it when the chat is opened

                                        # Check for errors in the stream content (same as active chat)
                                        full_content = redis_payload.get("full_content_so_far", "")
                                        standardized_error = "The AI service encountered an error while processing your request. Please try again in a moment."
                                        if full_content and isinstance(full_content, str):
                                            if "[ERROR" in full_content:
                                                logger.warning(
                                                    "AI Stream Listener: Detected error marker in background stream "
                                                    f"for chat {chat_id_from_payload}. Replacing with generic key."
                                                )
                                                # Overwrite with a generic key for the frontend
                                                full_content = "chat.an_error_occured"
                                            elif full_content.strip() == standardized_error:
                                                # New standardized error format - already user-friendly, but convert to translation key for consistency
                                                logger.warning(f"AI Stream Listener: Detected standardized error in background stream for chat {chat_id_from_payload}")
                                                full_content = "chat.an_error_occured"

                                        # The background final frame can also trigger logout/navigation, so
                                        # deliver recovery discovery first and let reconnects pick up any
                                        # lease released by logout.
                                        if should_announce_final_recovery_job:
                                            if not await _send_available_recovery_jobs_for_final_stream(
                                                manager=manager,
                                                directus_service=directus_service,
                                                user_id=user_id_uuid,
                                                user_id_hash=redis_payload.get("user_id_hash"),
                                                device_fingerprint_hash=device_hash,
                                                websocket=websocket_conn, device_ordinal=device_ordinal,
                                            ):
                                                _trace_final_stream_delivery("final_send", device_ordinal, False)
                                                return

                                        if not connection_ready():
                                            _trace_final_stream_delivery("final_send", device_ordinal, False)
                                            return
                                        # Send background completion event with full response
                                        background_completion_payload = {
                                            "chat_id": chat_id_from_payload,
                                            "message_id": redis_payload.get("message_id"), # AI's message ID
                                            "user_message_id": redis_payload.get("user_message_id"),
                                            "created_at": redis_payload.get("created_at"),
                                            "is_final_chunk": True,
                                            "task_id": redis_payload.get("task_id"),
                                            "full_content": full_content,
                                            "model_name": redis_payload.get("model_name"),
                                            "category": redis_payload.get("category"),
                                            "interrupted_by_soft_limit": redis_payload.get("interrupted_by_soft_limit", False),
                                            "interrupted_by_revocation": redis_payload.get("interrupted_by_revocation", False),
                                            "rejection_reason": redis_payload.get("rejection_reason"),
                                            "recovery_job_id": redis_payload.get("recovery_job_id"),
                                            "recovery_turn_id": redis_payload.get("recovery_turn_id"),
                                            "recovery_protocol_version": redis_payload.get("recovery_protocol_version"),
                                            **({"independent_reply": True} if redis_payload.get("independent_reply") is True else {}),
                                            "awaiting_focus_mode_continuation": redis_payload.get("awaiting_focus_mode_continuation", False),
                                            "is_focus_mode_continuation": redis_payload.get("is_focus_mode_continuation", False),
                                            "is_sub_chat_continuation": redis_payload.get("is_sub_chat_continuation", False),
                                            "is_async_skill_continuation": redis_payload.get("is_async_skill_continuation", False),
                                            "original_user_message_id": redis_payload.get("original_user_message_id"),
                                            "async_skill_task_id": redis_payload.get("async_skill_task_id"),
                                            "awaiting_async_skill_continuation": redis_payload.get("awaiting_async_skill_continuation", False),
                                        }
                                        sent = await manager.send_personal_message(
                                            message={"type": "ai_background_response_completed", "payload": background_completion_payload},
                                            user_id=user_id_uuid,
                                            device_fingerprint_hash=device_hash,
                                            expected_websocket=websocket_conn,
                                        )
                                        final_sent = sent is True
                                        _trace_final_stream_delivery("final_send", device_ordinal, final_sent)
                                        logger.debug(f"AI Stream Listener: Sent 'ai_background_response_completed' to inactive chat device {user_id_uuid}/{device_hash}.")

                                        # Also send typing ended event for UI cleanup
                                        typing_ended_payload = {
                                            "chat_id": chat_id_from_payload,
                                            "message_id": redis_payload.get("message_id") # AI's message ID
                                        }
                                        await manager.send_personal_message(
                                             message={"type": "ai_typing_ended", "payload": typing_ended_payload},
                                             user_id=user_id_uuid, # Use UUID
                                             device_fingerprint_hash=device_hash,
                                             expected_websocket=websocket_conn,
                                        )
                                        logger.debug(f"AI Stream Listener: Sent 'ai_typing_ended' for chat {chat_id_from_payload} to inactive device {user_id_uuid}/{device_hash}.")
                            except Exception as exc:
                                # One peer's discovery/transport failure must not
                                # abort completion delivery to the remaining peers.
                                if redis_payload.get("is_final_chunk", False) and not final_sent:
                                    _trace_final_stream_delivery("final_send", device_ordinal, False, exc)
                                logger.warning("AI Stream Listener: Device delivery failed")

                    if redis_payload.get("is_final_chunk", False):
                        await asyncio.gather(*(
                            deliver_to_device(ordinal, device_hash, websocket_conn)
                            for ordinal, (device_hash, websocket_conn) in enumerate(user_connections, 1)
                        ))
                    else:
                        for ordinal, (device_hash, websocket_conn) in enumerate(user_connections, 1):
                            await deliver_to_device(ordinal, device_hash, websocket_conn)

                    # =====================================================================
                    # Completed messages queue IDs only. The worker independently
                    # rechecks human presence, consent and viewed state after grace.
                    # =====================================================================
                    if email_eligible_completion(redis_payload):
                        await _send_offline_email_notification(
                            app=app, user_id=user_id_uuid, chat_id=chat_id_from_payload,
                            response_preview=redis_payload.get("full_content_so_far", ""),
                            message_id=redis_payload.get("message_id"),
                            sender_name="Mate",
                            chat_title=redis_payload.get("chat_title"),
                            mate_category=redis_payload.get("category"),
                            viewing_connection=bool(final_viewer_devices),
                            task_id=redis_payload.get("task_id"),
                        )
                    if may_notify_when_unseen(redis_payload):
                        # Notify unless a foreground client is visibly viewing this chat.
                        # A hidden/background tab may keep its WebSocket open, but it
                        # should not suppress iOS/browser push for completed work.
                        if not final_viewer_devices and not manager.has_foreground_connection_for_chat(
                            user_id_uuid, chat_id_from_payload,
                        ):
                            asyncio.create_task(
                                _check_user_offline_and_send_email(
                                    app=app,
                                    manager=manager,
                                    user_id=user_id_uuid,
                                    chat_id=chat_id_from_payload,
                                    response_preview=redis_payload.get("full_content_so_far", ""),
                                    task_id=redis_payload.get("task_id"),
                                    message_id=redis_payload.get("message_id"),
                                    max_attempts=3,
                                    delay_seconds=5,
                                    model_name=redis_payload.get("model_name"),
                                    category=redis_payload.get("category"),
                                    chat_title=redis_payload.get("chat_title"),
                                )
                            )
                else:
                    logger.warning(f"AI Stream Listener: Unknown event_type '{event_type}' on channel '{redis_channel_name}'.")
            
            elif message and message.get("error") == "json_decode_error":
                logger.error(
                    "AI Stream Listener: JSON decode error from channel "
                    f"'{message.get('channel')}' (data_summary={_safe_payload_summary(message.get('data'))})"
                )
            elif message:
                # This can happen on initial subscription confirmation or if non-JSON data is published.
                logger.debug(
                    "AI Stream Listener: Received non-data message or confirmation "
                    f"(summary: {_safe_payload_summary(message)})"
                )

        except Exception as e:
            logger.error(f"AI Stream Listener: Error processing message: {e}", exc_info=True)
            await asyncio.sleep(1) # Prevent tight loop on continuous errors


async def listen_for_ai_thinking_streams(app: FastAPI):
    """
    Listens to Redis Pub/Sub for AI thinking/reasoning stream events from thinking models
    (Gemini 2.5+, Anthropic Claude with extended thinking) and forwards them to relevant users.
    
    Thinking content is streamed to a separate channel (chat_stream_thinking::{chat_id})
    from the main response channel. This allows the frontend to:
    - Display a collapsible "Thinking..." section in the UI
    - Store thinking content separately (encrypted)
    - Show real-time thinking progress during streaming
    
    Event types:
    - thinking_chunk: Partial thinking content (streamed paragraph by paragraph)
    - thinking_complete: Thinking finished (includes signature and token count)
    """
    if not hasattr(app.state, 'cache_service'):
        logger.critical("Cache service not found on app.state. AI thinking stream listener cannot start.")
        return
    
    cache_service: CacheService = app.state.cache_service
    logger.debug("Starting Redis Pub/Sub listener for AI thinking stream events (channel: chat_stream_thinking::*)...")

    await cache_service.client  # Ensure connection

    async for message in cache_service.subscribe_to_channel("chat_stream_thinking::*"):
        logger.debug(
            "AI Thinking Stream Listener: Received pubsub message on chat_stream_thinking::* "
            f"(summary: {_safe_payload_summary(message)})"
        )
        try:
            if message and isinstance(message.get("data"), dict):
                redis_payload = message["data"]
                redis_channel_name = message.get("channel", "")  # e.g., "chat_stream_thinking::some_chat_id"
                
                # Validate payload structure
                if not all(k in redis_payload for k in ["type", "chat_id", "user_id_hash", "message_id"]):
                    logger.warning(
                        "AI Thinking Stream Listener: Received malformed payload on channel "
                        f"'{redis_channel_name}' (summary: {_safe_payload_summary(redis_payload)})"
                    )
                    continue

                event_type = redis_payload.get("type")
                user_id_uuid = redis_payload.get("user_id_uuid")
                user_id_hash_for_logging = redis_payload.get("user_id_hash")
                chat_id_from_payload = redis_payload.get("chat_id")
                task_id = redis_payload.get("task_id")

                if not user_id_uuid:
                    logger.warning(
                        "AI Thinking Stream Listener: Missing user_id_uuid in payload from channel "
                        f"'{redis_channel_name}' (summary: {_safe_payload_summary(redis_payload)})"
                    )
                    continue
                
                # CRITICAL: Skip WebSocket forwarding for external requests (REST API)
                if redis_payload.get("external_request"):
                    logger.debug(f"AI Thinking Stream Listener: External request detected for chat {chat_id_from_payload}. Skipping WebSocket broadcast.")
                    continue
                
                logger.debug(f"AI Thinking Stream Listener: Received '{event_type}' for user_id_uuid {user_id_uuid} (hash: {user_id_hash_for_logging}), chat_id {chat_id_from_payload}")

                if event_type == "thinking_chunk":
                    # Broadcast thinking chunks to ALL devices for this user.
                    # This ensures background tabs can persist thinking content for later viewing.
                    user_connections = manager.get_connections_for_user(user_id_uuid)
                    for device_hash, websocket_conn in user_connections.items():
                        thinking_chunk_payload = {
                            "task_id": task_id,
                            "message_id": redis_payload.get("message_id"),
                            "chat_id": chat_id_from_payload,
                            "content": redis_payload.get("content", ""),
                        }
                        await manager.send_personal_message(
                            message={"type": "thinking_chunk", "payload": thinking_chunk_payload},
                            user_id=user_id_uuid,
                            device_fingerprint_hash=device_hash
                        )
                        logger.debug(
                            f"AI Thinking Stream Listener: Sent 'thinking_chunk' to {user_id_uuid}/{device_hash} "
                            f"({len(thinking_chunk_payload.get('content', ''))} chars)"
                        )
                
                elif event_type == "thinking_complete":
                    # Broadcast thinking completion to ALL devices for this user.
                    user_connections = manager.get_connections_for_user(user_id_uuid)
                    for device_hash, websocket_conn in user_connections.items():
                        thinking_complete_payload = {
                            "task_id": task_id,
                            "message_id": redis_payload.get("message_id"),
                            "chat_id": chat_id_from_payload,
                            "signature": redis_payload.get("signature"),
                            "total_tokens": redis_payload.get("total_tokens"),
                        }
                        await manager.send_personal_message(
                            message={"type": "thinking_complete", "payload": thinking_complete_payload},
                            user_id=user_id_uuid,
                            device_fingerprint_hash=device_hash
                        )
                        logger.debug(f"AI Thinking Stream Listener: Sent 'thinking_complete' to {user_id_uuid}/{device_hash}")
                
                else:
                    logger.warning(f"AI Thinking Stream Listener: Unknown event_type '{event_type}' on channel '{redis_channel_name}'.")
            
            elif message and message.get("error") == "json_decode_error":
                logger.error(
                    "AI Thinking Stream Listener: JSON decode error from channel "
                    f"'{message.get('channel')}' (data_summary={_safe_payload_summary(message.get('data'))})"
                )
            elif message:
                logger.debug(
                    "AI Thinking Stream Listener: Received non-data message or confirmation "
                    f"(summary: {_safe_payload_summary(message)})"
                )

        except Exception as e:
            logger.error(f"AI Thinking Stream Listener: Error processing message: {e}", exc_info=True)
            await asyncio.sleep(1)  # Prevent tight loop on continuous errors


async def listen_for_ai_typing_indicator_events(app: FastAPI):
    """Listens to Redis Pub/Sub for AI processing started events to send typing indicators."""
    if not hasattr(app.state, 'cache_service'):
        logger.critical("Cache service not found on app.state. AI typing indicator listener cannot start.")
        return
    
    cache_service: CacheService = app.state.cache_service
    logger.debug("Starting Redis Pub/Sub listener for AI typing indicator events (channel: ai_typing_indicator_events::*)...")

    await cache_service.client # Ensure connection

    async for message in cache_service.subscribe_to_channel("ai_typing_indicator_events::*"):
        logger.debug(
            "AI Typing Indicator Listener: Received pubsub message on ai_typing_indicator_events::* "
            f"(summary: {_safe_payload_summary(message)})"
        )
        try:
            if message and isinstance(message.get("data"), dict):
                redis_payload = message["data"]
                redis_channel_name = message.get("channel", "")
                
                # CRITICAL: Skip WebSocket forwarding for external requests (REST API)
                if redis_payload.get("external_request"):
                    logger.debug("AI Typing Indicator Listener: External request detected. Skipping WebSocket broadcast.")
                    continue
                
                internal_event_type = redis_payload.get("type")

                if internal_event_type == "chat_typed_metadata_recovery_available":
                    owner_hash = redis_payload.get("user_id_hash")
                    for owner_id in list(manager.active_connections):
                        if hashlib.sha256(owner_id.encode()).hexdigest() != owner_hash:
                            continue
                        for device_hash in manager.get_connections_for_user(owner_id):
                            await send_available_recovery_outputs(
                                manager=manager, directus_service=app.state.directus_service,
                                user_id=owner_id, user_id_hash=owner_hash,
                                device_fingerprint_hash=device_hash,
                            )
                    continue

                if internal_event_type == "chat_metadata_recovery_available":
                    owner_hash = redis_payload.get("user_id_hash")
                    job = redis_payload.get("metadata_recovery_job")
                    if isinstance(job, dict):
                        for owner_id in list(manager.active_connections):
                            if hashlib.sha256(owner_id.encode()).hexdigest() != owner_hash:
                                continue
                            for device_hash in manager.get_connections_for_user(owner_id):
                                if manager.supports_chat_metadata_recovery(owner_id, device_hash):
                                    await manager.send_personal_message({"type": "metadata_jobs_available",
                                        "payload": {"jobs": [job]}}, owner_id, device_hash)
                    continue

                # Handle ai_processing_started_event (typing indicator)
                if internal_event_type == "ai_processing_started_event":
                    client_event_name = redis_payload.get("event_for_client") # Should be "ai_typing_started"
                    user_id_uuid = redis_payload.get("user_id_uuid")
                    user_id_hash_for_logging = redis_payload.get("user_id_hash")
                    chat_id = redis_payload.get("chat_id")
                    ai_task_id = redis_payload.get("task_id") # This is the AI's message_id
                    user_message_id = redis_payload.get("user_message_id")
                    category = redis_payload.get("category")
                    model_name = redis_payload.get("model_name") # Extract model_name
                    provider_name = redis_payload.get("provider_name") # Extract provider_name (e.g., "Anthropic API", "Cerebras")
                    server_region = redis_payload.get("server_region") # Extract server region (e.g., "EU", "US", "APAC")
                    title = redis_payload.get("title") # Extract title

                    # Title is optional in the payload for now, but other fields are essential
                    if not all([client_event_name, user_id_uuid, chat_id, ai_task_id, user_message_id, category]):
                        logger.warning(
                            "AI Typing Listener: Malformed payload on channel "
                            f"'{redis_channel_name}' (missing essential fields; "
                            f"summary: {_safe_payload_summary(redis_payload)})"
                        )
                        continue

                    logger.debug(
                        f"AI Typing Listener: Received '{internal_event_type}' for user_id_uuid {user_id_uuid} "
                        f"(hash: {user_id_hash_for_logging}) from Redis channel '{redis_channel_name}'. "
                        f"Forwarding as '{client_event_name}'. Category: {category}, Model Name: {model_name}, "
                        f"Provider Name: {provider_name}, Server Region: {server_region}, "
                        f"title_present={bool(title)}, title_length={len(title) if isinstance(title, str) else 0}"
                    )

                    client_payload = {
                        "chat_id": chat_id,
                        "message_id": ai_task_id, # AI's message ID
                        # The running task, so every device can stop it and match its final.
                        "task_id": ai_task_id,
                        "user_message_id": user_message_id,
                        "turn_id": redis_payload.get("turn_id"),
                        "category": category,
                        "model_name": model_name, # Include model_name in the client payload
                        "provider_name": provider_name, # Include provider_name in the client payload (e.g., "Anthropic API", "Cerebras")
                        "server_region": server_region, # Include server region in the client payload (e.g., "EU", "US", "APAC")
                        "title": title, # Include title in the client payload
                        "icon_names": redis_payload.get("icon_names", []), # Include icon names in the client payload
                        # CRITICAL: Include is_continuation flag so client knows to skip re-persisting the user message
                        # When True, this is a continuation after app settings/memories confirmation - user message already persisted
                        "is_continuation": redis_payload.get("is_continuation", False),
                        # CRITICAL: Forward encrypted_chat_key so secondary devices can pre-cache
                        # the correct key (K1) and avoid generating a different key (K2).
                        # Without this, the key race condition in encrypted_chat_metadata_handler
                        # can corrupt the chat's encryption key permanently. (OPE-109)
                        "encrypted_chat_key": redis_payload.get("encrypted_chat_key"),
                    }
                    if client_event_name == "ai_typing_ended":
                        # Only the task that released its active marker may end the
                        # corresponding client turn. Never forward exception text.
                        client_payload["task_id"] = ai_task_id
                        if redis_payload.get("terminal_failure_code") == "client_context_unavailable":
                            client_payload["terminal_failure_code"] = "client_context_unavailable"


                    # This event should go to all devices of the user, as it's a UI update.
                    await _deliver_metadata_event(manager, user_id_uuid, client_event_name,
                                                  client_payload, redis_payload.get("metadata_recovery_job"))
                    logger.debug(
                        f"AI Typing Listener: Broadcasted '{client_event_name}' to user {user_id_uuid} "
                        f"with payload summary: {_safe_payload_summary(client_payload)}"
                    )

                # Handle post_processing_completed event
                elif internal_event_type == "post_processing_completed":
                    client_event_name = redis_payload.get("event_for_client") # Should be "post_processing_completed"
                    user_id_uuid = redis_payload.get("user_id_uuid")
                    user_id_hash_for_logging = redis_payload.get("user_id_hash")
                    chat_id = redis_payload.get("chat_id")
                    task_id = redis_payload.get("task_id")

                    if not all([client_event_name, user_id_uuid, chat_id, task_id]):
                        logger.warning(
                            "AI Typing Listener: Malformed post_processing_completed payload on channel "
                            f"'{redis_channel_name}' (summary: {_safe_payload_summary(redis_payload)})"
                        )
                        continue

                    logger.info(f"AI Typing Listener: Received '{internal_event_type}' for user_id_uuid {user_id_uuid} (hash: {user_id_hash_for_logging}) from Redis channel '{redis_channel_name}'. Forwarding as '{client_event_name}'.")

                    # Forward entire payload to client (includes suggestions, summary, tags)
                    client_payload = {
                        "chat_id": chat_id,
                        "task_id": task_id,
                        "turn_id": redis_payload.get("turn_id"),
                        "user_message_id": redis_payload.get("user_message_id"),
                        "follow_up_request_suggestions": redis_payload.get("follow_up_request_suggestions", []),
                        "new_chat_request_suggestions": redis_payload.get("new_chat_request_suggestions", []),
                        "chat_summary": redis_payload.get("chat_summary", ""),
                        "chat_tags": redis_payload.get("chat_tags", []),
                        "harmful_response": redis_payload.get("harmful_response", 0.0),
                        "top_recommended_apps_for_user": redis_payload.get("top_recommended_apps_for_user", []),
                        "recommendations": redis_payload.get("recommendations", []),
                        "source_title_v": redis_payload.get("source_title_v"),
                        "source_metadata_v": redis_payload.get("source_metadata_v"),
                    }

                    # Notification headline ("✅ summary") for the user's own open clients: the
                    # in-app chat notice shows it instead of a reply excerpt. Absent when the
                    # model gave no usable type/summary (the client then keeps its fallback).
                    from backend.apps.ai.processing.notification_summary import headline_or_none
                    headline = headline_or_none(redis_payload.get("notification_type"), redis_payload.get("notification_summary"))
                    if headline:
                        client_payload["notification_headline"] = headline

                    # OPE-265: Include updated title when post-processing detected conversation drift
                    updated_title = redis_payload.get("updated_chat_title")
                    if updated_title:
                        client_payload["updated_chat_title"] = updated_title

                    await _deliver_metadata_event(manager, user_id_uuid, client_event_name,
                                                  client_payload, redis_payload.get("metadata_recovery_job"))
                    logger.info(f"AI Typing Listener: Broadcasted '{client_event_name}' to user {user_id_uuid} with {len(client_payload.get('follow_up_request_suggestions', []))} follow-up suggestions")

                    # Seal the generated title for a push of a chat that had none at send time.
                    if updated_title:
                        from backend.core.api.app.services.notification_headline_handoff import stage_title
                        try:
                            await stage_title(
                                cache_service=app.state.cache_service, directus_service=app.state.directus_service,
                                encryption_service=app.state.encryption_service,
                                user_id=user_id_uuid, chat_id=chat_id, task_id=task_id, title=updated_title,
                            )
                        except Exception as exc:
                            logger.warning(f"AI Typing Listener: Could not stage notification title ({type(exc).__name__})")

                    # Seal the notification type/summary for the push and email paths.
                    # Optional enhancement: a failure leaves the generic notification text.
                    if redis_payload.get("notification_summary"):
                        from backend.core.api.app.services.notification_headline_handoff import stage_headline
                        try:
                            await stage_headline(
                                cache_service=app.state.cache_service, directus_service=app.state.directus_service,
                                encryption_service=app.state.encryption_service,
                                user_id=user_id_uuid, chat_id=chat_id, task_id=task_id,
                                notification_type=redis_payload.get("notification_type"),
                                summary=redis_payload.get("notification_summary"),
                            )
                        except Exception as exc:
                            logger.warning(f"AI Typing Listener: Could not stage notification headline ({type(exc).__name__}); generic text will be used")

                # Handle assistant_answer_withdrawn: the client replaces the answer with the notice
                elif internal_event_type == "assistant_answer_withdrawn":
                    user_id_uuid = redis_payload.get("user_id_uuid")
                    chat_id = redis_payload.get("chat_id")
                    message_id = redis_payload.get("message_id")
                    if not all([user_id_uuid, chat_id, message_id, redis_payload.get("reason"), redis_payload.get("notice_text")]):
                        logger.warning(
                            "AI Typing Listener: Malformed assistant_answer_withdrawn payload on channel "
                            f"'{redis_channel_name}' (summary: {_safe_payload_summary(redis_payload)})"
                        )
                        continue
                    client_payload = {
                        "chat_id": chat_id,
                        "task_id": redis_payload.get("task_id"),
                        "message_id": message_id,
                        "reason": redis_payload["reason"],
                        "notice_text": redis_payload["notice_text"],
                    }
                    await _deliver_metadata_event(manager, user_id_uuid, "assistant_answer_withdrawn",
                                                  client_payload, None)
                    logger.info(f"AI Typing Listener: Broadcasted 'assistant_answer_withdrawn' to user {user_id_uuid}")

                # Handle skill_execution_status event
                elif internal_event_type == "skill_execution_status":
                    client_event_name = redis_payload.get("event_for_client") # Should be "skill_execution_status"
                    user_id_uuid = redis_payload.get("user_id_uuid")
                    user_id_hash_for_logging = redis_payload.get("user_id_hash")
                    chat_id = redis_payload.get("chat_id")
                    message_id = redis_payload.get("message_id")
                    task_id = redis_payload.get("task_id")
                    app_id = redis_payload.get("app_id")
                    skill_id = redis_payload.get("skill_id")
                    status = redis_payload.get("status")
                    preview_data = redis_payload.get("preview_data", {})

                    if not all([client_event_name, user_id_uuid, chat_id, message_id, task_id, app_id, skill_id, status]):
                        logger.warning(
                            "AI Typing Listener: Malformed skill_execution_status payload on channel "
                            f"'{redis_channel_name}' (summary: {_safe_payload_summary(redis_payload)})"
                        )
                        continue

                    logger.info(
                        f"AI Typing Listener: Received '{internal_event_type}' for user_id_uuid {user_id_uuid} "
                        f"(hash: {user_id_hash_for_logging}) from Redis channel '{redis_channel_name}'. "
                        f"Forwarding as '{client_event_name}'. Skill: {app_id}.{skill_id}, Status: {status}"
                    )

                    # Construct client payload matching frontend SkillExecutionStatusUpdatePayload interface
                    client_payload = {
                        "chat_id": chat_id,
                        "message_id": message_id,
                        "task_id": task_id,
                        "app_id": app_id,
                        "skill_id": skill_id,
                        "status": status,
                        "preview_data": preview_data
                    }

                    # Add error if present
                    if "error" in redis_payload:
                        client_payload["error"] = redis_payload["error"]

                    await manager.broadcast_to_user_specific_event(
                        user_id=user_id_uuid,
                        event_name=client_event_name, # "skill_execution_status"
                        payload=client_payload
                    )
                    logger.debug(f"AI Typing Listener: Broadcasted '{client_event_name}' to user {user_id_uuid} for skill {app_id}.{skill_id} with status {status}")

                # Handle chat_compression_started event
                # Published by the AI worker when compression is triggered for a long chat.
                # Frontend uses this to show a "Compressing chat..." indicator.
                elif internal_event_type == "chat_compression_started":
                    client_event_name = redis_payload.get("event_for_client", "chat_compression_started")
                    user_id_uuid = redis_payload.get("user_id_uuid")
                    chat_id = redis_payload.get("chat_id")
                    task_id = redis_payload.get("task_id")

                    if user_id_uuid and chat_id:
                        client_payload = {
                            "chat_id": chat_id,
                            "task_id": task_id,
                        }
                        await manager.broadcast_to_user_specific_event(
                            user_id=user_id_uuid,
                            event_name=client_event_name,
                            payload=client_payload,
                        )
                        logger.info(
                            f"AI Typing Listener: Broadcasted '{client_event_name}' "
                            f"to user {user_id_uuid} for chat {chat_id}"
                        )
                    else:
                        logger.warning(
                            "AI Typing Listener: Malformed chat_compression_started payload "
                            f"(missing user_id_uuid or chat_id; summary: {_safe_payload_summary(redis_payload)})"
                        )

                # Handle chat_compression_completed event
                # Published by the AI worker when compression finishes (success or error).
                # Frontend uses this to clear the compression indicator and update chat state.
                elif internal_event_type == "chat_compression_completed":
                    client_event_name = redis_payload.get("event_for_client", "chat_compression_completed")
                    user_id_uuid = redis_payload.get("user_id_uuid")
                    chat_id = redis_payload.get("chat_id")
                    task_id = redis_payload.get("task_id")

                    if user_id_uuid and chat_id:
                        client_payload = {
                            "chat_id": chat_id,
                            "task_id": task_id,
                            "compressed_message_count": redis_payload.get("compressed_message_count"),
                            "summary_token_estimate": redis_payload.get("summary_token_estimate"),
                            "compressed_up_to_timestamp": redis_payload.get("compressed_up_to_timestamp"),
                            "compressed_up_to_message_id": redis_payload.get("compressed_up_to_message_id"),
                            "covered_message_ids": redis_payload.get("covered_message_ids"),
                            "summary_message_id": redis_payload.get("summary_message_id"),
                            "summary_content": redis_payload.get("summary_content"),
                        }
                        # Include error if present (compression failed gracefully)
                        if redis_payload.get("error"):
                            client_payload["error"] = redis_payload["error"]

                        await manager.broadcast_to_user_specific_event(
                            user_id=user_id_uuid,
                            event_name=client_event_name,
                            payload=client_payload,
                        )
                        logger.info(
                            f"AI Typing Listener: Broadcasted '{client_event_name}' "
                            f"to user {user_id_uuid} for chat {chat_id} "
                            f"(compressed={redis_payload.get('compressed_message_count', 'N/A')} messages)"
                        )
                    else:
                        logger.warning(
                            "AI Typing Listener: Malformed chat_compression_completed payload "
                            f"(missing user_id_uuid or chat_id; summary: {_safe_payload_summary(redis_payload)})"
                        )

                else:
                    logger.warning(f"AI Typing Listener: Received unexpected event type '{internal_event_type}' on channel '{redis_channel_name}'. Skipping.")

            elif message and message.get("error") == "json_decode_error":
                logger.error(
                    "AI Typing Listener: JSON decode error from channel "
                    f"'{message.get('channel')}' (data_summary={_safe_payload_summary(message.get('data'))})"
                )
            elif message:
                logger.debug(
                    "AI Typing Listener: Received non-data message or confirmation "
                    f"(summary: {_safe_payload_summary(message)})"
                )

        except Exception as e:
            logger.error(f"AI Typing Listener: Error processing message: {e}", exc_info=True)
            await asyncio.sleep(1)


async def listen_for_preprocessing_streams(app: FastAPI):
    """
    Listens to Redis Pub/Sub for preprocessing step events.

    The AI task worker emits a 'preprocessing_step' event for each completed step
    (title_generated, mate_selected, model_selected) immediately after the preprocessing
    LLM call resolves. These events are forwarded to the relevant user's WebSocket so
    the frontend can display a real-time animated overview of the preprocessing steps.

    Skipped steps (e.g., user override, existing chat) are emitted with skipped=True
    and are silently ignored by the frontend — no card is rendered for them.

    Channel: preprocessing_stream::{user_id_hash}
    Client event name: preprocessing_step
    """
    if not hasattr(app.state, 'cache_service'):
        logger.critical("Cache service not found on app.state. Preprocessing stream listener cannot start.")
        return

    cache_service: CacheService = app.state.cache_service
    logger.debug("Starting Redis Pub/Sub listener for preprocessing step events (channel: preprocessing_stream::*)...")

    await cache_service.client  # Ensure connection

    async for message in cache_service.subscribe_to_channel("preprocessing_stream::*"):
        logger.debug(
            "Preprocessing Stream Listener: Received pubsub message "
            f"(summary: {_safe_payload_summary(message)})"
        )
        try:
            if message and isinstance(message.get("data"), dict):
                redis_payload = message["data"]
                redis_channel_name = message.get("channel", "")

                if redis_payload.get("type") != "preprocessing_step":
                    logger.debug(f"Preprocessing Stream Listener: Skipping unexpected event type '{redis_payload.get('type')}' on channel '{redis_channel_name}'.")
                    continue

                # The preprocessor includes user_id_uuid directly in the payload so the
                # WebSocket listener can route without a hash reverse-lookup.
                # (Same pattern as all other listeners: ai_stream, ai_typing, chat_updates, etc.)
                user_id_uuid = redis_payload.get("user_id_uuid")
                if not user_id_uuid:
                    logger.warning(f"Preprocessing Stream Listener: Missing user_id_uuid in payload from channel '{redis_channel_name}'. Skipping.")
                    continue

                # Forward the step event directly to the client.
                # chat_id is included so the frontend can refresh the active chat metadata
                # (title, category, icon) as soon as each step arrives.
                client_payload = {
                    "step": redis_payload.get("step"),
                    "skipped": redis_payload.get("skipped", False),
                    "skip_reason": redis_payload.get("skip_reason"),
                    "data": redis_payload.get("data"),
                    "chat_id": redis_payload.get("chat_id"),
                }

                await manager.broadcast_to_user_specific_event(
                    user_id=user_id_uuid,
                    event_name="preprocessing_step",
                    payload=client_payload
                )
                logger.debug(f"Preprocessing Stream Listener: Forwarded 'preprocessing_step' (step={redis_payload.get('step')}, skipped={redis_payload.get('skipped')}) to user {user_id_uuid}")

            elif message and message.get("error") == "json_decode_error":
                logger.error(
                    "Preprocessing Stream Listener: JSON decode error from channel "
                    f"'{message.get('channel')}' (data_summary={_safe_payload_summary(message.get('data'))})"
                )
            elif message:
                logger.debug(
                    "Preprocessing Stream Listener: Received non-data message or confirmation "
                    f"(summary: {_safe_payload_summary(message)})"
                )

        except Exception as e:
            logger.error(f"Preprocessing Stream Listener: Error processing message: {e}", exc_info=True)
            await asyncio.sleep(1)


async def listen_for_chat_updates(app: FastAPI):
    """Listens to Redis Pub/Sub for chat update events like title changes."""
    if not hasattr(app.state, 'cache_service'):
        logger.critical("Cache service not found on app.state. Chat updates listener cannot start.")
        return
    
    cache_service: CacheService = app.state.cache_service
    logger.debug("Starting Redis Pub/Sub listener for chat update events (channel: chat_updates::*)...")

    await cache_service.client # Ensure connection

    async for message in cache_service.subscribe_to_channel("chat_updates::*"): # Subscribes to chat_updates::{user_id_hash}
        logger.debug(
            "Chat Updates Listener: Received pubsub message on chat_updates::* "
            f"(summary: {_safe_payload_summary(message)})"
        )
        try:
            if message and isinstance(message.get("data"), dict):
                redis_payload = message["data"]
                redis_channel_name = message.get("channel", "")
                
                internal_event_type = redis_payload.get("type") # e.g., "chat_title_updated_event"
                event_for_client = redis_payload.get("event_for_client") # e.g., "chat_title_updated"
                user_id_uuid = redis_payload.get("user_id_uuid")
                user_id_hash_for_logging = redis_payload.get("user_id_hash")
                
                # Specific data for the event, e.g., for title update:
                # chat_id = redis_payload.get("chat_id")
                # data_for_client = redis_payload.get("data") # e.g., {"title": "New Title"}
                # versions_for_client = redis_payload.get("versions") # e.g., {"title_v": 2}

                if not all([internal_event_type, event_for_client, user_id_uuid]):
                    logger.warning(
                        "Chat Updates Listener: Malformed base payload on channel "
                        f"'{redis_channel_name}' (summary: {_safe_payload_summary(redis_payload)})"
                    )
                    continue
                
                logger.debug(f"Chat Updates Listener: Received '{internal_event_type}' for user_id_uuid {user_id_uuid} (hash: {user_id_hash_for_logging}) from Redis channel '{redis_channel_name}'. Forwarding as '{event_for_client}'.")

                # Construct the client payload carefully based on what chatSyncService expects for each event type
                client_payload_data = {
                    "chat_id": redis_payload.get("chat_id"),
                    "data": redis_payload.get("data"),
                    "versions": redis_payload.get("versions"),
                    # Add other common fields if necessary, or handle per event_for_client
                }
                
                # Ensure essential parts for known events are present
                # Note: chat_metadata_for_encryption event removed - metadata now sent via ai_typing_started
                # Add more event_for_client checks here if this listener handles more types

                await manager.broadcast_to_user_specific_event(
                    user_id=user_id_uuid,
                    event_name=event_for_client,
                    payload=client_payload_data # Send the structured data
                )
                logger.debug(
                    f"Chat Updates Listener: Broadcasted '{event_for_client}' to user {user_id_uuid} "
                    f"with payload summary: {_safe_payload_summary(client_payload_data)}"
                )

            elif message and message.get("error") == "json_decode_error":
                logger.error(
                    "Chat Updates Listener: JSON decode error from channel "
                    f"'{message.get('channel')}' (data_summary={_safe_payload_summary(message.get('data'))})"
                )
            elif message:
                logger.debug(
                    "Chat Updates Listener: Received non-data message or confirmation "
                    f"(summary: {_safe_payload_summary(message)})"
                )

        except Exception as e:
            logger.error(f"Chat Updates Listener: Error processing message: {e}", exc_info=True)
            await asyncio.sleep(1)


async def listen_for_embed_data_events(app: FastAPI):
    """Supervise the per-user Redis listener across transient subscription failures."""
    while True:
        try:
            await _listen_for_embed_data_events_once(app)
            logger.warning("Per-user WebSocket Redis listener ended; reconnecting")
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.error("Per-user WebSocket Redis listener failed; reconnecting: %s", exc, exc_info=True)
        await asyncio.sleep(1)


async def _listen_for_embed_data_events_once(app: FastAPI):
    """
    Listens to Redis Pub/Sub for embed data events (send_embed_data) that must be
    forwarded to clients so they can encrypt and store embeds, then render previews.
    """
    if not hasattr(app.state, 'cache_service'):
        logger.critical("Cache service not found on app.state. Embed data listener cannot start.")
        return

    cache_service: CacheService = app.state.cache_service
    logger.debug("Starting Redis Pub/Sub listener for embed data events (channel: websocket:user:*)...")

    await cache_service.client  # Ensure connection

    async for message in cache_service.subscribe_to_channel("websocket:user:*"):
        logger.debug(
            "Embed Data Listener: Received pubsub message on websocket:user:* "
            f"(summary: {_safe_payload_summary(message)})"
        )
        try:
            if message and isinstance(message.get("data"), dict):
                redis_payload = message["data"]
                redis_channel_name = message.get("channel", "")

                # Channel format: websocket:user:{user_id_hash}
                channel_parts = redis_channel_name.split(":")
                user_id_hash_from_channel = channel_parts[2] if len(channel_parts) >= 3 else None

                event_for_client = redis_payload.get("event_for_client") or redis_payload.get("type")
                # Forward only the inner payload that the client handlers expect
                payload_for_client = redis_payload.get("payload") or redis_payload
                user_id_uuid = payload_for_client.get("user_id") or redis_payload.get("user_id_uuid")

                if not user_id_uuid and user_id_hash_from_channel:
                    matching_local_users = [
                        connected_user_id
                        for connected_user_id in manager.active_connections
                        if hashlib.sha256(connected_user_id.encode()).hexdigest() == user_id_hash_from_channel
                    ]
                    if len(matching_local_users) == 1:
                        user_id_uuid = matching_local_users[0]

                if not event_for_client or not user_id_uuid:
                    logger.warning(
                        f"Embed Data Listener: Missing event_for_client or user_id on channel '{redis_channel_name}'. "
                        f"Payload keys: {list(redis_payload.keys())}"
                    )
                    continue

                if event_for_client.startswith("team_"):
                    team_id = payload_for_client.get("team_id")
                    membership = (
                        await app.state.directus_service.team.get_membership(str(team_id), user_id_uuid)
                        if isinstance(team_id, str) and team_id
                        else None
                    )
                    if not membership:
                        logger.info("Skipped stale Team event %s for removed member", event_for_client)
                        continue

                # Enhanced logging for send_embed_data events to track duplication
                if event_for_client == "send_embed_data":
                    embed_id = payload_for_client.get("embed_id", "unknown")
                    status = payload_for_client.get("status", "unknown")
                    logger.info(
                        f"[EMBED_EVENT] Embed Data Listener: Forwarding 'send_embed_data' for embed {embed_id} "
                        f"(status={status}) to user_id {user_id_uuid} via WebSocket"
                    )
                else:
                    logger.debug(
                        f"Embed Data Listener: Forwarding '{event_for_client}' for user_id {user_id_uuid} "
                        f"(hash from channel: {user_id_hash_from_channel}) with payload keys: {list(payload_for_client.keys())}"
                    )

                await manager.broadcast_to_user_specific_event(
                    user_id=user_id_uuid,
                    event_name=event_for_client,
                    payload=payload_for_client
                )
            elif message and message.get("error") == "json_decode_error":
                logger.error(
                    "Embed Data Listener: JSON decode error from channel "
                    f"'{message.get('channel')}' (data_summary={_safe_payload_summary(message.get('data'))})"
                )
            elif message:
                logger.debug(
                    "Embed Data Listener: Received non-data message or confirmation "
                    f"(summary: {_safe_payload_summary(message)})"
                )
        except Exception as e:
            logger.error(f"Embed Data Listener: Error processing message: {e}", exc_info=True)
            await asyncio.sleep(1)


async def listen_for_ai_message_persisted_events(app: FastAPI):
    """Listens to Redis Pub/Sub for events indicating an AI message has been persisted."""
    if not hasattr(app.state, 'cache_service'):
        logger.critical("Cache service not found on app.state. AI message persisted listener cannot start.")
        return
    
    cache_service: CacheService = app.state.cache_service
    logger.debug("Starting Redis Pub/Sub listener for AI message persisted events (channel: ai_message_persisted::*)...")

    await cache_service.client # Ensure connection

    async for message in cache_service.subscribe_to_channel("ai_message_persisted::*"):
        logger.debug(
            "AI Persisted Listener: Received pubsub message on ai_message_persisted::* "
            f"(summary: {_safe_payload_summary(message)})"
        )
        try:
            if message and isinstance(message.get("data"), dict):
                redis_payload = message["data"]
                redis_channel_name = message.get("channel", "")
                
                internal_event_type = redis_payload.get("type")
                if internal_event_type == UNREAD_COUNT_UPDATED_EVENT:
                    unread_count = redis_payload.get("unread_count")
                    if not redis_payload.get("user_id_uuid") or not isinstance(unread_count, int):
                        logger.warning(
                            "AI Persisted Listener: Malformed unread payload "
                            f"(summary: {_safe_payload_summary(redis_payload)})"
                        )
                        continue
                    await manager.broadcast_to_user_specific_event(
                        user_id=redis_payload["user_id_uuid"],
                        event_name="chat_read_status_updated",
                        payload={
                            "chat_id": redis_payload.get("chat_id"),
                            "unread_count": unread_count,
                            "message_id": redis_payload.get("message_id"),
                        },
                    )
                    continue
                if internal_event_type != "ai_message_persisted":
                    logger.warning(f"AI Persisted Listener: Received unexpected event type '{internal_event_type}' on channel '{redis_channel_name}'. Skipping.")
                    continue

                user_id_uuid = redis_payload.get("user_id_uuid") # Use UUID for ConnectionManager
                user_id_hash_for_logging = redis_payload.get("user_id_hash") # Keep for logging
                event_for_client = redis_payload.get("event_for_client")
                message_content_for_client = redis_payload.get("message")
                versions_for_client = redis_payload.get("versions")
                last_edited_ts_for_client = redis_payload.get("last_edited_overall_timestamp")

                if not all([user_id_uuid, event_for_client, message_content_for_client, versions_for_client, last_edited_ts_for_client is not None]):
                    logger.warning(
                        "AI Persisted Listener: Malformed payload on channel "
                        f"'{redis_channel_name}' (missing user_id_uuid or other fields; "
                        f"summary: {_safe_payload_summary(redis_payload)})"
                    )
                    continue
                
                logger.debug(f"AI Persisted Listener: Received '{internal_event_type}' for user_id_uuid {user_id_uuid} (hash: {user_id_hash_for_logging}) from Redis channel '{redis_channel_name}'. Forwarding as '{event_for_client}'.")

                # Check for and replace error messages before sending to client
                if message_content_for_client:
                    try:
                        # The content is nested within the message structure
                        text_content = message_content_for_client.get("content", {}).get("content", [{}])[0].get("content", [{}])[0].get("text", "")
                        standardized_error = "The AI service encountered an error while processing your request. Please try again in a moment."
                        if isinstance(text_content, str):
                            if "[ERROR" in text_content:
                                logger.warning(
                                    "AI Persisted Listener: Detected error marker in persisted message "
                                    f"for chat {redis_payload.get('chat_id')}. Replacing with generic key."
                                )
                                # Overwrite with a generic key for the frontend
                                message_content_for_client["content"]["content"][0]["content"][0]["text"] = "chat.an_error_occured"
                            elif text_content.strip() == standardized_error:
                                # New standardized error format - already user-friendly, but convert to translation key for consistency
                                logger.warning(f"AI Persisted Listener: Detected standardized error in persisted message for chat {redis_payload.get('chat_id')}")
                                message_content_for_client["content"]["content"][0]["content"][0]["text"] = "chat.an_error_occured"
                    except (IndexError, KeyError, AttributeError) as e:
                        logger.debug(f"AI Persisted Listener: Could not find text content in message, structure may be different or not an error. Error: {e}")

                # Construct the payload exactly as the client's handleChatMessageReceived expects
                # for a 'chat_message_added' event.
                client_payload = {
                    "chat_id": redis_payload.get("chat_id"), # Ensure chat_id is in the redis_payload
                    "message": message_content_for_client,
                    "versions": versions_for_client,
                    "last_edited_overall_timestamp": last_edited_ts_for_client
                }

                await manager.broadcast_to_user_specific_event(
                    user_id=user_id_uuid, # Use UUID for ConnectionManager
                    event_name=event_for_client, # Should be "chat_message_added"
                    payload=client_payload
                )
                logger.debug(
                    f"AI Persisted Listener: Broadcasted '{event_for_client}' to user {user_id_uuid} "
                    f"with payload summary: {_safe_payload_summary(client_payload)}"
                )

                # Server-authoritative unread count for the reply (set by stream_consumer).
                # Sent to every device, including the visible one, which re-reports 0
                # immediately if the reply's last line is already on screen.
                unread_count = redis_payload.get("unread_count")
                if isinstance(unread_count, int):
                    await manager.broadcast_to_user_specific_event(
                        user_id=user_id_uuid,
                        event_name="chat_read_status_updated",
                        payload={
                            "chat_id": redis_payload.get("chat_id"),
                            "unread_count": unread_count,
                            "message_id": message_content_for_client.get("message_id"),
                        },
                    )

            elif message and message.get("error") == "json_decode_error":
                logger.error(
                    "AI Persisted Listener: JSON decode error from channel "
                    f"'{message.get('channel')}' (data_summary={_safe_payload_summary(message.get('data'))})"
                )
            elif message:
                logger.debug(
                    "AI Persisted Listener: Received non-data message or confirmation "
                    f"(summary: {_safe_payload_summary(message)})"
                )

        except Exception as e:
            logger.error(f"AI Persisted Listener: Error processing message: {e}", exc_info=True)
            await asyncio.sleep(1)


async def listen_for_user_updates(app: FastAPI):
    """Listens to Redis Pub/Sub for general user update events like credit changes."""
    if not hasattr(app.state, 'cache_service'):
        logger.critical("Cache service not found on app.state. User updates listener cannot start.")
        return
    
    cache_service: CacheService = app.state.cache_service
    logger.debug("Starting Redis Pub/Sub listener for user update events (channel: user_updates::*)...")

    await cache_service.client # Ensure connection

    async for message in cache_service.subscribe_to_channel("user_updates::*"):
        logger.debug(
            "User Updates Listener: Received pubsub message on user_updates::* "
            f"(summary: {_safe_payload_summary(message)})"
        )
        try:
            if message and isinstance(message.get("data"), dict):
                redis_payload = message["data"]
                redis_channel_name = message.get("channel", "")
                
                event_for_client = redis_payload.get("event_for_client")
                user_id_uuid = redis_payload.get("user_id_uuid")
                client_payload = redis_payload.get("payload", {})

                if not all([event_for_client, user_id_uuid]):
                    logger.warning(
                        "User Updates Listener: Malformed payload on channel "
                        f"'{redis_channel_name}' (summary: {_safe_payload_summary(redis_payload)})"
                    )
                    continue

                # For force_logout events, exclude the revoking device's WebSocket
                # connection so the device that initiated the revocation does not
                # receive the event and does not log itself out.
                # exclude_connection_hash is a server-internal routing hint stored
                # in the Redis payload by auth_sessions.py — it must never be
                # forwarded to clients (it is only used here for routing).
                exclude_connection_hash: Optional[str] = None
                if event_for_client == "force_logout":
                    exclude_connection_hash = redis_payload.get("exclude_connection_hash")
                    if exclude_connection_hash:
                        logger.debug(
                            f"User Updates Listener: force_logout for user {user_id_uuid} — "
                            f"excluding revoking connection {exclude_connection_hash[:8]}..."
                        )

                logger.debug(f"User Updates Listener: Received event for user {user_id_uuid}. Forwarding as '{event_for_client}'.")

                target_device_hash = redis_payload.get("target_device_fingerprint_hash")
                target_logical_session_id = redis_payload.get("target_logical_session_id")
                exclude_logical_session_id = redis_payload.get("exclude_logical_session_id")
                if event_for_client == "force_logout" and (
                    "target_logical_session_id" in redis_payload
                    or "exclude_logical_session_id" in redis_payload
                ):
                    # These are internal routing hints authenticated at WS
                    # admission. Never forward them in the client payload, and
                    # never turn a malformed targeted event into a user-wide one.
                    if (("target_logical_session_id" in redis_payload
                         and (not isinstance(target_logical_session_id, str) or not target_logical_session_id.strip()))
                        or ("exclude_logical_session_id" in redis_payload
                            and (not isinstance(exclude_logical_session_id, str) or not exclude_logical_session_id.strip()))
                        or (target_logical_session_id and exclude_logical_session_id)):
                        continue
                    if target_logical_session_id or exclude_logical_session_id:
                        await manager.broadcast_to_user_specific_event(
                            user_id=user_id_uuid, event_name=event_for_client,
                            payload=client_payload,
                            target_logical_session_id=target_logical_session_id,
                            exclude_logical_session_id=exclude_logical_session_id,
                        )
                        continue
                if event_for_client == "project_file_operation_available":
                    chat_id = client_payload.get("chat_id") if isinstance(client_payload, dict) else None
                    project_id = client_payload.get("project_id") if isinstance(client_payload, dict) else None
                    if not chat_id or not project_id:
                        continue
                    from backend.core.api.app.services.project_write_authorization_service import ProjectWriteAuthorizationService

                    focus = await ProjectWriteAuthorizationService(
                        app.state.directus_service, cache_service
                    ).get_active_focus(user_id=user_id_uuid, chat_id=chat_id)
                    if not focus or focus.get("project_id") != project_id:
                        continue
                    for device_hash in manager.get_connections_for_user(user_id_uuid):
                        if manager.can_execute_project_file_job(user_id_uuid, device_hash, chat_id):
                            await manager.send_personal_message(
                                {"type": event_for_client, "payload": client_payload},
                                user_id_uuid,
                                device_hash,
                            )
                    continue
                if target_device_hash:
                    await manager.send_personal_message(
                        {"type": event_for_client, "payload": client_payload},
                        user_id_uuid,
                        target_device_hash,
                    )
                else:
                    await manager.broadcast_to_user_specific_event(
                        user_id=user_id_uuid,
                        event_name=event_for_client,
                        payload=client_payload,
                        exclude_device_hash=exclude_connection_hash,
                    )
                logger.debug(
                    f"User Updates Listener: Broadcasted '{event_for_client}' to user {user_id_uuid} "
                    f"with payload summary: {_safe_payload_summary(client_payload)}"
                )

            elif message and message.get("error") == "json_decode_error":
                logger.error(
                    "User Updates Listener: JSON decode error from channel "
                    f"'{message.get('channel')}' (data_summary={_safe_payload_summary(message.get('data'))})"
                )
            elif message:
                logger.debug(
                    "User Updates Listener: Received non-data message or confirmation "
                    f"(summary: {_safe_payload_summary(message)})"
                )

        except Exception as e:
            logger.error(f"User Updates Listener: Error processing message: {e}", exc_info=True)
            await asyncio.sleep(1)


async def _deliver_pending_reminders(
    cache_service: CacheService,
    manager: ConnectionManager,
    user_id: str,
    device_fingerprint_hash: str,
):
    """
    Deliver any pending notifications that fired while the user was offline.
    
    Called as a background task immediately after a WebSocket connection is established.
    Retrieves queued delivery payloads from cache and sends them to the client.
    
    Supports two delivery types:
    - type="reminder": System message from a fired reminder -> sent as "reminder_fired" event
    - type="ai_response": AI response that completed while offline -> sent as "pending_ai_response" event
    
    Both types contain PLAINTEXT content. The client encrypts with the chat key before
    persisting (zero-knowledge architecture). The client deduplicates by message_id
    to prevent double-processing.
    
    Uses a small delay to allow the client to finish its initialization/sync setup
    before receiving events.
    """
    try:
        # Brief delay to let the client finish WebSocket setup and initial sync
        await asyncio.sleep(2)

        pending = await cache_service.get_and_clear_pending_reminder_deliveries(user_id)
        if not pending:
            return

        # Separate by delivery type for logging
        reminder_count = sum(1 for d in pending if d.get("type") != "ai_response")
        ai_response_count = sum(1 for d in pending if d.get("type") == "ai_response")
        logger.info(
            f"[PENDING_DELIVERY] Delivering {len(pending)} pending item(s) "
            f"({reminder_count} reminders, {ai_response_count} AI responses) "
            f"to user {user_id[:8]}... on device {device_fingerprint_hash[:8]}..."
        )

        for delivery in pending:
            try:
                delivery_type = delivery.get("type", "reminder")
                
                if delivery_type == "ai_response":
                    # AI response that completed while user was offline
                    # Client will encrypt with chat key and persist via ai_response_completed flow
                    event_name = "pending_ai_response"
                    log_id = delivery.get("message_id", "unknown")
                else:
                    # Fired reminder system message
                    # Client will encrypt with chat key and persist via chat_system_message_added flow
                    event_name = "reminder_fired"
                    log_id = delivery.get("reminder_id", "unknown")

                await manager.send_personal_message(
                    message={
                        "type": event_name,
                        "payload": delivery
                    },
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash
                )
                logger.debug(
                    f"[PENDING_DELIVERY] Delivered '{event_name}' "
                    f"(id={log_id}) to user {user_id[:8]}..."
                )
            except Exception as e:
                logger.error(
                    f"[PENDING_DELIVERY] Failed to deliver pending item "
                    f"(type={delivery.get('type')}): {e}"
                )
                # Re-queue the failed delivery so it can be retried on next connect
                try:
                    await cache_service.add_pending_reminder_delivery(user_id, delivery)
                except Exception:
                    logger.error(
                        "[PENDING_DELIVERY] Failed to re-queue item after delivery failure"
                    )

    except Exception as e:
        logger.error(f"[PENDING_DELIVERY] Error delivering pending items: {e}", exc_info=True)


async def _deliver_pending_inspirations(
    cache_service: CacheService,
    manager: ConnectionManager,
    user_id: str,
    device_fingerprint_hash: str,
    user_id_hash: str = "",
) -> None:
    """
    Deliver any pending Daily Inspiration items that were generated while the user was offline.

    Called as a background task after WebSocket connection is established (same pattern as
    _deliver_pending_reminders). Uses a brief delay to let the client finish initialization.

    The `daily_inspiration` event is handled by the frontend's chatSyncService which stores
    inspirations in the dailyInspirationStore. The client decrypts the payload, saves it to
    IndexedDB, and then persists it to Directus via POST /v1/daily-inspirations.

    After broadcast, the pending cache is cleared with a 10-second delay. This replaced the
    previous client-ACK-based clearing (daily_inspiration_received) which caused a multi-device
    race condition: the first device to ACK would clear the cache, so devices connecting later
    would find nothing pending. The delay gives all connected devices time to receive the
    broadcast. Devices that are offline will use the Directus REST API fallback on next login.

    After clearing the pending cache we also invalidate the Phase 1 sync cache
    (daily_inspirations_sync). This ensures that if the user reconnects before
    the client has a chance to POST /v1/daily-inspirations (which repopulates
    the sync cache via cache warming), Phase 1 will do a fresh Directus fetch
    rather than serving whatever stale data was previously cached.
    """
    try:
        # Brief delay to let the client finish WebSocket setup and initial sync
        await asyncio.sleep(3)

        pending_inspirations = await cache_service.get_pending_inspirations(user_id)
        if not pending_inspirations:
            return

        logger.info(
            f"[PENDING_INSPIRATIONS] Delivering {len(pending_inspirations)} pending inspiration(s) "
            f"to user {user_id[:8]}... on device {device_fingerprint_hash[:8]}..."
        )

        # Broadcast to ALL connected devices of this user (not just the one that
        # triggered the connection). This ensures daily inspirations sync across
        # phones, tablets, and desktops — not just whichever device connected first.
        await manager.broadcast_to_user(
            message={
                "type": "daily_inspiration",
                "payload": {
                    "inspirations": pending_inspirations,
                    "user_id": user_id,
                },
            },
            user_id=user_id,
        )

        # Clear the pending cache after a brief delay to give all connected
        # devices time to receive and process the broadcast. Previously the
        # cache was cleared by a client ACK message, but that caused a
        # multi-device race: the FIRST device to ACK would clear the cache,
        # so any device connecting later would find nothing pending.
        #
        # The delay (10s) is generous enough for even slow mobile WS to
        # receive the message. If a device is offline, it will pick up the
        # inspirations from the Directus REST API fallback on next login
        # (syncInspirationLoginFallback).
        await asyncio.sleep(10)
        await cache_service.clear_pending_inspirations(user_id)
        logger.debug(
            f"[PENDING_INSPIRATIONS] Delivered pending inspirations to ALL devices of user {user_id[:8]}... "
            f"and cleared pending cache after delivery delay"
        )

        # Invalidate the Phase 1 sync cache so the next reconnect/login does a
        # fresh Directus fetch. Without this, if the client hasn't yet called
        # POST /v1/daily-inspirations (which repopulates the cache via warming),
        # a rapid reconnect would get the old stale sync cache instead of the
        # newly delivered inspirations.
        if user_id_hash:
            try:
                await cache_service.clear_daily_inspirations_sync(user_id_hash)
                logger.debug(
                    f"[PENDING_INSPIRATIONS] Invalidated Phase 1 sync cache for user {user_id[:8]}..."
                )
            except Exception as cache_err:
                # Non-fatal — the inspirations were already delivered
                logger.warning(
                    f"[PENDING_INSPIRATIONS] Could not invalidate sync cache for user {user_id[:8]}...: {cache_err}"
                )

    except Exception as e:
        logger.error(
            f"[PENDING_INSPIRATIONS] Error delivering pending inspirations for user {user_id[:8]}...: {e}",
            exc_info=True,
        )


async def _deliver_pending_embeds(
    cache_service: CacheService,
    encryption_service: EncryptionService,
    manager: ConnectionManager,
    user_id: str,
    user_id_hash: str,
    device_fingerprint_hash: str,
):
    """
    Re-deliver any embeds that are pending client encryption.
    Called as a background task after WebSocket connection is established.

    Reads the pending_embed_encryption sorted set for this user, then for each
    pending embed_id, reads the vault-encrypted data from cache, decrypts it,
    and sends the plaintext TOON to the client via send_embed_data.
    """
    # First-party authenticated owner replay; retain only catalog fields already
    # bound to the pending stored record, without deriving them from its content.
    from .handlers.websocket_handlers.request_embed_handler import _embed_catalog_context

    try:
        # Brief delay to let client finish init (after pending reminders)
        await asyncio.sleep(4)

        pending_ids = await cache_service.get_pending_embed_ids(user_id)
        if not pending_ids:
            return
        pending_count = len(pending_ids)
        replay_ids = pending_ids[:MAX_PENDING_EMBED_REPLAY_PER_CONNECTION]

        logger.info(
            f"[PENDING_EMBEDS] Delivering {len(replay_ids)}/{pending_count} pending embed(s) "
            f"to user {user_id[:8]}... on device {device_fingerprint_hash[:8]}..."
        )

        delivered = 0
        for embed_id in replay_ids:
            try:
                # Read vault-encrypted data from cache
                client = await cache_service.client
                if not client:
                    break

                cache_key = f"embed:{embed_id}"
                embed_json = await client.get(cache_key)
                if not embed_json:
                    logger.warning(
                        f"[PENDING_EMBEDS] Embed {embed_id} not found in cache (expired?). "
                        f"Removing from pending set."
                    )
                    await cache_service.remove_pending_embed(user_id, embed_id)
                    continue

                embed_data = json.loads(
                    embed_json.decode('utf-8') if isinstance(embed_json, bytes) else embed_json
                )

                # Re-send completed output and visible failed app-skill executions.
                if embed_data.get("status") != "finished" and not (embed_data.get("status") == "error" and embed_data.get("type") == "app_skill_use"):
                    continue

                # Decrypt vault-encrypted content
                vault_key_id = embed_data.get("vault_key_id")
                encrypted_content = embed_data.get("encrypted_content")
                if not vault_key_id or not encrypted_content:
                    logger.warning(
                        f"[PENDING_EMBEDS] Embed {embed_id} missing vault_key_id or content. Skipping."
                    )
                    continue

                plaintext_toon = await encryption_service.decrypt_with_user_key(
                    encrypted_content, vault_key_id
                )
                if not plaintext_toon:
                    logger.error(f"[PENDING_EMBEDS] Failed to decrypt embed {embed_id}. Skipping.")
                    continue

                # Build send_embed_data payload
                now_ts = int(time.time())

                embed_payload = {
                    "embed_id": embed_id,
                    "type": embed_data.get("type", "app_skill_use"),
                    **_embed_catalog_context(embed_data),
                    "content": plaintext_toon,
                    "status": embed_data["status"],
                    "chat_id": embed_data.get("chat_id", ""),
                    "message_id": embed_data.get("message_id", ""),
                    "user_id": user_id,
                    "is_private": embed_data.get("is_private", False),
                    "is_shared": embed_data.get("is_shared", False),
                    "encryption_mode": embed_data.get("encryption_mode", "client"),
                    "text_length_chars": embed_data.get("text_length_chars") or len(plaintext_toon),
                    "createdAt": embed_data.get("created_at") or now_ts,
                    "updatedAt": now_ts,
                }

                # Add optional fields
                if embed_data.get("embed_ids") is not None:
                    embed_payload["embed_ids"] = embed_data["embed_ids"]
                if embed_data.get("parent_embed_id") is not None:
                    embed_payload["parent_embed_id"] = embed_data["parent_embed_id"]
                if embed_data.get("task_id") is not None:
                    embed_payload["task_id"] = embed_data["task_id"]
                if embed_data.get("text_preview") is not None:
                    embed_payload["text_preview"] = embed_data["text_preview"]
                # Replays must carry the live routing identity (issue BMKRJ).
                for routing_key in ("app_id", "skill_id"):
                    if embed_data.get(routing_key) is not None:
                        embed_payload[routing_key] = embed_data[routing_key]

                # Send directly via WebSocket (not pub/sub)
                await manager.send_personal_message(
                    message={
                        "type": "send_embed_data",
                        "payload": embed_payload
                    },
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash
                )
                delivered += 1

                # Small delay between embeds to avoid overwhelming the client
                await asyncio.sleep(0.1)

            except Exception as e:
                logger.error(
                    f"[PENDING_EMBEDS] Error delivering embed {embed_id}: {e}",
                    exc_info=True
                )

        if delivered > 0:
            logger.info(
                f"[PENDING_EMBEDS] Delivered {delivered}/{len(replay_ids)} pending embeds "
                f"to user {user_id[:8]}..."
            )
        remaining = pending_count - len(replay_ids)
        if remaining > 0:
            logger.info(
                f"[PENDING_EMBEDS] Deferred {remaining} pending embed(s) "
                f"for user {user_id[:8]}... to later client sync/reconnects"
            )

    except Exception as e:
        logger.error(f"[PENDING_EMBEDS] Error delivering pending embeds: {e}", exc_info=True)


def _schedule_sync_metadata_chats_background(
    *,
    websocket: WebSocket,
    manager: ConnectionManager,
    cache_service: CacheService,
    directus_service: DirectusService,
    encryption_service: EncryptionService,
    user_id: str,
    device_fingerprint_hash: str,
    payload: dict,
    user_otel_attrs: dict | None = None,
) -> asyncio.Task:
    # Metadata sync can send hundreds of chat summaries. Keep the receive loop
    # free so latency-sensitive sends can still preflight and ACK promptly.
    return asyncio.create_task(
        handle_sync_metadata_chats(
            websocket=websocket,
            manager=manager,
            cache_service=cache_service,
            directus_service=directus_service,
            encryption_service=encryption_service,
            user_id=user_id,
            device_fingerprint_hash=device_fingerprint_hash,
            payload=payload,
            user_otel_attrs=user_otel_attrs,
        )
    )


def _schedule_phased_sync_background(
    *,
    websocket: WebSocket,
    manager: ConnectionManager,
    cache_service: CacheService,
    directus_service: DirectusService,
    encryption_service: EncryptionService,
    user_id: str,
    device_fingerprint_hash: str,
    payload: dict,
    user_otel_attrs: dict | None = None,
    previous_task: asyncio.Task | None = None,
) -> asyncio.Task:
    async def run_phased_sync() -> None:
        if previous_task is not None:
            try:
                await previous_task
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception(
                    "Previous phased sync task failed before queued request for user=%s device=%s",
                    user_id[:8],
                    device_fingerprint_hash[:8],
                )
        await handle_phased_sync_request(
            websocket=websocket,
            manager=manager,
            cache_service=cache_service,
            directus_service=directus_service,
            encryption_service=encryption_service,
            user_id=user_id,
            device_fingerprint_hash=device_fingerprint_hash,
            payload=payload,
            user_otel_attrs=user_otel_attrs,
        )

    # Startup sync can perform Directus/cache fallback work for large accounts.
    # Keep the receive loop free so chat_turn_preflight and recovery claims ACK promptly.
    return asyncio.create_task(run_phased_sync())


def _cancel_superseded_phased_sync_tasks(
    tasks: set[asyncio.Task],
    active_context: tuple[Optional[str], Optional[int]] | None,
    payload: dict,
) -> tuple[tuple[Optional[str], int], bool, bool]:
    raw_team_id = payload.get("team_id")
    raw_context_epoch = payload.get("context_epoch")
    if (
        isinstance(raw_context_epoch, bool)
        or not isinstance(raw_context_epoch, int)
        or raw_context_epoch < 0
    ):
        raise ValueError("context_epoch must be a non-negative integer")
    next_context = (
        raw_team_id if isinstance(raw_team_id, str) and raw_team_id else None,
        raw_context_epoch,
    )
    if active_context is not None:
        active_team_id, active_epoch = active_context
        if active_epoch is not None and raw_context_epoch < active_epoch:
            return (active_team_id, active_epoch), False, False
        if active_epoch == raw_context_epoch and active_team_id != next_context[0]:
            raise ValueError("context_epoch must increase when team context changes")
    if active_context is None or active_context == next_context:
        return next_context, False, True

    for task in list(tasks):
        if not task.done():
            task.cancel()
    return next_context, True, True


async def _deliver_metadata_event(manager, user_id, event_name, payload, recovery_job):
    """Route generated fields through the sealed path only when supported."""
    for device_hash in manager.get_connections_for_user(user_id):
        capable = manager.supports_chat_metadata_recovery(user_id, device_hash)
        client_payload = dict(payload)
        if capable and recovery_job:
            if event_name == "post_processing_completed":
                client_payload.pop("chat_summary", None)
                client_payload.pop("updated_chat_title", None)
            await manager.send_personal_message(
                {"type": "metadata_jobs_available", "payload": {"jobs": [recovery_job]}},
                user_id, device_hash,
            )
        await manager.send_personal_message({"type": event_name, "payload": client_payload}, user_id, device_hash)


# Authentication logic is now in auth_ws.py
def _turn_hash(payload: object) -> str:
    """Content-free turn correlation used only in timing logs."""
    turn_id = payload.get("turn_id") if isinstance(payload, dict) else None
    return hashlib.sha256(str(turn_id).encode()).hexdigest()[:16]


def _turn_timeline_frame(message_type: object, payload: object) -> tuple[str, str] | None:
    """(turn id, mark stem) for the frames that make up one sent turn, else None."""
    if not turn_timeline.enabled() or not isinstance(payload, dict):
        return None
    turn_id = payload.get("turn_id")
    if not isinstance(turn_id, str):
        return None
    if message_type == "chat_turn_admit":
        return turn_id, "admit"
    if message_type == "chat_turn_context_ready" and payload.get("phase") in {"routing", "details"}:
        return turn_id, f"context_{payload['phase']}"
    return None


@router.websocket("")
async def websocket_endpoint(
    websocket: WebSocket,
    auth_data: Optional[dict] = Depends(get_current_user_ws),
):
    # Check if authentication failed (connection already closed by auth function)
    if auth_data is None:
        logger.debug("WebSocket endpoint called with None auth_data - connection already closed by auth")
        return  # Exit gracefully, connection already closed
    
    # Access services directly from websocket state
    cache_service: CacheService = websocket.app.state.cache_service
    directus_service: DirectusService = websocket.app.state.directus_service # <-- Get DirectusService
    encryption_service: EncryptionService = websocket.app.state.encryption_service # <-- Get EncryptionService
    user_id = auth_data["user_id"]
    device_fingerprint_hash = auth_data["device_fingerprint_hash"]
    stable_device_fingerprint_hash = auth_data.get("stable_device_fingerprint_hash")
    if not isinstance(stable_device_fingerprint_hash, str) or not stable_device_fingerprint_hash:
        stable_device_fingerprint_hash = device_fingerprint_hash
    user_id_hash = hashlib.sha256(user_id.encode()).hexdigest()
    presence_connection_id = f"{device_fingerprint_hash}:{uuid.uuid4()}"
    presence_client_type = "automation"
    presence_legacy_apple = False
    presence_foreground = False
    presence_interactive = False
    raw_capabilities = websocket.query_params.get("client_capabilities", "")
    connection_capabilities = {item.strip() for item in raw_capabilities.split(",") if item.strip()}
    supports_chat_metadata_recovery = "chat_metadata_recovery" in connection_capabilities
    metadata_request_times: list[float] = []
    workflow_warmup_request_times: list[float] = []
    queued_revision_request_times: list[float] = []
    queued_snapshot_request_times: list[float] = []
    supports_task_update_jobs = "task_update_jobs" in connection_capabilities
    # Optional completeness evidence on the existing authenticated offer frame.
    complete_task_inventory = "task_update_jobs_inventory_v1" in connection_capabilities
    # Immutable per-original-request correlation, never read from manager routing
    # after an await: a replacement socket must not inherit old proof responses.
    inventory_request_id = (_validated_inventory_request_id(websocket.query_params.get("inventory_request_id"))
                            if complete_task_inventory else None)
    supports_project_file_jobs = "project_file_jobs" in connection_capabilities
    supports_project_create_requests = "project_create_requests" in connection_capabilities
    supports_plan_create_requests = "plan_create_requests" in connection_capabilities
    supports_remote_command_jobs = "remote_command_jobs" in connection_capabilities
    supports_memory_write_jobs = "memory_write_jobs" in connection_capabilities
    supports_chat_orchestration_jobs = "chat_orchestration_jobs" in connection_capabilities
    supports_canonical_embed_receipts = "canonical_embed_receipts_v1" in connection_capabilities
    supports_typed_recovery_outputs = "typed_recovery_outputs_v2" in connection_capabilities
    websocket.scope[PARALLEL_CHAT_TURNS_CAPABILITY] = (
        supports_typed_recovery_outputs and PARALLEL_CHAT_TURNS_CAPABILITY in connection_capabilities
        and websocket.headers.get("x-openmates-sdk") in (None, "cli")
    )
    supports_empty_call_cleanup = websocket.query_params.get("empty_call_cleanup_guard") == "1"

    supports_storage_archive = declares_archive_capability(raw_capabilities)
    if not supports_storage_archive:
        # Invalidate a previously published zero-session proof before admission.
        # Redis failure also closes the shared advancement verifier.
        try:
            async with asyncio.timeout(5):
                await invalidate_runtime_proof(websocket.app)
        except Exception:
            logger.debug("Storage compatibility admission proof could not be invalidated")
        try:
            async with asyncio.timeout(5):
                archive_active = await archive_phase_active(directus_service)
        except Exception:
            await websocket.accept()
            await websocket.close(code=1013, reason="Storage compatibility temporarily unavailable")
            return
        if archive_active:
            await websocket.accept()
            await websocket.send_json({"type": "update_required", "payload": {
                "required_capability": REQUIRED_CAPABILITY}})
            await websocket.close(code=4406)
            return

    # Extract user OTel attributes for privacy tier resolution (OTEL-02, OTEL-06).
    # These are set once per connection and passed to every handler span.
    # auth_data["user_data"] is the session cache dict from auth_ws.py.
    _user_data = auth_data.get("user_data", {})
    user_otel_attrs = {
        "is_admin": _user_data.get("is_admin", False),
        "debug_opted_in": _user_data.get("debug_logging_opted_in", False),
    }
    from backend.shared.python_utils.e2e_user_detection import is_configured_test_account_profile

    is_allowlisted_test_account = is_configured_test_account_profile(_user_data)

    # Call authority follows the authenticated session across cookie rotations.
    logical_session_id = auth_data.get("logical_session_id")
    websocket.scope["voice_call_session_id"] = logical_session_id
    logger.info(f"WebSocket connection established for user_id={user_id}, device={device_fingerprint_hash}")
    volatile_session_nonce = await manager.connect(
        websocket,
        user_id,
        device_fingerprint_hash,
        logical_session_id=logical_session_id,
        supports_task_update_jobs=supports_task_update_jobs,
        supports_chat_metadata_recovery=supports_chat_metadata_recovery,
        supports_project_file_jobs=supports_project_file_jobs,
        supports_project_create_requests=supports_project_create_requests,
        supports_project_create_location_picker="project_create_location_picker" in connection_capabilities,
        supports_plan_create_requests=supports_plan_create_requests,
        supports_remote_command_jobs=supports_remote_command_jobs,
        supports_memory_write_jobs=supports_memory_write_jobs,
        supports_chat_orchestration_jobs=supports_chat_orchestration_jobs,
        supports_storage_archive=supports_storage_archive,
        supports_canonical_embed_receipts=supports_canonical_embed_receipts,
        supports_typed_recovery_outputs=supports_typed_recovery_outputs,
        supports_empty_call_cleanup=supports_empty_call_cleanup,
        volatile_session_revoker=lambda nonce: revoke_volatile_ai_live_session(
            cache_service, nonce,
        ),
    )

    if _user_data.get("vault_key_id"):
        from backend.apps.ai.assistant_live_changes import flush_pending_assistant_changes
        await flush_pending_assistant_changes(
            cache_service, encryption_service, user_id,
            hashlib.sha256(user_id.encode()).hexdigest(), _user_data["vault_key_id"],
        )

    recovery_inventory_manager = _bound_recovery_inventory_manager(
        manager, user_id, device_fingerprint_hash, inventory_request_id, websocket,
    )
    if not await _send_initial_server_capabilities(
        websocket,
        manager,
        inventory_request_id,
        supports_opened_startup=getattr(websocket.app.state, "chat_sync_feed", None) is not None,
        keeps_draft=_one_frame_send_keeps_draft(websocket),
    ):
        return

    # A live socket must close at its absolute session deadline even if idle.
    pair_expiry_task: asyncio.Task | None = None
    pair_expires_at = auth_data.get("pair_expires_at")
    session_expires_at = auth_data.get("session_expires_at")
    deadlines = [int(value) for value in (pair_expires_at, session_expires_at) if value is not None]
    if deadlines:
        async def close_at_pair_deadline() -> None:
            await asyncio.sleep(max(0, min(deadlines) - time.time()))
            await websocket.close(code=status.WS_1008_POLICY_VIOLATION, reason="Session expired")

        pair_expiry_task = asyncio.create_task(close_at_pair_deadline())

    # Revocation can happen without a targetable connection hash, and must
    # terminate an idle socket as well as reject its next message.
    session_watch_task: asyncio.Task | None = None
    session_hash = auth_data.get("session_hash")
    if session_hash:
        from backend.core.api.app.services.cache_user_mixin import canonical_session_user_id
        async def watch_session_authority() -> None:
            while True:
                await asyncio.sleep(10)
                try:
                    # Follow refresh-token rotation of this socket's own logical
                    # session; a retired opening hash is not a revocation.
                    lineage = await get_session_lineage_state(
                        directus_service, cache_service, session_hash, user_id=user_id,
                    )
                    current_hash, state = lineage if lineage is not None else (session_hash, None)
                    link = await cache_service.get(f"session:{current_hash}")
                    link_user_id = canonical_session_user_id(link)
                    if (link_user_id != user_id
                            or state is None or state.get("risk_pending")):
                        if link_user_id != user_id:
                            category = (SessionAuthorityCloseCategory.SESSION_LINK_MISSING
                                        if link_user_id is None
                                        else SessionAuthorityCloseCategory.SESSION_LINK_MISMATCH)
                        elif state is None:
                            category = SessionAuthorityCloseCategory.STATE_MISSING
                        else:
                            category = SessionAuthorityCloseCategory.RISK_PENDING
                        log_session_authority_close(
                            logger, connection_hash=device_fingerprint_hash, category=category,
                        )
                        await websocket.close(code=status.WS_1008_POLICY_VIOLATION, reason="Session invalid")
                        return
                except Exception as exc:
                    authority_status = exc.status_code if isinstance(exc, HTTPException) else 0
                    category = (SessionAuthorityCloseCategory.AUTHORITY_REJECTED
                                if authority_status in (401, 403)
                                else SessionAuthorityCloseCategory.AUTHORITY_UNAVAILABLE)
                    log_session_authority_close(
                        logger, connection_hash=device_fingerprint_hash, category=category,
                        authority_status=authority_status,
                    )
                    await websocket.close(code=status.WS_1008_POLICY_VIOLATION, reason="Session unavailable")
                    return

        session_watch_task = asyncio.create_task(watch_session_authority())

    phased_sync_tasks: set[asyncio.Task] = set()
    route_tasks: set[asyncio.Task] = set()
    foreground_recovery_discovery_task: asyncio.Task | None = None
    foreground_lifecycle_seen = False
    initial_recovery_discovery_tasks: list[asyncio.Task] = []
    phased_sync_tail_task: asyncio.Task | None = None
    phased_sync_context: tuple[Optional[str], Optional[int]] | None = None

    initial_recovery_discovery_tasks = await begin_initial_recovery_discovery(
        manager=recovery_inventory_manager, directus_service=directus_service,
        user_id=user_id, user_id_hash=user_id_hash,
        device_fingerprint_hash=device_fingerprint_hash,
        supports_typed_recovery_outputs=supports_typed_recovery_outputs,
        get_epoch=lambda: ChatRecoveryCutoverController(
            cache_service, directus_service,
        ).get_epoch(authoritative=True),
        user_otel_attrs=user_otel_attrs,
        inventory_request_id=inventory_request_id,
    )

    asyncio.create_task(
        send_available_workflow_chat_deliveries(
            manager=manager,
            directus_service=directus_service,
            user_id=user_id,
            device_fingerprint_hash=device_fingerprint_hash,
            user_otel_attrs=user_otel_attrs,
        )
    )

    if supports_chat_metadata_recovery:
        asyncio.create_task(send_available_metadata_jobs(
            manager=manager, directus_service=directus_service, user_id=user_id,
            user_id_hash=user_id_hash, device_fingerprint_hash=device_fingerprint_hash,
            inventory_request_id=inventory_request_id,
        ))

    if supports_task_update_jobs:
        asyncio.create_task(
            send_available_task_update_jobs(
                manager=manager,
                cache_service=cache_service,
                user_id=user_id,
                device_fingerprint_hash=device_fingerprint_hash,
                complete_inventory=complete_task_inventory,
                inventory_request_id=inventory_request_id,
            )
        )

    if supports_chat_orchestration_jobs:
        asyncio.create_task(
            send_pending_chat_orchestration_jobs(
                manager=manager,
                cache_service=cache_service,
                encryption_service=encryption_service,
                user_id=user_id,
                device_fingerprint_hash=device_fingerprint_hash,
            )
        )

    reconnect_chat_id = manager.get_active_chat(user_id, device_fingerprint_hash)
    if supports_project_file_jobs and reconnect_chat_id:
        asyncio.create_task(
            send_available_project_file_operations(
                manager=manager,
                cache_service=cache_service,
                directus_service=directus_service,
                user_id=user_id,
                device_fingerprint_hash=device_fingerprint_hash,
                chat_id=reconnect_chat_id,
            )
        )

    # Deliver any pending reminder notifications that fired while the user was offline.
    # This runs as a background task so it doesn't block the WebSocket message loop.
    asyncio.create_task(
        _deliver_pending_reminders(cache_service, manager, user_id, device_fingerprint_hash)
    )

    # Deliver any embeds pending client encryption (runs after reminders with extra delay)
    asyncio.create_task(
        _deliver_pending_embeds(
            cache_service, encryption_service, manager, user_id, user_id_hash, device_fingerprint_hash
        )
    )

    # Deliver any Daily Inspiration items generated while the user was offline
    asyncio.create_task(
        _deliver_pending_inspirations(cache_service, manager, user_id, device_fingerprint_hash, user_id_hash)
    )
    
    # NOTE: Pending app settings/memories permission requests are no longer re-delivered
    # via WebSocket on reconnect. Instead, the request is persisted as a system message
    # in the chat history (encrypted, zero-knowledge). ChatHistory.svelte detects "unpaired"
    # requests (no matching response system message) and re-shows the permission dialog
    # automatically. This is more reliable than the previous Redis-based approach because
    # it works across all devices via the normal message sync infrastructure.

    try:
        volatile_session_registered = await register_volatile_ai_live_session(
            cache_service, volatile_session_nonce, user_id,
        )
    except Exception:
        volatile_session_registered = False
        logger.warning("Could not register volatile AI live session", exc_info=True)
    if volatile_session_registered:
        manager.confirm_volatile_session(websocket, volatile_session_nonce)
    else:
        manager.mark_volatile_session_unavailable(websocket)

    def schedule_foreground_recovery_discovery(*, replace: bool, request_id: str | None = None) -> None:
        nonlocal foreground_recovery_discovery_task
        if foreground_recovery_discovery_task is not None and not foreground_recovery_discovery_task.done():
            if not replace:
                return
            foreground_recovery_discovery_task.cancel()
        foreground_recovery_discovery_task = asyncio.create_task(_discover_foreground_recovery(
            manager=recovery_inventory_manager, cache_service=cache_service,
            directus_service=directus_service, user_id=user_id,
            user_id_hash=user_id_hash, device_fingerprint_hash=device_fingerprint_hash,
            supports_typed_recovery_outputs=supports_typed_recovery_outputs,
            user_otel_attrs=user_otel_attrs,
            request_id=request_id,
            inventory_empty_ack=complete_task_inventory,
            inventory_request_id=inventory_request_id,
        ))

    disconnect_reason = "Server closed connection"
    personal_snapshot_used = False
    personal_privacy_socket_state = PersonalPrivacySocketState()
    active_context_lane: ContextAdmissionLane | None = None

    async def close_after_metadata_failure(_error: BaseException) -> None:
        if websocket.application_state == WebSocketState.CONNECTED:
            await websocket.close(code=status.WS_1011_INTERNAL_ERROR, reason="Internal server error")

    metadata_lane = BackgroundMetadataLane(close_after_metadata_failure)
    # Encrypted model preference get/update run off the receive loop, in order.
    preference_lane = ChatModelPreferenceLane()
    # Chat content batches are read-only answers to their own request; loading
    # them (seconds for large chats) must not hold a turn's context frames.
    content_batch_lane = ChatModelPreferenceLane("Chat content batch")
    # One timeline card at a time per socket; a model call takes seconds.
    timeline_card_lane = ChatModelPreferenceLane("Timeline card")
    timeline_cards: list[asyncio.Task[None]] = []
    # The previous frame's type and start, so a frame that held this serial
    # receive loop is visible in the logs (send preparation queues behind it).
    previous_frame: tuple[str | None, float] | None = None
    # Frames are received while a handler runs, so a sent turn's own context
    # frames are handled before slower side frames sent just ahead of them.
    frame_reader = FrameReadAhead(lambda: receive_json_or_disconnect(websocket))
    try:
        while True:
            if previous_frame is not None:
                held_ms = (time.perf_counter() - previous_frame[1]) * 1000
                if held_ms >= SLOW_FRAME_LOG_MS:
                    logger.info("Socket frame held receive loop type=%s ms=%.1f", previous_frame[0], held_ms)
                previous_frame = None
            if active_context_lane is None:
                data = await frame_reader.next()
            else:
                data, still_admitting = await active_context_lane.receive_next(frame_reader.next)
                if not still_admitting:
                    active_context_lane = None
            frame_received_at = time.perf_counter()
            try:
                volatile_session_live = await refresh_volatile_ai_live_session(
                    cache_service, volatile_session_nonce, user_id,
                )
            except Exception:
                volatile_session_live = False
                logger.warning("Could not refresh volatile AI live session", exc_info=True)
            if not volatile_session_live:
                # This socket must reconnect for a new nonce. Ordinary saved-chat
                # traffic remains available; incognito dispatch fails closed.
                manager.mark_volatile_session_unavailable(websocket)
            else:
                manager.confirm_volatile_session(websocket, volatile_session_nonce)
            logger.debug(
                f"Received message from User {user_id}, Device {device_fingerprint_hash}. "
                f"Envelope summary: {_safe_payload_summary(data)}"
            )

            message_type = data.get("type")
            payload = data.get("payload", {})
            previous_frame = (message_type if isinstance(message_type, str) else None, frame_received_at)
            timeline_frame = _turn_timeline_frame(message_type, payload)
            if timeline_frame is not None:
                # Socket arrival vs. handler start shows head-of-line wait per turn frame.
                turn_timeline.mark(f"api_{timeline_frame[1]}_socket", frame_reader.last_received_ms,
                                   turn_id=timeline_frame[0], user_id=user_id)
                turn_timeline.mark(f"api_{timeline_frame[1]}_handler_start",
                                   turn_id=timeline_frame[0], user_id=user_id)
            await metadata_lane.before(message_type)
            if message_type == "update_post_processing_metadata":
                # Off the receive loop so this socket's next send preparation
                # never queues behind the previous turn's durable write.
                lane_payload = payload
                metadata_lane.submit(lambda lane_payload=lane_payload: handle_post_processing_metadata(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    user_id=user_id,
                    user_id_hash=user_id_hash,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=lane_payload,
                    user_otel_attrs=user_otel_attrs,
                ))
            elif message_type in {"chat_turn_admit", "chat_turn_context_ready"}:
                logger.info("Chat turn frame stage=session_refresh type=%s ms=%.1f", message_type,
                            (time.perf_counter() - frame_received_at) * 1000)
            if presence_legacy_apple and message_type != "native_client_lifecycle":
                await refresh_legacy_apple_presence_on_message(
                    cache_service, user_id, presence_connection_id, presence_foreground,
                    manager.get_active_chat(user_id, device_fingerprint_hash),
                )

            # Recheck connections admitted before activation. The legacy full-chat
            # operation reads only PostgreSQL and cannot return an archived chat.
            if not supports_storage_archive or message_type == "get_chat_messages":
                try:
                    async with asyncio.timeout(5):
                        archive_active = await archive_phase_active(directus_service)
                except Exception:
                    await websocket.send_json({"type": "error", "payload": {
                        "message": "Storage compatibility temporarily unavailable"}})
                    continue
                if archive_active:
                    await websocket.send_json({"type": "update_required", "payload": {
                        "required_capability": REQUIRED_CAPABILITY,
                        "use_bounded_reader": message_type == "get_chat_messages"}})
                    if not supports_storage_archive:
                        await websocket.close(code=4406)
                        break
                    continue

            if message_type in {"chat_turn_admit", "chat_turn_preflight"} and isinstance(payload, dict) and ("privacy_receipt_id" in payload or "privacy_generation" in payload):
                receipt_started = time.perf_counter()
                valid_receipt = personal_privacy_socket_state.consume(payload, auth_data)
                if valid_receipt:
                    try:
                        valid_receipt = await _fresh_personal_snapshot_authority(
                            cache_service=cache_service, directus_service=directus_service, auth_data=auth_data,
                        )
                    except Exception:
                        valid_receipt = False
                logger.info("Personal privacy admission auth_ms=%.2f authorized=%s",
                            (time.perf_counter() - receipt_started) * 1000, valid_receipt)
                if not valid_receipt:
                    await websocket.send_json({"type": "error", "payload": {
                        "code": "invalid_personal_privacy_receipt", "turn_id": payload.get("turn_id"),
                        "message": "Personal privacy preparation must be refreshed.",
                    }})
                    continue

            # Process different message types
            if message_type == "personal_memory_snapshot":
                already_used = personal_snapshot_used
                personal_snapshot_used = True
                await handle_personal_memory_snapshot(
                    websocket=websocket, payload=payload, auth_data=auth_data,
                    cache_service=cache_service, directus_service=directus_service,
                    already_used=already_used,
                )
            elif message_type == "personal_send_context_snapshot":
                if isinstance(payload, dict) and "purpose" in payload:
                    await handle_personal_send_context_snapshot_v2(
                        websocket=websocket, payload=payload, auth_data=auth_data,
                        cache_service=cache_service, directus_service=directus_service,
                        socket_state=personal_privacy_socket_state,
                    )
                else:
                    already_used = personal_snapshot_used
                    personal_snapshot_used = True
                    await handle_personal_send_context_snapshot(
                        websocket=websocket, payload=payload, auth_data=auth_data,
                        cache_service=cache_service, directus_service=directus_service,
                        already_used=already_used,
                    )
            elif message_type in {"chat_metadata_warmup", "workflow_metadata_warmup"}:
                # First-party session-authenticated WS surface. No text, inference, credits,
                # or response payload; Team membership is checked before cache access.
                warmup_result_type = f"{message_type}_result"
                warmup_status, team_id = accept_workflow_warmup_request(workflow_warmup_request_times, payload)
                await manager.send_personal_message(
                    {"type": warmup_result_type, "payload": {"status": warmup_status}},
                    user_id, device_fingerprint_hash,
                )
                if warmup_status == "accepted":
                    async def run_workflow_warmup(scoped_user_id: str = user_id,
                                                  scoped_team_id: str | None = team_id,
                                                  result_type: str = warmup_result_type) -> None:
                        try:
                            result_status = await warm_workflow_metadata(
                                cache_service=cache_service, directus_service=directus_service,
                                user_id=scoped_user_id, team_id=scoped_team_id,
                            )
                        except (PermissionError, TeamPermissionError):
                            result_status = "forbidden"
                        except Exception:
                            logger.debug("Optional Workflow metadata warmup unavailable", exc_info=True)
                            result_status = "unavailable"
                        await manager.send_personal_message(
                            {"type": result_type, "payload": {"status": result_status}},
                            scoped_user_id, device_fingerprint_hash,
                        )
                    warmup_task = asyncio.create_task(run_workflow_warmup())
                    _workflow_metadata_warmup_tasks.add(warmup_task)
                    warmup_task.add_done_callback(_workflow_metadata_warmup_tasks.discard)
            elif message_type == "update_draft":
                await handle_update_draft(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )
            elif message_type == "update_title":
                await handle_update_title(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )
            elif message_type == "sync_offline_changes":
                 await handle_sync_offline_changes(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                 )
            elif message_type == "get_chat_messages":
                await handle_get_chat_messages(
                    websocket=websocket,
                    manager=manager,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )
            
            elif message_type == "ping":
                await manager.send_personal_message({"type": "pong"}, user_id, device_fingerprint_hash)
            

            elif message_type == "chat_turn_admit":
                def schedule_context_dispatch(lane: ContextAdmissionLane) -> None:
                    nonlocal active_context_lane
                    if active_context_lane is not None:
                        raise RuntimeError("A chat admission continuation is already active")
                    active_context_lane = lane

                await handle_chat_turn_admit(
                    websocket=websocket, manager=manager, cache_service=cache_service,
                    directus_service=directus_service, encryption_service=encryption_service,
                    user_id=user_id, user_id_hash=user_id_hash,
                    device_fingerprint_hash=device_fingerprint_hash,
                    stable_device_fingerprint_hash=stable_device_fingerprint_hash,
                    payload=payload, user_otel_attrs=user_otel_attrs,
                    is_allowlisted_test_account=is_allowlisted_test_account,
                    schedule_context_dispatch=schedule_context_dispatch,
                    on_durable_admission=lambda: personal_privacy_socket_state.mark_admitted(payload),
                )
                logger.info("Chat turn frame stage=admit_handler_done ms=%.1f turn_hash=%s",
                            (time.perf_counter() - frame_received_at) * 1000, _turn_hash(payload))
                turn_timeline.mark("api_admit_handler_done", turn_id=payload.get("turn_id"), user_id=user_id)

            elif message_type == "chat_turn_context_ready":
                from .handlers.websocket_handlers.client_context_ready_handler import handle_client_context_ready

                await handle_client_context_ready(
                    user_otel_attrs=user_otel_attrs,
                    manager=manager, cache_service=cache_service,
                    directus_service=directus_service, encryption_service=encryption_service,
                    user_id=user_id, device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                )
                logger.info("Chat turn frame stage=context_handler_done ms=%.1f turn_hash=%s",
                            (time.perf_counter() - frame_received_at) * 1000, _turn_hash(payload))
                if timeline_frame is not None:
                    turn_timeline.mark(f"api_{timeline_frame[1]}_handler_done",
                                       turn_id=timeline_frame[0], user_id=user_id)

            elif message_type == "chat_turn_context_failed":
                from .handlers.websocket_handlers.client_context_ready_handler import handle_client_context_failed

                await handle_client_context_failed(
                    user_otel_attrs=user_otel_attrs,
                    manager=manager, cache_service=cache_service,
                    directus_service=directus_service, encryption_service=encryption_service,
                    user_id=user_id, device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                )

            elif message_type == "chat_turn_preflight":
                privacy_preflight_ack = await handle_chat_turn_preflight(
                    websocket=websocket,
                    manager=manager,
                    directus_service=directus_service,
                    user_id=user_id,
                    user_id_hash=user_id_hash,
                    device_fingerprint_hash=device_fingerprint_hash,
                    stable_device_fingerprint_hash=stable_device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

                if privacy_preflight_ack and privacy_preflight_ack.get("preflight_id"):
                    personal_privacy_socket_state.mark_admitted(payload)

            elif message_type == "assistant_speech":
                await handle_assistant_speech_event(
                    user_otel_attrs=user_otel_attrs,
                    manager=manager,
                    directus_service=directus_service,
                    cache_service=cache_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                )

            elif message_type in {"metadata_jobs_request", "metadata_job_claim", "metadata_job_persist"}:
                if not supports_chat_metadata_recovery:
                    await websocket.send_json({"type": "error", "payload": {"code": "metadata_capability_required",
                        "request_id": payload.get("request_id"), "job_id": payload.get("job_id")}})
                    continue
                now = time.monotonic()
                metadata_request_times[:] = [value for value in metadata_request_times if value > now - 60]
                if len(metadata_request_times) >= 240:
                    await websocket.send_json({"type": "error", "payload": {
                        "code": "metadata_rate_limited", "request_id": payload.get("request_id"),
                        "job_id": payload.get("job_id"),
                    }})
                    continue
                metadata_request_times.append(now)
                if message_type == "metadata_jobs_request":
                    await send_available_metadata_jobs(
                        manager=manager, directus_service=directus_service, user_id=user_id,
                        user_id_hash=user_id_hash, device_fingerprint_hash=device_fingerprint_hash,
                        # Echo only the original request's nonce, and only when
                        # the retry itself names that same discovery. Never echo
                        # a caller-supplied foreign nonce or a manager lookup.
                        inventory_request_id=(inventory_request_id
                            if payload.get("inventory_request_id") == inventory_request_id else None),
                    )
                elif message_type == "metadata_job_persist":
                    # A durable chat metadata write: on the lane, after the
                    # post-processing write before it, without holding reads.
                    persist_payload = payload
                    metadata_lane.submit(lambda persist_payload=persist_payload: handle_metadata_recovery(
                        user_otel_attrs=user_otel_attrs,
                        manager=manager, cache_service=cache_service, directus_service=directus_service,
                        user_id=user_id, user_id_hash=user_id_hash,
                        device_fingerprint_hash=device_fingerprint_hash, payload=persist_payload,
                        persist=True,
                    ))
                else:
                    await handle_metadata_recovery(
                        user_otel_attrs=user_otel_attrs,
                        manager=manager, cache_service=cache_service, directus_service=directus_service,
                        user_id=user_id, user_id_hash=user_id_hash,
                        device_fingerprint_hash=device_fingerprint_hash, payload=payload,
                        persist=False,
                    )

            elif message_type == "recovery_job_claim":
                await handle_recovery_job_claim(
                    manager=manager,
                    directus_service=directus_service,
                    user_id=user_id,
                    user_id_hash=user_id_hash,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "recovery_output_get":
                await handle_recovery_output_get(
                    manager=manager, directus_service=directus_service,
                    s3_service=getattr(websocket.app.state, "s3_service", None),
                    user_id=user_id, user_id_hash=user_id_hash,
                    device_fingerprint_hash=device_fingerprint_hash, payload=payload,
                )

            elif message_type == "recovery_output_status":
                await handle_recovery_output_status(
                    manager=manager, directus_service=directus_service,
                    user_id=user_id, user_id_hash=user_id_hash,
                    device_fingerprint_hash=device_fingerprint_hash, payload=payload,
                )

            elif message_type == "recovery_output_persist_message":
                await handle_recovery_output_persist_message(
                    manager=manager, directus_service=directus_service,
                    user_id=user_id, user_id_hash=user_id_hash,
                    device_fingerprint_hash=device_fingerprint_hash, payload=payload,
                )

            elif message_type == "recovery_output_persist_summary":
                await handle_recovery_output_persist_summary(
                    manager=manager, directus_service=directus_service,
                    user_id=user_id, user_id_hash=user_id_hash,
                    device_fingerprint_hash=device_fingerprint_hash, payload=payload,
                )

            elif message_type == "recovery_output_ack_checkpoint":
                await handle_recovery_output_ack_checkpoint(
                    manager=manager, directus_service=directus_service,
                    user_id=user_id, user_id_hash=user_id_hash,
                    device_fingerprint_hash=device_fingerprint_hash, payload=payload,
                )

            elif message_type == "recovery_output_ack_embed":
                await handle_recovery_output_ack_embed(
                    manager=manager, directus_service=directus_service,
                    user_id=user_id, user_id_hash=user_id_hash,
                    device_fingerprint_hash=device_fingerprint_hash, payload=payload,
                )

            elif message_type == "recovery_job_renew":
                await handle_recovery_job_renew(
                    manager=manager,
                    directus_service=directus_service,
                    user_id=user_id,
                    user_id_hash=user_id_hash,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "recovery_job_persist":
                await handle_recovery_job_persist(
                    manager=manager,
                    directus_service=directus_service,
                    user_id=user_id,
                    user_id_hash=user_id_hash,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type in ("chat_orchestration_job_claim", "chat_orchestration_job_result"):
                if not supports_chat_orchestration_jobs:
                    await websocket.send_json({"type": "error", "payload": {"message": "Chat orchestration jobs require a chat-orchestration-jobs capable client"}})
                    continue
                if message_type == "chat_orchestration_job_claim":
                    await handle_chat_orchestration_job_claim(
                        user_otel_attrs=user_otel_attrs,
                        manager=manager, cache_service=cache_service, user_id=user_id,
                        device_fingerprint_hash=device_fingerprint_hash, payload=payload,
                    )
                else:
                    await handle_chat_orchestration_job_result(
                        user_otel_attrs=user_otel_attrs,
                        manager=manager, cache_service=cache_service, encryption_service=encryption_service,
                        user_id=user_id, device_fingerprint_hash=device_fingerprint_hash, payload=payload,
                    )

            elif message_type in ("memory_write_job_claim", "memory_write_job_result"):
                if not supports_memory_write_jobs:
                    await websocket.send_json({"type": "error", "payload": {"message": "Memory write jobs require a memory-write-jobs capable client"}})
                    continue
                memory_write_handler = (handle_memory_write_job_claim if message_type == "memory_write_job_claim"
                                        else handle_memory_write_job_result)
                await memory_write_handler(
                    user_otel_attrs=user_otel_attrs,
                    manager=manager,
                    cache_service=cache_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                )

            elif message_type == "task_update_job_claim":
                if not supports_task_update_jobs:
                    await websocket.send_json({"type": "error", "payload": {"message": "Task update jobs require a task-update-jobs capable client"}})
                    continue
                await handle_task_update_job_claim(
                    manager=manager,
                    cache_service=cache_service,
                    encryption_service=encryption_service,
                    user_id=user_id,
                    user_vault_key_id=_user_data.get("vault_key_id"),
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "task_update_job_persist":
                if not supports_task_update_jobs:
                    await websocket.send_json({"type": "error", "payload": {"message": "Task update jobs require a task-update-jobs capable client"}})
                    continue
                await handle_task_update_job_persist(
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "task_update_job_event_confirmed":
                if not supports_task_update_jobs:
                    await websocket.send_json({"type": "error", "payload": {"message": "Task update jobs require a task-update-jobs capable client"}})
                    continue
                await handle_task_update_job_event_confirmed(
                    manager=manager,
                    cache_service=cache_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "workflow_chat_delivery_claim":
                await handle_workflow_chat_delivery_claim(
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "workflow_chat_delivery_persist":
                await handle_workflow_chat_delivery_persist(
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "workflow_chat_delivery_ack":
                await handle_workflow_chat_delivery_ack(
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "chat_message_added":
                # This now handles new messages sent by the client.
                # The handler itself was refactored to include logic from the old handle_new_message.
                if (payload.get("is_incognito")
                        and manager.get_volatile_session_nonce(
                            user_id, device_fingerprint_hash,
                        ) is None):
                    await websocket.send_json({
                        "type": "error",
                        "payload": {
                            "code": "volatile_live_session_required",
                            # Nothing was done with it: the client may send it again on a new connection.
                            "message_id": (payload.get("message") or {}).get("message_id"),
                            "message": "Incognito AI requires a live authenticated session.",
                        },
                    })
                    continue
                manager.note_chat_sender(
                    user_id, payload.get("chat_id"), device_fingerprint_hash,
                    is_incognito=bool(payload.get("is_incognito")),
                )
                await handle_message_received(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service, # Pass DirectusService
                    encryption_service=encryption_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                    is_allowlisted_test_account=is_allowlisted_test_account,
                )

            elif message_type == "chat_system_message_added":
                # Handle system messages (app settings/memories response, focus mode, etc.)
                await handle_chat_system_message_added(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "delete_empty_call_chat":
                await handle_delete_empty_call_chat(
                    websocket=websocket, manager=manager, cache_service=cache_service,
                    directus_service=directus_service, encryption_service=encryption_service,
                    user_id=user_id, device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload, user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "delete_chat":
                await handle_delete_chat(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service, # Pass if needed by handler
                    encryption_service=encryption_service, # Pass if needed by handler
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )
            
            elif message_type == "revise_queued_message":
                now = time.monotonic()
                queued_revision_request_times[:] = [
                    value for value in queued_revision_request_times if value > now - 60
                ]
                if len(queued_revision_request_times) >= 20:
                    await manager.send_personal_message(
                        {"type": "queued_message_revision_rejected", "payload": {
                            "chat_id": payload.get("chat_id"),
                            "message_id": payload.get("message_id"),
                            "client_request_id": payload.get("client_request_id"),
                            "reason_code": "rate_limited", "retryable": True,
                        }}, user_id, device_fingerprint_hash,
                    )
                    continue
                queued_revision_request_times.append(now)
                await handle_revise_queued_message(
                    user_otel_attrs=user_otel_attrs,
                    manager=manager, cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    user_id=user_id, device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                )

            elif message_type == "get_queued_messages":
                now = time.monotonic()
                queued_snapshot_request_times[:] = [
                    value for value in queued_snapshot_request_times if value > now - 60
                ]
                if len(queued_snapshot_request_times) >= 60:
                    await manager.send_personal_message(
                        {"type": "error", "payload": {"code": "queue_rate_limited"}},
                        user_id, device_fingerprint_hash,
                    )
                    continue
                queued_snapshot_request_times.append(now)
                queue_chat_id = payload.get("chat_id")
                if isinstance(queue_chat_id, str) and queue_chat_id:
                    queued_state = await cache_service.get_queued_message_state(
                        queue_chat_id, user_id,
                    )
                    redis_snapshot_had_rows = bool(queued_state)
                    # Redis absence cannot prove the durable queue is empty after
                    # reconnect or cache loss; phased sync owns the row status.
                    queue_uncertain = not bool(queued_state)
                    if queued_state:
                        authorized = True
                        for queued_item in queued_state:
                            source = await cache_service.get_queued_message_member(
                                queue_chat_id, user_id, queued_item["message_id"],
                            )
                            if not source:
                                authorized = False
                                break
                            if source["member"].get("is_incognito"):
                                # Volatile queue state belongs to the live
                                # originating session, never another device.
                                authorized = False
                                break
                            team_id = source["member"].get("team_id")
                            if team_id:
                                try:
                                    await directus_service.team.require_team_role(
                                        team_id, user_id, {"owner", "admin", "member"},
                                    )
                                except TeamPermissionError:
                                    authorized = False
                                    break
                            elif not await directus_service.chat.check_chat_ownership(
                                queue_chat_id, user_id,
                            ):
                                authorized = False
                                break
                        if not authorized:
                            queued_state = []
                        else:
                            from backend.apps.ai.processing.queued_steering import reconcile_queued_revision_quarantine
                            queue_uncertain = not await reconcile_queued_revision_quarantine(
                                cache_service, directus_service, queue_chat_id,
                            )
                            queued_state = (
                                await cache_service.get_queued_message_state(queue_chat_id, user_id)
                                if not queue_uncertain else []
                            )
                    # Durable rows are the authority after Redis loss. Scope
                    # the lookup before reporting a missing queue member as
                    # paused; never reconstruct private AI context from storage.
                    try:
                        metadata = await directus_service.chat.get_chat_metadata(
                            queue_chat_id, admin_required=True,
                        )
                        durable_allowed = False
                        durable_team_hash = metadata.get("hashed_team_id") if metadata else None
                        if durable_team_hash:
                            snapshot_team_id = payload.get("team_id")
                            from backend.core.api.app.services.directus.team_methods import hash_id
                            if (isinstance(snapshot_team_id, str)
                                    and hash_id(snapshot_team_id) == durable_team_hash):
                                await directus_service.team.require_team_role(
                                    snapshot_team_id, user_id, {"owner", "admin", "member"},
                                )
                                durable_allowed = True
                        elif metadata:
                            durable_allowed = await directus_service.chat.check_chat_ownership(
                                queue_chat_id, user_id,
                            )
                        if durable_allowed:
                            durable = await directus_service.chat.list_pending_queued_messages(
                                queue_chat_id, user_id, hashed_team_id=durable_team_hash,
                            )
                            if durable.get("status") == "found":
                                present_ids = {item.get("message_id") for item in queued_state}
                                queue_uncertain = (
                                    bool(durable.get("truncated"))
                                    or (redis_snapshot_had_rows and not bool(queued_state))
                                )
                                for durable_row in durable.get("messages", []):
                                    paused_reason = durable_row.get("pause_reason")
                                    if (durable_row.get("queue_dispatch_status") == "queued"
                                            and durable_row.get("message_id") not in present_ids):
                                        still_in_redis = await cache_service.get_queued_message_member(
                                            queue_chat_id, user_id, durable_row["message_id"],
                                        )
                                        if still_in_redis:
                                            queue_uncertain = True
                                            continue
                                        paused = await directus_service.chat.mark_queued_message_paused(
                                            queue_chat_id, user_id, durable_row["message_id"],
                                            durable_row["queue_revision"], "queue_lost",
                                            hashed_team_id=durable_team_hash,
                                            queue_mode=durable_row.get("queue_mode"),
                                        )
                                        if paused.get("status") not in ("paused", "already_paused"):
                                            queue_uncertain = True
                                            continue
                                        paused_reason = "queue_lost"
                                    if paused_reason:
                                        await manager.send_personal_message(
                                            {"type": "queued_handoff_paused", "payload": {
                                                "chat_id": queue_chat_id,
                                                "message_id": durable_row["message_id"],
                                                "reason_code": paused_reason,
                                                "retryable": False,
                                            }}, user_id, device_fingerprint_hash,
                                        )
                            else:
                                queue_uncertain = True
                        else:
                            queued_state = []
                            queue_uncertain = True
                    except TeamPermissionError:
                        queued_state = []
                        queue_uncertain = True
                    except Exception:
                        logger.exception("Durable queued snapshot unavailable for chat %s", queue_chat_id)
                        queue_uncertain = True
                    await manager.send_personal_message(
                        message={"type": "queued_messages_snapshot", "payload": {
                            "chat_id": queue_chat_id,
                            "messages": queued_state,
                            "uncertain": queue_uncertain,
                            "active_task_id": (
                                await cache_service.get_active_ai_task(queue_chat_id)
                                if queued_state else None
                            ),
                        }},
                        user_id=user_id,
                        device_fingerprint_hash=device_fingerprint_hash,
                    )

            elif message_type == "delete_message":
                await handle_delete_message(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "replace_withdrawn_assistant_message":
                await handle_replace_withdrawn_message(
                    user_otel_attrs=user_otel_attrs,
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                )

            elif message_type == "add_message_highlight":
                await handle_add_message_highlight(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "update_message_highlight":
                await handle_update_message_highlight(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "remove_message_highlight":
                await handle_remove_message_highlight(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "upsert_code_run_output":
                await handle_upsert_code_run_output(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    user_id=user_id,
                    user_vault_key_id=_user_data.get("vault_key_id"),
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "request_code_run_output":
                await handle_request_code_run_output(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "upsert_notebook_run_output":
                await handle_upsert_notebook_run_output(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "request_notebook_run_output":
                await handle_request_notebook_run_output(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "request_cache_status":
                logger.debug(f"User {user_id}, Device {device_fingerprint_hash}: Received 'request_cache_status'.")
                try:
                    # Call the proper handler that returns both is_primed AND chat_count
                    await handle_sync_status_request(
                        websocket=websocket,
                        manager=manager,
                        cache_service=cache_service,
                        directus_service=directus_service,
                        encryption_service=encryption_service,
                        user_id=user_id,
                        device_fingerprint_hash=device_fingerprint_hash,
                        payload=payload,
                        user_otel_attrs=user_otel_attrs,
                    )
                except Exception as e_status_req:
                    logger.error(f"User {user_id}, Device {device_fingerprint_hash}: Error handling 'request_cache_status': {e_status_req}", exc_info=True)
                    try:
                        await manager.send_personal_message(
                            {"type": "error", "payload": {"message": "Failed to retrieve cache status."}},
                            user_id, device_fingerprint_hash
                        )
                    except Exception as send_err:
                        logger.error(f"User {user_id}, Device {device_fingerprint_hash}: Failed to send error for 'request_cache_status': {send_err}")

            elif message_type == "delete_draft":
                await handle_delete_draft(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "get_draft_versions":
                # Lightweight reconnect-reconciliation request.
                # Client sends a list of {chat_id, client_draft_v} for all chats that have
                # a locally-stored draft (draft_v > 0). Server looks up current Redis draft_v
                # for each and responds with "draft_versions_response". The client clears any
                # local draft whose server draft_v == 0 (draft was deleted on another device
                # while this device was offline).
                from .handlers.websocket_handlers.get_draft_versions_handler import handle_get_draft_versions
                await handle_get_draft_versions(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )
            elif message_type == "delete_draft_embed":
                # Deletes an uploaded file (image/PDF/recording) that was removed from
                # the message draft before being sent.  Cleans up S3 files, the
                # upload_files Directus record, and decrements storage_used_bytes.
                await handle_delete_draft_embed(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )
            elif message_type == "cancel_pdf_processing":
                # Cancels an in-progress PDF OCR Celery task (triggered when the user
                # presses Stop during the 'processing' phase, after upload is complete).
                # Revokes the Celery task, deletes S3 files + Directus record, and
                # broadcasts draft_embed_deleted to other devices for IndexedDB cleanup.
                await handle_cancel_pdf_processing(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )
            elif message_type == "request_chat_content_batch":
                from backend.core.api.app.services.chat_message_archive_service import ChatMessageArchiveService

                content_batch_lane.submit(lambda batch_payload=payload: handle_chat_content_batch(
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    manager=manager,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=batch_payload,
                    user_otel_attrs=user_otel_attrs,
                    archive_service=ChatMessageArchiveService(
                        directus_service=directus_service,
                        s3_service=getattr(websocket.app.state, "s3_service", None),
                    ),
                ))
            elif message_type == "timeline_card_get":
                # Stopgap until the Rust replacement. The receipt is used up here, in the order of
                # the socket's frames; the timeline service decides what its absence means.
                card_receipt = isinstance(payload, dict) and personal_privacy_socket_state.consume(payload, auth_data)
                answer_card = partial(
                    answer_timeline_card, manager=manager, directus=directus_service, secrets_manager=websocket.app.state.secrets_manager,
                    user_id=user_id, device=device_fingerprint_hash, payload=payload, receipt=card_receipt,
                    session_is_fresh=lambda: _fresh_personal_snapshot_authority(
                        cache_service=cache_service, directus_service=directus_service, auth_data=auth_data),
                    is_live=lambda: websocket.client_state == websocket.application_state == WebSocketState.CONNECTED,
                )
                timeline_cards = [card for card in timeline_cards if not card.done()]
                if len(timeline_cards) < MAX_WAITING_CARDS:
                    timeline_cards.append(timeline_card_lane.submit(answer_card))
                else:
                    await answer_card(busy=True)
            elif message_type == "store_chat_compression_checkpoint":
                await handle_store_chat_compression_checkpoint(
                    cache_service=cache_service,
                    directus_service=directus_service,
                    manager=manager,
                    user_id=user_id,
                    user_id_hash=user_id_hash,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )
            elif message_type == "get_compressed_chat_old_messages":
                await handle_get_compressed_chat_old_messages(
                    cache_service=cache_service,
                    directus_service=directus_service,
                    manager=manager,
                    user_id=user_id,
                    user_id_hash=user_id_hash,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                    s3_service=getattr(websocket.app.state, "s3_service", None),
                )
            elif message_type == "set_active_chat":
                active_chat_id = payload.get("chat_id") # Can be None to indicate no chat is active
                await handle_set_active_chat(
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    active_chat_id=active_chat_id,
                    user_otel_attrs=user_otel_attrs,
                    persist_last_opened=not socket_uses_opened_startup(
                        websocket, payload.get("team_id") if isinstance(payload.get("team_id"), str) else None,
                    ),
                )
                await report_presence(
                    cache_service, user_id, presence_connection_id, presence_client_type,
                    presence_foreground, presence_interactive, active_chat_id,
                )
                if supports_project_file_jobs and isinstance(active_chat_id, str) and active_chat_id:
                    await send_available_project_file_operations(
                        manager=manager,
                        cache_service=cache_service,
                        directus_service=directus_service,
                        user_id=user_id,
                        device_fingerprint_hash=device_fingerprint_hash,
                        chat_id=active_chat_id,
                    )
            elif message_type == "native_client_lifecycle":
                is_foreground = bool(payload.get("is_foreground", True))
                foreground_lifecycle_seen_before = foreground_lifecycle_seen
                was_foreground = manager.is_connection_completion_capable(
                    user_id, device_fingerprint_hash,
                )
                should_discover_recovery = should_rediscover_recovery_on_lifecycle(
                    is_foreground=is_foreground,
                    was_foreground=was_foreground,
                    lifecycle_seen=foreground_lifecycle_seen,
                )
                foreground_lifecycle_seen = True
                manager.set_connection_foreground(user_id, device_fingerprint_hash, is_foreground)
                presence_client_type, presence_legacy_apple = classify_lifecycle_client(payload, websocket.headers)
                presence_foreground = is_foreground
                presence_interactive = payload.get("interactive") is True
                await report_presence(
                    cache_service, user_id, presence_connection_id, presence_client_type,
                    presence_foreground, presence_interactive,
                    manager.get_active_chat(user_id, device_fingerprint_hash),
                )
                await manager.send_personal_message(
                    {
                        "type": "native_client_lifecycle_ack",
                        "payload": {"is_foreground": is_foreground},
                    },
                    user_id,
                    device_fingerprint_hash,
                )
                # Keep the initial legacy job scan alive across a foreground ACK.
                # A background transition cancels work; a later foreground ACK
                # starts a fresh job-only scan for clients without typed outputs.
                _reconcile_recovery_lifecycle_discovery(
                    initial_tasks=initial_recovery_discovery_tasks,
                    foreground_task=foreground_recovery_discovery_task,
                    is_foreground=is_foreground,
                    lifecycle_seen_before=foreground_lifecycle_seen_before,
                    should_discover=should_discover_recovery and manager.is_connection_completion_capable(
                        user_id, device_fingerprint_hash,
                    ),
                    supports_typed_outputs=supports_typed_recovery_outputs,
                    schedule=lambda: schedule_foreground_recovery_discovery(replace=True),
                )
            elif message_type == "request_recovery_discovery":
                if not manager.negotiated_typed_recovery_outputs(user_id, device_fingerprint_hash):
                    await manager.send_personal_message(
                        {"type": "error", "payload": {
                            "code": "client_capability_required",
                            "message": "This encrypted recovery operation requires an updated client.",
                        }}, user_id, device_fingerprint_hash,
                    )
                elif not foreground_lifecycle_seen or not manager.is_connection_completion_capable(
                    user_id, device_fingerprint_hash,
                ):
                    await manager.send_personal_message(
                        {"type": "error", "payload": {
                            "code": "recovery_requires_foreground",
                            "message": "Encrypted recovery requires a foreground client.",
                        }}, user_id, device_fingerprint_hash,
                    )
                else:
                    request_id = payload.get("request_id")
                    if request_id is not None and (not isinstance(request_id, str) or not 0 < len(request_id) <= 128):
                        await manager.send_personal_message(
                            {"type": "error", "payload": {"code": "invalid_request_id", "message": "Invalid recovery discovery request."}},
                            user_id, device_fingerprint_hash,
                        )
                        continue
                    # A correlated send needs all pages from a fresh scan. Old
                    # background fences cannot release its history snapshot.
                    schedule_foreground_recovery_discovery(replace=request_id is not None, request_id=request_id)
            elif message_type == "chat_message_viewed":
                try:
                    viewed = await handle_notification_read_receipt(
                        user_otel_attrs=user_otel_attrs,
                        directus_service=directus_service, cache_service=cache_service,
                        user_id=user_id, payload=payload,
                    )
                except Exception:
                    logger.warning("Notification viewed receipt unavailable for user %s", user_id[:8])
                    viewed = False
                request_id = payload.get("request_id")
                if isinstance(request_id, str) and 0 < len(request_id) <= 128:
                    await manager.send_personal_message(
                        message={"type": "notification_message_viewed_ack", "payload": {
                            "request_id": request_id, "chat_id": payload.get("chat_id"),
                            "message_id": payload.get("message_id"), "viewed": viewed,
                        }},
                        user_id=user_id, device_fingerprint_hash=device_fingerprint_hash,
                    )
            elif message_type in ("timeline_capabilities_get", "orchestrator_consent_get", "orchestrator_consent_set"):
                await handle_orchestrator_message(
                    manager=manager, config_manager=getattr(websocket.app.state, "config_manager", None), user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash, message_type=message_type, payload=payload)
            elif message_type == "orchestrator_route_get":
                # Beside the receive loop: the answer may take two seconds, the message sent next must not wait.
                # Four at once are enough for one person; a fifth waits here until one has ended.
                if len(route_tasks) >= 4:
                    await asyncio.wait(route_tasks, return_when=asyncio.FIRST_COMPLETED)
                route_task = asyncio.create_task(handle_orchestrator_route(
                    user_otel_attrs=user_otel_attrs,
                    manager=manager, config_manager=getattr(websocket.app.state, "config_manager", None),
                    secrets_manager=getattr(websocket.app.state, "secrets_manager", None), user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash, payload=payload,
                ))
                route_tasks.add(route_task)
                route_task.add_done_callback(route_tasks.discard)
            elif message_type == "orchestrator_call_news":
                await handle_orchestrator_call_news(
                    cache_service=cache_service, encryption_service=encryption_service, user_id=user_id,
                    config_manager=getattr(websocket.app.state, "config_manager", None), payload=payload)
            elif message_type == "team_notification_preview_capabilities":
                await handle_team_notification_preview_capabilities(
                    user_otel_attrs=user_otel_attrs,
                    websocket=websocket, manager=manager, directus_service=directus_service,
                    cache_service=cache_service, user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash, payload=payload,
                )
            elif message_type == "team_notification_preview_stage":
                await handle_team_notification_preview_stage(
                    user_otel_attrs=user_otel_attrs,
                    websocket=websocket, manager=manager, directus_service=directus_service,
                    cache_service=cache_service, encryption_service=encryption_service,
                    user_id=user_id, device_fingerprint_hash=device_fingerprint_hash, payload=payload,
                )
            elif message_type == "cancel_ai_task":
                await handle_cancel_ai_task(
                    websocket=websocket,
                    manager=manager,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    user_otel_attrs=user_otel_attrs,
                )
            elif message_type == "cancel_skill":
                # Handle request to cancel an individual skill execution
                # This cancels only the specific skill, NOT the entire AI response
                await handle_cancel_skill(
                    websocket=websocket,
                    manager=manager,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    cache_service=cache_service,
                    user_otel_attrs=user_otel_attrs,
                )
            elif message_type == "chat_focus_mode_deactivate":
                # Handle request to deactivate a focus mode for a chat
                # Triggered when user clicks "Stop Focus Mode" in context menu
                await handle_focus_mode_deactivate(
                    websocket=websocket,
                    manager=manager,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    cache_service=cache_service,
                    user_otel_attrs=user_otel_attrs,
                )
            elif message_type == "project_focus_decision":
                await handle_project_focus_decision(
                    user_otel_attrs=user_otel_attrs,
                    websocket=websocket, manager=manager, user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash, payload=payload,
                    cache_service=cache_service, directus_service=directus_service,
                )
            elif message_type == "project_focus_catalog_result":
                await handle_project_focus_catalog_result(
                    user_otel_attrs=user_otel_attrs,
                    websocket=websocket, manager=manager, user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash, payload=payload,
                    cache_service=cache_service, directus_service=directus_service,
                )
            elif message_type == "project_create_result":
                await handle_project_create_result(
                    user_otel_attrs=user_otel_attrs,
                    websocket=websocket, manager=manager, user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash, payload=payload,
                    cache_service=cache_service, directus_service=directus_service,
                )
            elif message_type == PLAN_CREATE_RESULT_MESSAGE:
                await handle_plan_create_result(
                    manager=manager, user_id=user_id, device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload, cache_service=cache_service,
                )
            elif message_type == "focus_mode_rejected":
                # Handle user rejection of focus mode during the countdown
                # Triggered when user clicks the embed or presses ESC within 4 seconds
                # Consumes the pending activation context and fires a non-focus continuation task
                await handle_focus_mode_rejected(
                    websocket=websocket,
                    manager=manager,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    user_otel_attrs=user_otel_attrs,
                )
            elif message_type == "sub_chat_confirmation":
                # Handle explicit approval/rejection before creating large sub-chat batches
                await handle_sub_chat_confirmation(
                    manager=manager,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    user_otel_attrs=user_otel_attrs,
                )
            elif message_type == "sub_chat_stop":
                await handle_sub_chat_stop(
                    manager=manager,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    user_otel_attrs=user_otel_attrs,
                )
            elif message_type == "update_encrypted_active_focus_id":
                # Client sends the E2E-encrypted focus ID after receiving focus_mode_activated.
                # The server cannot encrypt with the chat key, so the client encrypts and
                # sends it back for cache + Directus persistence.
                ueafi_chat_id = payload.get("chat_id")
                ueafi_encrypted = payload.get("encrypted_active_focus_id")
                if ueafi_chat_id and ueafi_encrypted:
                    try:
                        await cache_service.update_chat_active_focus_id(
                            user_id=user_id,
                            chat_id=ueafi_chat_id,
                            encrypted_focus_id=ueafi_encrypted
                        )
                        from backend.core.api.app.tasks.celery_config import app as celery_app_instance
                        celery_app_instance.send_task(
                            'app.tasks.persistence_tasks.persist_chat_active_focus_id',
                            kwargs={
                                "chat_id": ueafi_chat_id,
                                "encrypted_active_focus_id": ueafi_encrypted
                            },
                            queue='persistence'
                        )
                        logger.debug(f"Updated encrypted_active_focus_id for chat {ueafi_chat_id} from client")
                    except Exception as e:
                        logger.error(f"Error updating encrypted_active_focus_id for chat {ueafi_chat_id}: {e}", exc_info=True)
            elif message_type == "ai_response_completed":
                # Handle completed AI response sent by client for encrypted Directus storage
                await handle_ai_response_completed(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    user_id=user_id,
                    user_id_hash=user_id_hash,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "call_message_completed":
                await handle_call_message_completed(
                    user_otel_attrs=user_otel_attrs,
                    manager=manager, cache_service=cache_service,
                    directus_service=directus_service, user_id=user_id,
                    user_id_hash=user_id_hash, session_id=logical_session_id,
                    device_fingerprint_hash=device_fingerprint_hash, payload=payload,
                    legacy_session_hash=session_hash,
                )

            elif message_type == "local_agent_message_completed":
                await relay_local_agent_message(
                    manager=manager, cache_service=cache_service,
                    config_manager=getattr(websocket.app.state, "config_manager", None),
                    user_id=user_id, user_id_hash=user_id_hash,
                    device_fingerprint_hash=device_fingerprint_hash, payload=payload,
                )

            elif message_type == "voice_call_chat_prepare":
                await handle_voice_call_chat_prepare(
                    manager=manager, directus_service=directus_service,
                    user_id=user_id, user_id_hash=user_id_hash,
                    device_fingerprint_hash=device_fingerprint_hash, payload=payload,
                )

            elif message_type == "encrypted_chat_metadata":
                payload = await filter_generated_metadata_storage(payload=payload,
                    supports_recovery=supports_chat_metadata_recovery,
                    directus_service=directus_service, user_id_hash=user_id_hash)

                # Handle encrypted chat metadata and user message storage
                # This is the SEPARATE handler for encrypted data after preprocessing
                await handle_encrypted_chat_metadata(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    user_id=user_id,
                    user_id_hash=user_id_hash,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type in {"get_chat_model_preference", "update_chat_model_preference"}:
                # Off the receive loop (about a second of scope check and write)
                # so the send's privacy snapshot and admission do not queue
                # behind a model chosen just before sending.
                preference_payload = payload
                preference_operation = "get" if message_type == "get_chat_model_preference" else "update"
                preference_lane.submit(lambda preference_payload=preference_payload, preference_operation=preference_operation: handle_chat_model_preference(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=preference_payload,
                    operation=preference_operation,
                    user_otel_attrs=user_otel_attrs,
                ))

            elif message_type == "encrypted_suggested_followup_message":
                await handle_suggested_followup_metadata(
                    user_otel_attrs=user_otel_attrs,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                )

            elif message_type == "phased_sync_request":
                try:
                    phased_sync_context, context_changed, should_schedule = _cancel_superseded_phased_sync_tasks(
                        phased_sync_tasks,
                        phased_sync_context,
                        payload,
                    )
                except ValueError as sync_context_error:
                    await manager.send_personal_message(
                        {"type": "error", "payload": {"message": str(sync_context_error)}},
                        user_id,
                        device_fingerprint_hash,
                    )
                    continue
                if not should_schedule:
                    continue
                if context_changed:
                    phased_sync_tail_task = None
                previous_phased_sync_task = (
                    phased_sync_tail_task
                    if phased_sync_tail_task is not None and not phased_sync_tail_task.done()
                    else None
                )
                phased_sync_tail_task = _schedule_phased_sync_background(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                    previous_task=previous_phased_sync_task,
                )
                phased_sync_tasks.add(phased_sync_tail_task)
                phased_sync_tail_task.add_done_callback(phased_sync_tasks.discard)

            elif message_type == "sync_status_request":
                # Handle sync status requests
                await handle_sync_status_request(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "app_settings_memories_confirmed":
                # Handle app settings/memories confirmation from client
                # Client sends decrypted data when user confirms, server encrypts and caches
                await handle_app_settings_memories_confirmed(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "connected_account_permission_confirmed":
                await handle_connected_account_permission_confirmed(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type in ("project_sandbox_key_grant", "project_sandbox_key_decline"):
                await handle_project_sandbox_key_answer(
                    manager, cache_service, user_id, device_fingerprint_hash, payload,
                    granted=message_type == "project_sandbox_key_grant", user_otel_attrs=user_otel_attrs,
                )
            elif message_type == "e2b_upload_consent_answer":
                await handle_e2b_upload_consent_answer(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "store_app_settings_memories_entry":
                # Handle storing new/updated app settings/memories entry from client
                # Client sends encrypted entry for permanent storage in Directus
                # Server stores encrypted data (zero-knowledge) and broadcasts to other devices
                await handle_store_app_settings_memories_entry(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "delete_app_settings_memories_entry":
                # Handle deletion of an app settings/memories entry
                # Deletes from Directus and broadcasts to other devices for cross-device sync
                await handle_delete_app_settings_memories_entry(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "scroll_position_update":
                # Handle scroll position updates
                chat_id = payload.get("chat_id")
                message_id = payload.get("message_id")
                
                if not chat_id or not message_id:
                    logger.warning(f"Invalid scroll_position_update payload from user {user_id}")
                    continue
                
                # Update Redis cache immediately
                try:
                    await cache_service.update_chat_scroll_position(
                        user_id=user_id,
                        chat_id=chat_id,
                        message_id=message_id
                    )
                    logger.debug(f"User {user_id}: Updated scroll position for chat {chat_id} to message {message_id}")
                except Exception as e:
                    logger.error(f"User {user_id}: Failed to update scroll position: {str(e)}")

            elif message_type == "chat_read_status_update":
                # Handle read status updates
                chat_id = payload.get("chat_id")
                unread_count = payload.get("unread_count", 0)
                
                if not chat_id:
                    logger.warning(f"Invalid chat_read_status_update payload from user {user_id}")
                    continue
                
                # Update Redis cache and Directus immediately for read status (important for badges)
                try:
                    await cache_service.update_chat_read_status(
                        user_id=user_id,
                        chat_id=chat_id,
                        unread_count=unread_count
                    )
                    
                    # Update Directus immediately for read status (important for badges)
                    await directus_service.chat.update_chat_read_status(
                        chat_id=chat_id,
                        unread_count=unread_count
                    )
                    
                    # Broadcast read status to all OTHER devices for real-time cross-device sync.
                    # Without this, Device B keeps showing an unread badge until next page reload.
                    await manager.broadcast_to_user(
                        message={
                            "type": "chat_read_status_updated",
                            "payload": {
                                "chat_id": chat_id,
                                "unread_count": unread_count,
                            },
                        },
                        user_id=user_id,
                        exclude_device_hash=device_fingerprint_hash,
                    )

                    logger.info(f"User {user_id}: Updated and broadcast read status for chat {chat_id}: unread_count = {unread_count}")
                except Exception as e:
                    logger.error(f"User {user_id}: Failed to update read status: {str(e)}")

            elif message_type == "store_embed":
                if not permits_canonical_embed_write(
                    supports_receipts=supports_canonical_embed_receipts,
                    supports_typed_outputs=supports_typed_recovery_outputs,
                    recovery_record_id=payload.get("recovery_record_id"),
                ):
                    await manager.send_personal_message(
                        {"type": "error", "payload": {"code": "client_capability_required",
                         "request_id": payload.get("request_id"),
                         "message": "Canonical embed writes require an updated client."}},
                        user_id, device_fingerprint_hash,
                    )
                    continue
                # Handle storing encrypted embed in Directus (zero-knowledge).
                # Plain writes run on the background lane (admission never reads them);
                # a recovery bundle touches the chat's message, so it runs inline.
                if carries_recovery_bundle(payload):
                    await metadata_lane.drain()
                    await handle_store_embed(
                        websocket=websocket,
                        manager=manager,
                        cache_service=cache_service,
                        directus_service=directus_service,
                        user_id=user_id,
                        device_fingerprint_hash=device_fingerprint_hash,
                        payload=payload,
                        user_otel_attrs=user_otel_attrs,
                    )
                else:
                    embed_payload = payload
                    metadata_lane.submit(lambda embed_payload=embed_payload: handle_store_embed(
                        websocket=websocket,
                        manager=manager,
                        cache_service=cache_service,
                        directus_service=directus_service,
                        user_id=user_id,
                        device_fingerprint_hash=device_fingerprint_hash,
                        payload=embed_payload,
                        user_otel_attrs=user_otel_attrs,
                    ))
            elif message_type == "store_embed_keys":
                if not permits_canonical_embed_write(
                    supports_receipts=supports_canonical_embed_receipts,
                    supports_typed_outputs=supports_typed_recovery_outputs,
                    recovery_record_id=payload.get("recovery_record_id"),
                ):
                    await manager.send_personal_message(
                        {"type": "error", "payload": {"code": "client_capability_required",
                         "request_id": payload.get("request_id"),
                         "message": "Canonical embed writes require an updated client."}},
                        user_id, device_fingerprint_hash,
                    )
                    continue
                # Handle storing wrapped embed keys in Directus embed_keys collection (zero-knowledge)
                # This implements the wrapped key architecture for offline sharing and cross-chat access.
                # On the background lane: the next turn's frames pass it, every other frame waits.
                keys_payload = payload
                metadata_lane.submit(lambda keys_payload=keys_payload: handle_store_embed_keys(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=keys_payload,
                    user_otel_attrs=user_otel_attrs,
                ))
            elif message_type == "store_embed_diff":
                if not permits_canonical_embed_write(
                    supports_receipts=supports_canonical_embed_receipts,
                    supports_typed_outputs=supports_typed_recovery_outputs,
                    recovery_record_id=payload.get("recovery_record_id"),
                ):
                    await manager.send_personal_message(
                        {"type": "error", "payload": {"code": "client_capability_required",
                         "request_id": payload.get("request_id"),
                         "message": "Canonical embed writes require an updated client."}},
                        user_id, device_fingerprint_hash,
                    )
                    continue
                # Handle storing encrypted embed version rows in Directus (zero-knowledge)
                diff_payload = payload
                metadata_lane.submit(lambda diff_payload=diff_payload: handle_store_embed_diff(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=diff_payload,
                    user_otel_attrs=user_otel_attrs,
                ))
            elif message_type == "slides_present_state":
                await handle_slides_present_state(
                    user_otel_attrs=user_otel_attrs,
                    manager=manager,
                    directus_service=directus_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                )
            elif message_type == "commit_embed_revision":
                if not permits_canonical_embed_write(
                    supports_receipts=supports_canonical_embed_receipts,
                    supports_typed_outputs=supports_typed_recovery_outputs,
                    recovery_record_id=payload.get("recovery_record_id"),
                ):
                    await manager.send_personal_message(
                        {"type": "error", "payload": {"code": "client_capability_required",
                         "request_id": payload.get("request_id"),
                         "message": "Canonical embed writes require an updated client."}},
                        user_id, device_fingerprint_hash,
                    )
                    continue
                await handle_commit_embed_revision(
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )
            elif message_type == "commit_chat_diagram_revision":
                if not permits_canonical_embed_write(
                    supports_receipts=supports_canonical_embed_receipts,
                    supports_typed_outputs=supports_typed_recovery_outputs,
                    recovery_record_id=payload.get("recovery_record_id"),
                ):
                    await manager.send_personal_message(
                        {"type": "error", "payload": {"code": "client_capability_required",
                         "request_id": payload.get("request_id"),
                         "message": "Canonical embed writes require an updated client."}},
                        user_id, device_fingerprint_hash,
                    )
                    continue
                await handle_commit_chat_diagram_revision(
                    manager=manager, cache_service=cache_service,
                    directus_service=directus_service, user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload, user_otel_attrs=user_otel_attrs,
                )
            elif message_type == "request_embed":
                from .handlers.websocket_handlers.request_embed_handler import handle_request_embed
                await handle_request_embed(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "delete_new_chat_suggestion":
                logger.debug(
                    "Handling delete_new_chat_suggestion with payload summary: "
                    f"{_safe_payload_summary(payload)}"
                )
                await handle_delete_new_chat_suggestion(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "email_notification_settings_get":
                await handle_email_notification_settings_get(
                    manager=manager, directus_service=directus_service, user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash, payload=payload,
                )
            elif message_type == "email_notification_settings":
                # Handle email notification settings update
                logger.debug(
                    "Handling email_notification_settings with payload summary: "
                    f"{_safe_payload_summary(payload)}"
                )
                await handle_email_notification_settings(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "load_more_chats":
                await handle_load_more_chats(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "sync_metadata_chats":
                _schedule_sync_metadata_chats_background(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "inspiration_viewed":
                # Client reports that a Daily Inspiration banner was seen by the user.
                # Record the view in cache for the daily generation job (view count → generation count).
                logger.debug(
                    f"Handling inspiration_viewed from user {user_id[:8]}... "
                    f"payload summary: {_safe_payload_summary(payload)}"
                )
                await handle_inspiration_viewed(
                    cache_service=cache_service,
                    user_id=user_id,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "daily_inspiration_received":
                # Client ACKs that it received and stored the pending daily inspirations.
                # Now safe to clear the pending delivery cache so they are not re-delivered.
                logger.debug(f"Handling daily_inspiration_received ACK from user {user_id[:8]}...")
                await handle_inspiration_received(
                    cache_service=cache_service,
                    user_id=user_id,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "sync_inspiration_chat":
                # Client created a chat from a Daily Inspiration click (local-only).
                # Sync to server cache and broadcast to other devices so the chat
                # appears everywhere with title, category, and the assistant message.
                logger.debug(f"Handling sync_inspiration_chat from user {user_id[:8]}...")
                await handle_sync_inspiration_chat(
                    manager=manager,
                    cache_service=cache_service,
                    encryption_service=encryption_service,
                    user_id=user_id,
                    user_id_hash=user_id_hash,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "update_chat":
                # Handle pin/unpin chat updates (currently the only field sent via update_chat).
                # Persists to Redis cache + Directus, broadcasts to other devices.
                if "pinned" in payload:
                    logger.debug(
                        f"Handling update_chat (pinned) from user {user_id[:8]}... "
                        f"chat_id={payload.get('chat_id')}"
                    )
                    await handle_update_chat_pinned(
                        manager=manager,
                        cache_service=cache_service,
                        directus_service=directus_service,
                        user_id=user_id,
                        device_fingerprint_hash=device_fingerprint_hash,
                        payload=payload,
                        user_otel_attrs=user_otel_attrs,
                    )
                else:
                    logger.warning(
                        f"Received update_chat with no recognized fields from "
                        f"{user_id}/{device_fingerprint_hash}: {list(payload.keys())}"
                    )

            elif message_type == "chat_sync_delta_request":
                # architecture.sync@2 feed; rejected unless the socket opted in.
                websocket.app.state.chat_sync_feed.schedule_ws_request(websocket, user_id, payload)

            elif message_type == "project_task_sync_subscribe":
                try:
                    await websocket.app.state.project_task_sync.subscribe(websocket, user_id, payload)
                except Exception as exc:
                    logger.warning("Task sync subscription rejected: %s", type(exc).__name__)
                    code = "access_revoked" if isinstance(exc, PermissionError) or type(exc).__name__ == "TeamPermissionError" else "sync_deferred"
                    await websocket.send_json({"type": "project_task_sync_error", "payload": {"code": code}})

            elif message_type in LIVE_ITEM_MESSAGE_TYPES:
                # Sealed packets only; the relay never parses payloads.
                await websocket.app.state.live_items.handle(websocket, user_id, message_type, payload)

            elif message_type == "project_remote_access_register":
                await handle_project_remote_access_register(
                    websocket=websocket,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    stable_device_fingerprint_hash=stable_device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )
                # Registration is the source-readiness edge. Re-offer any
                # still-live operation for this explicitly assigned chat once;
                # heartbeats do not republish and cannot create a claim loop.
                source_ready_chat_id = manager.get_active_chat(
                    user_id, device_fingerprint_hash
                )
                if (
                    supports_project_file_jobs
                    and isinstance(source_ready_chat_id, str)
                    and source_ready_chat_id
                ):
                    await send_available_project_file_operations(
                        manager=manager,
                        cache_service=cache_service,
                        directus_service=directus_service,
                        user_id=user_id,
                        device_fingerprint_hash=device_fingerprint_hash,
                        chat_id=source_ready_chat_id,
                    )

            elif message_type == "project_remote_access_heartbeat":
                websocket.app.state.project_task_sync.reconcile(websocket)
                await handle_project_remote_access_heartbeat(
                    websocket=websocket,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "project_remote_access_disconnect":
                await handle_project_remote_access_disconnect(
                    websocket=websocket,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "project_remote_access_complete":
                await handle_project_remote_access_complete(
                    websocket=websocket,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "project_file_operation_claim":
                if not supports_project_file_jobs:
                    await websocket.send_json({"type": "project_file_operation_error", "payload": {"operation_id": payload.get("operation_id"), "code": "project_file_jobs_capability_required"}})
                    continue
                await handle_project_file_operation_claim(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "project_file_operation_result":
                if not supports_project_file_jobs:
                    await websocket.send_json({"type": "project_file_operation_error", "payload": {"operation_id": payload.get("operation_id"), "code": "project_file_jobs_capability_required"}})
                    continue
                await handle_project_file_operation_result(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "project_file_operation_reject":
                if not supports_project_file_jobs:
                    await websocket.send_json({"type": "project_file_operation_error", "payload": {"operation_id": payload.get("operation_id"), "code": "project_file_jobs_capability_required"}})
                    continue
                await handle_project_file_operation_reject(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type in {
                "remote_command_prepare",
                "remote_command_recover",
                "remote_command_reject",
                "remote_command_claim",
                "remote_command_discover",
                "remote_command_revalidate",
                "remote_command_event",
                "remote_command_source_completion",
                "remote_command_stop",
                "remote_command_origin_completion",
            }:
                if not supports_remote_command_jobs:
                    await websocket.send_json(
                        {
                            "type": "remote_command_error",
                            "payload": {
                                "execution_id": payload.get("execution_id"),
                                "code": "remote_command_jobs_capability_required",
                            },
                        }
                    )
                    continue
                remote_command_handler = {
                    "remote_command_prepare": handle_remote_command_prepare,
                    "remote_command_recover": handle_remote_command_recover,
                    "remote_command_reject": handle_remote_command_reject,
                    "remote_command_claim": handle_remote_command_claim,
                    "remote_command_discover": handle_remote_command_discover,
                    "remote_command_revalidate": handle_remote_command_revalidate,
                    "remote_command_event": handle_remote_command_event,
                    "remote_command_source_completion": handle_remote_command_source_completion,
                    "remote_command_stop": handle_remote_command_stop,
                    "remote_command_origin_completion": handle_remote_command_origin_completion,
                }[message_type]
                await remote_command_handler(
                    websocket=websocket,
                    manager=manager,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "key_received":
                # Client ACKs that it received and decrypted a chat encryption key.
                # Relay to other devices as key_delivery_confirmed (SYNC-01).
                logger.debug(f"Handling key_received ACK from device {device_fingerprint_hash[:8]}...")
                await handle_key_received(
                    manager=manager,
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    payload=payload,
                    user_otel_attrs=user_otel_attrs,
                )

            elif message_type == "update_post_processing_metadata":
                pass  # Submitted to the metadata lane above.
            else:
                logger.warning(f"Received unknown message type from {user_id}/{device_fingerprint_hash}: {message_type}")


    except WebSocketDisconnect as e:
        # Disconnect handled by the manager now
        disconnect_reason_str = f"Client closed connection - Code: {e.code}, Reason: {e.reason if e.reason else 'No reason provided'}"
        logger.debug(f"WebSocket connection closed for User {user_id}, Device {device_fingerprint_hash}. {disconnect_reason_str}")
        # Ensure manager.disconnect(websocket) is called if the exception originates from receive_json or an explicit client close.
        # The manager's disconnect method now handles the grace period.
        disconnect_reason = disconnect_reason_str

    except Exception as e:
        # Log unexpected errors during communication
        logger.error(f"Unexpected WebSocket error for User {user_id}, Device {device_fingerprint_hash}: {e}", exc_info=True)
        # Attempt to close gracefully if possible, although the connection might already be broken
        # Provide a reason for the disconnect call
        disconnect_reason = f"Unexpected server error: {type(e).__name__}"
        try:
            # Try to inform the client about an internal error before closing from server-side.
            # This might fail if the connection is already too broken.
            # Check websocket state before attempting to close
            if websocket.application_state == WebSocketState.CONNECTED:
                await websocket.close(code=status.WS_1011_INTERNAL_ERROR, reason="Internal server error")
                logger.debug(f"Sent close frame to User {user_id}, Device {device_fingerprint_hash} due to unexpected error.")

        except Exception as close_exc:
            logger.warning(f"Error attempting to send close frame to User {user_id}, Device {device_fingerprint_hash} after unexpected error: {close_exc}")
    finally:
        # Include deliberate protocol closes/breaks and task cancellation.
        await frame_reader.close()
        if active_context_lane is not None:
            active_context_lane.detach()
        manager.disconnect(websocket, reason=disconnect_reason)
        # Volatile authority ends immediately even though ordinary connection
        # metadata intentionally remains in the manager's 30 second grace.
        manager.mark_volatile_session_unavailable(websocket)
        try:
            await revoke_volatile_ai_live_session(cache_service, volatile_session_nonce)
        except Exception:
            logger.warning("Could not remove volatile AI live session", exc_info=True)
        try:
            await clear_presence(cache_service, user_id, presence_connection_id)
        except Exception:
            # The bounded lease expires without preventing socket/task cleanup.
            logger.warning("Could not remove notification presence lease", exc_info=True)
        if pair_expiry_task is not None:
            pair_expiry_task.cancel()
        if session_watch_task is not None:
            session_watch_task.cancel()
        if foreground_recovery_discovery_task is not None:
            foreground_recovery_discovery_task.cancel()
        for initial_task in initial_recovery_discovery_tasks:
            initial_task.cancel()
        if hasattr(websocket.app.state, "project_task_sync"):
            websocket.app.state.project_task_sync.disconnect(websocket)
        if hasattr(websocket.app.state, "live_items"):
            websocket.app.state.live_items.disconnect(websocket)
        if hasattr(websocket.app.state, "chat_sync_feed"):
            websocket.app.state.chat_sync_feed.disconnect(websocket)
        for task in [*phased_sync_tasks, *route_tasks]:
            if not task.done():
                task.cancel()

# Note: Fingerprint and device cache logic now correctly uses imported utility functions
