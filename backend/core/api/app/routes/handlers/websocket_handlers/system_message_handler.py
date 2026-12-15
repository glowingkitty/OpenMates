"""
Handler for system message events (chat_system_message_added).

System messages are used for internal chat events like:
- App settings/memories response (included/rejected)
- Focus mode activation/deactivation
- Other chat events that need to be persisted and synced across devices

These messages:
- Are stored in Directus alongside regular messages
- Are synced to other devices via WebSocket broadcast
- Have role='system' to distinguish them from user/assistant messages
- Contain JSON content with a 'type' field identifying the event
"""

import logging
import hashlib
from datetime import datetime, timezone
from typing import Dict, Any

from fastapi import WebSocket

from backend.core.api.app.services.cache import CacheService
from backend.core.api.app.services.directus.directus import DirectusService
from backend.core.api.app.utils.encryption import EncryptionService
from backend.core.api.app.routes.connection_manager import ConnectionManager
from backend.core.api.app.routes.handlers.websocket_handlers.task_update_job_handlers import (
    SYSTEM_MESSAGE_CONFIRMATION_TTL_SECONDS,
    system_message_confirmation_cache_key,
)
from backend.core.api.app.tasks.celery_config import app as celery_app_instance

logger = logging.getLogger(__name__)


async def _handle_call_lifecycle(
    *, websocket, manager, cache_service, directus_service, user_id, device_hash,
    owner_hash, chat_id, message_id, content, created_at, message_status, encrypted_chat_key,
):
    """Durable lifecycle commit before ACK; never queue a recreating chat job."""
    from backend.core.api.app.services.chat_recovery_service import ChatRecoveryService
    from backend.core.api.app.routes.handlers.websocket_handlers.call_message_completed_handler import _invalidate_message_caches
    service = ChatRecoveryService(directus_service)
    async with manager.empty_call_cleanup_gate(user_id):
        stored = await service.execute("persist_call_lifecycle", {
            "protocol_version": 1, "hashed_user_id": owner_hash, "chat_id": chat_id,
            "message_id": message_id, "encrypted_content": content, "created_at": created_at,
        })
        version = stored["messages_v"]
        # Reuse transcript invalidation: no second version increment or stale
        # Redis overwrite; cache misses read the committed durable version.
        await _invalidate_message_caches(cache_service, user_id, chat_id)
        confirmation = {"chat_id": chat_id, "message_id": message_id, "messages_v": version}
        await cache_service.set(system_message_confirmation_cache_key(user_id, chat_id, message_id),
            confirmation, ttl=SYSTEM_MESSAGE_CONFIRMATION_TTL_SECONDS)
        data = {"message_id": message_id, "role": "system", "encrypted_content": content,
            "created_at": created_at, "status": message_status or "synced"}
        # The sender's client core keeps its own chat history (it builds the
        # AI history of the next turn), so the receipt carries the stored
        # ciphertext row too; the cached replay marker stays version-only.
        receipt_sent = await manager.send_request_receipt({"type": "system_message_confirmed",
            "payload": {**confirmation, **data}}, user_id, device_hash, websocket=websocket)
        logger.info("Call lifecycle confirmation sent to requester: %s", receipt_sent)
        if encrypted_chat_key:
            data["encrypted_chat_key"] = encrypted_chat_key
        await manager.broadcast_to_user({"type": "new_system_message", "event": "new_system_message",
            "chat_id": chat_id, "data": data, "versions": {"messages_v": version}},
            user_id, exclude_device_hash=device_hash)


