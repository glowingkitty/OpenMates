"""Bounded, content-free history discovery after the caller authorizes a chat."""
from __future__ import annotations

import hashlib
import json
import logging
import os
from collections.abc import Awaitable, Callable
from typing import Any

import httpx

from backend.core.api.app.services.chat_message_archive_service import ChatMessageArchiveService, LARGE_MESSAGE_BYTES
from backend.core.api.app.services.direct_chat_access import is_personal_retention_chat

logger = logging.getLogger(__name__)

CATALOGUE_LIMIT = 200


def _position(row: dict[str, Any]) -> tuple[int, str]:
    return int(row["created_at"]), str(row.get("client_message_id") or row.get("message_id") or row["id"])


async def timeline_page(*, directus: Any, s3: Any, chat_id: str, archived: bool,
                        before_timestamp: int | None, before_message_id: str | None,
                        limit: int = CATALOGUE_LIMIT) -> dict[str, Any]:
    """Keyset pages contain only stable identity, role and turn association.

    Old cold-page catalogues have positions but no roles. Recover that metadata
    through at most ten small archive windows, never an entire history.
    The browser still receives no content or ciphertext during discovery.
    """
    limit = max(1, min(limit, CATALOGUE_LIMIT))
    before = (before_timestamp, before_message_id or "\uffff") if before_timestamp is not None else None
    # Directus item filters reject inequalities on string IDs. The existing
    # internal window reader supports stable SQL cursors with a fixed metadata
    # projection, including legacy rows whose client ID is absent.
    hot = await directus.chat.get_message_timeline_metadata(
        chat_id, before_timestamp=before_timestamp, before_message_id=before_message_id, limit=limit + 1)
    if not isinstance(hot, list) or len(hot) > limit + 1:
        raise ValueError("TIMELINE_METADATA_UNAVAILABLE")
    cold: dict[str, Any] = {}
    if archived:
        service = ChatMessageArchiveService(directus_service=directus, s3_service=s3)
        cold = {"messages": [], "has_more_before": True}
        cursor = before
        hydrated_bytes = 0
        while len(cold["messages"]) < limit and cold["has_more_before"]:
            page = await service.read_before(chat_id=chat_id, before=cursor, limit=min(limit - len(cold["messages"]), 20))
            records = page["messages"]
            # Preserve the existing aggregate large-object budget across this
            # entire catalogue request. A partial page advances its cursor;
            # multiple large messages must not permanently block older entries.
            partial = False
            for record in reversed(records):
                row = record
                if row.get("role") is None:
                    size = int((row.get("large_payload") or {}).get("size_bytes") or 0)
                    if hydrated_bytes + size > LARGE_MESSAGE_BYTES and cold["messages"]:
                        partial = True
                        break
                    row = (await service.hydrate_records([record]))[0]
                    hydrated_bytes += size
                metadata = {key: row.get(key) for key in (
                    "id", "client_message_id", "created_at", "role", "user_message_id")}
                metadata["chat_id"] = row.get("chat_id", chat_id)
                cold["messages"].append(metadata)
            cold["has_more_before"] = partial or bool(page.get("has_more_before"))
            if partial:
                break
            if not records:
                if cold["has_more_before"]:
                    raise ValueError("TIMELINE_ARCHIVE_CURSOR_UNAVAILABLE")
                break
            next_cursor = _position(records[0])
            if cursor is not None and next_cursor >= cursor:
                raise ValueError("TIMELINE_ARCHIVE_CURSOR_DID_NOT_ADVANCE")
            cursor = next_cursor
    merged: dict[str, dict[str, Any]] = {}
    for raw in [*cold.get("messages", []), *hot]:
        row = json.loads(raw) if isinstance(raw, str) else raw
        position = _position(row)
        if row.get("chat_id", chat_id) != chat_id or row.get("role") not in {"user", "assistant", "system"}:
            raise ValueError("TIMELINE_IDENTITY_UNAVAILABLE")
        if before is None or position < before:
            merged[position[1]] = {"message_id": position[1], "created_at": position[0], "role": row["role"],
                                   "user_message_id": row.get("user_message_id")}
    rows = sorted(merged.values(), key=_position)
    has_more = len(hot) > limit or bool(cold.get("has_more_before")) or len(rows) > limit
    rows = rows[-limit:]
    return {"chat_id": chat_id, "entries": rows, "has_more": has_more,
            "before": {"created_at": rows[0]["created_at"], "message_id": rows[0]["message_id"]} if rows else None}


# A picture for one chat. Stopgap until the Rust replacement of the API: these functions only carry
# messages. Who may ask, what is sent and what it may cost is decided by backend/core/timeline_service.
CARD_CHAT_FIELDS = ("id,hashed_user_id,hashed_team_id,chat_visibility,participant_user_hashes,"
                    "participant_key_envelopes,is_shared,shared_public,shared_with_user_hashes")
LOOKED_AT_CHATS = 50  # Newest first; how many of them count is decided by the service.
MAX_WAITING_CARDS = 4  # Per open connection, the one being answered included.


