"""Session-authenticated encrypted chat reads for first-party clients.

The routes expose only the encrypted metadata required by native chat lists and
threads. They reuse cookie authentication and Directus ownership checks, never
decrypt content server-side, and return the same 404 for missing or foreign
chats to avoid existence disclosure.
"""

import asyncio
import json
import hashlib
import os
from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field, StrictBool

from backend.core.api.app.routes.auth_routes.auth_dependencies import get_current_user
from backend.core.api.app.models.user import User
from backend.core.api.app.routes import chat_turn_recovery
from backend.core.api.app.routes.handlers.websocket_handlers.get_draft_versions_handler import get_authoritative_user_draft
from backend.core.api.app.routes.sdk import (
    SdkChatForkRequest,
    SdkChatRewindRequest,
    _invalidate_rewound_chat_state,
    _load_owned_personal_sdk_chat,
    _message_slice_through_boundary,
    _promote_rewound_tail,
    _sdk_message_id,
    _sdk_message_row_id,
    _validate_encrypted_fork_payload,
    _validate_encrypted_message_for_chat,
)
from backend.core.api.app.services.directus.team_methods import TeamPermissionError, hash_id
from backend.core.api.app.services.direct_chat_access import is_direct_chat, require_direct_chat_access
from backend.core.api.app.services.bounded_message_window import (
    EXACT_MESSAGE_BYTES, MESSAGE_WINDOW_LIMIT, bound_encrypted_message_window,
    encrypted_message_bytes,
)
from backend.core.api.app.services.team_workspace_service import TeamWorkspaceMoveError, move_workspace_record_to_team
from backend.shared.python_utils.encrypted_slug_metadata import DuplicateObjectSlugError
from backend.core.api.app.services.limiter import limiter
from backend.core.api.app.services.chat_timeline import timeline_page
from backend.core.api.app.services.chat_sync_feed_service import ChatSyncFeedError
from backend.core.api.app.services.chat_recovery_service import ChatRecoveryService


router = APIRouter(prefix="/v1", tags=["Chats"])
router.include_router(chat_turn_recovery.router, include_in_schema=False)
NATIVE_CHAT_SORT = "-pinned,-last_edited_overall_timestamp"
CHAT_COMPRESSION_CHECKPOINT_COLLECTION = "chat_compression_checkpoints"
DEFAULT_MESSAGE_WINDOW_LIMIT = 30
MAX_MESSAGE_WINDOW_LIMIT = 100


@router.get("/chats/activity")
async def get_chat_activity(request: Request, team_id: str | None = None,
                            current_user: User = Depends(get_current_user)) -> dict[str, Any]:
    """Reconnect census for all first-party clients; never return private chat metadata."""
    directus = request.app.state.directus_service
    if team_id:
        try:
            await directus.team.require_team_role(team_id, current_user.id, {"owner", "admin", "member", "viewer"})
        except TeamPermissionError as exc:
            raise HTTPException(status_code=403, detail="TEAM_PERMISSION_DENIED") from exc
    try:
        candidates = await directus.chat.get_chat_activity_candidates(current_user.id, team_id=team_id)
        owned = {str(chat["id"]): chat for chat in candidates if chat.get("id")}
        tasks = await request.app.state.cache_service.get_active_ai_tasks(list(owned))
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Chat activity unavailable") from exc
    ancestry: dict[str, dict[str, Any]] = {}
    for chat_id, task_id in tasks.items():
        next_id = chat_id
        visited: set[str] = set()
        while next_id in owned and next_id not in visited:
            visited.add(next_id)
            chat = owned[next_id]
            parent = chat.get("parent_id") if chat.get("parent_id") in owned else None
            ancestry[next_id] = {"chat_id": next_id, "parent_id": parent,
                                 "is_sub_chat": bool(chat.get("is_sub_chat")), "team_id": team_id}
            next_id = parent
    return {"active_tasks": [{"chat_id": chat_id, "task_id": task_id} for chat_id, task_id in tasks.items() if chat_id in owned],
            "chats": list(ancestry.values())}


class ChatMoveRequest(BaseModel):
    team_id: str
    confirmed: bool
    encrypted_slug: str | None = Field(default=None, min_length=1)
    slug_lookup_hash: str | None = Field(default=None, pattern="^[0-9a-f]{64}$")
    moved_at: int | None = None


class SidebarChatMetadataRequest(BaseModel):
    chat_ids: list[str] = Field(min_length=1, max_length=100)
    # Opt-in read projection only; existing sidebar/default wire fields stay exact.
    include_read_details: StrictBool = False
    # Opt-in as well: clients that never asked for it keep their exact answer.
    include_share_state: StrictBool = False


