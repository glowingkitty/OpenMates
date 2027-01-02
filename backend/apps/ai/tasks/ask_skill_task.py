# backend/apps/ai/tasks/ask_skill_task.py
# Celery task for the AI App's "ask" skill.
#
# IMPORTANT CONTEXT:
# The tasks defined in this file are executed by the 'task-worker' Docker service.
# This worker service has the broader 'backend' codebase (including 'backend/core'
# and 'backend/apps') mounted, allowing it to import modules like
# 'backend.core.api.app.tasks.celery_config'.
# The 'celery_app' imported here is the central Celery application instance
# that the 'task-worker' is configured to use. This is how tasks defined here
# are registered with and executed by that worker.

from backend.shared.python_utils.chat_metadata_recovery import persist_generated_metadata, title_belongs_to_person
from backend.shared.python_utils.recent_work_summary_client import write_response_summary_completion
from backend.shared.python_utils.chat_failure_notifications import (
    EXPECTED_REJECTIONS,
    failure_stage,
    notify_chat_failure,
    notify_chat_failure_sync,
    terminal_class as classify_terminal_result,
)
from backend.shared.providers.e2b_project_sandbox import project_daemon_connection_scope
from backend.shared.python_utils.team_log_correlation import team_correlation_fields
from backend.shared.python_utils.ai_task_cancellation import cancellation_intent_key
from backend.shared.python_utils.independent_chat_reply import (
    completed_context_before_source, is_independent_reply, release_independent_reply, verify_independent_reply,
)

import logging
import asyncio
import time
import os
import uuid
import hashlib
import hmac
import json
from enum import Enum
from pathlib import Path
from contextlib import asynccontextmanager
from contextvars import ContextVar
from functools import wraps
from typing import TYPE_CHECKING, Dict, Any, List, Optional
from pydantic import ValidationError
from celery.exceptions import Ignore, SoftTimeLimitExceeded
from celery.states import REVOKED as TASK_STATE_REVOKED # Module-level import

# Import Celery app instance
from backend.core.api.app.tasks import celery_config

# Import services to be instantiated directly in the task
from backend.core.api.app.services.cache import CacheService
from backend.core.api.app.services.directus import DirectusService # Assuming this is the correct path
from backend.core.api.app.services.skill_registry import build_skill_registry
from backend.core.api.app.services.chat_recovery_cutover import (
    legacy_completion_requires_persistence as completion_requires_persistence,
)
from backend.core.api.app.services.chat_recovery_service import ChatRecoveryProtocolError, ChatRecoveryService
from backend.shared.python_utils.chat_recovery_context import (
    RecoveryOutputContext, RequiredRecoveryOutputError, active_recovery_output_context,
)
from backend.core.api.app.services.sub_chat_orchestration_service import SubChatOrchestrationService
from backend.apps.ai.sub_chat_orchestration import (
    clear_sub_chat_wait,
    load_sub_chat_wait,
    sub_chat_pending_key,
    sub_chat_wait_child_ids,
)
from backend.core.api.app.services.user_task_queue_service import UserTaskQueueService
from backend.core.api.app.utils.encryption import EncryptionService
from backend.core.api.app.utils.secrets_manager import SecretsManager
from backend.core.api.app.utils.log_sanitization import sanitize_request_data_for_logging

from backend.apps.ai.skills.ask_skill import AskSkillRequest
from backend.shared.python_schemas.app_metadata_schemas import AppYAML
from backend.apps.ai.skills.ask_skill import AskSkillDefaultConfig

if TYPE_CHECKING:
    from backend.apps.ai.tasks.warm_project_turn import WarmBrokerFallbackClaim, WarmProjectClaim

from backend.apps.ai.utils.instruction_loader import load_validated_base_instructions
from backend.apps.ai.utils.user_task_turn_finalization import finalize_user_task_turn
from backend.apps.ai.utils.mate_utils import load_mates_config, MateConfig
from backend.apps.ai.utils.model_selector import DEFAULT_FALLBACK_MODEL
from backend.apps.ai.processing.preprocessor import handle_preprocessing, PreprocessingResult, _resolve_explicit_mate
from backend.apps.ai.processing.summary_billing import (
    SummaryBillingAmbiguousError,
    SummaryBillingDuplicateError,
    SummaryBillingError,
    SummaryBillingLimitError,
    SummaryBillingOperation,
    SummaryBillingUnsupportedFallbackError,
    selected_main_cache_tariff_active,
)
from backend.apps.ai.processing.focus_phase_history import filter_focus_phase_history
from backend.apps.ai.processing.artifact_ledger import (
    build_historical_artifact_context,
    enrich_historical_image_aliases,
    load_and_merge_artifact_ledger,
    recover_inline_upload_artifacts,
)
from backend.apps.ai.processing.postprocessing_workflow_context import fetch_user_workflow_metadata
from backend.apps.ai.processing.postprocessing_recommendations import exclude_written_recommendations, recommendations_skip_reason
from backend.apps.ai.processing.rule_context import request_personal_catalog
from backend.apps.ai.processing.postprocessor import (
    handle_postprocessing,
    PostProcessingResult,
    extract_available_skills,
)
from backend.shared.python_utils.learning_mode import (
    filter_learning_mode_suggestions,
    is_collaborative_build_enabled,
    is_learning_mode_enabled,
    learning_mode_context_from_preferences,
)
from backend.shared.python_utils.tracing.ai_observability import (
    AICompletionTiming,
    AI_QUEUE_ENQUEUED_AT_HEADER,
    ai_phase_span,
    record_ai_completion_timing,
    record_ai_queue_span,
)
from backend.apps.ai.assistant_speech.voice_status import chat_has_no_mate_yet
from .stream_consumer import (
    _consume_main_processing_stream, _persist_sealed_typed_output, publish_chat_start_voice_confirmation,
    publish_instant_voice_acknowledgement,
)

# Import override parser for @ mentioning syntax (e.g., @ai-model:claude-opus-4-5)
from backend.core.api.app.utils.override_parser import (
    UserOverrides, last_user_override_cleaning, parse_history_overrides, parse_overrides,
)

# Import embed service for cleanup on task failure
from backend.core.api.app.services.embed_service import EmbedService

# Import chat compressor for long chat history summarization
# Architecture context: See docs/architecture/chat-compression.md
from backend.apps.ai.processing.chat_compressor import (
    should_compress,
    compress_chat_history,
    get_admin_compression_threshold,
    COMPRESSION_SUMMARY_CATEGORY,
    model_compression_threshold,
)
from backend.shared.python_utils.saved_chat_turn_authority import (
    SavedChatDeleted, admission_chat_id, admission_message_id, prepare_saved_chat_turn,
)
from backend.core.api.app.schemas.chat import AIHistoryMessage, MessageInCache


from backend.core.api.app.utils.chat_id import is_valid_uuid
from backend.apps.ai.tasks.typing_chat_key import begin_typing_chat_key, typing_chat_key

logger = logging.getLogger(__name__)


def _required_recovery_output_context(request_data: AskSkillRequest) -> RecoveryOutputContext | None:
    """Keep the admitted output identity check at the worker's earliest authority gate."""
    recovery_inference_id = request_data.resolved_recovery_inference_task_id()
    if not recovery_inference_id:
        return None
    if not all((request_data.recovery_preflight_id, request_data.recovery_turn_id,
                request_data.recovery_public_key, request_data.chat_key_version)):
        raise RequiredRecoveryOutputError("Admitted task lacks sealed output recovery identity")
    return RecoveryOutputContext(
        owner_id=request_data.user_id,
        owner_hash=request_data.user_id_hash,
        root_chat_id=admission_chat_id(request_data),
        target_chat_id=request_data.chat_id,
        turn_id=request_data.recovery_turn_id,
        preflight_id=request_data.recovery_preflight_id,
        inference_task_id=recovery_inference_id,
        public_key=request_data.recovery_public_key,
        key_version=request_data.chat_key_version,
    )


class _FailureHandoffOutcome(Enum):
    OWNED_MARKER_CLEARED = "owned_marker_cleared"


def _log_team_ai_pipeline_stage(request_data: AskSkillRequest, task_id: str, stage: str, status: str) -> None:
    if request_data.team_id:
        logger.info(
            "Team AI pipeline correlation %s stage=%s status=%s",
            team_correlation_fields(
                team_id=request_data.team_id, chat_id=request_data.chat_id,
                message_id=request_data.message_id, task_id=task_id,
            ),
            stage, status,
        )


async def _publish_project_authoring_availability(request_data: AskSkillRequest, task_id: str,
                                                  cache_service: Any, directus_service: Any) -> bool:
    """Permit one recommendation assessment for a completed response; never author."""
    from backend.core.api.app.services.project_recommendation_service import (
        ProjectRecommendationService, RECOMMENDATION_TTL,
    )
    from backend.core.api.app.services.project_write_authorization_service import ProjectWriteAuthorizationService
    if any(getattr(request_data, flag, False) for flag in ("is_external", "is_incognito", "is_anonymous")):
        return False
    project = getattr(request_data, "active_project_focus", None) or {}
    project_id = project.get("project_id") or project.get("id")
    from backend.shared.python_utils.recent_work_summary_client import authoritative_context_turn_id
    from backend.apps.ai.tasks.async_skill_continuation import async_skill_latest_user_turn_key
    message_id = authoritative_context_turn_id(request_data)
    latest_turn_key = async_skill_latest_user_turn_key(request_data.user_id, request_data.chat_id)
    if not project_id or not message_id:
        return False
    try:
        authorization = ProjectWriteAuthorizationService(directus_service, cache_service)
        binding = await cache_service.get(authorization._focus_key(request_data.user_id, request_data.chat_id))
        if (not isinstance(binding, dict) or binding.get("project_id") != project_id
                or binding.get("team_id") != request_data.team_id):
            return False
        await authorization._require_chat_access(request_data.user_id, request_data.chat_id, request_data.team_id)
        await authorization._require_project_access(request_data.user_id, project_id, request_data.team_id, write=False)
        if await cache_service.get(latest_turn_key) != message_id:
            return False
        stored = await cache_service.set(
            ProjectRecommendationService.response_key(request_data.user_id, request_data.chat_id, message_id),
            {"project_id": project_id, "team_id": request_data.team_id}, ttl=RECOMMENDATION_TTL,
        )
        if not stored or await cache_service.get(latest_turn_key) != message_id:
            return False
        await cache_service.publish_event(f"user_cache_events:{request_data.user_id}", {
            "event_type": "project_authoring_available", "payload": {
                "chat_id": request_data.chat_id, "project_id": project_id,
                "user_message_id": message_id, "assistant_message_id": getattr(request_data, "continuation_message_id", None) or task_id,
            },
        })
        return True
    except Exception:
        return False


def _validated_queued_messages(request_data: AskSkillRequest, lease: dict) -> tuple[list[str], list[str]]:
    """Reject a mixed or malformed leased batch instead of silently dropping members."""
    messages = lease.get("messages")
    raw_messages = lease.get("raw_messages")
    if (not isinstance(messages, list) or not isinstance(raw_messages, list)
            or not 1 <= len(messages) <= 20 or len(messages) != len(raw_messages)):
        raise RequiredRecoveryOutputError("Queued batch has invalid member count")
    scope_fields = (
        "chat_id", "user_id", "user_id_hash", "is_incognito", "is_external",
        "is_anonymous", "team_id", "team_id_hash", "team_workspace_type",
        "team_object_id_hash",
    )
    ids: list[str] = []
    contents: list[str] = []
    for member in messages:
        if not isinstance(member, dict):
            raise RequiredRecoveryOutputError("Queued batch contains a malformed member")
        if any(member.get(field) != getattr(request_data, field, None) for field in scope_fields):
            raise RequiredRecoveryOutputError("Queued batch owner, chat, Team or mode mismatch")
        if member.get("recovery_task_id") or member.get("recovery_preflight_id"):
            raise RequiredRecoveryOutputError("Durable recovery turn cannot enter legacy queue")
        message_id = member.get("message_id")
        history = member.get("message_history")
        if (not isinstance(message_id, str) or not 1 <= len(message_id) <= 255
                or message_id in ids or not isinstance(history, list) or not history):
            raise RequiredRecoveryOutputError("Queued batch member identity is invalid")
        current = history[-1]
        if (not isinstance(current, dict) or current.get("role") != "user"
                or current.get("message_id") != message_id
                or not isinstance(current.get("content"), str) or not current["content"]):
            raise RequiredRecoveryOutputError("Queued batch member has no matching user content")
        ids.append(message_id)
        contents.append(current["content"])
    return ids, contents


def _validated_recovery_queued_member(lease: dict) -> AskSkillRequest:
    """A recovery preflight owns exactly one queued turn and one billing identity."""
    messages = lease.get("messages")
    raw_messages = lease.get("raw_messages")
    if (not isinstance(messages, list) or len(messages) != 1
            or not isinstance(raw_messages, list) or len(raw_messages) != 1):
        raise RequiredRecoveryOutputError("Recovery queue must lease one message")
    member = messages[0]
    if not isinstance(member, dict):
        raise RequiredRecoveryOutputError("Recovery queue member is malformed")
    request = AskSkillRequest.model_validate(member)
    if (not request.recovery_task_id or not request.recovery_preflight_id
            or not member.get("recovery_outbox_id")
            or not isinstance(member.get("recovery_inference_request"), dict)
            or not isinstance(member.get("recovery_inference_commitment"), str)):
        raise RequiredRecoveryOutputError("Recovery queue member lacks its preflight identity")
    from backend.core.api.app.routes.handlers.websocket_handlers.chat_turn_preflight_handler import build_inference_commitment
    if build_inference_commitment(member["recovery_inference_request"]) != member["recovery_inference_commitment"]:
        raise RequiredRecoveryOutputError("Recovery queue inference request changed")
    latest = request.message_history[-1] if request.message_history else None
    if (latest is None or latest.role != "user" or latest.message_id != request.message_id
            or not latest.content or not request.current_user_content):
        raise RequiredRecoveryOutputError("Recovery queue user turn changed")
    # The committed API message is immutable admission data. Reapply only its
    # existing user-text sanitization before comparing the worker's raw intent.
    from backend.core.api.app.utils.text_sanitization import sanitize_text_for_ascii_smuggling
    admitted = member["recovery_inference_request"]
    admitted_message = admitted.get("message")
    admitted_content = admitted_message.get("content") if isinstance(admitted_message, dict) else None
    if (not isinstance(admitted_content, str) or not admitted_content
            or admitted_message.get("message_id") != request.message_id
            or sanitize_text_for_ascii_smuggling(admitted_content)[0] != request.current_user_content
            or (admitted.get("chat_id") is not None and admitted["chat_id"] != request.chat_id)):
        raise RequiredRecoveryOutputError("Recovery queue admitted user turn changed")
    if latest.content != request.current_user_content:
        # History may contain server-resolved embeds or an admitted replay marker.
        # Its original Markdown digest must bind to that same committed raw turn.
        from backend.shared.python_utils.native_cache_history import canonical_content_sha256
        if latest.native_cache_canonical_content_sha256 != canonical_content_sha256(request.current_user_content):
            raise RequiredRecoveryOutputError("Recovery queue canonical user turn changed")
        if "<<<TEST_LIVE_MOCK:" in latest.content:
            marker = admitted.get("test_mock_marker")
            if not isinstance(marker, str) or not marker or not latest.content.endswith(" " + marker):
                raise RequiredRecoveryOutputError("Recovery queue admitted marker changed")
    return request


def _legacy_queued_batch_proof(
    request_data: AskSkillRequest, lease: dict, message_ids: list[str],
) -> dict:
    """Bind the exact Redis bytes to one immutable, domain-separated legacy batch."""
    secret = os.getenv("INTERNAL_API_SHARED_TOKEN")
    if not secret or len(secret) < 16:
        raise RequiredRecoveryOutputError("Queued batch signing authority unavailable")
    key = secret.encode("utf-8")
    raw_messages = lease["raw_messages"]
    members = [
        {
            "message_id": message_id,
            "chat_id": request_data.chat_id,
            "hashed_user_id": request_data.user_id_hash,
            "payload_commitment": hmac.new(
                key, b"openmates:legacy-queue-member:v1\0" + raw.encode("utf-8"),
                hashlib.sha256,
            ).hexdigest(),
        }
        for message_id, raw in zip(message_ids, raw_messages)
    ]
    aggregate = json.dumps({
        "actor_user_id": request_data.user_id,
        "chat_id": request_data.chat_id,
        "members": [
            {"message_id": member["message_id"],
             "payload_commitment": member["payload_commitment"]}
            for member in members
        ],
    }, sort_keys=True, separators=(",", ":")).encode("utf-8")
    commitment = hmac.new(
        key, b"openmates:legacy-queue-batch:v1\0" + aggregate,
        hashlib.sha256,
    ).hexdigest()
    first_message_id = message_ids[0]
    return {
        "protocol_version": 1,
        "actor_user_id": request_data.user_id,
        "hashed_user_id": request_data.user_id_hash,
        "hashed_team_id": request_data.team_id_hash,
        "chat_id": request_data.chat_id,
        "first_message_id": first_message_id,
        "task_identity": hashlib.sha256(
            f"{request_data.user_id}:{request_data.chat_id}:{first_message_id}".encode()
        ).hexdigest(),
        "celery_task_id": str(uuid.uuid5(uuid.NAMESPACE_URL, commitment)),
        "members": members,
        "batch_commitment": commitment,
    }


def _verify_legacy_batch_proof(
    proof: object, request_data: AskSkillRequest, task_id: str,
) -> dict:
    if not isinstance(proof, dict):
        raise RequiredRecoveryOutputError("Queued legacy task lacks batch proof")
    members = proof.get("members")
    if not isinstance(members, list) or not 1 <= len(members) <= 20:
        raise RequiredRecoveryOutputError("Queued legacy batch member count invalid")
    if (proof.get("actor_user_id") != request_data.user_id
            or proof.get("hashed_user_id") != request_data.user_id_hash
            or proof.get("hashed_team_id") != request_data.team_id_hash
            or proof.get("chat_id") != request_data.chat_id
            or proof.get("first_message_id") != request_data.message_id
            or proof.get("task_identity") != request_data.legacy_cutover_task_id
            or proof.get("celery_task_id") != task_id):
        raise RequiredRecoveryOutputError("Queued legacy task identity mismatch")
    ids = [member.get("message_id") for member in members if isinstance(member, dict)]
    if (len(ids) != len(members) or any(not isinstance(item, str) for item in ids)
            or len(set(ids)) != len(ids) or ids[0] != request_data.message_id):
        raise RequiredRecoveryOutputError("Queued legacy member identities invalid")
    if any(
        member.get("chat_id") != request_data.chat_id
        or member.get("hashed_user_id") != request_data.user_id_hash
        or not isinstance(member.get("payload_commitment"), str)
        or len(member["payload_commitment"]) != 64
        for member in members
    ):
        raise RequiredRecoveryOutputError("Queued legacy member scope invalid")
    secret = os.getenv("INTERNAL_API_SHARED_TOKEN")
    if not secret or len(secret) < 16:
        raise RequiredRecoveryOutputError("Queued batch signing authority unavailable")
    aggregate = json.dumps({
        "actor_user_id": request_data.user_id,
        "chat_id": request_data.chat_id,
        "members": [
            {"message_id": member["message_id"],
             "payload_commitment": member["payload_commitment"]}
            for member in members
        ],
    }, sort_keys=True, separators=(",", ":")).encode("utf-8")
    expected = hmac.new(
        secret.encode("utf-8"), b"openmates:legacy-queue-batch:v1\0" + aggregate,
        hashlib.sha256,
    ).hexdigest()
    if (not isinstance(proof.get("batch_commitment"), str)
            or not hmac.compare_digest(proof["batch_commitment"], expected)
            or task_id != str(uuid.uuid5(uuid.NAMESPACE_URL, expected))):
        raise RequiredRecoveryOutputError("Queued legacy batch commitment mismatch")
    return proof


async def _seal_legacy_queue_handoff(
    handoff: dict, *, vault_key_id: str, cache_service: CacheService,
    encryption_service: Optional[EncryptionService] = None,
) -> dict:
    encryption_service = encryption_service or EncryptionService(cache_service=cache_service)
    plaintext = json.dumps(handoff, separators=(",", ":"))
    ciphertext, _ = await encryption_service.encrypt_with_user_key(
        plaintext, vault_key_id,
    )
    if not ciphertext.startswith("vault:v"):
        raise RequiredRecoveryOutputError("Queued handoff Vault encryption failed")
    return {
        "task_id": handoff["task_id"],
        "lease_token": handoff["lease"]["token"],
        "vault_key_id": vault_key_id,
        "ciphertext": ciphertext,
    }


async def _open_legacy_queue_handoff(
    sealed: dict, cache_service: CacheService,
) -> dict:
    if (not isinstance(sealed.get("task_id"), str)
            or not isinstance(sealed.get("lease_token"), str)
            or not isinstance(sealed.get("vault_key_id"), str)
            or not isinstance(sealed.get("ciphertext"), str)
            or not sealed["ciphertext"].startswith("vault:v")):
        raise RequiredRecoveryOutputError("Queued handoff has no Vault envelope")
    plaintext = await EncryptionService(cache_service=cache_service).decrypt_with_user_key(
        sealed["ciphertext"], sealed["vault_key_id"],
    )
    if not plaintext:
        raise RequiredRecoveryOutputError("Queued handoff Vault envelope cannot be opened")
    handoff = json.loads(plaintext)
    if (not isinstance(handoff, dict)
            or handoff.get("task_id") != sealed["task_id"]
            or handoff.get("lease", {}).get("token") != sealed["lease_token"]):
        raise RequiredRecoveryOutputError("Queued handoff Vault identity mismatch")
    return handoff


async def _start_recovery_queued_follower(
    *, prior_request: AskSkillRequest, prior_task_id: str,
    queued_lease: dict, assistant_response: str,
    skill_config_dict: dict, cache_service: CacheService,
    directus_service: DirectusService,
    predecessor_receipt: Optional[dict] = None,
) -> str:
    """Handoff one epoch-one follow-up with its original preflight and task ID."""
    queued = _validated_recovery_queued_member(queued_lease)
    from backend.shared.python_utils.voice_call_admission import voice_dispatch_or_text
    await voice_dispatch_or_text(cache_service, queued)
    if (queued.chat_id != prior_request.chat_id
            or queued.team_id_hash != prior_request.team_id_hash
            or (queued.user_id != prior_request.user_id and not prior_request.team_id)):
        raise RequiredRecoveryOutputError("Recovery queued follower changed chat or Team scope")
    if queued.team_id:
        await directus_service.team.require_team_role(
            queued.team_id, queued.user_id, {"owner", "admin", "member"},
        )
    if assistant_response and prior_request.recovery_task_id and predecessor_receipt is None:
        predecessor_receipt = await directus_service.chat.get_sealed_job_receipt(
            prior_request.chat_id, queued.user_id, prior_task_id,
            getattr(prior_request, "continuation_message_id", None) or prior_task_id,
            hashed_team_id=prior_request.team_id_hash,
        )
        if (predecessor_receipt.get("status") != "found"
                or predecessor_receipt.get("preflight_id") != prior_request.recovery_preflight_id):
            raise RequiredRecoveryOutputError("Recovery predecessor answer lacks durable output")
    history = [item.model_dump(mode="json") for item in queued.message_history[:-1]]
    if queued.user_id != prior_request.user_id:
        preceding_user = next(
            (item.model_dump(mode="json") for item in reversed(prior_request.message_history)
             if item.role == "user" and item.message_id == prior_request.message_id), None,
        )
        if preceding_user and not any(
            item.get("message_id") == prior_request.message_id for item in history
        ):
            history.append(preceding_user)
    if assistant_response:
        if prior_request.recovery_task_id and not predecessor_receipt:
            raise RequiredRecoveryOutputError("Recovery predecessor has no sealed output receipt")
        history.append({
            "role": "assistant", "content": assistant_response,
            "created_at": int(time.time()), "sender_name": "assistant",
        })
    history.append(queued.message_history[-1].model_dump(mode="json"))
    next_data = queued.model_dump()
    next_data["message_history"] = history
    next_request = AskSkillRequest.model_validate(next_data)
    next_task_id = queued.recovery_task_id
    vault_key_id = await cache_service.get_user_vault_key_id(queued.user_id)
    if not vault_key_id:
        profile = await directus_service.get_user_profile(queued.user_id)
        vault_key_id = profile[1].get("vault_key_id") if profile and profile[1] else None
    if not vault_key_id:
        raise RequiredRecoveryOutputError("Recovery queued follower Vault key unavailable")
    handoff = {
        "kind": "recovery_singleton",
        "task_id": next_task_id, "chat_id": queued.chat_id,
        "owner_id": queued.user_id, "hashed_team_id": queued.team_id_hash,
        "request_data_dict": next_request.model_dump(),
        "skill_config_dict": skill_config_dict,
        "recovery_preflight_id": queued.recovery_preflight_id,
        "recovery_outbox_id": queued_lease["messages"][0]["recovery_outbox_id"],
        "recovery_inference_commitment": queued_lease["messages"][0]["recovery_inference_commitment"],
        "predecessor": {
            "task_id": prior_task_id, "chat_id": prior_request.chat_id,
            "preflight_id": prior_request.recovery_preflight_id,
            "assistant_message_id": (
                getattr(prior_request, "continuation_message_id", None) or prior_task_id
            ),
            "response_included": bool(assistant_response),
            "response_digest": hashlib.sha256(assistant_response.encode()).hexdigest(),
            "receipt": predecessor_receipt,
        },
        "lease": {"token": queued_lease["token"],
                  "raw_messages": queued_lease["raw_messages"]},
    }
    sealed = await _seal_legacy_queue_handoff(
        handoff, vault_key_id=vault_key_id, cache_service=cache_service,
    )
    if not await cache_service.store_paused_queue_handoff(
        queued.user_id, queued.chat_id, prior_task_id, sealed,
    ):
        raise RequiredRecoveryOutputError("Recovery queued handoff could not be saved")
    if not await cache_service.transfer_active_ai_task(
        queued.chat_id, prior_task_id, next_task_id,
    ):
        await cache_service.discard_paused_queue_handoff_if_matches(queued.chat_id, next_task_id)
        raise RequiredRecoveryOutputError("Recovery queued handoff lost active chat fence")
    resumed = await resume_legacy_queued_handoff(
        cache_service=cache_service, directus_service=directus_service,
        chat_id=queued.chat_id, actor_user_id=queued.user_id,
        hashed_team_id=queued.team_id_hash,
    )
    if resumed != next_task_id and not await _recovery_follower_already_running(
        directus_service, next_request,
    ):
        raise RequiredRecoveryOutputError("Recovery queued follower was not dispatched")
    return next_task_id


async def _recovery_follower_already_running(
    directus_service: DirectusService, request: AskSkillRequest,
) -> bool:
    state = await directus_service.chat.get_queued_revision_state(
        request.chat_id, request.user_id, request.message_id,
        hashed_team_id=request.team_id_hash,
    )
    return bool(
        state.get("status") == "found"
        and state.get("queue_dispatch_status") == "processing"
        and state.get("recovery_task_id") == request.recovery_task_id
        and state.get("recovery_preflight_id") == request.recovery_preflight_id
        and state.get("recovery_preflight_state") in {"RUNNING", "TERMINAL"}
        and state.get("recovery_outbox_state") == "DISPATCHED"
    )


async def _advance_completed_legacy_followers(
    *, cache_service: CacheService, directus_service: DirectusService,
    chat_id: str, task_id: str, actor_user_id: str, hashed_team_id: Optional[str],
    completed_verified: bool = False,
) -> str:
    """Move followers behind a completed batch under the same active-task fence."""
    sealed_context = await cache_service.get_completed_queue_context(chat_id, task_id)
    if (not isinstance(sealed_context, dict)
            or not isinstance(sealed_context.get("vault_key_id"), str)
            or not isinstance(sealed_context.get("ciphertext"), str)
            or not sealed_context["ciphertext"].startswith("vault:v")):
        raise RequiredRecoveryOutputError("Completed queued turn has no Vault context")
    encryption_service = EncryptionService(cache_service=cache_service)
    plaintext = await encryption_service.decrypt_with_user_key(
        sealed_context["ciphertext"], sealed_context["vault_key_id"],
    )
    if not plaintext:
        raise RequiredRecoveryOutputError("Completed queued turn context cannot be opened")
    context = json.loads(plaintext)
    if (not isinstance(context, dict) or context.get("task_id") != task_id
            or context.get("chat_id") != chat_id
            or context.get("owner_id") != actor_user_id
            or context.get("hashed_team_id") != hashed_team_id
            or not isinstance(context.get("assistant_response"), str)):
        raise RequiredRecoveryOutputError("Completed queued turn has no verified follower context")
    prior_request = AskSkillRequest(**context["request_data_dict"])
    prior_proof = _verify_legacy_batch_proof(
        context.get("legacy_batch_proof"), prior_request, task_id,
    )
    if (prior_request.user_id != actor_user_id
            or prior_request.team_id_hash != hashed_team_id
            or prior_request.chat_id != chat_id):
        raise RequiredRecoveryOutputError("Completed queued follower scope changed")
    if not completed_verified:
        completed = await ChatRecoveryService(directus_service).execute(
            "prepare_legacy_batch", prior_proof,
        )
        if (completed.get("task_identity") != prior_proof["task_identity"]
                or completed.get("status") != "COMPLETED"
                or completed.get("execution_claimed") is not True
                or completed.get("idempotent") is not True):
            raise RequiredRecoveryOutputError("Queued follower completion is not authoritative")
    active_task_id = await cache_service.get_active_ai_task(chat_id)
    if active_task_id not in (task_id, None):
        raise RequiredRecoveryOutputError("Completed queued follower active fence changed")
    follower_lease = None
    for _attempt in range(3):
        follower_lease = await cache_service.lease_queued_message_prefix(chat_id, limit=20)
        if follower_lease:
            break
        state = await cache_service.complete_active_ai_task_if_queue_empty(chat_id, task_id)
        if state == 1 or state == 2:
            return task_id
    if follower_lease is None:
        raise RequiredRecoveryOutputError("Completed queued follower raced with active task release")
    if follower_lease["messages"][0].get("recovery_task_id"):
        return await _start_recovery_queued_follower(
            prior_request=prior_request, prior_task_id=task_id,
            queued_lease=follower_lease,
            assistant_response=context["assistant_response"],
            skill_config_dict=context["skill_config_dict"],
            cache_service=cache_service, directus_service=directus_service,
        )
    queued_origin = prior_request
    first_member = follower_lease["messages"][0]
    if first_member.get("user_id") != prior_request.user_id:
        if not prior_request.team_id:
            raise RequiredRecoveryOutputError("Queued follower changed owner outside Team chat")
        queued_origin = AskSkillRequest.model_validate(first_member)
        if (queued_origin.team_id != prior_request.team_id
                or queued_origin.team_id_hash != prior_request.team_id_hash):
            raise RequiredRecoveryOutputError("Queued Team follower scope changed")
    if queued_origin.team_id:
        await directus_service.team.require_team_role(
            queued_origin.team_id, queued_origin.user_id, {"owner", "admin", "member"},
        )
    ids, contents = _validated_queued_messages(queued_origin, follower_lease)
    message_id = ids[0]
    history = [
        item.model_dump() if hasattr(item, "model_dump") else dict(item)
        for item in queued_origin.message_history
    ]
    if queued_origin is not prior_request:
        history = history[:-1]
        prior_user_turn = next(
            (item.model_dump() for item in reversed(prior_request.message_history)
             if item.role == "user" and item.message_id == prior_request.message_id), None,
        )
        if prior_user_turn and not any(
            item.get("message_id") == prior_request.message_id for item in history
        ):
            history.append(prior_user_turn)
    if context["assistant_response"]:
        history.append({
            "role": "assistant", "content": context["assistant_response"],
            "created_at": int(time.time()), "sender_name": "assistant",
        })
    history.append({
        "role": "user", "message_id": message_id,
        "content": "\n\n".join(contents), "created_at": int(time.time()),
        "sender_name": "user",
    })
    next_request_data = queued_origin.model_dump()
    next_request_data.update({
        "message_id": message_id,
        "current_user_content": "\n\n".join(contents),
        "message_history": history,
        "chat_has_title": follower_lease["messages"][0].get("chat_has_title", True),
        "active_focus_id": follower_lease["messages"][0].get("active_focus_id"),
        "root_user_message_id": message_id,
        "agentic_context_ref": follower_lease["messages"][-1].get("agentic_context_ref"),
        "agentic_context_request_id": follower_lease["messages"][-1].get("agentic_context_request_id"),
        "agentic_context_turn_id": follower_lease["messages"][-1].get("agentic_context_turn_id"),
    })
    next_request = AskSkillRequest(**next_request_data)
    next_proof = _legacy_queued_batch_proof(next_request, follower_lease, ids)
    next_request.legacy_cutover_task_id = next_proof["task_identity"]
    next_task_id = next_proof["celery_task_id"]
    next_handoff = {
        "task_id": next_task_id, "chat_id": chat_id,
        "owner_id": queued_origin.user_id, "hashed_team_id": hashed_team_id,
        "request_data_dict": next_request.model_dump(),
        "skill_config_dict": context["skill_config_dict"],
        "legacy_batch_proof": next_proof,
        "lease": {
            "token": follower_lease["token"],
            "raw_messages": follower_lease["raw_messages"],
        },
    }
    next_vault_key_id = sealed_context["vault_key_id"]
    if queued_origin.user_id != prior_request.user_id:
        next_vault_key_id = await cache_service.get_user_vault_key_id(queued_origin.user_id)
        if not next_vault_key_id:
            profile = await directus_service.get_user_profile(queued_origin.user_id)
            next_vault_key_id = profile[1].get("vault_key_id") if profile and profile[1] else None
        if not next_vault_key_id:
            raise RequiredRecoveryOutputError("Queued Team follower Vault key unavailable")
    sealed_next = await _seal_legacy_queue_handoff(
        next_handoff, vault_key_id=next_vault_key_id,
        cache_service=cache_service,
    )
    if not await cache_service.activate_completed_queue_followers(
        queued_origin.user_id, chat_id, task_id, next_task_id, sealed_next,
        allow_missing_active=active_task_id is None,
    ):
        current = await cache_service.get_active_ai_task(chat_id)
        pending = await cache_service.get_paused_queue_handoff(chat_id)
        if current != next_task_id or pending is None:
            raise RequiredRecoveryOutputError("Completed queued follower transfer lost its fence")
        recovered = await _open_legacy_queue_handoff(pending, cache_service)
        if recovered != next_handoff:
            raise RequiredRecoveryOutputError("Completed queued follower handoff changed")
    resumed_id = await resume_legacy_queued_handoff(
        cache_service=cache_service, directus_service=directus_service,
        chat_id=chat_id, actor_user_id=queued_origin.user_id,
        hashed_team_id=hashed_team_id,
    )
    if resumed_id != next_task_id:
        raise RequiredRecoveryOutputError("Completed queued follower was not dispatched")
    return next_task_id


async def _resume_recovery_queued_handoff(
    *, handoff: dict, queued_lease: dict,
    cache_service: CacheService, directus_service: DirectusService,
) -> str:
    """Release the existing epoch-one outbox and dispatch its original task ID."""
    request = _validated_recovery_queued_member(queued_lease)
    member = queued_lease["messages"][0]
    task_id = handoff["task_id"]
    if (request.recovery_task_id != task_id
            or request.recovery_preflight_id != handoff.get("recovery_preflight_id")
            or member["recovery_outbox_id"] != handoff.get("recovery_outbox_id")
            or member["recovery_inference_commitment"] != handoff.get("recovery_inference_commitment")
            or len(queued_lease["messages"]) != 1):
        raise RequiredRecoveryOutputError("Recovery queued handoff identity changed")
    next_request = AskSkillRequest.model_validate(handoff["request_data_dict"])
    if (next_request.recovery_task_id != task_id
            or next_request.recovery_preflight_id != request.recovery_preflight_id
            or next_request.user_id != request.user_id
            or next_request.chat_id != request.chat_id
            or next_request.current_user_content != request.current_user_content):
        raise RequiredRecoveryOutputError("Recovery queued dispatch request changed")
    predecessor = handoff.get("predecessor")
    if not isinstance(predecessor, dict) or predecessor.get("chat_id") != request.chat_id:
        raise RequiredRecoveryOutputError("Recovery queued predecessor binding is absent")
    prior_response = ""
    if predecessor.get("response_included"):
        if (len(next_request.message_history) < 2
                or next_request.message_history[-2].role != "assistant"):
            raise RequiredRecoveryOutputError("Recovery queued predecessor answer is missing")
        prior_response = next_request.message_history[-2].content
    if hashlib.sha256(prior_response.encode()).hexdigest() != predecessor.get("response_digest"):
        raise RequiredRecoveryOutputError("Recovery queued predecessor answer changed")
    receipt = predecessor.get("receipt")
    if predecessor.get("preflight_id") and prior_response:
        if not isinstance(receipt, dict) or not receipt.get("job_id"):
            raise RequiredRecoveryOutputError("Recovery queued predecessor receipt is absent")
        current_receipt = await directus_service.chat.get_sealed_job_receipt(
            request.chat_id, request.user_id, predecessor["task_id"],
            predecessor["assistant_message_id"], hashed_team_id=request.team_id_hash,
        )
        if (current_receipt.get("status") != "found"
                or current_receipt.get("job_id") != receipt.get("job_id")
                or current_receipt.get("preflight_id") != predecessor["preflight_id"]
                or current_receipt.get("sealed_payload_digest") != receipt.get("sealed_payload_digest")):
            raise RequiredRecoveryOutputError("Recovery queued predecessor receipt changed")
    revision = int(member.get("queue_revision") or 1)
    status = None
    for retry in range(8):
        status = await directus_service.chat.mark_queued_message_started(
            request.chat_id, request.user_id, request.message_id, revision,
            task_id, "follow_up", hashed_team_id=request.team_id_hash,
            recovery_preflight_id=request.recovery_preflight_id,
            recovery_task_id=task_id,
            expected_inference_commitment=member["recovery_inference_commitment"],
        )
        if status.get("status") in ("started", "already_started"):
            break
        if status.get("status") not in ("not_persisted", "error"):
            break
        await asyncio.sleep(min(0.25 * (retry + 1), 1.0))
    if not status or status.get("status") not in ("started", "already_started"):
        raise RequiredRecoveryOutputError("Recovery queued durable start unavailable")
    result = celery_config.app.send_task(
        name="apps.ai.tasks.skill_ask",
        kwargs={"request_data_dict": handoff["request_data_dict"],
                "skill_config_dict": handoff["skill_config_dict"]},
        queue="app_ai", task_id=task_id,
    )
    if not result or result.id != task_id:
        raise RequiredRecoveryOutputError("Recovery queued broker returned a different task ID")
    await ChatRecoveryService(directus_service).execute(
        "mark_outbox_dispatched", {
            "protocol_version": 1,
            "outbox_id": handoff["recovery_outbox_id"],
            "inference_task_id": task_id,
        },
    )
    if status.get("messages_v") is not None:
        await cache_service.mark_sync_message_processing(
            request.user_id, request.chat_id, request.message_id,
            revision, status["messages_v"],
        )
    if not await cache_service.acknowledge_queued_message_prefix(request.chat_id, queued_lease):
        raise RequiredRecoveryOutputError("Recovery queued prefix ACK failed")
    return task_id


