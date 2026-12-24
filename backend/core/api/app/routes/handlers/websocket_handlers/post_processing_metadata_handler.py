# backend/core/api/app/routes/handlers/websocket_handlers/post_processing_metadata_handler.py
import logging
from typing import Dict, Any
from datetime import datetime, timezone

from fastapi import WebSocket

from backend.core.api.app.services.cache import CacheService
from backend.core.api.app.services.directus.directus import DirectusService
from backend.core.api.app.utils.encryption import EncryptionService
from backend.core.api.app.routes.connection_manager import ConnectionManager
from backend.core.api.app.tasks.celery_config import app as celery_app
from backend.core.api.app.tasks.persistence_tasks import _async_persist_encrypted_chat_metadata
from backend.core.api.app.services.directus.team_methods import TeamPermissionError, hash_id
from backend.core.api.app.routes.handlers.websocket_handlers.encrypted_chat_metadata_handler import (
    allocate_chat_metadata_versions,
)

logger = logging.getLogger(__name__)


def _version_int(value: Any) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def _effective_metadata_v(metadata: Dict[str, Any]) -> int:
    metadata_v = _version_int(metadata.get("metadata_v"))
    title_v = _version_int(metadata.get("title_v"))
    if not metadata_v and title_v > 0:
        return title_v
    return metadata_v


async def _current_metadata_v(
    cache_service: CacheService,
    directus_service: DirectusService,
    user_id: str,
    chat_id: str,
) -> int:
    current = await directus_service.chat.get_chat_metadata(chat_id) or {}
    current_metadata_v = _effective_metadata_v(current)

    get_versions = getattr(cache_service, "get_chat_versions", None)
    if callable(get_versions):
        cached_versions = await get_versions(user_id, chat_id)
        if cached_versions:
            cached_metadata_v = _version_int(getattr(cached_versions, "metadata_v", None))
            if not cached_metadata_v:
                cached_metadata_v = _version_int(getattr(cached_versions, "title_v", None))
            current_metadata_v = max(current_metadata_v, cached_metadata_v)

    return current_metadata_v