@router.post("/chats/metadata/batch")
async def sidebar_chat_metadata(body: SidebarChatMetadataRequest, request: Request,
                                team_id: str | None = None,
                                current_user: User = Depends(get_current_user)) -> dict[str, Any]:
    """Hydrate saved folder/activity rows without fetching message transcripts."""
    records = []
    for chat_id in dict.fromkeys(body.chat_ids):
        chat = await _require_chat_read_access(
            request, chat_id, team_id, current_user.id, skip_out_of_scope=True,
        )
        if not chat:
            continue
        if not team_id and chat.get("hashed_team_id"):
            continue
        record = _watch_chat_payload(chat)
        if body.include_read_details:
            # The same authorized selected Directus row, with no extra cache,
            # account discovery or global sync. This matches the canonical WS
            # Directus projection's raw source values; old timestamp strings
            # outside this optional envelope remain unchanged.
            record["read_details"] = {
                "created_at": chat.get("created_at"),
                "updated_at": chat.get("updated_at"),
                "last_edited_overall_timestamp": chat.get("last_edited_overall_timestamp"),
                "encrypted_follow_up_request_suggestions": chat.get("encrypted_follow_up_request_suggestions"),
                # The selected read replaces the client's saved row, so it
                # carries the server unread count (feature.chat-unread@1).
                "unread_count": chat.get("unread_count"),
            }
        if body.include_share_state and not team_id:
            # The database row's own value, for the chat's owner only. A row
            # without a value answers null: only an exact false means "not shared".
            record["is_shared"] = chat.get("is_shared")
        for field in ("encrypted_category", "encrypted_icon", "title_v", "metadata_v", "is_hidden", "is_hidden_candidate",
                      "last_edited_overall_timestamp"):
            if field in chat:
                record[field] = chat[field]
        # Drafts are user-specific records, not fields of the shared chat row.
        draft = await get_authoritative_user_draft(request.app.state.cache_service,
                                                   request.app.state.directus_service,
                                                   current_user.id, chat_id)
        if draft:
            encrypted_md, draft_v, encrypted_preview = draft
            record.update(encrypted_draft_md=encrypted_md, encrypted_draft_preview=encrypted_preview,
                          draft_v=int(draft_v))
        record["team_id"] = team_id
        records.append(record)
    if records:
        direct_ids = {record["id"] for record in records if record.get("chat_visibility") == "direct"}
        wrappers = await request.app.state.directus_service.chat_key_wrapper.get_wrappers_by_hashed_chat_ids_batch(
            [hashlib.sha256(record["id"].encode()).hexdigest() for record in records if record["id"] not in direct_ids],
            **({"hashed_team_id": hash_id(team_id)} if team_id else {"hashed_user_id": hashlib.sha256(current_user.id.encode()).hexdigest()}),
        )
        for record in records:
            if record["id"] in direct_ids:
                record["chat_key_wrappers"] = []
                continue
            chat_hash = hashlib.sha256(record["id"].encode()).hexdigest()
            scoped = [wrapper for wrapper in wrappers if wrapper.get("hashed_chat_id") == chat_hash]
            record["chat_key_wrappers"] = scoped
            context_key = next((wrapper.get("encrypted_chat_key") for wrapper in scoped if wrapper.get("key_type") == ("team" if team_id else "master")), None)
            if team_id and context_key:
                record["encrypted_chat_key"] = context_key
    return {"chats": records}


def _string_timestamp(value: Any) -> str | None:
    return str(value) if value is not None else None


def _watch_chat_payload(chat: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": chat.get("id"),
        "created_at": _string_timestamp(chat.get("created_at")),
        "last_edited_overall_timestamp": _string_timestamp(chat.get("last_edited_overall_timestamp")),
        "parent_id": chat.get("parent_id"),
        "is_sub_chat": chat.get("is_sub_chat", False),
        "messages_v": chat.get("messages_v"),
        "title_v": chat.get("title_v"),
        "metadata_v": chat.get("metadata_v"),
        "encrypted_title": chat.get("encrypted_title"),
        "encrypted_category": chat.get("encrypted_category") or chat.get("encrypted_chat_category"),
        "encrypted_icon": chat.get("encrypted_icon"),
        "encrypted_slug": chat.get("encrypted_slug"),
        "slug_lookup_hash": chat.get("slug_lookup_hash"),
        "encrypted_chat_summary": chat.get("encrypted_chat_summary"),
        "encrypted_active_focus_id": chat.get("encrypted_active_focus_id"),
        "encrypted_focus_phase_state": chat.get("encrypted_focus_phase_state"),
        "encrypted_wellbeing_scores": chat.get("encrypted_wellbeing_scores"),
        "encrypted_auto_speak_response": chat.get("encrypted_auto_speak_response"),
        "encrypted_chat_key": chat.get("encrypted_chat_key"),
        "chat_visibility": chat.get("chat_visibility"),
        "participant_user_hashes": chat.get("participant_user_hashes"),
        "chat_key_wrappers": chat.get("chat_key_wrappers") or [],
        "chat_key_wrapper_window": chat.get("chat_key_wrapper_window"),
        "pinned": chat.get("pinned", False),
        "updated_at": _string_timestamp(chat.get("updated_at")),
        "last_message_at": _string_timestamp(chat.get("last_message_timestamp")),
    }