async def _ack_running_recovery_queue_prefix(
    request: AskSkillRequest, task_id: str,
    cache_service: CacheService, directus_service: DirectusService,
) -> bool:
    """Let a claimed worker close its own prefix if it beat the broker ACK."""
    if request.resolved_recovery_inference_task_id() != task_id:
        return False
    row = await cache_service.get_queued_message_member(
        request.chat_id, request.user_id, request.message_id,
    )
    if not row or row["member"].get("recovery_task_id") != task_id:
        return False
    lease = await cache_service.lease_queued_message_prefix(request.chat_id, limit=1)
    if (not lease or len(lease.get("messages") or []) != 1
            or lease["messages"][0].get("message_id") != request.message_id
            or lease["messages"][0].get("recovery_task_id") != task_id):
        return False
    member = _validated_recovery_queued_member(lease)
    if member.recovery_preflight_id != request.recovery_preflight_id:
        raise RequiredRecoveryOutputError("Running recovery queue prefix changed preflight")
    state = await directus_service.chat.get_queued_revision_state(
        request.chat_id, request.user_id, request.message_id,
        hashed_team_id=request.team_id_hash,
    )
    if (state.get("status") != "found"
            or state.get("queue_dispatch_status") != "processing"
            or state.get("recovery_task_id") != task_id
            or state.get("recovery_preflight_id") != request.recovery_preflight_id
            or state.get("inference_commitment") != lease["messages"][0]["recovery_inference_commitment"]
            or member.current_user_content != request.current_user_content):
        raise RequiredRecoveryOutputError("Running recovery queue lacks durable start receipt")
    await ChatRecoveryService(directus_service).execute(
        "mark_outbox_dispatched", {
            "protocol_version": 1,
            "outbox_id": lease["messages"][0]["recovery_outbox_id"],
            "inference_task_id": task_id,
        },
    )
    if not await cache_service.acknowledge_queued_message_prefix(request.chat_id, lease):
        raise RequiredRecoveryOutputError("Running recovery queue prefix ACK failed")
    return True


async def _ack_own_legacy_queue_prefix(
    *, request_data: AskSkillRequest, task_id: str, queued_lease: dict,
    cache_service: CacheService, directus_service: DirectusService,
) -> bool:
    """Close the queued batch this very task is already answering.

    The sender may have dispatched this deterministic batch task before its own
    durable start receipt and prefix ACK finished (for example while the
    message row was still being persisted). The still-unacked prefix is then
    this task's own input, not a follower: release it instead of storing a
    second hand-off for the same batch.
    """
    if (request_data.is_incognito or request_data.is_external or request_data.is_anonymous
            or any(m.get("user_id") != request_data.user_id for m in queued_lease["messages"])):
        return False
    ids, _ = _validated_queued_messages(request_data, queued_lease)
    proof = _legacy_queued_batch_proof(request_data, queued_lease, ids)
    if proof["celery_task_id"] != task_id:
        return False
    await _mark_queued_prefix_started(
        cache_service, directus_service, queued_lease, request_data.user_id,
        request_data.team_id_hash, task_id,
    )
    if not await cache_service.acknowledge_queued_message_prefix(request_data.chat_id, queued_lease):
        raise RequiredRecoveryOutputError("Running queued batch prefix ACK failed")
    return True


async def resume_legacy_queued_handoff(
    *, cache_service: CacheService, directus_service: DirectusService,
    chat_id: str, actor_user_id: str, hashed_team_id: Optional[str],
) -> Optional[str]:
    """Retry only the exact first paused batch; later queue entries remain followers."""
    from backend.apps.ai.processing.queued_steering import reconcile_queued_revision_quarantine
    if not await reconcile_queued_revision_quarantine(cache_service, directus_service, chat_id):
        raise RequiredRecoveryOutputError("Queued encrypted revision is unreconciled")
    sealed_handoff = await cache_service.get_paused_queue_handoff(chat_id)
    if sealed_handoff is None:
        active_task_id = await cache_service.get_active_ai_task(chat_id)
        context = await cache_service.get_completed_queue_context(chat_id, active_task_id)
        if context and (active_task_id is None or context.get("task_id") == active_task_id):
            return await _advance_completed_legacy_followers(
                cache_service=cache_service, directus_service=directus_service,
                chat_id=chat_id, task_id=context["task_id"],
                actor_user_id=actor_user_id, hashed_team_id=hashed_team_id,
            )
        return None
    handoff = await _open_legacy_queue_handoff(sealed_handoff, cache_service)
    task_id = handoff.get("task_id")
    if (handoff.get("chat_id") != chat_id
            or handoff.get("owner_id") != actor_user_id
            or handoff.get("hashed_team_id") != hashed_team_id
            or not isinstance(task_id, str)
            or await cache_service.get_active_ai_task(chat_id) != task_id):
        raise RequiredRecoveryOutputError("Paused queued handoff scope or active fence changed")
    queued_lease = await cache_service.lease_queued_message_prefix(chat_id, limit=20)
    if (queued_lease is None
            or queued_lease.get("token") != handoff.get("lease", {}).get("token")
            or queued_lease.get("raw_messages") != handoff.get("lease", {}).get("raw_messages")):
        if handoff.get("kind") == "recovery_singleton":
            recovered_request = AskSkillRequest.model_validate(handoff["request_data_dict"])
            if await _recovery_follower_already_running(directus_service, recovered_request):
                return task_id
        raise RequiredRecoveryOutputError("Paused queued prefix changed before replay")
    if handoff.get("kind") == "recovery_singleton":
        return await _resume_recovery_queued_handoff(
            handoff=handoff, queued_lease=queued_lease,
            cache_service=cache_service, directus_service=directus_service,
        )
    request_data = AskSkillRequest(**handoff["request_data_dict"])
    ids, _ = _validated_queued_messages(request_data, queued_lease)
    proof = _legacy_queued_batch_proof(request_data, queued_lease, ids)
    if proof != handoff.get("legacy_batch_proof"):
        raise RequiredRecoveryOutputError("Paused queued batch proof changed")
    _verify_legacy_batch_proof(proof, request_data, task_id)
    prepared = await ChatRecoveryService(directus_service).execute(
        "prepare_legacy_batch", proof,
    )
    if prepared.get("task_identity") != proof["task_identity"]:
        raise RequiredRecoveryOutputError("Paused queued batch admission unavailable")
    if prepared.get("status") in {"CLAIMED", "COMPLETED"}:
        # The exact immutable batch reached the worker after broker acceptance,
        # but this Redis prefix may not have been ACKed before the sender died.
        # Reconcile the unchanged lease without submitting another paid task.
        if (prepared.get("execution_claimed") is not True
                or prepared.get("idempotent") is not True):
            raise RequiredRecoveryOutputError("Paused queued batch claim is unverified")
        await _mark_queued_prefix_started(
            cache_service, directus_service, queued_lease, actor_user_id,
            hashed_team_id, task_id,
        )
        if not await cache_service.acknowledge_queued_message_prefix(
            chat_id, queued_lease,
        ):
            raise RequiredRecoveryOutputError("Paused queued prefix ACK failed")
        if prepared["status"] == "COMPLETED":
            return await _advance_completed_legacy_followers(
                cache_service=cache_service, directus_service=directus_service,
                chat_id=chat_id, task_id=task_id,
                actor_user_id=actor_user_id, hashed_team_id=hashed_team_id,
                completed_verified=True,
            )
        return task_id
    if (prepared.get("status") != "PREPARED"
            or prepared.get("execution_claimed") is not False):
        raise RequiredRecoveryOutputError("Paused queued batch admission unavailable")
    result = celery_config.app.send_task(
        name="apps.ai.tasks.skill_ask",
        kwargs={
            "request_data_dict": handoff["request_data_dict"],
            "skill_config_dict": handoff["skill_config_dict"],
            "legacy_batch_proof": proof,
        },
        queue="app_ai", task_id=task_id,
    )
    if not result or result.id != task_id:
        raise RuntimeError("Paused queued broker returned a different task ID")
    await _mark_queued_prefix_started(
        cache_service, directus_service, queued_lease, actor_user_id,
        hashed_team_id, task_id,
    )
    if not await cache_service.acknowledge_queued_message_prefix(
        chat_id, queued_lease,
    ):
        raise RequiredRecoveryOutputError("Paused queued prefix ACK failed")
    return task_id


async def _mark_queued_prefix_started(
    cache_service: CacheService, directus_service: DirectusService,
    queued_lease: Dict[str, Any], user_id: str,
    hashed_team_id: Optional[str], task_id: str,
) -> None:
    """Require durable processing receipts before an accepted batch leaves Redis."""
    messages = queued_lease.get("messages") or []
    if not messages or messages[0].get("is_incognito"):
        return
    for member in messages:
        message_id = member.get("message_id")
        chat_id = member.get("chat_id")
        revision = member.get("queue_revision", 1)
        if not isinstance(message_id, str) or not isinstance(chat_id, str):
            raise RequiredRecoveryOutputError("Queued prefix lacks durable message identity")
        status = None
        for retry in range(8):
            status = await directus_service.chat.mark_queued_message_started(
                chat_id, user_id, message_id, revision, task_id, "follow_up",
                hashed_team_id=hashed_team_id,
            )
            if status.get("status") in ("started", "already_started"):
                if status.get("messages_v") is not None:
                    await cache_service.mark_sync_message_processing(
                        user_id, chat_id, message_id, revision, status["messages_v"],
                    )
                break
            if status.get("status") not in ("not_persisted", "error"):
                break
            await asyncio.sleep(min(0.25 * (retry + 1), 1.0))
        else:
            raise RequiredRecoveryOutputError("Queued message durable start timed out")
        if status.get("status") not in ("started", "already_started"):
            raise RequiredRecoveryOutputError(
                f"Queued message durable start unavailable: {status.get('status')}"
            )


def _bounded_identity_component(value: object) -> Optional[str]:
    if not isinstance(value, str) or not value or len(value) > 255:
        return None
    return value


def _bounded_recovery_failure_category(value: object) -> Optional[str]:
    if not isinstance(value, str) or not value or len(value) > 64:
        return None
    allowed = "abcdefghijklmnopqrstuvwxyz0123456789_:-"
    if value[0] not in "abcdefghijklmnopqrstuvwxyz0123456789" or any(
        character not in allowed for character in value
    ):
        return None
    return value


def _validation_failure_identity(
    request_data_dict: object,
    task_id: object,
) -> Optional[str]:
    """Build a content-free notification identity from unvalidated task input."""
    if isinstance(request_data_dict, dict):
        chat_id = _bounded_identity_component(request_data_dict.get("chat_id"))
        message_id = _bounded_identity_component(request_data_dict.get("message_id"))
        if chat_id and message_id:
            return f"{chat_id}:{message_id}"
    return _bounded_identity_component(task_id)


def _recovery_unclaimed_result(claim: dict[str, Any]) -> dict[str, Any]:
    """Classify a durable recovery claim that another operation settled."""
    if claim.get("state") == "FAILED":
        failure_category = _bounded_recovery_failure_category(
            claim.get("failure_category")
        )
        failure_category = failure_category or "unclassified"
        was_cancelled = failure_category == "user_cancelled"
        is_expected = failure_category in EXPECTED_REJECTIONS
        failure_reason = (
            "recovery_claim_excluded" if is_expected else "recovery_claim_failed"
        )
        if was_cancelled:
            failure_reason = "recovery_claim_cancelled"
        result = {
            "status": "recovery_inference_failed",
            "failure_reason": failure_reason,
            "failure_category": failure_category,
            "preprocessing_summary": {},
            "main_processing_output": None,
            "postprocessing_summary": {},
            "interrupted_by_soft_time_limit": False,
            "interrupted_by_revocation": was_cancelled,
            "_celery_task_state": "FAILURE",
        }
        return result
    return {
        "status": "duplicate_recovery_task_ignored",
        "preprocessing_summary": {},
        "main_processing_output": None,
        "postprocessing_summary": {},
        "interrupted_by_soft_time_limit": False,
        "interrupted_by_revocation": False,
        "_celery_task_state": "SUCCESS",
    }


# Note: per-task_id dedup is now performed by `DedupedTask.__call__` (the
# Celery base class hooked in via `task_cls=` on the Celery app, see
# backend/core/api/app/tasks/base_task.py). It runs BEFORE this task body
# executes so duplicate broker deliveries (caused by task_acks_late=True +
# task_reject_on_worker_lost=True + autoreload connection cycles) are caught
# globally for every Celery task, not just this one.


async def _resolve_cleanup_vault_key_id(
    user_id: str, cache_service: CacheService, directus_service: DirectusService,
) -> Optional[str]:
    """Return the user's real Vault transit key id (cache first, then Directus).

    Failure cleanup runs outside the task body that loaded the key, so it must
    look the key up instead of guessing a name; a wrong name makes Vault refuse
    the encryption and leaves the skill card spinning on "processing".
    """
    vault_key_id = await cache_service.get_user_vault_key_id(user_id)
    if vault_key_id:
        return vault_key_id
    user_record = await directus_service.get_user_fields_direct(user_id, fields=["vault_key_id"])
    vault_key_id = (user_record or {}).get("vault_key_id")
    return str(vault_key_id) if vault_key_id else None


async def _cleanup_processing_embeds_on_task_failure(
    task_id: str,
    chat_id: str,
    message_id: str,
    user_id: str,
    user_id_hash: str,
    user_vault_key_id: Optional[str],
    error_message: str,
    cache_service: Optional[CacheService] = None,
    directus_service: Optional[DirectusService] = None,
    encryption_service: Optional[EncryptionService] = None,
    use_cancelled_status: bool = False
) -> int:
    """
    Clean up processing embeds when a task fails unexpectedly.
    
    This function finds all embeds in "processing" status that were created by this task
    and marks them as "error" (or "cancelled" if task was revoked by user) so the frontend
    can display the failure state properly.
    
    CRITICAL: This prevents embeds from being stuck in "processing" forever when:
    - Postprocessing LLM fails
    - Task is revoked or times out
    - Any unexpected exception occurs
    
    Args:
        task_id: The Celery task ID (used to find related embeds)
        chat_id: The chat ID where embeds were created
        message_id: The message ID associated with the embeds
        user_id: The user ID (for cache access)
        user_id_hash: The hashed user ID (for Directus storage)
        user_vault_key_id: The vault key ID for encryption
        error_message: Error message to include in the embed status
        cache_service: Optional CacheService instance
        directus_service: Optional DirectusService instance
        encryption_service: Optional EncryptionService instance
        use_cancelled_status: If True, mark embeds as "cancelled" instead of "error" (for user-initiated cancellation)
        
    Returns:
        Number of embeds that were cleaned up
    """
    log_prefix = f"[Task ID: {task_id}, ChatID: {chat_id}] EMBED_CLEANUP"
    cleaned_count = 0
    
    try:
        # Create service instances if not provided
        if not cache_service:
            cache_service = CacheService()
        if not directus_service:
            directus_service = DirectusService()
            from backend.core.api.app.services.directus import items_gateway_routing
            await items_gateway_routing.prefetch_legacy_credentials(directus_service)
        if not encryption_service:
            encryption_service = EncryptionService()
        
        if not user_vault_key_id:
            user_vault_key_id = await _resolve_cleanup_vault_key_id(user_id, cache_service, directus_service)
        if not user_vault_key_id:
            logger.error(f"{log_prefix} No vault key for user; processing embeds cannot be sealed as failed")
            return 0

        # Create embed service for cleanup operations
        embed_service = EmbedService(cache_service, directus_service, encryption_service)
        
        # Get all embeds from cache for this chat that might be in processing state
        # We use the cache key pattern to find embeds created during this task
        import hashlib
        hashed_chat_id = hashlib.sha256(chat_id.encode()).hexdigest()
        hashed_task_id = hashlib.sha256(task_id.encode()).hexdigest()
        
        # Query cache for processing embeds associated with this task
        # The embed cache key pattern: embed:{embed_id}
        # We need to scan for embeds with hashed_task_id matching this task
        client = await cache_service.client
        if not client:
            logger.warning(f"{log_prefix} Redis client not available for embed cleanup")
            return 0
        
        # Scan for embed keys
        cursor = 0
        embed_keys = []
        while True:
            cursor, keys = await client.scan(cursor, match="embed:*", count=100)
            if keys:
                embed_keys.extend(keys)
            if cursor == 0:
                break
        
        logger.info(f"{log_prefix} Scanning {len(embed_keys)} embed cache entries for processing embeds")
        
        for key in embed_keys:
            try:
                key_str = key.decode('utf-8') if isinstance(key, bytes) else key
                embed_data_str = await client.get(key_str)
                if not embed_data_str:
                    continue
                    
                import json
                embed_data = json.loads(embed_data_str.decode('utf-8') if isinstance(embed_data_str, bytes) else embed_data_str)
                
                # Check if this embed:
                # 1. Is in "processing" status
                # 2. Belongs to this chat
                # 3. Was created by this task (hashed_task_id matches)
                embed_status = embed_data.get("status")
                embed_hashed_chat_id = embed_data.get("hashed_chat_id")
                embed_hashed_task_id = embed_data.get("hashed_task_id")
                
                if (embed_status == "processing" and 
                    embed_hashed_chat_id == hashed_chat_id and
                    embed_hashed_task_id == hashed_task_id):
                    
                    embed_id = embed_data.get("embed_id") or key_str.replace("embed:", "")
                    app_id = embed_data.get("app_id", "unknown")
                    skill_id = embed_data.get("skill_id", "unknown")
                    
                    target_status = "cancelled" if use_cancelled_status else "error"
                    logger.info(
                        f"{log_prefix} Found processing embed {embed_id} (app={app_id}, skill={skill_id}) - marking as {target_status}"
                    )
                    
                    # Update embed to error or cancelled status
                    try:
                        if use_cancelled_status:
                            update_result = await embed_service.update_embed_status_to_cancelled(
                                embed_id=embed_id,
                                app_id=app_id,
                                skill_id=skill_id,
                                chat_id=chat_id,
                                message_id=message_id,
                                user_id=user_id,
                                user_id_hash=user_id_hash,
                                user_vault_key_id=user_vault_key_id,
                                task_id=task_id,
                                log_prefix=log_prefix
                            )
                        else:
                            update_result = await embed_service.update_embed_status_to_error(
                                embed_id=embed_id,
                                app_id=app_id,
                                skill_id=skill_id,
                                error_message=f"Task failed: {error_message}",
                                chat_id=chat_id,
                                message_id=message_id,
                                user_id=user_id,
                                user_id_hash=user_id_hash,
                                user_vault_key_id=user_vault_key_id,
                                task_id=task_id,
                                log_prefix=log_prefix
                            )
                        if update_result is None:
                            logger.error(f"{log_prefix} Embed {embed_id} could not be marked as {target_status}")
                            continue
                        cleaned_count += 1
                        logger.info(f"{log_prefix} Successfully marked embed {embed_id} as {target_status}")
                    except Exception as update_error:
                        logger.error(f"{log_prefix} Failed to update embed {embed_id} to error: {update_error}")
                        
            except Exception as embed_error:
                logger.warning(f"{log_prefix} Error processing embed key {key}: {embed_error}")
                continue
        
        if cleaned_count > 0:
            logger.info(f"{log_prefix} Cleaned up {cleaned_count} processing embed(s)")
        else:
            logger.debug(f"{log_prefix} No processing embeds found to clean up")
            
    except Exception as e:
        logger.error(f"{log_prefix} Error during embed cleanup: {e}", exc_info=True)
    
    return cleaned_count


async def _handoff_queued_after_task_failure(
    request_data: AskSkillRequest, skill_config_dict: dict, task_id: str,
    cache_service: CacheService, directus_service: DirectusService,
) -> bool | _FailureHandoffOutcome:
    """Dispatch an accepted follower after its predecessor failed without an answer."""
    if (not (request_data.legacy_cutover_task_id or request_data.recovery_task_id
                 or request_data.is_focus_mode_continuation
                 or getattr(request_data, "_pending_async_recovery_handoff", None))
            or request_data.is_incognito or request_data.is_external):
        return False
    if await cache_service.get_active_ai_task(request_data.chat_id) != task_id:
        return False
    from backend.apps.ai.processing.queued_steering import reconcile_queued_revision_quarantine
    if not await reconcile_queued_revision_quarantine(cache_service, directus_service, request_data.chat_id):
        raise RequiredRecoveryOutputError("Failed predecessor has unreconciled queued edit")
    lease = None
    for _ in range(3):
        lease = await cache_service.lease_queued_message_prefix(
            request_data.chat_id, limit=20,
            **({"worker_task_id": task_id} if getattr(request_data, "same_turn_batch_id", None) else {}),
        )
        if lease:
            break
        empty_state = await cache_service.complete_active_ai_task_if_queue_empty(
            request_data.chat_id, task_id,
        )
        if empty_state == 1:
            return _FailureHandoffOutcome.OWNED_MARKER_CLEARED
        if empty_state == 2:
            return True
    if not lease:
        raise RequiredRecoveryOutputError("Failed predecessor raced with follower admission")
    if lease["messages"][0].get("recovery_task_id") == task_id:
        if not await _ack_running_recovery_queue_prefix(
            request_data, task_id, cache_service, directus_service,
        ):
            raise RequiredRecoveryOutputError("Failed recovery task still owns its queued prefix")
        return await _handoff_queued_after_task_failure(
            request_data, skill_config_dict, task_id, cache_service, directus_service,
        )
    pending_handoff = getattr(request_data, "_pending_async_recovery_handoff", None)
    if pending_handoff:
        from backend.apps.ai.tasks.async_skill_continuation import settle_async_recovery_handoff
        if not await settle_async_recovery_handoff(
            cache=cache_service, directus=directus_service,
            producer_id=pending_handoff, category="async_skill_superseded",
        ):
            raise RequiredRecoveryOutputError("Queued follower could not settle predecessor pause")
    if lease["messages"][0].get("recovery_task_id"):
        await _start_recovery_queued_follower(
            prior_request=request_data, prior_task_id=task_id,
            queued_lease=lease, assistant_response="",
            skill_config_dict=skill_config_dict,
            cache_service=cache_service, directus_service=directus_service,
        )
        return True
    first = AskSkillRequest.model_validate(lease["messages"][0])
    if (first.chat_id != request_data.chat_id
            or first.team_id_hash != request_data.team_id_hash
            or (first.user_id != request_data.user_id and not request_data.team_id)):
        raise RequiredRecoveryOutputError("Failed predecessor queued scope changed")
    if first.team_id:
        await directus_service.team.require_team_role(
            first.team_id, first.user_id, {"owner", "admin", "member"},
        )
    ids, contents = _validated_queued_messages(first, lease)
    history = [item.model_dump() if hasattr(item, "model_dump") else dict(item)
               for item in first.message_history[:-1]]
    history.append({
        "role": "user", "message_id": ids[0], "content": "\n\n".join(contents),
        "created_at": int(time.time()), "sender_name": "user",
    })
    next_data = first.model_dump()
    next_data.update({
        "message_id": ids[0], "current_user_content": "\n\n".join(contents),
        "message_history": history, "root_user_message_id": ids[0],
        "agentic_context_ref": lease["messages"][-1].get("agentic_context_ref"),
        "agentic_context_request_id": lease["messages"][-1].get("agentic_context_request_id"),
        "agentic_context_turn_id": lease["messages"][-1].get("agentic_context_turn_id"),
    })
    next_request = AskSkillRequest(**next_data)
    proof = _legacy_queued_batch_proof(next_request, lease, ids)
    next_request.legacy_cutover_task_id = proof["task_identity"]
    next_task_id = proof["celery_task_id"]
    vault_key_id = await cache_service.get_user_vault_key_id(first.user_id)
    if not vault_key_id:
        profile = await directus_service.get_user_profile(first.user_id)
        vault_key_id = profile[1].get("vault_key_id") if profile and profile[1] else None
    if not vault_key_id:
        raise RequiredRecoveryOutputError("Failed predecessor follower Vault key unavailable")
    handoff = {
        "task_id": next_task_id, "chat_id": request_data.chat_id,
        "owner_id": first.user_id, "hashed_team_id": first.team_id_hash,
        "request_data_dict": next_request.model_dump(),
        "skill_config_dict": skill_config_dict, "legacy_batch_proof": proof,
        "lease": {"token": lease["token"], "raw_messages": lease["raw_messages"]},
    }
    sealed = await _seal_legacy_queue_handoff(
        handoff, vault_key_id=vault_key_id, cache_service=cache_service,
    )
    if not await cache_service.store_paused_queue_handoff(
        first.user_id, request_data.chat_id, task_id, sealed,
    ):
        raise RequiredRecoveryOutputError("Failed predecessor follower handoff could not be stored")
    if not await cache_service.transfer_active_ai_task(request_data.chat_id, task_id, next_task_id):
        raise RequiredRecoveryOutputError("Failed predecessor follower lost active fence")
    resumed = await resume_legacy_queued_handoff(
        cache_service=cache_service, directus_service=directus_service,
        chat_id=request_data.chat_id, actor_user_id=first.user_id,
        hashed_team_id=first.team_id_hash,
    )
    if resumed != next_task_id:
        raise RequiredRecoveryOutputError("Failed predecessor follower was not dispatched")
    return True


async def _terminalize_volatile_followers_after_failure(
    request_data: AskSkillRequest, task_id: str, cache_service: CacheService,
) -> bool | _FailureHandoffOutcome:
    """Release volatile followers with a truthful terminal event after task failure."""
    if not (request_data.is_incognito or request_data.is_external):
        return False
    if await cache_service.get_active_ai_task(request_data.chat_id) != task_id:
        return False
    # A safe Steer has already left the queue. Its atomic claim stored a
    # task-scoped volatile receipt, so a failed response must pause that same
    # user turn even when no ordinary followers remain.
    consumed = await cache_service.get_consumed_volatile_steers(request_data.chat_id, task_id)
    for row in consumed:
        if (row.get("user_id") != request_data.user_id
                or row.get("user_id_hash") != request_data.user_id_hash
                or not isinstance(row.get("message_id"), str)):
            raise RequiredRecoveryOutputError("Volatile steer receipt identity mismatch")
        await cache_service.publish_event(f"user_updates::{request_data.user_id_hash}", {
            "event_for_client": "queued_handoff_paused",
            "user_id_uuid": request_data.user_id,
            "payload": {
                "chat_id": request_data.chat_id,
                "message_id": row["message_id"],
                "reason_code": "volatile_predecessor_failed",
                "retryable": False,
            },
        })
    if consumed:
        await cache_service.clear_consumed_volatile_steers(request_data.chat_id, task_id)
    for _ in range(64):
        lease = await cache_service.lease_queued_message_prefix(request_data.chat_id, limit=20)
        if lease is None:
            state = await cache_service.complete_active_ai_task_if_queue_empty(
                request_data.chat_id, task_id,
            )
            if state == 1:
                return _FailureHandoffOutcome.OWNED_MARKER_CLEARED
            return state == 2
        for member in lease["messages"]:
            await cache_service.publish_event(f"user_updates::{member['user_id_hash']}", {
                "event_for_client": "queued_handoff_paused",
                "user_id_uuid": member["user_id"],
                "payload": {
                    "chat_id": request_data.chat_id,
                    "message_id": member["message_id"],
                    "reason_code": "volatile_predecessor_failed",
                    "retryable": False,
                },
            })
        if not await cache_service.acknowledge_queued_message_prefix(
            request_data.chat_id, lease,
        ):
            raise RequiredRecoveryOutputError("Volatile follower terminal ACK failed")
    raise RequiredRecoveryOutputError("Volatile follower queue could not be drained")


async def _pause_consumed_steers_after_failure(
    request_data: AskSkillRequest, task_id: str,
    cache_service: CacheService, directus_service: DirectusService,
) -> list[str]:
    """Surface steers already consumed by a run that ended without their answer."""
    if request_data.is_incognito or request_data.is_external:
        return []
    result = await directus_service.chat.pause_consumed_steers_for_task(
        request_data.chat_id, request_data.user_id, task_id,
        hashed_team_id=request_data.team_id_hash,
    )
    if result.get("status") == "not_found":
        return []
    if result.get("status") not in ("paused", "already_paused"):
        raise RequiredRecoveryOutputError("Consumed steer failure state could not be persisted")
    ids = []
    for row in result.get("messages") or []:
        message_id = row.get("message_id")
        if not isinstance(message_id, str):
            continue
        ids.append(message_id)
        await cache_service.publish_event(f"user_updates::{request_data.user_id_hash}", {
            "event_for_client": "queued_handoff_paused",
            "user_id_uuid": request_data.user_id,
            "payload": {
                "chat_id": request_data.chat_id, "message_id": message_id,
                "reason_code": "dispatch_failed", "retryable": False,
                "queue_revision": row.get("queue_revision"),
            },
        })
    return ids


def _is_client_context_unavailable(error: BaseException) -> bool:
    """Recognize a sealed context failure through preprocessing wrappers."""
    from backend.core.api.app.services.client_context_continuation import ClientContextUnavailable

    seen = set()
    current: Optional[BaseException] = error
    while current is not None and id(current) not in seen:
        if isinstance(current, ClientContextUnavailable):
            return True
        seen.add(id(current))
        current = current.__cause__
    return False


async def _complete_active_ai_turn_if_queue_empty(cache, request, task_id, runtime_result):
    """Never terminalize the admitted root while its Focus control turn is paused."""
    if (runtime_result or {}).get("awaiting_focus_mode_continuation"):
        return 2
    from backend.shared.python_utils.focus_continuation_history import focus_authority_root
    return await cache.complete_active_ai_task_if_queue_empty(
        request.chat_id, focus_authority_root(request, task_id),
    )


async def _cleanup_on_task_failure(
    task_id: str,
    chat_id: str,
    message_id: str,
    user_id: str,
    user_id_hash: str,
    user_vault_key_id: Optional[str],
    error_message: str,
    cache_service: Optional[CacheService] = None,
    directus_service: Optional[DirectusService] = None,
    encryption_service: Optional[EncryptionService] = None,
    use_cancelled_status: bool = False,
    request_data: Optional[AskSkillRequest] = None,
    skill_config_dict: Optional[dict] = None,
    terminal_failure_code: Optional[str] = None,
) -> None:
    """
    Comprehensive cleanup when a task fails unexpectedly.
    
    This function performs two critical cleanup operations:
    1. Clears the active_ai_task marker so the typing indicator stops
    2. Marks processing embeds as error (or cancelled) so they don't get stuck
    
    CRITICAL: This ensures that when a task fails for any reason (timeout, exception,
    revocation, CMS errors, etc.), the user can immediately send new messages
    and the UI reflects the failure properly.
    
    Args:
        task_id: The Celery task ID
        chat_id: The chat ID where the task was running
        message_id: The message ID associated with the task
        user_id: The user ID (for cache access)
        user_id_hash: The hashed user ID (for Directus storage)
        user_vault_key_id: The vault key ID for encryption
        error_message: Error message describing the failure
        cache_service: Optional CacheService instance
        directus_service: Optional DirectusService instance
        encryption_service: Optional EncryptionService instance
        use_cancelled_status: If True, mark embeds as "cancelled" instead of "error"
    """
    log_prefix = f"[Task ID: {task_id}, ChatID: {chat_id}] TASK_CLEANUP"
    
    # Create cache service if not provided
    if not cache_service:
        cache_service = CacheService()
    
    from backend.shared.python_utils.focus_continuation_history import focus_authority_root
    authority_task_id = focus_authority_root(request_data, task_id) if request_data else task_id

    if request_data is not None and getattr(request_data, "active_input_parallel_source", None):
        # This delivery never owned or drained the ordinary queue.
        await release_independent_reply(cache_service, user_id=user_id, chat_id=chat_id, task_id=task_id)
        try:
            await _publish_typing_ended(
                cache_service, task_id, chat_id, user_id, user_id_hash, message_id,
                terminal_failure_code=terminal_failure_code,
            )
        except Exception:
            logger.warning("%s Independent reply failure notice unavailable", log_prefix, exc_info=True)
        return

    # Preserve accepted followers before releasing this task's chat fence.
    cleared = False
    try:
        handed_off = False
        terminalized = False
        if request_data is not None and not (request_data.is_incognito or request_data.is_external):
            steer_directus = directus_service or DirectusService()
            try:
                await _pause_consumed_steers_after_failure(
                    request_data, authority_task_id, cache_service, steer_directus,
                )
                if getattr(request_data, "same_turn_batch_id", None):
                    from backend.apps.ai.processing.parked_steering import retire_parked_steers
                    await retire_parked_steers(
                        cache_service, user_id=user_id, chat_id=chat_id,
                        batch_id=request_data.same_turn_batch_id,
                    )
            finally:
                if directus_service is None:
                    await steer_directus.close()
        if request_data is not None and (request_data.is_incognito or request_data.is_external):
            terminalized = await _terminalize_volatile_followers_after_failure(
                request_data, authority_task_id, cache_service,
            )
        if request_data is not None and skill_config_dict is not None:
            handoff_directus = directus_service or DirectusService()
            try:
                handed_off = await _handoff_queued_after_task_failure(
                    request_data, skill_config_dict, authority_task_id, cache_service, handoff_directus,
                )
            finally:
                if directus_service is None:
                    await handoff_directus.close()
        if (handed_off is _FailureHandoffOutcome.OWNED_MARKER_CLEARED
                or terminalized is _FailureHandoffOutcome.OWNED_MARKER_CLEARED):
            # Queue completion already cleared our exact marker atomically.
            cleared = True
        elif handed_off or terminalized:
            # A follower or newer task owns the fence; never clear it here.
            cleared = False
        else:
            cleared = await cache_service.clear_active_ai_task_if_matches(chat_id, authority_task_id)
        if cleared:
            logger.info(f"{log_prefix} Cleared active_ai_task marker after failure: {error_message}")
        else:
            logger.warning(f"{log_prefix} Failed to clear active_ai_task marker (may not exist)")
        from backend.apps.ai.tasks.async_skill_continuation import (
            dispatch_deferred_async_skill_continuations,
        )
        if cleared:
            await dispatch_deferred_async_skill_continuations(
                cache_service=cache_service, user_id=user_id, chat_id=chat_id,
            )
    except Exception as e:
        # A failed handoff must keep the accepted prefix behind its fenced
        # predecessor. A later exact retry can resume the sealed envelope.
        logger.error(f"{log_prefix} Error recovering queued follower after failure: {e}", exc_info=True)

    # An early routing event can already have moved the client into typing.
    # Unexpected preprocessing and billing failures have no final stream chunk,
    # so explicitly clear that state without creating an assistant message.
    if user_id and user_id_hash and chat_id and task_id and message_id:
        try:
            await _publish_typing_ended(
                cache_service, task_id, chat_id, user_id, user_id_hash, message_id,
                terminal_failure_code=terminal_failure_code if cleared else None,
            )
        except Exception as exc:
            logger.warning("%s Could not clear typing after failure (%s)", log_prefix, type(exc).__name__)
    
    # 2. Clean up processing embeds
    try:
        cleaned_count = await _cleanup_processing_embeds_on_task_failure(
            task_id=task_id,
            chat_id=chat_id,
            message_id=message_id,
            user_id=user_id,
            user_id_hash=user_id_hash,
            user_vault_key_id=user_vault_key_id,
            error_message=error_message,
            cache_service=cache_service,
            directus_service=directus_service,
            encryption_service=encryption_service,
            use_cancelled_status=use_cancelled_status
        )
        if cleaned_count > 0:
            logger.info(f"{log_prefix} Cleaned up {cleaned_count} processing embed(s)")
    except Exception as e:
        logger.error(f"{log_prefix} Error cleaning up embeds: {e}", exc_info=True)


# Note: Avoid internal API lookups per task to keep latency low. We rely on
# the worker-local ConfigManager (see celery_config) and fail fast if configs are missing.

# Critical apps that should normally be available for full functionality
# If these are missing, the AI will have reduced capabilities
CRITICAL_APPS = ["web", "ai"]

# Matches the canonical category fallback icons in frontend/packages/chatCategoryTheme.ts.
# A valid first-event icon lets older clients encrypt new-chat metadata once.
EARLY_CATEGORY_ICONS = {
    "software_development": "code", "business_development": "briefcase",
    "medical_health": "heart", "legal_law": "gavel",
    "openmates_official": "shield-check", "maker_prototyping": "wrench",
    "marketing_sales": "megaphone", "finance": "dollar-sign",
    "design": "palette", "electrical_engineering": "zap",
    "movies_tv": "tv", "history": "clock", "science": "microscope",
    "life_coach_psychology": "users", "cooking_food": "utensils",
    "activism": "trending-up", "general_knowledge": "help-circle",
    "onboarding_support": "compass",
}


