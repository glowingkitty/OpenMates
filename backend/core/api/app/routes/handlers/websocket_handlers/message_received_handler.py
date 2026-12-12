# backend/core/api/app/routes/handlers/websocket_handlers/message_received_handler.py
#
# SECURITY: This module includes ASCII smuggling protection via the text_sanitization module.
# ASCII smuggling attacks use invisible Unicode characters to embed hidden instructions
# that bypass prompt injection detection but are processed by LLMs.
# See: docs/architecture/prompt_injection_protection.md

from backend.shared.python_utils.chat_failure_notifications import notify_chat_failure

from backend.core.api.app.routes.handlers.websocket_handlers.draft_submission import clear_sent_message_draft
import re
import logging
import asyncio
import json
import hashlib # Import hashlib for hashing user_id
import uuid
import time # Import time for performance timing
from backend.shared.python_utils import turn_timeline
import os
from typing import Dict, Any, Optional, List
from datetime import datetime, timezone

from fastapi import Request, WebSocket

from backend.core.api.app.services.cache import CacheService
from backend.core.api.app.services.directus.directus import DirectusService # Keep if directus_service is used by Celery tasks or future direct calls
from backend.core.api.app.utils.encryption import EncryptionService
from backend.core.api.app.routes.connection_manager import ConnectionManager
from backend.core.api.app.schemas.chat import MessageInCache, AIHistoryMessage
from backend.core.api.app.schemas.ai_skill_schemas import AskSkillRequest as AskSkillRequestSchema, ModelRoutingRestrictions
from backend.shared.python_utils.active_input_authority import admit_fixed_active_input_reply
from backend.shared.python_utils.explicit_chat_stop import explicit_stop_label
from backend.shared.python_utils.independent_chat_reply import (
    independent_reply_is_active, release_independent_reply, reserve_independent_reply, supports_parallel_chat_turns,
)
from backend.shared.python_utils.learning_mode import build_learning_mode_context
from backend.core.api.app.routes.handlers.websocket_handlers.chat_turn_preflight_handler import enqueue_chat_turn
from backend.core.api.app.routes.handlers.websocket_handlers.chat_turn_preflight_handler import server_client_capabilities
from backend.core.api.app.services.chat_recovery_service import ChatRecoveryProtocolError, ChatRecoveryService
from backend.core.api.app.routes.handlers.websocket_handlers.finished_turn_resend import (
    REJECTED_ENQUEUE_CODES,
    acknowledge_finished_enqueue,
    acknowledge_if_finished,
    send_origin_chat_message_confirmed as _send_origin_chat_message_confirmed,
)
from backend.core.api.app.services.chat_recovery_cutover import ChatRecoveryCutoverController
from backend.core.api.app.services.active_chat_input import (
    ActiveInput, ActiveWork, decide_active_chat_input, linked_sub_chat_work, paused_code_work,
    preserve_active_work, active_work_reply,
)
from backend.core.api.app.services.team_chat_ai_service import extract_team_ai_context, normalize_team_ai_inference_request, parse_team_message_transport, should_trigger_team_ai
from backend.core.api.app.services.directus.team_methods import TeamPermissionError, hash_id
from backend.core.api.app.services.direct_chat_access import team_chat_relay_recipient_hashes
from backend.core.api.app.services.team_realtime_service import broadcast_team_event
from backend.core.api.app.services.team_member_mention_service import TeamMemberMentionNotificationSink, notify_team_member_mentions
from backend.shared.python_utils.team_log_correlation import team_correlation_fields
from backend.shared.python_utils.native_cache_history import (
    canonical_content_sha256,
    replace_ai_history_with_optional_native_context,
    canonical_history_content_sha256,
    history_message_id, history_sender_name, prepare_client_history_replacement,
)

# Import comprehensive ASCII smuggling sanitization
# This module protects against invisible Unicode characters used to embed hidden instructions
from backend.core.api.app.utils.text_sanitization import sanitize_text_for_ascii_smuggling

from backend.shared.python_utils.chat_orchestration_jobs import (
    OrchestrationError,
    classify_chat_message,
    client_orchestration_job_id,
)

logger = logging.getLogger(__name__)


async def _ordinary_team_message_is_committed(
    directus_service: Any, *, preflight_id: Any, team_id: str, chat_id: str,
    message_id: Any, user_id: str, encrypted_content: str,
) -> bool:
    """Bind an ordinary Team relay to its durable preflight and ciphertext."""
    try:
        uuid.UUID(str(preflight_id))
    except (ValueError, TypeError, AttributeError):
        return False
    if not isinstance(message_id, str) or not message_id:
        return False
    result = await ChatRecoveryService(directus_service).execute(
        "verify_committed_team_message",
        {
            "protocol_version": 1,
            "preflight_id": str(preflight_id),
            "hashed_user_id": hash_id(user_id),
            "hashed_team_id": hash_id(team_id),
            "chat_id": chat_id,
            "user_message_id": message_id,
            "encrypted_content_digest": hashlib.sha256(encrypted_content.encode("utf-8")).hexdigest(),
        },
    )
    return result.get("committed") is True

TEST_MOCK_MARKER_PREFIX = "<<<TEST_MOCK:"
TEST_LIVE_MOCK_MARKER_PREFIX = "<<<TEST_LIVE_MOCK:"
TEST_LIVE_RECORD_MARKER_PREFIX = "<<<TEST_LIVE_RECORD:"
TEST_LIVE_REAL_MARKER_PREFIX = "<<<TEST_LIVE_REAL:"
TEST_MOCK_MARKER_SUFFIX = ">>>"


def _client_selection_context_required(payload: Dict[str, Any], active_focus_id: Any) -> bool:
    """Discovery hints alone do not make a complete synchronous turn private.

    Keep the phased-delivery boundary: only known unselected Task metadata may
    be ignored for empty-scope proof. Unknown, explicit or malformed context
    stays on the detailed path; none of these hints grants resource authority.
    """
    related = payload.get("related_task_candidates")
    related_requires_context = related is not None
    if isinstance(related, list):
        from backend.core.api.app.services.client_context_continuation import validate_context
        try:
            validate_context("details", {"related_task_candidates": related})
        except (ValueError, TypeError):
            pass
        else:
            related_requires_context = any(
                row.get("explicit_dependency") is not False
                or not isinstance(row.get("task_id") or row.get("id"), str)
                or not (row.get("task_id") or row.get("id")).strip()
                for row in related
            )
    return bool(
        active_focus_id or payload.get("accepted_plan_context")
        or related_requires_context or payload.get("project_focus_documents")
        or payload.get("project_context_documents") or payload.get("custom_memory_documents")
        or payload.get("custom_rule_documents") or payload.get("memory_catalog")
        or payload.get("client_context_pending")
    )


def _sanitize_test_mock_marker(value: Any) -> Optional[str]:
    """Return a dev-only marker that routes E2E proof requests to fixture replay."""
    if _is_production_environment():
        return None
    if not isinstance(value, str):
        return None
    marker = value.strip()
    allowed_prefixes = (
        TEST_MOCK_MARKER_PREFIX,
        TEST_LIVE_MOCK_MARKER_PREFIX,
        TEST_LIVE_RECORD_MARKER_PREFIX,
        TEST_LIVE_REAL_MARKER_PREFIX,
    )
    if not marker.startswith(allowed_prefixes) or not marker.endswith(TEST_MOCK_MARKER_SUFFIX):
        return None
    if "\n" in marker or "\r" in marker or len(marker) > 160:
        return None
    return marker


def _looks_like_live_test_marker(value: Any) -> bool:
    if _is_production_environment():
        return False
    if not isinstance(value, str):
        return False
    return value.strip().startswith("<<<TEST_LIVE_")


def _is_production_environment() -> bool:
    return os.getenv("SERVER_ENVIRONMENT", "production").strip().lower() in {"production", "prod"}


def _prepare_test_mock_marker(
    marker: str,
    user_id: str,
    *,
    is_allowlisted_test_account: bool,
) -> str:
    if marker.startswith(TEST_MOCK_MARKER_PREFIX):
        return marker
    if marker.startswith((TEST_LIVE_MOCK_MARKER_PREFIX, TEST_LIVE_RECORD_MARKER_PREFIX, TEST_LIVE_REAL_MARKER_PREFIX)):
        from backend.shared.testing.mock_context import sign_live_marker

        signed_marker = sign_live_marker(
            marker,
            user_id,
            is_allowlisted_test_account=is_allowlisted_test_account,
        )
        if signed_marker:
            return signed_marker
    raise ValueError("Invalid or unauthorized dev E2E test marker")

_UI_LANGUAGE_PATTERN = re.compile(r"^([a-z]{2,3})(?:-[A-Za-z0-9]{2,8})?$")


def displayed_ui_language(value: Any) -> Optional[str]:
    """Base language code of the interface the client displays, or None if absent/invalid."""
    if not isinstance(value, str):
        return None
    match = _UI_LANGUAGE_PATTERN.match(value.strip())
    return match.group(1) if match else None


AI_USER_PREFERENCE_FIELDS = [
    "timezone",
    "language",
    "default_ai_model_simple",
    "default_ai_model_complex",
    "default_app_skill_models",
    "follow_up_suggestions_enabled",
    "recommendations_enabled",
    "learning_mode_enabled",
    "learning_mode_age_group",
    "learning_mode_collaborative_build",
    "learning_mode_failed_attempts",
    "learning_mode_deactivation_blocked_until",
]

CONNECTED_ACCOUNT_FORBIDDEN_FIELDS = {
    "refresh_token",
    "access_token",
    "provider_email",
    "email",
    "account_email",
    "provider_account_id",
    "provider_account_email",
    "oauth_scopes",
    "scopes",
}

TEAM_CHAT_WRITE_ROLES = {"owner", "admin", "member"}


def _optional_int(value: Any) -> Optional[int]:
    if value is None or isinstance(value, bool):
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None

BENCHMARK_METADATA_STRING_FIELDS = {
    "benchmark_run_id",
    "benchmark_suite",
    "benchmark_case",
    "benchmark_target_model",
    "benchmark_judge_model",
}


def _decode_embed_toon(value: Any) -> dict[str, Any]:
    if isinstance(value, dict):
        return value
    if not isinstance(value, str) or not value.strip():
        return {}
    try:
        from toon_format import decode as toon_decode  # type: ignore[import]

        decoded = toon_decode(value)
        return decoded if isinstance(decoded, dict) else {}
    except Exception:
        try:
            decoded = json.loads(value)
            return decoded if isinstance(decoded, dict) else {}
        except Exception:
            return {}


def _extract_uploaded_pdf_original_s3_key(content: dict[str, Any]) -> str | None:
    files = _decode_embed_toon(content.get("files"))
    original = files.get("original") if isinstance(files, dict) else None
    if isinstance(original, dict) and isinstance(original.get("s3_key"), str):
        return original["s3_key"]
    return None


def _sanitize_benchmark_metadata(value: Any) -> dict[str, str] | None:
    if not isinstance(value, dict) or value.get("source") != "benchmark":
        return None

    sanitized: dict[str, str] = {"source": "benchmark"}
    for field in BENCHMARK_METADATA_STRING_FIELDS:
        raw_value = value.get(field)
        if isinstance(raw_value, str) and raw_value.strip():
            sanitized[field] = raw_value.strip()[:128]
    return sanitized


def _sanitize_client_capabilities(value: Any) -> list[str]:
    if not isinstance(value, list):
        return []
    allowed = {"task_update_jobs", "project_file_jobs", "project_create_requests", "project_create_location_picker",
               "remote_command_jobs", "memory_write_jobs"}
    return sorted({item for item in value if isinstance(item, str) and item in allowed})


async def _active_project_context(
    *,
    directus_service: Any,
    cache_service: Any,
    user_id: str,
    chat_id: str,
) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    """Resolve Project context from server authority, never from client fields."""
    from backend.core.api.app.services.project_write_authorization_service import (
        ProjectWriteAuthorizationService,
    )

    focus = await ProjectWriteAuthorizationService(
        directus_service, cache_service
    ).get_active_focus(user_id=user_id, chat_id=chat_id)
    if not focus:
        return None, None
    current_project = {
        key: focus.get(key)
        for key in ("project_id", "project_id_hash", "team_id", "team_id_hash")
    }
    return current_project, focus


def _can_prefetch_saved_personal_turn(
    *, payload: dict[str, Any], message: dict[str, Any], metadata: dict[str, Any] | None,
    chat_id: str, user_id: str, protocol_epoch: int, is_incognito: bool, is_team_chat: bool,
) -> bool:
    """An admitted user turn in the caller's own saved Personal chat may read ahead."""
    return (
        protocol_epoch >= 1
        and isinstance(payload.get("preflight_id"), str) and bool(payload["preflight_id"])
        and not is_incognito and not is_team_chat and not payload.get("is_fork")
        and message.get("role") == "user"
        and isinstance(metadata, dict)
        and metadata.get("id") == chat_id
        and metadata.get("hashed_user_id") == hash_id(user_id)
        and not metadata.get("hashed_team_id")
        and isinstance(metadata.get("messages_v"), int) and metadata["messages_v"] > 0
    )


def _can_prefetch_first_personal_turn(
    *, payload: dict[str, Any], message: dict[str, Any], metadata: dict[str, Any] | None,
    chat_id: str, user_id: str, protocol_epoch: int, is_incognito: bool, is_team_chat: bool,
) -> bool:
    """Require fresh committed first-turn evidence before speculative preference reads."""
    excluded_fields = (
        "current_project", "active_project_focus", "active_focus_id",
        "project_focus_candidates", "project_focus_catalog", "project_focus_documents",
        "queue_mode", "queue_revision", "queued_message_id", "accepted_plan_context",
    )
    return (
        protocol_epoch >= 1
        and isinstance(payload.get("preflight_id"), str)
        and bool(payload["preflight_id"])
        and not is_incognito and not is_team_chat and not payload.get("is_fork")
        and message.get("role") == "user"
        and payload.get("encrypted_embeds", []) == []
        and not payload.get("message_history") and not message.get("message_history")
        and not any(payload.get(field) or message.get(field) for field in excluded_fields)
        and isinstance(metadata, dict)
        and metadata.get("id") == chat_id
        and metadata.get("hashed_user_id") == hash_id(user_id)
        and "chat_visibility" in metadata
        and metadata.get("chat_visibility") in (None, "private")
        and not metadata.get("hashed_team_id") and not metadata.get("is_shared")
        and not metadata.get("parent_id") and not metadata.get("is_sub_chat")
        and type(metadata.get("messages_v")) is int
        and metadata["messages_v"] == 1
    )


def _first_personal_admission_matches(
    hint: Any, payload: dict[str, Any], message: dict[str, Any],
    *, chat_id: str, is_incognito: bool, is_team_chat: bool,
) -> bool:
    """Select only the server-bound ordinary first Personal admission."""
    if not isinstance(hint, dict) or is_incognito or is_team_chat:
        return False
    if any(hint.get(key) != payload.get(key) for key in ("chat_id", "turn_id", "preflight_id")):
        return False
    if hint.get("message_id") != message.get("message_id") or hint.get("chat_id") != chat_id:
        return False
    if (not isinstance(hint.get("wrapped_chat_key"), str)
        or not hint["wrapped_chat_key"]
        or hint["wrapped_chat_key"] != payload.get("encrypted_chat_key")):
        return False
    if payload.get("protocol_version") != 1 or message.get("role") != "user":
        return False
    if payload.get("is_fork") or payload.get("embeds") or payload.get("encrypted_embeds"):
        return False
    if payload.get("message_history") or message.get("message_history"):
        return False
    excluded = (
        "team_id", "current_project", "active_project_focus", "active_focus_id",
        "project_focus_candidates", "project_focus_catalog", "project_focus_documents",
        "queue_mode", "queue_revision", "queued_message_id", "accepted_plan_context",
    )
    return not any(payload.get(key) or message.get(key) for key in excluded)


def _authorized_first_personal_projection(
    result: Any, *, chat_id: str, user_id: str, preflight_id: str,
) -> dict[str, Any] | None:
    """Use only a complete projection returned by this enqueue transaction."""
    if (
        not isinstance(result, dict)
        or result.get("preflight_id") != preflight_id
        or result.get("state") != "ENQUEUED"
        or type(result.get("committed_messages_v")) is not int
        or result["committed_messages_v"] != 1
        or type(result.get("admission_protocol_epoch")) is not int
        or result["admission_protocol_epoch"] != 1
        or result.get("admission_sends_paused") is not False
    ):
        return None
    metadata = result.get("admission_chat_projection")
    required = {
        "id", "hashed_user_id", "hashed_team_id", "chat_visibility",
        "participant_user_hashes", "participant_key_envelopes",
        "messages_v", "title_v", "encrypted_title", "encrypted_chat_key",
        "is_shared", "parent_id", "is_sub_chat", "budget_limit", "budget_spent",
    }
    if not isinstance(metadata, dict) or not required.issubset(metadata):
        return None
    budget_limit = metadata["budget_limit"]
    if (
        metadata["id"] != chat_id
        or metadata["hashed_user_id"] != hash_id(user_id)
        or metadata["hashed_team_id"] is not None
        or metadata["chat_visibility"] not in (None, "private")
        or metadata["participant_user_hashes"] is not None
        or metadata["participant_key_envelopes"] is not None
        or metadata["is_shared"] is not False
        or metadata["parent_id"] is not None
        or metadata["is_sub_chat"] is not False
        or type(metadata["messages_v"]) is not int or metadata["messages_v"] != 1
        or type(metadata["title_v"]) is not int or metadata["title_v"] < 0
        or not isinstance(metadata["encrypted_title"], str)
        or not isinstance(metadata["encrypted_chat_key"], str)
        or not metadata["encrypted_chat_key"]
        or len(metadata["encrypted_chat_key"]) > 16_384
        or (budget_limit is not None
            and (type(budget_limit) is not int or budget_limit < 0))
        or type(metadata["budget_spent"]) is not int
        or metadata["budget_spent"] < 0
    ):
        return None
    return metadata


def _recovery_inference_request(
    payload: dict[str, Any], manager: Any, user_id: str, device_fingerprint_hash: str,
) -> dict[str, Any]:
    request = {key: value for key, value in payload.items()
               if key not in {"protocol_version", "preflight_id"}}
    request["client_capabilities"] = server_client_capabilities(
        manager, user_id, device_fingerprint_hash,
    )
    request["current_project"] = None
    request["active_project_focus"] = None
    return request


async def _read_ai_preference_fields(cache_service: Any, directus_service: Any, user_id: str):
    """Read only; apply any cache repair at the original request-building point."""
    cached = await cache_service.get_user_by_id(user_id)
    cached_data = cached if isinstance(cached, dict) else None
    if cached_data is not None and all(field in cached_data for field in AI_USER_PREFERENCE_FIELDS):
        return cached, cached_data, None
    directus_data = await directus_service.get_user_fields_direct(user_id, AI_USER_PREFERENCE_FIELDS)
    return cached, cached_data, directus_data


def _sanitize_connected_account_directory(value: Any) -> list[dict[str, Any]] | None:
    if value is None:
        return None
    if not isinstance(value, list):
        raise ValueError("connected_account_directory must be a list")
    sanitized: list[dict[str, Any]] = []
    for item in value:
        if not isinstance(item, dict):
            raise ValueError("connected_account_directory entries must be objects")
        _reject_connected_account_secret_fields(item)
        sanitized.append(dict(item))
    return sanitized


def _sanitize_connected_account_token_refs(value: Any) -> list[dict[str, Any]] | None:
    if value is None:
        return None
    if not isinstance(value, list):
        raise ValueError("connected_account_token_refs must be a list")
    sanitized: list[dict[str, Any]] = []
    for item in value:
        if not isinstance(item, dict):
            raise ValueError("connected_account_token_refs entries must be objects")
        _reject_connected_account_secret_fields(item)
        if not item.get("turn_token_ref"):
            raise ValueError("connected_account_token_refs entries require turn_token_ref")
        sanitized.append(dict(item))
    return sanitized