async def handle_chat_system_message_added(
    websocket: WebSocket,
    manager: ConnectionManager,
    cache_service: CacheService,
    directus_service: DirectusService,
    encryption_service: EncryptionService,
    user_id: str,
    device_fingerprint_hash: str,
    payload: Dict[str, Any],
    user_otel_attrs: dict = None,):
    """
    Handles system messages sent from the client.
    
    System messages are used for internal events like:
    - App settings/memories response (included/rejected)
    - Focus mode changes
    
    These are persisted in Directus and synced across devices.
    
    IMPORTANT: Zero-knowledge architecture - system messages are encrypted client-side
    with the chat key (same as regular messages). The server stores the encrypted content
    directly in Directus without re-encryption.
    
    Expected payload:
    {
        "chat_id": "...",
        "message": {
            "message_id": "...",
            "role": "system",
            "encrypted_content": "...",  # Client-encrypted with chat key
            "created_at": 1234567890
        }
    }
    """
    _otel_span, _otel_token = None, None
    try:
        from backend.shared.python_utils.tracing.ws_span_helper import start_ws_handler_span
        _otel_span, _otel_token = start_ws_handler_span("chat_system_message_added", user_id, payload, user_otel_attrs)
    except Exception:
        pass
    try:
        try:
            chat_id = payload.get("chat_id")
            message_payload = payload.get("message")
        
            if not chat_id or not message_payload or not isinstance(message_payload, dict):
                payload_keys = sorted(payload.keys()) if isinstance(payload, dict) else []
                message_keys = sorted(message_payload.keys()) if isinstance(message_payload, dict) else []
                logger.error(
                    "Invalid system message payload from "
                    f"{user_id}/{device_fingerprint_hash}: "
                    f"chat_id_present={bool(chat_id)}, message_is_dict={isinstance(message_payload, dict)}, "
                    f"payload_keys={payload_keys}, message_keys={message_keys}"
                )
                await manager.send_personal_message(
                    {"type": "error", "payload": {"message": "Invalid system message payload structure"}},
                    user_id,
                    device_fingerprint_hash
                )
                return
        
            message_id = message_payload.get("message_id")
            role = message_payload.get("role")
            # CRITICAL: Accept encrypted_content (chat-key encrypted, zero-knowledge)
            # Fallback to 'content' for backwards compatibility
            encrypted_content = message_payload.get("encrypted_content") or message_payload.get("content")
            created_at = message_payload.get("created_at")
            # user_message_id links this system message to the triggering user message
            # (e.g., the credits-rejection message links to the user's send attempt).
            # Stored in Directus and forwarded in broadcasts so other devices can:
            # 1. Show the user message content under "Credits needed..." in the sidebar
            # 2. Handle the resend flow after credits are restored
            user_message_id = message_payload.get("user_message_id")
            # status preserves the originating device's message status (e.g., "waiting_for_user")
            # so other devices store and display the correct state after cross-device sync
            message_status = message_payload.get("status")
            task_update_job_id = message_payload.get("task_update_job_id")
            encrypted_chat_key = payload.get(
                "encrypted_chat_key"
            ) or message_payload.get("encrypted_chat_key")
        
            # Validate required fields
            if not message_id or not encrypted_content:
                logger.error(f"Missing required fields in system message from {user_id}: message_id={message_id}, has_encrypted_content={bool(encrypted_content)}")
                await manager.send_personal_message(
                    {"type": "error", "payload": {"message": "Missing message_id or encrypted_content"}},
                    user_id,
                    device_fingerprint_hash
                )
                return
        
            # Validate role is 'system'
            if role != "system":
                logger.error(f"Invalid role for system message from {user_id}: {role}")
                await manager.send_personal_message(
                    {"type": "error", "payload": {"message": "System messages must have role='system'"}},
                    user_id,
                    device_fingerprint_hash
                )
                return
        
            logger.info(f"[SystemMessage] Processing system message {message_id} for chat {chat_id} from {user_id}")
        
            # Verify chat ownership
            # Note: ChatMethods.get_chat_metadata is accessed via directus_service.chat
            chat_metadata = await directus_service.chat.get_chat_metadata(chat_id)
            if not chat_metadata:
                # Chat may not exist in Directus yet if this is a brand-new chat.
                # The persist_new_chat_message task creates the chat asynchronously,
                # so system messages (e.g., app-settings confirmations) can arrive
                # before the chat record is persisted. This is a known race condition.
                # Instead of returning a user-visible error, log a warning and proceed
                # with persisting the system message — the chat record will be created
                # shortly by the persistence task.
                logger.warning(
                    f"[SystemMessage] Chat {chat_id} not found in Directus yet — "
                    f"likely a new chat whose persistence task hasn't completed. "
                    f"Proceeding with system message storage (message_id: {message_id})."
                )
        
            # Verify chat owner using hashed_user_id (only if chat already exists in Directus)
            hashed_user_id = hashlib.sha256(user_id.encode()).hexdigest()
            if chat_metadata:
                if chat_metadata.get("hashed_user_id") != hashed_user_id:
                    logger.warning(f"[SystemMessage] User {user_id} attempted to add message to chat {chat_id} owned by another user")
                    await manager.send_personal_message(
                        {"type": "error", "payload": {"message": "Not authorized to modify this chat", "chat_id": chat_id}},
                        user_id,
                        device_fingerprint_hash
                    )
                    return
        
            # Only exact call lifecycle identities may retain empty-call
            # eligibility. Every other system event is ordinary user data.
            import re
            if re.fullmatch(r"(?:00000000-voice-call-[a-f0-9]{32}-started|ffffffff-voice-call-[a-f0-9]{32}-ended)", message_id):
                if user_message_id is not None or task_update_job_id is not None:
                    raise ValueError("Invalid call lifecycle linkage")
                await _handle_call_lifecycle(websocket=websocket, manager=manager, cache_service=cache_service,
                    directus_service=directus_service, user_id=user_id, device_hash=device_fingerprint_hash,
                    owner_hash=hashed_user_id, chat_id=chat_id, message_id=message_id, content=encrypted_content,
                    created_at=created_at, message_status=message_status, encrypted_chat_key=encrypted_chat_key)
                return
            if not re.fullmatch(r"(?:00000000-voice-call-[a-f0-9]{32}-started|ffffffff-voice-call-[a-f0-9]{32}-ended)", message_id):
                if not chat_metadata or not chat_metadata.get("hashed_team_id"):
                    from backend.core.api.app.services.chat_recovery_service import ChatRecoveryService
                    await ChatRecoveryService(directus_service).execute("update_call_cleanup_candidate", {
                        "protocol_version": 1, "hashed_user_id": hashed_user_id,
                        "chat_id": chat_id, "mode": "disqualify",
                    })

            # ZERO-KNOWLEDGE ARCHITECTURE: System messages are encrypted client-side with the chat key
            # The server stores the encrypted content directly in Directus without re-encryption.
            # This ensures the server can never read system message content.
            # 
            # Note: We use the encrypted_content received from the client directly.
            # No vault-key encryption is needed here since the content is already encrypted
            # with the chat key for permanent storage.
        
            # Voice transcript commits invalidate cached versions. Allocate from
            # durable authority so a call-end event cannot reset the chat to one.
            if chat_metadata:
                from backend.core.api.app.services.system_message_versions import advance_system_message_version
                new_messages_v = await advance_system_message_version(
                    directus_service, chat_id=chat_id, owner_hash=hashed_user_id,
                    timestamp=int(datetime.now(timezone.utc).timestamp()),
                )
                await cache_service.delete_chat_versions(user_id, chat_id)
            else:
                new_messages_v = await cache_service.increment_chat_component_version(user_id, chat_id, "messages_v")
            if new_messages_v is None:
                logger.warning(f"[SystemMessage] Failed to increment messages_v for chat {chat_id}")
                new_messages_v = 0
        
            # Persist to Directus via Celery task
            # Use persist_new_chat_message_task which handles all message types including system messages
            now_ts = int(datetime.now(timezone.utc).timestamp())
        
            celery_app_instance.send_task(
                'app.tasks.persistence_tasks.persist_new_chat_message',
                kwargs={
                    "message_id": message_id,
                    "chat_id": chat_id,
                    "hashed_user_id": hashed_user_id,
                    "role": "system",
                    "encrypted_sender_name": None,  # System messages don't have sender names
                    "encrypted_category": None,  # System messages don't have categories
                    "encrypted_model_name": None,  # System messages don't have model names
                    "encrypted_content": encrypted_content,
                    "created_at": created_at,
                    "new_chat_messages_version": new_messages_v,
                    "new_last_edited_overall_timestamp": now_ts,
                    # Required when a system message creates the chat.
                    "encrypted_chat_key": encrypted_chat_key,
                    "user_id": user_id,  # For sync cache updates
                    "user_message_id": user_message_id,  # Links rejection to triggering user message
                    "message_status": message_status,  # Preserve status for phased sync delivery
                },
                queue='persistence'
            )
            logger.info(f"[SystemMessage] Dispatched Celery task to persist system message {message_id}")

            confirmed_marker_set = await cache_service.set(
                system_message_confirmation_cache_key(user_id, chat_id, message_id),
                {
                    "chat_id": chat_id,
                    "message_id": message_id,
                    "user_message_id": user_message_id,
                    "task_update_job_id": task_update_job_id,
                    "messages_v": new_messages_v,
                },
                ttl=SYSTEM_MESSAGE_CONFIRMATION_TTL_SECONDS,
            )
            if confirmed_marker_set is False:
                logger.error("[SystemMessage] Failed to cache confirmation marker for system message %s", message_id)

            # Send confirmation to sender
            await manager.send_personal_message(
                {
                    "type": "system_message_confirmed",
                    "payload": {
                        "chat_id": chat_id,
                        "message_id": message_id,
                        "messages_v": new_messages_v,
                        # Stored ciphertext row for the sender's client core
                        # history (same fields as the other-device broadcast).
                        "role": "system",
                        "encrypted_content": encrypted_content,
                        "created_at": created_at,
                        **({"user_message_id": user_message_id} if user_message_id else {}),
                        **({"status": message_status} if message_status else {}),
                    }
                },
                user_id,
                device_fingerprint_hash
            )
        
            # Broadcast to other devices for sync (zero-knowledge architecture)
            # CRITICAL: Send encrypted_content, not plaintext - other devices decrypt with their chat key
            broadcast_data: Dict[str, Any] = {
                "message_id": message_id,
                "role": "system",
                "encrypted_content": encrypted_content,  # Client-encrypted with chat key
                "created_at": created_at,
            }
            # Include user_message_id if present — Device B uses it for the "Credits needed..." sidebar
            if user_message_id:
                broadcast_data["user_message_id"] = user_message_id
            # Include status so Device B stores the same status as Device A (e.g., "waiting_for_user")
            if message_status:
                broadcast_data["status"] = message_status
            if encrypted_chat_key:
                broadcast_data["encrypted_chat_key"] = encrypted_chat_key

            broadcast_payload = {
                "type": "new_system_message",  # Message type for frontend handler
                "event": "new_system_message",
                "chat_id": chat_id,
                "data": broadcast_data,
                "versions": {"messages_v": new_messages_v}
            }
            await manager.broadcast_to_user(
                message=broadcast_payload, user_id=user_id,
                exclude_device_hash=device_fingerprint_hash,
            )
            logger.info(f"[SystemMessage] Broadcasted system message {message_id} to other devices (encrypted)")
        
        except Exception as e:
            logger.error(f"[SystemMessage] Error handling system message: {e}", exc_info=True)
            await manager.send_personal_message(
                {"type": "error", "payload": {"message": "Failed to process system message"}},
                user_id,
                device_fingerprint_hash
            )

    finally:
        if _otel_span is not None:
            try:
                from backend.shared.python_utils.tracing.ws_span_helper import end_ws_handler_span as _end_span
                _end_span(_otel_span, _otel_token)
            except Exception:
                pass