async def handle_post_processing_metadata(
    websocket: WebSocket,
    manager: ConnectionManager,
    cache_service: CacheService,
    directus_service: DirectusService,
    encryption_service: EncryptionService,
    user_id: str,
    user_id_hash: str,
    device_fingerprint_hash: str,
    payload: Dict[str, Any],
    user_otel_attrs: dict = None,):
    """
    Handles client-encrypted post-processing metadata sync to Directus.
    Client sends encrypted suggestions, summary, and tags after receiving plaintext from server.

    Expected payload structure:
    {
        "chat_id": "...",
        "encrypted_follow_up_suggestions": "...",  // Encrypted array (max 18)
        "encrypted_new_chat_suggestions": ["...", "..."],  // Array of encrypted strings (max 6)
        "encrypted_chat_summary": "...",  // Encrypted summary
        "encrypted_share_cta_text": "...",  // Optional: Encrypted short shared-preview CTA
        "encrypted_chat_tags": "...",  // Encrypted array of tags (max 10)
        "encrypted_top_recommended_apps_for_chat": "...",  // Optional: Encrypted array of up to 5 app IDs
        "encrypted_recommendations": "...",  // Optional: Encrypted ChatRecommendationsState (may be sent alone with chat_id for dismiss/save)
        "encrypted_title": "...",  // Optional (OPE-265): Updated title from post-processing when conversation drifted
        "encrypted_chat_key": "...",  // Optional (OPE-314): For server-side key validation to prevent stale-key metadata
        "manual_update": true,  // Optional: user-edited title/summary, not generated post-processing
    }

    All fields are encrypted CLIENT-SIDE (not server-encrypted) for zero-knowledge storage.
    """
    _otel_span, _otel_token = None, None
    try:
        from backend.shared.python_utils.tracing.ws_span_helper import start_ws_handler_span
        _otel_span, _otel_token = start_ws_handler_span("post_processing_metadata", user_id, payload, user_otel_attrs)
    except Exception:
        pass
    try:
        try:
            chat_id = payload.get("chat_id")
            team_id = payload.get("team_id")
            encrypted_follow_up_suggestions = payload.get("encrypted_follow_up_suggestions")
            encrypted_new_chat_suggestions = payload.get("encrypted_new_chat_suggestions", [])
            encrypted_chat_summary = payload.get("encrypted_chat_summary")
            encrypted_share_cta_text = payload.get("encrypted_share_cta_text")
            encrypted_chat_tags = payload.get("encrypted_chat_tags")
            encrypted_top_recommended_apps_for_chat = payload.get("encrypted_top_recommended_apps_for_chat")
            encrypted_recommendations = payload.get("encrypted_recommendations")
            encrypted_title = payload.get("encrypted_title")  # OPE-265: Updated title from post-processing
            # OPE-314: Client includes encrypted_chat_key so server can validate metadata
            # was encrypted with the correct key (prevents stale-key metadata from persisting)
            encrypted_chat_key = payload.get("encrypted_chat_key")
            client_versions = payload.get("versions", {})
            is_manual_update = payload.get("manual_update") is True
            title_changed = payload.get("title_changed")

            if not chat_id:
                logger.error(f"Missing chat_id in post-processing metadata from {user_id}")
                await manager.send_personal_message(
                    {"type": "error", "payload": {"message": "Missing chat_id in post-processing metadata"}},
                    user_id,
                    device_fingerprint_hash
                )
                return

            # Verify chat ownership.
            # Same fallback as encrypted_chat_metadata_handler: if the cache is primed but
            # the chat isn't there yet, the persist_encrypted_chat_metadata Celery task is
            # still in flight. Check Directus directly before hard-rejecting.
            is_team_chat = isinstance(team_id, str) and bool(team_id)
            if is_team_chat:
                try:
                    await directus_service.team.require_team_role(str(team_id), user_id, {"owner", "admin", "member"})
                except TeamPermissionError:
                    logger.warning("User %s attempted to update team post-processing metadata without write role", user_id[:8])
                    await manager.send_personal_message(
                        {"type": "error", "payload": {"message": "You do not have permission to modify this team chat.", "chat_id": chat_id}},
                        user_id,
                        device_fingerprint_hash,
                    )
                    return
                existing_chat = await directus_service.chat.get_chat_metadata(chat_id, admin_required=True)
                if existing_chat and existing_chat.get("hashed_team_id") != hash_id(str(team_id)):
                    logger.warning("User %s attempted to update post-processing metadata for chat %s outside team scope", user_id[:8], chat_id)
                    await manager.send_personal_message(
                        {"type": "error", "payload": {"message": "You do not have permission to modify this chat.", "chat_id": chat_id}},
                        user_id,
                        device_fingerprint_hash,
                    )
                    return
            is_owner = True if is_team_chat else await directus_service.chat.check_chat_ownership(chat_id, user_id)
            if not is_owner:
                import hashlib as _hashlib
                existing_chat = await directus_service.chat.get_chat_metadata(chat_id)
                if existing_chat:
                    chat_owner_hash = existing_chat.get("hashed_user_id", "")
                    caller_hash = _hashlib.sha256(user_id.encode()).hexdigest()
                    if chat_owner_hash != caller_hash:
                        logger.warning(f"User {user_id} attempted to update post-processing metadata for chat {chat_id} they don't own. Rejecting.")
                        await manager.send_personal_message(
                            {"type": "error", "payload": {"message": "You do not have permission to modify this chat.", "chat_id": chat_id}},
                            user_id,
                            device_fingerprint_hash
                        )
                        return
                    logger.info(f"Post-processing ownership confirmed via DB fallback for chat {chat_id} (cache not yet updated by persist task)")
                else:
                    # Chat row not written yet — persist_encrypted_chat_metadata task still in flight.
                    logger.info(f"Chat {chat_id} not in Directus yet (persist task in flight), allowing post_processing_metadata for user {user_id}")

            logger.info(f"Processing post-processing metadata for chat {chat_id} from {user_id}")

            if not is_manual_update and (encrypted_title or encrypted_chat_summary):
                client_metadata_v = 0
                if isinstance(client_versions, dict):
                    client_metadata_v = _version_int(client_versions.get("metadata_v"))
                    if not client_metadata_v:
                        client_metadata_v = _version_int(client_versions.get("title_v"))

                if client_metadata_v > 0:
                    current_metadata_v = await _current_metadata_v(
                        cache_service,
                        directus_service,
                        user_id,
                        chat_id,
                    )
                    if client_metadata_v < current_metadata_v:
                        logger.info(
                            "Dropping stale post-processing title/summary for chat %s: "
                            "client_metadata_v=%s current_metadata_v=%s",
                            chat_id,
                            client_metadata_v,
                            current_metadata_v,
                        )
                        encrypted_title = None
                        encrypted_chat_summary = None
                else:
                    current_metadata = await directus_service.chat.get_chat_metadata(chat_id) or {}
                    cached_metadata = None
                    get_cached_metadata = getattr(cache_service, "get_chat_list_item_data", None)
                    if callable(get_cached_metadata):
                        try:
                            cached_metadata = await get_cached_metadata(user_id, chat_id)
                        except Exception as cache_metadata_error:
                            logger.warning(
                                "Failed to read cached metadata before unversioned post-processing guard for chat %s: %s",
                                chat_id,
                                cache_metadata_error,
                            )

                    existing_title = current_metadata.get("encrypted_title")
                    existing_summary = current_metadata.get("encrypted_chat_summary")
                    if cached_metadata is not None:
                        existing_title = getattr(cached_metadata, "title", None) or existing_title
                        existing_summary = (
                            getattr(cached_metadata, "encrypted_chat_summary", None)
                            or existing_summary
                        )

                    dropped_fields = []
                    if encrypted_title and existing_title:
                        encrypted_title = None
                        dropped_fields.append("encrypted_title")
                    if encrypted_chat_summary and existing_summary:
                        encrypted_chat_summary = None
                        dropped_fields.append("encrypted_chat_summary")
                    if dropped_fields:
                        logger.info(
                            "Dropping unversioned generated post-processing metadata for chat %s: %s",
                            chat_id,
                            ",".join(dropped_fields),
                        )

            # Build update fields for Directus
            chat_update_fields = {}

            if encrypted_follow_up_suggestions:
                chat_update_fields["encrypted_follow_up_request_suggestions"] = encrypted_follow_up_suggestions

            has_new_chat_suggestions = bool(
                not is_team_chat and encrypted_new_chat_suggestions
            )

            if encrypted_chat_summary:
                chat_update_fields["encrypted_chat_summary"] = encrypted_chat_summary

            if encrypted_share_cta_text:
                chat_update_fields["encrypted_share_cta_text"] = encrypted_share_cta_text

            if encrypted_chat_tags:
                chat_update_fields["encrypted_chat_tags"] = encrypted_chat_tags

            if encrypted_top_recommended_apps_for_chat:
                chat_update_fields["encrypted_top_recommended_apps_for_chat"] = encrypted_top_recommended_apps_for_chat

            if encrypted_recommendations:
                chat_update_fields["encrypted_recommendations"] = encrypted_recommendations

            # OPE-265: Update encrypted title when post-processing detected conversation drift
            if encrypted_title:
                chat_update_fields["encrypted_title"] = encrypted_title
                if is_manual_update and title_changed is not False:
                    # A rename: later answers leave this title alone.
                    chat_update_fields["title_is_manual"] = True
                logger.info(f"Including updated encrypted_title in post-processing metadata for chat {chat_id}")

            # OPE-314: Forward encrypted_chat_key so persistence task can validate
            # metadata was encrypted with the correct key
            if encrypted_chat_key and (chat_update_fields or has_new_chat_suggestions):
                chat_update_fields["encrypted_chat_key"] = encrypted_chat_key

            if not chat_update_fields:
                logger.warning(f"No metadata fields to update for chat {chat_id}")
                return

            # Add updated_at timestamp
            now_ts = int(datetime.now(timezone.utc).timestamp())
            chat_update_fields["updated_at"] = now_ts

            accepted_versions = None
            cache_updates = []
            if encrypted_title or encrypted_chat_summary or encrypted_follow_up_suggestions:
                accepted_versions = await allocate_chat_metadata_versions(
                    cache_service,
                    directus_service,
                    user_id,
                    chat_id,
                    title_changed=bool(encrypted_title) if title_changed is None else title_changed is True,
                    fallback_versions=client_versions,
                )
                chat_update_fields.update(accepted_versions)

                if encrypted_title:
                    cache_updates.append(("title", encrypted_title))
                if encrypted_chat_summary:
                    cache_updates.append(("encrypted_chat_summary", encrypted_chat_summary))

            logger.info(f"Storing encrypted post-processing metadata for chat {chat_id}: {list(chat_update_fields.keys())}")

            # This acknowledgement is a durability boundary for logout and
            # cross-device sync, so Directus must be updated before it is sent.
            persisted = await _async_persist_encrypted_chat_metadata(
                chat_id,
                chat_update_fields,
                "websocket-direct",
                user_id_hash,
                user_id,
                hash_id(str(team_id)) if is_team_chat else None,
            )
            if not persisted:
                raise RuntimeError(f"Post-processing metadata was not persisted for chat {chat_id}")
            logger.info(f"Persisted post-processing metadata for chat {chat_id}")

            if has_new_chat_suggestions:
                # Queue only after the chat-key guard accepted the metadata payload.
                task_result = celery_app.send_task(
                    "app.tasks.persistence_tasks.persist_new_chat_suggestions",
                    args=[user_id_hash, chat_id, encrypted_new_chat_suggestions[:6]],
                    queue="persistence",
                )
                logger.info(
                    f"Queued new chat suggestions task for chat {chat_id} ({len(encrypted_new_chat_suggestions[:6])} suggestions) "
                    f"to 'persistence' queue (handled by task-worker). Task ID: {task_result.id}"
                )

            for field, value in cache_updates:
                update_field_success = await cache_service.update_chat_list_item_field(
                    user_id, chat_id, field, value
                )
                if not update_field_success:
                    logger.error(
                        f"Failed to update {field} in list_item_data for chat {chat_id}. User: {user_id}"
                    )

            # Send confirmation to client
            await manager.send_personal_message(
                {
                    "type": "post_processing_metadata_stored",
                    "payload": {
                        "chat_id": chat_id,
                        "status": "stored",
                        "versions": accepted_versions or {},
                    }
                },
                user_id,
                device_fingerprint_hash
            )

            logger.info(f"Confirmed post-processing metadata storage for chat {chat_id}")

            if accepted_versions:
                broadcast_payload = {
                    "chat_id": chat_id,
                    "versions": accepted_versions,
                }
                if encrypted_title:
                    broadcast_payload["encrypted_title"] = encrypted_title
                if encrypted_chat_summary:
                    broadcast_payload["encrypted_chat_summary"] = encrypted_chat_summary
                if encrypted_follow_up_suggestions:
                    broadcast_payload["encrypted_follow_up_request_suggestions"] = (
                        encrypted_follow_up_suggestions
                    )
                await manager.broadcast_to_user(
                    message={"type": "encrypted_chat_metadata", "payload": broadcast_payload},
                    user_id=user_id,
                    exclude_device_hash=device_fingerprint_hash,
                )

        except Exception as e:
            logger.error(f"Error handling post-processing metadata from {user_id}: {e}", exc_info=True)
            # Raise error instead of swallowing it
            raise RuntimeError(f"Failed to process post-processing metadata: {e}")

    finally:
        if _otel_span is not None:
            try:
                from backend.shared.python_utils.tracing.ws_span_helper import end_ws_handler_span as _end_span
                _end_span(_otel_span, _otel_token)
            except Exception:
                pass
