"""Chat sync feed routes (architecture.sync@2).

API surface classification:
- GET /v1/chats/changes: first-party client surface only. Session-cookie
  authentication (get_current_user, never API keys), owner/Team scoped with a
  live Team role check, rate limited, no credits. Caddy routes /v1/chats/* to
  FastAPI, which enforces session auth; developer API keys cannot reach it.
  Returns encrypted metadata only, never messages, embeds or plaintext.
- GET /v1/chats/message-deletions: same access as /v1/chats/changes, for the caller's
  own personal chats only. Chat ids and message id hashes of deleted messages.
- POST /internal/chat-sync/changed: internal-only hints from Directus, authorized
  by the shared service token. The /rust twin uses a separate workload token.
  Both receive content-free scope/revision pairs.
"""

from __future__ import annotations

import re
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field

from backend.core.api.app.models.user import User
from backend.core.api.app.routes.auth_routes.auth_dependencies import get_current_user
from backend.core.api.app.services.chat_sync_feed_service import (
    DEFAULT_LIMIT, MAX_CURSOR_LENGTH, MAX_LIMIT, ChatSyncFeedError, opened_message_versions, validate_request,
)
from backend.core.api.app.services.limiter import limiter
from backend.core.api.app.utils.internal_auth import VerifiedInternalRequest
from backend.core.api.app.utils.sync_hint_source import require_rust_sync_hint_token, uses_rust_sync_hints

router = APIRouter(prefix="/v1", tags=["Chats"])
internal_router = APIRouter(prefix="/internal", tags=["Internal Services"], dependencies=[VerifiedInternalRequest])
rust_hint_router = APIRouter(prefix="/internal", dependencies=[Depends(require_rust_sync_hint_token)])

_STATUS = {"team_access_revoked": 403, "invalid_team": 400, "invalid_cursor": 400, "invalid_limit": 400}
_HINT_SCOPE = re.compile(r"(?:personal|team|user):[0-9a-f]{64}")


def _feed(request: Request):
    service = getattr(request.app.state, "chat_sync_feed", None)
    if service is None:
        raise HTTPException(status_code=503, detail="chat_sync_unavailable")
    return service


@router.get("/chats/changes")
@limiter.limit("120/minute")
async def get_chat_changes(
    request: Request,
    cursor: str | None = Query(default=None, max_length=MAX_CURSOR_LENGTH),
    limit: int = Query(default=DEFAULT_LIMIT, ge=1, le=MAX_LIMIT),
    team_id: str | None = Query(default=None, max_length=128),
    current_user: User = Depends(get_current_user),
) -> dict[str, Any]:
    """One page of the caller's chat change feed after `cursor` (null cursor => reset)."""
    service = _feed(request)
    try:
        team, parsed_cursor, parsed_limit = validate_request({"team_id": team_id, "cursor": cursor, "limit": limit})
        page = await service.read_page(current_user.id, team, parsed_cursor, parsed_limit)
    except ChatSyncFeedError as exc:
        raise HTTPException(status_code=_STATUS.get(exc.code, 503), detail=exc.code) from exc
    return {**page, "team_id": team}


@router.get("/chats/message-deletions")
@limiter.limit("120/minute")
async def get_message_deletions(
    request: Request,
    response: Response,
    cursor: str | None = Query(default=None, max_length=64),
    limit: int = Query(default=MAX_LIMIT, ge=1, le=MAX_LIMIT),
    current_user: User = Depends(get_current_user),
) -> dict[str, Any]:
    """What the caller deleted while this device was away, oldest first."""
    response.headers["Cache-Control"] = "private, no-store"
    try:
        return await _feed(request).message_deletions(current_user.id, cursor, limit)
    except ChatSyncFeedError as exc:
        raise HTTPException(status_code=_STATUS.get(exc.code, 503), detail=exc.code) from exc


@router.get("/chats/startup-opened")
@limiter.limit("120/minute")
async def get_startup_opened(
    request: Request,
    response: Response,
    team_id: str | None = Query(default=None, min_length=1, max_length=128),
    current_user: User = Depends(get_current_user),
) -> dict[str, list[str] | dict[str, int]]:
    """First-party session-only offline priority. Scoped IDs, no transcript or media."""
    response.headers["Cache-Control"] = "private, no-store"
    try:
        rows = await _feed(request).startup_opened(current_user.id, team_id)
    except ChatSyncFeedError as exc:
        raise HTTPException(status_code=_STATUS.get(exc.code, 503), detail=exc.code) from exc
    return {"chat_ids": [row["id"] for row in rows], "messages_versions": opened_message_versions(rows)}


class ChatSyncHint(BaseModel):
    scope: str = Field(max_length=80)
    revision: str = Field(pattern=r"^\d{1,19}$")


class ChatSyncHints(BaseModel):
    hints: list[ChatSyncHint] = Field(min_length=1, max_length=500)


@internal_router.post("/chat-sync/changed")
async def chat_sync_changed(body: ChatSyncHints, request: Request) -> dict[str, bool]:
    """Receive legacy hints while Directus owns chat notification delivery."""
    if uses_rust_sync_hints():
        return {"accepted": False}
    return await _publish_chat_hints(body, request)


@rust_hint_router.post("/chat-sync/changed/rust")
async def chat_sync_changed_rust(body: ChatSyncHints, request: Request) -> dict[str, bool]:
    """Receive Rust hints after the listener switch."""
    if not uses_rust_sync_hints():
        return {"accepted": False}
    return await _publish_chat_hints(body, request)


async def _publish_chat_hints(body: ChatSyncHints, request: Request) -> dict[str, bool]:
    if any(not _HINT_SCOPE.fullmatch(hint.scope) for hint in body.hints):
        raise HTTPException(status_code=400, detail="invalid_chat_sync_scope")
    try:
        await _feed(request).publish_hints([{"scope": h.scope, "revision": int(h.revision)} for h in body.hints])
    except ChatSyncFeedError as exc:
        raise HTTPException(status_code=503, detail="chat_sync_hint_deferred") from exc
    return {"accepted": True}
