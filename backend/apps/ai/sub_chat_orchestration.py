# backend/apps/ai/sub_chat_orchestration.py
#
# Shared sub-chat orchestration helpers for the AI app.
# Keeps fan-out concurrency limits, pending confirmation state, and child task dispatch in
# one backend-owned place so the frontend never becomes the enforcement layer.
# Sub-chats are zero-knowledge shells until the client receives spawn events and
# persists the encrypted first user message.

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
import time
import uuid
from typing import Any

from backend.core.api.app.services.sub_chat_orchestration_service import (
    SubChatOrchestrationService,
)

from backend.apps.ai.sub_chat_focus_links import child_active_focus_id
from backend.shared.python_utils.saved_chat_turn_authority import saved_chat_turn

logger = logging.getLogger(__name__)

MAX_CONCURRENT_SUB_CHATS_PER_PARENT = 20
MAX_DIRECT_SUB_CHATS_PER_PARENT = MAX_CONCURRENT_SUB_CHATS_PER_PARENT
MAX_AUTO_SUB_CHATS_PER_TURN = 3
MAX_AUTO_SUB_CHAT_CREDITS = 2_000
MAX_TEMPLATE_EXPANSION_ITEMS = 20
SUB_CHAT_CONFIRMATION_TTL_SECONDS = 15 * 60
SUB_CHAT_CONFIRMATION_KEY_PREFIX = "sub_chat_confirmation"
# Waiting data lives this long after the last helper progress. A helper run is
# bounded to minutes, so a longer silence means that no report will come.
SUB_CHAT_WAIT_TTL_SECONDS = 60 * 60
SUB_CHAT_PENDING_KEY_PREFIX = "sub_chat_pending"
SUB_CHAT_COMPLETION_KEY_PREFIX = "sub_chat_completion"
# Identifiers and counters that lifecycle code reads without opening the seal.
_VISIBLE_WAIT_FIELDS = (
    "parent_task_id", "pending_batch_id", "expected_sub_chat_ids", "execution_mode", "next_index",
    "active_sub_chat_id", "active_task_id", "stop_requested", "stopped_at", "continuation_dispatched",
    "research_stage", "created_at",
)
_VISIBLE_PARENT_FIELDS = (
    "chat_id", "message_id", "user_id", "user_id_hash", "parent_id", "is_sub_chat", "is_incognito",
    "is_external", "is_anonymous", "root_chat_id", "root_turn_id", "orchestration_id", "team_id",
    "team_id_hash", "team_workspace_type", "team_object_id_hash",
)
_VISIBLE_RESULT_FIELDS = (
    "chat_id", "parent_id", "owner_hash", "root_chat_id", "root_turn_id", "orchestration_id",
    "task_id", "completed_at", "failed", "cancelled",
)
SUB_CHAT_SEQUENCE_CONTEXT_VERSION = 1


def signed_capacity_replay_marker(request_data: Any, *, ttl_seconds: int = 600) -> str | None:
    """Sign a replay marker only from an active, verified synthetic task."""
    from backend.shared.testing.mock_context import get_mock_group, is_mock_active, is_record_mode, sign_live_marker

    live_group = getattr(request_data, "live_mock_group", None)
    if not (is_mock_active() and not is_record_mode()
            and isinstance(live_group, str) and live_group.startswith("storage_capacity_")
            and getattr(request_data, "live_mock_mode", None) == "mock"
            and get_mock_group() == live_group):
        return None
    signed_marker = sign_live_marker(
        f"<<<TEST_LIVE_MOCK:{live_group}>>>", request_data.user_id,
        is_allowlisted_test_account=True,
        ttl_seconds=ttl_seconds,
    )
    if not signed_marker:
        raise RuntimeError("Synthetic replay marker could not be signed")
    return signed_marker


def signed_capacity_child_prompt(prompt: str, request_data: Any) -> str:
    """Carry an active, verified replay into a server-dispatched child task."""
    isolated_capacity = (
        os.getenv("OPENMATES_CI_ISOLATED") == "1"
        and os.getenv("OPENMATES_STORAGE_CAPACITY_FIXTURES") == "true"
        and os.getenv("SERVER_ENVIRONMENT", "production").lower() not in {"production", "prod"}
    )
    signed_marker = signed_capacity_replay_marker(
        request_data, ttl_seconds=24 * 60 * 60 if isolated_capacity else 600,
    )
    if not signed_marker:
        return prompt
    return f"{prompt} {signed_marker}"