def _watch_message_payload(message: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": message.get("id") or message.get("client_message_id"),
        "chat_id": message.get("chat_id"),
        "role": message.get("role"),
        "encrypted_content": message.get("encrypted_content"),
        "encrypted_sender_name": message.get("encrypted_sender_name"),
        "hashed_user_id": message.get("hashed_user_id"),
        "created_at": _string_timestamp(message.get("created_at")) or "",
    }


def _message_record(message: str | dict[str, Any]) -> dict[str, Any] | None:
    if isinstance(message, dict):
        return message
    try:
        decoded = json.loads(message)
    except (TypeError, json.JSONDecodeError):
        return None
    return decoded if isinstance(decoded, dict) else None


def _encrypted_message_payload(message: str | dict[str, Any]) -> dict[str, Any] | None:
    record = _message_record(message)
    if record is None:
        return None
    record.pop("content", None)
    record.pop("text", None)
    record.pop("sender_name", None)
    record["message_id"] = record.get("message_id") or record.get("client_message_id") or record.get("id")
    return record


async def _require_chat_read_access(
    request: Request, chat_id: str, team_id: str | None, user_id: str,
    *, skip_out_of_scope: bool = False,
) -> dict[str, Any] | None:
    chat_service = request.app.state.directus_service.chat
    if team_id:
        try:
            await request.app.state.directus_service.team.require_team_role(team_id, user_id, {"owner", "admin", "member", "viewer"})
        except TeamPermissionError as exc:
            raise HTTPException(status_code=403, detail="TEAM_PERMISSION_DENIED") from exc
        chat = await chat_service.get_chat_metadata(chat_id, admin_required=True)
        if not chat or chat.get("storage_state") == "deleting" or chat.get("hashed_team_id") != hash_id(team_id):
            raise HTTPException(status_code=404, detail="Chat not found")
        if is_direct_chat(chat):
            try:
                return await require_direct_chat_access(request.app.state.directus_service, chat, user_id, team_id)
            except (PermissionError, ValueError) as exc:
                raise HTTPException(status_code=404, detail="Chat not found") from exc
        return chat
    if not await chat_service.check_chat_ownership(chat_id, user_id):
        raise HTTPException(status_code=404, detail="Chat not found")
    chat = await chat_service.get_chat_metadata(chat_id, admin_required=True)
    # This first-party encrypted read must use exactly Personal or one Team.
    # A creator's personal owner/cache match never authorizes a Team chat read;
    # Team access above also requires current membership and the matching Team.
    if not chat or chat.get("storage_state") == "deleting":
        raise HTTPException(status_code=404, detail="Chat not found")
    if chat.get("hashed_team_id"):
        # A mixed metadata batch may include a Team ID from a stale sidebar
        # reference. Omit it without weakening exact Personal chat reads.
        if skip_out_of_scope:
            return None
        raise HTTPException(status_code=404, detail="Chat not found")
    return chat


async def _get_chat_compression_checkpoints(request: Request, chat_id: str) -> list[dict[str, Any]]:
    from backend.core.api.app.services.chat_checkpoint_pagination import checkpoint_window
    return (await checkpoint_window(request.app.state.directus_service, chat_id=chat_id))["checkpoints"]


def _latest_compression_boundary(checkpoints: list[dict[str, Any]]) -> int | None:
    boundary = None
    for checkpoint in checkpoints:
        try:
            candidate = int(checkpoint.get("compressed_up_to_timestamp") or 0)
        except (TypeError, ValueError):
            continue
        boundary = max(boundary or candidate, candidate)
    return boundary