def _early_typing_provider_metadata(model_ref: Optional[str]) -> tuple[str, Optional[str]]:
    """Resolve the configured server label for the selected answer model."""
    if not model_ref or "/" not in model_ref:
        return (model_ref or "Unknown").capitalize(), None
    provider_id, model_id = model_ref.split("/", 1)
    manager = celery_config.config_manager
    provider = manager.get_provider_config(provider_id) if manager else None
    if not provider:
        return provider_id.capitalize(), None
    for model in provider.get("models", []):
        if model.get("id") != model_id:
            continue
        server_id = model.get("default_server")
        server = next((row for row in model.get("servers", []) if row.get("id") == server_id), None)
        if server:
            return server.get("name") or server_id.capitalize(), server.get("region")
        break
    return provider.get("name") or provider_id.capitalize(), None


def _metadata_turn_identity(request) -> dict[str, str]:
    return {
        "turn_id": (getattr(request, "client_context_turn_id", None)
                    or getattr(request, "recovery_turn_id", None) or request.message_id),
        "user_message_id": request.message_id,
    }


async def _publish_typing_ended(
    cache_service: CacheService, task_id: str, chat_id: str,
    user_id: str, user_id_hash: str, message_id: str,
    *, terminal_failure_code: Optional[str] = None,
) -> None:
    """Clear a started typing state without creating a chat message."""
    payload = {
        "type": "ai_processing_started_event",
        "event_for_client": "ai_typing_ended",
        "task_id": task_id, "chat_id": chat_id,
        "user_id_uuid": user_id, "user_id_hash": user_id_hash,
        "user_message_id": message_id, "category": "general_knowledge",
    }
    if terminal_failure_code:
        payload["terminal_failure_code"] = terminal_failure_code
    await cache_service.publish_event(
        f"ai_typing_indicator_events::{user_id_hash}", payload,
    )


class EarlyTypingLifecycle:
    """One task's typing and sealed-metadata delivery, without replaying a user turn."""

    def __init__(self, cache_service: CacheService, request: AskSkillRequest, task_id: str):
        self.cache_service = cache_service
        self.request = request
        self.task_id = task_id
        self.started = False
        self.ended = False

    @property
    def channel(self) -> str:
        return f"ai_typing_indicator_events::{self.request.user_id_hash}"

    async def publish_stage_one(self, payload: Dict[str, Any]) -> bool:
        if self.started or self.request.is_external:
            return False
        await self.cache_service.publish_event(self.channel, {**payload, **_metadata_turn_identity(self.request)})
        self.started = True
        return True

    async def finish_preprocessing(self, *, can_proceed: bool,
                                   late_payload: Optional[Dict[str, Any]] = None,
                                   metadata_recovery_job: Optional[Dict[str, Any]] = None) -> None:
        if self.request.is_external:
            return
        if self.started:
            if not can_proceed and not self.ended:
                await self.fail()
            if metadata_recovery_job:
                await self.cache_service.publish_event(self.channel, {
                    "type": "chat_metadata_recovery_available",
                    "chat_id": self.request.chat_id,
                    "task_id": self.task_id,
                    **_metadata_turn_identity(self.request),
                    "user_id_hash": self.request.user_id_hash,
                    "metadata_recovery_job": metadata_recovery_job,
                })
        elif late_payload:
            await self.cache_service.publish_event(self.channel, {**late_payload, **_metadata_turn_identity(self.request)})
            self.started = True

    async def fail(self) -> None:
        if self.started and not self.ended:
            await _publish_typing_ended(
                self.cache_service, self.task_id, self.request.chat_id,
                self.request.user_id, self.request.user_id_hash,
                self.request.message_id,
            )
            self.ended = True


def _check_critical_apps_availability(
    discovered_apps_metadata: Dict[str, AppYAML],
    task_id: str
) -> None:
    """
    Check if critical apps are available and log warnings if they're missing.
    
    This helps diagnose issues where important apps (like 'web') are unavailable,
    which would cause the AI to be instructed about capabilities it doesn't have.
    
    Args:
        discovered_apps_metadata: Dict of discovered app_id -> AppYAML
        task_id: Task ID for logging
    """
    available_app_ids = set(discovered_apps_metadata.keys())
    missing_critical_apps = []
    
    for critical_app in CRITICAL_APPS:
        if critical_app not in available_app_ids:
            missing_critical_apps.append(critical_app)
    
    if missing_critical_apps:
        logger.warning(
            f"[Task ID: {task_id}] [CRITICAL_APPS] WARNING: Critical app(s) NOT AVAILABLE: {', '.join(missing_critical_apps)}. "
            f"Available apps: {', '.join(available_app_ids) if available_app_ids else 'None'}. "
            f"This may indicate app containers are not running or not healthy. "
            f"The AI will NOT have access to these apps' skills (e.g., web-search, web-read if 'web' is missing). "
            f"Check docker-compose logs and the /v1/health endpoint."
        )
    else:
        logger.debug(
            f"[Task ID: {task_id}] [CRITICAL_APPS] All critical apps available: {', '.join(CRITICAL_APPS)}"
        )


async def _fetch_and_cache_apps_metadata(
    cache_service_instance: CacheService,
    task_id: str
) -> Dict[str, AppYAML]:
    """
    Fallback mechanism to rebuild discovered apps metadata when cache is empty.
    
    This handles cases where the cache has expired or been flushed. Celery workers already
    build an in-process SkillRegistry at startup, so rebuilding metadata from the same
    filesystem source keeps worker behavior independent of API-only routes.
    
    CRITICAL: Without this fallback, the LLM has NO tools available (no web search, etc.)
    when the cache expires. This resulted in the LLM hallucinating search results instead
    of actually executing tool calls.
    
    Args:
        cache_service_instance: CacheService instance for caching
        task_id: Task ID for logging
        
    Returns:
        Dict of app_id -> AppYAML, or empty dict if fetch fails
    """
    log_prefix = f"[Task ID: {task_id}]"
    
    try:
        logger.info(f"{log_prefix} Rebuilding discovered_apps_metadata from local app registry")
        _, discovered_apps_metadata = build_skill_registry()
        
        if not discovered_apps_metadata:
            logger.warning(f"{log_prefix} Local registry returned empty apps metadata")
            return {}

        if cache_service_instance:
            try:
                await cache_service_instance.set_discovered_apps_metadata(discovered_apps_metadata)
                logger.info(f"{log_prefix} Successfully re-cached discovered_apps_metadata ({len(discovered_apps_metadata)} apps)")
            except Exception as e_cache:
                logger.error(f"{log_prefix} Failed to re-cache discovered_apps_metadata: {e_cache}")
        
        return discovered_apps_metadata

    except Exception as e:
        logger.error(f"{log_prefix} Unexpected error rebuilding apps metadata: {e}", exc_info=True)
        return {}


# Custom exception for retry logic
class ChatNotFoundError(Exception):
    """Custom exception to trigger Celery retry when a chat is not found in the database."""
    pass


async def _update_user_task_execution_state(
    request_data: AskSkillRequest,
    directus_service: Optional[DirectusService],
    *,
    ai_execution_state: str,
    status: Optional[str] = None,
    blocked_reason_code: Optional[str] = None,
    completed_at: Optional[int] = None,
) -> bool:
    """Best-effort product task state update for AI asks launched from Tasks V1."""
    user_task_id = getattr(request_data, "user_task_id", None)
    if not user_task_id or not directus_service:
        return True

    now = int(time.time())
    team_id = getattr(request_data, "team_id", None)
    if ai_execution_state == "running":
        claimed = await directus_service.user_task.claim_queued_ai_task_execution(
            user_task_id,
            request_data.user_id,
            team_id=team_id,
            now=now,
        )
        if not claimed:
            logger.info("User task %s is no longer queued; skipping delayed dispatch", user_task_id)
            return False
        return True

    patch: dict[str, Any] = {
        "ai_execution_state": ai_execution_state,
        "updated_at": now,
    }
    if status:
        patch["status"] = status
    if blocked_reason_code:
        patch["blocked_reason_code"] = blocked_reason_code
    if completed_at is not None:
        patch["completed_at"] = completed_at

    try:
        current_task = await directus_service.user_task.get_task(user_task_id, request_data.user_id, team_id)
        if not current_task:
            logger.warning("User task %s was not found while updating execution state", user_task_id)
            return False
        current_version = current_task.get("version")
        if current_version is None:
            logger.warning("User task %s has no version while updating execution state", user_task_id)
            return False
        updated_task = await directus_service.user_task.update_task_if_version(
            user_task_id,
            request_data.user_id,
            {**patch, "version": int(current_version)},
            int(current_version),
            team_id=team_id,
        )
        if not updated_task:
            logger.warning("User task %s changed before execution state update", user_task_id)
            return False
        logger.info(
            "[Task ID: %s] Updated user task %s execution state to %s",
            getattr(request_data, "message_id", "unknown"),
            user_task_id,
            ai_execution_state,
        )
        if status in {"blocked", "done"} or ai_execution_state in {"failed", "cancelled"}:
            await UserTaskQueueService(directus_service.user_task).admission_service.admit_available(
                request_data.user_id,
                team_id=team_id,
                now=now,
                preferred_chat_id=current_task.get("primary_chat_id"),
            )
        return True
    except Exception as exc:
        logger.warning(
            "Failed to update user task %s execution state to %s: %s",
            user_task_id,
            ai_execution_state,
            exc,
            exc_info=True,
        )
        return False


async def _finalize_user_task_execution(
    request_data: AskSkillRequest,
    directus_service: Optional[DirectusService],
) -> None:
    """Only explicit Task tools complete work; a finished reply ends its attempt."""
    user_task_id = getattr(request_data, "user_task_id", None)
    if not user_task_id or not directus_service:
        return

    try:
        team_id = getattr(request_data, "team_id", None)
        await finalize_user_task_turn(
            directus_service.user_task,
            task_id=user_task_id, user_id=request_data.user_id, chat_id=request_data.chat_id,
            team_id=team_id, now=int(time.time()),
        )
    except Exception as exc:
        logger.warning(
            "Failed to finalize user task %s inference attempt: %s",
            user_task_id,
            exc,
            exc_info=True,
        )


async def _update_user_task_execution_state_with_new_directus(
    request_data: AskSkillRequest,
    *,
    ai_execution_state: str,
    status: Optional[str] = None,
    blocked_reason_code: Optional[str] = None,
    completed_at: Optional[int] = None,
) -> None:
    """Update a product task from sync-wrapper failure paths with owned Directus lifecycle."""
    if not getattr(request_data, "user_task_id", None):
        return

    directus_service = DirectusService()
    try:
        await _update_user_task_execution_state(
            request_data,
            directus_service,
            ai_execution_state=ai_execution_state,
            status=status,
            blocked_reason_code=blocked_reason_code,
            completed_at=completed_at,
        )
    finally:
        await directus_service.close()


async def _was_task_cancelled(
    request_data: AskSkillRequest, task_id: str, *, after_soft_limit: bool = False,
) -> bool:
    """Recognize Stop even while Celery's REVOKED result is still in flight."""
    cache_service = CacheService()
    try:
        if await cache_service.get(cancellation_intent_key(
            request_data.user_id, request_data.chat_id, task_id,
        )):
            return True
    except Exception:
        logger.warning("[Task ID: %s] Cancellation intent unavailable", task_id, exc_info=True)
    finally:
        await cache_service.close()
    if celery_config.app.AsyncResult(task_id).state == TASK_STATE_REVOKED:
        return True
    if after_soft_limit:
        # The prefork child receives SIGUSR1 before the parent has recorded
        # REVOKED. A real soft deadline has no corresponding revocation.
        for _ in range(5):
            await asyncio.sleep(0.05)
            if celery_config.app.AsyncResult(task_id).state == TASK_STATE_REVOKED:
                return True
    return False


def _was_account_recovery_fenced(error: BaseException) -> bool:
    """Recognize an authoritative account deletion rejection through output wrappers."""
    seen: set[int] = set()
    current: BaseException | None = error
    while current is not None and id(current) not in seen:
        if isinstance(current, ChatRecoveryProtocolError):
            return current.status_code == 409 and current.code == "account_recovery_fenced"
        seen.add(id(current))
        current = current.__cause__
    return False


async def _mark_recovery_inference_failed(
    request_data: AskSkillRequest,
    task_id: str,
    failure_category: str,
) -> None:
    inference_task_id = request_data.resolved_recovery_inference_task_id()
    if not inference_task_id:
        return
    directus_service = DirectusService()
    try:
        if failure_category == "user_cancelled":
            from .stream_consumer import persist_cancelled_recovery_reply
            cache_service = CacheService()
            try:
                await persist_cancelled_recovery_reply(
                    request_data, task_id, directus_service, cache_service,
                )
            finally:
                await cache_service.close()
        await ChatRecoveryService(directus_service).execute(
            "mark_inference_failed",
            {
                "protocol_version": 1,
                "inference_task_id": inference_task_id,
                "delivery_task_id": task_id,
                "failure_category": failure_category,
            },
        )
    finally:
        await directus_service.close()


async def _clear_stopped_parent_wait(request_data: AskSkillRequest) -> None:
    """The parent will not continue after this failure, so its waiting data goes at once."""
    if not request_data.parent_id:
        return
    cache_service = CacheService()
    try:
        context = await load_sub_chat_wait(cache_service, sub_chat_pending_key(request_data.parent_id))
        # A newer wait of the same parent belongs to other helpers and stays.
        if context is not None and request_data.chat_id in sub_chat_wait_child_ids(context):
            await clear_sub_chat_wait(
                cache_service, request_data.parent_id, sub_chat_wait_child_ids(context),
            )
    finally:
        await cache_service.close()


async def _mark_sub_chat_terminal_failure(
    request_data: AskSkillRequest,
    task_id: str,
    *,
    cancelled: bool,
    pause_parent: bool = False,
) -> None:
    """Settle child lifecycle; a required durable-save failure stops synthesis."""
    if not request_data.orchestration_id:
        return
    if not request_data.is_sub_chat:
        directus_service = DirectusService()
        try:
            await SubChatOrchestrationService(directus_service).execute(
                "transition_root",
                {
                    "protocol_version": 1,
                    "orchestration_id": request_data.orchestration_id,
                    "hashed_user_id": request_data.user_id_hash,
                    "state": "cancelled" if cancelled else "failed",
                },
            )
        finally:
            await directus_service.close()
        return
    if pause_parent:
        directus_service = DirectusService()
        try:
            await SubChatOrchestrationService(directus_service).execute(
                "transition_child", {
                    "protocol_version": 1,
                    "orchestration_id": request_data.orchestration_id,
                    "hashed_user_id": request_data.user_id_hash,
                    "child_chat_id": request_data.chat_id,
                    "state": "failed",
                },
            )
        finally:
            await directus_service.close()
        await _clear_stopped_parent_wait(request_data)
        return
    from backend.apps.ai.tasks.stream_consumer import (
        _record_sub_chat_completion_and_maybe_continue_parent,
    )

    cache_service = CacheService()
    try:
        await cache_service.client
        await _record_sub_chat_completion_and_maybe_continue_parent(
            cache_service=cache_service,
            request_data=request_data,
            task_id=task_id,
            summary=(
                "Sub-chat was cancelled before completion."
                if cancelled
                else "Sub-chat failed before completion."
            ),
            log_prefix=f"[Task ID: {task_id}]",
            terminal_state="cancelled" if cancelled else "failed",
        )
    finally:
        await cache_service.close()


async def _publish_recovery_output_pause(request_data: AskSkillRequest, task_id: str) -> None:
    """Tell capable clients that dependent work stopped at the durable-save gate."""
    cache_service = CacheService()
    try:
        root_chat_id = admission_chat_id(request_data)
        await cache_service.publish_event(f"chat_stream::{root_chat_id}", {
            "type": "recovery_output_paused", "chat_id": root_chat_id,
            "child_chat_id": request_data.chat_id if request_data.is_sub_chat else None,
            "user_id_uuid": request_data.user_id,
            "user_id_hash": request_data.user_id_hash,
            "message_id": request_data.message_id,
            "task_id": task_id,
            "reason_code": "durable_output_unavailable",
        })
    finally:
        await cache_service.close()


async def _finalize_legacy_cutover_admission(
    request_data: AskSkillRequest,
    inference_completed: bool,
) -> None:
    task_identity = request_data.legacy_cutover_task_id
    if not task_identity:
        return
    operation = (
        "mark_legacy_inference_completed"
        if inference_completed
        else "release_legacy_inference"
    )
    directus_service = DirectusService()
    try:
        await ChatRecoveryService(directus_service).execute(
            operation,
            {"protocol_version": 1, "task_identity": task_identity},
        )
    finally:
        await directus_service.close()


class RecoveryCheckpointPersistenceError(RuntimeError):
    """A required client-key-sealed checkpoint was not durably saved."""


async def _compress_for_selected_model(
    *,
    task_id: str,
    request_data: AskSkillRequest,
    selected_model_id: str,
    cache_service: CacheService,
    encryption_service: EncryptionService,
    user_vault_key_id: str,
    secrets_manager: SecretsManager,
    directus_service: DirectusService | None = None,
) -> bool:
    """Compress once the actual main model is known; failures remain non-fatal."""
    if not request_data.message_history or request_data.is_external:
        return False

    history = request_data.model_dump(mode="json")["message_history"]
    admin_threshold = await get_admin_compression_threshold(cache_service, request_data.user_id)
    threshold = model_compression_threshold(
        selected_model_id, celery_config.config_manager, threshold_override=admin_threshold
    )
    recovery_checkpoint_fixture = False
    if os.getenv("OPENMATES_STORAGE_CAPACITY_FIXTURES") == "true":
        from backend.shared.testing.mock_context import get_mock_group, is_mock_active
        if is_mock_active() and get_mock_group() == "storage_capacity_v1" \
                and any("STORAGE_CAPACITY_SCENARIO:recovery_checkpoint" in msg.content
                        for msg in request_data.message_history if msg.role == "user"):
            threshold = 1
            recovery_checkpoint_fixture = True
    if admin_threshold is not None:
        logger.info("[Task ID: %s] Using admin compression threshold: %s tokens", task_id, threshold)
    if not should_compress(history, threshold):
        logger.info(
            "[Task ID: %s] Model-aware compression skipped for %s (threshold=%s)",
            task_id,
            selected_model_id,
            threshold,
        )
        return False

    # The selected answer model determines whether the separate summary price
    # is active. Workflows, anonymous turns and orchestrated subchats keep
    # their existing bundled compression and budget behavior.
    summary_billing = None
    from backend.apps.ai.processing.main_processor import _normal_chat_cache_pricing_scope
    if (_normal_chat_cache_pricing_scope(request_data)
            and selected_main_cache_tariff_active(selected_model_id)):
        summary_billing = SummaryBillingOperation(task_id=task_id, request_data=request_data)

    channel = f"ai_typing_indicator_events::{request_data.user_id_hash}"
    if request_data.user_id_hash:
        await cache_service.publish_event(channel, {
            "type": "chat_compression_started",
            "event_for_client": "chat_compression_started",
            "task_id": task_id,
            "chat_id": request_data.chat_id,
            "user_id_uuid": request_data.user_id,
            "user_id_hash": request_data.user_id_hash,
        })

    try:
        with ai_phase_span("compression"):
            result = await compress_chat_history(
                message_history=history,
                task_id=task_id,
                secrets_manager=secrets_manager,
                compression_threshold=threshold,
                force=recovery_checkpoint_fixture,
                **({"billing_operation": summary_billing} if summary_billing else {}),
            )
    except (SummaryBillingLimitError, SummaryBillingUnsupportedFallbackError):
        if summary_billing:
            await summary_billing.release_failed()
        logger.info("[Task ID: %s] Summary skipped before the next provider dispatch", task_id)
        return False
    except SummaryBillingDuplicateError:
        logger.warning("[Task ID: %s] Summary reservation already exists; no provider replay", task_id)
        return False
    except SummaryBillingAmbiguousError:
        logger.exception("[Task ID: %s] Summary cost is uncertain; hold retained for review", task_id)
        return False
    except SummaryBillingError:
        if summary_billing and summary_billing.dispatched:
            logger.exception("[Task ID: %s] Summary billing failed after dispatch; hold retained", task_id)
            return False
        raise
    if not result.was_compressed or not result.summary_content:
        if summary_billing:
            await summary_billing.release_failed()
        if result.error and request_data.user_id_hash:
            await cache_service.publish_event(channel, {
                "type": "chat_compression_completed",
                "event_for_client": "chat_compression_completed",
                "task_id": task_id,
                "chat_id": request_data.chat_id,
                "user_id_uuid": request_data.user_id,
                "user_id_hash": request_data.user_id_hash,
                "error": result.error,
            })
        return False

    if request_data.resolved_recovery_inference_task_id() and (
        not result.compressed_up_to_message_id or not result.covered_message_ids
    ):
        raise RecoveryCheckpointPersistenceError("Recovery checkpoint lacks a stable source message manifest")
    checkpoint_boundary = result.compressed_up_to_message_id or str(result.compressed_up_to_timestamp)
    summary_operation_identity = request_data.resolved_recovery_inference_task_id() or task_id
    summary_message_id = str(uuid.uuid5(
        uuid.NAMESPACE_URL, f"openmates:compression:{summary_operation_identity}:{checkpoint_boundary}",
    ))
    summary_receipt = None
    if summary_billing:
        try:
            summary_receipt = await summary_billing.record_intent(summary_message_id=summary_message_id)
        except SummaryBillingError as exc:
            raise RecoveryCheckpointPersistenceError("Summary billing intent was not durably recorded") from exc
    summary_timestamp = int(time.time())
    encrypted_summary, _ = await encryption_service.encrypt_with_user_key(
        result.summary_content,
        user_vault_key_id,
    )
    summary_cache_message = MessageInCache(
        id=summary_message_id,
        chat_id=request_data.chat_id,
        role="system",
        category=COMPRESSION_SUMMARY_CATEGORY,
        sender_name=None,
        encrypted_content=encrypted_summary,
        created_at=summary_timestamp,
        status="sent",
    )
    cache_messages = [summary_cache_message.model_dump_json()]
    compressed_history = [AIHistoryMessage(
        content=result.summary_content,
        role="system",
        category=COMPRESSION_SUMMARY_CATEGORY,
        created_at=summary_timestamp,
    )]
    for recent in result.recent_messages or []:
        recent_content = recent.get("content", "")
        recent_message_id = next(
            (value for value in (
                recent.get("message_id"), recent.get("client_message_id"), recent.get("id"),
            ) if isinstance(value, str) and value),
            None,
        )
        encrypted_recent, _ = await encryption_service.encrypt_with_user_key(
            recent_content,
            user_vault_key_id,
        )
        cache_messages.append(MessageInCache(
            id=recent_message_id or f"recent_{uuid.uuid4().hex[:8]}",
            chat_id=request_data.chat_id,
            role=recent.get("role", "user"),
            category=recent.get("category"),
            sender_name=recent.get("sender_name"),
            encrypted_content=encrypted_recent,
            created_at=recent.get("created_at", summary_timestamp),
            status="sent",
        ).model_dump_json())
        compressed_history.append(AIHistoryMessage(
            message_id=recent_message_id,
            content=recent_content,
            role=recent.get("role", "user"),
            category=recent.get("category"),
            sender_name=recent.get("sender_name"),
            created_at=recent.get("created_at", summary_timestamp),
        ))

    if request_data.resolved_recovery_inference_task_id():
        if directus_service is None:
            raise RecoveryCheckpointPersistenceError("Checkpoint lacks durable recovery service")
        try:
            await _persist_sealed_typed_output(
                directus_service=directus_service,
                request_data=request_data,
                cache_service=cache_service,
                inference_task_id=request_data.resolved_recovery_inference_task_id(),
                subject_id=summary_message_id,
                output_kind="checkpoint", output_version=1,
                content={
                    "summary_message_id": summary_message_id,
                    "summary_content": result.summary_content,
                    "compressed_message_count": result.compressed_message_count,
                    "summary_token_estimate": result.summary_token_estimate,
                    "compressed_up_to_timestamp": result.compressed_up_to_timestamp,
                    "compressed_up_to_message_id": result.compressed_up_to_message_id,
                    "covered_message_ids": result.covered_message_ids,
                },
            )
        except Exception as exc:
            raise RecoveryCheckpointPersistenceError("Checkpoint recovery save failed") from exc

    try:
        await cache_service.set_ai_messages_history(
            user_id=request_data.user_id,
            chat_id=request_data.chat_id,
            encrypted_messages_json_list=cache_messages,
        )
    except Exception as exc:
        if summary_billing and summary_billing.intent_recorded:
            raise RecoveryCheckpointPersistenceError("Summary checkpoint application failed after billing intent") from exc
        raise
    from backend.shared.python_utils.recent_work_summary_client import rebind_private_async_tool_history_after_compression
    request_data.message_history = rebind_private_async_tool_history_after_compression(
        request_data, compressed_history,
    )
    if summary_billing and summary_receipt is not None:
        try:
            await summary_billing.settle(receipt=summary_receipt)
        except SummaryBillingAmbiguousError:
            logger.exception("[Task ID: %s] Summary settlement pending; durable intent and hold retained", task_id)
    logger.info(
        "[Task ID: %s] Model-aware compression for %s replaced %s messages with %s context messages",
        task_id,
        selected_model_id,
        len(history),
        len(compressed_history),
    )
    if request_data.user_id_hash:
        await cache_service.publish_event(channel, {
            "type": "chat_compression_completed",
            "event_for_client": "chat_compression_completed",
            "task_id": task_id,
            "chat_id": request_data.chat_id,
            "user_id_uuid": request_data.user_id,
            "user_id_hash": request_data.user_id_hash,
            "compressed_message_count": result.compressed_message_count,
            "summary_token_estimate": result.summary_token_estimate,
            "compressed_up_to_timestamp": result.compressed_up_to_timestamp,
            "compressed_up_to_message_id": result.compressed_up_to_message_id,
            "covered_message_ids": result.covered_message_ids,
            "summary_message_id": summary_message_id,
            "summary_content": result.summary_content,
        })
    return True


def _start_warm_project_attach(request_data: Any, cache_service: Any, directus_service: Any,
                               secrets_manager: Any) -> tuple[asyncio.Task, Any]:
    """Start preparing the warm Project sandbox attach for this claimed turn."""
    from backend.core.api.app.services.project_sandbox_service import ProjectSandboxService

    sandbox = ProjectSandboxService(cache_service, directus_service, secrets_manager=secrets_manager)
    attach_task = asyncio.create_task(sandbox.prepare_warm_attach(
        user_id=request_data.user_id, chat_id=request_data.chat_id,
        project_id=request_data.active_project_focus["project_id"], trace_id=request_data.message_id,
    ))
    request_data._project_warm_attach = attach_task
    _owned_metadata_tasks.get().append(attach_task)
    return attach_task, sandbox


def _start_warm_project_reads(request_data: Any, cache_service: Any, directus_service: Any,
                              secrets_manager: Any) -> None:
    """Start a warm edit's attach and staged file read right after the claim.

    They used to wait for the chat setup reads. The staged read is still used
    only after its full re-check, and only when the turn's routing still names
    the same path for the same focus; otherwise the edit reads afresh.
    """
    from backend.apps.ai.processing.project_edit_prefetch import (
        WARM_EDIT_ROUTING_FIELDS, closed_warm_target_path, prepare_warm_named_read, warm_project_edit_path,
    )
    from backend.shared.python_utils import turn_timeline

    if (_owned_metadata_tasks.get() is None or getattr(request_data, "_project_warm_attach", None) is not None
            or not warm_project_edit_path(request_data.model_dump(include=WARM_EDIT_ROUTING_FIELDS))):
        return
    focus = request_data.active_project_focus
    target_path = closed_warm_target_path(request_data, focus)
    attach_task, sandbox = _start_warm_project_attach(request_data, cache_service, directus_service, secrets_manager)
    if target_path:
        early_read = asyncio.create_task(prepare_warm_named_read(
            request_data, focus, target_path, attach_task, sandbox,
        ))
        request_data._project_warm_read = early_read
        _owned_metadata_tasks.get().append(early_read)
    turn_timeline.mark("worker_warm_reads_started")


def _defers_active_summary(request_data: Any) -> bool:
    """True for a warm Project edit, whose routing skips the related-summary reads."""
    from backend.apps.ai.processing.project_edit_prefetch import (
        WARM_EDIT_ROUTING_FIELDS, warm_project_edit_path,
    )
    return bool(request_data.active_project_focus) and warm_project_edit_path(
        request_data.model_dump(include=WARM_EDIT_ROUTING_FIELDS)) is not None


async def _drain_preparation_tasks(*tasks):
    """Cancel and await every pending preparation job on all exit paths."""
    pending = [task for task in tasks if task is not None]
    for task in pending:
        if not task.done():
            task.cancel()
    if pending:
        await asyncio.gather(*pending, return_exceptions=True)


async def _settle_metadata_before_finalize(*tasks, timeout: float = 8.0) -> None:
    """Let the background metadata write finish before finalizing; log failures."""
    pending = [task for task in tasks if task is not None and not task.done()]
    if pending:
        await asyncio.wait(pending, timeout=timeout)
    for task in tasks:
        if task is not None and task.done() and not task.cancelled() and task.exception():
            logger.warning("Background metadata persistence failed (%s)", type(task.exception()).__name__)


@asynccontextmanager
async def _overlap_preparation(operation):
    """Join a preparation write and drain it when preparation exits early."""
    task = asyncio.create_task(operation) if operation is not None else None
    try:
        yield task
    finally:
        if task:
            if not task.done():
                task.cancel()
            await asyncio.gather(task, return_exceptions=True)


async def _load_available_mates(cache_service) -> List[MateConfig]:
    """Read cached Mate metadata while other independent preparation runs."""
    if cache_service is not None:
        try:
            cached = await cache_service.get_mates_configs()
            if cached:
                return cached
        except Exception:
            logger.warning("Cached Mate configuration unavailable; reloading from disk", exc_info=True)
    mates = await asyncio.to_thread(load_mates_config)
    if not mates:
        raise RuntimeError("mates/ directory not found, empty, or invalid.")
    if cache_service is not None:
        try:
            await cache_service.set_mates_configs(mates)
        except Exception:
            logger.warning("Failed to cache Mate configuration", exc_info=True)
    return mates


# Optional admin debug writes must never hold a visible response or queued
# handoff indefinitely. Their budget starts when the task is created, so a
# provider stream does not reset the deadline after it returns.
_OPTIONAL_DEBUG_CACHE_BUDGET_S = 0.3
_OPTIONAL_DEBUG_CANCEL_GRACE_S = 0.05


def _consume_optional_debug_result(task):
    try:
        task.result()
    except BaseException:
        pass


async def _settle_optional_debug_cache(task, started_at, *, wait_for_budget, write_cancelled=None):
    """Join within the creation-time budget, then cancel and drain briefly."""
    if task is None:
        return
    status = "complete"
    try:
        remaining = max(0.0, started_at + _OPTIONAL_DEBUG_CACHE_BUDGET_S - time.monotonic())
        if wait_for_budget and remaining and not task.done():
            await asyncio.wait({task}, timeout=remaining)
        if task.done():
            try:
                result = task.result()
                status = result if isinstance(result, str) and result in {"saved", "not_saved", "failed"} else "complete"
            except asyncio.CancelledError:
                status = "cancelled"
            except Exception:
                status = "failed"
            return
        if write_cancelled is not None:
            write_cancelled.set()
        task.cancel()
        await asyncio.wait({task}, timeout=_OPTIONAL_DEBUG_CANCEL_GRACE_S)
        if task.done():
            _consume_optional_debug_result(task)
            status = "deadline_cancelled" if wait_for_budget else "exit_cancelled"
        else:
            # The writer normally propagates cancellation. A bounded grace
            # keeps even a cancellation-resistant dependency off the handoff.
            task.add_done_callback(_consume_optional_debug_result)
            status = "cancel_pending"
    except asyncio.CancelledError:
        if write_cancelled is not None:
            write_cancelled.set()
        task.cancel()
        await asyncio.wait({task}, timeout=_OPTIONAL_DEBUG_CANCEL_GRACE_S)
        if task.done():
            _consume_optional_debug_result(task)
        else:
            task.add_done_callback(_consume_optional_debug_result)
        status = "caller_cancelled"
        raise
    finally:
        logger.info("[PRE_MAIN] stage=debug_cache status=%s elapsed_ms=%.1f",
                    status, (time.monotonic() - started_at) * 1000)


_owned_summary_tasks: ContextVar[list | None] = ContextVar("owned_summary_tasks", default=None)
_owned_metadata_tasks: ContextVar[list | None] = ContextVar("owned_metadata_tasks", default=None)


_owned_live_speech: ContextVar[list | None] = ContextVar("owned_live_speech", default=None)


def _owns_live_speech(function):
    """Drain call output after the complete shared pre/main/post pipeline.

    The AI worker slot remains owned until the bounded audio drain finishes;
    canonical persistence, final output and postprocessing are already done.
    Every exceptional/early exit still closes any open provider transport.
    """
    @wraps(function)
    async def owned(*args, **kwargs):
        owners = []
        token = _owned_live_speech.set(owners)
        try:
            result = await function(*args, **kwargs)
            if owners:
                await asyncio.gather(*(owner.wait() for owner in owners))
            return result
        finally:
            if owners:
                await asyncio.gather(*(owner.cancel() for owner in owners), return_exceptions=True)
            _owned_live_speech.reset(token)
    return owned


def _owns_optional_metadata(function):
    """Metadata cannot retain transports on rejection, cancellation or failure."""
    @wraps(function)
    async def owned(*args, **kwargs):
        tasks = []
        token = _owned_metadata_tasks.set(tasks)
        try:
            return await function(*args, **kwargs)
        finally:
            await _drain_preparation_tasks(*tasks)
            _owned_metadata_tasks.reset(token)
    return owned


def _owns_deferred_summary(function):
    """Keep delayed writes owned across preparation, inference and early exits."""
    @wraps(function)
    async def owned(*args, **kwargs):
        tasks = []
        token = _owned_summary_tasks.set(tasks)
        try:
            result = await function(*args, **kwargs)
            # Early normal returns still finish the active-summary marker.
            if tasks:
                await asyncio.gather(*tasks)
            return result
        finally:
            await _drain_preparation_tasks(*tasks)
            _owned_summary_tasks.reset(token)
    return owned


async def _join_deferred_summary():
    tasks = _owned_summary_tasks.get() or []
    if tasks:
        await asyncio.gather(*tasks)


def _can_defer_summary_join(request, preprocessing, stage_one_snapshot, user_overrides):
    """A fresh complete scope and current-turn route exclude summary consumers."""
    return bool(
        _can_overlap_first_turn_reads(request, stage_one_snapshot, user_overrides)
        and getattr(preprocessing, "context_fast_path", False)
        and getattr(preprocessing, "plain_prose_response", False) is True
        and getattr(preprocessing, "selected_app_ids", None) == []
        and not any(getattr(preprocessing, key, None) for key in (
            "relevant_app_skills", "relevant_focus_modes", "load_app_settings_and_memories",
            "relevant_rules", "relevant_workflows", "relevant_related_work", "relevant_embedded_previews",
        ))
    )


async def _time_setup_stage(stage: str, task_id: str, operation):
    started = time.monotonic()
    try:
        return await operation
    finally:
        logger.info("[Task ID: %s] [PRE_MAIN] stage=%s elapsed_ms=%.1f",
                    task_id, stage, (time.monotonic() - started) * 1000)


def _can_overlap_first_turn_reads(request_data, stage_one_snapshot, user_overrides=None,
                                  *, allow_pending_details=False):
    """Require an empty admission proof, or defer only a safe pending candidate."""
    if not stage_one_snapshot or not request_data.message_history:
        return False
    message = request_data.message_history[-1]
    if message.role != "user" or message.message_id != request_data.message_id:
        return False
    if any(getattr(request_data, flag, False) for flag in (
        "is_external", "is_incognito", "is_anonymous", "is_sub_chat", "is_async_skill_continuation",
        "is_focus_mode_continuation", "is_app_settings_memories_continuation",
        "is_connected_account_permission_continuation", "is_sub_chat_continuation",
    )):
        return False
    # Parsing happens after config/artifact preparation. Unknown mentions keep the
    # original ordering even if they later prove harmless.
    if "@" in (message.content or "") or "@" in (request_data.current_user_content or ""):
        return False
    if user_overrides and user_overrides.has_overrides:
        return False
    if any(getattr(request_data, key, None) for key in (
        "legacy_cutover_task_id", "preprocessing_resume_ref", "user_task_id", "team_id",
    )):
        return False
    from backend.apps.ai.processing.preprocessor import (
        _simple_context_fast_path, _stage_one_project_none_candidate,
    )
    routing = stage_one_snapshot.get("routing")
    if _simple_context_fast_path(request_data, routing, user_overrides):
        return True
    if not allow_pending_details:
        return False
    admission = getattr(request_data, "admission_context", None)
    # Pending details grant no authority. They only let the summary wait until
    # the mandatory details phase gives us a complete, fresh scope decision.
    if not isinstance(admission, dict) or admission.get("scope_complete") is True:
        return False
    if any(getattr(request_data, key, None) for key in (
        "accepted_plan_context", "custom_rule_documents", "memory_catalog", "project_focus_documents",
        "project_context_documents", "mentioned_settings_memories_cleartext",
    )):
        return False
    return _stage_one_project_none_candidate(request_data, routing, user_overrides)