def is_sub_chat_continuation(request_data: Any) -> bool:
    return bool(
        saved_chat_turn(request_data)
        or getattr(request_data, "is_sub_chat_continuation", False)
        or getattr(request_data, "is_app_settings_memories_continuation", False)
        or getattr(request_data, "is_connected_account_permission_continuation", False)
    )


def ensure_orchestration_envelope(request_data: Any, *, verification_claim: dict[str, Any] | None = None) -> None:
    """Create a root envelope or reject incomplete child ancestry."""
    if verification_claim:
        if (request_data.is_sub_chat or request_data.sub_chat_depth != 0
                or request_data.active_focus_id != "web-research"
                or not all((request_data.orchestration_id, request_data.root_chat_id, request_data.root_turn_id))
                or verification_claim.get("research_stage") not in {"verification_due", "verification_running"}
                or verification_claim.get("root_chat_id") != request_data.chat_id
                or request_data.root_chat_id != request_data.chat_id
                or verification_claim.get("root_turn_id") != request_data.root_turn_id):
            raise RuntimeError("Verification requires a claimed root research batch")
        return
    if is_sub_chat_continuation(request_data):
        raise RuntimeError("Sub-chat continuations cannot start descendants")

    if request_data.is_sub_chat:
        required = (
            request_data.orchestration_id,
            request_data.root_chat_id,
            request_data.root_turn_id,
            request_data.orchestration_dispatch_token,
        )
        if not all(required) or request_data.sub_chat_depth not in {1, 2}:
            raise RuntimeError("Sub-chat orchestration ancestry is missing")
        return

    request_data.root_chat_id = request_data.root_chat_id or request_data.chat_id
    request_data.root_user_message_id = request_data.root_user_message_id or request_data.message_id
    request_data.root_turn_id = request_data.root_turn_id or str(
        uuid.uuid5(
            uuid.NAMESPACE_URL,
            f"openmates:sub-chat-turn:{request_data.chat_id}:{request_data.message_id}",
        )
    )
    request_data.orchestration_id = request_data.orchestration_id or str(
        uuid.uuid5(
            uuid.NAMESPACE_URL,
            f"openmates:sub-chat-orchestration:{request_data.user_id_hash}:"
            f"{request_data.root_chat_id}:{request_data.root_turn_id}",
        )
    )
    request_data.sub_chat_depth = 0


def resolve_sub_chat_depth(request_data: Any) -> int:
    """Fail closed when a child does not carry a complete server envelope."""
    if saved_chat_turn(request_data):
        return request_data.sub_chat_depth
    if not request_data.is_sub_chat:
        return 2 if getattr(request_data, "sub_chat_depth", 0) else 0
    if (
        request_data.orchestration_id
        and request_data.root_chat_id
        and request_data.root_turn_id
        and request_data.orchestration_dispatch_token
        and request_data.sub_chat_depth in {1, 2}
    ):
        return request_data.sub_chat_depth
    return 2


def sub_chat_confirmation_key(chat_id: str, task_id: str) -> str:
    return f"{SUB_CHAT_CONFIRMATION_KEY_PREFIX}:{chat_id}:{task_id}"