@router.post("/chats/{chat_id}/opened")
@limiter.limit("120/minute")
async def record_chat_opened(
    chat_id: UUID,
    request: Request,
    response: Response,
    team_id: str | None = Query(default=None, min_length=1, max_length=128),
    current_user: User = Depends(get_current_user),
) -> dict[str, bool]:
    """First-party session-only deliberate open. Restores and preloads never call it."""
    chat_id_text = str(chat_id)
    await _require_chat_read_access(request, chat_id_text, team_id, current_user.id)
    directus = request.app.state.directus_service
    try:
        fence = await ChatRecoveryService(directus).execute("lookup_chat_deletion_fences", {
            "protocol_version": 1,
            "hashed_user_id": hashlib.sha256(current_user.id.encode()).hexdigest(),
            "chat_ids": [chat_id_text],
        })
    except (OSError, RuntimeError, ValueError) as exc:
        raise HTTPException(status_code=503, detail="OPEN_HISTORY_UNAVAILABLE") from exc
    fenced = fence.get("fenced_chat_ids") if isinstance(fence, dict) else None
    if not isinstance(fenced, list) or any(item != chat_id_text for item in fenced):
        raise HTTPException(status_code=503, detail="OPEN_HISTORY_UNAVAILABLE")
    if fenced:
        raise HTTPException(status_code=404, detail="Chat not found")
    if not await directus.update_user(current_user.id, {"last_opened": chat_id_text, "signup_completed": True}):
        raise HTTPException(status_code=503, detail="OPEN_HISTORY_UNAVAILABLE")
    manager = getattr(request.app.state, "connection_manager", None)
    # Legacy devices resume the same canonical profile field.
    if manager is not None:
        await manager.broadcast_to_user(
            {"type": "last_opened_updated", "payload": {"chat_id": chat_id_text}},
            current_user.id,
        )
    response.headers["Cache-Control"] = "private, no-store"
    return {"recorded": True}


@router.get("/chats")
async def list_chats(
    request: Request,
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    team_id: str | None = Query(default=None),
    order: Literal["modified"] | None = Query(default=None),
    current_user: User = Depends(get_current_user),
) -> dict[str, Any]:
    if order == "modified":
        if offset > 0 and limit > 20:
            raise HTTPException(status_code=422, detail="OLDER_CHAT_PAGE_LIMIT")
        feed = getattr(request.app.state, "chat_sync_feed", None)
        if feed is None:
            raise HTTPException(status_code=503, detail="chat_sync_unavailable")
        try:
            rows, total = await feed.recent_modified(current_user.id, team_id, limit, offset)
        except ChatSyncFeedError as exc:
            raise HTTPException(status_code=403 if exc.code == "team_access_revoked" else 503, detail=exc.code) from exc
        return {"chats": [_watch_chat_payload(row) for row in rows], "limit": limit, "total_count": total}
    if team_id:
        try:
            await request.app.state.directus_service.team.require_team_role(team_id, current_user.id, {"owner", "admin", "member", "viewer"})
        except TeamPermissionError as exc:
            raise HTTPException(status_code=403, detail="TEAM_PERMISSION_DENIED") from exc
    chats = await request.app.state.directus_service.chat.get_user_chats_metadata(
        current_user.id,
        limit=limit,
        offset=offset,
        sort=NATIVE_CHAT_SORT,
        admin_required=True,
        team_id=team_id,
    )
    principal = {"hashed_team_id": hash_id(team_id)} if team_id else {
        "hashed_user_id": hashlib.sha256(current_user.id.encode()).hexdigest()
    }
    for chat in chats:
        chat_id = chat.get("id")
        if is_direct_chat(chat):
            chat["chat_key_wrappers"] = []
            continue
        if chat_id:
            page = await request.app.state.directus_service.chat_key_wrapper.get_sync_wrapper_window_for_chat(
                hashlib.sha256(str(chat_id).encode()).hexdigest(), **principal,
            )
            chat["chat_key_wrappers"] = page["wrappers"]
            chat["chat_key_wrapper_window"] = {
                "has_more_before": page["has_more_before"],
                "start_cursor": page["start_cursor"],
                "oversized_wrapper_id": page["oversized_wrapper_id"],
            }
    return {"chats": [_watch_chat_payload(chat) for chat in chats], "limit": limit}