async def _prepare_artifact_context(
    request_data: AskSkillRequest, task_id: str, cache_service: CacheService,
    encryption_service: EncryptionService, directus_service: DirectusService,
    user_vault_key_id: Optional[str],
) -> None:
    """Read the full historical ledger for every turn before preprocessing."""
    # Even an empty first message cannot prove that the chat has no encrypted
    # historical refs; admission_context only proves Project/context scope.
    recovered_inline_artifacts = await recover_inline_upload_artifacts(
        cache_service=cache_service,
        chat_id=request_data.chat_id,
        message_history=request_data.message_history,
    )
    current_artifact_index = {
        **recovered_inline_artifacts,
        **(request_data.embed_file_path_index or {}),
    }
    request_data.embed_file_path_index = await load_and_merge_artifact_ledger(
        cache_service=cache_service,
        encryption_service=encryption_service,
        user_vault_key_id=user_vault_key_id,
        user_id_hash=request_data.user_id_hash,
        chat_id=request_data.chat_id,
        current_index=current_artifact_index,
        persist=not request_data.is_incognito and not request_data.is_external,
    ) or None
    ledger_artifact_index = dict(request_data.embed_file_path_index or {})
    try:
        request_data.embed_file_path_index = await asyncio.wait_for(
            enrich_historical_image_aliases(
                artifact_index=request_data.embed_file_path_index,
                cache_service=cache_service,
                directus_service=directus_service,
                encryption_service=encryption_service,
                user_vault_key_id=user_vault_key_id,
                user_id=request_data.user_id,
                user_id_hash=request_data.user_id_hash,
            ),
            timeout=5.0,
        ) or None
    except asyncio.TimeoutError:
        logger.warning("[Task ID: %s] Historical image alias metadata timed out; retaining canonical refs", task_id)
    if (request_data.embed_file_path_index != ledger_artifact_index
            and request_data.embed_file_path_index
            and not request_data.is_incognito and not request_data.is_external):
        try:
            await asyncio.wait_for(
                load_and_merge_artifact_ledger(
                    cache_service=cache_service, encryption_service=encryption_service,
                    user_vault_key_id=user_vault_key_id,
                    user_id_hash=request_data.user_id_hash, chat_id=request_data.chat_id,
                    current_index=request_data.embed_file_path_index,
                ), timeout=5.0,
            )
        except Exception as exc:
            logger.warning("[Task ID: %s] Historical image alias ledger refresh unavailable (%s)",
                           task_id, type(exc).__name__)
    request_data.historical_artifact_context = None
    if request_data.embed_file_path_index and user_vault_key_id:
        try:
            from backend.core.api.app.services.embed_service import EmbedService

            request_data.historical_artifact_context = await build_historical_artifact_context(
                embed_service=EmbedService(
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                ),
                user_vault_key_id=user_vault_key_id,
                current_user_content=request_data.current_user_content,
                artifact_index=request_data.embed_file_path_index,
                log_prefix=f"[Task ID: {task_id}] ",
            )
        except Exception as exc:
            logger.warning(
                "[Task ID: %s] Historical artifact context unavailable; continuing (%s)",
                task_id, type(exc).__name__,
            )


def _retain_main_processing_failure_category(
    result: dict[str, Any], debug_metadata: object,
) -> dict[str, Any]:
    """Preserve bounded stream outcomes for terminal notification classification."""
    from backend.apps.ai.utils.main_processing_failure import (
        MAIN_PROCESSING_FAILURE_MARKER, main_processing_failure_reason,
    )
    if isinstance(debug_metadata, dict):
        reason = main_processing_failure_reason({
            MAIN_PROCESSING_FAILURE_MARKER: True,
            "reason": debug_metadata.get("main_processing_failure_reason"),
        })
        if reason:
            result["failure_category"] = reason
    return result


def _orchestration_budget_failure_result(debug_metadata: object) -> dict[str, Any] | None:
    """Keep bounded orchestration stops on the existing structured failure path."""
    from backend.apps.ai.utils.main_processing_failure import (
        MAIN_PROCESSING_FAILURE_MARKER, main_processing_failure_reason,
    )
    if not isinstance(debug_metadata, dict):
        return None
    reason = main_processing_failure_reason({
        MAIN_PROCESSING_FAILURE_MARKER: True,
        "reason": debug_metadata.get("main_processing_failure_reason"),
    })
    messages = {
        "orchestration_budget_limit": "Research stopped at its orchestration credit limit.",
        "orchestration_output_limit": "Research stopped before its delegated report was complete.",
    }
    if reason not in messages:
        return None
    return {
        "status": "main_processing_failed", "failure_reason": reason,
        "reason": "MainProcessingFailure", "message": messages[reason],
        "preprocessing_summary": {}, "main_processing_output": None, "postprocessing_summary": {},
        "interrupted_by_soft_time_limit": False, "interrupted_by_revocation": False,
        "_celery_task_state": "FAILURE",
    }


async def _consume_sub_chat_recovery_children(
    request_data: AskSkillRequest, task_id: str,
    cache_service: CacheService, directus_service: DirectusService,
) -> None:
    """Consume admitted source batches before releasing any private child context."""
    if not request_data.recovery_preflight_id or not request_data.orchestration_id:
        raise RequiredRecoveryOutputError("Parent continuation lacks durable child recovery identity")
    from .stream_consumer import _load_sub_chat_consumption_authority
    source_tasks = await _load_sub_chat_consumption_authority(cache_service, task_id, request_data)
    if source_tasks is None:
        raise RequiredRecoveryOutputError("Parent continuation lacks trusted child consumption authority")
    recovery_service = ChatRecoveryService(directus_service)
    for child_chat_id in request_data.recovery_consumed_child_ids:
        await recovery_service.execute("mark_child_parent_consumed", {
            "protocol_version": 1,
            "hashed_user_id": request_data.user_id_hash,
            "child_chat_id": child_chat_id,
            "root_chat_id": request_data.root_chat_id or request_data.chat_id,
            "continuation_task_id": source_tasks[child_chat_id],
        })
    # Partial consumption is safely idempotent; preserve every context on failure.
    for child_chat_id in request_data.recovery_consumed_child_ids:
        if not await cache_service.release_active_ai_child_context(
            request_data.user_id_hash, child_chat_id,
        ):
            raise RequiredRecoveryOutputError("Parent consumed child but its working context could not be released")