def expand_sub_chat_requests(sub_chats_args: list[dict[str, Any]], max_template_items: int | None = None) -> list[dict[str, Any]]:
    """Expand model-proposed sub-chat arguments into concrete child specs."""
    spawned_sub_chats: list[dict[str, Any]] = []
    for sc in sub_chats_args:
        prompt = sc.get("prompt")
        prompt_template = sc.get("prompt_template")
        sc_list = sc.get("list", [])
        wait_for_completion = sc.get("wait_for_completion", True)
        budget_limit = sc.get("budget_limit")
        report_trigger = sc.get("report_trigger", "all")

        def resolve_metadata(value: Any, item: Any | None = None) -> str | None:
            if not isinstance(value, str) or not value.strip():
                return None
            return value.replace("{x}", str(item)).strip() if item is not None else value.strip()

        if prompt_template and sc_list:
            template_limit = max_template_items if max_template_items is not None else MAX_TEMPLATE_EXPANSION_ITEMS
            items = sc_list[:template_limit]
            for item in items:
                resolved_prompt = prompt_template.replace("{x}", str(item))
                sc_id = str(uuid.uuid4())
                spawned_sub_chats.append({
                    "id": sc_id,
                    "user_message_id": f"{sc_id[-10:]}-{uuid.uuid4()}",
                    "prompt": resolved_prompt,
                    "title": resolve_metadata(sc.get("title"), item),
                    "category": resolve_metadata(sc.get("category"), item),
                    "icon": resolve_metadata(sc.get("icon"), item),
                    "wait_for_completion": wait_for_completion,
                    "budget_limit": budget_limit,
                    "report_trigger": report_trigger,
                    "focus_id": sc.get("focus_id"),
                    "link": sc.get("link"),
                })
        else:
            sc_id = str(uuid.uuid4())
            spawned_sub_chats.append({
                "id": sc_id,
                "user_message_id": f"{sc_id[-10:]}-{uuid.uuid4()}",
                "prompt": prompt or prompt_template or "",
                "title": resolve_metadata(sc.get("title")),
                "category": resolve_metadata(sc.get("category")),
                "icon": resolve_metadata(sc.get("icon")),
                "wait_for_completion": wait_for_completion,
                "budget_limit": budget_limit,
                "report_trigger": report_trigger,
                "focus_id": sc.get("focus_id"),
                "link": sc.get("link"),
            })

    return spawned_sub_chats


def get_sub_chat_execution_mode(parsed_args: dict[str, Any]) -> str:
    mode = str(parsed_args.get("execution_mode") or "parallel").lower()
    return "sequential" if mode == "sequential" else "parallel"


def get_sub_chat_context_policy(parsed_args: dict[str, Any]) -> str:
    policy = str(parsed_args.get("context_policy") or "previous_summary").lower()
    return policy if policy in {"none", "previous_summary", "cumulative_summaries"} else "previous_summary"


async def count_direct_sub_chats(directus_service: Any, parent_chat_id: str) -> int:
    if not directus_service:
        return 0

    sub_chats = await directus_service.get_items(
        "chats",
        params={
            "filter[parent_id][_eq]": parent_chat_id,
            "fields": "id",
            "limit": -1,
        },
        admin_required=True,
    ) or []
    return len(sub_chats)


def validate_sub_chat_capacity(existing_count: int, requested_count: int) -> dict[str, Any]:
    requested_total = existing_count + requested_count
    remaining = max(MAX_CONCURRENT_SUB_CHATS_PER_PARENT - existing_count, 0)
    if requested_total > MAX_CONCURRENT_SUB_CHATS_PER_PARENT:
        return {
            "allowed": False,
            "remaining": remaining,
            "message": (
                f"This chat can start at most {MAX_CONCURRENT_SUB_CHATS_PER_PARENT} cumulative concurrent sub-chats."
            ),
        }

    return {
        "allowed": True,
        "remaining": MAX_CONCURRENT_SUB_CHATS_PER_PARENT - requested_total,
        "message": "",
    }


class SubChatWaitSealError(RuntimeError):
    """Waiting chat data could not be encrypted or opened; it is never stored readable."""


def sub_chat_pending_key(parent_chat_id: str) -> str:
    return f"{SUB_CHAT_PENDING_KEY_PREFIX}:{parent_chat_id}"


def sub_chat_completion_key(parent_chat_id: str, child_chat_id: str) -> str:
    return f"{SUB_CHAT_COMPLETION_KEY_PREFIX}:{parent_chat_id}:{child_chat_id}"


async def _wait_vault_key_id(cache_service: Any, user_id: str) -> str:
    vault_key_id = await cache_service.get_user_vault_key_id(user_id)
    if vault_key_id:
        return str(vault_key_id)
    from backend.core.api.app.services.directus import DirectusService

    directus_service = DirectusService(cache_service=cache_service)
    try:
        fields = await directus_service.get_user_fields_direct(user_id, ["vault_key_id"])
    finally:
        await directus_service.close()
    vault_key_id = (fields or {}).get("vault_key_id")
    if not vault_key_id:
        raise SubChatWaitSealError("No encryption key is available for the waiting chat")
    return str(vault_key_id)