async def _store_client_encrypted_embeds(
    directus_service: DirectusService,
    encrypted_embeds: list[dict[str, Any]],
    user_id: str,
    chat_id: str,
    message_id: str,
    *,
    team_hash: str | None = None,
    allow_new_personal_chat: bool = False,
    preflight_id: str | None = None,
) -> None:
    if encrypted_embeds == []:
        return
    if not isinstance(encrypted_embeds, list):
        raise ValueError("Encrypted embed bundle must be a list")

    from backend.core.api.app.services.directus.embed_methods import (
        _validate_client_encrypted_embed_content,
    )
    from backend.core.api.app.services.embed_version_transaction_service import (
        EmbedVersionTransactionService,
    )

    actor_hash = hashlib.sha256(user_id.encode()).hexdigest()
    chat_hash = hashlib.sha256(chat_id.encode()).hexdigest()
    message_hash = hashlib.sha256(message_id.encode()).hexdigest()
    prepared: list[tuple[str, dict[str, Any], list[dict[str, Any]]]] = []
    seen_ids: set[str] = set()
    for entry in encrypted_embeds:
        if not isinstance(entry, dict):
            raise ValueError("Invalid encrypted embed bundle entry")
        embed_id = entry.get("embed_id")
        if (not isinstance(embed_id, str) or not embed_id or len(embed_id) > 512
                or embed_id in seen_ids
                or entry.get("hashed_user_id") != actor_hash
                or entry.get("hashed_chat_id") != chat_hash
                or entry.get("hashed_message_id") != message_hash
                or not isinstance(entry.get("encrypted_content"), str)
                or not entry["encrypted_content"]
                or not isinstance(entry.get("encrypted_type"), str)
                or not entry["encrypted_type"]):
            raise ValueError("Encrypted embed identity or ciphertext mismatch")
        seen_ids.add(embed_id)
        head = {key: value for key, value in entry.items()
                if key not in {"embed_keys", "text_length_chars"}}
        _validate_client_encrypted_embed_content(embed_id, head)
        embed_hash = hashlib.sha256(embed_id.encode()).hexdigest()
        wrappers = entry.get("embed_keys")
        if not isinstance(wrappers, list) or len(wrappers) != 2:
            raise ValueError("Encrypted embed wrappers missing")
        key_types: set[str] = set()
        for wrapper in wrappers:
            if not isinstance(wrapper, dict):
                raise ValueError("Invalid encrypted embed wrapper")
            key_type = wrapper.get("key_type")
            if (key_type not in {"master", "chat"} or key_type in key_types
                    or wrapper.get("hashed_embed_id") != embed_hash
                    or wrapper.get("hashed_user_id") != actor_hash
                    or wrapper.get("hashed_chat_id") != (chat_hash if key_type == "chat" else None)
                    or not isinstance(wrapper.get("encrypted_embed_key"), str)
                    or not wrapper["encrypted_embed_key"]):
                raise ValueError("Encrypted embed wrapper identity mismatch")
            key_types.add(key_type)
        if key_types != {"master", "chat"}:
            raise ValueError("Encrypted embed owner or current-chat wrapper missing")
        prepared.append((embed_id, head, wrappers))

    logger.info("Storing %s client-encrypted embeds for message %s", len(encrypted_embeds), message_id)
    transaction = EmbedVersionTransactionService(directus_service)
    for embed_id, head, wrappers in prepared:
        await transaction.write_legacy_embed(
            embed_id, head, user_id=user_id,
            bundle_context={
                "chat_id": chat_id, "message_id": message_id,
                "hashed_team_id": team_hash,
                "allow_new_personal_chat": allow_new_personal_chat,
                "preflight_id": preflight_id,
                "key_wrappers": wrappers,
            },
        )
        canonical = await directus_service.embed.get_sync_embed_by_id(embed_id)
        if (not canonical or canonical.get("hashed_user_id") != actor_hash
                or canonical.get("hashed_chat_id") != chat_hash
                or canonical.get("hashed_message_id") != message_hash
                or canonical.get("encrypted_content") != head["encrypted_content"]):
            raise RuntimeError("Canonical encrypted embed head was not saved")


def _reject_connected_account_secret_fields(item: dict[str, Any]) -> None:
    forbidden = sorted(key for key in item if key in CONNECTED_ACCOUNT_FORBIDDEN_FIELDS)
    if forbidden:
        raise ValueError(
            "connected account payload contains forbidden plaintext/token fields: "
            + ", ".join(forbidden)
        )


def _read_completed_legacy_response(task_id: str) -> Optional[dict[str, Any]]:
    """Read a result only after durable owner/turn/broker binding verification."""
    from celery.result import AsyncResult
    from backend.core.api.app.tasks.celery_config import app
    from backend.core.api.app.services.chat_recovery_cutover import legacy_completion_requires_persistence

    result = AsyncResult(task_id, app=app)
    if result.state != "SUCCESS":
        return None
    response = result.result
    if (not legacy_completion_requires_persistence(response)
            or response.get("task_id") != task_id
            or not isinstance(response.get("main_processing_output"), str)
            or not response["main_processing_output"]):
        return None
    completed_at = result.date_done
    return {
        "content": response["main_processing_output"],
        "fired_at": int(completed_at.replace(tzinfo=timezone.utc).timestamp())
        if completed_at else int(time.time()),
    }


async def _reconcile_existing_legacy_turn(
    *, cache_service: Any, directus_service: Any, manager: Any,
    user_id: str, device_fingerprint_hash: str, chat_id: str, task_id: str,
) -> None:
    """Replay an authorized exact retry without announcing a new AI task."""
    canonical = await directus_service.chat.get_message_for_chat_by_client_id(chat_id, task_id)
    if canonical is not None:
        if (canonical.get("role") != "assistant"
                or canonical.get("chat_id") != chat_id
                or canonical.get("hashed_user_id") != hash_id(user_id)
                or canonical.get("message_id") != task_id):
            raise RuntimeError("Existing legacy response identity is inconsistent")
        # Deliver the exact ciphertext, including an older or oversized answer
        # that would be absent from the chat's latest bounded sync window.
        await manager.send_personal_message(
            {"type": "chat_content_batch_response", "payload": {
                "messages_by_chat_id": {chat_id: [json.dumps({**canonical, "status": "synced"})]},
            }}, user_id, device_fingerprint_hash,
        )
    else:
        response = await asyncio.to_thread(_read_completed_legacy_response, task_id)
        if response is None:
            from backend.core.api.app.routes.handlers.websocket_handlers.active_chat_handler import ai_stream_snapshot_cache_key
            snapshot = await cache_service.get(ai_stream_snapshot_cache_key(chat_id))
            if (isinstance(snapshot, dict)
                    and snapshot.get("user_id_uuid") == user_id
                    and snapshot.get("chat_id") == chat_id
                    and snapshot.get("message_id") == task_id
                    and not snapshot.get("external_request")
                    and not snapshot.get("is_final_chunk")):
                await manager.send_personal_message(
                    {"type": "ai_message_update", "payload": snapshot},
                    user_id, device_fingerprint_hash,
                )
            return
        await manager.send_personal_message(
            {"type": "pending_ai_response", "payload": {
                "type": "ai_response", "chat_id": chat_id, "message_id": task_id,
                "user_id": user_id, **response,
            }}, user_id, device_fingerprint_hash,
        )

    # A retry can recreate an expired Redis marker after completion. Never
    # release a newer turn's claim while reconciling this completed identity.
    await cache_service.clear_active_ai_task_if_matches(chat_id, task_id)
    for event in ("ai_message_ready", "ai_typing_ended"):
        await manager.send_personal_message(
            {"type": event, "payload": {"chat_id": chat_id, "message_id": task_id}},
            user_id, device_fingerprint_hash,
        )


async def _settle_failed_first_claim(
    *, cache_service, directus_service, manager, chat_id: str, task_id: str,
    device_fingerprint_hash: str, known_not_dispatched: bool,
) -> bool:
    """Release an unstarted chat claim only after its accepted followers are safe."""
    if not known_not_dispatched:
        # A broker timeout can follow acceptance. Keep the claim while any
        # follower waits; the worker's exact task ID may still complete.
        return False
    for _ in range(64):
        lease = await cache_service.lease_queued_message_prefix(chat_id, limit=20)
        if lease is None:
            state = await cache_service.complete_active_ai_task_if_queue_empty(chat_id, task_id)
            if state in (1, 2):
                return True
            continue
        for member in lease["messages"]:
            if member.get("is_incognito"):
                await manager.send_personal_message(
                    {"type": "queued_handoff_paused", "payload": {
                        "chat_id": chat_id, "message_id": member["message_id"],
                        "reason_code": "volatile_predecessor_failed", "retryable": False,
                    }}, member["user_id"], device_fingerprint_hash,
                )
            else:
                paused = None
                for retry in range(8):
                    paused = await directus_service.chat.mark_queued_message_paused(
                        chat_id, member["user_id"], member["message_id"],
                        member.get("queue_revision") or 1, "dispatch_failed",
                        hashed_team_id=member.get("team_id_hash"),
                        queue_mode=member.get("queue_mode") or "follow_up",
                    )
                    if paused.get("status") in ("paused", "already_paused"):
                        break
                    if paused.get("status") not in ("not_persisted", "error"):
                        break
                    await asyncio.sleep(min(0.25 * (retry + 1), 1.0))
                if paused.get("status") not in ("paused", "already_paused"):
                    return False
                await manager.broadcast_to_user(
                    {"type": "queued_handoff_paused", "payload": {
                        "chat_id": chat_id, "message_id": member["message_id"],
                        "reason_code": "dispatch_failed", "retryable": False,
                    }}, member["user_id"], exclude_device_hash=None,
                )
        if not await cache_service.acknowledge_queued_message_prefix(chat_id, lease):
            return False
    return False