@_owns_live_speech
@project_daemon_connection_scope()
@_owns_deferred_summary
@_owns_optional_metadata
async def _async_process_ai_skill_ask_task(
    task_id: str, # task_id is still needed
    request_data: AskSkillRequest,
    skill_config: AskSkillDefaultConfig,
    completion_timing: Optional[AICompletionTiming] = None,
    legacy_batch_proof: Optional[dict] = None,
    stage_one_routing_ref: Optional[str] = None,
    direct_project_claim: Optional["WarmProjectClaim"] = None,
    direct_chat_claim: Optional["WarmProjectClaim"] = None,
    warm_broker_fallback: Optional["WarmBrokerFallbackClaim"] = None,
):
    """
    Asynchronous core logic for processing the AI skill ask task.
    Initializes services and performs the main processing steps.
    Returns a dictionary with processing results and status flags.
    """
    # Worker-local elapsed budget only; waiting speech still starts at the
    # existing validated consumer boundary, never during preprocessing.
    voice_waiting_started_at = time.monotonic()
    voice_opening_task = None
    logger.info(f"[Task ID: {task_id}] Async task execution started.")
    from backend.shared.python_utils import turn_timeline

    turn_timeline.bind_request(request_data)
    turn_timeline.mark("worker_task_started")
    from backend.apps.ai.tasks.warm_project_turn import warm_chat_transport_enabled

    if warm_chat_transport_enabled():
        from backend.apps.ai.tasks.warm_chat_reply import saved_warm_chat_scope

        saved_warm_chat_scope(request_data, trace="worker")
    # Open the turn's decision connection while context loads (no user content).
    from backend.apps.ai.processing.jev_decisions import start_turn_decision_warmup
    start_turn_decision_warmup()
    from backend.apps.ai.processing.stage_one_handoff import request_fingerprint, load_stage_one
    routing_fingerprint = (request_fingerprint(request_data.model_dump(mode="json"), skill_config.model_dump(mode="json"))
                           if stage_one_routing_ref else "")
    stage_one_snapshot = None
    routing_context_task = None
    fixed_active_input_reply = False
    independent_reply = False
    # Phase transition JSON is stored as an encrypted system message for chat UI.
    # The phase state is supplied separately, so these notices need no model role.
    request_data.message_history = filter_focus_phase_history(
        request_data.message_history, chat_id=request_data.chat_id,
    )
    # These fields are client-constructible on the request model, so never trust
    # their inbound values. Only a validated marker below may repopulate them.
    request_data.live_mock_mode = None
    request_data.live_mock_group = None

    # Local flags for interruption, to be returned
    task_was_revoked = False
    task_was_soft_limited = False

    # --- Initialize services ---
    # PERFORMANCE OPTIMIZATION: Use worker-level cache service for connection pooling
    # This eliminates ~100-200ms of Redis connection overhead per task
    secrets_manager = None
    cache_service_instance = None
    directus_service_instance = None
    encryption_service_instance = None

    try:
        with ai_phase_span("setup"):
            secrets_manager = SecretsManager()
            # Vault initialization and the Redis pool use independent connections.
            # Join both before constructing the services used to claim this turn.
            async with _overlap_preparation(secrets_manager.initialize()) as vault_ready:
                try:
                    from backend.core.api.app.tasks.celery_config import get_worker_cache_service
                    cache_service_instance = await get_worker_cache_service()
                    logger.info(f"[Task ID: {task_id}] Using worker-level CacheService (connection pooling)")
                except Exception as e:
                    logger.warning(f"[Task ID: {task_id}] Could not get worker-level CacheService ({e}), creating new instance")
                    cache_service_instance = CacheService()
                    await cache_service_instance.client
                    logger.info(f"[Task ID: {task_id}] CacheService initialized (new instance)")
                await vault_ready
            logger.info(f"[Task ID: {task_id}] SecretsManager initialized.")

            encryption_service_instance = EncryptionService(
                cache_service=cache_service_instance
            )
            logger.info(f"[Task ID: {task_id}] EncryptionService initialized.")

            directus_service_instance = DirectusService(
                cache_service=cache_service_instance,
                encryption_service=encryption_service_instance
            )
            logger.info(f"[Task ID: {task_id}] DirectusService initialized.")

        # The direct delivery and its broker fallback can both reach setup.
        # Only the durable winner may publish focus, queue or inference effects.
        early_recovery_claim = None
        warm_claim = direct_project_claim or direct_chat_claim or warm_broker_fallback
        if warm_claim is not None:
            early_recovery_claim = await warm_claim.execute(directus_service_instance, request_data, task_id)
            if not early_recovery_claim.get("claimed"):
                return _recovery_unclaimed_result(early_recovery_claim)
            if direct_project_claim is not None:
                # A claimed warm edit starts its live credit check now, beside the setup;
                # preprocessing joins this one check instead of starting its own.
                from backend.apps.ai.processing.preprocessor import start_early_credit_check
                start_early_credit_check(request_data, cache_service_instance, directus_service_instance,
                                         encryption_service_instance)
                from backend.apps.ai.processing.chat_orchestration_hooks import start_early_orchestration_reads
                start_early_orchestration_reads(request_data, cache_service_instance, encryption_service_instance,
                                                directus_service_instance)

        from backend.shared.python_utils.voice_call_admission import voice_dispatch_or_text
        voice_binding = await voice_dispatch_or_text(cache_service_instance, request_data)
        request_data._call_owns_speech = bool(voice_binding and voice_binding.warm_speech)
        from backend.shared.python_utils.fast_voice_settings import fast_voice_model

        opening_model = fast_voice_model() if voice_binding and voice_binding.spoken else None
        # The registry retains the client's concurrent-turn capability even
        # when this spoken turn uses the fast opening in place of state clips.
        request_data._voice_state_cues = bool(voice_binding and voice_binding.state_cues and not opening_model)

        if not getattr(request_data, "active_input_parallel_source", None):
            from backend.apps.ai.tasks.async_skill_continuation import claim_queued_turn_as_latest
            await claim_queued_turn_as_latest(cache_service_instance, request_data)

        from backend.shared.python_utils.focus_continuation_history import bind_focus_execution
        await bind_focus_execution(cache_service_instance, request_data, task_id)

        # The assistant never answers about a PDF before it finished processing
        # (feature.pdf-processing: readiness.complete-before-answer).
        if request_data.embed_file_path_index:
            from backend.shared.python_utils.pdf_turn_gate import wait_for_pdfs_final

            _last_user = next(
                (m.content for m in reversed(request_data.message_history) if m.role == "user"), ""
            )
            await wait_for_pdfs_final(
                cache_service=cache_service_instance,
                encryption_service=encryption_service_instance,
                user_id=request_data.user_id,
                embed_ids=list(request_data.embed_file_path_index.values()),
                current_turn_embed_ids=[
                    embed_id for ref, embed_id in request_data.embed_file_path_index.items()
                    if isinstance(_last_user, str) and ref in _last_user
                ],
                log_prefix=f"[Task ID: {task_id}] [pdf.gate]",
            )

        # Project Focus checks before the first model call reuse this request's
        # authorized rows; the main processor closes the scope before the model loop.
        from backend.core.api.app.services.focus_read_memo import open_pre_model_focus_reads
        focus_memo = open_pre_model_focus_reads()
        if (warm_rows := getattr(request_data, "_warm_focus_rows", None)) is not None:
            # Rows a warm session authorized at unchanged rights epochs, for the exact live focus entry.
            focus_memo.put(*warm_rows)

        stage_one_snapshot = await _time_setup_stage("stage_one_load", task_id, load_stage_one(
            cache=cache_service_instance, encryption=encryption_service_instance,
            request=request_data, directus=directus_service_instance, task_id=task_id, fingerprint=routing_fingerprint,
            reference=stage_one_routing_ref,
        ))
        from backend.shared.python_utils.recent_work_summary_client import restore_private_context_payload, bind_restored_context_turn, restore_async_tool_completion_message
        from backend.shared.python_utils.recent_work_summary_cache import PRIVATE_CONTEXT_FIELDS
        transient = await _time_setup_stage("private_restore", task_id,
                                                   restore_private_context_payload(request_data.model_dump()))
        if request_data.same_turn_batch_id:
            from backend.apps.ai.tasks.same_turn_skill_barrier import (
                unpack_private_checkpoint, verify_resume_recovery_identity,
            )
            try:
                original_payload, restored_checkpoint = unpack_private_checkpoint(
                    transient.get("same_turn_request"),
                )
            except RuntimeError:
                original_payload, restored_checkpoint = None, None
            if not isinstance(original_payload, dict) or any(
                original_payload.get(key) != getattr(request_data, key)
                for key in ("user_id", "chat_id", "message_id")
            ):
                await _publish_recovery_output_pause(request_data, task_id)
                return {
                    "status": "same_turn_context_expired",
                    "preprocessing_summary": {}, "main_processing_output": None,
                    "postprocessing_summary": {},
                    "interrupted_by_soft_time_limit": False,
                    "interrupted_by_revocation": False,
                    "_celery_task_state": "SUCCESS",
                }
            resume_envelope = request_data
            verify_resume_recovery_identity(original_payload, resume_envelope)
            request_data = AskSkillRequest.model_validate(original_payload)
            await prepare_saved_chat_turn(request_data, directus_service_instance)
            request_data.same_turn_batch_id = resume_envelope.same_turn_batch_id
            request_data.same_turn_slots = resume_envelope.same_turn_slots
            request_data.is_async_skill_continuation = True
            request_data.recovery_inference_task_id = (
                request_data.recovery_task_id or request_data.recovery_inference_task_id
            )
            request_data.recovery_task_id = None
            request_data.continuation_message_id = resume_envelope.continuation_message_id
            request_data.agentic_context_ref = resume_envelope.agentic_context_ref
            request_data.agentic_context_request_id = resume_envelope.agentic_context_request_id
            request_data.agentic_context_turn_id = resume_envelope.agentic_context_turn_id
            request_data.same_turn_checkpoint = restored_checkpoint
        bind_restored_context_turn(request_data, transient)
        restore_async_tool_completion_message(request_data, transient)
        if not request_data.same_turn_batch_id:
            for field in PRIVATE_CONTEXT_FIELDS:
                if field in {"async_tool_completion", "async_tool_history", "same_turn_request"}:
                    continue
                setattr(request_data, field, transient.get(field, None if field in {"accepted_plan_context", "design_source"} else []))

        if request_data.same_turn_batch_id:
            from backend.apps.ai.tasks.same_turn_skill_barrier import verify_resume_delivery, _set_once, _key
            valid_resume = await verify_resume_delivery(
                cache_service_instance, request_data, task_id,
            )
            if not valid_resume:
                latest = await cache_service_instance.get(
                    f"async_skill_latest_user_turn:{request_data.user_id}:{request_data.chat_id}"
                )
                if latest == request_data.message_id:
                    await _publish_recovery_output_pause(request_data, task_id)
                return {
                    "status": "same_turn_resume_unavailable",
                    "preprocessing_summary": {}, "main_processing_output": None,
                    "postprocessing_summary": {},
                    "interrupted_by_soft_time_limit": False,
                    "interrupted_by_revocation": False,
                    "_celery_task_state": "SUCCESS",
                }
            inference_id = request_data.recovery_inference_task_id
            if inference_id and request_data.recovery_preflight_id:
                resumed = await ChatRecoveryService(directus_service_instance).execute(
                    "resume_inference_for_skill", {
                        "protocol_version": 1, "inference_task_id": inference_id,
                        "delivery_task_id": task_id,
                        "step_id": request_data.same_turn_batch_id,
                    },
                )
                if not resumed.get("claimed"):
                    return _recovery_unclaimed_result(resumed)
            elif not await _set_once(
                cache_service_instance,
                _key(request_data.same_turn_batch_id, "worker_claim"), task_id,
            ):
                return {
                    "status": "duplicate_same_turn_delivery_ignored",
                    "preprocessing_summary": {}, "main_processing_output": None,
                    "postprocessing_summary": {},
                    "interrupted_by_soft_time_limit": False,
                    "interrupted_by_revocation": False,
                    "_celery_task_state": "SUCCESS",
                }
            # The dispatcher atomically reserves the active chat task for this
            # verified resume delivery, while recovery keeps the original
            # inference ID. Recent-work IPC must use the live delivery owner.
            object.__setattr__(request_data, "_verified_same_turn_delivery_task_id", task_id)

        from backend.apps.ai.tasks.async_skill_continuation import (
            claim_async_recovery_handoff, is_async_recovery_handoff_delivery,
        )
        if (request_data.is_async_skill_continuation and not request_data.same_turn_batch_id
                and is_async_recovery_handoff_delivery(request_data, task_id)):
            if not await claim_async_recovery_handoff(
                cache=cache_service_instance, directus=directus_service_instance,
                request=request_data, delivery_id=task_id,
            ):
                return _recovery_unclaimed_result({"state": "ASYNC_HANDOFF_UNAVAILABLE"})

        durable_claim_started = time.monotonic()
        if request_data.is_sub_chat_continuation and request_data.recovery_consumed_child_ids:
            await _consume_sub_chat_recovery_children(
                request_data, task_id, cache_service_instance, directus_service_instance,
            )

        if request_data.is_sub_chat:
            child_continuation = bool(
                request_data.is_sub_chat_continuation
                or request_data.is_focus_mode_continuation
                or request_data.is_app_settings_memories_continuation
                or request_data.is_connected_account_permission_continuation
                or request_data.is_async_skill_continuation
            )
            if not all((
                request_data.orchestration_id,
                request_data.root_chat_id,
                request_data.root_turn_id,
                request_data.orchestration_dispatch_token,
            )):
                raise RuntimeError("Sub-chat task is missing its durable orchestration envelope")
            child_claim = await SubChatOrchestrationService(directus_service_instance).execute(
                "claim_child",
                {
                    "protocol_version": 1,
                    "orchestration_id": request_data.orchestration_id,
                    "hashed_user_id": request_data.user_id_hash,
                    "child_chat_id": request_data.chat_id,
                    "dispatch_token": request_data.orchestration_dispatch_token,
                    "inference_task_id": task_id,
                    "is_continuation": child_continuation,
                },
            )
            if child_claim.get("depth") != request_data.sub_chat_depth:
                raise RuntimeError("Sub-chat task depth does not match its durable orchestration record")
            if not child_claim.get("claimed"):
                logger.info(
                    "[Task ID: %s] Skipping duplicate child delivery in state=%s",
                    task_id,
                    child_claim.get("state"),
                )
                return {
                    "status": "duplicate_sub_chat_task_ignored",
                    "preprocessing_summary": {},
                    "main_processing_output": None,
                    "postprocessing_summary": {},
                    "interrupted_by_soft_time_limit": False,
                    "interrupted_by_revocation": False,
                    "_celery_task_state": "SUCCESS",
                }
            if request_data.recovery_preflight_id and not request_data.is_sub_chat_continuation:
                first_message = request_data.message_history[0] if request_data.message_history else None
                if (first_message is None or first_message.role != "user"
                        or first_message.message_id != request_data.message_id):
                    raise RequiredRecoveryOutputError("Child prompt lacks stable recovery identity")
                await _persist_sealed_typed_output(
                    directus_service=directus_service_instance, request_data=request_data,
                    cache_service=cache_service_instance, inference_task_id=task_id,
                    subject_id=request_data.message_id, output_kind="message", output_version=1,
                    message_role="user",
                    content={"role": "user", "content": first_message.content,
                             "category": None, "model_name": None,
                             "created_at": first_message.created_at},
                )

        if request_data.recovery_task_id:
            if request_data.recovery_task_id != task_id:
                raise RuntimeError("Celery task ID does not match durable recovery task identity")
            claim = early_recovery_claim
            if claim is None:
                claim = await ChatRecoveryService(directus_service_instance).execute(
                    "claim_inference",
                    {"protocol_version": 1, "inference_task_id": task_id},
                )
            if not claim.get("claimed"):
                logger.info(
                    "[Task ID: %s] Skipping duplicate recovery task delivery in state=%s",
                    task_id,
                    claim.get("state"),
                )
                return _recovery_unclaimed_result(claim)
            if getattr(request_data, "active_input_parallel_source", None):
                if not await verify_independent_reply(cache_service_instance, request_data, task_id, claim):
                    raise RequiredRecoveryOutputError("Independent reply lost its durable admission")
                object.__setattr__(request_data, "_verified_independent_reply", True)
                independent_reply = is_independent_reply(request_data)
                # Use already-authorized conversation preceding the foreground,
                # plus the independent request. Never include a pending draft.
                user_message = next(
                    item for item in reversed(request_data.message_history)
                    if item.role == "user" and item.message_id == request_data.message_id
                )
                request_data.message_history = [*completed_context_before_source(
                    request_data.message_history, source_message_id=request_data.active_input_parallel_source_message,
                    message_id=request_data.message_id,
                ), user_message]
                request_data.current_chat_summary = None
            else:
                await _ack_running_recovery_queue_prefix(
                    request_data, task_id, cache_service_instance, directus_service_instance,
                )
            if request_data.active_input_reply:
                from backend.shared.python_utils.active_input_authority import verified_fixed_active_input_reply

                fixed_active_input_reply = await verified_fixed_active_input_reply(
                    cache_service_instance, request_data, task_id,
                )

        if ((request_data.team_id or request_data.is_incognito or request_data.recovery_task_id)
                and not (request_data.is_external or request_data.is_anonymous)):
            from backend.shared.python_utils.ai_task_cancellation import record_cancellation_scope
            from backend.shared.python_utils.volatile_embed_authority import active_volatile_ai_context

            volatile = active_volatile_ai_context.get() if request_data.is_incognito else None
            if not request_data.is_incognito or (volatile and volatile.session_nonce):
                await record_cancellation_scope(
                    cache_service_instance, chat_id=request_data.chat_id, task_id=task_id,
                    user_id=request_data.user_id, team_id=request_data.team_id,
                    session_nonce=volatile.session_nonce if volatile else None,
                    user_message_id=request_data.message_id if request_data.recovery_task_id else None,
                )

        user_task_claimed = await _update_user_task_execution_state(
            request_data,
            directus_service_instance,
            ai_execution_state="running",
            status="in_progress",
        )
        logger.info("[Task ID: %s] [PRE_MAIN] stage=durable_claim elapsed_ms=%.1f",
                    task_id, (time.monotonic() - durable_claim_started) * 1000)
        turn_timeline.mark("worker_claimed")
        if not request_data.user_task_id or user_task_claimed:
            from backend.core.api.app.services.chat_live_activity import record_phase

            await record_phase(cache_service_instance, request_data, task_id, "thinking", starts=True)
        if request_data.user_task_id and not user_task_claimed:
            return {
                "status": "stale_user_task_dispatch_ignored",
                "preprocessing_summary": {},
                "main_processing_output": None,
                "postprocessing_summary": {},
                "interrupted_by_soft_time_limit": False,
                "interrupted_by_revocation": False,
                "_celery_task_state": "SUCCESS",
            }
        from backend.apps.ai.processing.chat_turn_setup_reads import start_claimed_turn_reads

        routing_context_task = start_claimed_turn_reads(
            request_data, task_id, cache_service_instance, directus_service_instance,
            encryption_service_instance, owned_tasks=_owned_metadata_tasks.get(),
            warm_project=direct_project_claim is not None or warm_broker_fallback is not None,
        )

    except Exception as e:
        logger.error(f"[Task ID: {task_id}] Failed to initialize services: {e}", exc_info=True)
        
        # Notify the API via Redis stream that a fatal error occurred
        if cache_service_instance:
            try:
                error_payload = {
                    "type": "ai_message_chunk",
                    "task_id": task_id,
                    "chat_id": request_data.chat_id,
                    "full_content_so_far": f"Error: {str(e)}",
                    "is_final_chunk": True,
                    "error": True
                }
                await cache_service_instance.publish_event(f"chat_stream::{request_data.chat_id}", error_payload)
            except Exception:
                pass
                
        from backend.shared.python_utils.focus_continuation_history import (
            FocusContinuationAuthorityError,
        )
        if isinstance(e, FocusContinuationAuthorityError) and cache_service_instance:
            # The refusal stands (the continuation does not run), but the client
            # must learn the turn ended instead of waiting for a stream.
            await _publish_typing_ended(
                cache_service_instance, task_id, request_data.chat_id,
                request_data.user_id, request_data.user_id_hash, request_data.message_id,
                terminal_failure_code=e.terminal_failure_code,
            )

        if isinstance(e, RequiredRecoveryOutputError):
            raise
        raise RuntimeError(f"Service initialization failed: {e}")

    if independent_reply and await cache_service_instance.get(cancellation_intent_key(
        request_data.user_id, request_data.chat_id, task_id,
    )):
        # Reuse the ordinary interrupted-turn sealing path if Stop won before
        # the delivery began preprocessing.
        raise SoftTimeLimitExceeded()

    # NOTE: Idempotency dedup is performed by `DedupedTask.__call__` (the
    # Celery base class hooked in via `task_cls=` on the Celery app, see
    # backend/core/api/app/tasks/base_task.py). It runs sync-redis SET NX
    # BEFORE this async helper is even reached, so duplicate broker
    # deliveries never get this far. Do NOT re-add an async dedup here —
    # the worker-level CacheService caches a redis.asyncio client bound to
    # a stale loop on task redelivery, which silently broke the previous
    # in-place async guard (commit 04d3994cf).

    if (opening_model and not request_data.preprocessing_resume_ref and not request_data.same_turn_checkpoint
            and not request_data.active_input_reply
            and not request_data.is_app_settings_memories_continuation
            and not request_data.is_focus_mode_continuation
            and not request_data.is_async_skill_continuation
            and not request_data.is_connected_account_permission_continuation
            and not request_data.is_sub_chat_continuation):
        from backend.apps.ai.processing.fast_voice_opening import VoiceOpening, draft_voice_opening
        from backend.apps.ai.processing.voice_opening_handoff import call_answers, take_call_opening

        opening_request = request_data.model_copy()

        async def open_voice_turn() -> VoiceOpening | None:
            opening = await take_call_opening(opening_request, cache_service_instance, encryption_service_instance)
            if await call_answers(cache_service_instance, task_id):
                return None
            if opening is not None:
                return opening
            return await draft_voice_opening(
                model=opening_model, request=opening_request, cache=cache_service_instance,
                directus=directus_service_instance, encryption=encryption_service_instance,
                secrets=secrets_manager, task_id=task_id,
            )

        turn_timeline.mark("voice_opening_scheduled")
        voice_opening_task = asyncio.create_task(open_voice_turn())
        _owned_metadata_tasks.get().append(voice_opening_task)

    # --- Fetch user_vault_key_id and warm cache ---
    # This supports internal users (Web App) who may not have logged in via web app to trigger cache warming.
    # We ALWAYS need the user record and credits for the pre-processing credit check.
    # Credits are encrypted, so the vault_key_id is mandatory for all billable requests.
    user_vault_key_id: Optional[str] = None
    user_cache_started = time.monotonic()
    if getattr(request_data, "is_anonymous", False):
        logger.info(f"[Task ID: {task_id}] Anonymous free-usage request. Skipping Directus user cache warmup and vault-key lookup.")
    elif cache_service_instance and request_data.user_id:
        cached_user_data = await cache_service_instance.get_user_by_id(request_data.user_id)
        
        cache_missing_required_billing_fields = (
            not cached_user_data
            or not cached_user_data.get("vault_key_id")
            or not cached_user_data.get("encrypted_credit_balance")
        )
        if cache_missing_required_billing_fields:
            # ON-DEMAND CACHE WARMING: User not in cache, or cache was seeded by
            # a lightweight API-key auth path without vault/billing fields.
            # This is required for both internal and external requests to check balance.
            if cached_user_data:
                logger.warning(
                    f"[Task ID: {task_id}] Cached user data is missing vault/billing fields; "
                    f"refreshing from Directus for user_id: {request_data.user_id}"
                )
            else:
                logger.info(f"[Task ID: {task_id}] User not in cache, warming cache for user_id: {request_data.user_id}")
            try:
                if directus_service_instance:
                    # Fetch user data using /users/{id} endpoint (NOT /items/users which requires special permissions)
                    # The get_user_fields_direct method correctly uses the /users/{id} endpoint
                    # which the admin token can access for any user
                    user_record = await directus_service_instance.get_user_fields_direct(
                        request_data.user_id,
                        fields=['id', 'vault_key_id', 'encrypted_username', 'encrypted_credit_balance']
                    )
                    
                    if user_record:
                        cache_data = {
                            'id': user_record.get('id') or request_data.user_id,
                            'user_id': user_record.get('id') or request_data.user_id,
                            'vault_key_id': user_record.get('vault_key_id'),
                            'encrypted_username': user_record.get('encrypted_username'),
                            'encrypted_credit_balance': user_record.get('encrypted_credit_balance'),
                            '_api_warmed': True
                        }
                        
                        # MANDATORY: Decrypt credits for the cache so preprocessor can check balance
                        # Field name is 'encrypted_credit_balance' (not 'encrypted_credits')
                        if user_record.get('encrypted_credit_balance') and user_record.get('vault_key_id'):
                            try:
                                decrypted_credits_str = await directus_service_instance.encryption_service.decrypt_with_user_key(
                                    user_record.get('encrypted_credit_balance'), 
                                    user_record.get('vault_key_id')
                                )
                                if decrypted_credits_str:
                                    cache_data['credits'] = int(decrypted_credits_str)
                                    logger.info(f"[Task ID: {task_id}] Successfully decrypted credits for user {request_data.user_id}: {cache_data['credits']}")
                            except Exception as e_dec:
                                logger.error(f"[Task ID: {task_id}] Failed to decrypt credits: {e_dec}")
                                # If we can't decrypt credits, we can't safely proceed
                                raise RuntimeError(f"Could not decrypt user credits: {e_dec}")
                        
                        await cache_service_instance.set_user(cache_data, user_id=request_data.user_id)
                        cached_user_data = cache_data
                    else:
                        logger.error(f"[Task ID: {task_id}] User not found in Directus: {request_data.user_id}")
                        raise RuntimeError(f"User not found: {request_data.user_id}")
                else:
                    raise RuntimeError("DirectusService not available for cache warming")
            except Exception as e:
                logger.error(f"[Task ID: {task_id}] Cache warming failed: {e}", exc_info=True)
                # Notify the API via Redis stream so it doesn't hang
                if cache_service_instance:
                    try:
                        error_payload = {
                            "type": "ai_message_chunk",
                            "task_id": task_id,
                            "chat_id": request_data.chat_id,
                            "full_content_so_far": "Error: User identification or credit check failed.",
                            "is_final_chunk": True,
                            "error": True
                        }
                        await cache_service_instance.publish_event(f"chat_stream::{request_data.chat_id}", error_payload)
                    except Exception:
                        pass
                raise RuntimeError(f"Failed to identify user or check credits: {e}")

        from backend.shared.python_utils.recent_work_summary_client import mark_response_summary_active
        user_vault_key_id = cached_user_data.get("vault_key_id")
        if not user_vault_key_id:
            logger.error(f"[Task ID: {task_id}] vault_key_id not found for user {request_data.user_id}. Aborting.")
            raise RuntimeError("User vault key ID not found.")
        if request_data.is_sub_chat and not child_continuation and not (
            request_data.is_incognito or request_data.is_external or request_data.is_anonymous
        ):
            from backend.shared.python_utils.focus_continuation_history import admit_child_focus_source
            await admit_child_focus_source(
                cache_service_instance, encryption_service_instance, request_data, user_vault_key_id,
            )
            
    elif not cache_service_instance:
        logger.error(f"[Task ID: {task_id}] CacheService not available.")
        raise RuntimeError("CacheService not available.")
    elif not request_data.user_id:
        logger.error(f"[Task ID: {task_id}] user_id is missing.")
        raise RuntimeError("user_id is missing.")

    logger.info("[Task ID: %s] [PRE_MAIN] stage=user_cache elapsed_ms=%.1f",
                task_id, (time.monotonic() - user_cache_started) * 1000)
    turn_timeline.mark("worker_user_cache_read")
    if directus_service_instance is not None:
        from backend.apps.ai.processing.task_tool_context import start_task_context_read
        start_task_context_read(request_data, directus_service_instance)
        _start_warm_project_reads(request_data, cache_service_instance, directus_service_instance, secrets_manager)

    skip_chat_enrichment = independent_reply or fixed_active_input_reply
    delayed_first_turn_summary = not skip_chat_enrichment and _can_overlap_first_turn_reads(
        request_data, stage_one_snapshot, allow_pending_details=True,
    )
    summary_operation = None
    if user_vault_key_id and not skip_chat_enrichment and not any(
        getattr(request_data, flag, False) for flag in ("is_external", "is_incognito", "is_anonymous")
    ) and not delayed_first_turn_summary:
        from backend.shared.python_utils.recent_work_summary_client import mark_response_summary_active
        summary_operation = _time_setup_stage(
            "active_summary", task_id, mark_response_summary_active(request_data, task_id)
        )
    deferred_summary_task = None
    if summary_operation is not None:
        # The summary write is state, not a model input, so it never gates the
        # preprocess start. It runs as an owned task and is joined at its
        # readers: the related-work hook (before_related_summary_read), the
        # post-preprocess join, main's context-summary barrier, and before the
        # turn finishes. Errors surface at those joins; drain covers early exits.
        deferred_summary_task = asyncio.create_task(summary_operation)
        _owned_metadata_tasks.get().append(deferred_summary_task)
        summary_operation = None
    artifact_operation = None
    if not skip_chat_enrichment:
        artifact_operation = _time_setup_stage(
            "artifact", task_id, _prepare_artifact_context(
                request_data, task_id, cache_service_instance, encryption_service_instance,
                directus_service_instance, user_vault_key_id,
            ),
        )
    apps_read = (cache_service_instance.get_discovered_apps_metadata()
                 if cache_service_instance is not None else None)
    async with _overlap_preparation(summary_operation) as active_summary_task, \
            _overlap_preparation(artifact_operation) as artifact_task, \
            _overlap_preparation(apps_read) as apps_task:
        configs_started = time.monotonic()
        # --- Load configurations from cache (preloaded by main API server at startup) ---
        # The main API server preloads these into the shared Dragonfly cache during startup.
        # Task workers read from cache to avoid disk I/O and ensure consistency across containers.
        # Fallback to disk loading if cache is empty (e.g., cache expired or server restarted).

        # App and Mate metadata are independent of required-instruction validation.
        # Drain these reads on failure; configuration never grants authority for a tool call.
        async with _overlap_preparation(_load_available_mates(cache_service_instance)) as mates_task:
            base_instructions = await load_validated_base_instructions(cache_service_instance)
            all_mates_configs = await mates_task
        turn_timeline.mark("worker_cfg_mates_instructions_done")

        # --- Load discovered_apps_metadata from cache (with fallback to API) ---
        # CRITICAL: Without discovered_apps_metadata, the LLM has NO tools available (no web search, etc.)
        # This can result in the LLM hallucinating tool results instead of actually calling them.
        discovered_apps_metadata: Dict[str, AppYAML] = {}
        try:
            if apps_task is not None:
                cached_metadata = await apps_task
                if cached_metadata:
                    discovered_apps_metadata = cached_metadata
                    # Log discovered apps and their skills for debugging
                    app_names = list(discovered_apps_metadata.keys())
                    logger.info(f"[Task ID: {task_id}] Loaded discovered_apps_metadata from cache: {len(app_names)} apps ({', '.join(app_names) if app_names else 'None'})")
                    for app_id, metadata in discovered_apps_metadata.items():
                        skill_ids = [skill.id for skill in metadata.skills] if metadata.skills else []
                        skill_identifiers = [f"{app_id}.{skill_id}" for skill_id in skill_ids]
                        logger.debug(f"[Task ID: {task_id}]   App '{app_id}': Skills: {', '.join(skill_identifiers) if skill_identifiers else 'None'}")

                    # Check for critical apps that should normally be available
                    _check_critical_apps_availability(discovered_apps_metadata, task_id)
                else:
                    # FALLBACK: Cache is empty (expired or flushed) - fetch from API and re-cache
                    # This prevents the LLM from having no tools available due to cache expiration
                    logger.warning(f"[Task ID: {task_id}] discovered_apps_metadata not found in cache. Attempting fallback to API...")
                    discovered_apps_metadata = await _fetch_and_cache_apps_metadata(cache_service_instance, task_id)

                    if discovered_apps_metadata:
                        app_names = list(discovered_apps_metadata.keys())
                        logger.info(f"[Task ID: {task_id}] Fetched discovered_apps_metadata from API fallback: {len(app_names)} apps ({', '.join(app_names) if app_names else 'None'})")

                        # Warn if only one app is discovered (likely indicates other apps are not running/available)
                        if len(app_names) == 1:
                            logger.warning(
                                f"[Task ID: {task_id}] Only one app discovered ({app_names[0]}). "
                                f"Other app containers may not be running or responding to /metadata endpoint."
                            )

                        for app_id, metadata in discovered_apps_metadata.items():
                            skill_ids = [skill.id for skill in metadata.skills] if metadata.skills else []
                            skill_identifiers = [f"{app_id}-{skill_id}" for skill_id in skill_ids]
                            logger.debug(f"[Task ID: {task_id}]   App '{app_id}': Skills: {', '.join(skill_identifiers) if skill_identifiers else 'None'}")

                        # Check for critical apps that should normally be available
                        _check_critical_apps_availability(discovered_apps_metadata, task_id)
                    else:
                        logger.error(
                            f"[Task ID: {task_id}] CRITICAL: Failed to load discovered_apps_metadata from both cache and API. "
                            f"LLM will have NO tools available! This will cause the LLM to hallucinate tool results instead of actually calling them. "
                            f"Check that the API service is running and /apps/metadata endpoint is accessible."
                        )
            else:
                logger.error(f"[Task ID: {task_id}] CacheService instance not available for loading discovered_apps_metadata.")
        except Exception as e_cache_get:
            logger.error(f"[Task ID: {task_id}] Error calling get_discovered_apps_metadata: {e_cache_get}", exc_info=True)

        logger.info("[Task ID: %s] [PRE_MAIN] stage=configs elapsed_ms=%.1f",
                    task_id, (time.monotonic() - configs_started) * 1000)
        turn_timeline.mark("worker_configs_loaded")

        if artifact_task:
            await artifact_task
        turn_timeline.mark("worker_cfg_artifact_joined")
        if active_summary_task:
            await active_summary_task
        turn_timeline.mark("worker_cfg_summary_joined")

    # Parse app settings/memories metadata from client
    # CLIENT IS THE SOURCE OF TRUTH - only the client can decrypt this data
    # Format from client: ["code-preferred_technologies", "travel-trips", ...]
    # Convert to dict format for preprocessor: { "app_id": ["item_type1", "item_type2"], ... }
    user_app_memories_metadata: Dict[str, List[str]] = {}
    if request_data.app_settings_memories_metadata:
        for key in request_data.app_settings_memories_metadata:
            if not isinstance(key, str):
                logger.warning(f"[Task ID: {task_id}] Invalid app_settings_memories_metadata key (not a string): {key}")
                continue
            
            # Parse "app_id-item_type" format
            dash_index = key.find('-')
            if dash_index == -1:
                logger.warning(f"[Task ID: {task_id}] Invalid app_settings_memories_metadata key format (no hyphen): {key}")
                continue
            
            app_id = key[:dash_index]
            item_type = key[dash_index + 1:]
            
            if not app_id or not item_type:
                logger.warning(f"[Task ID: {task_id}] Invalid app_settings_memories_metadata key (empty parts): {key}")
                continue
            
            if app_id not in user_app_memories_metadata:
                user_app_memories_metadata[app_id] = []
            if item_type not in user_app_memories_metadata[app_id]:
                user_app_memories_metadata[app_id].append(item_type)
        
        if user_app_memories_metadata:
            logger.info(f"[Task ID: {task_id}] Parsed client-provided app_settings_memories_metadata: {len(user_app_memories_metadata)} apps, {sum(len(keys) for keys in user_app_memories_metadata.values())} total keys")
        else:
            logger.debug(f"[Task ID: {task_id}] Client provided app_settings_memories_metadata but no valid keys found.")
    else:
        logger.debug(f"[Task ID: {task_id}] No app_settings_memories_metadata provided by client.")

    # --- Step 0: Parse User Overrides (@ Mentioning) ---
    # Parse user messages for override syntax like @ai-model:claude-opus, @mate:coder, etc.
    # These overrides allow users to manually select AI models, mates, skills, or focus modes.
    # The overrides are applied later in preprocessing to skip automatic selection where specified.
    user_overrides: Optional[UserOverrides] = None
    try:
        if request_data.message_history:
            # Convert AIHistoryMessage objects to dicts for parsing
            user_overrides, cleaned_messages = parse_history_overrides(
                request_data.message_history, log_prefix=f"[Task ID: {task_id}]",
            )

            if user_overrides and user_overrides.has_overrides:
                logger.info(
                    f"[Task ID: {task_id}] USER_OVERRIDE: Detected user overrides. "
                    f"model_id={user_overrides.model_id}, "
                    f"model_provider={user_overrides.model_provider}, "
                    f"mate_id={user_overrides.mate_id}, "
                    f"skills={user_overrides.skills}, "
                    f"focus_modes={user_overrides.focus_modes}"
                )

                # Update the last user message with cleaned content (override syntax removed)
                # This ensures the LLM sees the actual query without the override commands
                cleaned = last_user_override_cleaning(request_data.message_history, cleaned_messages)
                if cleaned is not None:
                    # Update the content of the Pydantic model directly
                    request_data.message_history[cleaned[0]].content = cleaned[1]
                    logger.debug(
                        f"[Task ID: {task_id}] Updated last user message content "
                        f"after removing override syntax. New length: {len(cleaned[1])}"
                    )

        if (not user_overrides or not user_overrides.has_overrides) and request_data.current_user_content:
            user_overrides = parse_overrides(
                request_data.current_user_content,
                log_prefix=f"[Task ID: {task_id}]",
            )
            if user_overrides.has_overrides:
                request_data.current_user_content = user_overrides.cleaned_message
                logger.info(
                    f"[Task ID: {task_id}] USER_OVERRIDE: Detected user overrides in current_user_content. "
                    f"model_id={user_overrides.model_id}, "
                    f"model_provider={user_overrides.model_provider}, "
                    f"mate_id={user_overrides.mate_id}, "
                    f"skills={user_overrides.skills}, "
                    f"focus_modes={user_overrides.focus_modes}"
                )
    except Exception as e_override:
        logger.warning(
            f"[Task ID: {task_id}] Failed to parse user overrides (non-fatal): {e_override}. "
            f"Proceeding without overrides."
        )
        user_overrides = None

    # --- TEST MOCK/RECORD DETECTION ---
    # Detect <<<TEST_MOCK:fixture_id>>> or <<<TEST_RECORD:fixture_id>>> markers in the
    # last user message. When found, skip real LLM inference and replay pre-recorded
    # fixture data through the same Redis channels. Everything else (encryption, billing,
    # postprocessing, persistence) remains real.
    # SECURITY: Only works when SERVER_ENVIRONMENT != "production".
    _test_marker = None  # None or (mode, fixture_id, speed_override)
    _fixture_recorder = None  # FixtureRecorder instance for record mode
    _fixture_postprocessing_result: Optional[PostProcessingResult] = None
    if os.getenv("SERVER_ENVIRONMENT", "production") != "production":
        from backend.apps.ai.testing.mock_replay import detect_marker, strip_marker
        if request_data.message_history:
            last_user_msg = next(
                (m for m in reversed(request_data.message_history)
                 if m.role == "user" and m.sender_name != "async_tool_result"),
                None,
            )
            if last_user_msg:
                _test_marker = detect_marker(last_user_msg.content)
                if _test_marker:
                    last_user_msg.content = strip_marker(last_user_msg.content)
                    logger.info(
                        f"[Task ID: {task_id}] TEST {_test_marker[0].upper()}: "
                        f"fixture='{_test_marker[1]}', speed_override={_test_marker[2]}"
                    )
                    if _test_marker[0] == "record":
                        from backend.apps.ai.testing.fixture_recorder import FixtureRecorder
                        _fixture_recorder = FixtureRecorder(_test_marker[1], request_data)
                        # Bind the recorder to the current async context so main_processor's
                        # _publish_skill_status can capture skill_execution events without
                        # needing the recorder plumbed through the whole call chain.
                        # See backend/apps/ai/testing/mock_replay.py for the ContextVar.
                        from backend.apps.ai.testing.mock_replay import set_active_fixture_recorder
                        set_active_fixture_recorder(_fixture_recorder)

    # Detect signed, server-authorized live replay/record markers. Unlike TEST_MOCK,
    # live mock runs the full pipeline and intercepts only external provider calls.
    _live_marker = None
    from backend.shared.testing.mock_context import resolve_live_marker_or_raise, strip_live_marker, activate_mock_mode

    if request_data.message_history:
        last_user_msg = next(
            (m for m in reversed(request_data.message_history)
             if m.role == "user" and m.sender_name != "async_tool_result"),
            None,
        )
        if last_user_msg:
            marker_content = last_user_msg.content
            _live_marker = resolve_live_marker_or_raise(marker_content, request_data.user_id)
            if _live_marker and _test_marker:
                raise RuntimeError("Cannot combine TEST_MOCK/TEST_RECORD with TEST_LIVE marker")
            if _live_marker:
                live_mode, live_group, live_run_id = _live_marker
                last_user_msg.content = strip_live_marker(last_user_msg.content)
                if request_data.current_user_content:
                    request_data.current_user_content = strip_live_marker(request_data.current_user_content)
                candidate_root = None
                candidate_base = Path(
                    os.getenv("LIVE_MOCK_CANDIDATE_ROOT", "/tmp/openmates-live-mock-candidates")
                )
                if live_mode in {"record", "mock"} and live_run_id:
                    candidate_root = candidate_base / live_run_id / "cache"
                activate_mock_mode(
                    live_mode,
                    live_group,
                    candidate_root=candidate_root,
                    candidate_run_id=live_run_id,
                    task_id=task_id,
                )
                request_data.live_mock_mode = live_mode
                request_data.live_mock_group = live_group
                logger.info(
                    f"[Task ID: {task_id}] LIVE {live_mode.upper()}: "
                    f"group='{live_group}' — full pipeline with cached API responses"
                )

    early_chat_metadata: Dict[str, Optional[str]] = {}

    # --- MOCK BRANCH: Skip compression + preprocessing + main processing ---
    # When a TEST_MOCK marker is detected, replay pre-recorded fixture data and jump
    # directly to postprocessing. All variables that postprocessing depends on are set
    # from the fixture.
    if _test_marker and _test_marker[0] == "mock":
        if deferred_summary_task is not None:
            await deferred_summary_task
        from backend.apps.ai.testing.mock_replay import replay_fixture
        compression_performed = False
        mock_result = await replay_fixture(
            fixture_id=_test_marker[1],
            task_id=task_id,
            request_data=request_data,
            cache_service=cache_service_instance,
            speed_override=_test_marker[2],
            directus_service=directus_service_instance,
            encryption_service=encryption_service_instance,
            user_vault_key_id=user_vault_key_id,
        )
        preprocessing_result = mock_result["preprocessing_result"]
        aggregated_final_response = mock_result["aggregated_final_response"]
        thinking_content = mock_result.get("thinking_content", [])
        main_processor_debug_metadata = mock_result.get("main_processor_debug_metadata", {})
        _fixture_postprocessing_result = mock_result.get("postprocessing_result")
        revoked_in_consumer = False
        soft_limited_in_consumer = False
        task_was_revoked = False
        task_was_soft_limited = False

        # Persist server provider/region on preprocessing_result for billing
        preprocessing_result.server_provider_name = "Mock"
        preprocessing_result.server_region = None

        logger.info(
            f"[Task ID: {task_id}] MOCK replay complete. "
            f"Response: {len(aggregated_final_response)} chars. "
            f"Skipping to queue processing + postprocessing."
        )
    else:
        # ═══ NORMAL FLOW: real compression + preprocessing + main processing ═══

        compression_performed = False
        # --- Step 1: Preprocessing ---
        # The synchronous wrapper (process_ai_skill_ask_task) will call self.update_state for PROGRESS.
        logger.info(f"[Task ID: {task_id}] Starting preprocessing step...")
        logger.info(f"[Task ID: {task_id}] Chat has title flag from request_data: {request_data.chat_has_title}")

        preprocessing_result: Optional[PreprocessingResult] = None
        typing_lifecycle = EarlyTypingLifecycle(cache_service_instance, request_data, task_id)
        typing_lifecycle.started = bool(stage_one_snapshot and stage_one_snapshot.get("typing_started"))
        typing_chat_key_read = None if typing_lifecycle.started or request_data.is_external else begin_typing_chat_key(
            cache_service_instance, request_data.user_id, request_data.chat_id, task_id)
        early_voice_track = None
        early_voice_handoff_task = None
        early_voice_typing_task = None

        async def time_pre_main(stage: str, operation):
            started = time.monotonic()
            if voice_binding:
                turn_timeline.mark(f"voice_pipeline_{stage}_start")
            try:
                return await operation
            finally:
                if voice_binding:
                    turn_timeline.mark(f"voice_pipeline_{stage}_end")
                logger.info("[Task ID: %s] [PRE_MAIN] stage=%s elapsed_ms=%.1f",
                            task_id, stage, (time.monotonic() - started) * 1000)
                turn_timeline.mark(f"worker_{stage}")

        def prewarm_voice_track(mate_id: str | None, language: str | None, *, verified: bool = False) -> None:
            nonlocal early_voice_track
            live_speech = _owned_live_speech.get()
            if (not opening_model or not request_data.voice_mode or not request_data.auto_speak_response
                    or live_speech is None or early_voice_track is not None or not language
                    or (request_data._call_owns_speech and not verified)):
                return
            mate = next((entry for entry in all_mates_configs if entry.id == mate_id), None)
            if mate is None:
                return
            from backend.apps.ai.assistant_speech.live_turn_setup import (
                make_live_speech_turn, speech_delivery_metadata,
            )

            metadata = speech_delivery_metadata(
                request_data, request_data.continuation_message_id or task_id, mate.id, language,
            )
            try:
                track = make_live_speech_turn(
                    request=request_data, metadata=metadata, profile={"key": mate.voice_profile.key, "version": 3},
                    directus=directus_service_instance, cache=cache_service_instance, secrets=secrets_manager,
                    fast_voice_call=True, encryption=encryption_service_instance,
                )
            except (ValueError, RuntimeError) as error:
                logger.info("Early live speech setup unavailable category=%s", type(error).__name__)
            else:
                turn_timeline.mark("voice_tts_prewarm_selected_mate")
                live_speech.append(track)
                track.prewarm()
                early_voice_track = (mate.id, language, track)

        def begin_vetted_voice_handoff(mate_id: str, language: str, safety: PreprocessingResult) -> None:
            nonlocal early_voice_track, early_voice_handoff_task
            if voice_opening_task is None or early_voice_handoff_task is not None:
                return
            if early_voice_track is not None and early_voice_track[:2] != (mate_id, language):
                # The earlier preparation opened a connection only.
                early_voice_track = None
            prewarm_voice_track(mate_id, language, verified=True)
            if early_voice_track is None:
                return
            from backend.apps.ai.assistant_speech.live_turn_setup import (
                enqueue_vetted_voice_handoff, speech_delivery_metadata,
            )

            metadata = speech_delivery_metadata(
                request_data, request_data.continuation_message_id or task_id, mate_id, language,
            )
            early_voice_handoff_task = asyncio.create_task(enqueue_vetted_voice_handoff(
                request=request_data, draft_task=voice_opening_task, track=early_voice_track[2],
                metadata=metadata, cache=cache_service_instance, safety=safety,
            ))
            _owned_metadata_tasks.get().append(early_voice_handoff_task)

        async def emit_early_typing(routing: Dict[str, Any]) -> None:
            if request_data.is_external or not cache_service_instance or typing_lifecycle.started:
                return
            provider_name, server_region = _early_typing_provider_metadata(routing.get("model_id"))
            encrypted_chat_key = None
            try:
                item = await cache_service_instance.get_chat_list_item_data(
                    request_data.user_id, request_data.chat_id,
                )
                encrypted_chat_key = getattr(item, "encrypted_chat_key", None)
            except Exception as exc:
                logger.warning("[Task ID: %s] Early typing key cache unavailable (%s)", task_id, type(exc).__name__)
            if not encrypted_chat_key and is_valid_uuid(request_data.chat_id):
                try:
                    chats = await directus_service_instance.get_items("chats", {
                        "filter[id][_eq]": request_data.chat_id,
                        "fields": "encrypted_chat_key", "limit": 1,
                    })
                    encrypted_chat_key = chats[0].get("encrypted_chat_key") if chats else None
                except Exception as exc:
                    logger.warning("[Task ID: %s] Early typing key fallback unavailable (%s)", task_id, type(exc).__name__)
            payload = {
                "type": "ai_processing_started_event", "event_for_client": "ai_typing_started",
                "task_id": task_id, "chat_id": request_data.chat_id,
                "user_id_uuid": request_data.user_id, "user_id_hash": request_data.user_id_hash,
                "user_message_id": request_data.message_id,
                "category": routing["category"], "model_name": routing.get("model_name"),
                "provider_name": provider_name, "server_region": server_region,
                "is_continuation": (
                    request_data.is_app_settings_memories_continuation
                    or request_data.is_focus_mode_continuation
                    or request_data.is_sub_chat_continuation
                    or request_data.is_async_skill_continuation
                ),
            }
            if encrypted_chat_key:
                payload["encrypted_chat_key"] = encrypted_chat_key
            if not request_data.chat_has_title:
                icon = EARLY_CATEGORY_ICONS.get(routing["category"])
                if icon:
                    payload["icon_names"] = [icon]
            await typing_lifecycle.publish_stage_one(payload)
            if _fixture_recorder:
                _fixture_recorder.record_typing_started(
                    category=payload["category"], model_name=payload["model_name"],
                    provider_name=provider_name, server_region=server_region,
                    icon_names=payload.get("icon_names"),
                )

        async def publish_early_typing(routing: Dict[str, Any]) -> None:
            nonlocal early_voice_typing_task
            prewarm_voice_track(routing.get("mate_id"), routing.get("output_language"))
            if not opening_model:
                await emit_early_typing(routing)
            elif early_voice_typing_task is None:
                # The durable user turn already exists. The typing notice only
                # needs to precede visible output, so its key lookup can overlap
                # the remaining authoritative routing work.
                early_voice_typing_task = asyncio.create_task(emit_early_typing(routing))
                _owned_metadata_tasks.get().append(early_voice_typing_task)
        debug_cache_task = None
        debug_cache_started_at = None
        debug_cache_write_cancelled = None
        initial_metadata_task = None
        initial_metadata_notice_task = None
        early_metadata_task = None

        def start_early_metadata(history, language):
            nonlocal early_metadata_task
            from backend.apps.ai.processing.early_chat_metadata import (
                eligible_for_early_metadata, generate_early_chat_metadata,
            )
            if early_metadata_task is None and eligible_for_early_metadata(request_data):
                early_metadata_task = asyncio.create_task(generate_early_chat_metadata(
                    task_id=task_id, message_history=history,
                    user_system_language=language, secrets_manager=secrets_manager,
                ))
                _owned_metadata_tasks.get().append(early_metadata_task)

        preprocessing_ready_for_main = False
        try:
            if not cache_service_instance:
                logger.error(f"[Task ID: {task_id}] CacheService instance is not available. Cannot proceed with preprocessing credit check.")
                raise RuntimeError("CacheService not available for preprocessing.")

            from backend.apps.ai.processing.project_edit_prefetch import (
                WARM_EDIT_ROUTING_FIELDS, closed_warm_target_path, prepare_warm_named_read, warm_project_edit_path,
            )

            attach_task = getattr(request_data, "_project_warm_attach", None)
            sandbox = None

            if attach_task is None and warm_project_edit_path(request_data.model_dump(include=WARM_EDIT_ROUTING_FIELDS)):
                attach_task, sandbox = _start_warm_project_attach(
                    request_data, cache_service_instance, directus_service_instance, secrets_manager,
                )

            from backend.core.api.app.services.client_context_continuation import await_client_context_phase
            turn_timeline.mark("voice_pipeline_client_routing_start")
            if routing_context_task is not None:
                await routing_context_task
            else:
                await await_client_context_phase(
                    cache_service=cache_service_instance, request=request_data, phase="routing",
                    encryption_service=encryption_service_instance,
                )
            turn_timeline.mark("worker_routing_context_phase_done")

            if attach_task is not None and sandbox is not None:
                admitted_focus = request_data.active_project_focus
                target_path = closed_warm_target_path(request_data, admitted_focus)
                if target_path:
                    early_read = asyncio.create_task(prepare_warm_named_read(
                        request_data, admitted_focus, target_path, attach_task, sandbox,
                    ))
                    request_data._project_warm_read = early_read
                    _owned_metadata_tasks.get().append(early_read)

            # Build the preprocessing stream channel so the preprocessor can emit real-time step events.
            # Channel format: preprocessing_stream::{user_id_hash}
            # The frontend WebSocket listener subscribes to this channel via user_id_hash.
            # is_new_chat is True when the chat has no title yet (first message in a new chat).
            # This drives whether the "Generating chat title..." step is shown.
            preprocessing_stream_channel = (
                f"preprocessing_stream::{request_data.user_id_hash}"
                if request_data.user_id_hash and not request_data.is_external
                else None
            )
            is_new_chat_for_preprocessing = not request_data.chat_has_title and not independent_reply

            # A continuation may carry an opaque reference created by the original
            # worker. Recheck the current Project focus before comparing contexts:
            # a Project consent can expose private specialists and rules mid-turn.
            if request_data.preprocessing_resume_ref and (
                request_data.is_async_skill_continuation
                or request_data.is_focus_mode_continuation
                or request_data.is_app_settings_memories_continuation
                or request_data.is_connected_account_permission_continuation
                or request_data.is_sub_chat_continuation
            ) and not request_data.is_incognito:
                from backend.core.api.app.services.project_write_authorization_service import ProjectWriteAuthorizationService
                try:
                    request_data.active_project_focus = await ProjectWriteAuthorizationService(
                        directus_service_instance, cache_service_instance,
                    ).get_active_focus(user_id=request_data.user_id, chat_id=request_data.chat_id)
                except Exception:
                    logger.warning("[Task ID: %s] Fresh Project context unavailable; rerouting", task_id)
                    request_data.preprocessing_resume_ref = None
                    request_data.active_project_focus = None
                if request_data.active_project_focus:
                    focus = request_data.active_project_focus
                    request_data.current_project = {
                        key: focus.get(key) for key in (
                            "project_id", "project_id_hash", "team_id", "team_id_hash"
                        )
                    }

            from backend.apps.ai.tasks.preprocessing_resume import (
                load_preprocessing_resume, load_turn_model_override, store_preprocessing_resume,
                store_turn_model_override,
            )
            turn_timeline.mark("worker_pre_resume")
            resume = await load_preprocessing_resume(cache_service_instance, request_data)
            turn_timeline.mark("worker_resume_loaded")
            if request_data.same_turn_batch_id and (not resume or resume[2]):
                raise RequiredRecoveryOutputError(
                    "Same-turn routing snapshot expired; refusing to reroute the original tool turn"
                )
            selected_app_ids = resume[1] if resume and resume[2] else None
            resumed_model_override = await load_turn_model_override(cache_service_instance, request_data) or (
                (resume[0].model_selection_reason or "").removeprefix("User override: ")
                if resume and resume[0].model_selection_reason
                and resume[0].model_selection_reason.startswith("User override: ") else None
            )
            if user_overrides and user_overrides.model_id and not resumed_model_override:
                await store_turn_model_override(
                    cache_service_instance, request_data, user_overrides.model_id, user_overrides.model_provider,
                )
            if resumed_model_override and not (user_overrides and user_overrides.model_id):
                # The @mention is gone from continuation history; keep the user's model.
                if user_overrides is None:
                    user_overrides = UserOverrides(has_overrides=True)
                user_overrides.model_id = resumed_model_override
                user_overrides.has_overrides = True
                logger.info("[Task ID: %s] Continuation keeps the user's chosen model %s", task_id, resumed_model_override)
            if fixed_active_input_reply:
                # A fixed reply uses no provider inference or private context.
                # Keep the existing account/credit and client continuation gates.
                from backend.apps.ai.processing.preprocessor import check_preprocessing_credits

                await await_client_context_phase(
                    cache_service=cache_service_instance, request=request_data,
                    phase="details", encryption_service=encryption_service_instance,
                )
                credit_rejection = await check_preprocessing_credits(
                    request_data, cache_service_instance, directus_service_instance,
                    encryption_service_instance,
                )
                if credit_rejection is not None:
                    preprocessing_result = credit_rejection
                else:
                    explicit_mate, _ = _resolve_explicit_mate(
                        list(all_mates_configs or []), None, request_data.mate_id,
                    )
                    previous_category = next((
                        message.category for message in reversed(request_data.message_history)
                        if message.role == "assistant" and message.category
                    ), "general_knowledge")
                    mate = explicit_mate or next((
                        item for item in all_mates_configs if item.category == previous_category
                    ), None) or next((
                        item for item in all_mates_configs if item.category == "general_knowledge"
                    ), None)
                    preprocessing_result = PreprocessingResult(
                        can_proceed=True,
                        category=mate.category if mate else "general_knowledge",
                        selected_mate_id=mate.id if mate else None,
                    )
            elif resume and not resume[2]:
                from backend.apps.ai.processing.preprocessor import check_preprocessing_credits
                credit_rejection = await check_preprocessing_credits(
                    request_data, cache_service_instance, directus_service_instance,
                    encryption_service_instance,
                )
                preprocessing_result = credit_rejection or resume[0]
                if credit_rejection is None:
                    # Decisions made before a focus was confirmed lack the skills it relies on.
                    from backend.apps.ai.processing.focus_mode_routing import with_active_focus_skills
                    preprocessing_result = with_active_focus_skills(preprocessing_result, request_data.active_focus_id)
                request_data._preselected_rule_project_activation = (
                    (request_data.active_project_focus or {}).get("activation_id")
                )
                logger.info("[Task ID: %s] Reused current-turn preprocessing decisions", task_id)

            if preprocessing_result is not None and delayed_first_turn_summary:
                await _time_setup_stage(
                    "active_summary", task_id, mark_response_summary_active(request_data, task_id),
                )

            prefetched_diffable_embeds = None
            if preprocessing_result is None:
                if delayed_first_turn_summary:
                    # Stage one is only a scheduling hint. Complete client scope
                    # is mandatory before summary and embed overlap may start.
                    await time_pre_main("client_details", await_client_context_phase(
                        cache_service=cache_service_instance, request=request_data,
                        phase="details", encryption_service=encryption_service_instance,
                    ))
                first_turn_overlap = (
                    delayed_first_turn_summary
                    and _can_overlap_first_turn_reads(request_data, stage_one_snapshot, user_overrides)
                    and not resume
                )
                # If refreshed routing changed, restore the original summary barrier.
                if delayed_first_turn_summary and not first_turn_overlap:
                    await _time_setup_stage(
                        "active_summary", task_id, mark_response_summary_active(request_data, task_id),
                    )
                # A warm edit's early summary write joins the same lifecycle as the
                # delayed one: before any detailed Jev, then deferred or awaited.
                summary_task = deferred_summary_task
                embed_task = None
                if first_turn_overlap:
                    from backend.apps.ai.processing.main_processor import _has_diffable_embeds_for_prompt
                    summary_task = asyncio.create_task(_time_setup_stage(
                        "active_summary", task_id, mark_response_summary_active(request_data, task_id),
                    ))
                    embed_task = asyncio.create_task(_time_setup_stage(
                        "embed_index", task_id, _has_diffable_embeds_for_prompt(
                            request_data, cache_service_instance, directus_service_instance,
                            f"[Task ID: {task_id}] ",
                        ),
                    ))

                async def before_related_summary_read():
                    if summary_task:
                        await summary_task

                turn_timeline.mark("worker_pre_voice_dispatch")
                await voice_dispatch_or_text(cache_service_instance, request_data)
                turn_timeline.mark("worker_voice_dispatched")
                # The call turn is accepted: confirm before slow routing starts.
                # Only a Mate chosen by the user or the request may speak now. A
                # chat that is still being created has no Mate yet, so a neutral
                # system voice confirms it; any other auto-routed turn waits for
                # routing and is confirmed in the routed Mate's own voice.
                explicit_call_mate, _source = _resolve_explicit_mate(
                    list(all_mates_configs or []),
                    user_overrides.mate_id if user_overrides else None,
                    request_data.mate_id,
                )
                if (opening_model or request_data.is_app_settings_memories_continuation
                        or request_data.is_focus_mode_continuation):
                    # The paused first task of this turn already confirmed it.
                    pass
                elif explicit_call_mate is not None:
                    await publish_instant_voice_acknowledgement(
                        task_id=task_id, request_data=request_data, mate=explicit_call_mate,
                        cache_service=cache_service_instance, log_prefix=f"[Task ID: {task_id}] ",
                    )
                elif chat_has_no_mate_yet(
                    chat_has_title=request_data.chat_has_title, message_history=request_data.message_history,
                ):
                    await publish_chat_start_voice_confirmation(
                        task_id=task_id, request_data=request_data,
                        cache_service=cache_service_instance, log_prefix=f"[Task ID: {task_id}] ",
                    )
                turn_timeline.mark("worker_preprocess_start")
                with ai_phase_span("preprocess"):
                    _log_team_ai_pipeline_stage(request_data, task_id, "preprocess", "started")
                    try:
                        turn_timeline.mark("preprocessing_start")
                        preprocessing_result = await handle_preprocessing(
                            request_data=request_data,
                            skill_config=skill_config,
                            base_instructions=base_instructions,
                            cache_service=cache_service_instance,
                            secrets_manager=secrets_manager,
                            directus_service=directus_service_instance,
                            encryption_service=encryption_service_instance,
                            user_app_settings_and_memories_metadata=user_app_memories_metadata,
                            discovered_apps_metadata={} if independent_reply else discovered_apps_metadata,
                            user_overrides=user_overrides,
                            preprocessing_stream_channel=preprocessing_stream_channel,
                            is_new_chat=is_new_chat_for_preprocessing,
                            selected_app_ids=selected_app_ids,
                            on_early_routing=None if independent_reply else publish_early_typing,
                            precomputed_stage_one=(stage_one_snapshot or {}).get("routing"),
                            before_related_summary_read=before_related_summary_read if summary_task else None,
                            on_metadata_context_ready=None if independent_reply else start_early_metadata,
                            on_voice_public_routing=prewarm_voice_track if opening_model and not independent_reply else None,
                            on_voice_handoff_ready=begin_vetted_voice_handoff if opening_model and not independent_reply else None,
                            require_current_voice_verdict=bool(opening_model),
                        )
                        turn_timeline.mark("worker_preprocess_done")
                        if summary_task:
                            if _can_defer_summary_join(
                                request_data, preprocessing_result, stage_one_snapshot, user_overrides,
                            ):
                                if summary_task is deferred_summary_task:
                                    _owned_metadata_tasks.get().remove(summary_task)
                                _owned_summary_tasks.get().append(summary_task)
                                summary_task = None
                            else:
                                await summary_task
                        if embed_task:
                            prefetched_diffable_embeds = await embed_task
                    finally:
                        await _drain_preparation_tasks(summary_task, embed_task)
                    _log_team_ai_pipeline_stage(request_data, task_id, "preprocess", "completed")
                if early_voice_typing_task is not None:
                    notice = (await asyncio.gather(early_voice_typing_task, return_exceptions=True))[0]
                    if isinstance(notice, BaseException):
                        logger.warning("Early voice typing notice unavailable category=%s", type(notice).__name__)
                new_ref = await time_pre_main("resume_store", store_preprocessing_resume(
                    cache_service_instance, request_data, preprocessing_result,
                ))
                if new_ref:
                    request_data.preprocessing_resume_ref = new_ref

            if (typing_lifecycle.started and preprocessing_result
                    and not preprocessing_result.can_proceed and cache_service_instance):
                try:
                    await typing_lifecycle.fail()
                except Exception as exc:
                    logger.warning("[Task ID: %s] Could not clear typing after preprocessing rejection (%s)",
                                   task_id, type(exc).__name__)

            # --- TEST RECORD: capture preprocessing result ---
            if _fixture_recorder and preprocessing_result:
                _fixture_recorder.record_preprocessing(preprocessing_result)

            # --- Cache debug data for preprocessing stage ---
            # This caches the last 10 requests for debugging purposes (encrypted, 30-minute TTL)
            # IMPORTANT: Store FULL content to enable proper debugging of the AI decision process
            try:
                if not skip_chat_enrichment and cache_service_instance and encryption_service_instance:
                    # Reuse the request's private-history projection, which keeps
                    # restored Project file results out of debug cache entries.
                    message_history_serialized = (
                        request_data.model_dump(mode="json")["message_history"]
                        if request_data.message_history else None
                    )
                
                    preprocessor_input = {
                        "chat_id": request_data.chat_id,
                        "message_id": request_data.message_id,
                        "user_id": request_data.user_id,
                        "user_id_hash": request_data.user_id_hash,
                        "chat_has_title": request_data.chat_has_title,
                        "mate_id": request_data.mate_id,
                        "active_focus_id": request_data.active_focus_id,
                        "user_preferences": request_data.user_preferences,
                        # FULL message history for debugging
                        "message_history": message_history_serialized,
                        "message_history_count": len(request_data.message_history) if request_data.message_history else 0,
                        # Skill config
                        "skill_config": skill_config.model_dump() if skill_config else None,
                        # Discovered apps metadata
                        "discovered_apps_count": len(discovered_apps_metadata) if discovered_apps_metadata else 0,
                        "discovered_app_ids": list(discovered_apps_metadata.keys()) if discovered_apps_metadata else [],
                        # Base instructions: include full preprocessor tool definitions for debugging
                        # (the tool description contains the rendered system prompt for preprocessing)
                        "base_instructions_keys": list(base_instructions.keys()) if base_instructions else [],
                        "preprocessor_tool_definition": base_instructions.get("preprocess_request_tool") if base_instructions else None,
                        "preprocessor_fast_tool_definition": base_instructions.get("fast_preprocess_request_tool") if base_instructions else None,
                        # App memories metadata from client (what's available to choose from)
                        # Raw format from client: ["code-preferred_technologies", "travel-trips", ...]
                        "app_settings_memories_metadata_from_client": request_data.app_settings_memories_metadata,
                        "app_settings_memories_metadata_from_client_count": len(request_data.app_settings_memories_metadata) if request_data.app_settings_memories_metadata else 0,
                        # Parsed format used by preprocessor: { "app_id": ["item_type1", "item_type2"], ... }
                        "user_app_memories_metadata_parsed": user_app_memories_metadata,
                        "user_app_memories_metadata_parsed_apps_count": len(user_app_memories_metadata) if user_app_memories_metadata else 0,
                        "user_app_memories_metadata_parsed_total_keys": sum(len(keys) for keys in user_app_memories_metadata.values()) if user_app_memories_metadata else 0,
                    }
                
                    # Prepare preprocessor output data (full model dump)
                    preprocessor_output = preprocessing_result.model_dump() if preprocessing_result else None
                
                    # The encrypted admin entry is independent of billing and sealed
                    # metadata. Keep its payload snapshot from the preprocessing stage.
                    async def cache_debug_nonfatal():
                        try:
                            saved = await cache_service_instance.cache_debug_request_entry(
                                encryption_service=encryption_service_instance,
                                task_id=task_id,
                                chat_id=request_data.chat_id,
                                user_id=request_data.user_id,
                                stage="preprocessor",
                                input_data=preprocessor_input,
                                output_data=preprocessor_output,
                                accept_write=lambda: (
                                    not debug_cache_write_cancelled.is_set()
                                    and time.monotonic() < debug_cache_started_at + _OPTIONAL_DEBUG_CACHE_BUDGET_S
                                ),
                            )
                            return "saved" if saved else "not_saved"
                        except Exception:
                            return "failed"

                    debug_cache_started_at = time.monotonic()
                    debug_cache_write_cancelled = asyncio.Event()
                    debug_cache_task = asyncio.create_task(cache_debug_nonfatal())
            except Exception:
                # Debug cache is optional and may never expose private payloads in logs.
                logger.info("[PRE_MAIN] stage=debug_cache status=snapshot_failed")

            # Note: We no longer handle harmful content rejection here.
            # Instead, we let it flow through to the stream consumer which will handle it properly
            # with the normal streaming flow, ensuring the frontend gets proper completion signals.
        except SoftTimeLimitExceeded:
            # Stop uses the same signal as the Celery soft deadline. The sync
            # wrapper checks the cancellation intent before settling the turn.
            raise
        except Exception as e:
            logger.error(f"[Task ID: {task_id}] Error during preprocessing: {e}", exc_info=True)
            raise RuntimeError(f"Preprocessing failed: {e}") from e

        try:
            # --- Billing preflight validation ---
            # Ensure that we have pricing info configured for the selected provider/model BEFORE we start streaming.
            # Fixed replies never dispatch an answer model, so no provider price is needed.
            if fixed_active_input_reply:
                logger.info("[Task ID: %s] Fixed active-input reply has no model billing", task_id)
            elif preprocessing_result and preprocessing_result.can_proceed:
                try:
                    if not preprocessing_result.selected_main_llm_model_id:
                        raise RuntimeError("Selected main LLM model id missing from preprocessing result.")

                    full_model_id: str = preprocessing_result.selected_main_llm_model_id

                    # Validate provider pricing exists via local worker ConfigManager only.
                    if not celery_config.config_manager:
                        raise RuntimeError("Global ConfigManager not initialized in worker. Provider pricing unavailable.")

                    # Expected format: "provider/model_name" (e.g., "openai/gpt-5").
                    # If a stale client/config emits a raw model id, recover to a billable fallback
                    # instead of dropping the user request before any response can stream.
                    if "/" not in full_model_id:
                        resolved_provider = celery_config.config_manager.find_provider_for_model(full_model_id)
                        if resolved_provider:
                            full_model_id = f"{resolved_provider}/{full_model_id}"
                        else:
                            logger.warning(
                                f"[Task ID: {task_id}] Billing preflight received unresolved model id "
                                f"'{full_model_id}'. Falling back to {DEFAULT_FALLBACK_MODEL}."
                            )
                            full_model_id = DEFAULT_FALLBACK_MODEL

                    provider_prefix, model_suffix = full_model_id.split("/", 1)  # Keep nested model ids intact for pricing lookup
                    preprocessing_result.selected_main_llm_model_id = full_model_id

                    provider_pricing_cfg = celery_config.config_manager.get_provider_config(provider_prefix)
                    if not provider_pricing_cfg:
                        raise RuntimeError(
                            f"Pricing configuration missing for provider '{provider_prefix}'. Ensure '/app/backend/providers/{provider_prefix}.yml' is mounted for the worker."
                        )

                    model_pricing_details = celery_config.config_manager.get_model_pricing(provider_prefix, model_suffix)
                    if not model_pricing_details:
                        logger.warning(
                            f"[Task ID: {task_id}] Pricing details missing for model '{model_suffix}' "
                            f"under provider '{provider_prefix}'. Falling back to {DEFAULT_FALLBACK_MODEL}."
                        )
                        provider_prefix, model_suffix = DEFAULT_FALLBACK_MODEL.split("/", 1)
                        provider_pricing_cfg = celery_config.config_manager.get_provider_config(provider_prefix)
                        model_pricing_details = celery_config.config_manager.get_model_pricing(provider_prefix, model_suffix)
                        if not provider_pricing_cfg or not model_pricing_details:
                            raise RuntimeError(
                                f"Pricing details missing for fallback model '{DEFAULT_FALLBACK_MODEL}'. "
                                "Billing preflight cannot safely continue."
                            )
                        preprocessing_result.selected_main_llm_model_id = DEFAULT_FALLBACK_MODEL

                    logger.info(
                        f"[Task ID: {task_id}] Billing preflight validation passed for provider='{provider_prefix}', model='{model_suffix}'."
                    )
                except Exception as billing_preflight_exc:
                    logger.critical(
                        f"[Task ID: {task_id}] Billing preflight validation failed: {billing_preflight_exc}",
                        exc_info=True,
                    )
                    # Fail early to prevent unbillable processing
                    raise RuntimeError(f"Billing preflight failed: {billing_preflight_exc}")
            else:
                logger.info(f"[Task ID: {task_id}] Skipping billing preflight: preprocessing.can_proceed is False (reason: {getattr(preprocessing_result, 'rejection_reason', None)}).")

            await voice_dispatch_or_text(cache_service_instance, request_data)

            # Compress only after the exact answer model is known. Admin overrides still
            # take precedence, and any compression/provider failure remains non-fatal.
            if (
                not skip_chat_enrichment
                and preprocessing_result
                and preprocessing_result.can_proceed
                and preprocessing_result.selected_main_llm_model_id
                and cache_service_instance
                and encryption_service_instance
                and user_vault_key_id
            ):
                try:
                    compression_performed = await time_pre_main("compression", _compress_for_selected_model(
                        task_id=task_id,
                        request_data=request_data,
                        selected_model_id=preprocessing_result.selected_main_llm_model_id,
                        cache_service=cache_service_instance,
                        encryption_service=encryption_service_instance,
                        user_vault_key_id=user_vault_key_id,
                        secrets_manager=secrets_manager,
                        directus_service=directus_service_instance,
                    ))
                except Exception as compression_error:
                    if isinstance(compression_error, RecoveryCheckpointPersistenceError):
                        raise
                    logger.error(
                        "[Task ID: %s] Model-aware chat compression failed non-fatally: %s",
                        task_id,
                        compression_error,
                        exc_info=True,
                    )

            # --- Handle Title and Mates Update (after preprocessing) ---
            # Note: We now handle title/mates updates for both successful and harmful content cases
            # since harmful content still gets processed through the stream consumer
            # Title and metadata will be sent via ai_typing_started event below

            # --- Notify client that main processing (typing) is starting ---
            # Note: We send typing indicator for successful and harmful content cases
            # since harmful content gets processed through the stream consumer with a predefined response.
            # SKIP for insufficient_credits: these generate a system notice (not an assistant response),
            # so showing a typing indicator would misleadingly look like a regular assistant is responding.
            should_send_typing = (
                preprocessing_result.rejection_reason != "insufficient_credits"
                and preprocessing_result.rejection_reason != "internal_error_llm_preprocessing_failed"
            ) if preprocessing_result else True
            if preprocessing_result and cache_service_instance and should_send_typing and not independent_reply:
                try:
                    # Use category from preprocessing_result for typing indicator
                    typing_category = preprocessing_result.category or "general_knowledge" # Default if category is None
                    # Get model_name from preprocessing_result
                    # CRITICAL: For error messages (e.g. insufficient credits), we don't show a model name
                    model_name = preprocessing_result.selected_main_llm_model_name if preprocessing_result.can_proceed else None
            
                    # Extract provider from the selected_main_llm_model_id (format: "provider/model")
                    # Then get the actual server (e.g., Cerebras) from the provider config
                    # CRITICAL: We must always extract a real server/provider name, never default to "AI"
                    provider_name = None  # Will be set from config
                    server_region = None  # Will be set from config (e.g., "EU", "US", "APAC")
            
                    if preprocessing_result.selected_main_llm_model_id:
                        logger.info(f"[Task ID: {task_id}] Starting provider name extraction from model_id: '{preprocessing_result.selected_main_llm_model_id}'")
                        model_id_parts = preprocessing_result.selected_main_llm_model_id.split("/", 1)
                        if len(model_id_parts) == 2:
                            provider_id = model_id_parts[0]
                            model_id = model_id_parts[1]
                            logger.debug(f"[Task ID: {task_id}] Parsed provider_id='{provider_id}', model_id='{model_id}'")
                    
                            # Get the actual server running the model from ConfigManager
                            if celery_config.config_manager:
                                provider_config = celery_config.config_manager.get_provider_config(provider_id)
                                if provider_config and 'models' in provider_config:
                                    logger.debug(f"[Task ID: {task_id}] Provider config found for '{provider_id}', has {len(provider_config['models'])} model(s)")
                                    # Find the model in the provider config
                                    model_found = False
                                    available_model_ids = [m.get('id') for m in provider_config['models']]
                                    logger.debug(f"[Task ID: {task_id}] Searching for model_id='{model_id}' in available models: {available_model_ids}")
                                    for model_cfg in provider_config['models']:
                                        if model_cfg.get('id') == model_id:
                                            model_found = True
                                            # Get the default_server (e.g., "cerebras")
                                            default_server_id = model_cfg.get('default_server')
                                            logger.debug(f"[Task ID: {task_id}] Model '{model_id}' has default_server='{default_server_id}', servers list exists: {'servers' in model_cfg}")
                                    
                                            if default_server_id and 'servers' in model_cfg:
                                                # Find the server entry and get its name
                                                server_found = False
                                                servers_list = model_cfg['servers']
                                                logger.debug(f"[Task ID: {task_id}] Searching for server '{default_server_id}' in {len(servers_list)} server(s): {[s.get('id') for s in servers_list]}")
                                        
                                                for server in servers_list:
                                                    server_id = server.get('id')
                                                    logger.debug(f"[Task ID: {task_id}] Checking server id '{server_id}' against default_server '{default_server_id}' (match: {server_id == default_server_id})")
                                                    if server_id == default_server_id:
                                                        provider_name = server.get('name')
                                                        server_region = server.get('region')  # e.g., "EU", "US", "APAC"
                                                        logger.debug(f"[Task ID: {task_id}] Server match found! Server name: '{provider_name}', region: '{server_region}'")
                                                        if not provider_name:
                                                            # Server name not set, use capitalized server ID
                                                            provider_name = default_server_id.capitalize()
                                                            logger.warning(f"[Task ID: {task_id}] Server '{default_server_id}' found but has no 'name' field, using capitalized ID '{provider_name}'")
                                                        else:
                                                            logger.info(f"[Task ID: {task_id}] ✅ Successfully extracted server name '{provider_name}', region '{server_region}' for default_server '{default_server_id}' in model '{model_id}'")
                                                        server_found = True
                                                        break
                                                if not server_found:
                                                    # Server not found in servers list, use capitalized server ID
                                                    provider_name = default_server_id.capitalize()
                                                    logger.warning(f"[Task ID: {task_id}] Server '{default_server_id}' not found in servers list for model '{model_id}'. Available server IDs: {[s.get('id') for s in servers_list]}. Using capitalized ID '{provider_name}'")
                                            else:
                                                # Model found but no default_server or servers configured
                                                # Fallback to provider name from provider config
                                                provider_name = provider_config.get('name') or provider_id.capitalize()
                                                if not default_server_id:
                                                    logger.warning(f"[Task ID: {task_id}] Model '{model_id}' has no default_server configured, using provider name '{provider_name}'")
                                                else:
                                                    logger.warning(f"[Task ID: {task_id}] Model '{model_id}' has no servers list configured, using provider name '{provider_name}'")
                                            break
                            
                                    if not model_found:
                                        # Model not found in config, fallback to provider name from provider config
                                        provider_name = provider_config.get('name') or provider_id.capitalize()
                                        logger.warning(f"[Task ID: {task_id}] Model '{model_id}' not found in provider '{provider_id}' config, using provider name '{provider_name}'")
                                elif provider_config:
                                    # Provider config exists but no models list, use provider name
                                    provider_name = provider_config.get('name') or provider_id.capitalize()
                                    logger.warning(f"[Task ID: {task_id}] Provider '{provider_id}' config has no models list, using provider name '{provider_name}'")
                                else:
                                    # Provider config not found, use capitalized provider ID as fallback
                                    provider_name = provider_id.capitalize()
                                    logger.warning(f"[Task ID: {task_id}] Provider config not found for '{provider_id}', using capitalized provider ID '{provider_name}'")
                            else:
                                # ConfigManager not available, use capitalized provider ID as fallback
                                provider_name = provider_id.capitalize()
                                logger.warning(f"[Task ID: {task_id}] ConfigManager not available, using capitalized provider ID '{provider_name}'")
                    
                            logger.debug(f"[Task ID: {task_id}] Final provider name: '{provider_name}' from model_id '{preprocessing_result.selected_main_llm_model_id}'")
                        else:
                            # Model ID doesn't have expected format (provider/model)
                            # Try to extract provider from the beginning of the string
                            logger.warning(f"[Task ID: {task_id}] Model ID '{preprocessing_result.selected_main_llm_model_id}' doesn't have expected format 'provider/model'.")
                            # Use the first part as provider ID if it exists
                            if model_id_parts and len(model_id_parts) > 0:
                                potential_provider = model_id_parts[0]
                                provider_name = potential_provider.capitalize()
                                logger.warning(f"[Task ID: {task_id}] Using extracted provider ID '{provider_name}' from malformed model ID")
                            else:
                                # Last resort: use the whole model ID as provider name
                                provider_name = preprocessing_result.selected_main_llm_model_id.capitalize()
                                logger.warning(f"[Task ID: {task_id}] Using entire model ID as provider name '{provider_name}'")
                    else:
                        # selected_main_llm_model_id is None - this is a critical error, but we still need a fallback
                        logger.error(f"[Task ID: {task_id}] selected_main_llm_model_id is None or empty! Cannot determine provider name. This should not happen.")
                        # Try to get provider name from category or other sources
                        # As absolute last resort, use the category name
                        if preprocessing_result.category:
                            provider_name = preprocessing_result.category.capitalize()
                            logger.warning(f"[Task ID: {task_id}] Using category '{provider_name}' as provider name fallback")
                        else:
                            # This should never happen in normal operation
                            provider_name = "Unknown"
                            logger.error(f"[Task ID: {task_id}] No provider name could be determined! Using 'Unknown' as last resort.")
            
                    # Final validation - ensure we have a provider name
                    if not provider_name:
                        logger.error(f"[Task ID: {task_id}] CRITICAL: provider_name is still None after all extraction attempts!")
                        provider_name = "Unknown"
            
                    # Persist server provider/region on preprocessing_result so stream_consumer.py
                    # can include them in usage_details for billing persistence to the usage collection
                    preprocessing_result.server_provider_name = provider_name
                    preprocessing_result.server_region = server_region
            
                    # Log the final provider name and server region that will be sent to client
                    logger.info(f"[Task ID: {task_id}] Provider name to send to client: '{provider_name}', server region: '{server_region}'")
            
                    typing_payload_data = {}
                    if not typing_lifecycle.started:
                        # CROSS-DEVICE FIX: Fetch encrypted_chat_key so secondary devices can
                        # decrypt messages without generating a wrong random key.
                        # The ai_typing_started event arrives BEFORE the AI response, so this
                        # gives secondary devices the key early enough to avoid queuing issues.
                        #
                        # For NEW chats, the cache may not have the key yet (the client's
                        # sendEncryptedStoragePackage/persist_encrypted_chat_metadata Celery task
                        # may not have completed). Fall back to Directus if cache misses.
                        encrypted_chat_key_for_typing = (
                            await typing_chat_key(typing_chat_key_read, cache_service_instance, request_data.user_id,
                                                 request_data.chat_id, task_id)
                            if typing_chat_key_read else None)

                        # Build typing payload with conditional metadata (only for new chats)
                        typing_payload_data = {
                            "type": "ai_processing_started_event",
                            "event_for_client": "ai_typing_started",
                            "task_id": task_id, # This is the AI's message_id for the new message being generated
                            "chat_id": request_data.chat_id,
                            "user_id_uuid": request_data.user_id, # Actual user ID for routing
                            "user_id_hash": request_data.user_id_hash, # Hashed user ID for logging/internal use
                            "user_message_id": request_data.message_id, # ID of the user message that triggered this AI response
                            "category": typing_category, # Send category instead of mate_name
                            "model_name": model_name, # Add model_name to the payload
                            "provider_name": provider_name, # Add provider_name to the payload
                            "server_region": server_region, # Add server region to the payload (e.g., "EU", "US", "APAC")
                            # CRITICAL: Include is_continuation flag so client knows to skip re-persisting the user message
                            # When this is True, the user message was already persisted before the app settings/memories
                            # or focus mode deferred activation pause
                            "is_continuation": request_data.is_app_settings_memories_continuation or request_data.is_focus_mode_continuation or request_data.is_sub_chat_continuation or request_data.is_async_skill_continuation,
                        }
                        if request_data.is_async_skill_continuation:
                            typing_payload_data.update(
                                {
                                    "is_async_skill_continuation": True,
                                    "original_user_message_id": request_data.original_user_message_id or request_data.message_id,
                                    "async_skill_task_id": request_data.async_skill_task_id,
                                }
                            )

                        # Include encrypted_chat_key so secondary devices can cache it early
                        if encrypted_chat_key_for_typing:
                            typing_payload_data["encrypted_chat_key"] = encrypted_chat_key_for_typing

                        # Log the complete typing payload for debugging
                        logger.info(f"[Task ID: {task_id}] Typing payload BEFORE adding title/icon: category={typing_category}, model_name={model_name}, provider_name={provider_name}, server_region={server_region}")

                        # Jev can choose bounded icon/category metadata before main inference,
                        # while the generated title intentionally arrives from postprocessing.
                        if preprocessing_result.icon_names:
                            typing_payload_data["icon_names"] = preprocessing_result.icon_names
                            logger.info(
                                f"[Task ID: {task_id}] NEW CHAT: Including icon metadata in typing event "
                                f"(icon_count={len(preprocessing_result.icon_names)})"
                            )
                        if preprocessing_result.title:
                            typing_payload_data["title"] = preprocessing_result.title
                            logger.info(
                                f"[Task ID: {task_id}] Including fallback-generated title in typing event "
                                f"(title_length={len(preprocessing_result.title)})"
                            )
                        if not preprocessing_result.title and not preprocessing_result.icon_names:
                            logger.debug(f"[Task ID: {task_id}] FOLLOW-UP MESSAGE: No title/icon_names generated (chat already has metadata)")

                    # CRITICAL: Skip WebSocket events for external requests (REST API)
                    # This prevents typing indicators from popping up in the web app when a user makes an API call.
                    if not request_data.is_external:
                        async def seal_initial_metadata():
                            if fixed_active_input_reply:
                                return None
                            if early_metadata_task and preprocessing_result.can_proceed:
                                try:
                                    generated = await early_metadata_task
                                    if generated:
                                        early_chat_metadata.update(title=generated.title, summary=generated.summary)
                                except Exception as exc:
                                    logger.info("Early metadata unavailable (%s)", type(exc).__name__)
                            if await cache_service_instance.get_active_ai_task(request_data.chat_id) != task_id:
                                return None
                            return await persist_generated_metadata(
                                request=request_data, task_id=task_id, stage="initial",
                                metadata={"title": early_chat_metadata.get("title") or preprocessing_result.title,
                                          "summary": early_chat_metadata.get("summary"),
                                          "category": typing_category if not request_data.chat_has_title else None,
                                          "icon": (preprocessing_result.icon_names or [None])[0] if not request_data.chat_has_title else None},
                            )

                        initial_metadata_operation = time_pre_main("metadata_job", seal_initial_metadata())
                        # StageOne already published the selected Mate. Its later
                        # sealed metadata notice can join at first visible output.
                        if (typing_lifecycle.started or early_metadata_task) and preprocessing_result.can_proceed:
                            initial_metadata_task = asyncio.create_task(initial_metadata_operation)
                            initial_metadata_job = None
                        else:
                            initial_metadata_job = await initial_metadata_operation
                        if initial_metadata_job and not typing_lifecycle.started:
                            typing_payload_data["metadata_recovery_job"] = initial_metadata_job
                        typing_indicator_channel = f"ai_typing_indicator_events::{request_data.user_id_hash}" # Channel uses hashed ID
                        was_early_typing = typing_lifecycle.started
                        if not typing_lifecycle.started:
                            await typing_lifecycle.finish_preprocessing(
                                can_proceed=preprocessing_result.can_proceed,
                                late_payload=typing_payload_data,
                                metadata_recovery_job=initial_metadata_job,
                            )
                            logger.info(f"[Task ID: {task_id}] Published '{typing_payload_data['event_for_client']}' event to Redis channel '{typing_indicator_channel}' with metadata for encryption.")
                        elif initial_metadata_job:
                            # The first typing event already persisted the user turn.
                            # Deliver the later sealed metadata job without replaying it.
                            await typing_lifecycle.finish_preprocessing(
                                can_proceed=preprocessing_result.can_proceed,
                                metadata_recovery_job=initial_metadata_job,
                            )

                        # --- TEST RECORD: capture typing_started event ---
                        if _fixture_recorder and not was_early_typing:
                            _fixture_recorder.record_typing_started(
                                category=typing_payload_data.get("category"),
                                model_name=typing_payload_data.get("model_name"),
                                provider_name=typing_payload_data.get("provider_name"),
                                server_region=typing_payload_data.get("server_region"),
                                icon_names=typing_payload_data.get("icon_names"),
                            )
                    else:
                        logger.info(f"[Task ID: {task_id}] External request detected. Skipping '{typing_payload_data['event_for_client']}' Redis publish for Web App.")
                except Exception as e_typing_pub:
                    event_name_for_log = typing_payload_data.get('event_for_client', 'ai_typing_started') if 'typing_payload_data' in locals() else 'ai_typing_started'
                    logger.error(f"[Task ID: {task_id}] Failed to publish event for '{event_name_for_log}' to Redis: {e_typing_pub}", exc_info=True)
            elif not cache_service_instance and preprocessing_result and preprocessing_result.can_proceed:
                logger.warning(f"[Task ID: {task_id}] Cache service not available. Skipping 'ai_typing_started' Redis publish.")


            preprocessing_ready_for_main = True
        finally:
            if not preprocessing_ready_for_main:
                await _settle_optional_debug_cache(
                    debug_cache_task, debug_cache_started_at, wait_for_budget=False,
                    write_cancelled=debug_cache_write_cancelled,
                )
                await _drain_preparation_tasks(
                    initial_metadata_task, early_metadata_task, deferred_summary_task,
                )

        if deferred_summary_task is not None and deferred_summary_task not in (
            _owned_summary_tasks.get() or []
        ):
            await deferred_summary_task
        # --- Step 2: Main Processing (with streaming) ---
        # Sync wrapper handles Celery state update for progress
        logger.info(f"[Task ID: {task_id}] Starting main processing step (streaming)...")

        # Old debug log for "Main-processing Input (from PreprocessingResult)" is removed.
        # llm_utils.py logs the input to the main processing LLM call.
    
        aggregated_final_response: str = ""
        revoked_in_consumer = False
        soft_limited_in_consumer = False
        thinking_content: list = []  # Accumulated thinking chunks from the stream (for debug cache only)

        async def publish_initial_metadata_after_seal():
            if not initial_metadata_task:
                return
            # Persistence is nonfatal and queues only sealed bytes on outage.
            initial_metadata_job = await time_pre_main("metadata_barrier_wait", initial_metadata_task)
            if initial_metadata_job:
                try:
                    # The write is durable; only the current chat owner may
                    # announce its recovery reference to live clients.
                    if await cache_service_instance.get_active_ai_task(request_data.chat_id) != task_id:
                        return
                    await typing_lifecycle.finish_preprocessing(
                        can_proceed=preprocessing_result.can_proceed,
                        metadata_recovery_job=initial_metadata_job,
                    )
                except Exception as exc:
                    logger.warning("[Task ID: %s] Sealed metadata notice unavailable (%s)",
                                   task_id, type(exc).__name__)

        if initial_metadata_task:
            # Metadata persistence never gates first visible or spoken output
            # (text or voice). It is joined before the turn is finalized. Its sealed notification may arrive while main is streaming.
            initial_metadata_notice_task = asyncio.create_task(publish_initial_metadata_after_seal())

        try:
            skill_config_dict = skill_config.model_dump(mode="json") if hasattr(skill_config, "model_dump") else {}
            from backend.apps.ai.processing.main_processor import (
                _scoped_diffable_embed_prefetch, _scoped_context_summary_barrier,
            )
            voice_binding = await voice_dispatch_or_text(cache_service_instance, request_data)
            request_data._verified_live_voice_dispatch = voice_binding is not None
            request_data._call_owns_speech = bool(voice_binding and voice_binding.warm_speech)
            turn_timeline.mark("worker_main_start")
            with ai_phase_span("main"):
                _log_team_ai_pipeline_stage(request_data, task_id, "main", "started")
                pending_summary = next(iter(_owned_summary_tasks.get() or []), None)
                with _scoped_diffable_embed_prefetch(task_id, request_data.chat_id, prefetched_diffable_embeds), \
                        _scoped_context_summary_barrier(task_id, request_data.chat_id, request_data.message_id, pending_summary):
                    aggregated_final_response, revoked_in_consumer, soft_limited_in_consumer, thinking_content, main_processor_debug_metadata = await _consume_main_processing_stream(  # type: ignore[assignment]
                        task_id=task_id,
                        request_data=request_data,
                        preprocessing_result=preprocessing_result,
                        base_instructions=base_instructions,
                        directus_service=directus_service_instance,
                        encryption_service=encryption_service_instance,
                        user_vault_key_id=user_vault_key_id,
                        all_mates_configs=all_mates_configs,
                        discovered_apps_metadata=discovered_apps_metadata,
                        cache_service=cache_service_instance,
                        secrets_manager=secrets_manager,
                        # Pass always-include skills from skill config - these skills are ALWAYS available
                        # to the main LLM regardless of preprocessing preselection.
                        # This is a safety net for critical skills like web-search that should be available
                        # for follow-up queries even when preprocessing fails to detect the user's intent.
                        always_include_skills=skill_config.always_include_skills if skill_config else None,
                        user_overrides=user_overrides,  # Pass user overrides for skip-permission logic on mentioned keys
                        skill_config_dict=skill_config_dict,
                        completion_timing=completion_timing,
                        voice_waiting_started_at=voice_waiting_started_at,
                        owned_live_speech=_owned_live_speech.get(),
                        fast_voice_call=bool(opening_model and voice_binding),
                        voice_opening_task=voice_opening_task,
                        early_voice_track=early_voice_track,
                        early_voice_handoff_task=early_voice_handoff_task,
                    )
                if not revoked_in_consumer and not soft_limited_in_consumer:
                    budget_failure = _orchestration_budget_failure_result(main_processor_debug_metadata)
                    if budget_failure is not None:
                        return budget_failure
                    if request_data.orchestration_id and preprocessing_result and not preprocessing_result.can_proceed:
                        # The consumer has already sealed/published the predefined
                        # notice. It is a rejected request, never a research report.
                        rejection = preprocessing_result.rejection_reason
                        bounded_reason = rejection if rejection in {
                            "insufficient_credits", "harmful_or_illegal_detected", "misuse_detected",
                            "request_purpose_declined", "internal_error_llm_preprocessing_failed",
                        } else "preprocessing_rejected"
                        await _cleanup_on_task_failure(
                            task_id=task_id, chat_id=request_data.chat_id, message_id=request_data.message_id,
                            user_id=request_data.user_id, user_id_hash=request_data.user_id_hash,
                            user_vault_key_id=user_vault_key_id,
                            error_message="Research request rejected during preprocessing.",
                            cache_service=cache_service_instance, directus_service=directus_service_instance,
                            encryption_service=encryption_service_instance, request_data=request_data,
                            skill_config_dict=skill_config_dict,
                        )
                        return {
                            "status": "preprocessing_failed", "failure_reason": bounded_reason,
                            "reason": "PreprocessingFailure", "message": "Research stopped before inference because preprocessing rejected the request.",
                            "preprocessing_summary": {"can_proceed": False, "rejection_reason": bounded_reason},
                            "main_processing_output": aggregated_final_response, "postprocessing_summary": {},
                            "interrupted_by_soft_time_limit": False, "interrupted_by_revocation": False,
                            "_celery_task_state": "FAILURE",
                        }
                _log_team_ai_pipeline_stage(request_data, task_id, "main", "completed")
            logger.info(f"[Task ID: {task_id}] Main processing stream consumed.")
            if getattr(request_data, "_pending_async_recovery_handoff", None):
                # Reuse the canonical atomic queue drain/transfer, including
                # accepted followers that arrived before this source paused. A Focus
                # continuation releases the admitted root's marker, as cleanup does.
                from backend.shared.python_utils.focus_continuation_history import focus_authority_root
                handoff = await _handoff_queued_after_task_failure(
                    request_data, skill_config_dict, focus_authority_root(request_data, task_id),
                    cache_service_instance, directus_service_instance,
                )
                if handoff is _FailureHandoffOutcome.OWNED_MARKER_CLEARED:
                    from backend.apps.ai.tasks.async_skill_continuation import dispatch_deferred_async_skill_continuations
                    await dispatch_deferred_async_skill_continuations(
                        cache_service=cache_service_instance, user_id=request_data.user_id,
                        chat_id=request_data.chat_id,
                    )
                return {
                    "task_id": task_id, "status": "waiting_for_async_completion",
                    "preprocessing_summary": {}, "main_processing_output": None, "postprocessing_summary": {},
                    "interrupted_by_soft_time_limit": False, "interrupted_by_revocation": False,
                    "_celery_task_state": "SUCCESS",
                }
            if (main_processor_debug_metadata or {}).get("same_turn_skill_paused"):
                if debug_cache_task:
                    await _settle_optional_debug_cache(
                        debug_cache_task, debug_cache_started_at, wait_for_budget=False,
                        write_cancelled=debug_cache_write_cancelled,
                    )
                    debug_cache_task = None
                cleared = await cache_service_instance.clear_active_ai_task_if_matches(
                    request_data.chat_id, task_id,
                )
                if cleared:
                    from backend.apps.ai.tasks.async_skill_continuation import dispatch_same_turn_barrier
                    await dispatch_same_turn_barrier(
                        cache_service=cache_service_instance,
                        batch_id=main_processor_debug_metadata["same_turn_batch_id"],
                    )
                if request_data.same_turn_batch_id:
                    from backend.apps.ai.tasks.async_skill_continuation import release_same_turn_handoffs
                    await release_same_turn_handoffs(request_data)
                return {
                    "task_id": task_id, "status": "waiting_for_skill_completion",
                    "preprocessing_summary": {}, "main_processing_output": None,
                    "postprocessing_summary": {},
                    "interrupted_by_soft_time_limit": False,
                    "interrupted_by_revocation": False,
                    "_celery_task_state": "SUCCESS",
                }
            if debug_cache_task:
                await _settle_optional_debug_cache(
                    debug_cache_task, debug_cache_started_at, wait_for_budget=True,
                    write_cancelled=debug_cache_write_cancelled,
                )
                debug_cache_task = None

            # --- TEST RECORD: capture final response and save fixture ---
            if _fixture_recorder:
                # Extract usage data from debug metadata if available
                _rec_usage = main_processor_debug_metadata or {}
                _fixture_recorder.record_usage(
                    model_name=preprocessing_result.selected_main_llm_model_name if preprocessing_result else None,
                )
                if thinking_content:
                    _fixture_recorder.record_thinking_content("".join(thinking_content))
                _fixture_recorder.set_response(aggregated_final_response)
                try:
                    fixture_path = _fixture_recorder.save()
                    logger.info(f"[Task ID: {task_id}] TEST RECORD: Fixture saved to {fixture_path}")
                except Exception as e_rec:
                    logger.error(f"[Task ID: {task_id}] TEST RECORD: Failed to save fixture: {e_rec}", exc_info=True)

            # --- Cache debug data for main processor stage ---
            # This caches the last 10 requests for debugging purposes (encrypted, 30-minute TTL)
            # IMPORTANT: Store FULL content to enable proper debugging of the AI decision process
            try:
                if not skip_chat_enrichment and cache_service_instance and encryption_service_instance:
                    # Safely serialize preprocessing_result to avoid serialization errors
                    # Use mode='json' for JSON-safe output, catching any serialization issues
                    preprocessing_result_dict = None
                    if preprocessing_result:
                        try:
                            preprocessing_result_dict = preprocessing_result.model_dump(mode='json')
                        except Exception as e_serialize:
                            logger.error(f"[Task ID: {task_id}] Failed to serialize preprocessing_result for debug cache: {e_serialize}")
                            # Fallback: try to capture key fields manually
                            preprocessing_result_dict = {
                                "serialization_error": str(e_serialize),
                                "can_proceed": getattr(preprocessing_result, 'can_proceed', None),
                                "category": getattr(preprocessing_result, 'category', None),
                            }
                
                    # Prepare main processor input data with FULL preprocessing result
                    # and debug metadata from main_processor (system prompt, tools, message history)
                    main_processor_input = {
                        "chat_id": request_data.chat_id,
                        "task_id": task_id,
                        # Full preprocessing result that drives main processor behavior
                        "preprocessing_result": preprocessing_result_dict,
                        # Key fields extracted for quick reference
                        "preprocessing_can_proceed": preprocessing_result.can_proceed if preprocessing_result else None,
                        "preprocessing_selected_model": preprocessing_result.selected_main_llm_model_id if preprocessing_result else None,
                        "preprocessing_category": preprocessing_result.category if preprocessing_result else None,
                        "preprocessing_preselected_skills": preprocessing_result.relevant_app_skills if preprocessing_result else [],
                        "preprocessing_chat_summary": preprocessing_result.chat_summary if preprocessing_result else None,
                        "preprocessing_chat_tags": preprocessing_result.chat_tags if preprocessing_result else [],
                        # Context info
                        "message_history_count": len(request_data.message_history) if request_data.message_history else 0,
                        "discovered_apps_count": len(discovered_apps_metadata) if discovered_apps_metadata else 0,
                        "discovered_app_ids": list(discovered_apps_metadata.keys()) if discovered_apps_metadata else [],
                        "always_include_skills": skill_config.always_include_skills if skill_config else None,
                        "user_vault_key_id": user_vault_key_id,
                        "mates_count": len(all_mates_configs) if all_mates_configs else 0,
                        # --- Debug metadata from main_processor (P0/P1/P2 enrichment) ---
                        # Full system prompt sent to the LLM (the most important missing piece for debugging)
                        "system_prompt": main_processor_debug_metadata.get("system_prompt") if main_processor_debug_metadata else None,
                        "system_prompt_char_count": main_processor_debug_metadata.get("system_prompt_char_count", 0) if main_processor_debug_metadata else 0,
                        # Tool names and description previews available to the LLM
                        "available_tools": main_processor_debug_metadata.get("available_tools") if main_processor_debug_metadata else None,
                        "available_tools_count": main_processor_debug_metadata.get("available_tools_count", 0) if main_processor_debug_metadata else 0,
                        # Truncated message history (first + last 3 messages) sent to the LLM
                        "message_history_sent_to_llm": main_processor_debug_metadata.get("message_history_sent_to_llm") if main_processor_debug_metadata else None,
                        "message_history_sent_to_llm_total": main_processor_debug_metadata.get("message_history_total_count", 0) if main_processor_debug_metadata else 0,
                    }
                
                    # Prepare main processor output data with FULL response
                    thinking_text = "".join(thinking_content) if thinking_content else None
                    main_processor_output = {
                        # FULL AI response for debugging
                        "full_response": aggregated_final_response,
                        "response_length": len(aggregated_final_response) if aggregated_final_response else 0,
                        "revoked_in_consumer": revoked_in_consumer,
                        "soft_limited_in_consumer": soft_limited_in_consumer,
                        # Thinking content from reasoning models (Gemini, Anthropic) — displayed in separate section
                        "thinking_content": thinking_text,
                        "thinking_length": len(thinking_text) if thinking_text else 0,
                    }
                
                    await cache_service_instance.cache_debug_request_entry(
                        encryption_service=encryption_service_instance,
                        task_id=task_id,
                        chat_id=request_data.chat_id,
                        user_id=request_data.user_id,
                        stage="main_processor",
                        input_data=main_processor_input,
                        output_data=main_processor_output,
                    )
                    logger.info(f"[Task ID: {task_id}] Cached main_processor debug data (admin only)")
            except Exception as e_debug:
                # Don't fail the task if debug caching fails - log at ERROR level with full traceback
                logger.error(f"[Task ID: {task_id}] Failed to cache main_processor debug data (non-fatal): {e_debug}", exc_info=True)

            # Sync wrapper handles Celery state update for progress
            task_was_revoked = revoked_in_consumer # Update overall flag
            task_was_soft_limited = soft_limited_in_consumer # Update overall flag

        except SoftTimeLimitExceeded:
            logger.warning(f"[Task ID: {task_id}] Soft time limit exceeded during task execution (around _consume_main_processing_stream call).")
            task_was_soft_limited = True # Set overall flag
            raise # Re-raise for sync wrapper to handle Celery state
        except Exception as e:
            if _was_account_recovery_fenced(e):
                # The sync wrapper settles this as revoked without accessing
                # account data already removed by the deletion transaction.
                raise
            # Check for revocation if an unexpected error occurs
            # Use .state == 'REVOKED' for checking revocation status
            if celery_config.app.AsyncResult(task_id).state == TASK_STATE_REVOKED:
                logger.warning(f"[Task ID: {task_id}] Task revoked during or after main processing stream execution.")
                task_was_revoked = True # Set overall flag
            else:
                logger.error(f"[Task ID: {task_id}] Error during main processing stream execution: {e}", exc_info=True)
            raise RuntimeError(f"Main processing stream execution failed: {e}") from e
        finally:
            if debug_cache_task:
                await _settle_optional_debug_cache(
                    debug_cache_task, debug_cache_started_at, wait_for_budget=False,
                    write_cancelled=debug_cache_write_cancelled,
                )
            await _settle_metadata_before_finalize(initial_metadata_notice_task, initial_metadata_task)
            await _drain_preparation_tasks(initial_metadata_notice_task, initial_metadata_task, early_metadata_task)

    if legacy_batch_proof is not None:
        if cache_service_instance is None:
            raise RequiredRecoveryOutputError("Queued completion context cache unavailable")
        completion_plaintext = json.dumps({
                "task_id": task_id,
                "chat_id": request_data.chat_id,
                "owner_id": request_data.user_id,
                "hashed_team_id": request_data.team_id_hash,
                "request_data_dict": request_data.model_dump(),
                "skill_config_dict": skill_config.model_dump(),
                "legacy_batch_proof": legacy_batch_proof,
                "assistant_response": aggregated_final_response,
            }, separators=(",", ":"))
        completion_ciphertext, _ = await encryption_service_instance.encrypt_with_user_key(
            completion_plaintext, user_vault_key_id,
        )
        if not completion_ciphertext.startswith("vault:v"):
            raise RequiredRecoveryOutputError("Queued completion Vault encryption failed")
        await cache_service_instance.store_completed_queue_context(
            request_data.user_id, request_data.chat_id, task_id,
            user_vault_key_id, completion_ciphertext,
        )

    from backend.shared.python_utils.focus_continuation_history import (
        focus_authority_root, retain_focus_authority,
    )
    authority_task_id = focus_authority_root(request_data, task_id)
    awaiting_focus_continuation = bool(
        (main_processor_debug_metadata or {}).get("awaiting_focus_mode_continuation")
    )
    if awaiting_focus_continuation and cache_service_instance:
        await retain_focus_authority(cache_service_instance, request_data, task_id, skill_config.model_dump())

    # --- Queue Processing (after main processing, before post-processing) ---
    # Process queued messages immediately after main processing completes.
    # Only a same-turn resume may lease corrections parked for its checkpoint.
    parked_queue_owner = {"worker_task_id": task_id} if request_data.same_turn_batch_id else {}
    # This allows the next message to start processing while post-processing continues in parallel
    # Post-processing is independent (only generates suggestions) and doesn't conflict with starting new tasks
    if (cache_service_instance and not independent_reply and not awaiting_focus_continuation
            and (not request_data.is_focus_mode_continuation
                 or await cache_service_instance.get_active_ai_task(request_data.chat_id) == authority_task_id)):
        # Check for queued messages and process them
        # This implements the queue system: when main processing completes, process any queued messages
        from backend.apps.ai.processing.queued_steering import reconcile_queued_revision_quarantine
        if not await reconcile_queued_revision_quarantine(
            cache_service_instance, directus_service_instance, request_data.chat_id,
        ):
            raise RequiredRecoveryOutputError("Queued encrypted revision is unreconciled")
        queued_lease = None
        for _attempt in range(3):
            queued_lease = await cache_service_instance.lease_queued_message_prefix(
                request_data.chat_id, limit=20, **parked_queue_owner,
            )
            if queued_lease:
                break
            empty_status = await _complete_active_ai_turn_if_queue_empty(
                cache_service_instance, request_data, task_id, main_processor_debug_metadata,
            )
            if empty_status != 0:
                break
        else:
            raise RequiredRecoveryOutputError(
                "Queued message raced with active task completion repeatedly"
            )
        queued_messages = queued_lease["messages"] if queued_lease else []
        if queued_messages and queued_messages[0].get("recovery_task_id") == authority_task_id:
            if not await _ack_running_recovery_queue_prefix(
                request_data, authority_task_id, cache_service_instance, directus_service_instance,
            ):
                raise RequiredRecoveryOutputError("Completed recovery task still owns its queued prefix")
            queued_lease = await cache_service_instance.lease_queued_message_prefix(
                request_data.chat_id, limit=20, **parked_queue_owner,
            )
            queued_messages = queued_lease["messages"] if queued_lease else []
        if queued_messages and queued_messages[0].get("recovery_task_id"):
            with ai_phase_span("queue_handoff"):
                await _start_recovery_queued_follower(
                    prior_request=request_data, prior_task_id=authority_task_id,
                    queued_lease=queued_lease,
                    assistant_response=aggregated_final_response,
                    skill_config_dict=skill_config.model_dump(),
                    cache_service=cache_service_instance,
                    directus_service=directus_service_instance,
                )
            queued_messages = []
        elif queued_messages and await _ack_own_legacy_queue_prefix(
            request_data=request_data, task_id=authority_task_id,
            queued_lease=queued_lease, cache_service=cache_service_instance,
            directus_service=directus_service_instance,
        ):
            # Our own batch: the next lease (if any) holds only real followers.
            queued_lease = await cache_service_instance.lease_queued_message_prefix(
                request_data.chat_id, limit=20, **parked_queue_owner,
            )
            queued_messages = queued_lease["messages"] if queued_lease else []
            if not queued_messages:
                await _complete_active_ai_turn_if_queue_empty(
                    cache_service_instance, request_data, task_id, main_processor_debug_metadata,
                )
        
        if queued_messages and len(queued_messages) > 0:
            logger.info(f"[Task ID: {task_id}] Found {len(queued_messages)} queued message(s) for chat {request_data.chat_id}. Processing combined message (post-processing will continue in parallel).")
            
            # Combine multiple queued messages into one
            # If user sent "Also explain docker" then "and Ruby", combine to "Also explain docker\n\nand Ruby"
            queued_origin = request_data
            if queued_messages[0].get("user_id") != request_data.user_id:
                if not request_data.team_id:
                    raise RequiredRecoveryOutputError("Queued batch changed owner outside Team chat")
                queued_origin = AskSkillRequest.model_validate(queued_messages[0])
                if (queued_origin.team_id != request_data.team_id
                        or queued_origin.team_id_hash != request_data.team_id_hash):
                    raise RequiredRecoveryOutputError("Queued Team batch scope changed")
            if queued_origin.team_id:
                await directus_service_instance.team.require_team_role(
                    queued_origin.team_id, queued_origin.user_id,
                    {"owner", "admin", "member"},
                )
            from backend.shared.python_utils.voice_call_admission import voice_dispatch_or_text, queued_voice_delivery
            for member in queued_messages:
                await voice_dispatch_or_text(cache_service_instance, member)
            combined_message_ids, combined_content_parts = _validated_queued_messages(
                queued_origin, queued_lease,
            )
            combined_user_id = queued_origin.user_id
            combined_user_id_hash = queued_origin.user_id_hash
            combined_chat_id = request_data.chat_id
            combined_active_focus_id = None
            combined_chat_has_title = True  # Default to True since we're in an existing chat
            
            combined_active_focus_id = queued_messages[0].get("active_focus_id")
            combined_chat_has_title = queued_messages[0].get("chat_has_title", True)
            
            if combined_content_parts:
                # Combine messages with double newline separator
                combined_content = "\n\n".join(combined_content_parts)
                
                # Create a new combined message ID (use the first message's ID as base)
                combined_message_id = combined_message_ids[0] if combined_message_ids else f"{combined_chat_id}-{uuid.uuid4()}"
                
                logger.info(f"[Task ID: {task_id}] Combined {len(combined_content_parts)} queued messages into one. Combined content length: {len(combined_content)}")
                
                # Get updated message history including the just-completed AI response
                # This ensures the combined message has full context
                # Start with the original request's message history
                updated_message_history = queued_origin.model_dump(mode="json")["message_history"]
                if queued_origin is not request_data:
                    # The queued owner's history already ends in this queued turn.
                    # Rebuild it after the just-completed Team turn using that
                    # owner's context and keys, never the prior sender's cache.
                    updated_message_history = updated_message_history[:-1]
                    prior_user_turn = next(
                        (item.model_dump(mode="json") for item in reversed(request_data.message_history)
                         if item.role == "user" and item.message_id == request_data.message_id),
                        None,
                    )
                    if prior_user_turn and not any(
                        item.get("message_id") == request_data.message_id
                        for item in updated_message_history
                    ):
                        updated_message_history.append(prior_user_turn)
                
                # Add the completed AI response to history
                if aggregated_final_response:
                    updated_message_history.append({
                        "role": "assistant",
                        "content": aggregated_final_response,
                        "created_at": int(time.time()),
                        "sender_name": "assistant"
                    })
                
                # Add the combined user message(s) to history
                updated_message_history.append({
                    "role": "user",
                    "message_id": combined_message_id,
                    "content": combined_content,
                    "created_at": int(time.time()),
                    "sender_name": "user"
                })
                
                # Create a new AskSkillRequest for the combined message
                # Import the necessary modules
                from backend.apps.ai.skills.ask_skill import AskSkillRequest as AskSkillRequestType
                
                # Convert dict history back to AIHistoryMessage objects
                history_objects = []
                for msg_dict in updated_message_history:
                    history_objects.append(AIHistoryMessage(
                        role=msg_dict.get("role", "user"),
                        message_id=msg_dict.get("message_id"),
                        content=msg_dict.get("content", ""),
                        created_at=msg_dict.get("created_at", int(time.time())),
                        sender_name=msg_dict.get("sender_name", msg_dict.get("role", "user")),
                        category=msg_dict.get("category")
                    ))
                
                # Preserve the current task's selected mate for follow-up messages.
                # Without this, the preprocessor would re-select a mate based on category,
                # potentially switching to a different persona mid-conversation.
                current_mate_id = (
                    preprocessing_result.selected_mate_id if preprocessing_result
                    else queued_origin.mate_id
                ) if queued_origin is request_data else queued_origin.mate_id
                
                combined_request = AskSkillRequestType(
                    chat_id=combined_chat_id,
                    message_id=combined_message_id,
                    user_id=combined_user_id or request_data.user_id,
                    user_id_hash=combined_user_id_hash or request_data.user_id_hash,
                    message_history=history_objects,
                    current_user_content=combined_content,
                    active_input_reply=queued_messages[0].get("active_input_reply"),
                    active_input_steer_task_id=queued_messages[0].get("active_input_steer_task_id"),
                    active_input_steer_batch_id=queued_messages[0].get("active_input_steer_batch_id"),
                    **queued_voice_delivery(queued_messages),
                    agentic_context_ref=queued_messages[-1].get("agentic_context_ref"),
                    agentic_context_request_id=queued_messages[-1].get("agentic_context_request_id"),
                    agentic_context_turn_id=queued_messages[-1].get("agentic_context_turn_id"),
                    chat_has_title=combined_chat_has_title,
                    mate_id=current_mate_id,  # Preserve current mate instead of forcing re-selection
                    active_focus_id=combined_active_focus_id or request_data.active_focus_id,
                    user_preferences={},
                    embed_file_path_index=queued_origin.embed_file_path_index,
                    has_image_upload_embed=getattr(queued_origin, "has_image_upload_embed", False),
                    is_incognito=queued_origin.is_incognito,
                    is_external=queued_origin.is_external,
                    is_anonymous=queued_origin.is_anonymous,
                    team_id=queued_origin.team_id,
                    team_id_hash=queued_origin.team_id_hash,
                    team_workspace_type=queued_origin.team_workspace_type,
                    team_object_id_hash=queued_origin.team_object_id_hash,
                )
                
                # Dispatch a new Celery task for the combined queued message
                # This will be processed immediately, while post-processing continues in parallel
                try:
                    # Get skill config (same as original task)
                    skill_config_dict = skill_config.model_dump() if hasattr(skill_config, 'model_dump') else {}
                    
                    # Dispatch new task via Celery
                    with ai_phase_span("queue_handoff"):
                        legacy_batch_proof = None
                        if (not combined_request.is_incognito
                                and not combined_request.is_external
                                and not combined_request.is_anonymous):
                            if not (request_data.legacy_cutover_task_id
                                    or request_data.recovery_task_id
                                    or request_data.is_focus_mode_continuation):
                                raise RequiredRecoveryOutputError(
                                    "Queued saved turn lacks epoch-0 admission authority"
                                )
                            legacy_batch_proof = _legacy_queued_batch_proof(
                                combined_request, queued_lease, combined_message_ids,
                            )
                            combined_request.legacy_cutover_task_id = (
                                legacy_batch_proof["task_identity"]
                            )
                            combined_request.root_user_message_id = combined_message_id
                            queued_task_id = legacy_batch_proof["celery_task_id"]
                        else:
                            queued_task_id = str(uuid.uuid5(
                                uuid.NAMESPACE_URL,
                                "volatile-queue:" + hashlib.sha256(
                                    json.dumps({
                                        "user_id": combined_request.user_id,
                                        "chat_id": combined_request.chat_id,
                                        "raw": queued_lease["raw_messages"],
                                    }, sort_keys=True, separators=(",", ":")).encode()
                                ).hexdigest(),
                            ))
                        queued_headers = {}
                        from backend.shared.python_utils.volatile_embed_authority import (
                            MAIN_HEADER, AuthenticatedVolatileAI,
                            active_volatile_ai_context, make_main_header,
                            require_live_incognito_session,
                        )
                        volatile_parent = active_volatile_ai_context.get()
                        if combined_request.is_incognito or combined_request.is_external:
                            if (
                                volatile_parent is None
                                or combined_request.user_id != volatile_parent.owner_id
                                or combined_request.chat_id != volatile_parent.chat_id
                            ):
                                raise RequiredRecoveryOutputError(
                                    "Queued volatile turn lacks authenticated parent"
                                )
                            if volatile_parent.mode == "incognito":
                                await require_live_incognito_session(
                                    volatile_parent.session_nonce or "",
                                    volatile_parent.owner_hash,
                                )
                            queued_headers[MAIN_HEADER] = make_main_header(
                                AuthenticatedVolatileAI(
                                    owner_id=combined_request.user_id,
                                    owner_hash=combined_request.user_id_hash,
                                    mode=volatile_parent.mode,
                                    chat_id=combined_request.chat_id,
                                    message_id=combined_request.message_id,
                                    session_nonce=volatile_parent.session_nonce,
                                    hashed_team_id=volatile_parent.hashed_team_id,
                                ),
                                owner_id=combined_request.user_id,
                                owner_hash=combined_request.user_id_hash,
                                chat_id=combined_request.chat_id,
                                message_id=combined_request.message_id,
                                main_task_id=queued_task_id,
                                hashed_team_id=combined_request.team_id_hash,
                                expires_at=volatile_parent.expires_at,
                            )
                        if legacy_batch_proof is not None:
                            queued_owner_vault_key_id = user_vault_key_id
                            if combined_request.user_id != request_data.user_id:
                                queued_owner_vault_key_id = await cache_service_instance.get_user_vault_key_id(
                                    combined_request.user_id,
                                )
                                if not queued_owner_vault_key_id:
                                    queued_owner_profile = await directus_service_instance.get_user_profile(
                                        combined_request.user_id,
                                    )
                                    queued_owner_vault_key_id = (
                                        queued_owner_profile[1].get("vault_key_id")
                                        if queued_owner_profile and queued_owner_profile[1] else None
                                    )
                                if not queued_owner_vault_key_id:
                                    raise RequiredRecoveryOutputError(
                                        "Queued Team owner Vault key unavailable"
                                    )
                            paused_handoff = {
                                "task_id": queued_task_id,
                                "chat_id": combined_chat_id,
                                "owner_id": combined_request.user_id,
                                "hashed_team_id": combined_request.team_id_hash,
                                "request_data_dict": combined_request.model_dump(),
                                "skill_config_dict": skill_config_dict,
                                "legacy_batch_proof": legacy_batch_proof,
                                "lease": {
                                    "token": queued_lease["token"],
                                    "raw_messages": queued_lease["raw_messages"],
                                },
                            }
                            sealed_handoff = await _seal_legacy_queue_handoff(
                                paused_handoff, vault_key_id=queued_owner_vault_key_id,
                                cache_service=cache_service_instance,
                                encryption_service=encryption_service_instance,
                            )
                            paused_handoff_created = await cache_service_instance.store_paused_queue_handoff(
                                combined_request.user_id, combined_chat_id,
                                authority_task_id, sealed_handoff,
                            )
                        if not await cache_service_instance.transfer_active_ai_task(
                            combined_chat_id, authority_task_id, queued_task_id,
                        ):
                            if legacy_batch_proof is not None and paused_handoff_created:
                                await cache_service_instance.discard_paused_queue_handoff_if_matches(
                                    combined_chat_id, queued_task_id,
                                )
                            raise RequiredRecoveryOutputError(
                                "Queued handoff lost the active chat task fence"
                            )
                        if legacy_batch_proof is not None:
                            resumed_id = await resume_legacy_queued_handoff(
                                cache_service=cache_service_instance,
                                directus_service=directus_service_instance,
                                chat_id=combined_chat_id,
                                actor_user_id=combined_request.user_id,
                                hashed_team_id=combined_request.team_id_hash,
                            )
                            if resumed_id != queued_task_id:
                                raise RequiredRecoveryOutputError(
                                    "Queued legacy handoff was not dispatched"
                                )
                        else:
                            try:
                                new_task_result = celery_config.app.send_task(
                                    name='apps.ai.tasks.skill_ask',
                                    kwargs={
                                        "request_data_dict": combined_request.model_dump(),
                                        "skill_config_dict": skill_config_dict,
                                        "legacy_batch_proof": legacy_batch_proof,
                                    },
                                    queue='app_ai',
                                    task_id=queued_task_id,
                                    headers=queued_headers,
                                )
                                if not new_task_result or new_task_result.id != queued_task_id:
                                    raise RuntimeError("Queued broker dispatch returned a different task ID")
                            except Exception:
                                await cache_service_instance.clear_active_ai_task_if_matches(
                                    combined_chat_id, queued_task_id,
                                )
                                raise
                            if not await cache_service_instance.acknowledge_queued_message_prefix(
                                combined_chat_id, queued_lease,
                            ):
                                raise RequiredRecoveryOutputError(
                                    "Queued broker accepted task but exact prefix ACK failed"
                                )
                    
                    logger.info(f"[Task ID: {task_id}] Dispatched new Celery task {queued_task_id} for combined queued message(s) in chat {combined_chat_id} (post-processing continues in parallel)")
                    if combined_message_ids:
                        await cache_service_instance.publish_event(
                            f"user_updates::{request_data.user_id_hash}", {
                                "event_for_client": "queued_message_started",
                                "user_id_uuid": request_data.user_id,
                                "payload": {"chat_id": combined_chat_id, "message_ids": combined_message_ids,
                                            "task_id": queued_task_id},
                            },
                        )
                    
                except Exception as e_queue:
                    logger.error(f"[Task ID: {task_id}] Failed to dispatch queued message task: {e_queue}", exc_info=True)
                    await cache_service_instance.publish_event(
                        f"chat_stream::{combined_chat_id}", {
                            "type": "error",
                            "code": "ai_dispatch_failed",
                            "message": "Queued message remains saved for retry; AI start was not confirmed.",
                            "chat_id": combined_chat_id,
                            "user_message_id": combined_message_id,
                            "message_id": combined_message_id,
                            "retryable": True,
                        },
                    )
                    await cache_service_instance.publish_event(
                        f"chat_stream::{combined_chat_id}", {
                            "type": "queued_handoff_paused",
                            "chat_id": combined_chat_id,
                            "user_id_uuid": request_data.user_id,
                            "user_id_hash": request_data.user_id_hash,
                            "reason_code": "queued_handoff_unavailable",
                        },
                    )
            else:
                logger.warning(f"[Task ID: {task_id}] Queued messages found but could not extract content for combining")
        else:
            logger.debug(f"[Task ID: {task_id}] No queued messages found for chat {request_data.chat_id}")

        # The queue handoff above clears this task's active marker when no newer
        # user turn is queued. Only then can a completed async job start its own
        # continuation without racing the original response.
        from backend.apps.ai.tasks.async_skill_continuation import (
            dispatch_deferred_async_skill_continuations,
        )
        await dispatch_deferred_async_skill_continuations(
            cache_service=cache_service_instance,
            user_id=request_data.user_id,
            chat_id=request_data.chat_id,
        )

    # No summary consumer/completion may overtake the marker retained during inference.
    await _join_deferred_summary()

    # --- Step 3: Post-Processing (Generate Suggestions and Metadata) ---
    # Post-processing continues even when revoked - we still have a partial response to process
    # Only skip if there's no response content at all.
    # CRITICAL: Skip post-processing for external requests (REST API)
    # External requests only care about the main response content, not suggestions or summary.
    # This also prevents 'post_processing_completed' events from being broadcasted to the web app.
    postprocessing_result: Optional[PostProcessingResult] = None
    # Explicit end_subchat tool reports are parent synthesis input, even when
    # the child has no visible final text. Generate navigation metadata from
    # that report through the normal postprocessor rather than storing it raw.
    postprocessing_response = (
        main_processor_debug_metadata.pop("_sub_chat_report_for_metadata", None)
        if request_data.is_sub_chat and isinstance(main_processor_debug_metadata, dict) else None
    ) or aggregated_final_response
    if (not skip_chat_enrichment and not task_was_soft_limited and postprocessing_response
            and not request_data.is_external):
        logger.info(f"[Task ID: {task_id}] Starting post-processing step...")

        # Get the last user message from request_data
        last_user_message = ""
        if request_data.message_history and len(request_data.message_history) > 0:
            # Find the last user message in history
            # Note: message_history contains AIHistoryMessage Pydantic models, not dicts
            for msg in reversed(request_data.message_history):
                if msg.role == "user" and msg.sender_name != "async_tool_result":
                    last_user_message = msg.content
                    break

        # Get chat summary and tags from preprocessing result (generated from full chat history)
        # CRITICAL: Check if preprocessing failed before accessing fields
        # If preprocessing failed (can_proceed=False or error_message set), chat_summary will be None/empty
        preprocessing_failed = (
            not preprocessing_result 
            or not preprocessing_result.can_proceed 
            or preprocessing_result.error_message is not None
        )
        
        chat_summary = preprocessing_result.chat_summary if preprocessing_result and not preprocessing_failed else None
        chat_tags = preprocessing_result.chat_tags if preprocessing_result and not preprocessing_failed else []

        # Extract available app IDs from discovered_apps_metadata for post-processing validation
        # NOTE: This must be defined before the preprocessing_failed branch, because
        # the debug caching code below references it regardless of which branch is taken.
        available_app_ids = list(discovered_apps_metadata.keys()) if discovered_apps_metadata else []

        # A technical preprocessing failure still blocks metadata work, but summary/tags
        # are no longer foreground requirements: the postprocessor creates them after
        # answer delivery from full history plus the completed response.
        if preprocessing_failed:
            failure_reason = (
                preprocessing_result.error_message
                if preprocessing_result and preprocessing_result.error_message
                else "Preprocessing failed (can_proceed=False)"
            )
            logger.error(
                f"[Task ID: {task_id}] CRITICAL: Preprocessing failed - cannot generate suggestions. "
                f"Failure reason: {failure_reason}. "
                f"Preprocessing result available: {preprocessing_result is not None}. "
                f"Can proceed: {preprocessing_result.can_proceed if preprocessing_result else 'N/A'}. "
                f"Raw LLM response from preprocessing: {preprocessing_result.raw_llm_response if preprocessing_result else 'N/A'}. "
                f"Chat ID: {request_data.chat_id}. "
                f"Message ID: {request_data.message_id}. "
                f"Message history length: {len(request_data.message_history) if request_data.message_history else 0}. "
                f"This indicates the preprocessing LLM call failed or returned an error."
            )
            # Skip post-processing but log the error for debugging
            postprocessing_result = None
        else:
            if not available_app_ids:
                logger.warning(f"[Task ID: {task_id}] No available app IDs found in discovered_apps_metadata for post-processing validation")


            # Extract production skills for natural-language suggestion generation.
            # These are injected into the postprocessor prompt so the LLM can suggest
            # useful next actions that the normal preprocessing router can auto-detect.
            available_skills_for_postproc = extract_available_skills(
                discovered_apps_metadata
            ) if discovered_apps_metadata else []
            logger.debug(
                f"[Task ID: {task_id}] Extracted {len(available_skills_for_postproc)} skills "
                "for post-processing suggestion context"
            )

            # Post-processing sees the projected history, never restored private
            # Project file text from the main answer's in-memory history.
            postprocessing_message_history = []
            if request_data.message_history:
                postprocessing_message_history = request_data.model_dump(mode="json")["message_history"]

            # Extract language info for suggestion generation:
            # - output_language: the conversation/chat language detected by preprocessor (for follow-up suggestions)
            # - user_system_language: the user's UI/system language from their profile (for new chat suggestions)
            # This ensures new chat suggestions are always in the user's system language,
            # preventing a mixed-language welcome screen for multilingual users.
            user_system_language = request_data.user_preferences.get("language", "en") if request_data.user_preferences else "en"
            # The conversation language is also the chat metadata language; without a
            # preprocessing detection it falls back to the displayed UI / account language.
            chat_output_language = preprocessing_result.output_language if preprocessing_result else user_system_language
            follow_up_suggestions_enabled = (request_data.user_preferences or {}).get("follow_up_suggestions_enabled", True) is not False
            recommendations_enabled = (request_data.user_preferences or {}).get("recommendations_enabled", True) is not False
            effective_learning_mode_context = (
                getattr(request_data, "learning_mode", None)
                or learning_mode_context_from_preferences(request_data.user_preferences)
            )

            # Phase 1: Post-processing with category selection
            # OPE-265: Determine current chat title for post-processing title update evaluation.
            # For new chats, use the preprocessing title. For follow-ups, use the client-provided title.
            current_title_for_postproc = None
            if early_chat_metadata.get("title"):
                current_title_for_postproc = early_chat_metadata["title"]
            elif preprocessing_result and preprocessing_result.title:
                current_title_for_postproc = preprocessing_result.title
            elif getattr(request_data, 'current_chat_title', None):
                current_title_for_postproc = request_data.current_chat_title

            with ai_phase_span("postprocess"):
                _log_team_ai_pipeline_stage(request_data, task_id, "postprocess", "started")
                # A committed dev-only replay can supply the validated metadata
                # result too; deterministic fixture checks must not call a provider.
                if isinstance(_fixture_postprocessing_result, PostProcessingResult):
                    postprocessing_result = _fixture_postprocessing_result.model_copy(deep=True)
                    # Fixtures obey the same Recommendations gate as live post-processing
                    # (setting off, sub-chat, incognito, small talk).
                    if recommendations_skip_reason(
                        recommendations_enabled=recommendations_enabled,
                        is_sub_chat=bool(getattr(request_data, "is_sub_chat", False)),
                        is_incognito=bool(getattr(request_data, "is_incognito", False)),
                        user_message=last_user_message, assistant_response=postprocessing_response,
                    ):
                        postprocessing_result.recommendations = []
                    else:
                        postprocessing_result.recommendations = exclude_written_recommendations(
                            postprocessing_result.recommendations, request_data.turn_written_entries)
                else:
                    # Optional in-memory workflow metadata so Recommendations can update instead of duplicate.
                    existing_workflows_for_postproc = (
                        await fetch_user_workflow_metadata(request_data, cache_service_instance)
                        if recommendations_enabled and not getattr(request_data, "is_sub_chat", False)
                        else []
                    )
                    postprocessing_result = await handle_postprocessing(
                        task_id=task_id,
                        user_message=last_user_message,
                        assistant_response=postprocessing_response,
                        chat_summary=chat_summary,
                        chat_tags=chat_tags,
                        message_history=postprocessing_message_history,
                        base_instructions=base_instructions,
                        secrets_manager=secrets_manager,
                        cache_service=cache_service_instance,
                        available_app_ids=available_app_ids,

                        available_skills=available_skills_for_postproc,
                        is_incognito=getattr(request_data, 'is_incognito', False),  # Pass incognito flag
                        is_sub_chat=getattr(request_data, 'is_sub_chat', False),  # Pass sub-chat flag
                        output_language=chat_output_language,
                        user_system_language=user_system_language,
                        current_chat_title=current_title_for_postproc,  # OPE-265: For title update evaluation
                        follow_up_suggestions_enabled=follow_up_suggestions_enabled,
                        recommendations_enabled=recommendations_enabled,
                        learning_mode_context=effective_learning_mode_context,
                        learning_focus_context=(
                            {"focus_id": request_data.active_focus_id,
                             "phase": (getattr(request_data, "focus_phase_state", None) or {}).get(request_data.active_focus_id)}
                            if request_data.active_focus_id in {
                                "study-learn_topic", "study-test_knowledge", "study-socratic_questioning", "code-learn_by_building"
                            } else None
                        ),
                        decision_model_id=getattr(skill_config.default_llms, "decision_model", None),
                        voice_mode=request_data.voice_mode,
                        memory_catalog=request_personal_catalog(request_data),
                        existing_workflows=existing_workflows_for_postproc,
                        written_entries=list(request_data.turn_written_entries),
                    )
                _log_team_ai_pipeline_stage(request_data, task_id, "postprocess", "completed")

            if postprocessing_result and is_learning_mode_enabled(effective_learning_mode_context):
                collaborative_suggestions = is_collaborative_build_enabled(effective_learning_mode_context)
                postprocessing_result.follow_up_request_suggestions = filter_learning_mode_suggestions(
                    postprocessing_result.follow_up_request_suggestions,
                    collaborative_build=collaborative_suggestions,
                )
                postprocessing_result.new_chat_request_suggestions = filter_learning_mode_suggestions(
                    postprocessing_result.new_chat_request_suggestions,
                    collaborative_build=collaborative_suggestions,
                )



        if postprocessing_result and cache_service_instance:
            if not task_was_revoked and not task_was_soft_limited:
                # This new copy uses only the completed response's generated
                # summary. Never reactivate an older client/preprocessing copy.
                await write_response_summary_completion(request_data, task_id, postprocessing_result.chat_summary)
                await _publish_project_authoring_availability(
                    request_data, task_id, cache_service_instance, directus_service_instance,
                )
            # Publish post-processing results to Redis for WebSocket delivery to client
            # Client will encrypt with chat-specific key and sync back to Directus
            # chat_summary: prefer post-processing version (includes latest exchange) over preprocessing
            # chat_tags: prefer the post-answer version generated from full history
            final_chat_summary = (
                postprocessing_result.chat_summary
                or chat_summary
                or getattr(request_data, "current_chat_summary", None)
                or ""
            )
            source_title_v = getattr(request_data, 'current_chat_title_v', None)
            source_metadata_v = getattr(request_data, 'current_chat_metadata_v', None)
            if preprocessing_result and preprocessing_result.title and not request_data.chat_has_title:
                source_title_v = max(int(source_title_v or 0), 1)
                source_metadata_v = max(int(source_metadata_v or 0), source_title_v)
            if postprocessing_result.chat_summary:
                logger.info(f"[Task ID: {task_id}] Using post-processing chat_summary (length: {len(postprocessing_result.chat_summary)})")
            else:
                logger.info(f"[Task ID: {task_id}] Falling back to preprocessing chat_summary (post-processing didn't provide one)")

            # Recovery-enabled private children persist generated navigation
            # metadata only through the typed original-base/field-fill guard.
            # A transient title's optimistic version cannot prove it was stored
            # and must not authorize a competing legacy title/summary write.
            typed_child_metadata = bool(
                request_data.is_sub_chat and request_data.resolved_recovery_inference_task_id()
                and not request_data.is_external and not request_data.is_incognito
                and not getattr(request_data, "team_id", None)
            )
            postprocessing_payload = {
                "type": "post_processing_completed",
                "event_for_client": "post_processing_completed",
                **_metadata_turn_identity(request_data),
                "task_id": task_id,
                "chat_id": request_data.chat_id,
                "user_id_uuid": request_data.user_id,
                "user_id_hash": request_data.user_id_hash,
                "follow_up_request_suggestions": postprocessing_result.follow_up_request_suggestions,
                "new_chat_request_suggestions": postprocessing_result.new_chat_request_suggestions,
                "chat_summary": "" if typed_child_metadata else final_chat_summary,
                "share_cta_text": postprocessing_result.share_cta_text,
                "chat_tags": postprocessing_result.chat_tags or chat_tags,
                "harmful_response": postprocessing_result.harmful_response,
                "top_recommended_apps_for_user": postprocessing_result.top_recommended_apps_for_user,
                "recommendations": postprocessing_result.recommendations,
                "task_proposals": [proposal.model_dump() for proposal in postprocessing_result.task_proposals],
                "task_update_proposals": [proposal.model_dump() for proposal in postprocessing_result.task_update_proposals],
                "source_title_v": source_title_v,
                "source_metadata_v": source_metadata_v,
                # Transient pub/sub only: the API listener seals these for the push/email
                # path. They are not part of the client payload or the recovery job.
                "notification_type": postprocessing_result.notification_type,
                "notification_summary": postprocessing_result.notification_summary,
            }

            # Older clients receive their first title at completion. The early
            # title was delivered only through the capability-gated sealed path.
            generated_job_title = (
                postprocessing_result.updated_chat_title or early_chat_metadata.get("title") or preprocessing_result.title
            )
            # Also on the first answer: the person may have named the chat while it ran.
            title_is_theirs = bool(
                generated_job_title
                and not any(getattr(request_data, flag, False) for flag in ("is_external", "is_incognito", "is_anonymous"))
                and await title_belongs_to_person(request_data.chat_id, unknown=request_data.chat_has_title)
            )
            if title_is_theirs:
                logger.info(f"[Task ID: {task_id}] Keeping the title the person wrote")
                postprocessing_result.updated_chat_title = generated_job_title = None
            final_generated_title = postprocessing_result.updated_chat_title or (
                early_chat_metadata.get("title") if not request_data.chat_has_title and not title_is_theirs else None
            )
            if final_generated_title and not typed_child_metadata:
                postprocessing_payload["updated_chat_title"] = final_generated_title

            # The final delivery consolidates every generated field so a lost
            # typing event cannot strand the title/category/icon independently.
            final_metadata_job = await persist_generated_metadata(
                request=request_data, task_id=task_id, stage="postprocessing",
                source_metadata_v=source_metadata_v,
                metadata={"title": generated_job_title,
                          "summary": postprocessing_result.chat_summary if request_data.is_sub_chat else final_chat_summary,
                          "category": (preprocessing_result.category or "general_knowledge") if not request_data.chat_has_title else None,
                          "icon": (preprocessing_result.icon_names or [None])[0] if not request_data.chat_has_title else None},
            )
            if final_metadata_job:
                postprocessing_payload["metadata_recovery_job"] = final_metadata_job
            postprocessing_channel = f"ai_typing_indicator_events::{request_data.user_id_hash}"
            with ai_phase_span("postprocess.delivery"):
                await cache_service_instance.publish_event(postprocessing_channel, postprocessing_payload)
            logger.info(f"[Task ID: {task_id}] Published post-processing results to Redis channel '{postprocessing_channel}'")

            # --- Cache daily inspiration topic suggestions ---
            # Store the LLM-generated topic suggestions for later use in personalized daily inspiration generation.
            # These are cached server-side (rolling 50, 24h TTL) and used by the daily generation job/trigger.
            # Non-fatal: if caching fails, daily inspiration generation will proceed without personalization.
            if (
                postprocessing_result.daily_inspiration_topic_suggestions
                and request_data.user_id
                and not getattr(request_data, 'is_incognito', False)
            ):
                try:
                    await cache_service_instance.store_inspiration_topic_suggestions(
                        user_id=request_data.user_id,
                        new_suggestions=postprocessing_result.daily_inspiration_topic_suggestions,
                    )
                    logger.debug(
                        f"[Task ID: {task_id}] Stored {len(postprocessing_result.daily_inspiration_topic_suggestions)} "
                        f"daily inspiration topic suggestions for user {request_data.user_id[:8]}..."
                    )
                except Exception as e_topics:
                    # Non-fatal: daily inspiration personalization is a best-effort feature
                    logger.warning(
                        f"[Task ID: {task_id}] Failed to cache daily inspiration topic suggestions "
                        f"(non-fatal, will not affect main response): {e_topics}"
                    )

            # --- Trigger first-run daily inspiration generation ---
            # After the first ever paid request, generate 3 inspirations immediately so the
            # user sees them on their next app open without waiting for the daily job.
            # Guarded by a first-run flag in cache to prevent re-triggering on every request.
            if (
                request_data.user_id
                and not getattr(request_data, 'is_incognito', False)
                and cache_service_instance
                and secrets_manager
            ):
                try:
                    # Resolve the user's UI language so first-run inspirations are generated
                    # in their preferred locale (phrases + Brave search localisation).
                    _inspiration_language = (
                        request_data.user_preferences.get("language", "en")
                        if request_data.user_preferences else "en"
                    ) or "en"
                    # Off this task: generation searches and validates videos for
                    # many seconds and would hold the worker slot the user's next
                    # message needs. The persistence queue runs it instead.
                    celery_config.app.send_task(
                        name="daily_inspiration.first_run",
                        kwargs={"user_id": request_data.user_id, "language": _inspiration_language,
                                "task_id": task_id},
                        queue="persistence",
                    )
                except Exception as e_first_run:
                    # Non-fatal: daily inspiration generation is a best-effort feature
                    logger.warning(
                        f"[Task ID: {task_id}] First-run daily inspiration trigger failed "
                        f"(non-fatal): {e_first_run}"
                    )

        # --- Cache debug data for postprocessor stage ---
        # This caches the last 10 requests for debugging purposes (encrypted, 30-minute TTL)
        # IMPORTANT: Store FULL content to enable proper debugging of the AI decision process
        try:
            if cache_service_instance and encryption_service_instance:
                # Prepare postprocessor input data with FULL content
                postprocessor_input = {
                    "chat_id": request_data.chat_id,
                    "task_id": task_id,
                    # FULL user message that was processed
                    "last_user_message": last_user_message,
                    "last_user_message_length": len(last_user_message) if last_user_message else 0,
                    # FULL assistant response that was generated
                    "assistant_response": aggregated_final_response,
                    "assistant_response_length": len(aggregated_final_response) if aggregated_final_response else 0,
                    # Chat summary: prefer post-processing (includes latest exchange), fall back to preprocessing
                    "chat_summary": final_chat_summary if postprocessing_result else chat_summary,
                    "chat_summary_length": len(final_chat_summary) if (postprocessing_result and final_chat_summary) else (len(chat_summary) if chat_summary else 0),
                    "chat_summary_source": "post-processing" if (postprocessing_result and postprocessing_result.chat_summary) else "preprocessing",
                    # Chat tags from preprocessing
                    "chat_tags": chat_tags,
                    # Available apps for recommendations
                    "available_app_ids": available_app_ids,
                    "available_app_ids_count": len(available_app_ids) if available_app_ids else 0,
                    "is_incognito": getattr(request_data, 'is_incognito', False),
                }
                
                # Prepare postprocessor output data (full model dump)
                postprocessor_output = postprocessing_result.model_dump() if postprocessing_result else None
                
                await cache_service_instance.cache_debug_request_entry(
                    encryption_service=encryption_service_instance,
                    task_id=task_id,
                    chat_id=request_data.chat_id,
                    user_id=request_data.user_id,
                    stage="postprocessor",
                    input_data=postprocessor_input,
                    output_data=postprocessor_output,
                )
                logger.debug(f"[Task ID: {task_id}] Cached postprocessor debug data (admin only)")
        except Exception as e_debug:
            # Don't fail the task if debug caching fails - just log the error
            logger.warning(f"[Task ID: {task_id}] Failed to cache postprocessor debug data (non-fatal): {e_debug}")

            logger.info(f"[Task ID: {task_id}] Post-processing step completed.")
    else:
        reason = ("fixed active-input reply" if fixed_active_input_reply else
                  "request is external" if request_data.is_external else "no response content or soft-limited")
        logger.info(f"[Task ID: {task_id}] Skipping post-processing (reason: {reason}, task_was_soft_limited={task_was_soft_limited}, has_response={bool(aggregated_final_response)})")

    # --- Answer safety: every finished answer is checked together with its request ---
    # Runs for incognito and external requests too. Scores from the postprocessing
    # decision call are reused; otherwise one minimal call is made. A withdrawn
    # answer never gives the user a strike.
    if (not fixed_active_input_reply and aggregated_final_response and not task_was_soft_limited
            and not (main_processor_debug_metadata or {}).get("answer_withdrawn")):
        from backend.apps.ai.processing import answer_safety
        from backend.apps.ai.tasks.stream_consumer import _assistant_message_id as _answer_message_id

        safety_user_message = next((
            msg.content for msg in reversed(request_data.message_history or [])
            if msg.role == "user" and msg.sender_name != "async_tool_result"
        ), "")
        safety_scores = postprocessing_result.answer_safety_scores if postprocessing_result else None
        if _test_marker and _test_marker[0] == "mock" and safety_scores is None:
            # A dev-only replay answers with committed fixture text, and fixture
            # checks must not call a provider. A fixture that tests withdrawal
            # brings its own scores and still takes the branch below. Markers are
            # never honored in production (mock_replay.detect_marker).
            safety_withdrawal, safety_extra_calls = None, 0
        else:
            safety_withdrawal, safety_extra_calls = await answer_safety.decide_finished_answer(
                postprocessing_scores=safety_scores,
                decision_model_id=getattr(skill_config.default_llms, "decision_model", None),
                user_message=safety_user_message,
                assistant_response=aggregated_final_response,
                secrets_manager=secrets_manager,
                task_id=task_id,
            )
        if safety_withdrawal and cache_service_instance:
            aggregated_final_response = await answer_safety.withdraw_answer(
                withdrawal=safety_withdrawal,
                cache_service=cache_service_instance,
                encryption_service=encryption_service_instance,
                user_vault_key_id=user_vault_key_id,
                user_id=request_data.user_id,
                user_id_hash=request_data.user_id_hash,
                chat_id=request_data.chat_id,
                task_id=task_id,
                message_id=_answer_message_id(task_id, request_data),
                language=(request_data.user_preferences or {}).get("language", "en"),
                extra_decision_calls=safety_extra_calls,
            )
        else:
            answer_safety.log_extra_decision_calls(task_id, safety_extra_calls, withdrawn=False)

    # Determine final status based on local flags
    final_status_message = "completed"
    log_final_status = "successfully"

    if task_was_soft_limited: # Use local flag
        final_status_message = "completed_partially_soft_limit"
        log_final_status = "partially completed (interrupted by soft time limit)"
    # Check task_was_revoked AFTER soft_limited, as revocation might occur during soft limit handling
    if task_was_revoked: # Use local flag (also check if AsyncResult says so, though flag should capture it)
        final_status_message = "completed_partially_revoked"
        log_final_status = "partially completed (interrupted by revocation)"

    logger.info(f"[Task ID: {task_id}] AI skill ask task processing finished {log_final_status}.")

    if getattr(request_data, "user_task_id", None):
        user_task_blocked_reason_code = None
        if isinstance(main_processor_debug_metadata, dict):
            raw_blocked_reason = main_processor_debug_metadata.get("user_task_blocked_reason_code")
            if isinstance(raw_blocked_reason, str) and raw_blocked_reason:
                user_task_blocked_reason_code = raw_blocked_reason

        if user_task_blocked_reason_code:
            await _update_user_task_execution_state(
                request_data,
                directus_service_instance,
                ai_execution_state="blocked",
                status="blocked",
                blocked_reason_code=user_task_blocked_reason_code,
            )
        elif task_was_soft_limited or task_was_revoked:
            await _update_user_task_execution_state(
                request_data,
                directus_service_instance,
                ai_execution_state=final_status_message,
            )
        else:
            await _finalize_user_task_execution(request_data, directus_service_instance)

    if request_data.same_turn_batch_id:
        from backend.apps.ai.tasks.async_skill_continuation import release_same_turn_handoffs
        await release_same_turn_handoffs(request_data)
    if independent_reply:
        await release_independent_reply(
            cache_service_instance, user_id=request_data.user_id, chat_id=request_data.chat_id, task_id=task_id,
        )
    from backend.core.api.app.services.chat_live_activity import record_phase, terminal_phase
    activity_metadata = main_processor_debug_metadata or {}
    if activity_metadata.get("live_activity_continuing"):
        activity_phase = "skill"
    else:
        activity_phase = "done" if task_was_revoked else terminal_phase(
            aggregated_final_response,
            "focus_mode_confirmation_required" if activity_metadata.get("live_activity_waiting_for_approval")
            else activity_metadata.get("user_task_blocked_reason_code"),
            failed=task_was_soft_limited or bool(activity_metadata.get("main_processing_failure_reason")),
        )
    await record_phase(cache_service_instance, request_data, task_id, activity_phase)

    return _retain_main_processing_failure_category({
        "task_id": task_id,
        "status": final_status_message,
        "preprocessing_summary": preprocessing_result.model_dump() if preprocessing_result else {},
        "main_processing_output": aggregated_final_response,
        "postprocessing_summary": postprocessing_result.model_dump() if postprocessing_result else {},
        "interrupted_by_soft_time_limit": task_was_soft_limited, # Return determined flag
        "interrupted_by_revocation": task_was_revoked, # Return determined flag
        "_celery_task_state": "SUCCESS"
    }, main_processor_debug_metadata)