async def seal_sub_chat_wait(
    cache_service: Any, value: dict[str, Any], *, user_id: str | None = None,
) -> dict[str, Any]:
    """Encrypt waiting chat data with the owner's Vault key.

    The key itself never leaves Vault; the envelope only names it. Everything
    except the identifiers listed above is readable only through Vault.
    """
    parent = value.get("parent_request_data")
    owner_id = user_id or (parent.get("user_id") if isinstance(parent, dict) else None)
    if not owner_id:
        raise SubChatWaitSealError("The waiting chat has no owner")
    vault_key_id = await _wait_vault_key_id(cache_service, str(owner_id))
    from backend.core.api.app.utils.encryption import EncryptionService

    sealed, _ = await EncryptionService(cache_service=cache_service).encrypt_with_user_key(
        json.dumps(value, separators=(",", ":")), vault_key_id,
    )
    if not sealed.startswith("vault:v"):
        raise SubChatWaitSealError("The waiting chat could not be encrypted")
    envelope = {field: value[field] for field in _VISIBLE_WAIT_FIELDS if field in value}
    if isinstance(parent, dict):
        envelope["parent_request_data"] = {
            field: parent[field] for field in _VISIBLE_PARENT_FIELDS if field in parent
        }
    if isinstance(value.get("completed"), dict):
        envelope["completed"] = {
            child_id: {field: entry[field] for field in _VISIBLE_RESULT_FIELDS if field in entry}
            for child_id, entry in value["completed"].items() if isinstance(entry, dict)
        }
    return {**envelope, "vault_key_id": vault_key_id, "sealed": sealed}


async def open_sub_chat_wait(cache_service: Any, envelope: Any) -> dict[str, Any] | None:
    """Open sealed waiting data; entries without a seal pass through."""
    if not isinstance(envelope, dict):
        return None
    if "sealed" not in envelope:
        return envelope
    from backend.core.api.app.utils.encryption import EncryptionService

    plaintext = await EncryptionService(cache_service=cache_service).decrypt_with_user_key(
        envelope["sealed"], envelope["vault_key_id"],
    )
    if not plaintext:
        raise SubChatWaitSealError("The waiting chat could not be opened")
    value = json.loads(plaintext)
    if not isinstance(value, dict):
        raise SubChatWaitSealError("The waiting chat is invalid")
    return value


async def store_sub_chat_wait(
    cache_service: Any, key: str, value: dict[str, Any], *,
    user_id: str | None = None, ttl: int = SUB_CHAT_WAIT_TTL_SECONDS,
) -> bool:
    envelope = await seal_sub_chat_wait(cache_service, value, user_id=user_id)
    return bool(await cache_service.set(key, envelope, ttl=ttl))


async def load_sub_chat_wait(cache_service: Any, key: str) -> dict[str, Any] | None:
    return await open_sub_chat_wait(cache_service, await cache_service.get(key))


async def clear_sub_chat_wait(cache_service: Any, parent_chat_id: str, child_chat_ids: Any) -> None:
    """Delete the waiting chat and every helper report collected for it."""
    await cache_service.delete(sub_chat_pending_key(parent_chat_id))
    for child_chat_id in child_chat_ids:
        await cache_service.delete(sub_chat_completion_key(parent_chat_id, str(child_chat_id)))


def sub_chat_wait_child_ids(context: dict[str, Any]) -> list[str]:
    """Helpers of this wait, including the research batch a verifier wait carries."""
    child_ids = [str(child_id) for child_id in context.get("expected_sub_chat_ids") or []]
    research_context = context.get("research_context")
    if isinstance(research_context, dict):
        child_ids.extend(sub_chat_wait_child_ids(research_context))
    return child_ids


async def store_pending_sub_chat_confirmation(
    *,
    cache_service: Any,
    chat_id: str,
    task_id: str,
    context: dict[str, Any],
) -> None:
    if not cache_service:
        return
    await store_sub_chat_wait(
        cache_service, sub_chat_confirmation_key(chat_id, task_id), context,
        ttl=SUB_CHAT_CONFIRMATION_TTL_SECONDS,
    )


async def consume_pending_sub_chat_confirmation(
    *,
    cache_service: Any,
    chat_id: str,
    task_id: str,
) -> dict[str, Any] | None:
    if not cache_service:
        return None

    key = sub_chat_confirmation_key(chat_id, task_id)
    return await open_sub_chat_wait(cache_service, await cache_service.get_and_delete(key))