async def answer_timeline_card(*, manager: Any, directus: Any, secrets_manager: Any, user_id: str, device: str,
                               payload: Any, receipt: bool, session_is_fresh: Callable[[], Awaitable[bool]],
                               is_live: Callable[[], bool], busy: bool = False) -> None:
    """Answer one `timeline_card_get` frame to the device that sent it."""
    request = payload if isinstance(payload, dict) else {}
    answer: dict[str, Any] = {"status": "stopped", "reason": "switched_off"}
    address, token = (os.getenv(f"OPENMATES_TIMELINE_SERVICE_{name}") for name in ("URL", "TOKEN"))
    if address and token and busy:
        answer = {"status": "failed", "reason": "too_many_requests", "retry": True}
    elif address and token:
        try:
            async with httpx.AsyncClient(base_url=address, headers={"Authorization": f"Bearer {token}"},
                                         timeout=20.0, trust_env=False) as service:
                answer = await _timeline_card(service, directus, secrets_manager, user_id, request,
                                              receipt and await session_is_fresh(), is_live)
        except Exception as error:
            # The outer edge, so every kind: the lane would log the text, which could repeat words of the chat.
            logger.warning("Timeline card unavailable: %s", type(error).__name__)
            answer = {"status": "failed", "reason": "unavailable", "retry": True}
    await manager.send_personal_message({"type": "timeline_card", "payload": {
        **answer, "request_id": request.get("request_id"), "chat_id": request.get("chat_id")}}, user_id, device)


async def written_picture(user_id: str, **answer: Any) -> bool:
    """Whether the account gets pictures. With `answer_id` and `picture`, the one a spoken answer's model wrote
    waits in the service until the device asks for it. Without an answer the service makes the picture itself."""
    address, token = (os.getenv(f"OPENMATES_TIMELINE_SERVICE_{name}") for name in ("URL", "TOKEN"))
    if not address or not token:
        return False
    try:
        async with httpx.AsyncClient(base_url=address, headers={"Authorization": f"Bearer {token}"},
                                     timeout=1.0, trust_env=False) as service:
            reply = await service.post("/internal/v1/cards/written", json={"account_id": user_id, **answer})
            return reply.raise_for_status().json()["wanted"] is True
    except (httpx.HTTPError, ValueError, KeyError) as error:
        logger.warning("Timeline picture not handed over: %s", type(error).__name__)
        return False


async def _timeline_card(service: httpx.AsyncClient, directus: Any, secrets_manager: Any, user_id: str,
                         request: dict[str, Any], privacy_checked: bool, is_live: Callable[[], bool]) -> dict[str, Any]:
    chat_id, owner = str(request.get("chat_id")), hashlib.sha256(user_id.encode()).hexdigest()
    row = await directus.chat.get_chat_metadata(chat_id, admin_required=True, fields=CARD_CHAT_FIELDS)
    chat = row and {
        "personal": is_personal_retention_chat(row, owner),
        "is_shared": row.get("is_shared"), "shared_public": row.get("shared_public"),
        "shared_with": len(row.get("shared_with_user_hashes") or [])}
    if chat and chat["personal"] and chat["is_shared"] is False and not request.get("answer_id"):
        newest = await directus.get_items("chats", params={
            "filter[hashed_user_id][_eq]": owner, "filter[hashed_team_id][_null]": True, "filter[parent_id][_null]": True,
            "filter[last_edited_overall_timestamp][_nnull]": True, "sort": "-last_edited_overall_timestamp,id",
            "fields": "id", "limit": LOOKED_AT_CHATS}, admin_required=True, raise_on_error=True)
        chat["newer"] = next((place for place, other in enumerate(newest) if other["id"] == chat_id), None)
    if not is_live():
        raise ConnectionError  # Nobody is left to receive it, so nothing is booked or sent.
    begun = (await service.post("/internal/v1/cards/begin", json={
        "account_id": user_id, "privacy_checked": privacy_checked, "chat": chat or None, "request": request,
    })).raise_for_status().json()
    if "answer" in begun:
        return begun["answer"]
    from backend.apps.ai.llm_providers.anthropic_client import invoke_anthropic_chat_completions

    try:
        result = await invoke_anthropic_chat_completions(
            task_id=f"timeline-card-{begun['call_id']}", secrets_manager=secrets_manager, single_attempt=True, **begun["request"])
    except Exception as error:
        # The booking has to end whatever happened; the service then keeps the booked cost.
        logger.warning("Timeline card call failed: %s", type(error).__name__)
        result = None
    calls = (result and result.tool_calls_made) or []
    return (await service.post("/internal/v1/cards/finish", json={"call_id": begun["call_id"], "result": {
        "usage": result and result.usage and result.usage.model_dump(include={
            "input_tokens", "output_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"}),
        "error": result.error_message if result else "no result",
        "arguments": calls[0].function_arguments_parsed if calls else None,
    }})).raise_for_status().json()["answer"]