@router.get("/chats/{chat_id}/wrappers/window")
async def get_chat_wrapper_window(
    chat_id: str,
    request: Request,
    team_id: str | None = Query(default=None),
    before_id: str | None = Query(default=None, max_length=128),
    wrapper_id: str | None = Query(default=None, max_length=128),
    current_user: User = Depends(get_current_user),
    response: Response = None,
) -> dict[str, Any]:
    """Return one owner or Team scoped key wrapper page or selected large wrapper."""
    if before_id and wrapper_id:
        raise HTTPException(status_code=422, detail="Specify a cursor or one wrapper id")
    chat = await _require_chat_read_access(request, chat_id, team_id, current_user.id)
    if is_direct_chat(chat):
        return {"wrappers": [], "has_more_before": False, "start_cursor": None,
                "oversized_wrapper_id": None}
    principal = {"hashed_team_id": hash_id(team_id)} if team_id else {
        "hashed_user_id": hashlib.sha256(current_user.id.encode()).hexdigest()
    }
    wrappers_service = request.app.state.directus_service.chat_key_wrapper
    hashed_chat_id = hashlib.sha256(chat_id.encode()).hexdigest()
    if wrapper_id:
        wrapper = await wrappers_service.get_sync_wrapper_by_id(
            hashed_chat_id, wrapper_id, **principal,
        )
        if wrapper is None:
            raise HTTPException(status_code=404, detail="Wrapper not found")
        result = {"wrappers": [wrapper], "has_more_before": False, "start_cursor": None,
                  "oversized_wrapper_id": None}
    else:
        result = await wrappers_service.get_sync_wrapper_window_for_chat(
            hashed_chat_id, before_id=before_id, **principal,
        )
    if response is not None:
        response.headers["Cache-Control"] = "private, no-store"
    return result


@router.get("/chats/{chat_id}/compression-checkpoints")
async def get_checkpoint_window(chat_id: str, request: Request,
    before_timestamp: int | None = Query(default=None), before_id: str | None = Query(default=None),
    limit: int = Query(default=20, ge=1, le=20), team_id: str | None = Query(default=None),
    current_user: User = Depends(get_current_user)) -> dict[str, Any]:
    await _require_chat_read_access(request, chat_id, team_id, current_user.id)
    from backend.core.api.app.services.chat_checkpoint_pagination import checkpoint_window
    return await checkpoint_window(request.app.state.directus_service, chat_id=chat_id,
                                   before_timestamp=before_timestamp, before_id=before_id, limit=limit)


@router.get("/chats/{chat_id}/compression-checkpoints/{checkpoint_id}")
async def get_checkpoint_by_id(chat_id: str, checkpoint_id: str, request: Request,
    team_id: str | None = Query(default=None), current_user: User = Depends(get_current_user)) -> dict[str, Any]:
    await _require_chat_read_access(request, chat_id, team_id, current_user.id)
    from backend.core.api.app.services.chat_checkpoint_pagination import checkpoint_by_id
    return await checkpoint_by_id(request.app.state.directus_service, chat_id=chat_id, checkpoint_id=checkpoint_id)


@router.get("/chats/{chat_id}/messages")
async def list_chat_messages(
    chat_id: str,
    request: Request,
    team_id: str | None = Query(default=None),
    current_user: User = Depends(get_current_user),
) -> list[dict[str, Any]]:
    chat = await _require_chat_read_access(request, chat_id, team_id, current_user.id)
    from backend.core.api.app.services.chat_message_archive_service import ChatMessageArchiveService
    from backend.core.api.app.services.bounded_archive_io import ArchiveIntegrityError
    try:
        if int((chat or {}).get("archived_message_count") or 0):
            service = ChatMessageArchiveService(directus_service=request.app.state.directus_service,
                                                s3_service=request.app.state.s3_service)
            return [_watch_message_payload(row) async for row in service.iter_history(chat_id=chat_id)]
        messages = await request.app.state.directus_service.chat.get_all_messages_for_chat(chat_id, decrypt_content=False)
        records = [_message_record(message) for message in messages or []]
        return [_watch_message_payload(record) for record in records if record is not None]
    except ArchiveIntegrityError as exc:
        raise HTTPException(status_code=503, detail="ARCHIVE_PAGE_UNAVAILABLE") from exc


@router.get("/chats/{chat_id}/timeline")
@limiter.limit("600/minute")
async def get_chat_timeline(request: Request, chat_id: str, response: Response,
                            before_timestamp: int | None = None, before_message_id: str | None = None,
                            team_id: str | None = None,
                            current_user: User = Depends(get_current_user)) -> dict[str, Any]:
    """First-party session-only metadata; no inference/credits or public API-key access.

    Reuse owner/direct-chat/Team read checks before every catalogue page. This
    route is outside the developer API allowlist and never returns bodies.
    """
    chat = await _require_chat_read_access(request, chat_id, team_id, current_user.id)
    response.headers["Cache-Control"] = "private, no-store"
    try:
        return await timeline_page(directus=request.app.state.directus_service,
            s3=getattr(request.app.state, "s3_service", None), chat_id=chat_id,
            archived=bool(int(chat.get("archived_message_count") or 0)),
            before_timestamp=before_timestamp, before_message_id=before_message_id)
    except Exception as exc:
        raise HTTPException(status_code=503, detail="TIMELINE_UNAVAILABLE") from exc