async def create_sub_chat_records(
    *,
    directus_service: Any,
    request_data: Any,
    spawned_sub_chats: list[dict[str, Any]],
    log_prefix: str,
    verification_claim: dict[str, Any] | None = None,
) -> dict[str, str]:
    if getattr(request_data, "is_incognito", False):
        raise RuntimeError("Incognito sub-chats cannot create durable chat records")
    if not directus_service:
        raise RuntimeError("Sub-chat child persistence requires Directus")
    if not spawned_sub_chats:
        return {}

    try:
        ensure_orchestration_envelope(request_data, verification_claim=verification_claim)
        service = SubChatOrchestrationService(directus_service)
        if request_data.sub_chat_depth == 0 and not verification_claim:
            await create_orchestration_root(directus_service, request_data)
            if request_data.orchestration_approved:
                await service.execute("approve_root_limits", {
                    "protocol_version": 1,
                    "orchestration_id": request_data.orchestration_id,
                    "hashed_user_id": request_data.user_id_hash,
                    "descendant_limit": request_data.orchestration_descendant_limit,
                    "credit_limit": request_data.orchestration_credit_limit,
                })

        internal_token = os.getenv("INTERNAL_API_SHARED_TOKEN")
        if not internal_token:
            raise RuntimeError("INTERNAL_API_SHARED_TOKEN is required for child dispatch")
        dispatch_tokens = {
            str(sc["id"]): hmac.new(
                internal_token.encode("utf-8"),
                f"{request_data.orchestration_id}:{sc['id']}".encode("utf-8"),
                hashlib.sha256,
            ).hexdigest()
            for sc in spawned_sub_chats
        }
        batch_id = str(uuid.uuid5(
            uuid.NAMESPACE_URL,
            f"openmates:sub-chat-batch:{request_data.orchestration_id}:"
            + ":".join(sorted(dispatch_tokens)),
        ))
        if verification_claim:
            if len(spawned_sub_chats) != 1 or spawned_sub_chats[0]["id"] != verification_claim["verifier_child_id"]:
                raise RuntimeError("Verification permits exactly one deterministic child")
            batch_id = verification_claim["verifier_batch_id"]
        await service.execute("prepare_batch", {
            "protocol_version": 1,
            "orchestration_id": request_data.orchestration_id,
            "hashed_user_id": request_data.user_id_hash,
            "batch_id": batch_id,
            "parent_chat_id": request_data.chat_id,
            "parent_depth": request_data.sub_chat_depth,
            "is_continuation": bool(verification_claim),
            **({"research_batch_id": verification_claim["batch_id"],
                "continuation_task_id": verification_claim["continuation_task_id"]} if verification_claim else {}),
            "children": [
                {
                    "child_chat_id": str(sc["id"]),
                    "user_message_id": str(sc["user_message_id"]),
                    "dispatch_token": dispatch_tokens[str(sc["id"])],
                    "budget_limit": sc.get("budget_limit"),
                }
                for sc in spawned_sub_chats
            ],
        })
        logger.info(
            "%s [SUB_CHAT] Prepared batch with %d child chat record(s)",
            log_prefix,
            len(spawned_sub_chats),
        )
        if not verification_claim:
            from backend.apps.ai.sub_chat_focus_links import apply_inheritance_and_task_links
            await apply_inheritance_and_task_links(
                spawned_sub_chats, request_data=request_data,
                directus_service=directus_service, log_prefix=log_prefix,
            )
        return dispatch_tokens
    except Exception as sc_err:
        logger.error("%s [SUB_CHAT] Error preparing sub-chat batch: %s", log_prefix, sc_err, exc_info=True)
        raise RuntimeError("Sub-chat child persistence failed") from sc_err


async def create_orchestration_root(directus_service: Any, request_data: Any) -> dict[str, Any]:
    """Persist the automatic root envelope before approval or billable dispatch."""
    if not directus_service:
        raise RuntimeError("Sub-chat root persistence requires Directus")
    ensure_orchestration_envelope(request_data)
    if request_data.sub_chat_depth != 0:
        raise RuntimeError("Only a root request can create an orchestration root")
    return await SubChatOrchestrationService(directus_service).execute("create_root", {
        "protocol_version": 1,
        "orchestration_id": request_data.orchestration_id,
        "hashed_user_id": request_data.user_id_hash,
        "hashed_team_id": request_data.team_id_hash,
        "root_chat_id": request_data.root_chat_id,
        "root_turn_id": request_data.root_turn_id,
        "descendant_limit": MAX_AUTO_SUB_CHATS_PER_TURN,
        "credit_limit": MAX_AUTO_SUB_CHAT_CREDITS,
        "deep_research": getattr(request_data, "active_focus_id", None) == "web-research",
    })