async def handle_message_received( # Renamed from handle_new_message, logic moved here
    websocket: WebSocket | Request,
    manager: ConnectionManager,
    cache_service: CacheService,
    directus_service: DirectusService, # Passed but might only be used by Celery task
    encryption_service: EncryptionService,
    user_id: str,
    device_fingerprint_hash: str,
    payload: Dict[str, Any], # Expected: {"chat_id": "...", "message": {"message_id": ..., "sender": ..., "content": ..., "timestamp": ...}}
    user_otel_attrs: dict = None,
    is_allowlisted_test_account: bool = False,
    client_context_binding_ref: str | None = None,
    client_context_turn_id: str | None = None,
    first_personal_admission: dict[str, Any] | None = None,
) -> str | None:
    """
    Handles a new message sent from the client (now via "chat_message_added" type).
    1. Validates payload.
    2. Saves the message to cache.
    3. Encrypts content for persistence.
    4. Sends a task to Celery to persist to Directus.
    5. Sends confirmation to the originating client device.
    6. Broadcasts the new message to other connected devices of the same user.
    """
    # Performance timing: Track total processing time
    def _mark_recv(name: str) -> None:
        turn_timeline.mark(name, turn_id=client_context_turn_id or message_id_for_log, user_id=user_id)

    handler_start_time = time.time()
    # Extract message_id safely for logging (before message_payload_from_client is assigned)
    message_payload_temp = payload.get("message")
    message_id_for_log = message_payload_temp.get("message_id") if isinstance(message_payload_temp, dict) else "unknown"
    logger.info(f"[PERF] Message handler started for user_id={user_id}, chat_id={payload.get('chat_id')}, message_id={message_id_for_log}")
    _mark_recv("api_recv_start")

    # --- OpenTelemetry span creation via ws_span_helper (migrated from inline) ---
    # ws_span_helper extracts W3C traceparent from payload automatically.
    _otel_span, _otel_token = None, None
    preference_read_task: asyncio.Task | None = None
    focus_read_task: asyncio.Task | None = None
    dispatched_task_id: str | None = None
    try:
        from backend.shared.python_utils.tracing.ws_span_helper import start_ws_handler_span
        _otel_span, _otel_token = start_ws_handler_span("message_received", user_id, payload, user_otel_attrs)
    except Exception:
        pass

    try:
        chat_id = payload.get("chat_id")
        # Authenticated first-party WS only: client-decrypted restrictions apply
        # to this inference turn, never to durable account settings or overrides.
        try:
            model_routing_restrictions = ModelRoutingRestrictions.model_validate(
                payload.get("model_routing_restrictions", {})
            ).model_dump()
        except ValueError:
            raise ValueError("Invalid model routing restrictions") from None
        # The client sends the message details within a "message" sub-dictionary in the payload
        message_payload_from_client = payload.get("message")
        # Get encrypted chat key for server storage (zero-knowledge architecture)
        encrypted_chat_key_from_client = payload.get("encrypted_chat_key")
        # Check if this is an incognito chat
        is_incognito = payload.get("is_incognito", False)
        raw_test_mock_marker = payload.get("test_mock_marker")
        test_mock_marker = _sanitize_test_mock_marker(raw_test_mock_marker)
        if test_mock_marker:
            test_mock_marker = _prepare_test_mock_marker(
                test_mock_marker,
                str(user_id),
                is_allowlisted_test_account=is_allowlisted_test_account,
            )
        elif _looks_like_live_test_marker(raw_test_mock_marker):
            raise ValueError("Invalid or unauthorized dev E2E test marker")

        if not chat_id or not message_payload_from_client or not isinstance(message_payload_from_client, dict):
            payload_keys = sorted(payload.keys()) if isinstance(payload, dict) else []
            message_keys = (
                sorted(message_payload_from_client.keys())
                if isinstance(message_payload_from_client, dict)
                else []
            )
            logger.error(
                "Invalid message payload structure from "
                f"{user_id}/{device_fingerprint_hash}: "
                f"chat_id_present={bool(chat_id)}, "
                f"message_is_dict={isinstance(message_payload_from_client, dict)}, "
                f"payload_keys={payload_keys}, message_keys={message_keys}"
            )
            await manager.send_personal_message(
                {"type": "error", "payload": {"message": "Invalid message payload structure"}},
                user_id,
                device_fingerprint_hash
            )
            return

        team_ai_context = extract_team_ai_context(payload, message_payload_from_client)
        team_id = team_ai_context.get("team_id")
        is_team_chat = bool(team_id)
        team_transport = None
        team_should_trigger_ai = False
        if is_team_chat:
            try:
                await directus_service.team.require_team_role(str(team_id), user_id, TEAM_CHAT_WRITE_ROLES)
            except TeamPermissionError:
                logger.warning("User %s attempted to send team chat message without write role", user_id)
                await manager.send_personal_message(
                    {
                        "type": "error",
                        "payload": {
                            "code": "team_permission_denied",
                            "message": "You do not have permission to send messages in this team.",
                            "chat_id": chat_id,
                            "message_id": message_payload_from_client.get("message_id"),
                        },
                    },
                    user_id,
                    device_fingerprint_hash,
                )
                return
            try:
                team_transport = parse_team_message_transport(payload, message_payload_from_client)
            except ValueError as exc:
                logger.warning("Rejected invalid Team message transport for team %s: %s", team_id, exc)
                await manager.send_personal_message(
                    {
                        "type": "error",
                        "payload": {
                            "code": "invalid_team_message_transport",
                            "message": str(exc),
                            "chat_id": chat_id,
                            "message_id": message_payload_from_client.get("message_id"),
                        },
                    },
                    user_id,
                    device_fingerprint_hash,
                )
                return
            team_should_trigger_ai = team_transport.should_trigger_ai
            if team_should_trigger_ai:
                message_payload_from_client = dict(message_payload_from_client)
                message_payload_from_client["content"] = team_transport.inference_history[-1].content
                payload = dict(payload)
                payload["message_history"] = [item.model_dump(mode="json") for item in team_transport.inference_history]
        else:
            raw_message_content = message_payload_from_client.get("content")
            team_should_trigger_ai = should_trigger_team_ai(
                raw_message_content if isinstance(raw_message_content, str) else "",
                is_team_chat=False,
            )

        recovery_enqueue_result: dict[str, Any] | None = None
        inference_request = None
        protocol_epoch = 0
        chat_metadata_from_db: Optional[Dict[str, Any]] = None
        fast_projection = None
        if _first_personal_admission_matches(
            first_personal_admission, payload, message_payload_from_client,
            chat_id=chat_id, is_incognito=is_incognito, is_team_chat=is_team_chat,
        ):
            try:
                if first_personal_admission.get("enqueue_result") is not None:
                    recovery_enqueue_result = first_personal_admission["enqueue_result"]
                else:
                    recovery_enqueue_result = await enqueue_chat_turn(
                        directus_service=directus_service,
                        user_id_hash=hash_id(user_id),
                        device_fingerprint_hash=device_fingerprint_hash,
                        preflight_id=payload["preflight_id"],
                        inference_request=_recovery_inference_request(
                            payload, manager, user_id, device_fingerprint_hash,
                        ),
                        include_first_personal_projection=True,
                        expected_wrapped_chat_key=first_personal_admission["wrapped_chat_key"],
                    )
            except ChatRecoveryProtocolError as exc:
                if exc.code in REJECTED_ENQUEUE_CODES and await acknowledge_if_finished(
                    directus_service, websocket=websocket, manager=manager, user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash, payload=payload, path="enqueue_rejected",
                ):
                    return
                await manager.send_personal_message(
                    {"type": "error", "payload": {
                        "code": exc.code,
                        "message": "Durable encrypted preflight did not authorize this request.",
                    }}, user_id, device_fingerprint_hash,
                )
                return
            if await acknowledge_finished_enqueue(
                    directus_service, websocket=websocket, manager=manager, user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash, payload=payload,
                    enqueue_result=recovery_enqueue_result,
            ):
                return
            fast_projection = _authorized_first_personal_projection(
                recovery_enqueue_result, chat_id=chat_id, user_id=user_id,
                preflight_id=payload["preflight_id"],
            )
            if fast_projection is not None:
                wrapped_key = fast_projection["encrypted_chat_key"]
                # Use the row-locked wrapper for cross-device sync and any
                # downstream key use, including when the request omitted it.
                encrypted_chat_key_from_client = wrapped_key
            else:
                # The transaction left a PREPARED row untouched when its locked
                # projection was unavailable. Resume the ordinary fresh-read path.
                # Older servers may have enqueued already; their duplicate is idempotent.
                recovery_enqueue_result = None
        metadata_result = fast_projection
        if not is_incognito and fast_projection is None:
            cutover_controller = ChatRecoveryCutoverController(cache_service, directus_service)
            # Both reads are authoritative and independent. Start them together,
            # but validate the cutover result before using chat metadata.
            async def read_chat_metadata():
                return await directus_service.chat.get_chat_metadata(chat_id)

            epoch_result, metadata_result = await asyncio.gather(
                cutover_controller.get_epoch(authoritative=True),
                read_chat_metadata(),
                return_exceptions=True,
            )
            _mark_recv("api_recv_epoch_metadata_read")
            try:
                # Admission cannot trust Redis because a stale epoch zero would bypass cutover.
                if isinstance(epoch_result, BaseException):
                    raise epoch_result
                protocol_epoch = epoch_result
            except Exception as exc:
                logger.error("Authoritative chat recovery cutover read failed", exc_info=exc)
                await manager.send_personal_message(
                    {
                        "type": "error",
                        "payload": {
                            "code": "inference_temporarily_unavailable",
                            "message": "Saved-chat sending is temporarily unavailable. Please retry shortly.",
                        },
                    },
                    user_id,
                    device_fingerprint_hash,
                )
                return
        elif fast_projection is not None:
            # Epoch and pause were locked in the same transaction as enqueue.
            protocol_epoch = recovery_enqueue_result["admission_protocol_epoch"]
        if recovery_enqueue_result is not None and protocol_epoch == 0:
            # A successful durable enqueue must never fall through to the
            # legacy task path, even if a later fallback read is inconsistent.
            await manager.send_personal_message(
                {"type": "error", "payload": {
                    "code": "inference_temporarily_unavailable",
                    "message": "Saved-chat sending is temporarily unavailable. Please retry shortly.",
                }}, user_id, device_fingerprint_hash,
            )
            return
        if protocol_epoch >= 1:
            if payload.get("protocol_version") != 1 or not payload.get("preflight_id"):
                if await acknowledge_if_finished(
                    directus_service, websocket=websocket, manager=manager, user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash, payload=payload, path="missing_preflight",
                ):
                    return
                await manager.send_personal_message(
                    {
                        "type": "error",
                        "payload": {
                            "code": "client_update_required",
                            "message": "Please update OpenMates before sending another saved chat message.",
                        },
                    },
                    user_id,
                    device_fingerprint_hash,
                )
                return
        # CRITICAL: For incognito chats, skip Directus operations (no persistence, no ownership checks)
        # Incognito chats are not stored in Directus and should not be synced to other devices
        # Store chat_metadata for later use in determining if chat is existing (for history requests)
        if not is_incognito:
            # CRITICAL: Verify chat ownership before processing message
            # This prevents authenticated users from sending messages to shared chats they don't own
            # For now, shared chats are read-only for non-owners (group chat support will be added later)
            try:
                if isinstance(metadata_result, BaseException):
                    raise metadata_result
                chat_metadata_from_db = metadata_result
                if (
                    chat_metadata_from_db
                    and is_team_chat
                    and chat_metadata_from_db.get("hashed_team_id") != team_ai_context.get("team_id_hash")
                ):
                    logger.warning("User %s attempted cross-Team chat write for chat %s", user_id, chat_id)
                    await manager.send_personal_message(
                        {
                            "type": "error",
                            "payload": {
                                "code": "team_chat_scope_mismatch",
                                "message": "This chat does not belong to the selected team.",
                                "chat_id": chat_id,
                            },
                        },
                        user_id,
                        device_fingerprint_hash,
                    )
                    return
                if chat_metadata_from_db and not is_team_chat:
                    # Check if user owns this chat
                    # get_chat_metadata uses a no-cache Directus query. Reuse
                    # its row only when identity and the ownership/direct-chat
                    # fields survived the permission fallback. An id-less DTO
                    # needs the helper's fresh admin read; a wrong id must fail.
                    row_id = chat_metadata_from_db.get('id')
                    complete_row = (
                        row_id == chat_id
                        and isinstance(chat_metadata_from_db.get('hashed_user_id'), str)
                        and 'chat_visibility' in chat_metadata_from_db
                    )
                    ownership_metadata = chat_metadata_from_db if complete_row or row_id not in (None, chat_id) else None
                    is_owner = await directus_service.chat.check_chat_ownership(
                        chat_id, user_id,
                        **({'authoritative_metadata': ownership_metadata} if ownership_metadata else {}),
                    )
                    _mark_recv("api_recv_ownership_checked")
                    if not is_owner:
                        logger.warning(
                            f"User {user_id} attempted to send message to chat {chat_id} they don't own. "
                            f"Rejecting message (read-only shared chat)."
                        )
                        await manager.send_personal_message(
                            {
                                "type": "error",
                                "payload": {
                                    "message": "You cannot send messages to this shared chat. Shared chats are read-only for non-owners.",
                                    "chat_id": chat_id,
                                    "message_id": message_payload_from_client.get("message_id")
                                }
                            },
                            user_id,
                            device_fingerprint_hash
                        )
                        return
                elif not chat_metadata_from_db:
                    # Chat doesn't exist - this might be a new chat creation, which is allowed
                    logger.debug(f"Chat {chat_id} not found in database - treating as new chat creation")
                else:
                    logger.debug("Team chat %s write authorized by team role for team %s", chat_id, team_id)
            except Exception as e_ownership:
                logger.error(f"Error checking chat ownership for chat {chat_id}, user {user_id}: {e_ownership}", exc_info=True)
                # On error, reject the message for security (fail closed)
                await manager.send_personal_message(
                    {
                        "type": "error",
                        "payload": {
                            "message": "Unable to verify chat ownership. Please try again.",
                            "chat_id": chat_id,
                            "message_id": message_payload_from_client.get("message_id")
                        }
                    },
                    user_id,
                    device_fingerprint_hash
                )
                return
        else:
            logger.info(f"Processing incognito chat message {message_payload_from_client.get('message_id')} for chat {chat_id} - skipping Directus operations")

        if _can_prefetch_first_personal_turn(
            payload=payload, message=message_payload_from_client,
            metadata=chat_metadata_from_db, chat_id=chat_id, user_id=user_id,
            protocol_epoch=protocol_epoch, is_incognito=is_incognito,
            is_team_chat=is_team_chat,
        ):
            preference_read_task = asyncio.create_task(
                _read_ai_preference_fields(cache_service, directus_service, user_id)
            )
        elif _can_prefetch_saved_personal_turn(
            payload=payload, message=message_payload_from_client, metadata=chat_metadata_from_db,
            chat_id=chat_id, user_id=user_id, protocol_epoch=protocol_epoch,
            is_incognito=is_incognito, is_team_chat=is_team_chat,
        ):
            # A saved Personal chat's turn: both pure reads start once ownership is
            # checked and run beside the durable enqueue; the request still waits for both.
            preference_read_task = asyncio.create_task(
                _read_ai_preference_fields(cache_service, directus_service, user_id)
            )
            focus_read_task = asyncio.create_task(_active_project_context(
                directus_service=directus_service, cache_service=cache_service,
                user_id=user_id, chat_id=chat_id,
            ))

        if is_team_chat and not team_should_trigger_ai:
            try:
                committed = await _ordinary_team_message_is_committed(
                    directus_service,
                    preflight_id=payload.get("preflight_id"),
                    team_id=str(team_id),
                    chat_id=chat_id,
                    message_id=message_payload_from_client.get("message_id"),
                    user_id=user_id,
                    encrypted_content=team_transport.encrypted_content,
                )
            except Exception:
                logger.warning("Ordinary Team message commit verification failed", exc_info=True)
                committed = False
            if not committed:
                await manager.send_personal_message(
                    {
                        "type": "error",
                        "payload": {
                            "code": "durable_preflight_failed",
                            "message": "Encrypted Team message was not committed. Please retry.",
                            "chat_id": chat_id,
                            "message_id": message_payload_from_client.get("message_id"),
                        },
                    },
                    user_id,
                    device_fingerprint_hash,
                )
                return

        # Persist the complete client-encrypted bundle after chat and ordinary Team
        # commit authorization, but before turn enqueue, fanout, cache, or ACK.
        encrypted_embeds_from_client = payload.get("encrypted_embeds", [])
        if not is_incognito and not payload.get("is_fork", False):
            try:
                bundle_message_id = message_payload_from_client.get("message_id")
                requires_ai_fields = not is_team_chat or team_should_trigger_ai
                if encrypted_embeds_from_client != [] and (
                    not isinstance(bundle_message_id, str) or not bundle_message_id
                    or (requires_ai_fields and (
                        not message_payload_from_client.get("role")
                        or message_payload_from_client.get("content") is None
                        or not message_payload_from_client.get("created_at")
                    ))
                ):
                    raise ValueError("Encrypted embed bundle needs a valid message")
                await _store_client_encrypted_embeds(
                    directus_service, encrypted_embeds_from_client,
                    user_id, str(chat_id), str(bundle_message_id),
                    team_hash=team_ai_context.get("team_id_hash") if is_team_chat else None,
                    allow_new_personal_chat=not is_team_chat and chat_metadata_from_db is None,
                    preflight_id=str(payload["preflight_id"]) if protocol_epoch >= 1 else None,
                )
            except Exception:
                logger.error("Message encrypted embed bundle was not saved", exc_info=True)
                await manager.send_personal_message(
                    {"type": "error", "payload": {
                        "code": "encrypted_embed_persistence_failed",
                        "message": "Encrypted embed storage failed. Please retry the message.",
                        "chat_id": chat_id,
                        "message_id": message_payload_from_client.get("message_id"),
                    }},
                    user_id, device_fingerprint_hash,
                )
                return

        _mark_recv("api_recv_embeds_stored")
        if protocol_epoch >= 1 and team_should_trigger_ai and recovery_enqueue_result is None:
            # The commitment canonicalizer replaces live Project focus with null.
            inference_request = _recovery_inference_request(
                payload, manager, user_id, device_fingerprint_hash,
            )
            try:
                if is_team_chat:
                    inference_request = normalize_team_ai_inference_request(inference_request)
                recovery_enqueue_result = await enqueue_chat_turn(
                    directus_service=directus_service,
                    user_id_hash=hashlib.sha256(user_id.encode()).hexdigest(),
                    device_fingerprint_hash=device_fingerprint_hash,
                    preflight_id=payload["preflight_id"],
                    inference_request=inference_request,
                )
            except ValueError:
                await manager.send_personal_message(
                    {"type": "error", "payload": {
                        "code": "invalid_team_ai_inference_request",
                        "message": "Team AI history did not match the committed request.",
                    }},
                    user_id, device_fingerprint_hash,
                )
                return
            except ChatRecoveryProtocolError as exc:
                if exc.code in REJECTED_ENQUEUE_CODES and await acknowledge_if_finished(
                    directus_service, websocket=websocket, manager=manager, user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash, payload=payload, path="enqueue_rejected",
                ):
                    return
                await manager.send_personal_message(
                    {
                        "type": "error",
                        "payload": {
                            "code": exc.code,
                            "message": "Durable encrypted preflight did not authorize this request.",
                        },
                    },
                    user_id,
                    device_fingerprint_hash,
                )
                return
            if await acknowledge_finished_enqueue(
                    directus_service, websocket=websocket, manager=manager, user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash, payload=payload,
                    enqueue_result=recovery_enqueue_result,
            ):
                return

        if is_team_chat:
            active_member_hashes = await team_chat_relay_recipient_hashes(
                directus_service, str(chat_id), str(team_id),
                await directus_service.team.list_active_member_hashes(str(team_id)),
            )
            await broadcast_team_event(
                manager=manager,
                active_member_user_ids=(),
                event_name="team_chat_message_created",
                payload={
                    "team_id": team_id,
                    "chat_id": chat_id,
                    "message_id": message_payload_from_client.get("message_id"),
                    "role": message_payload_from_client.get("role"),
                    "hashed_user_id": hash_id(user_id),
                    "encrypted_content": team_transport.encrypted_content,
                    "encrypted_pii_mappings": team_transport.encrypted_pii_mappings,
                    "encrypted_sender_name": message_payload_from_client.get("encrypted_sender_name"),
                    "created_at": message_payload_from_client.get("created_at"),
                    "encrypted_chat_key": encrypted_chat_key_from_client,
                },
                cache_service=cache_service,
                active_member_hashes=active_member_hashes,
            )
            if not team_transport.should_trigger_ai:
                logger.info(
                    "Team chat relay correlation %s ai_invoked=false",
                    team_correlation_fields(
                        team_id=str(team_id), chat_id=chat_id,
                        message_id=str(message_payload_from_client["message_id"]),
                    ),
                )
            mentioned_active_user_ids = {
                mentioned_user_id
                for mentioned_user_id in team_transport.mentioned_user_ids
                if hash_id(mentioned_user_id) in active_member_hashes
            }
            await notify_team_member_mentions(
                notification_sink=TeamMemberMentionNotificationSink(cache_service),
                team_id=str(team_id),
                chat_id=chat_id,
                message_id=str(message_payload_from_client.get("message_id")),
                sender_user_id=user_id,
                mentioned_user_ids=team_transport.mentioned_user_ids,
                active_member_user_ids=mentioned_active_user_ids,
            )
        if is_team_chat and not team_transport.should_trigger_ai:
            await _send_origin_chat_message_confirmed(
                websocket,
                manager,
                user_id,
                device_fingerprint_hash,
                {
                    "chat_id": chat_id,
                    "message_id": message_payload_from_client.get("message_id"),
                    "temp_id": message_payload_from_client.get("temp_id"),
                },
            )
            logger.info("Team chat message %s relayed as ciphertext without AI processing", message_payload_from_client.get("message_id"))
            return

        message_id = message_payload_from_client.get("message_id")
        role = message_payload_from_client.get("role") 
        content_plain_raw = message_payload_from_client.get("content") # Markdown content for AI processing (raw, unsanitized)
        created_at = message_payload_from_client.get("created_at") # Unix timestamp (int/float)
        # Get chat_has_title flag early (indicates if this is first message or follow-up)
        # This is used to determine if we should request history (only for existing chats, not new ones)
        chat_has_title_from_client = message_payload_from_client.get("chat_has_title", False)
        
        # SECURITY: Sanitize content to protect against ASCII smuggling attacks
        # ASCII smuggling uses invisible Unicode characters to embed hidden instructions
        # that bypass prompt injection detection but are processed by LLMs.
        # This sanitization runs BEFORE any processing or storage of user content.
        # See: docs/architecture/prompt_injection_protection.md
        log_prefix_for_sanitization = f"[Chat {chat_id}][Msg {message_id}] "
        if isinstance(content_plain_raw, str) and content_plain_raw:
            content_plain, sanitization_stats = sanitize_text_for_ascii_smuggling(
                content_plain_raw,
                log_prefix=log_prefix_for_sanitization,
                include_stats=True
            )

            # Log security alert if hidden content was detected (potential attack)
            if sanitization_stats.get("hidden_ascii_detected"):
                logger.warning(
                    f"{log_prefix_for_sanitization}[SECURITY ALERT] ASCII smuggling attack detected! "
                    f"Removed {sanitization_stats['removed_count']} invisible characters from user message. "
                    f"Unicode Tags: {sanitization_stats['unicode_tags_count']}, "
                    f"Zero-Width: {sanitization_stats['zero_width_count']}, "
                    f"BiDi Controls: {sanitization_stats['bidi_control_count']}"
                )
            elif sanitization_stats.get("removed_count", 0) > 0:
                logger.info(
                    f"{log_prefix_for_sanitization}[ASCII SANITIZATION] "
                    f"Removed {sanitization_stats['removed_count']} invisible characters from user message"
                )
        else:
            content_plain = content_plain_raw
        
        from backend.shared.python_utils.agent_context_history import sanitize_agent_context_message
        content_plain = sanitize_agent_context_message({"role": role, "content": content_plain})["content"]

        # Determine if this is an existing chat by checking Directus messages_v
        # This is more reliable than client-provided chat_has_title, especially after server restarts
        is_existing_chat = False
        if chat_metadata_from_db:
            messages_v_from_db = chat_metadata_from_db.get("messages_v", 0)
            is_existing_chat = messages_v_from_db > 1  # > 1 means there are previous messages
            logger.debug(f"Chat {chat_id} messages_v from DB: {messages_v_from_db}, is_existing_chat: {is_existing_chat}")
        else:
            # Fallback to client-provided flag if DB check failed
            is_existing_chat = chat_has_title_from_client
            logger.debug(f"Chat {chat_id} not found in DB, using client flag chat_has_title: {chat_has_title_from_client}")

        # SAFETY NET: If the DB already has title_v > 0 but the client sent chat_has_title=False,
        # the client state is stale (e.g., inspiration chats created before the title_v: 1 fix).
        # Trust the server's title_v over the client flag to prevent overwriting existing titles.
        # This protects against any future client-side bug causing the same mismatch.
        # Older CLI forks persisted a null version alongside their encrypted title.
        # Treat its presence as an initialized title; do not rewrite persisted metadata.
        chat_title_v = (chat_metadata_from_db or {}).get("title_v")
        if chat_title_v is None:
            chat_title_v = 1 if (chat_metadata_from_db or {}).get("encrypted_title") else 0
        if chat_title_v > 0 and not chat_has_title_from_client:
            logger.info(
                f"Chat {chat_id} has title_v={chat_metadata_from_db.get('title_v')} in DB "
                f"but client sent chat_has_title=False. Overriding to True to preserve existing title."
            )
            chat_has_title_from_client = True

        # Validate required fields
        if not message_id or not role or content_plain is None or not created_at:
            logger.error(f"Missing fields in message data from {user_id}/{device_fingerprint_hash}: message_id={message_id}, role={role}, content_exists={content_plain is not None}, timestamp_exists={created_at is not None}")
            await manager.send_personal_message(
                {"type": "error", "payload": {"message": "Missing required fields (message_id, role, content, created_at) in message data"}},
                user_id,
                device_fingerprint_hash
            )
            return

        # The sender must receive this chat's AI stream even if a separate
        # set_active_chat acknowledgement is delayed by last_opened persistence.
        manager.set_active_chat(user_id, device_fingerprint_hash, chat_id)

        # ---------------------------------------------------------------------------
        # IS_FORK FAST PATH
        # ---------------------------------------------------------------------------
        # When forkChatService sends fork messages with is_fork=True, we ONLY want to:
        #   1. Save the plaintext message to the AI cache (so AI has context for follow-ups)
        #   2. Send chat_message_confirmed back to the client
        # We do NOT trigger the AI pipeline, delete suggestions, delete drafts, or broadcast.
        #
        # Architecture: fork messages are sent individually via chat_message_added with
        # is_fork=True. The encrypted copy is separately sent via encrypted_chat_metadata
        # with a message_history array (handled by encrypted_chat_metadata_handler.py).
        # ---------------------------------------------------------------------------
        is_fork = payload.get("is_fork", False)
        if is_fork:
            logger.info(f"[FORK] Processing fork message {message_id} for chat {chat_id} — caching for AI context only")

            # Fetch vault key (needed for server-side encryption before cache storage)
            fork_vault_key_id = await cache_service.get_user_vault_key_id(user_id)
            if not fork_vault_key_id:
                try:
                    fork_profile_result = await directus_service.get_user_profile(user_id)
                    if fork_profile_result and fork_profile_result[1]:
                        fork_vault_key_id = fork_profile_result[1].get("vault_key_id")
                        if fork_vault_key_id:
                            await cache_service.update_user(user_id, {"vault_key_id": fork_vault_key_id})
                except Exception as e_fork_vault:
                    logger.error(f"[FORK] Failed to fetch vault key for fork message {message_id}: {e_fork_vault}", exc_info=True)

            if not fork_vault_key_id:
                logger.error(f"[FORK] No vault key available for fork message {message_id}, skipping AI cache")
                await manager.send_personal_message(
                    {"type": "error", "payload": {"message": "Fork cache failed: vault key not found.", "chat_id": chat_id, "message_id": message_id}},
                    user_id, device_fingerprint_hash
                )
                return

            # Encrypt the plaintext content with vault key for AI cache storage
            try:
                fork_content_str = content_plain if isinstance(content_plain, str) else str(content_plain)
                fork_encrypted_content, _ = await encryption_service.encrypt_with_user_key(
                    fork_content_str, fork_vault_key_id
                )
            except Exception as e_fork_enc:
                logger.error(f"[FORK] Failed to encrypt fork message {message_id} for cache: {e_fork_enc}", exc_info=True)
                await manager.send_personal_message(
                    {"type": "error", "payload": {"message": "Fork cache failed: encryption error.", "chat_id": chat_id, "message_id": message_id}},
                    user_id, device_fingerprint_hash
                )
                return

            # Save to AI cache (same path as normal messages — gives AI context for follow-ups)
            fork_sender_name = "user" if role == "user" else "assistant"
            fork_msg_for_cache = MessageInCache(
                id=message_id,
                chat_id=chat_id,
                role=role,
                category=None,
                sender_name=fork_sender_name,
                encrypted_content=fork_encrypted_content,
                created_at=int(created_at) if created_at else int(datetime.now(timezone.utc).timestamp()),
                status="delivered"
            )
            fork_version_result = await cache_service.save_chat_message_and_update_versions(
                user_id=user_id,
                chat_id=chat_id,
                message_data=fork_msg_for_cache
            )
            if not fork_version_result:
                logger.error(f"[FORK] Failed to save fork message {message_id} to AI cache for chat {chat_id}")
                await manager.send_personal_message(
                    {"type": "error", "payload": {"message": "Fork cache failed: cache write error.", "chat_id": chat_id, "message_id": message_id}},
                    user_id, device_fingerprint_hash
                )
                return

            # Confirm to client (client waits for this before marking the message as synced)
            await _send_origin_chat_message_confirmed(
                websocket,
                manager,
                user_id,
                device_fingerprint_hash,
                {
                    "chat_id": chat_id,
                    "message_id": message_id,
                    "temp_id": message_payload_from_client.get("temp_id"),
                    "new_messages_v": fork_version_result["messages_v"],
                    "new_last_edited_overall_timestamp": fork_version_result["last_edited_overall_timestamp"],
                }
            )
            logger.info(f"[FORK] Fork message {message_id} cached for AI context in chat {chat_id}. No AI pipeline triggered.")
            return  # Early exit — skip suggestion deletion, draft deletion, broadcast, AI

        # Update latest-turn authority only after acquiring foreground. A paused
        # code checkpoint may still belong to the preceding user turn.
        latest_turn_deferred = False
        if role == "user":
            from backend.apps.ai.tasks.async_skill_continuation import (
                ASYNC_SKILL_CONTINUATION_TTL_SECONDS,
                async_skill_latest_user_turn_key,
            )
            from backend.shared.python_utils.queued_turn_marker import (
                QUEUED_TURN_PENDING,
                queued_turn_pending_key,
            )

            # Two independent pure cache reads; the write below depends on both.
            prior_latest_user_turn, active_ai_task = await asyncio.gather(
                cache_service.get(async_skill_latest_user_turn_key(user_id, chat_id)),
                cache_service.get_active_ai_task(chat_id),
            )
            _mark_recv("api_recv_latest_turn_read")
            if active_ai_task:
                latest_turn_deferred = True
                await cache_service.set(
                    queued_turn_pending_key(user_id, chat_id, message_id), QUEUED_TURN_PENDING,
                    ttl=ASYNC_SKILL_CONTINUATION_TTL_SECONDS,
                )

        # DELETE NEW CHAT SUGGESTION if user clicked one before sending this message
        # This ensures used suggestions are removed from the pool on both client and server
        # Skip for incognito chats (they don't use suggestions)
        encrypted_suggestion_to_delete = payload.get("encrypted_suggestion_to_delete")
        if encrypted_suggestion_to_delete and not is_incognito:
            logger.info(f"User {user_id} clicked a new chat suggestion, deleting it from server storage")
            try:
                # Hash user_id for database query
                hashed_user_id = hashlib.sha256(user_id.encode()).hexdigest()
                
                # First, query for the suggestion to get its ID
                query_params = {
                    'filter[hashed_user_id][_eq]': hashed_user_id,
                    'filter[encrypted_suggestion][_eq]': encrypted_suggestion_to_delete,
                    'fields': 'id',
                    'limit': 1
                }
                
                suggestions = await directus_service.get_items('new_chat_suggestions', params=query_params)
                
                if suggestions and len(suggestions) > 0:
                    suggestion_id = suggestions[0].get('id')
                    if suggestion_id:
                        # Delete the suggestion using its ID
                        delete_success = await directus_service.delete_item('new_chat_suggestions', suggestion_id)
                        
                        if delete_success:
                            logger.info(f"✅ Successfully deleted used new chat suggestion for user {user_id[:8]}... (ID: {suggestion_id})")
                            
                            # Invalidate the cache so next sync fetches updated suggestions
                            await cache_service.delete_new_chat_suggestions(hashed_user_id)
                            logger.debug(f"Invalidated new chat suggestions cache for user {user_id[:8]}...")
                        else:
                            logger.warning(f"Failed to delete suggestion {suggestion_id} for user {user_id[:8]}...")
                    else:
                        logger.warning(f"Suggestion found but no ID present for user {user_id[:8]}...")
                else:
                    logger.warning(f"No matching suggestion found to delete for user {user_id[:8]}...")
                    
            except Exception as e_suggestion_delete:
                logger.error(f"Failed to delete new chat suggestion for user {user_id}: {e_suggestion_delete}", exc_info=True)
                # Non-critical error - continue with message processing

        _mark_recv("api_recv_suggestion_handled")
        # Prepare message for cache (content remains plain for cache)
        # Ensure client_timestamp_unix is derived as an integer.
        client_timestamp_unix: int
        try:
            # Expecting created_at to be an int or float from the client.
            client_timestamp_unix = int(created_at)
        except (ValueError, TypeError) as e_ts:
            logger.warning(f"Invalid or missing timestamp from client (type: {type(created_at)}, value: {created_at}). Error: {e_ts}. Using current server time.")
            client_timestamp_unix = int(datetime.now(timezone.utc).timestamp())

        # Set default sender_name for user messages
        final_sender_name = (
            team_transport.ai_sender_name or "user"
            if is_team_chat and team_should_trigger_ai and role == "user"
            else "user" if role == "user" else "assistant"
        )

        # SERVER-SIDE ENCRYPTION: Encrypt content with encryption_key_user_server (Vault)
        # This allows server to cache and access for AI while maintaining security
        # Get user's vault_key_id (try cache first, fallback to Directus)
        _mark_recv("api_recv_pre_persist")
        vault_key_start = time.time()
        user_vault_key_id = await cache_service.get_user_vault_key_id(user_id)
        
        if not user_vault_key_id:
            logger.debug(f"vault_key_id not in cache for user {user_id}, fetching from Directus")
            try:
                user_profile_result = await directus_service.get_user_profile(user_id)
                if not user_profile_result or not user_profile_result[0]:
                    logger.error(f"Failed to fetch user profile for encryption: {user_id}")
                    await manager.send_personal_message(
                        {"type": "error", "payload": {"message": "Failed to process message - user profile not found.", "chat_id": chat_id, "message_id": message_id}},
                        user_id, device_fingerprint_hash
                    )
                    return
                
                user_vault_key_id = user_profile_result[1].get("vault_key_id")
                if not user_vault_key_id:
                    logger.error(f"User {user_id} missing vault_key_id in Directus profile")
                    await manager.send_personal_message(
                        {"type": "error", "payload": {"message": "Failed to process message - encryption key not found.", "chat_id": chat_id, "message_id": message_id}},
                        user_id, device_fingerprint_hash
                    )
                    return
                
                # Cache the vault_key_id for future use
                await cache_service.update_user(user_id, {"vault_key_id": user_vault_key_id})
                logger.debug(f"Cached vault_key_id for user {user_id}")
                    
            except Exception as e_profile:
                logger.error(f"Error fetching user profile for encryption: {e_profile}", exc_info=True)
                await manager.send_personal_message(
                    {"type": "error", "payload": {"message": "Failed to process message - profile error.", "chat_id": chat_id, "message_id": message_id}},
                    user_id, device_fingerprint_hash
                )
                return
        
        vault_key_time = time.time() - vault_key_start
        logger.info(f"[PERF] Vault key retrieval took {vault_key_time:.3f}s for user {user_id}")
        
        if user_vault_key_id:
            logger.debug(f"Using cached vault_key_id for user {user_id}")
        
        # EXTRACT CODE BLOCKS FROM USER MESSAGE
        # ARCHITECTURE UPDATE: Client-side extraction is now preferred.
        # Modern clients extract code blocks before sending, replacing them with embed references.
        # Server-side extraction is kept as a FALLBACK for older clients.
        # 
        # Detection: If message contains embed references for code (```json with "type": "code"),
        # then client already did extraction and we skip server-side extraction.
        extracted_code_embeds: List[Dict[str, Any]] = []
        hashed_user_id_for_embeds = hashlib.sha256(user_id.encode()).hexdigest()
        
        # Check if client already extracted code blocks or sent embed references (modern client).
        # Embed references are JSON blocks like: ```json\n{"type": "video", "embed_id": "...", "url": "..."}\n```
        # These must NOT be treated as code snippets for extraction — they are structured references
        # that get resolved later by resolve_embed_references_in_content().
        # Bug history: Only checking for "type": "code" caused video/map/etc embed references to be
        # extracted as code blocks, destroying the embed reference and breaking skill routing.
        client_already_extracted = False
        if isinstance(content_plain, str):
            import re
            # Match ANY embed reference JSON block: {"type": "...", "embed_id": "..."}
            # This covers all embed types: code, video, map, image, health, travel, etc.
            embed_ref_pattern = r'```json\s*\n\s*\{\s*"type"\s*:\s*"[^"]+"\s*,\s*"embed_id"\s*:\s*"[^"]+"\s*'
            if re.search(embed_ref_pattern, content_plain):
                client_already_extracted = True
                logger.debug(f"Message {message_id} contains client embed references - skipping server-side code extraction")
        
        if not client_already_extracted and isinstance(content_plain, str) and '```' in content_plain:
            # FALLBACK: Server-side extraction for older clients
            # Content has potential code blocks that need extraction
            try:
                from backend.core.api.app.services.embed_service import EmbedService
                embed_service = EmbedService(
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service
                )
                
                code_extract_start = time.time()
                content_plain, extracted_code_embeds = await embed_service.extract_code_blocks_from_user_message(
                    content=content_plain,
                    chat_id=chat_id,
                    message_id=message_id,
                    user_id=user_id,
                    user_id_hash=hashed_user_id_for_embeds,
                    user_vault_key_id=user_vault_key_id,
                    log_prefix=f"[Chat {chat_id}]"
                )
                code_extract_time = time.time() - code_extract_start
                
                if extracted_code_embeds:
                    logger.info(f"[PERF] Code block extraction took {code_extract_time:.3f}s, extracted {len(extracted_code_embeds)} embeds from user message {message_id} for user_id={user_id}")
                    
            except Exception as e_code_extract:
                logger.error(f"Error extracting code blocks from user message {message_id}: {e_code_extract}", exc_info=True)
                # Non-critical error - continue with original content
        
        content_to_encrypt_str: str
        if isinstance(content_plain, dict):
            content_to_encrypt_str = json.dumps(content_plain)
        elif isinstance(content_plain, str):
            content_to_encrypt_str = content_plain
        else:
            logger.warning(f"Message content for chat {chat_id}, msg {message_id} is unexpected type {type(content_plain)}. Converting to string.")
            content_to_encrypt_str = str(content_plain)
        
        encrypt_start = time.time()
        try:
            # Encrypt with user-specific server key (encryption_key_user_server from Vault)
            encrypted_content_for_cache, _ = await encryption_service.encrypt_with_user_key(
                content_to_encrypt_str, 
                user_vault_key_id
            )
            encrypt_time = time.time() - encrypt_start
            logger.info(f"[PERF] Message encryption took {encrypt_time:.3f}s for message {message_id}, user_id={user_id}")
            logger.debug(f"Encrypted message content for cache using user vault key: {user_vault_key_id}")
        except Exception as e_encrypt:
            logger.error(f"Failed to encrypt message content for cache: {e_encrypt}", exc_info=True)
            await manager.send_personal_message(
                {"type": "error", "payload": {"message": "Failed to encrypt message for cache.", "chat_id": chat_id, "message_id": message_id}},
                user_id, device_fingerprint_hash
            )
            return

        # For incognito chats, skip cache operations (no server-side persistence)
        # Still need to track versions for client confirmation, but don't persist to cache
        if is_incognito:
            # For incognito chats, use dummy version numbers (not persisted)
            new_messages_v = 1  # Will be incremented by client
            new_last_edited_overall_timestamp = client_timestamp_unix
            logger.debug(f"Skipping cache save for incognito chat {chat_id} - no server-side persistence")
        else:
            message_for_cache = MessageInCache(
                id=message_id,
                chat_id=chat_id,
                role=role,
                category=None, # Not needed for Phase 1 AI processing
                sender_name=final_sender_name,
                encrypted_content=encrypted_content_for_cache,  # Server-side encrypted
                created_at=client_timestamp_unix,
                status="sending"
            )
            # Save to cache first
            # This also updates chat versions (messages_v, last_edited_overall_timestamp)
            # and returns the new versions.
            _mark_recv("api_recv_message_encrypted")
            cache_save_start = time.time()
            version_update_result = await cache_service.save_chat_message_and_update_versions(
                user_id=user_id,
                chat_id=chat_id,
                message_data=message_for_cache,
                explicit_messages_v=(
                    recovery_enqueue_result.get("committed_messages_v")
                    if recovery_enqueue_result
                    else None
                ),
            )
            cache_save_time = time.time() - cache_save_start
            logger.info(f"[PERF] Cache save took {cache_save_time:.3f}s for message {message_id}, user_id={user_id}")

            if not version_update_result:
                logger.error(f"Failed to save message {message_id} to cache or update versions for chat {chat_id}. User: {user_id}")
                await manager.send_personal_message(
                    {"type": "error", "payload": {"message": "Failed to process message due to cache error.", "chat_id": chat_id, "message_id": message_id}},
                    user_id, device_fingerprint_hash
                )
                return
                
            new_messages_v = version_update_result["messages_v"]
            new_last_edited_overall_timestamp = version_update_result["last_edited_overall_timestamp"]
            
            logger.debug(f"Saved encrypted message {message_id} to cache for chat {chat_id} by user {user_id}. New messages_v: {new_messages_v}")

        _mark_recv("api_recv_message_cached")
        # A separate submission retains the composer draft on every device.
        await clear_sent_message_draft(
            cache_service=cache_service, manager=manager, user_id=user_id,
            chat_id=chat_id, message_id=message_id, device_hash=device_fingerprint_hash,
            is_incognito=is_incognito, preserve_draft=payload.get("preserve_draft"),
        )

        # ENCRYPTED MESSAGE FOR AI PROCESSING
        # This handler receives cleartext messages from client for AI inference
        # Content is encrypted with encryption_key_user_server before caching
        # NO PERMANENT STORAGE happens here - storage is handled by separate encrypted_chat_metadata handler
        
        # Validate that client is NOT sending encrypted content (wrong handler)
        if message_payload_from_client.get("encrypted_content") and not is_team_chat:
            logger.error("Client sent encrypted content to chat_message_added handler. This should go to encrypted_chat_metadata handler instead.")
            await manager.send_personal_message(
                {"type": "error", "payload": {"message": "Encrypted content should be sent to encrypted_chat_metadata endpoint"}},
                user_id,
                device_fingerprint_hash
            )
            return
        
        logger.info(f"Processing cleartext message {message_id} for AI inference in chat {chat_id}. No storage in this handler.")
        logger.info(f"DEBUG: content_plain length: {len(content_plain) if content_plain else 0}, chat_has_title: {chat_has_title_from_client}")
        
        # Process embeds if provided by client
        # Embeds are sent as cleartext (TOON-encoded) and will be encrypted server-side for cache
        _client_embed_file_path_index: Dict[str, str] = {}
        _has_image_upload_embed = False
        embeds_from_client = payload.get("embeds", [])
        if embeds_from_client:
            logger.info(f"Processing {len(embeds_from_client)} embeds from client for message {message_id}")
            
            # Import embed service
            from backend.core.api.app.services.embed_service import EmbedService
            embed_service = EmbedService(
                cache_service=cache_service,
                directus_service=directus_service,
                encryption_service=encryption_service
            )
            
            # Hash IDs for privacy (zero-knowledge architecture)
            hashed_chat_id = hashlib.sha256(chat_id.encode()).hexdigest()
            hashed_message_id = hashlib.sha256(message_id.encode()).hexdigest()
            hashed_user_id = hashlib.sha256(user_id.encode()).hexdigest()
            
            # Process each embed
            for embed_data in embeds_from_client:
                try:
                    embed_id = embed_data.get("embed_id")
                    embed_type = embed_data.get("type")  # Decrypted type from client
                    if embed_type == "design-document":
                        # The explicitly selected scene travels only in the bounded private details frame.
                        continue
                    embed_content = embed_data.get("content")  # TOON-encoded string
                    embed_status = embed_data.get("status", "finished")
                    embed_text_preview = embed_data.get("text_preview")
                    embed_ids = embed_data.get("embed_ids")  # For composite embeds
                    
                    if not embed_id or not embed_type or not embed_content:
                        logger.warning("Invalid embed data from client: missing required fields")
                        continue

                    decoded_embed_content = _decode_embed_toon(embed_content)
                    embed_ref = decoded_embed_content.get("embed_ref")
                    if isinstance(embed_ref, str) and embed_ref:
                        _client_embed_file_path_index[embed_ref] = embed_id

                    decoded_embed_type = decoded_embed_content.get("type")
                    if embed_type == "image" or decoded_embed_type == "image":
                        _has_image_upload_embed = True
                    
                    # Encrypt embed content with vault key for server cache
                    # Server can decrypt for AI context building
                    # encrypt_with_user_key returns (ciphertext, key_version) tuple
                    encrypted_content, _ = await encryption_service.encrypt_with_user_key(
                        plaintext=embed_content,
                        key_id=user_vault_key_id
                    )
                    
                    # Encrypt embed type for zero-knowledge storage
                    encrypted_type, _ = await encryption_service.encrypt_with_user_key(
                        plaintext=embed_type,
                        key_id=user_vault_key_id
                    )
                    
                    # Encrypt text preview if provided
                    encrypted_text_preview = None
                    if embed_text_preview:
                        encrypted_text_preview, _ = await encryption_service.encrypt_with_user_key(
                            plaintext=embed_text_preview,
                            key_id=user_vault_key_id
                        )
                    
                    # Cache embed for AI processing
                    embed_cache_data = {
                        "embed_id": embed_id,
                        "encrypted_type": encrypted_type,
                        "encrypted_content": encrypted_content,
                        "encrypted_text_preview": encrypted_text_preview,
                        "status": embed_status,
                        "embed_ids": embed_ids,  # For composite embeds
                        "hashed_chat_id": hashed_chat_id,
                        "hashed_message_id": hashed_message_id,
                        "hashed_user_id": hashed_user_id,
                        "created_at": int(datetime.now(timezone.utc).timestamp()),
                        "updated_at": int(datetime.now(timezone.utc).timestamp())
                    }

                    # Store in cache
                    # Note: embed_data is already vault-encrypted above
                    embed_cached = await cache_service.set_embed_in_cache(
                        embed_id=embed_id,
                        embed_data=embed_cache_data,
                        chat_id=chat_id
                    )

                    if embed_cached:
                        logger.debug("Embed cache registration acknowledged")
                    else:
                        # Durable upload persistence is independent of this cache.
                        # Do not publish an index entry or claim a successful write.
                        logger.warning("Embed cache registration was not acknowledged")

                    if embed_type == "pdf" and embed_status == "processing":
                        content = decoded_embed_content
                        original_s3_key = _extract_uploaded_pdf_original_s3_key(content)
                        if original_s3_key and content.get("vault_wrapped_aes_key") and content.get("aes_nonce"):
                            try:
                                from backend.core.api.app.tasks.celery_config import send_task_validated

                                page_count = content.get("page_count")
                                send_task_validated(
                                    task_name="apps.pdf.tasks.process_pdf",
                                    kwargs={
                                        "arguments": {
                                            "embed_id": embed_id,
                                            "user_id": user_id,
                                            "vault_key_id": user_vault_key_id,
                                            "s3_key": original_s3_key,
                                            "s3_base_url": content.get("s3_base_url") or "",
                                            "vault_wrapped_aes_key": content["vault_wrapped_aes_key"],
                                            "aes_nonce": content["aes_nonce"],
                                            "filename": content.get("filename") or embed_text_preview or "document.pdf",
                                            "embed_ref": content.get("embed_ref") or "",
                                            "page_count": page_count if isinstance(page_count, int) else 0,
                                            "credits_charged": 0,
                                            "user_id_hash": hashed_user_id,
                                            "chat_id": chat_id,
                                            "message_id": message_id,
                                        }
                                    },
                                    queue="app_pdf",
                                )
                                logger.info(
                                    "Triggered contextual PDF processing for embed %s in chat %s",
                                    embed_id,
                                    chat_id,
                                )
                            except Exception as pdf_trigger_err:
                                logger.warning(
                                    "Failed to trigger contextual PDF processing for embed %s: %s",
                                    embed_id,
                                    pdf_trigger_err,
                                )
                     
                except Exception as e_embed:
                    logger.error(f"Error processing embed from client: {e_embed}", exc_info=True)
                    # Non-critical error - continue processing other embeds
        
        connected_account_directory = _sanitize_connected_account_directory(
            payload.get("connected_account_directory")
        )
        connected_account_token_refs = _sanitize_connected_account_token_refs(
            payload.get("connected_account_token_refs")
        )

        # Send confirmation to the originating client device only after the
        # message plus optional connected-account directory/token refs are accepted.
        confirmation_payload = {
            "chat_id": chat_id,
            "message_id": message_id,
            "temp_id": message_payload_from_client.get("temp_id"), # Echo back temp_id if client sent one
            "new_messages_v": new_messages_v,
            "new_last_edited_overall_timestamp": new_last_edited_overall_timestamp
        }
        await _send_origin_chat_message_confirmed(
            websocket,
            manager,
            user_id,
            device_fingerprint_hash,
            confirmation_payload,
        )
        logger.debug(f"Sent chat_message_confirmed event for message {message_id} to user {user_id}")

        # SEND EXTRACTED CODE EMBEDS TO CLIENT
        # These embeds were extracted from code blocks in the user message
        # Client needs to encrypt and store them, then send back for Directus storage
        if extracted_code_embeds:
            current_timestamp = int(datetime.now(timezone.utc).timestamp())
            
            for embed_data in extracted_code_embeds:
                try:
                    # Send embed data to client for encryption and storage
                    # Using send_embed_data event type which client already handles
                    # Payload structure must match SendEmbedDataPayload type in frontend
                    await manager.send_personal_message(
                        message={
                            "type": "send_embed_data",
                            "event_for_client": "send_embed_data",
                            "payload": {
                                "embed_id": embed_data["embed_id"],
                                "type": embed_data["type"],  # "code" - plaintext for client to encrypt
                                "content": embed_data["content"],  # TOON-encoded string (cleartext for client to encrypt)
                                "status": embed_data["status"],
                                "chat_id": chat_id,
                                "message_id": message_id,
                                "user_id": user_id,
                                "is_private": False,
                                "is_shared": False,
                                "createdAt": current_timestamp,
                                "updatedAt": current_timestamp,
                                "file_path": embed_data.get("filename"),  # filename maps to file_path
                                "text_length_chars": len(embed_data.get("content", ""))
                            }
                        },
                        user_id=user_id,
                        device_fingerprint_hash=device_fingerprint_hash
                    )
                    logger.debug(f"Sent code embed {embed_data['embed_id']} to client for encrypted storage")
                    
                    # Also cache the embed server-side with vault encryption for AI processing
                    hashed_chat_id = hashlib.sha256(chat_id.encode()).hexdigest()
                    hashed_message_id = hashlib.sha256(message_id.encode()).hexdigest()
                    
                    # Encrypt embed content with vault key for server cache
                    # encrypt_with_user_key returns (ciphertext, key_version) tuple
                    encrypted_embed_content, _ = await encryption_service.encrypt_with_user_key(
                        plaintext=embed_data["content"],
                        key_id=user_vault_key_id
                    )
                    encrypted_embed_type, _ = await encryption_service.encrypt_with_user_key(
                        plaintext=embed_data["type"],
                        key_id=user_vault_key_id
                    )
                    
                    embed_cache_data = {
                        "embed_id": embed_data["embed_id"],
                        "encrypted_type": encrypted_embed_type,
                        "encrypted_content": encrypted_embed_content,
                        "status": embed_data["status"],
                        "hashed_chat_id": hashed_chat_id,
                        "hashed_message_id": hashed_message_id,
                        "hashed_user_id": hashed_user_id_for_embeds,
                        "created_at": int(datetime.now(timezone.utc).timestamp()),
                        "updated_at": int(datetime.now(timezone.utc).timestamp())
                    }
                    
                    # Content is already encrypted; the cache also owns chat indexing.
                    embed_cached = await cache_service.set_embed_in_cache(
                        embed_id=embed_data["embed_id"],
                        embed_data=embed_cache_data,
                        chat_id=chat_id
                    )
                    if embed_cached:
                        logger.debug(f"Cached code embed {embed_data['embed_id']} for AI processing")
                    else:
                        logger.warning("Code embed cache registration was not acknowledged")
                    
                except Exception as e_embed_send:
                    logger.error(f"Error sending/caching code embed {embed_data.get('embed_id')}: {e_embed_send}", exc_info=True)
                    # Non-critical error - continue with other embeds
            
            logger.info(f"Sent {len(extracted_code_embeds)} code embeds to client for message {message_id}")

        # CRITICAL: For incognito chats, DO NOT broadcast to other devices
        # Incognito chats are device-specific and should not be synced
        if not is_incognito and not is_team_chat:
            # Fetch encrypted_chat_key for device sync if not provided by client
            # This is critical for zero-knowledge architecture across multiple devices
            encrypted_chat_key_for_broadcast = encrypted_chat_key_from_client
            if not encrypted_chat_key_for_broadcast:
                try:
                    # Try to get from cache first (faster)
                    chat_metadata_cache = await cache_service.get_chat_list_item_data(user_id, chat_id)
                    if chat_metadata_cache and hasattr(chat_metadata_cache, 'encrypted_chat_key'):
                        encrypted_chat_key_for_broadcast = chat_metadata_cache.encrypted_chat_key
                        logger.debug(f"Retrieved encrypted_chat_key from cache for chat {chat_id}")
                    
                    # Fallback to database if not in cache
                    if not encrypted_chat_key_for_broadcast:
                        chat_metadata_db = await directus_service.chat.get_chat_metadata(chat_id)
                        if chat_metadata_db and chat_metadata_db.get('encrypted_chat_key'):
                            encrypted_chat_key_for_broadcast = chat_metadata_db['encrypted_chat_key']
                            logger.debug(f"Retrieved encrypted_chat_key from database for chat {chat_id}")
                except Exception as e:
                    logger.error(f"Failed to retrieve encrypted_chat_key for chat {chat_id}: {e}")
            
            # Broadcast the new message to other connected devices of the same user
            broadcast_payload_content = {
                "type": "new_chat_message", # A distinct type for other clients receiving a new message
                "payload": {
                    "chat_id": chat_id,
                    "message_id": message_id,
                    "role": role,
                    "sender_name": final_sender_name,
                    "content": content_plain,
                    "created_at": client_timestamp_unix,
                    "messages_v": new_messages_v,
                    "last_edited_overall_timestamp": new_last_edited_overall_timestamp,
                    "encrypted_chat_key": encrypted_chat_key_for_broadcast  # Critical for device sync
                    # Add any other fields clients expect for a new message display
                }
            }
            await manager.broadcast_to_user(
                message=broadcast_payload_content,
                user_id=user_id,
                exclude_device_hash=device_fingerprint_hash # Exclude the sender's device
            )
            logger.debug(f"Broadcasted new_chat_message for {message_id} to other devices of user {user_id} (encrypted_chat_key included: {bool(encrypted_chat_key_for_broadcast)})")
        else:
            logger.debug(f"Skipping broadcast for incognito chat {chat_id} - incognito chats are not synced to other devices")

        _mark_recv("api_recv_origin_confirmed")
        # --- BEGIN AI SKILL INVOCATION ---
        logger.debug(f"Preparing to invoke AI for chat {chat_id} after user message {message_id}")
        
        message_history_for_ai: List[AIHistoryMessage] = []

        # Shared deduplication counter and accumulated index for embed_ref resolution.
        # A single dict is reused across all resolve_embed_references_in_content calls
        # within this handler so that:
        # (a) duplicate filenames across messages get consistent unique suffixes
        # (b) all embed_ref → embed_id mappings are collected in one place and
        #     forwarded to the AI task via AskSkillRequest.embed_file_path_index.
        _seen_embed_refs: Dict[str, int] = {}
        _embed_file_path_index: Dict[str, str] = dict(_client_embed_file_path_index)

        # When the current user message is saved to cache before history is loaded (the
        # normal fast-path), it appears in the history loop AND would be resolved again
        # as "current message" below.  Resolving the same embed twice through the shared
        # seen_embed_refs counter assigns a "(2)" suffix to the second occurrence, causing
        # the LLM to receive TWO TOON blocks for the same image and call images.view twice.
        #
        # To prevent this: if the history loop already resolved the current message (matched
        # by message_id), we record that resolved content here and skip the second resolution.
        _current_message_resolved_in_history: Optional[str] = None

        # Check if client provided chat history (for cache miss or stale cache scenarios)
        # For incognito chats OR duplicated demo chats, client MUST provide full history
        # (no server-side caching for these new/temp chats)
        from backend.shared.python_utils.agent_context_history import project_agent_context_history, sanitize_agent_context_message
        client_provided_history = payload.get("message_history") or message_payload_from_client.get("message_history")
        if isinstance(client_provided_history, list):
            client_provided_history = project_agent_context_history(client_provided_history)

        
        history_start = time.time()
        try:
            # For incognito or duplicated chats (new chats with history), require client to provide full history
            # Detection: if it's a new chat (not existing) but has history messages, it's a duplication
            is_duplication = not is_existing_chat and client_provided_history and len(client_provided_history) > 0
            
            if is_incognito or is_duplication:
                if not client_provided_history or not isinstance(client_provided_history, list):
                    logger.warning(f"Incognito/Duplicated chat {chat_id} missing message_history - requesting from client")
                    await manager.send_personal_message(
                        {
                            "type": "request_chat_history",
                            "payload": {
                                "chat_id": chat_id,
                                "reason": "temp_chat_requires_history",
                                "message": "Incognito or duplicated chats require full message history with each request"
                            }
                        },
                        user_id,
                        device_fingerprint_hash
                    )
                    return  # Stop processing until client provides history
                logger.info(f"Using client-provided history for temp chat {chat_id} (incognito={is_incognito}, duplication={is_duplication}): {len(client_provided_history)} messages")
            
            if client_provided_history and isinstance(client_provided_history, list):
                # Client provided full history - use it directly and re-cache
                logger.info(f"Client provided {len(client_provided_history)} messages for chat {chat_id}. Using client history and re-caching.")
                # Keep the admitted current row's exact ID and ciphertext. All
                # preparation must succeed before removing or replacing any rows.
                recache_step = "prior_rows_prepare"
                try:
                    prior_rows, encrypted_rows, retained_native_contexts = await prepare_client_history_replacement(
                        client_provided_history, cache_service=cache_service, encryption_service=encryption_service,
                        user_id=user_id, chat_id=chat_id, current_message_id=message_id,
                        user_vault_key_id=user_vault_key_id, retain_native=not (is_incognito or is_duplication),
                    )
                    encrypted_rows_iter = iter(encrypted_rows)

                    cache_replace_started = time.monotonic()
                    cache_write_seconds = 0.0
                    replacement_rows: list[MessageInCache] = []

                    for hist_msg, hist_content in prior_rows:
                        recache_step = "prior_row_prepare"
                        hist_message_id = history_message_id(hist_msg)
                        retained_context = (
                            retained_native_contexts.get(hist_message_id)
                            if isinstance(hist_message_id, str) and hist_msg.get("role") == "assistant"
                            else None
                        )
                        # Resolve embed references before adding client history to AI context.
                        resolved_hist_content = hist_content
                        try:
                            from backend.core.api.app.services.embed_service import EmbedService
                            embed_service = EmbedService(
                                cache_service=cache_service,
                                directus_service=directus_service,
                                encryption_service=encryption_service
                            )
                            resolved_hist_content, _msg_fp_index = await embed_service.resolve_embed_references_in_content(
                                content=hist_content,
                                user_vault_key_id=user_vault_key_id,
                                log_prefix=f"[Chat {chat_id}]",
                                seen_embed_refs=_seen_embed_refs,
                            )
                            _embed_file_path_index.update(_msg_fp_index)
                        except Exception as e_resolve:
                            logger.warning(f"Failed to resolve embed references in client-provided message for chat {chat_id}: {e_resolve}. Using original content.")
                            # Continue with original content if resolution fails
                    
                        # Add to AI history
                        message_history_for_ai.append(
                            AIHistoryMessage(
                                message_id=hist_message_id,
                                role=hist_msg.get("role", "user"),
                                category=hist_msg.get("category"),
                                sender_name=history_sender_name(hist_msg),
                                content=resolved_hist_content,
                                created_at=int(hist_msg.get("created_at", datetime.now(timezone.utc).timestamp())),
                                encrypted_native_cache_context=retained_context,
                                native_cache_canonical_content_sha256=canonical_history_content_sha256(hist_msg),
                            )
                        )
                    
                        # Re-encrypt and cache for future use
                        encrypted_hist_content, _ = (
                            next(encrypted_rows_iter) if hist_content else ("", "")
                        )
                        
                        cached_msg = MessageInCache(
                            id=hist_message_id or str(uuid.uuid4()),
                            chat_id=chat_id,
                            role=hist_msg.get("role", "user"),
                            category=hist_msg.get("category"),
                            sender_name=history_sender_name(hist_msg),
                            encrypted_content=encrypted_hist_content,
                            encrypted_native_cache_context=retained_context,
                            created_at=int(hist_msg.get("created_at", datetime.now(timezone.utc).timestamp())),
                            status="delivered"
                        )
                        
                        replacement_rows.append(cached_msg)

                    # One locked, atomic replace instead of a delete plus one
                    # admission round trip per row (about 70 ms each).
                    recache_step = "replace"
                    cache_write_started = time.monotonic()
                    cached = await replace_ai_history_with_optional_native_context(
                        cache_service, user_id, chat_id, replacement_rows,
                        message_history_for_ai[-len(replacement_rows):] if replacement_rows else [],
                        current_row_json=None if is_incognito else message_for_cache.model_dump_json(),
                    )
                    cache_write_seconds += time.monotonic() - cache_write_started
                    if not cached:
                        raise RuntimeError("ai_history_write_failed")
                except Exception as e_recache:
                    logger.warning(
                        "Failed to replace AI history for chat %s: %s; operation=%s",
                        chat_id, type(e_recache).__name__, recache_step,
                    )
                    try:
                        await manager.send_personal_message(
                            {"type": "error", "payload": {"message": "Failed to process message due to cache error.",
                                                         "chat_id": chat_id, "message_id": message_id}},
                            user_id, device_fingerprint_hash,
                        )
                    except Exception:
                        logger.warning("Could not deliver AI history cache error for chat %s", chat_id)
                    return
                
                logger.info("[PERF] AI history ordered replacement took %.3fs (cache writes %.3fs), chat_id=%s",
                            time.monotonic() - cache_replace_started, cache_write_seconds, chat_id)
                logger.info(f"Re-cached client history for chat {chat_id} with current vault key")
                
            else:
                # No client history - try AI inference cache
                # For incognito chats, skip cache (no server-side caching)
                if is_incognito:
                    logger.warning(f"Incognito chat {chat_id} missing message_history - cannot use cache")
                    await manager.send_personal_message(
                        {
                            "type": "request_chat_history",
                            "payload": {
                                "chat_id": chat_id,
                                "reason": "incognito_requires_history",
                                "message": "Incognito chats require full message history with each request"
                            }
                        },
                        user_id,
                        device_fingerprint_hash
                    )
                    return  # Stop processing until client provides history

                # The locked atomic admission proves this Personal chat has exactly
                # one durable message: the row we just saved to AI cache. Reuse its
                # sanitized plaintext only for an ordinary text turn. Code fences
                # and all other admissions keep the cache/decrypt/embed path.
                reuse_atomic_first_message = (
                    fast_projection is not None
                    and isinstance(first_personal_admission, dict)
                    and recovery_enqueue_result is not None
                    and first_personal_admission.get("enqueue_result") is recovery_enqueue_result
                    and not is_existing_chat and not is_team_chat
                    and isinstance(content_plain, str)
                    and "```" not in content_plain
                    and not extracted_code_embeds
                )

                # 1. Fetch message history for the chat FROM AI CACHE ONLY (vault-encrypted)
                # AI cache contains encrypted_content (encrypted with encryption_key_user_server from Vault)
                # Server decrypts for AI processing, maintaining security
                cache_fetch_start = time.time()
                cached_messages_str_list = (
                    [message_for_cache.model_dump_json()]
                    if reuse_atomic_first_message
                    else await cache_service.get_ai_messages_history(user_id, chat_id)
                )
                cache_fetch_time = time.time() - cache_fetch_start
                if reuse_atomic_first_message:
                    logger.info(
                        "[PERF] Reused atomic first Personal message for AI history in %.3fs "
                        "for user_id=%s, chat_id=%s",
                        cache_fetch_time, user_id, chat_id,
                    )
                else:
                    logger.info(f"[PERF] Cache fetch for AI history took {cache_fetch_time:.3f}s, found {len(cached_messages_str_list) if cached_messages_str_list else 0} messages for user_id={user_id}, chat_id={chat_id}")
                
                if cached_messages_str_list:
                    logger.info(f"Found {len(cached_messages_str_list)} encrypted messages in AI cache for chat {chat_id}. Loading in chronological order (oldest first).")
                    decryption_failures = 0
                    # CRITICAL: Cache stores newest first (LPUSH), so we reverse to get chronological order (oldest first)
                    # This ensures message history is in the correct order for AI processing
                    for msg_str in reversed(cached_messages_str_list):
                        try:
                            msg_cache_data = json.loads(msg_str)
                            
                            # Decrypt content using encryption_key_user_server (Vault)
                            encrypted_content = msg_cache_data.get("encrypted_content")
                            if not encrypted_content:
                                logger.debug(f"Cached message missing encrypted_content for chat {chat_id}, skipping for AI history")
                                continue
                            
                            try:
                                # The atomic one-message row was just encrypted from
                                # this sanitized plaintext in this request.
                                decrypted_content = (
                                    content_to_encrypt_str if reuse_atomic_first_message
                                    else await encryption_service.decrypt_with_user_key(
                                        encrypted_content, user_vault_key_id,
                                    )
                                )
                                
                                if not decrypted_content:
                                    logger.warning(f"Failed to decrypt cached message content for chat {chat_id} (vault_key: {user_vault_key_id[:20]}...), skipping")
                                    decryption_failures += 1
                                    continue
                                    
                            except Exception as e_decrypt:
                                logger.warning(f"Error decrypting cached message for AI history in chat {chat_id} (vault_key: {user_vault_key_id[:20]}...): {e_decrypt}")
                                decryption_failures += 1
                                continue
                        
                            # Determine role and category for history messages
                            history_role = msg_cache_data.get("role", "user" if msg_cache_data.get("sender_name") == final_sender_name else "assistant")
                            history_category = msg_cache_data.get("category")
                            cached_sender_name = msg_cache_data.get("sender_name", "user" if history_role == "user" else "assistant")

                            # Ensure timestamp is an int
                            history_timestamp_val: int
                            try:
                                history_timestamp_val = int(msg_cache_data.get("created_at"))
                            except (ValueError, TypeError):
                                logger.warning(f"Cached message for chat {chat_id} has non-integer or missing timestamp '{msg_cache_data.get('created_at')}'. Defaulting to current time.")
                                history_timestamp_val = int(datetime.now(timezone.utc).timestamp())

                            # CRITICAL: Resolve embed references in message content before adding to AI history
                            # According to embeds architecture, messages contain embed references (JSON blocks)
                            # that need to be replaced with actual embed content for LLM context
                            canonical_content_digest = canonical_content_sha256(decrypted_content)
                            decrypted_content = sanitize_agent_context_message({
                                "role": history_role, "category": history_category, "content": decrypted_content,
                            })["content"]
                            resolved_content = decrypted_content
                            try:
                                from backend.core.api.app.services.embed_service import EmbedService
                                embed_service = EmbedService(
                                    cache_service=cache_service,
                                    directus_service=directus_service,
                                    encryption_service=encryption_service
                                )
                                resolved_content, _msg_fp_index = await embed_service.resolve_embed_references_in_content(
                                    content=decrypted_content,
                                    user_vault_key_id=user_vault_key_id,
                                    log_prefix=f"[Chat {chat_id}]",
                                    seen_embed_refs=_seen_embed_refs,
                                )
                                _embed_file_path_index.update(_msg_fp_index)

                                # If this history entry IS the current user message (matched by
                                # message_id), record its already-resolved content so we can reuse
                                # it below instead of resolving the same message a second time.
                                # Re-resolving after the seen_embed_refs counter was already updated
                                # would assign "(2)" suffixes to the same embed_refs, creating
                                # duplicate file_path_index entries → duplicate LLM TOON blocks →
                                # skills like images.view called once per duplicate entry.
                                if msg_cache_data.get("id") == message_id:
                                    _current_message_resolved_in_history = resolved_content
                                    logger.debug(
                                        f"[Chat {chat_id}] Current message {message_id} was resolved "
                                        f"as part of history — will reuse resolved content to avoid "
                                        f"duplicate embed_ref suffixes."
                                    )

                                # Log if any embed references were found but not resolved
                                if "```json" in decrypted_content and "```json" in resolved_content:
                                    logger.debug(
                                        f"[Chat {chat_id}] Some embed references may not have been resolved "
                                        f"(embeds may be missing from cache). Original content length: {len(decrypted_content)}, "
                                        f"resolved length: {len(resolved_content)}"
                                    )
                            except Exception as e_resolve:
                                logger.error(
                                    f"Failed to resolve embed references in message for chat {chat_id}: {e_resolve}. "
                                    f"Using original content. This may cause LLM context issues.",
                                    exc_info=True
                                )
                                # Continue with original content if resolution fails

                            message_history_for_ai.append(
                                AIHistoryMessage(
                                    message_id=msg_cache_data.get("id") or msg_cache_data.get("message_id"),
                                    role=history_role,
                                    category=history_category,
                                    sender_name=cached_sender_name,
                                    content=resolved_content, # Resolved content with embeds replaced
                                    created_at=history_timestamp_val,
                                    encrypted_native_cache_context=(
                                        msg_cache_data.get("encrypted_native_cache_context")
                                        if history_role == "assistant" else None
                                    ),
                                    native_cache_canonical_content_sha256=canonical_content_digest,
                                )
                            )
                        except json.JSONDecodeError:
                            logger.warning(
                                f"Could not parse cached message string for chat {chat_id} "
                                f"(message_length={len(msg_str) if isinstance(msg_str, str) else 0})"
                            )
                        except Exception as e_hist_parse:
                            logger.warning(f"Error processing cached message for AI history: {e_hist_parse}")
                    
                    logger.info(
                        "%s %s messages for AI history in chat %s (failures: %s/%s). "
                        "Message roles: %s",
                        "Reused" if reuse_atomic_first_message else "Successfully decrypted",
                        len(message_history_for_ai), chat_id, decryption_failures,
                        len(cached_messages_str_list),
                        [msg.role for msg in message_history_for_ai],
                    )
                    
                    # messages_v is a sync revision, not a row count: queued edits and
                    # dispatch-status changes advance it without adding messages.
                    messages_v_from_db = chat_metadata_from_db.get("messages_v", 0) if chat_metadata_from_db else 0

                    # The current user message was saved to AI cache (LPUSH at line ~524)
                    # BEFORE the history fetch, so message_history_for_ai includes it.
                    # Subtract it to get the true count of *previous* messages in cache.
                    current_msg_in_cache = 1 if _current_message_resolved_in_history is not None else 0
                    actual_previous_messages = len(message_history_for_ai) - current_msg_in_cache

                    # Avoid a DB count query on the common path. Query the actual row
                    # count only when the revision would otherwise reject this cache.
                    expected_previous_messages = messages_v_from_db
                    if not is_team_chat and is_existing_chat and messages_v_from_db > actual_previous_messages:
                        actual_db_count = await directus_service.chat.get_message_count_for_chat(chat_id)
                        if actual_db_count is not None:
                            expected_previous_messages = actual_db_count
                    expected_total_messages = max(expected_previous_messages, 1)

                    previous_history_for_validation = message_history_for_ai
                    if current_msg_in_cache and message_history_for_ai:
                        previous_history_for_validation = message_history_for_ai[:-1]
                    previous_history_roles = [msg.role for msg in previous_history_for_validation]

                    logger.debug(f"History validation for chat {chat_id}: expected_total={expected_total_messages}, expected_previous={expected_previous_messages}, actual_previous={actual_previous_messages}, current_msg_in_cache={current_msg_in_cache}, decryption_failures={decryption_failures}")

                    # For existing personal chats, validate we have sufficient context.
                    # Team chat AI cache is per sender, so it will not contain messages
                    # authored by other members; rejecting it here prevents explicit
                    # @openmates team turns from ever dispatching.
                    if not is_team_chat and is_existing_chat and expected_previous_messages > 0:
                        # Count-only validation missed HRFER: Redis had enough entries to
                        # pass tolerance, but the prior assistant turn was absent, so the
                        # LLM received user,user and repeated the first answer.
                        if expected_previous_messages >= 2 and "assistant" not in previous_history_roles:
                            logger.warning(
                                f"Implausible AI cache role sequence for existing chat {chat_id}: "
                                f"expected {expected_previous_messages} previous messages but cached previous roles are "
                                f"{previous_history_roles}. Requesting full history from client."
                            )
                            await manager.send_personal_message(
                                {
                                    "type": "request_chat_history",
                                    "payload": {
                                        "chat_id": chat_id,
                                        "reason": "invalid_cache_role_sequence",
                                        "message": "Server cache missing assistant history. Please resend your message with full chat history included",
                                        "expected_messages": expected_total_messages,
                                        "cached_messages": actual_previous_messages,
                                    }
                                },
                                user_id,
                                device_fingerprint_hash
                            )
                            return

                        # Check if we have significantly fewer messages than expected
                        # Allow some tolerance for edge cases, but require at least 50% of expected messages
                        minimum_required = max(1, expected_previous_messages // 2)

                        if actual_previous_messages < minimum_required:
                            # Insufficient history for existing chat - request from client
                            logger.warning(f"Insufficient history for existing chat {chat_id}: expected {expected_previous_messages} previous messages, got {actual_previous_messages} (minimum required: {minimum_required}). Cache likely stale after server restart.")
                            await manager.send_personal_message(
                                {
                                    "type": "request_chat_history",
                                    "payload": {
                                        "chat_id": chat_id,
                                        "reason": "insufficient_cache_history",
                                        "message": "Server cache missing chat history. Please resend your message with full chat history included",
                                        "expected_messages": expected_total_messages,
                                        "cached_messages": actual_previous_messages
                                    }
                                },
                                user_id,
                                device_fingerprint_hash
                            )
                            return  # Stop processing until client provides history

                    # Legacy validation for complete cache failures
                    if len(message_history_for_ai) < 1:
                        if not is_team_chat and is_existing_chat:
                            # Existing chat with no history at all - request it
                            logger.warning(f"No messages successfully decrypted from cache for chat {chat_id} ({decryption_failures} decryption failures out of {len(cached_messages_str_list)} cached). Requesting full history from client.")
                            await manager.send_personal_message(
                                {
                                    "type": "request_chat_history",
                                    "payload": {
                                        "chat_id": chat_id,
                                        "reason": "cache_miss" if len(cached_messages_str_list) == 0 else "decryption_failed",
                                        "message": "Please resend your message with full chat history included"
                                    }
                                },
                                user_id,
                                device_fingerprint_hash
                            )
                            return  # Stop processing until client provides history
                        else:
                            # New chat - no history exists, proceed with empty history
                            logger.info(f"New chat {chat_id} has no cached history (expected). Proceeding with empty history.")

                    # Log final validation result
                    if is_existing_chat and not is_team_chat:
                        logger.info(f"History validation passed for existing chat {chat_id}: using {actual_previous_messages} cached messages (expected {expected_previous_messages})")
                    elif is_team_chat:
                        logger.info(f"Team chat {chat_id} proceeding with {actual_previous_messages} sender-local cached messages")
                    else:
                        logger.info(f"New chat {chat_id} proceeding with {actual_previous_messages} cached messages")
                else:
                    # Cache is completely empty - request full history from client
                    # BUT: Only request history for existing chats (messages_v > 1), not new chats
                    if not is_team_chat and is_existing_chat:
                        # Existing chat with empty cache - request history
                        logger.info(f"AI cache is empty for existing chat {chat_id} (messages_v > 1). Requesting full chat history from client.")
                        await manager.send_personal_message(
                            {
                                "type": "request_chat_history",
                                "payload": {
                                    "chat_id": chat_id,
                                    "reason": "cache_miss",
                                    "message": "Please resend your message with full chat history included"
                                }
                            },
                            user_id,
                            device_fingerprint_hash
                        )
                        return  # Stop processing until client provides history
                    else:
                        # "New chat" per messages_v > 1 check, but DB shows messages_v >= 1 meaning
                        # at least one message was already persisted (e.g. inspiration chats which
                        # have an initial assistant message created client-side before any AI call).
                        # In this case the Redis AI cache is empty because the initial message was
                        # never processed by the AI pipeline — so it was never added to the cache.
                        # We must request history from the client so the AI has proper context.
                        db_messages_v = chat_metadata_from_db.get("messages_v", 0) if chat_metadata_from_db else 0
                        if not is_team_chat and db_messages_v >= 1:
                            logger.info(
                                f"Chat {chat_id} has empty AI cache but DB shows messages_v={db_messages_v}. "
                                f"Pre-existing messages (e.g. inspiration intro) exist that were never AI-cached. "
                                f"Requesting full history from client."
                            )
                            await manager.send_personal_message(
                                {
                                    "type": "request_chat_history",
                                    "payload": {
                                        "chat_id": chat_id,
                                        "reason": "cache_miss_pre_existing_messages",
                                        "message": "Please resend your message with full chat history included"
                                    }
                                },
                                user_id,
                                device_fingerprint_hash
                            )
                            return  # Stop processing until client provides history with context
                        else:
                            # Genuinely new chat — no history exists anywhere, proceed with empty history
                            logger.info(f"New chat {chat_id} has no cached history (expected). Proceeding with empty history.")
            
            # Ensure the current message (which triggered the AI) is the last one in the history.
            # IMPORTANT: We first resolve the current message's embeds so we can accurately detect
            # whether a resolved version of this message is already in the history. Without resolving
            # first, the check would compare raw embed references (e.g. ```json{"embed_id":"..."}```)
            # against already-resolved TOON blocks, causing a false "not found" result and a duplicate
            # unresolved entry being appended.
            #
            # DEDUP GUARD: If the current message was already resolved as part of the history loop
            # above (normal path: message was saved to cache before history was loaded), reuse that
            # resolved content directly.  Re-resolving it here would advance the shared
            # seen_embed_refs counter a second time, turning "image.jpg" into "image.jpg (2)" for
            # the same embed, creating two file_path_index entries for the same image embed_id and
            # causing skills like images.view to be called twice for the same image.
            resolved_current_content = content_plain
            if _current_message_resolved_in_history is not None:
                # Already resolved in the history loop — reuse without touching seen_embed_refs.
                resolved_current_content = _current_message_resolved_in_history
                logger.debug(
                    f"[Chat {chat_id}] Reusing pre-resolved current message {message_id} "
                    f"(already processed in history loop) to avoid duplicate embed_ref entries."
                )
            else:
                try:
                    from backend.core.api.app.services.embed_service import EmbedService
                    embed_service = EmbedService(
                        cache_service=cache_service,
                        directus_service=directus_service,
                        encryption_service=encryption_service
                    )
                    resolved_current_content, _current_file_path_index = await embed_service.resolve_embed_references_in_content(
                        content=content_plain,
                        user_vault_key_id=user_vault_key_id,
                        log_prefix=f"[Chat {chat_id}]",
                        seen_embed_refs=_seen_embed_refs
                    )
                    _embed_file_path_index.update(_current_file_path_index)
                    if resolved_current_content != content_plain:
                        logger.info(f"Resolved embed references in current user message {message_id}. "
                                   f"Original length: {len(content_plain)}, Resolved length: {len(resolved_current_content)}")
                except Exception as e_resolve:
                    logger.warning(f"Failed to resolve embed references in current message {message_id}: {e_resolve}. Using original content.")
                    resolved_current_content = content_plain

            # Check if this message (raw or resolved) is already present in the history.
            # We match on timestamp + role, and also compare content against both the raw
            # content_plain and the resolved version to handle all cases:
            # - Message was already added with resolved toon content (from cache/client path)
            # - Message was already added with raw content (edge case)
            current_message_in_history = any(
                m.created_at == client_timestamp_unix and
                m.role == role and
                (m.content == content_plain or m.content == resolved_current_content)
                for m in message_history_for_ai
            )

            if not current_message_in_history:
                logger.debug(f"Current user message {message_id} not found in history. Appending it now.")
                message_history_for_ai.append(
                    AIHistoryMessage(
                        message_id=message_id,
                        role=role, # Current message's role
                        sender_name=final_sender_name, # Current message's sender_name
                        content=resolved_current_content, # Resolved content with embeds replaced
                        created_at=client_timestamp_unix,
                        native_cache_canonical_content_sha256=canonical_content_sha256(content_plain),
                    )
                )
            # Ensure the current message is the last one if it was added or already present
            message_history_for_ai = sorted(message_history_for_ai, key=lambda m: m.created_at)
            if test_mock_marker:
                for history_message in reversed(message_history_for_ai):
                    if history_message.created_at == client_timestamp_unix and history_message.role == role:
                        history_message.content = f"{history_message.content} {test_mock_marker}"
                        logger.info("Applied dev E2E test mock marker for message %s", message_id)
                        break


            logger.debug(f"Final AI message history for chat {chat_id} has {len(message_history_for_ai)} messages.")
            
            history_time = time.time() - history_start
            logger.info(f"[PERF] Message history construction took {history_time:.3f}s, final history has {len(message_history_for_ai)} messages for user_id={user_id}, chat_id={chat_id}")

        except Exception as e_hist:
            logger.error(f"Failed to construct message history for AI for chat {chat_id}: {e_hist}", exc_info=True)
            if test_mock_marker:
                raise
            # Proceed with at least the current message if history construction failed
            message_history_for_ai = [
                AIHistoryMessage(role=role, message_id=message_id, sender_name="user", content=content_plain,
                                 created_at=client_timestamp_unix,
                                 native_cache_canonical_content_sha256=canonical_content_sha256(content_plain))
            ]


        # 2. Fetch active_focus_id from chat metadata
        # Note: For AI processing, we need plaintext data (fast inference)
        # The client should send decrypted data when needed for AI processing
        active_focus_id_for_ai: Optional[str] = None
        # mate_id_for_ask_request: Optional[str] = None # Mate ID is determined by preprocessor

        # Get decrypted focus_id from client for AI processing.
        # The frontend sends active_focus_id at the top level of the payload (not inside "message"),
        # so check both locations for forward-compatibility.
        active_focus_id_for_ai = payload.get("active_focus_id") or message_payload_from_client.get("active_focus_id")
        
        if not active_focus_id_for_ai:
            logger.debug(f"No active_focus_id provided by client for chat {chat_id}. AI will use default focus.")
        
        # chat_has_title_from_client was already extracted earlier (line 71)
        # This flag is critical for determining if metadata (title, category, icon) should be generated
        logger.debug(f"Chat {chat_id} has_title flag from client: {chat_has_title_from_client}")
        
        # Parse app settings/memories metadata from client
        # Format: ["code-preferred_technologies", "travel-trips", ...]
        # Client is the source of truth since only the client can decrypt this data
        app_settings_memories_metadata_from_client = payload.get("app_settings_memories_metadata")
        if app_settings_memories_metadata_from_client:
            if isinstance(app_settings_memories_metadata_from_client, list):
                logger.info(f"Received {len(app_settings_memories_metadata_from_client)} app settings/memories metadata keys from client.")
                logger.debug(f"App settings/memories metadata keys: {app_settings_memories_metadata_from_client}")
            else:
                logger.warning(f"app_settings_memories_metadata is not a list: {type(app_settings_memories_metadata_from_client)}, ignoring")
                app_settings_memories_metadata_from_client = None

        benchmark_metadata = _sanitize_benchmark_metadata(payload.get("benchmark_metadata"))
        
        _mark_recv("api_recv_history_ready")
        # 3. Construct AskSkillRequest payload
        # mate_id is set to None here; the AI app's preprocessor will select the appropriate mate.
        # If the user could explicitly select a mate for a chat, that pre-selected mate_id would be passed here.
        
        # Get user's timezone and system language for AI context
        # Fetch user data once from cache to avoid multiple cache lookups
        # The preference read and the server-side Project focus read are
        # independent pure reads; neither uses the other's result and the
        # focus check below still runs after both complete.
        async def _await_preference_fields():
            if preference_read_task is not None:
                return await preference_read_task
            return await _read_ai_preference_fields(cache_service, directus_service, user_id)

        (
            (user_data_for_prefs, cached_user_data_for_prefs, directus_preference_data),
            (current_project, active_project_focus),
        ) = await asyncio.gather(
            _await_preference_fields(),
            focus_read_task if focus_read_task is not None else _active_project_context(
                directus_service=directus_service,
                cache_service=cache_service,
                user_id=user_id,
                chat_id=chat_id,
            ),
        )
        preference_read_task = None
        focus_read_task = None
        _mark_recv("api_recv_prefs_and_focus_read")
        if directus_preference_data is not None:
            if directus_preference_data:
                user_data_for_prefs = {
                    **(cached_user_data_for_prefs or {}),
                    **directus_preference_data,
                }
                if cached_user_data_for_prefs is not None:
                    await cache_service.update_user(user_id, directus_preference_data)
                logger.debug(f"Loaded AI user preferences from Directus for user {user_id}")
        user_preferences_dict = dict(model_routing_restrictions)
        if user_data_for_prefs and isinstance(user_data_for_prefs, dict):
            user_timezone = user_data_for_prefs.get("timezone")
            if user_timezone:
                user_preferences_dict["timezone"] = user_timezone
                logger.debug(f"Including user timezone '{user_timezone}' in AI request for user {user_id}")
            # Include user's system/UI language (ISO 639-1 code, e.g., "en", "de")
            # Used by postprocessor to generate new chat suggestions in the user's interface language
            # The language the client actually displays wins over the stored account
            # value: Automatic mode and ?lang= never rewrite the account language, so
            # the profile can say "de" while the user reads an English interface.
            user_system_language = (
                displayed_ui_language(payload.get("ui_language"))
                or user_data_for_prefs.get("language", "en")
            )
            user_preferences_dict["language"] = user_system_language
            logger.debug(f"Including user system language '{user_system_language}' in AI request for user {user_id}")
            # Include user's default model preferences (cross-device synced via Directus + Redis cache).
            # The preprocessor uses these to override auto-selection when no @mention is present.
            default_model_simple = user_data_for_prefs.get("default_ai_model_simple")
            if default_model_simple:
                user_preferences_dict["default_ai_model_simple"] = default_model_simple
                logger.debug(f"Including default simple model '{default_model_simple}' in AI request for user {user_id}")
            default_model_complex = user_data_for_prefs.get("default_ai_model_complex")
            if default_model_complex:
                user_preferences_dict["default_ai_model_complex"] = default_model_complex
                logger.debug(f"Including default complex model '{default_model_complex}' in AI request for user {user_id}")
            default_app_skill_models = user_data_for_prefs.get("default_app_skill_models")
            if isinstance(default_app_skill_models, dict):
                user_preferences_dict["default_app_skill_models"] = default_app_skill_models
                logger.debug(
                    f"Including {len(default_app_skill_models)} default app skill model(s) "
                    f"in AI request for user {user_id}"
                )
            follow_up_suggestions_enabled = user_data_for_prefs.get("follow_up_suggestions_enabled")
            user_preferences_dict["follow_up_suggestions_enabled"] = (
                True if follow_up_suggestions_enabled is None else bool(follow_up_suggestions_enabled)
            )
            logger.debug(
                f"Including follow_up_suggestions_enabled={user_preferences_dict['follow_up_suggestions_enabled']} "
                f"in AI request for user {user_id}"
            )
            recommendations_enabled = user_data_for_prefs.get("recommendations_enabled")
            user_preferences_dict["recommendations_enabled"] = (
                True if recommendations_enabled is None else bool(recommendations_enabled)
            )
            logger.debug(
                f"Including recommendations_enabled={user_preferences_dict['recommendations_enabled']} "
                f"in AI request for user {user_id}"
            )
            learning_mode_context = build_learning_mode_context(user_data_for_prefs)
            user_preferences_dict["learning_mode"] = learning_mode_context
            if learning_mode_context.get("enabled"):
                logger.info(
                    f"Including Learning Mode context in AI request for user {user_id} "
                    f"(age_group={learning_mode_context.get('age_group')})"
                )
            # Furry Mode preferences are disabled until any furry art is made by human artists.
        else:
            learning_mode_context = {"enabled": False}
        
        # Current clients send explicit Memory context as a turn-level field.
        mentioned_settings_memories_cleartext = payload.get(
            "mentioned_settings_memories_cleartext",
            message_payload_from_client.get("mentioned_settings_memories_cleartext"),
        ) if not is_incognito else None
        if mentioned_settings_memories_cleartext is not None and not isinstance(mentioned_settings_memories_cleartext, dict):
            mentioned_settings_memories_cleartext = None
            logger.warning("mentioned_settings_memories_cleartext is not a dict, ignoring")
        client_capabilities = server_client_capabilities(manager, user_id, device_fingerprint_hash)
        requested_activation = payload.get("explicit_project_activation")
        if requested_activation is not None and (
            not isinstance(requested_activation, dict)
            or not active_project_focus
            or active_project_focus.get("activation_turn_id") != payload.get("turn_id")
            or active_project_focus.get("project_id") != requested_activation.get("project_id")
            or active_project_focus.get("focus_id") != requested_activation.get("focus_id")
        ):
            await manager.send_personal_message(
                {"type": "error", "payload": {
                    "code": "project_focus_admission_unavailable",
                    "turn_id": payload.get("turn_id"),
                    "message": "Project focus changed before this turn started. Reopen the Project and retry.",
                }},
                user_id, device_fingerprint_hash,
            )
            return

        # OPE-265: Pass the current chat title (decrypted by client) to post-processing
        # so the LLM can decide if the title needs updating when the conversation drifts.
        current_chat_title_from_client = message_payload_from_client.get("current_chat_title")
        if current_chat_title_from_client and not isinstance(current_chat_title_from_client, str):
            current_chat_title_from_client = None
        current_chat_summary_from_client = message_payload_from_client.get("current_chat_summary")
        if current_chat_summary_from_client and not isinstance(current_chat_summary_from_client, str):
            current_chat_summary_from_client = None
        if isinstance(current_chat_summary_from_client, str):
            current_chat_summary_from_client = current_chat_summary_from_client[:4000]
        current_chat_summary_v_from_client = _optional_int(message_payload_from_client.get("current_chat_summary_v"))
        current_chat_title_v_from_client = _optional_int(message_payload_from_client.get("current_chat_title_v"))
        current_chat_metadata_v_from_client = _optional_int(message_payload_from_client.get("current_chat_metadata_v"))
        auto_speak_response_from_client = message_payload_from_client.get("auto_speak_response") is True
        assistant_speech_lazy_dispatch = message_payload_from_client.get("assistant_speech_lazy_dispatch") is True
        _mark_recv("api_recv_prefs_read")
        from backend.shared.python_utils.voice_call_admission import admit_voice_call_turn
        voice_delivery = await admit_voice_call_turn(
            cache_service, message=message_payload_from_client, websocket_scope=websocket.scope,
            user_id=user_id, chat_id=chat_id, message_id=message_id,
        )
        voice_mode = voice_delivery.voice_mode
        voice_call_id = voice_delivery.voice_call_id
        voice_turn_id = voice_delivery.voice_turn_id
        if voice_mode:
            auto_speak_response_from_client = True
            assistant_speech_lazy_dispatch = False
        assistant_response_source_revision = _optional_int(
            message_payload_from_client.get("assistant_response_source_revision"),
        ) or 1

        db_parent_id = chat_metadata_from_db.get("parent_id") if chat_metadata_from_db else None
        from backend.shared.python_utils.chat_orchestration_interpretation import reset_streak
        from backend.shared.python_utils.chat_orchestration_safety import record_message_origin
        creator_chat_id_for_ai = None
        turn_origin_is_user = False
        try:
            # Turn origin gates cross-chat writes; only real user input ends the automatic streak.
            turn_origin = await record_message_origin(
                cache_service=cache_service, user_id=user_id, chat_id=chat_id,
                message_id=str(message_payload_from_client.get("message_id")),
                job_id=client_orchestration_job_id(payload, message_payload_from_client),
            )
            turn_origin_is_user = turn_origin["origin"] == "user"
            if turn_origin_is_user:
                await reset_streak(cache_service=cache_service, user_id=user_id, chat_id=chat_id)
            creator_chat_id_for_ai = await classify_chat_message(
                cache_service=cache_service, encryption_service=encryption_service, user_id=user_id,
                chat_id=chat_id, message_id=str(message_payload_from_client.get("message_id")),
                job_id=client_orchestration_job_id(payload, message_payload_from_client),
                creator_chat_id=(chat_metadata_from_db or {}).get("creator_chat_id"),
            )
        except OrchestrationError as orchestration_error:
            # Side effect of a message in a spawned chat; the message itself must still be processed.
            logger.warning(f"Chat orchestration classification failed for chat {chat_id}: {orchestration_error.code}")
        db_budget_limit = chat_metadata_from_db.get("budget_limit") if chat_metadata_from_db else None
        db_budget_spent = chat_metadata_from_db.get("budget_spent", 0) if chat_metadata_from_db else 0

        # A user message starts a fresh ordinary admission, not the saved
        # child's completed delegated job. The worker re-reads canonical
        # ancestry for every delivery; client parent/depth hints are ignored.

        # Routing names belong to the request envelope, like memories metadata.
        # They are candidates only; preprocessing validates Project ownership.
        project_candidates_from_client = payload.get("project_focus_candidates")
        from backend.apps.ai.processing.accepted_plan_context import bounded_accepted_plan_snapshot
        # This snapshot is constructed after fresh server focus authorization.
        # Client-supplied snapshots never grant the ordinary no-context shortcut.
        client_has_context = _client_selection_context_required(payload, active_focus_id_for_ai)
        admission_context = {
            "scope_complete": not client_has_context,
            "active_project_id": (current_project or {}).get("project_id"),
            "active_project_activation_id": (active_project_focus or {}).get("activation_id"),
            "active_focus_id": None,
            "accepted_plan_ref": None,
            "explicit_related_task_ids": [],
            "context_revision": "server-admission-v1",
        }
        ai_request_payload = AskSkillRequestSchema(
            chat_id=chat_id,
            message_id=message_id,
            user_id=user_id, # Pass the actual user_id
            user_id_hash=hashlib.sha256(user_id.encode()).hexdigest(), # Pass the hashed user_id
            message_history=message_history_for_ai,
            current_user_content=content_plain,
            queue_mode="steer" if payload.get("queue_mode") == "steer" else "follow_up",
            chat_has_title=chat_has_title_from_client, # Pass the flag to preprocessing
            current_chat_title=current_chat_title_from_client,  # OPE-265: For post-processing title update evaluation
            current_chat_summary=current_chat_summary_from_client,
            current_chat_summary_v=current_chat_summary_v_from_client,
            current_chat_title_v=current_chat_title_v_from_client,
            current_chat_metadata_v=current_chat_metadata_v_from_client,
            auto_speak_response=auto_speak_response_from_client,
            voice_mode=voice_mode,
            voice_call_id=voice_call_id,
            voice_turn_id=voice_turn_id,
            voice_heard_boundary=message_payload_from_client.get("voice_heard_boundary") if voice_mode else None,
            assistant_speech_lazy_dispatch=auto_speak_response_from_client and assistant_speech_lazy_dispatch,
            assistant_response_source_revision=assistant_response_source_revision,
            is_incognito=is_incognito, # Pass the incognito flag
            mate_id=None, # Let preprocessor determine the mate unless a specific one is tied to the chat
            active_focus_id=active_focus_id_for_ai,
            focus_phase_state=payload.get("focus_phase_state"),
            wellbeing_scores=payload.get("wellbeing_scores"),
            current_project=current_project,
            project_focus_candidates=project_candidates_from_client[:40]
            if isinstance(project_candidates_from_client, list) else [],
            active_project_focus=active_project_focus,
            admission_context=admission_context,
            client_context_pending=bool(client_context_binding_ref),
            client_context_request_id=payload.get("client_context_request_id") if client_context_binding_ref else None,
            client_context_binding_ref=client_context_binding_ref,
            client_context_turn_id=client_context_turn_id if client_context_binding_ref else None,
            accepted_plan_context=bounded_accepted_plan_snapshot(payload.get("accepted_plan_context")) if not is_incognito else None,
            custom_rule_documents=(payload.get("custom_memory_documents", payload.get("custom_rule_documents")) or [])[:24] if isinstance(payload.get("custom_memory_documents", payload.get("custom_rule_documents")), list) and not is_incognito else [],
            memory_catalog=payload.get("memory_catalog") if isinstance(payload.get("memory_catalog"), list) and not is_incognito else [],
            project_focus_catalog=(payload.get("project_focus_catalog") or [])[:20] if isinstance(payload.get("project_focus_catalog"), list) and not is_incognito else [],
            project_focus_documents=(payload.get("project_focus_documents") or [])[:8] if isinstance(payload.get("project_focus_documents"), list) and not is_incognito else [],
            project_context_documents=(payload.get("project_context_documents") or [])[:20] if isinstance(payload.get("project_context_documents"), list) and not is_incognito else [],
            related_task_candidates=(payload.get("related_task_candidates") or [])[:60] if isinstance(payload.get("related_task_candidates"), list) and not is_incognito else [],
            user_preferences=user_preferences_dict,
            learning_mode=learning_mode_context,
            app_settings_memories_metadata=app_settings_memories_metadata_from_client,  # Client-provided metadata (source of truth)
            connected_account_directory=connected_account_directory,
            connected_account_token_refs=connected_account_token_refs,
            mentioned_settings_memories_cleartext=mentioned_settings_memories_cleartext,  # Cleartext for @memory mentions so backend does not re-request
            benchmark_metadata=benchmark_metadata,
            client_type="cli" if payload.get("client_type") == "cli" else None,
            client_capabilities=client_capabilities,
            team_id=team_ai_context.get("team_id"),
            team_id_hash=team_ai_context.get("team_id_hash"),
            team_workspace_type=team_ai_context.get("team_workspace_type"),
            team_object_id_hash=team_ai_context.get("team_object_id_hash"),
            embed_file_path_index=_embed_file_path_index if _embed_file_path_index else None,  # Maps embed_ref (filename) → embed_id UUID for skill resolution
            has_image_upload_embed=_has_image_upload_embed,
            parent_id=db_parent_id,
            creator_chat_id=creator_chat_id_for_ai,
            is_sub_chat=False,
            budget_limit=db_budget_limit,
            budget_spent=db_budget_spent,
            recovery_task_id=(recovery_enqueue_result or {}).get("inference_task_id"),
            recovery_preflight_id=(payload.get("preflight_id") if recovery_enqueue_result else None),
            recovery_turn_id=(payload.get("turn_id") if recovery_enqueue_result else None),
            recovery_public_key=(payload.get("recovery_public_key") if recovery_enqueue_result else None),
            chat_key_version=(payload.get("chat_key_version") if recovery_enqueue_result else None),
        )
        _mark_recv("api_recv_request_built")
        logger.debug(f"Constructed AskSkillRequest with {len(message_history_for_ai)} messages in history")

        # This shared typed/dictation/call boundary follows scope, content
        # commitment, and authenticated call checks on the original request.
        active_task_id = await cache_service.get_active_ai_task(chat_id)
        if recovery_enqueue_result:
            admitted_task_id = recovery_enqueue_result["inference_task_id"]
            # Only the transaction that first enqueued this exact delivery can
            # reserve its independent slot, and it has not reached that step yet.
            freshly_enqueued = (recovery_enqueue_result.get("state") == "ENQUEUED"
                                and recovery_enqueue_result.get("newly_enqueued") is True)
            independent_delivery = (
                not freshly_enqueued and active_task_id != admitted_task_id
                and await independent_reply_is_active(
                    cache_service, user_id=user_id, chat_id=chat_id, task_id=admitted_task_id,
                )
            )
            if (active_task_id == admitted_task_id or recovery_enqueue_result.get("state") == "RUNNING"
                    or independent_delivery):
                # Exact retry of the admitted turn. It cannot become a new
                # follow-up behind its own task or acquire another outbox.
                if independent_delivery and not supports_parallel_chat_turns(websocket):
                    return  # Durable discovery serves this single-stream reconnect.
                await manager.send_personal_message(
                    {"type": "ai_task_initiated", "payload": {
                        "chat_id": chat_id, "user_message_id": message_id,
                        "ai_task_id": admitted_task_id, "task_id": admitted_task_id,
                        **({"independent_reply": True} if independent_delivery else {}),
                        "status": "processing_started",
                    }}, user_id, device_fingerprint_hash,
                )
                return
        active_input = ActiveInput()
        route_active_input = (
            turn_origin_is_user and role == "user" and isinstance(content_plain, str)
            and not is_team_chat and not is_incognito and chat_metadata_from_db is not None
            and fast_projection is None
        )
        paused_work = []
        linked_work = None
        # Browser dictation uses normal text admission. A live call has a
        # separate speech owner and must opt in when that presentation is ready.
        parallel_turns_capable = supports_parallel_chat_turns(websocket) and (not voice_mode or voice_delivery.state_cues)
        stop_reply = None
        if (route_active_input and recovery_enqueue_result and not db_parent_id
                and payload.get("queue_mode") not in {"steer", "follow_up"}
                and parallel_turns_capable
                and explicit_stop_label(content_plain) is not None):
            from backend.core.api.app.routes.handlers.websocket_handlers.natural_chat_stop import resolve_natural_chat_stop

            stop = await resolve_natural_chat_stop(
                request=ai_request_payload, cache=cache_service, directus=directus_service, manager=manager,
                device_hash=device_fingerprint_hash, newly_enqueued=recovery_enqueue_result.get("newly_enqueued") is True,
            )
            if stop.prior_request_pending:
                await manager.send_personal_message(
                    {"type": "error", "payload": {
                        "code": "stop_request_unconfirmed", "message": "I can’t confirm the earlier stop request yet.",
                        "chat_id": chat_id, "message_id": message_id, "retryable": True,
                    }}, user_id, device_fingerprint_hash,
                )
                return
            if stop.reply:
                stop_reply = ai_request_payload.active_input_reply = stop.reply
                active_task_id = await cache_service.get_active_ai_task(chat_id)
        if route_active_input:
            if not stop_reply and payload.get("queue_mode") not in {"steer", "follow_up"} and prior_latest_user_turn != message_id:
                paused_work, linked_work = await asyncio.gather(
                    paused_code_work(cache_service, user_id=user_id, chat_id=chat_id),
                    linked_sub_chat_work(
                        cache_service, user_id=user_id, user_hash=ai_request_payload.user_id_hash, chat_id=chat_id,
                    ),
                )
                waiting = paused_work + ([linked_work] if linked_work else [])
                foreground = []
                if active_task_id and not any(active_task_id in (work.task_id, work.source_task_id)
                                              for work in waiting):
                    foreground = [ActiveWork(
                        task_id=active_task_id, turn_id=prior_latest_user_turn,
                        artifact=await cache_service.get_active_artifact_steer_target(
                            chat_id, active_task_id, user_id,
                        ),
                    )]
                if foreground or waiting:
                    app = websocket.scope.get("app")
                    active_input = await decide_active_chat_input(
                        content=content_plain, message_history=message_history_for_ai,
                        candidates=foreground + waiting, message_id=message_id,
                        heard_boundary=ai_request_payload.voice_heard_boundary,
                        secrets_manager=getattr(getattr(app, "state", None), "secrets_manager", None),
                        include_completed_context=bool(foreground and parallel_turns_capable),
                    )
                # A worker may have armed its checkpoint before it releases
                # foreground. Give this exact handoff a short chance to settle.
                if paused_work and active_input.intent in {"independent", "status", "dependent", "clarify"}:
                    paused_deliveries = {work.source_task_id for work in paused_work}
                    for delay in (0.0, 0.02, 0.04):
                        if active_task_id is None or active_task_id not in paused_deliveries:
                            break
                        await asyncio.sleep(delay)
                        active_task_id = await cache_service.get_active_ai_task(chat_id)
            else:
                paused_work = await paused_code_work(cache_service, user_id=user_id, chat_id=chat_id)

        target = active_input.target
        parked_steer = bool(
            active_input.intent == "steer" and target and target.batch_id and recovery_enqueue_result
            and await cache_service.get_active_artifact_steer_target(chat_id, target.task_id, user_id)
        )
        if parked_steer:
            ai_request_payload.queue_mode = "steer"
            ai_request_payload.active_input_steer_task_id = target.task_id
            ai_request_payload.active_input_steer_batch_id = target.batch_id
        elif active_input.intent == "steer" and target and not target.batch_id:
            # Recheck the live producer and its exact artifact before this
            # queued revision can be marked as a steer.
            if active_task_id == target.task_id and await cache_service.get_active_artifact_steer_target(
                chat_id, target.task_id, user_id,
            ):
                ai_request_payload.queue_mode = "steer"
            # If completion won, ordinary gated dispatch can edit the same
            # committed artifact through this server-selected producer identity.
            ai_request_payload.active_input_steer_task_id = target.task_id
        elif target and target.linked_sub_chat and active_input.intent in {"status", "dependent"}:
            current_linked = await linked_sub_chat_work(
                cache_service, user_id=user_id, user_hash=ai_request_payload.user_id_hash, chat_id=chat_id,
            )
            if current_linked and (current_linked.task_id, current_linked.turn_id) != (target.task_id, target.turn_id):
                current_linked = None
            ai_request_payload.active_input_reply = active_work_reply(active_input.intent, current_linked)
        elif active_input.intent == "clarify" or (
            active_input.intent == "defer" and (paused_work or linked_work) and not active_task_id
        ):
            ai_request_payload.active_input_reply = active_work_reply("clarify")

        stale_legacy_queue = (
            active_task_id is None and not is_incognito
            and await cache_service.has_queued_messages(chat_id)
            and not (paused_work and await cache_service.queue_waits_for_parked_steer(chat_id, user_id))
        )
        fresh_task_claim_id = None
        independent_claim = False
        if (active_task_id and active_input.standalone_answer and recovery_enqueue_result
                and recovery_enqueue_result.get("newly_enqueued") is True
                and isinstance(prior_latest_user_turn, str)
                and not _has_image_upload_embed and not payload.get("encrypted_embeds")
                and parallel_turns_capable):
            ai_request_payload.active_input_parallel_source = active_task_id
            ai_request_payload.active_input_parallel_source_message = prior_latest_user_turn
            try:
                independent_claim = bool(await reserve_independent_reply(cache_service, ai_request_payload))
            except Exception:
                logger.warning("Independent reply reservation unavailable", exc_info=True)
            if independent_claim:
                fresh_task_claim_id = recovery_enqueue_result["inference_task_id"]
            else:
                ai_request_payload.active_input_parallel_source = None
                ai_request_payload.active_input_parallel_source_message = None
        if not parked_steer and not stale_legacy_queue and active_task_id is None:
            candidate_id = (str(uuid.uuid4()) if is_incognito else
                            (recovery_enqueue_result or {}).get("inference_task_id") or hashlib.sha256(
                                f"{user_id}:{chat_id}:{message_id}".encode()
                            ).hexdigest())
            for _claim_attempt in range(2):
                if await cache_service.try_claim_active_ai_task(chat_id, candidate_id):
                    fresh_task_claim_id = candidate_id
                    break
                active_task_id = await cache_service.get_active_ai_task(chat_id)
                if active_task_id:
                    break
            if not fresh_task_claim_id and not active_task_id:
                await manager.send_personal_message(
                    {"type": "error", "payload": {
                        "code": "inference_temporarily_paused",
                        "message": "Chat admission is changing. Please retry shortly.",
                        "chat_id": chat_id, "message_id": message_id, "retryable": True,
                    }}, user_id, device_fingerprint_hash,
                )
                return
        
        if not independent_claim and (parked_steer or active_task_id or stale_legacy_queue):
            # Queue under the current foreground or under a verified parked batch.
            logger.info("Queueing message %s for chat %s behind %s",
                        message_id, chat_id, target.task_id if parked_steer else active_task_id)
            
            # Private references are API-memory only; durable queue metadata holds an opaque handle.
            from backend.shared.python_utils.recent_work_summary_cache import PRIVATE_CONTEXT_FIELDS
            from backend.shared.python_utils.recent_work_summary_client import seal_private_context_payload
            if ai_request_payload.active_input_reply and recovery_enqueue_result:
                await admit_fixed_active_input_reply(cache_service, ai_request_payload)
            queued_payload = ai_request_payload.model_dump()
            if recovery_enqueue_result:
                from backend.core.api.app.routes.handlers.websocket_handlers.chat_turn_preflight_handler import build_inference_commitment
                committed_request = inference_request if inference_request is not None else _recovery_inference_request(
                    payload, manager, user_id, device_fingerprint_hash,
                )
                queued_payload["recovery_inference_request"] = committed_request
                queued_payload["recovery_inference_commitment"] = build_inference_commitment(committed_request)
                queued_payload["recovery_outbox_id"] = recovery_enqueue_result["outbox_id"]
            try:
                queued_payload = await seal_private_context_payload(queued_payload, request_id=message_id, ensure_turn_binding=True)
            except RuntimeError:
                logger.warning("Transient private context unavailable for queued turn; omitting optional references.")
                queued_payload = {key: value for key, value in queued_payload.items() if key not in PRIVATE_CONTEXT_FIELDS}
            # Queue the message data for later processing
            queued_success = await cache_service.queue_message(
                chat_id=chat_id,
                message_data=queued_payload,
                expected_active_task_id=None if parked_steer else active_task_id,
                **({"expected_paused_turn_id": target.turn_id} if parked_steer else {}),
            )
            if parked_steer and not queued_success:
                # The checkpoint may have completed while we prepared the
                # exact queued request. A different run cannot consume it.
                parked_steer = False
                ai_request_payload.queue_mode = "follow_up"
                ai_request_payload.active_input_steer_batch_id = None
                queued_payload.update(queue_mode="follow_up", active_input_steer_batch_id=None)
                active_task_id = await cache_service.get_active_ai_task(chat_id)
                if active_task_id:
                    queued_success = await cache_service.queue_message(
                        chat_id=chat_id, message_data=queued_payload,
                        expected_active_task_id=active_task_id,
                    )
            if not queued_success and active_task_id:
                current_active_id = await cache_service.get_active_ai_task(chat_id)
                if current_active_id and current_active_id != active_task_id:
                    # A new foreground is never the inferred steer target.
                    if ai_request_payload.active_input_steer_task_id:
                        ai_request_payload.queue_mode = "follow_up"
                        queued_payload["queue_mode"] = "follow_up"
                    queued_success = await cache_service.queue_message(
                        chat_id=chat_id, message_data=queued_payload,
                        expected_active_task_id=current_active_id,
                    )
                    if queued_success:
                        active_task_id = current_active_id
                elif current_active_id is None and (
                    not await cache_service.has_queued_messages(chat_id)
                    or (paused_work and await cache_service.queue_waits_for_parked_steer(chat_id, user_id))
                ):
                    # The previous run completed between observation and append.
                    # This user turn owns a fresh admission instead of an orphaned queue row.
                    active_task_id = None
                    stale_legacy_queue = False
            
            if queued_success and role == "user":
                from backend.apps.ai.tasks.async_skill_continuation import (
                    ASYNC_SKILL_CONTINUATION_TTL_SECONDS as _QUEUED_TURN_TTL,
                    async_skill_latest_user_turn_key as _latest_turn_key,
                )
                from backend.shared.python_utils.queued_turn_marker import (
                QUEUED_TURN_PENDING,
                queued_turn_pending_key,
            )
                if await cache_service.get(_latest_turn_key(user_id, chat_id)) == message_id:
                    if prior_latest_user_turn:
                        await cache_service.set(
                            _latest_turn_key(user_id, chat_id), prior_latest_user_turn,
                            ttl=_QUEUED_TURN_TTL,
                        )
                    else:
                        await cache_service.delete(_latest_turn_key(user_id, chat_id))
                await cache_service.set(
                    queued_turn_pending_key(user_id, chat_id, message_id), QUEUED_TURN_PENDING,
                    ttl=_QUEUED_TURN_TTL,
                )
            if queued_success:
                durable_pending = True
                if not is_incognito:
                    pending_status = None
                    for retry in range(8):
                        pending_status = await directus_service.chat.mark_queued_message_pending(
                            chat_id, user_id, message_id, ai_request_payload.queue_revision,
                            ai_request_payload.queue_mode,
                            hashed_team_id=team_ai_context.get("team_id_hash"),
                            recovery_preflight_id=(payload.get("preflight_id")
                                                   if recovery_enqueue_result else None),
                            recovery_task_id=(recovery_enqueue_result or {}).get("inference_task_id"),
                        )
                        if pending_status.get("status") in ("queued", "already_queued", "already_started"):
                            break
                        if pending_status.get("status") not in ("not_persisted", "error"):
                            break
                        await asyncio.sleep(min(0.25 * (retry + 1), 1.0))
                    if pending_status.get("status") not in ("queued", "already_queued", "already_started"):
                        durable_pending = False
                        logger.warning("Initial durable queue marker unavailable for message %s: %s",
                                       message_id, pending_status.get("status"))
                        if pending_status.get("status") != "not_persisted":
                            paused = await directus_service.chat.mark_queued_message_paused(
                                chat_id, user_id, message_id, ai_request_payload.queue_revision,
                                "queued_status_unavailable",
                                hashed_team_id=team_ai_context.get("team_id_hash"),
                                queue_mode=ai_request_payload.queue_mode,
                            )
                            if paused.get("status") not in ("paused", "already_paused"):
                                logger.warning("Queued status pause unavailable for %s: %s",
                                               message_id, paused.get("status"))
                    elif pending_status.get("messages_v") is not None:
                        await cache_service.mark_sync_message_queued(
                            user_id, chat_id, message_id, ai_request_payload.queue_revision,
                            ai_request_payload.queue_mode, pending_status["messages_v"],
                        )
                if durable_pending:
                    queued_notice = {
                        "chat_id": chat_id,
                        "user_message_id": message_id,
                        "active_task_id": target.task_id if parked_steer else active_task_id,
                        "task_id": target.task_id if parked_steer else active_task_id,
                        "queue_mode": ai_request_payload.queue_mode,
                        "queue_revision": ai_request_payload.queue_revision,
                        "message": "Message queued",
                    }
                    # Marking the row queued advances the chat's messages_v; clients
                    # send it as the expected version of their next queued follow-up.
                    queued_messages_v = (pending_status or {}).get("messages_v") if not is_incognito else None
                    if isinstance(queued_messages_v, int) and not isinstance(queued_messages_v, bool):
                        queued_notice["messages_v"] = queued_messages_v
                    await manager.send_personal_message(
                        {"type": "message_queued", "payload": queued_notice},
                        user_id, device_fingerprint_hash,
                    )
                    if not is_incognito:
                        await manager.broadcast_to_user(
                            message={"type": "queued_message_status", "payload": queued_notice},
                            user_id=user_id, exclude_device_hash=None,
                        )
                else:
                    await manager.send_personal_message(
                        {"type": "queued_handoff_paused", "payload": {
                            "chat_id": chat_id, "message_id": message_id,
                            "reason_code": "queued_status_unavailable",
                            "retryable": False,
                        }}, user_id, device_fingerprint_hash,
                    )
                logger.info("Message %s queued for chat %s behind task %s (durable=%s)",
                            message_id, chat_id, active_task_id, durable_pending)
                try:
                    if not is_incognito and not parked_steer:
                        from backend.apps.ai.tasks.ask_skill_task import resume_legacy_queued_handoff
                        resumed_task_id = await resume_legacy_queued_handoff(
                            cache_service=cache_service,
                            directus_service=directus_service,
                            chat_id=chat_id,
                            actor_user_id=user_id,
                            hashed_team_id=team_ai_context.get("team_id_hash"),
                        )
                        if stale_legacy_queue and resumed_task_id is None:
                            raise RuntimeError("Queued legacy backlog has no recoverable completion")
                except Exception:
                    logger.error(
                        "Queued legacy handoff remains paused for chat %s", chat_id,
                        exc_info=True,
                    )
                    await manager.send_personal_message(
                        {
                            "type": "queued_handoff_paused",
                            "payload": {
                                "chat_id": chat_id,
                                "message_id": message_id,
                                "reason_code": "queued_handoff_unavailable",
                                "retryable": True,
                            },
                        },
                        user_id,
                        device_fingerprint_hash,
                    )
                    # Existing web and CLI clients handle scoped error frames;
                    # the telemetry event above alone would leave them waiting.
                    await manager.send_personal_message(
                        {
                            "type": "error",
                            "payload": {
                                "code": "ai_dispatch_failed",
                                "message": "Queued message saved, but AI has not started. Please retry.",
                                "chat_id": chat_id,
                                "message_id": message_id,
                                "user_message_id": message_id,
                                "retryable": True,
                            },
                        },
                        user_id,
                        device_fingerprint_hash,
                    )
            elif active_task_id or stale_legacy_queue:
                logger.error(f"Failed to queue message {message_id} for chat {chat_id}")
                await manager.send_personal_message(
                    {"type": "error", "payload": {"message": "Failed to queue message. Please try again."}},
                    user_id, device_fingerprint_hash
                )
            if queued_success or active_task_id or stale_legacy_queue:
                return  # Queue admission or explicit retry; never start a parallel AI task.
        
        # No active task - proceed with normal processing
        if fresh_task_claim_id is None:
            candidate_id = (str(uuid.uuid4()) if is_incognito else
                            (recovery_enqueue_result or {}).get("inference_task_id") or hashlib.sha256(
                                f"{user_id}:{chat_id}:{message_id}".encode()
                            ).hexdigest())
            if not await cache_service.try_claim_active_ai_task(chat_id, candidate_id):
                await manager.send_personal_message(
                    {"type": "error", "payload": {
                        "code": "inference_temporarily_paused",
                        "message": "Chat admission is changing. Please retry shortly.",
                        "chat_id": chat_id, "message_id": message_id, "retryable": True,
                    }}, user_id, device_fingerprint_hash,
                )
                return
            fresh_task_claim_id = candidate_id
        if is_incognito:
            ai_request_payload.volatile_dispatch_task_id = fresh_task_claim_id
        _mark_recv("api_recv_queue_checked")
        if not is_incognito and protocol_epoch == 0:
            legacy_task_identity = hashlib.sha256(
                f"{user_id}:{chat_id}:{message_id}".encode()
            ).hexdigest()
            try:
                admission = await cutover_controller.admit_legacy_inference(
                    legacy_task_identity,
                    actor_user_id=user_id,
                    hashed_user_id=hashlib.sha256(user_id.encode()).hexdigest(),
                    chat_id=chat_id,
                    first_message_id=message_id,
                    hashed_team_id=team_ai_context.get("team_id_hash"),
                )
                if admission.get("idempotent"):
                    logger.info(
                        "Exact legacy retry will be checked against the immutable broker binding"
                    )
                ai_request_payload.legacy_cutover_task_id = legacy_task_identity
            except ChatRecoveryProtocolError as exc:
                if fresh_task_claim_id:
                    await _settle_failed_first_claim(
                        cache_service=cache_service, directus_service=directus_service,
                        manager=manager, chat_id=chat_id, task_id=fresh_task_claim_id,
                        device_fingerprint_hash=device_fingerprint_hash,
                        known_not_dispatched=True,
                    )
                error_code = (
                    "client_update_required"
                    if exc.code == "client_update_required"
                    else "inference_temporarily_paused"
                )
                await manager.send_personal_message(
                    {
                        "type": "error",
                        "payload": {
                            "code": error_code,
                            "message": (
                                ChatRecoveryCutoverController.UPDATE_REQUIRED_MESSAGE
                                if error_code == "client_update_required"
                                else "Saved-chat sending is temporarily paused. Please retry shortly."
                            ),
                        },
                    },
                    user_id,
                    device_fingerprint_hash,
                )
                return

        # 5. Dispatch the AI ask skill in-process via the SkillRegistry (OPE-342).
        # AskSkill validates the AskSkillRequest, enqueues a Celery task on the
        # app_ai queue, and returns {task_id, ...} immediately. The api process
        # is the producer; app-ai-worker is the consumer.
        ai_task_id = None
        from backend.core.api.app.services.skill_registry import get_global_registry

        ai_call_start = time.time()
        broker_invoked = False
        try:
            if voice_mode:
                # The call may end during durable admission/context preparation.
                await admit_voice_call_turn(
                    cache_service, message=message_payload_from_client, websocket_scope=websocket.scope,
                    user_id=user_id, chat_id=chat_id, message_id=message_id,
                )
            if role == "user" and not independent_claim:
                if route_active_input:
                    # Re-read after acquiring foreground. A checkpoint can have
                    # been armed while the decision or history lookup ran.
                    paused_work = await paused_code_work(
                        cache_service, user_id=user_id, chat_id=chat_id, include_artifacts=False,
                    )
                    current_pause = None
                    for work in paused_work:
                        if await preserve_active_work(
                            cache_service, user_id=user_id, chat_id=chat_id, work=work,
                        ):
                            if target and target.batch_id == work.batch_id and target.turn_id == work.turn_id:
                                current_pause = work
                    if target and target.batch_id:
                        if active_input.intent in {"status", "dependent"}:
                            ai_request_payload.active_input_reply = active_work_reply(active_input.intent, current_pause)
                        elif active_input.intent == "steer":
                            if current_pause:
                                ai_request_payload.active_input_steer_task_id = None
                                ai_request_payload.active_input_reply = active_work_reply("steer_unavailable")
                            else:
                                ai_request_payload.active_input_steer_task_id = target.task_id
                await cache_service.set(
                    async_skill_latest_user_turn_key(user_id, chat_id), message_id,
                    ttl=ASYNC_SKILL_CONTINUATION_TTL_SECONDS,
                )
            if role == "user" and latest_turn_deferred:
                await cache_service.delete(queued_turn_pending_key(user_id, chat_id, message_id))
            _mark_recv("api_recv_admission_done")
            request_payload = ai_request_payload.model_dump()
            logger.debug(f"Dispatching ai.ask in-process for chat {chat_id}, message {message_id}")
            if recovery_enqueue_result:
                if ai_request_payload.active_input_reply:
                    await admit_fixed_active_input_reply(cache_service, ai_request_payload)
                release = await directus_service.chat.release_inference_outbox(
                    payload["preflight_id"], recovery_enqueue_result["inference_task_id"],
                    recovery_enqueue_result["outbox_id"], user_id,
                )
                if release.get("status") not in ("released", "already_released"):
                    raise RuntimeError("Durable inference outbox is unavailable")

            if is_team_chat or is_incognito:
                from backend.shared.python_utils.ai_task_cancellation import record_cancellation_scope

                session_nonce = manager.get_volatile_session_nonce(
                    user_id, device_fingerprint_hash,
                ) if is_incognito else None
                if session_nonce or not is_incognito:
                    await record_cancellation_scope(
                        cache_service, chat_id=chat_id, task_id=fresh_task_claim_id,
                        user_id=user_id, team_id=team_id, session_nonce=session_nonce,
                    )
            if is_incognito:
                from backend.shared.python_utils.volatile_embed_authority import (
                    AuthenticatedVolatileAI, active_authenticated_volatile_ai,
                )
                from backend.shared.python_utils.chat_recovery_context import RequiredRecoveryOutputError
                if not session_nonce:
                    raise RequiredRecoveryOutputError("Incognito live session is unavailable")
                volatile_token = active_authenticated_volatile_ai.set(AuthenticatedVolatileAI(
                    owner_id=user_id,
                    owner_hash=hashlib.sha256(user_id.encode()).hexdigest(),
                    mode="incognito", chat_id=chat_id, message_id=message_id,
                    session_nonce=session_nonce,
                    hashed_team_id=team_ai_context.get("team_id_hash"),
                ))
                try:
                    broker_invoked = True
                    response_data = await get_global_registry().dispatch_skill(
                        "ai", "ask", request_payload,
                    )
                finally:
                    active_authenticated_volatile_ai.reset(volatile_token)
            else:
                from backend.apps.ai.tasks.warm_project_turn import bind_released_warm_project_turn
                from backend.shared.python_utils.active_input_authority import authorize_active_input_dispatch

                released_outbox = recovery_enqueue_result or {}
                with (
                    authorize_active_input_dispatch(user_id, chat_id, message_id),
                    bind_released_warm_project_turn(
                        released_outbox.get("inference_task_id"),
                        released_outbox.get("outbox_id"),
                        ai_request_payload.recovery_turn_id,
                        cache_service,
                    ),
                ):
                    broker_invoked = True
                    _mark_recv("api_recv_pre_dispatch")
                    response_data = await get_global_registry().dispatch_skill(
                        "ai", "ask", request_payload,
                    )
            ai_task_id = response_data.get("task_id") if isinstance(response_data, dict) else None
            ai_call_time = time.time() - ai_call_start
            logger.info(
                f"[PERF] In-process ai.ask dispatch took {ai_call_time:.3f}s, "
                f"Task ID: {ai_task_id} for user_id={user_id}, chat_id={chat_id}, message_id={message_id}"
            )

            if ai_task_id:
                if fresh_task_claim_id and ai_task_id != fresh_task_claim_id:
                    raise RuntimeError("AI dispatcher returned a task ID that differs from the chat claim")
                if response_data.get("status") == "already_dispatched":
                    if (is_incognito or recovery_enqueue_result
                            or ai_request_payload.legacy_cutover_task_id != ai_task_id):
                        raise RuntimeError("Existing dispatch does not match the admitted legacy turn")
                    await _reconcile_existing_legacy_turn(
                        cache_service=cache_service, directus_service=directus_service,
                        manager=manager, user_id=user_id,
                        device_fingerprint_hash=device_fingerprint_hash,
                        chat_id=chat_id, task_id=ai_task_id,
                    )
                    return
                if recovery_enqueue_result:
                    expected_task_id = recovery_enqueue_result["inference_task_id"]
                    if ai_task_id != expected_task_id:
                        raise RuntimeError("AI dispatcher returned a task ID that differs from durable preflight")
                    await ChatRecoveryService(directus_service).execute(
                        "mark_outbox_dispatched",
                        {
                            "protocol_version": 1,
                            "outbox_id": recovery_enqueue_result["outbox_id"],
                            "inference_task_id": expected_task_id,
                        },
                    )
                if not fresh_task_claim_id:
                    await cache_service.set_active_ai_task(chat_id, ai_task_id)
                await manager.send_personal_message(
                    message={
                        "type": "ai_task_initiated",
                        "payload": {
                            "chat_id": chat_id,
                            "user_message_id": message_id,
                            "ai_task_id": ai_task_id,
                            **({"task_id": ai_task_id, "independent_reply": True} if independent_claim else {}),
                            "status": "processing_started"
                        }
                    },
                    user_id=user_id,
                    device_fingerprint_hash=device_fingerprint_hash
                )
                if is_team_chat:
                    active_member_hashes = await team_chat_relay_recipient_hashes(
                        directus_service, str(chat_id), str(team_id),
                        await directus_service.team.list_active_member_hashes(str(team_id)),
                    )
                    await broadcast_team_event(
                        manager=manager,
                        active_member_user_ids=(),
                        event_name="team_ai_processing",
                        payload={
                            "team_id": team_id,
                            "chat_id": chat_id,
                            "message_id": message_id,
                            "ai_task_id": ai_task_id,
                            "status": "processing_started",
                        },
                        cache_service=cache_service,
                        active_member_hashes=active_member_hashes,
                    )
                    logger.info(
                        "Team AI dispatch correlation %s",
                        team_correlation_fields(
                            team_id=str(team_id), chat_id=chat_id,
                            message_id=message_id, task_id=ai_task_id,
                        ),
                    )
                logger.debug(f"Sent 'ai_task_initiated' ack to client for task {ai_task_id}")
                dispatched_task_id = ai_task_id
            else:
                raise RuntimeError(f"AI dispatcher returned no task_id. Response: {response_data}")

        except Exception as e_ai_task:
            if independent_claim and not broker_invoked:
                await release_independent_reply(
                    cache_service, user_id=user_id, chat_id=chat_id, task_id=fresh_task_claim_id,
                )
            elif fresh_task_claim_id and not independent_claim:
                await _settle_failed_first_claim(
                    cache_service=cache_service, directus_service=directus_service,
                    manager=manager, chat_id=chat_id, task_id=fresh_task_claim_id,
                    device_fingerprint_hash=device_fingerprint_hash,
                    known_not_dispatched=not broker_invoked,
                )
            logger.error(f"Failed to dispatch ai.ask for chat {chat_id}: {e_ai_task}", exc_info=True)
            immutable_binding_rejected = (
                getattr(e_ai_task, "status_code", None) == 409
            )
            expected_recovery_task_id = (recovery_enqueue_result or {}).get("inference_task_id")
            if (recovery_enqueue_result and ai_task_id != expected_recovery_task_id
                    and not (independent_claim and broker_invoked)):
                try:
                    await ChatRecoveryService(directus_service).execute(
                        "mark_inference_failed",
                        {
                            "protocol_version": 1,
                            "inference_task_id": expected_recovery_task_id,
                            "failure_category": "dispatch_failed",
                        },
                    )
                except Exception as recovery_failure_error:
                    logger.error(
                        "Failed to mark undispatched recovery inference failed for chat %s, message %s",
                        chat_id,
                        message_id,
                        exc_info=recovery_failure_error,
                    )
            try:
                await manager.send_personal_message(
                    {
                        "type": "error",
                        "payload": {
                            "code": (
                                "inference_temporarily_paused"
                                if immutable_binding_rejected else "ai_dispatch_failed"
                            ),
                            "message": (
                                "This turn is already processing or its request changed. Wait for the earlier result."
                                if immutable_binding_rejected
                                else "Message saved, but AI did not start. Please retry."
                            ),
                            "chat_id": chat_id,
                            "message_id": message_id,
                            "user_message_id": message_id,
                            "turn_id": payload.get("turn_id"),
                            "retryable": not immutable_binding_rejected,
                        },
                    },
                    user_id, device_fingerprint_hash
                )
            except Exception as e_send_err:
                logger.error(f"Failed to send error to client after AI task dispatch failure: {e_send_err}")
            await notify_chat_failure(f"{chat_id}:{message_id}", stage="dispatch")
        # A broker exception can occur after acceptance. Keep the immutable
        # admission for an exact retry; the worker's one-shot claim prevents
        # a second provider call.
        # --- END AI SKILL INVOCATION ---
        
        handler_total_time = time.time() - handler_start_time
        logger.info(f"[PERF] Message handler completed in {handler_total_time:.3f}s for user_id={user_id}, chat_id={chat_id}, message_id={message_id}")

        # Mark OTel span as successful
        if _otel_span is not None:
            try:
                _otel_span.set_attribute("ws.result_status", "ok")
            except Exception:
                pass
        return dispatched_task_id

    except Exception as e: # This is the outer try-except for the whole handler
        handler_total_time = time.time() - handler_start_time
        logger.error(f"[PERF] Message handler failed after {handler_total_time:.3f}s for user_id={user_id}, chat_id={payload.get('chat_id') if payload else 'unknown'}: {e}", exc_info=True)
        logger.error(f"Error in handle_message_received (new message) from {user_id}/{device_fingerprint_hash}: {e}", exc_info=True)

        # Mark OTel span as error via ws_span_helper
        if _otel_span is not None:
            try:
                from backend.shared.python_utils.tracing.ws_span_helper import end_ws_handler_span as _end_span
                _end_span(_otel_span, _otel_token, error=e)
                _otel_span, _otel_token = None, None  # Prevent double-end in finally
            except Exception:
                pass

        try:
            await manager.send_personal_message(
                {"type": "error", "payload": {"message": "Error processing your message on the server."}},
                user_id,
                device_fingerprint_hash
            )
        except Exception as e_send:
            logger.error(f"Failed to send error to {user_id}/{device_fingerprint_hash} after main error: {e_send}")
        failure_identity = f"{payload.get('chat_id')}:{payload.get('message_id')}" if isinstance(payload, dict) and payload.get("message_id") else ""
        await notify_chat_failure(failure_identity, stage="dispatch", category="unexpected_error")
    finally:
        for unused_read in (preference_read_task, focus_read_task):
            if unused_read is not None:
                if not unused_read.done():
                    unused_read.cancel()
                await asyncio.gather(unused_read, return_exceptions=True)
        # End the OTel span and detach context via ws_span_helper
        if _otel_span is not None:
            try:
                from backend.shared.python_utils.tracing.ws_span_helper import end_ws_handler_span as _end_span
                _end_span(_otel_span, _otel_token)
            except Exception:
                pass