async def _get_optional_chat_message_count(request: Request, chat_id: str) -> int | None:
    """Treat an unavailable count as optional, while preserving request cancellation."""
    try:
        return await request.app.state.directus_service.chat.get_message_count_for_chat(chat_id)
    except Exception:
        return None


@router.get("/chats/{chat_id}/messages/window")
async def get_chat_message_window(
    chat_id: str,
    request: Request,
    direction: Literal["latest", "before", "after", "around"] = Query(default="latest"),
    limit: int = Query(default=DEFAULT_MESSAGE_WINDOW_LIMIT, ge=1, le=MAX_MESSAGE_WINDOW_LIMIT),
    before_timestamp: int | None = Query(default=None),
    before_message_id: str | None = Query(default=None),
    after_timestamp: int | None = Query(default=None),
    after_message_id: str | None = Query(default=None),
    anchor_message_id: str | None = Query(default=None),
    respect_compression_boundary: bool = Query(default=True),
    team_id: str | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    response: Response = None,
) -> dict[str, Any]:
    """First-party authenticated viewing; archives use current owner/Team checks."""
    chat = await _require_chat_read_access(request, chat_id, team_id, current_user.id)
    # The count and selected window are independent authorized reads.
    count_task = asyncio.create_task(_get_optional_chat_message_count(request, chat_id))
    try:
        checkpoints = await _get_chat_compression_checkpoints(request, chat_id)
        compression_boundary_timestamp = _latest_compression_boundary(checkpoints)
        lower_bound_timestamp = compression_boundary_timestamp if respect_compression_boundary else None
        window = await request.app.state.directus_service.chat.get_message_window_for_chat(
            chat_id=chat_id,
            direction=direction,
            limit=min(limit, MESSAGE_WINDOW_LIMIT),
            before_timestamp=before_timestamp,
            before_message_id=before_message_id,
            after_timestamp=after_timestamp,
            after_message_id=after_message_id,
            anchor_message_id=anchor_message_id,
            lower_bound_timestamp=lower_bound_timestamp,
        )
        if os.getenv("CHAT_MESSAGE_ARCHIVE_READS_ENABLED") == "1" or int((chat or {}).get("archived_message_count") or 0):
            from backend.core.api.app.services.chat_message_archive_service import ChatMessageArchiveService
            from backend.core.api.app.services.bounded_archive_io import ArchiveIntegrityError

            try:
                window = await ChatMessageArchiveService(
                    directus_service=request.app.state.directus_service,
                    s3_service=request.app.state.s3_service,
                ).merge_window(
                    chat_id=chat_id, hot=window, direction=direction, limit=min(limit, MESSAGE_WINDOW_LIMIT),
                    before=(before_timestamp, before_message_id or "\uffff") if before_timestamp is not None else None,
                    after=(after_timestamp, after_message_id or "") if after_timestamp is not None else None,
                    anchor_message_id=anchor_message_id, lower_bound_timestamp=lower_bound_timestamp,
                )
            except ArchiveIntegrityError as exc:
                raise HTTPException(status_code=503, detail="ARCHIVE_PAGE_UNAVAILABLE") from exc
        wire_messages = [_encrypted_message_payload(message) for message in window.get("messages", [])]
        if any(message is None for message in wire_messages):
            raise HTTPException(status_code=503, detail="MESSAGE_WINDOW_UNAVAILABLE")
        window = bound_encrypted_message_window(
            {**window, "messages": wire_messages}, direction=direction, anchor_message_id=anchor_message_id,
        )
        if response is not None:
            response.headers["Cache-Control"] = "private, no-store"
        messages = window.get("messages", [])
        server_message_count = await count_task
    finally:
        if not count_task.done():
            count_task.cancel()
            await asyncio.gather(count_task, return_exceptions=True)
    if server_message_count is None and chat:
        server_message_count = chat.get("messages_v")
    return {
        "chat_id": chat_id,
        "messages": [message for message in messages if message is not None],
        "has_more_before": bool(window.get("has_more_before")),
        "has_more_after": bool(window.get("has_more_after")),
        "start_cursor": window.get("start_cursor"),
        "end_cursor": window.get("end_cursor"),
        "anchor_found": bool(window.get("anchor_found", True)),
        "oversized_message": window["oversized_message"],
        "oversized_message_cursor": window["oversized_message_cursor"],
        "payload_bytes": window["payload_bytes"],
        "server_message_count": server_message_count,
        "messages_v": chat.get("messages_v") if chat else None,
        "compression_boundary_timestamp": compression_boundary_timestamp,
        "compression_checkpoints": checkpoints,
        "respect_compression_boundary": respect_compression_boundary,
        "storage_tier": window.get("storage_tier", "hot"),
        "archive_page_ids": window.get("archive_page_ids", []),
        "archive_payload_cache": window.get("archive_payload_cache"),
    }