async def dispatch_sub_chat_task(
    *,
    request_data: Any,
    skill_config_dict: dict[str, Any] | None,
    sub_chat: dict[str, Any],
    log_prefix: str,
    prompt_override: str | None = None,
    dispatch_token: str | None = None,
) -> str | None:
    from backend.apps.ai.tasks.ask_skill_task import process_ai_skill_ask_task

    try:
        if not dispatch_token:
            raise RuntimeError("Prepared child dispatch token is required")
        sc_id = sub_chat["id"]
        prompt = prompt_override if prompt_override is not None else sub_chat["prompt"]
        msg_id = sub_chat["user_message_id"]
        timestamp = int(time.time())

        child_request_data = {
            "chat_id": sc_id,
            "message_id": msg_id,
            "user_id": request_data.user_id,
            "user_id_hash": request_data.user_id_hash,
            "team_id": getattr(request_data, "team_id", None),
            "team_id_hash": getattr(request_data, "team_id_hash", None),
            "team_workspace_type": getattr(request_data, "team_workspace_type", None),
            "team_object_id_hash": getattr(request_data, "team_object_id_hash", None),
            "message_history": [{
                "role": "user",
                "content": prompt,
                "message_id": msg_id,
                "created_at": timestamp,
                "sender_name": "user",
            }],
            "chat_has_title": False,
            "parent_id": request_data.chat_id,
            "is_sub_chat": True,
            "orchestration_id": request_data.orchestration_id,
            "root_chat_id": request_data.root_chat_id,
            "root_user_message_id": request_data.root_user_message_id,
            "root_legacy_cutover_task_id": (
                request_data.root_legacy_cutover_task_id or request_data.legacy_cutover_task_id
            ),
            "root_turn_id": request_data.root_turn_id,
            "sub_chat_depth": request_data.sub_chat_depth + 1,
            "orchestration_dispatch_token": dispatch_token,
            "orchestration_descendant_limit": request_data.orchestration_descendant_limit,
            "orchestration_credit_limit": request_data.orchestration_credit_limit,
            "orchestration_approved": request_data.orchestration_approved,
            "is_anonymous": bool(getattr(request_data, "is_anonymous", False)),
            "anonymous_reservation_id": getattr(request_data, "anonymous_reservation_id", None),
            "is_incognito": request_data.is_incognito,
            "is_external": request_data.is_external,
            "mate_id": "george",
            "active_focus_id": child_active_focus_id(sub_chat, request_data),
            "user_preferences": request_data.user_preferences or {},
            "budget_limit": sub_chat.get("budget_limit"),
        }
        # A child has no client ingress to sign its own replay marker.
        child_request_data["message_history"][0]["content"] = signed_capacity_child_prompt(
            child_request_data["message_history"][0]["content"], request_data,
        )

        stable_task_id = str(uuid.uuid5(
            uuid.NAMESPACE_URL,
            f"openmates:sub-chat-dispatch:{request_data.orchestration_id}:{sc_id}",
        ))
        if getattr(request_data, "recovery_preflight_id", None):
            # Children use the parent's raw chat key, but its recovery public
            # key is derived with the root chat ID. Preserve that key scope
            # and the root preflight while giving each child its own task ID.
            required = (
                getattr(request_data, "recovery_turn_id", None),
                getattr(request_data, "recovery_public_key", None),
                getattr(request_data, "chat_key_version", None),
                request_data.root_chat_id,
            )
            if any(value is None for value in required):
                raise RuntimeError("Child dispatch lacks durable recovery identity")
            child_request_data.update({
                "recovery_inference_task_id": stable_task_id,
                "recovery_preflight_id": request_data.recovery_preflight_id,
                "recovery_turn_id": request_data.recovery_turn_id,
                "recovery_public_key": request_data.recovery_public_key,
                "chat_key_version": request_data.chat_key_version,
            })
        from backend.core.api.app.services.cache import CacheService

        child_cache = CacheService()
        try:
            admitted = await child_cache.register_active_ai_child_context(
                request_data.user_id_hash, str(sc_id),
            )
        finally:
            await child_cache.close()
        if not admitted:
            raise RuntimeError("Child context budget admission failed")
        from backend.shared.python_utils.volatile_embed_authority import (
            MAIN_HEADER, AuthenticatedVolatileAI, active_volatile_ai_context,
            make_main_header, require_live_incognito_session,
        )
        volatile_context = active_volatile_ai_context.get()
        child_headers = {}
        if request_data.is_incognito or (
            request_data.is_external and not getattr(request_data, "recovery_preflight_id", None)
        ):
            if volatile_context is None:
                raise RuntimeError("Prepared volatile child lacks authenticated parent authority")
            if volatile_context.owner_id != request_data.user_id:
                raise RuntimeError("Prepared volatile child owner differs from parent")
            if volatile_context.mode == "incognito":
                await require_live_incognito_session(
                    volatile_context.session_nonce or "", volatile_context.owner_hash,
                )
            child_headers[MAIN_HEADER] = make_main_header(
                AuthenticatedVolatileAI(
                    owner_id=request_data.user_id,
                    owner_hash=request_data.user_id_hash,
                    mode=volatile_context.mode,
                    chat_id=str(sc_id), message_id=msg_id,
                    session_nonce=volatile_context.session_nonce,
                    hashed_team_id=volatile_context.hashed_team_id,
                ),
                owner_id=request_data.user_id,
                owner_hash=request_data.user_id_hash,
                chat_id=str(sc_id), message_id=msg_id,
                main_task_id=stable_task_id,
                hashed_team_id=volatile_context.hashed_team_id,
                expires_at=volatile_context.expires_at,
            )
        task_result = process_ai_skill_ask_task.apply_async(
            kwargs={
                "request_data_dict": child_request_data,
                "skill_config_dict": skill_config_dict or {},
            },
            task_id=stable_task_id,
            queue="app_ai",
            exchange="app_ai",
            routing_key="app_ai",
            headers=child_headers,
        )
        logger.info("%s [SUB_CHAT] Dispatched process_ai_skill_ask_task %s for child chat %s", log_prefix, task_result.id, sc_id)
        return str(task_result.id)
    except Exception as sc_err:
        logger.error("%s [SUB_CHAT] Error dispatching sub-chat task: %s", log_prefix, sc_err, exc_info=True)
        return None