async def _settle_interrupted_live_activity(request_data, task_id: str, phase: str) -> None:
    from backend.core.api.app.services.chat_live_activity import eligible, record_phase

    if not eligible(request_data):
        return
    cache = CacheService()
    try:
        await record_phase(cache, request_data, task_id, phase)
    finally:
        await cache.close()


@celery_config.app.task(
    name="apps.ai.tasks.same_turn_skill_deadline",
    soft_time_limit=45,
    time_limit=60,
)
def same_turn_skill_deadline_task(batch_id: str) -> Optional[str]:
    """Settle missing jobs at the finite deadline without occupying a worker."""
    async def settle() -> Optional[str]:
        cache = CacheService()
        try:
            from backend.apps.ai.tasks.same_turn_skill_barrier import arm_barrier, barrier_is_armed
            metadata = await cache.get(f"same_turn_skill:{batch_id}:batch")
            if isinstance(metadata, dict) and not await barrier_is_armed(cache, batch_id):
                inference_id = metadata.get("recovery_inference_task_id")
                if inference_id:
                    directus = DirectusService(cache_service=cache)
                    try:
                        paused = await ChatRecoveryService(directus).execute(
                            "pause_inference_for_skill", {
                                "protocol_version": 1,
                                "inference_task_id": inference_id,
                                "delivery_task_id": metadata["source_delivery_task_id"],
                                "step_id": batch_id,
                                "deadline_seconds": 8 * 60,
                            },
                        )
                        if not paused.get("paused"):
                            raise RequiredRecoveryOutputError("Same-turn pause could not be recovered")
                    finally:
                        await directus.close()
                await arm_barrier(cache, batch_id)
            from backend.apps.ai.tasks.async_skill_continuation import dispatch_same_turn_barrier
            return await dispatch_same_turn_barrier(
                cache_service=cache, batch_id=batch_id, expire_missing=True,
            )
        finally:
            await cache.close()

    return asyncio.run(settle())