@router.get("/chats/{chat_id}/messages/{message_id}")
async def get_exact_chat_message(
    chat_id: str, message_id: str, request: Request,
    team_id: str | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    response: Response = None,
) -> dict[str, Any]:
    """Read one selected ciphertext row after current owner or Team authorization."""
    chat = await _require_chat_read_access(request, chat_id, team_id, current_user.id)
    directus = request.app.state.directus_service
    row = await directus.chat.get_message_for_chat_by_client_id(chat_id, message_id)
    storage_tier = "hot"
    if row is None and (os.getenv("CHAT_MESSAGE_ARCHIVE_READS_ENABLED") == "1"
                        or int((chat or {}).get("archived_message_count") or 0)):
        from backend.core.api.app.services.chat_message_archive_service import ChatMessageArchiveService
        from backend.core.api.app.services.bounded_archive_io import ArchiveIntegrityError
        try:
            row = await ChatMessageArchiveService(
                directus_service=directus, s3_service=request.app.state.s3_service,
            ).find_message(chat_id=chat_id, message_id=message_id)
        except ArchiveIntegrityError as exc:
            raise HTTPException(status_code=503, detail="ARCHIVE_PAGE_UNAVAILABLE") from exc
        if row is not None:
            storage_tier = "archive"
    if row is None:
        raise HTTPException(status_code=404, detail="Message not found")
    message = _encrypted_message_payload(row)
    if message is None or message.get("message_id") != message_id:
        raise HTTPException(status_code=503, detail="MESSAGE_IDENTITY_MISMATCH")
    if encrypted_message_bytes(message) > EXACT_MESSAGE_BYTES:
        raise HTTPException(status_code=413, detail="MESSAGE_REQUIRES_BOUNDED_READER")
    if response is not None:
        response.headers["Cache-Control"] = "private, no-store"
    return {"message": message, "storage_tier": storage_tier}


@router.post("/chats/{chat_id}/fork")
async def fork_chat(
    chat_id: str,
    body: SdkChatForkRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
) -> dict[str, Any]:
    """Persist a zero-knowledge personal-chat fork for first-party clients."""
    if body.protocol_version != 1:
        raise HTTPException(status_code=426, detail={"error": "client_update_required"})

    _source_chat, source_messages, hashed_user_id = await _load_owned_personal_sdk_chat(request, chat_id, current_user.id)
    _boundary_index, source_slice = _message_slice_through_boundary(source_messages, body.from_message_id)
    chat_metadata = _validate_encrypted_fork_payload(body, len(source_slice), hashed_user_id)
    try:
        created_chat, existed = await request.app.state.directus_service.chat.create_chat_in_directus(chat_metadata)
    except DuplicateObjectSlugError as exc:
        raise HTTPException(status_code=409, detail={"error": "slug_already_exists"}) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"error": "encrypted_history_required"}) from exc
    if existed:
        raise HTTPException(status_code=409, detail={"error": "chat_already_exists"})
    if not created_chat:
        raise HTTPException(status_code=502, detail={"error": "fork_persist_failed"})

    for encrypted_message in body.encrypted_messages:
        message_payload = _validate_encrypted_message_for_chat(encrypted_message, body.new_chat_id, hashed_user_id)
        try:
            stored = await request.app.state.directus_service.chat.create_message_in_directus(message_payload)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail={"error": "encrypted_history_required"}) from exc
        if not stored:
            raise HTTPException(status_code=502, detail={"error": "fork_persist_failed"})

    return {
        "success": True,
        "source_chat_id": chat_id,
        "chat_id": body.new_chat_id,
        "copied_message_count": len(body.encrypted_messages),
        "messages_v": len(body.encrypted_messages),
    }