def build_sequential_child_prompt(sub_chat: dict[str, Any], pending_context: dict[str, Any]) -> str:
    base_prompt = str(sub_chat.get("prompt") or "")
    context_policy = pending_context.get("context_policy") or "previous_summary"
    if context_policy == "none":
        return base_prompt

    completed = pending_context.get("completed") if isinstance(pending_context.get("completed"), dict) else {}
    expected_ids = [str(chat_id) for chat_id in pending_context.get("expected_sub_chat_ids", [])]
    completed_lines: list[str] = []
    for index, chat_id in enumerate(expected_ids, start=1):
        entry = completed.get(chat_id)
        if not isinstance(entry, dict) or not entry.get("summary"):
            continue
        completed_lines.append(f"## Previous sub-chat {index}: {chat_id}\n{entry['summary']}")
        if context_policy == "previous_summary":
            completed_lines = completed_lines[-1:]

    if not completed_lines:
        return base_prompt

    return (
        "Previous sub-chat context is included below. Use it to avoid repeating work and to prevent collisions.\n\n"
        + "\n\n".join(completed_lines)
        + "\n\nNow execute your assigned task:\n"
        + base_prompt
    )


async def create_and_dispatch_sub_chats(
    *,
    directus_service: Any,
    request_data: Any,
    skill_config_dict: dict[str, Any] | None,
    spawned_sub_chats: list[dict[str, Any]],
    log_prefix: str,
) -> None:
    dispatch_tokens = await create_sub_chat_records(
        directus_service=directus_service,
        request_data=request_data,
        spawned_sub_chats=spawned_sub_chats,
        log_prefix=log_prefix,
    )
    for sub_chat in spawned_sub_chats:
        task_id = await dispatch_sub_chat_task(
            request_data=request_data,
            skill_config_dict=skill_config_dict,
            sub_chat=sub_chat,
            log_prefix=log_prefix,
            dispatch_token=dispatch_tokens[str(sub_chat["id"])],
        )
        if not task_id:
            raise RuntimeError(f"Sub-chat child {sub_chat['id']} dispatch failed")