@celery_config.app.task(name="apps.ai.tasks.async_recovery_handoff_deadline", soft_time_limit=45, time_limit=60)
def async_recovery_handoff_deadline_task(producer_id: str) -> None:
    """Expire only a registered unclaimed Project callback pause."""
    async def settle() -> None:
        cache = CacheService()
        directus = DirectusService(cache_service=cache)
        try:
            from backend.apps.ai.tasks.async_skill_continuation import expire_async_recovery_handoff
            await expire_async_recovery_handoff(cache=cache, directus=directus, producer_id=producer_id)
        finally:
            await directus.close()
            await cache.close()
    asyncio.run(settle())


class _WarmProjectFallbackUnclaimed(Ignore):
    """The broker did not acquire the durable claim after a direct offer."""


@celery_config.app.task(
    bind=True, 
    name="apps.ai.tasks.skill_ask", 
    soft_time_limit=300, 
    time_limit=360,
    autoretry_for=(ChatNotFoundError,),
    retry_kwargs={'max_retries': 3},
    retry_backoff=False,
    retry_jitter=False,
    countdown=1
)
def process_ai_skill_ask_task(
    self, request_data_dict: dict, skill_config_dict: dict,
    legacy_batch_proof: Optional[dict] = None,
):
    task_id = self.request.id
    record_ai_queue_span(
        (getattr(self.request, "headers", None) or {}).get(AI_QUEUE_ENQUEUED_AT_HEADER)
    )
    # Conditionally log request and skill config data based on environment
    # Even in development, we sanitize sensitive data (message_history, chat_tags, chat_summary, etc.)
    # to show only counts and lengths, not actual content
    if os.getenv("SERVER_ENVIRONMENT", "development") != "production":
        # Sanitize request data to show only metadata (counts, lengths) instead of actual content
        sanitized_request = sanitize_request_data_for_logging(request_data_dict)
        logger.info(
            f"[Task ID: {task_id}] Received apps.ai.tasks.skill_ask task "
            f"(request={sanitized_request}, skill_config_keys={sorted(skill_config_dict.keys())})"
        )
    else:
        # In production, never log request data with sensitive content
        logger.info(f"[Task ID: {task_id}] Received apps.ai.tasks.skill_ask task.")

    # Custom flags on 'self' are no longer initialized here,
    # their status will be derived from the async helper's return value.

    completion_timing = AICompletionTiming.start()
    turn_scope = ai_phase_span("turn")
    turn_span = turn_scope.__enter__()

    try:
        with ai_phase_span("prepare"):
            request_data = AskSkillRequest(**request_data_dict)
            skill_config = AskSkillDefaultConfig(**skill_config_dict)
    except ValidationError as e:
        # Without the rejected values: they can be words of the person's question.
        problems = e.errors(include_input=False, include_context=False, include_url=False)
        logger.error(f"[Task ID: {task_id}] Validation error for input data: {problems}")
        self.update_state(state='FAILURE', meta={'exc_type': 'ValidationError', 'exc_message': str(problems)})
        notification_identity = _validation_failure_identity(request_data_dict, task_id)
        if notification_identity:
            notify_chat_failure_sync(
                notification_identity,
                stage="preprocessing",
                category="unexpected_error",
            )
        record_ai_completion_timing(
            turn_span,
            worker_tail_ms=completion_timing.worker_tail_ms(),
            terminal_class="failed_before_main",
        )
        turn_scope.__exit__(None, None, None)
        raise Ignore()

    # Idempotency dedup is now handled globally by `DedupedTask.__call__`
    # (see backend/core/api/app/tasks/base_task.py). It runs BEFORE this
    # function body, so by the time we get here this is guaranteed to be
    # the first delivery of `task_id` (or DedupedTask already returned the
    # `deduplicated_skip` short-circuit and we never reach this code).

    # Focus mode continuation now creates its own assistant message (this task_id).
    # Client merges "focus activation" + "continuation" into one bubble for display.

    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    from backend.apps.ai.llm_providers.google_client import register_google_client_loop

    register_google_client_loop(loop)
    
    task_result_dict: Optional[Dict[str, Any]] = None
    legacy_completion_requires_persistence = False
    terminal_class = "worker_interrupted"
    from backend.apps.ai.tasks.warm_project_turn import (
        WARM_PROJECT_BROKER_FALLBACK_HEADER, WarmBrokerFallbackClaim, saved_project_scope,
        warm_chat_transport_enabled, warm_project_transport_enabled,
    )

    retained_scope = saved_project_scope(request_data) if warm_project_transport_enabled() else None
    retained_chat_scope = None
    if retained_scope is None and warm_chat_transport_enabled():
        from backend.apps.ai.tasks.warm_chat_reply import saved_warm_chat_scope

        retained_chat_scope = saved_warm_chat_scope(request_data)
    warm_seed = None

    warm_fallback = (
        WarmBrokerFallbackClaim()
        if request_data.recovery_task_id
        and (getattr(self.request, "headers", None) or {}).get(WARM_PROJECT_BROKER_FALLBACK_HEADER) is True
        else None
    )
    recovery_context_token = None
    legacy_context_token = None
    volatile_context_token = None
    legacy_batch_claimed = False
    legacy_ordinary_claimed = False
    try:
        from backend.shared.python_utils.chat_recovery_context import (
            LegacyOutputContext, active_legacy_output_context,
        )
        from backend.shared.python_utils.volatile_embed_authority import (
            MAIN_HEADER, active_volatile_ai_context, verify_main_header,
            require_live_incognito_session,
        )
        volatile_header = (getattr(self.request, "headers", None) or {}).get(MAIN_HEADER)
        requires_volatile = (
            not request_data.is_anonymous
            and (request_data.is_incognito or
                 (request_data.is_external and not request_data.recovery_task_id))
        )
        if requires_volatile:
            if volatile_header is None:
                raise RequiredRecoveryOutputError("Volatile AI task lacks signed request authority")
            volatile_context = verify_main_header(
                volatile_header, owner_id=request_data.user_id,
                owner_hash=request_data.user_id_hash,
                chat_id=request_data.chat_id, message_id=request_data.message_id,
                main_task_id=task_id,
                hashed_team_id=request_data.team_id_hash,
            )
            expected_mode = "external" if request_data.is_external else "incognito"
            if volatile_context.mode != expected_mode:
                raise RequiredRecoveryOutputError("Volatile AI task mode mismatch")
            if volatile_context.mode == "incognito":
                loop.run_until_complete(require_live_incognito_session(
                    volatile_context.session_nonce or "", volatile_context.owner_hash,
                ))
            from backend.shared.python_utils.embed_producer_dispatch import _transaction
            volatile_actor = loop.run_until_complete(_transaction(
                "verify_volatile_output_actor", {
                    "protocol_version": 1,
                    "actor_user_id": request_data.user_id,
                    "hashed_user_id": request_data.user_id_hash,
                    "target_chat_id": None,
                    "hashed_team_id": volatile_context.hashed_team_id,
                },
            ))
            if volatile_actor.get("authorized") is not True:
                raise RequiredRecoveryOutputError("Volatile AI actor no longer authorized")
            volatile_context_token = active_volatile_ai_context.set(volatile_context)
        elif volatile_header is not None:
            raise RequiredRecoveryOutputError("Saved AI task carries volatile authority")
        # Re-derive ancestry for every ordinary delivery, including reconstructed
        # queued messages and async/focus resumes. Durable admission below still
        # claims the actual user chat/message/task before any inference.
        ancestry_directus = DirectusService()
        try:
            loop.run_until_complete(prepare_saved_chat_turn(request_data, ancestry_directus))
        finally:
            loop.run_until_complete(ancestry_directus.close())
        recovery_context = _required_recovery_output_context(request_data)
        if recovery_context:
            recovery_context_token = active_recovery_output_context.set(recovery_context)
        elif not requires_volatile:
            legacy_identity = (
                request_data.root_legacy_cutover_task_id
                or request_data.legacy_cutover_task_id
            )
            if legacy_identity:
                root_chat_id = admission_chat_id(request_data)
                root_message_id = admission_message_id(request_data)
                expected_identity = hashlib.sha256(
                    f"{request_data.user_id}:{root_chat_id}:{root_message_id}".encode()
                ).hexdigest()
                if legacy_identity != expected_identity:
                    raise RequiredRecoveryOutputError("Legacy AI root admission mismatch")
                if (legacy_batch_proof is None and not request_data.is_sub_chat
                        and not any((
                            request_data.is_sub_chat_continuation,
                            request_data.is_focus_mode_continuation,
                            request_data.is_app_settings_memories_continuation,
                            request_data.is_connected_account_permission_continuation,
                            request_data.is_async_skill_continuation,
                        ))):
                    if task_id != legacy_identity:
                        raise RequiredRecoveryOutputError("Legacy root task ID mismatch")
                    from backend.shared.python_utils.embed_producer_dispatch import bind_task_invocation
                    ordinary_binding = bind_task_invocation(
                        task_name="apps.ai.tasks.skill_ask",
                        task_uuid=task_id,
                        args=[],
                        kwargs={
                            "request_data_dict": request_data_dict,
                            "skill_config_dict": skill_config_dict,
                        },
                    )
                    admission_directus = DirectusService()
                    try:
                        start_proof = loop.run_until_complete(
                            ChatRecoveryService(admission_directus).execute(
                                "claim_legacy_inference_start", {
                                    "protocol_version": 1,
                                    "task_identity": legacy_identity,
                                    "actor_user_id": request_data.user_id,
                                    "hashed_user_id": request_data.user_id_hash,
                                    "chat_id": root_chat_id,
                                    "first_message_id": root_message_id,
                                    "hashed_team_id": request_data.team_id_hash,
                                    "broker_task_id": task_id,
                                    "dispatch_binding": ordinary_binding,
                                },
                            )
                        )
                    finally:
                        loop.run_until_complete(admission_directus.close())
                    if (start_proof.get("authorized") is not True
                            or start_proof.get("claimed") is not True
                            or start_proof.get("status") != "RUNNING"):
                        raise RequiredRecoveryOutputError(
                            "Legacy root inference admission is not current"
                        )
                    legacy_ordinary_claimed = True
                legacy_context_token = active_legacy_output_context.set(LegacyOutputContext(
                    owner_id=request_data.user_id,
                    owner_hash=request_data.user_id_hash,
                    legacy_task_identity=legacy_identity,
                    root_chat_id=root_chat_id,
                    root_turn_id=request_data.root_turn_id,
                    root_user_message_id=root_message_id,
                    target_chat_id=request_data.chat_id,
                ))
            elif not request_data.is_anonymous:
                raise RequiredRecoveryOutputError("Saved AI task lacks durable admission authority")
        if legacy_batch_proof is not None:
            if (requires_volatile or request_data.is_anonymous or request_data.is_sub_chat
                    or request_data.recovery_task_id
                    or not request_data.legacy_cutover_task_id):
                raise RequiredRecoveryOutputError("Queued legacy proof on wrong execution mode")
            proof = _verify_legacy_batch_proof(legacy_batch_proof, request_data, task_id)
            batch_directus = DirectusService()
            try:
                claim = loop.run_until_complete(ChatRecoveryService(batch_directus).execute(
                    "claim_legacy_batch", proof,
                ))
            finally:
                loop.run_until_complete(batch_directus.close())
            if claim.get("claimed") is not True:
                raise RequiredRecoveryOutputError("Queued legacy batch already claimed or revoked")
            legacy_batch_claimed = True
        # Update progress before calling async helper
        if warm_fallback is None:
            self.update_state(state='PROGRESS', meta={'step': 'preprocessing', 'status': 'started'})

        if retained_scope is not None:
            from backend.apps.ai.tasks.warm_project_seed import attach_warm_seed

            warm_seed = loop.run_until_complete(attach_warm_seed(request_data))
        task_result_dict = loop.run_until_complete(
            _async_process_ai_skill_ask_task(
                task_id,
                request_data,
                skill_config,
                completion_timing=completion_timing,
                legacy_batch_proof=legacy_batch_proof,
                stage_one_routing_ref=(getattr(self.request, "headers", None) or {}).get("x-openmates-stage-one-ref"),
                **({"warm_broker_fallback": warm_fallback} if warm_fallback is not None else {}),
            )
        )
        if warm_fallback is not None and not warm_fallback.owns_turn:
            # Ignore the broker delivery without replacing the direct winner's
            # progress/result or settling its outbox as failed.
            terminal_class = "duplicate_delivery"
            raise _WarmProjectFallbackUnclaimed()
        if (task_result_dict.get("interrupted_by_soft_time_limit")
                and loop.run_until_complete(_was_task_cancelled(request_data, task_id))):
            task_result_dict["interrupted_by_revocation"] = True
            task_result_dict["interrupted_by_soft_time_limit"] = False
        if task_result_dict.get("interrupted_by_revocation"):
            # An orderly early Stop can return without ever entering the main
            # stream. It still needs a sealed terminal receipt for its successor.
            loop.run_until_complete(_mark_recovery_inference_failed(
                request_data, task_id, "user_cancelled",
            ))
        from backend.apps.ai.utils.preprocessing_history import STANDARDIZED_USER_ERROR_MESSAGE
        alert_stage = failure_stage(task_result_dict, STANDARDIZED_USER_ERROR_MESSAGE)
        terminal_class = classify_terminal_result(
            task_result_dict,
            STANDARDIZED_USER_ERROR_MESSAGE,
        )
        if alert_stage:
            loop.run_until_complete(notify_chat_failure(
                f"{request_data.chat_id}:{request_data.message_id}", stage=alert_stage,
            ))
        legacy_completion_requires_persistence = completion_requires_persistence(
            task_result_dict
        )
        
        # Update progress after preprocessing if successful and before main processing (if applicable)
        # The async helper now returns more detailed status, so we use that.
        if task_result_dict and task_result_dict.get("preprocessing_summary"):
             self.update_state(state='PROGRESS', meta={
                 'step': 'preprocessing', 'status': 'completed', 
                 'result': task_result_dict.get("preprocessing_summary")
            })
        
        if task_result_dict and task_result_dict.get("main_processing_output") is not None: # Check if main processing happened
            self.update_state(state='PROGRESS', meta={
                'step': 'main_processing', 'status': 'started_streaming' 
                # Note: 'completed_streaming' status update would happen based on task_result_dict.status
            })


        # Handle results that indicate logical failure within the async logic
        if isinstance(task_result_dict, dict) and task_result_dict.get("_celery_task_state") == "FAILURE":
            failure_meta = {k: v for k, v in task_result_dict.items() if k not in ["_celery_task_state", "task_id"]}
            failure_meta['exc_type'] = str(task_result_dict.get('reason', 'AsyncLogicError'))
            failure_meta['exc_message'] = str(task_result_dict.get('message', 'Async task indicated failure.'))
            # Add interruption flags from async result to the meta
            failure_meta['interrupted_by_soft_time_limit'] = task_result_dict.get('interrupted_by_soft_time_limit', False)
            failure_meta['interrupted_by_revocation'] = task_result_dict.get('interrupted_by_revocation', False)
            self.update_state(state='FAILURE', meta=failure_meta)
            loop.run_until_complete(_mark_sub_chat_terminal_failure(
                request_data,
                task_id,
                cancelled=bool(task_result_dict.get('interrupted_by_revocation')),
            ))
            return task_result_dict
        
        # If successful or partially successful (due to interruption)
        if isinstance(task_result_dict, dict):
            success_meta = {
                'status_message': task_result_dict.get('status'),
                'preprocessing_summary': task_result_dict.get('preprocessing_summary'),
                'main_processing_output_summary': (task_result_dict.get('main_processing_output')[:500] + "...") if task_result_dict.get('main_processing_output') and len(task_result_dict.get('main_processing_output')) > 500 else task_result_dict.get('main_processing_output'),
                'interrupted_by_soft_time_limit': task_result_dict.get('interrupted_by_soft_time_limit'),
                'interrupted_by_revocation': task_result_dict.get('interrupted_by_revocation')
            }
            # If task was interrupted, it's technically a failure for Celery unless handled as a custom success state.
            # For now, let's align with Celery's expectation: SUCCESS means fully completed.
            # Partial completions due to limits/revocation are often marked as FAILURE with details.
            current_celery_state = 'SUCCESS'
            if task_result_dict.get('interrupted_by_soft_time_limit') or task_result_dict.get('interrupted_by_revocation'):
                 # Or a custom state if your system handles it, e.g., 'PARTIAL_SUCCESS'
                 # For standard Celery, this might still be 'FAILURE' to prevent retries if not desired.
                 # Let's assume for now that "completed_partially_..." means the task did what it could.
                 # If these should be hard failures, change current_celery_state to 'FAILURE'.
                 pass # Keep as SUCCESS but with interruption flags in meta.

            self.update_state(state=current_celery_state, meta=success_meta)
            if retained_scope is not None and task_result_dict.get("status") == "completed":
                from backend.apps.ai.tasks.warm_project_runtime import retain_project_scope

                retain_project_scope(retained_scope, warm_seed)
            elif retained_chat_scope is not None and task_result_dict.get("status") == "completed":
                from backend.apps.ai.tasks.warm_project_runtime import retain_chat_scope

                retain_chat_scope(retained_chat_scope)
            return task_result_dict
        else: # Should not happen if _async_process_ai_skill_ask_task always returns a dict
            logger.error(f"[Task ID: {task_id}] Async helper returned unexpected type: {type(task_result_dict)}")
            self.update_state(state='FAILURE', meta={'exc_type': 'InternalError', 'exc_message': 'Async helper returned non-dict result.'})
            raise Ignore()


    except _WarmProjectFallbackUnclaimed:
        raise
    except SavedChatDeleted as e:
        terminal_class = "revoked"
        logger.info("[Task ID: %s] Turn stopped because its chat was deleted", task_id)
        raise Ignore() from e
    except SoftTimeLimitExceeded:
        if warm_fallback is not None and not warm_fallback.owns_turn:
            # The durable outbox can retry a pre-claim interruption. Direct
            # execution may concurrently own the request.
            raise Ignore()
        # Check if the task was revoked (user-initiated cancellation) to use appropriate embed status
        was_revoked = loop.run_until_complete(_was_task_cancelled(
            request_data, task_id, after_soft_limit=True,
        ))
        interruption = "Task cancelled" if was_revoked else "Task exceeded soft time limit"
        logger.info("[Task ID: %s] %s", task_id, interruption)
        terminal_class = "revoked" if was_revoked else "soft_limited"
        # CRITICAL: Clean up active_ai_task marker and processing embeds before failing
        # This ensures the typing indicator stops and embeds don't get stuck in "processing" state
        try:
            loop.run_until_complete(_cleanup_on_task_failure(
                task_id=task_id,
                chat_id=request_data.chat_id,
                message_id=request_data.message_id,
                user_id=request_data.user_id,
                user_id_hash=request_data.user_id_hash,
                user_vault_key_id=None,  # resolved from the user record by the cleanup
                error_message=interruption,
                request_data=request_data,
                skill_config_dict=skill_config_dict,
                use_cancelled_status=bool(was_revoked)
            ))
        except Exception as cleanup_err:
            logger.error(f"[Task ID: {task_id}] Error cleaning up after soft time limit: {cleanup_err}")
        if not was_revoked:
            loop.run_until_complete(notify_chat_failure(f"{request_data.chat_id}:{request_data.message_id}", stage="inference", category="timeout"))
        try:
            loop.run_until_complete(_mark_sub_chat_terminal_failure(
                request_data,
                task_id,
                cancelled=bool(was_revoked),
            ))
        except Exception as sub_chat_err:
            logger.error(f"[Task ID: {task_id}] Failed to settle sub-chat after soft time limit: {sub_chat_err}")
        try:
            loop.run_until_complete(_mark_recovery_inference_failed(
                request_data,
                task_id,
                "user_cancelled" if was_revoked else "soft_time_limit",
            ))
        except Exception as recovery_err:
            logger.error(f"[Task ID: {task_id}] Failed to mark recovery inference failed: {recovery_err}")
        if was_revoked:
            # Leave Celery's REVOKED record intact after settling the turn.
            raise Ignore()
        try:
            loop.run_until_complete(_update_user_task_execution_state_with_new_directus(
                request_data,
                ai_execution_state="failed",
                status="blocked",
                blocked_reason_code="ai_soft_time_limit",
            ))
        except Exception as task_update_err:
            logger.error(f"[Task ID: {task_id}] Error updating user task after soft time limit: {task_update_err}")
        self.update_state(state='FAILURE', meta={
            'exc_type': 'SoftTimeLimitExceeded', 
            'exc_message': 'Task exceeded soft time limit in sync wrapper.',
            'status_message': 'completed_partially_soft_limit_wrapper', # Distinguish from async limit
            'interrupted_by_soft_time_limit': True, # This limit was in the sync part
            'interrupted_by_revocation': False,
        })
        raise
    except RuntimeError as e:
        if warm_fallback is not None and not warm_fallback.owns_turn:
            # The durable outbox can retry a pre-claim interruption. Direct
            # execution may concurrently own the request.
            raise Ignore()
        if _was_account_recovery_fenced(e):
            # The deletion transaction has invalidated this turn and its output
            # authority. Error cleanup must not recreate or hand off that output.
            terminal_class = "revoked"
            logger.info("[Task ID: %s] Turn stopped by account deletion", task_id)
            raise Ignore() from e
        logger.error(f"[Task ID: {task_id}] Runtime error from async task execution: {e}", exc_info=True)
        # Check if the task was revoked (user-initiated cancellation) to use appropriate embed status
        was_revoked = loop.run_until_complete(_was_task_cancelled(request_data, task_id))
        terminal_class = "revoked" if was_revoked else (
            "billing_failed" if completion_timing.billing_failed
            else "failed_during_main" if completion_timing.first_token_ms is not None
            else "failed_before_main"
        )
        # CRITICAL: Clean up active_ai_task marker and processing embeds before failing
        # This ensures the typing indicator stops and embeds don't get stuck in "processing" state
        try:
            loop.run_until_complete(_cleanup_on_task_failure(
                task_id=task_id,
                chat_id=request_data.chat_id,
                message_id=request_data.message_id,
                user_id=request_data.user_id,
                user_id_hash=request_data.user_id_hash,
                user_vault_key_id=None,  # resolved from the user record by the cleanup
                error_message=str(e),
                request_data=request_data,
                skill_config_dict=skill_config_dict,
                use_cancelled_status=bool(was_revoked),
                terminal_failure_code=(
                    "client_context_unavailable"
                    if not was_revoked and _is_client_context_unavailable(e) else None
                ),
            ))
        except Exception as cleanup_err:
            logger.error(f"[Task ID: {task_id}] Error cleaning up after RuntimeError: {cleanup_err}")
        recovery_pause_settled = False
        if not was_revoked:
            loop.run_until_complete(notify_chat_failure(
                f"{request_data.chat_id}:{request_data.message_id}",
                stage="finalization" if completion_timing.first_token_ms is not None else "preprocessing",
                category="unexpected_error",
            ))
        try:
            loop.run_until_complete(_mark_sub_chat_terminal_failure(
                request_data,
                task_id,
                cancelled=bool(was_revoked),
                pause_parent=isinstance(e, (RequiredRecoveryOutputError, RecoveryCheckpointPersistenceError)),
            ))
            recovery_pause_settled = True
        except Exception as sub_chat_err:
            logger.error(f"[Task ID: {task_id}] Failed to settle sub-chat after RuntimeError: {sub_chat_err}")
        if recovery_pause_settled and isinstance(e, (RequiredRecoveryOutputError, RecoveryCheckpointPersistenceError)):
            try:
                loop.run_until_complete(_publish_recovery_output_pause(request_data, task_id))
            except Exception as pause_err:
                logger.error(f"[Task ID: {task_id}] Failed to publish durable-output pause: {pause_err}")
        try:
            loop.run_until_complete(_mark_recovery_inference_failed(
                request_data,
                task_id,
                "user_cancelled" if was_revoked else "runtime_error",
            ))
        except Exception as recovery_err:
            logger.error(f"[Task ID: {task_id}] Failed to mark recovery inference failed: {recovery_err}")
        try:
            loop.run_until_complete(_update_user_task_execution_state_with_new_directus(
                request_data,
                ai_execution_state="failed",
                status="blocked",
                blocked_reason_code="ai_runtime_error",
            ))
        except Exception as task_update_err:
            logger.error(f"[Task ID: {task_id}] Error updating user task after RuntimeError: {task_update_err}")
        self.update_state(state='FAILURE', meta={
            'exc_type': 'RuntimeErrorFromAsync', 
            'exc_message': str(e),
            'interrupted_by_soft_time_limit': False, # Assuming not a soft limit unless explicitly caught as such
            'interrupted_by_revocation': bool(was_revoked)
        })
        raise Ignore()
    except Exception as e:
        if warm_fallback is not None and not warm_fallback.owns_turn:
            # The durable outbox can retry a pre-claim interruption. Direct
            # execution may concurrently own the request.
            raise Ignore()
        logger.error(f"[Task ID: {task_id}] Unhandled exception in synchronous task wrapper: {e}", exc_info=True)
        # Check if the task was revoked (user-initiated cancellation) to use appropriate embed status
        was_revoked = loop.run_until_complete(_was_task_cancelled(request_data, task_id))
        terminal_class = "revoked" if was_revoked else (
            "billing_failed" if completion_timing.billing_failed
            else "failed_during_main" if completion_timing.first_token_ms is not None
            else "failed_before_main"
        )
        # CRITICAL: Clean up active_ai_task marker and processing embeds before failing
        # This ensures the typing indicator stops and embeds don't get stuck in "processing" state
        try:
            loop.run_until_complete(_cleanup_on_task_failure(
                task_id=task_id,
                chat_id=request_data.chat_id,
                message_id=request_data.message_id,
                user_id=request_data.user_id,
                user_id_hash=request_data.user_id_hash,
                user_vault_key_id=None,  # resolved from the user record by the cleanup
                error_message=str(e),
                request_data=request_data,
                skill_config_dict=skill_config_dict,
                use_cancelled_status=bool(was_revoked)
            ))
        except Exception as cleanup_err:
            logger.error(f"[Task ID: {task_id}] Error cleaning up after exception: {cleanup_err}")
        if not was_revoked:
            loop.run_until_complete(notify_chat_failure(
                f"{request_data.chat_id}:{request_data.message_id}", stage="finalization" if completion_timing.first_token_ms is not None else "preprocessing",
                category="unexpected_error",
            ))
        try:
            loop.run_until_complete(_mark_sub_chat_terminal_failure(
                request_data,
                task_id,
                cancelled=bool(was_revoked),
            ))
        except Exception as sub_chat_err:
            logger.error(f"[Task ID: {task_id}] Failed to settle sub-chat after exception: {sub_chat_err}")
        try:
            loop.run_until_complete(_mark_recovery_inference_failed(
                request_data,
                task_id,
                "user_cancelled" if was_revoked else "unhandled_error",
            ))
        except Exception as recovery_err:
            logger.error(f"[Task ID: {task_id}] Failed to mark recovery inference failed: {recovery_err}")
        try:
            loop.run_until_complete(_update_user_task_execution_state_with_new_directus(
                request_data,
                ai_execution_state="failed",
                status="blocked",
                blocked_reason_code="ai_unhandled_error",
            ))
        except Exception as task_update_err:
            logger.error(f"[Task ID: {task_id}] Error updating user task after exception: {task_update_err}")
        self.update_state(state='FAILURE', meta={
            'exc_type': str(type(e).__name__), 
            'exc_message': str(e),
            'interrupted_by_soft_time_limit': False,
            'interrupted_by_revocation': bool(was_revoked)
            })
        raise Ignore()
    finally:
        if terminal_class.startswith("failed") or terminal_class in {"worker_interrupted", "revoked", "soft_limited"}:
            loop.run_until_complete(_settle_interrupted_live_activity(
                request_data, task_id, "done" if terminal_class == "revoked" else "failed",
            ))
        if recovery_context_token is not None:
            active_recovery_output_context.reset(recovery_context_token)
        if legacy_context_token is not None:
            active_legacy_output_context.reset(legacy_context_token)
        if volatile_context_token is not None:
            active_volatile_ai_context.reset(volatile_context_token)
        if (
            "request_data" in locals()
            and not request_data.is_incognito
            and not request_data.is_external
            and not request_data.recovery_task_id
            and request_data.legacy_cutover_task_id
            and (legacy_batch_claimed or legacy_ordinary_claimed)
        ):
            try:
                loop.run_until_complete(
                    _finalize_legacy_cutover_admission(
                        request_data,
                        legacy_completion_requires_persistence,
                    )
                )
            except Exception:
                logger.error(
                    "Failed to finalize durable legacy cutover admission",
                    exc_info=True,
                )
        # Clean up live mock context vars (no-op if not activated)
        if os.getenv("MOCK_EXTERNAL_APIS") == "true":
            try:
                from backend.shared.testing.mock_context import deactivate_mock_mode, write_live_mock_receipt
                try:
                    write_live_mock_receipt()
                finally:
                    deactivate_mock_mode()
            except ImportError:
                pass
        record_ai_completion_timing(
            turn_span,
            first_token_ms=completion_timing.first_token_ms,
            final_marker_ms=completion_timing.final_marker_ms,
            worker_tail_ms=completion_timing.worker_tail_ms(),
            terminal_class=terminal_class,
        )
        turn_scope.__exit__(None, None, None)
        # Latency marks written in the background finish before the loop closes.
        from backend.shared.python_utils import turn_timeline
        loop.run_until_complete(turn_timeline.flush())
        import httpx
        from backend.apps.ai.processing.jev_decisions import close_turn_decision_http_client
        try:
            loop.run_until_complete(close_turn_decision_http_client())
        except (httpx.HTTPError, OSError, RuntimeError):
            logger.warning("Decision connection cleanup failed", exc_info=True)
        # Provider transports belong to this task's event loop. Close them while
        # that loop is alive; cleanup must never replace the task outcome.
        try:
            from backend.apps.ai.llm_providers.google_client import (
                close_google_clients_for_current_loop,
                release_google_clients_for_loop,
            )

            loop.run_until_complete(close_google_clients_for_current_loop())
        except Exception:
            logger.warning("Provider transport cleanup failed", exc_info=True)
        finally:
            # SDK destructors must run after run_until_complete stops the loop.
            try:
                release_google_clients_for_loop(loop)
            except Exception:
                logger.warning("Provider client ownership release failed", exc_info=True)
        loop.close()
        logger.info(f"[Task ID: {task_id}] Async event loop closed.")