@router.post("/chats/{chat_id}/rewind")
async def rewind_chat(
    chat_id: str,
    body: SdkChatRewindRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
) -> dict[str, Any]:
    """Delete encrypted message rows after a boundary for first-party clients."""
    if body.protocol_version != 1:
        raise HTTPException(status_code=426, detail={"error": "client_update_required"})

    chat, messages, hashed_user_id = await _load_owned_personal_sdk_chat(request, chat_id, current_user.id)
    current_messages_v = int(chat.get("messages_v") or 0)
    if current_messages_v != body.expected_messages_v:
        raise HTTPException(status_code=409, detail={"error": "version_conflict"})
    boundary_index, _source_slice = _message_slice_through_boundary(messages, body.to_message_id)
    remaining_messages_v = boundary_index + 1
    tail = messages[remaining_messages_v:]
    planned_deleted_ids = [_sdk_message_id(row) for row in tail]

    if body.dry_run:
        return {
            "success": True,
            "dry_run": True,
            "chat_id": chat_id,
            "to_message_id": body.to_message_id,
            "planned_deleted_message_ids": planned_deleted_ids,
            "planned_deleted_message_count": len(tail),
            "messages_v": current_messages_v,
            "resulting_messages_v": remaining_messages_v,
        }
    if not body.confirm_destructive:
        raise HTTPException(status_code=400, detail={"error": "destructive_confirmation_required"})

    await _promote_rewound_tail(request, user_id=current_user.id, chat_id=chat_id, tail=tail)
    invalidation = await _invalidate_rewound_chat_state(request, current_user.id, hashed_user_id, chat_id, remaining_messages_v)
    tail_row_ids = [_sdk_message_row_id(row) for row in tail if _sdk_message_row_id(row)]
    if tail_row_ids:
        deleted = await request.app.state.directus_service.bulk_delete_items("messages", tail_row_ids)
        if not deleted:
            raise HTTPException(status_code=502, detail={"error": "rewind_delete_failed"})

    update_fields: dict[str, Any] = {"messages_v": remaining_messages_v}
    boundary_created_at = messages[boundary_index].get("created_at")
    if isinstance(boundary_created_at, int):
        update_fields["last_edited_overall_timestamp"] = boundary_created_at
    updated = await request.app.state.directus_service.update_item("chats", chat_id, update_fields)
    if not updated:
        raise HTTPException(status_code=502, detail={"error": "rewind_version_update_failed"})

    return {
        "success": True,
        "dry_run": False,
        "chat_id": chat_id,
        "to_message_id": body.to_message_id,
        "deleted_message_ids": planned_deleted_ids,
        "deleted_message_count": len(tail),
        "messages_v": remaining_messages_v,
        "invalidation": invalidation,
    }


@router.get("/drafts/{chat_id}")
async def get_draft(
    chat_id: str,
    request: Request,
    current_user: User = Depends(get_current_user),
) -> dict[str, Any]:
    draft = await get_authoritative_user_draft(
        request.app.state.cache_service,
        request.app.state.directus_service,
        current_user.id,
        chat_id,
    )
    if not draft:
        return {"draft": None}
    encrypted_md, draft_v, encrypted_preview = draft
    return {"draft": {
        "chat_id": chat_id,
        "encrypted_draft_md": encrypted_md,
        "encrypted_draft_preview": encrypted_preview,
        "draft_v": int(draft_v),
    }}


@router.post("/chats/{chat_id}/move")
async def move_chat_to_team(
    chat_id: str,
    body: ChatMoveRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
) -> dict[str, Any]:
    existing = await request.app.state.directus_service.chat.get_chat_metadata(chat_id, admin_required=True)
    if is_direct_chat(existing):
        raise HTTPException(status_code=403, detail="Direct chats cannot be moved")
    try:
        chat = await move_workspace_record_to_team(
            directus_service=request.app.state.directus_service,
            actor_user_id=current_user.id,
            team_id=body.team_id,
            workspace_type="chat",
            object_id=chat_id,
            confirmed=body.confirmed,
            encrypted_slug=body.encrypted_slug,
            slug_lookup_hash=body.slug_lookup_hash,
            moved_at=body.moved_at,
        )
    except DuplicateObjectSlugError as exc:
        raise HTTPException(status_code=409, detail="CHAT_SLUG_CONFLICT") from exc
    except TeamPermissionError as exc:
        raise HTTPException(status_code=403, detail="TEAM_PERMISSION_DENIED") from exc
    except TeamWorkspaceMoveError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"chat": _watch_chat_payload(chat)}
