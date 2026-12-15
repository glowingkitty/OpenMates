"""First-party account key enrollment and client-encrypted Team direct chats.

The server stores public keys and opaque client-encrypted private backups.
Direct chats contain exactly two active Team participants and separate key
envelopes; each response exposes only the requesting participant's envelope.
The route never receives or decrypts raw chat or account private keys.
"""

import logging
import re
import time
from contextlib import asynccontextmanager
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, model_validator

from backend.core.api.app.models.user import User
from backend.core.api.app.routes.auth_routes.auth_dependencies import get_current_user_or_api_key
from backend.core.api.app.services.direct_chat_access import require_direct_chat_access
from backend.core.api.app.services.direct_chat_key_service import (
    KeyConflictError, KeyRequiredError, KeyStoreError, get_account_key, get_account_key_by_hash,
    own_projection, public_projection, register_account_key, register_pq_key,
)
from backend.core.api.app.services import pq_envelope_service as pq
from backend.core.api.app.services.directus.team_methods import TeamPermissionError, hash_id
from backend.core.api.app.services.feature_availability_guards import ensure_teams_enabled
from backend.core.api.app.services.limiter import limiter

router = APIRouter(prefix="/v1", tags=["Team direct chats"], dependencies=[Depends(ensure_teams_enabled)])
logger = logging.getLogger(__name__)
HASH_RE = re.compile(r"^[0-9a-f]{64}$")
TEAM_ROLES = {"owner", "admin", "member", "viewer"}


class AccountChatKeyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    key_id: str = Field(pattern=r"^[0-9a-f]{64}$")
    public_key: str = Field(min_length=43, max_length=43)
    encrypted_private_key: str = Field(min_length=1, max_length=8192)
    algorithm: str = Field(pattern=r"^x25519-xsalsa20poly1305$")
    version: int = Field(ge=1, le=1)


class PqAccountKeyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    pq_key_id: str = Field(pattern=r"^[0-9a-f]{64}$")
    pq_public_key: str = Field(min_length=1622, max_length=1622)
    pq_encrypted_seed: str = Field(min_length=1, max_length=8192)
    pq_algorithm: str = Field(pattern=r"^xwing-d11$")


class ParticipantKeyEnvelope(BaseModel):
    """v1 pair always; the v2 pair (OMDM2) optional, both-or-neither. v1 may be null only with v2."""
    model_config = ConfigDict(extra="forbid")
    key_id: str = Field(pattern=r"^[0-9a-f]{64}$")
    encrypted_chat_key: str | None = Field(default=None, min_length=22, max_length=2048,
                                           pattern=r"^OMDM1\.[A-Za-z0-9_-]{16,}$")
    pq_key_id: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")
    encrypted_chat_key_v2: str | None = Field(default=None, max_length=4096,
                                              pattern=r"^OMDM2\.[A-Za-z0-9_-]{16,}$")

    @model_validator(mode="after")
    def _v2_pair(self) -> "ParticipantKeyEnvelope":
        if (self.pq_key_id is None) != (self.encrypted_chat_key_v2 is None):
            raise ValueError("pq_key_id and encrypted_chat_key_v2 are required together")
        if self.encrypted_chat_key is None and self.encrypted_chat_key_v2 is None:
            raise ValueError("an envelope needs a v1 or a v2 copy")
        return self

    def stored(self) -> dict[str, Any]:
        data: dict[str, Any] = {"key_id": self.key_id}
        if self.encrypted_chat_key is not None:
            data["encrypted_chat_key"] = self.encrypted_chat_key
        if self.encrypted_chat_key_v2 is not None:
            data.update(pq_key_id=self.pq_key_id, encrypted_chat_key_v2=self.encrypted_chat_key_v2)
        return data


class EnvelopeV2Request(BaseModel):
    model_config = ConfigDict(extra="forbid")
    pq_key_id: str = Field(pattern=r"^[0-9a-f]{64}$")
    encrypted_chat_key_v2: str = Field(max_length=4096, pattern=r"^OMDM2\.[A-Za-z0-9_-]{16,}$")


class ConfirmV2Request(BaseModel):
    model_config = ConfigDict(extra="forbid")
    pq_key_id: str = Field(pattern=r"^[0-9a-f]{64}$")


class DirectChatCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    chat_id: UUID
    recipient_user_hash: str = Field(pattern=r"^[0-9a-f]{64}$")
    participant_key_envelopes: dict[str, ParticipantKeyEnvelope] = Field(min_length=2, max_length=2)
    encrypted_title: str | None = Field(default=None, min_length=1, max_length=4096)


async def _first_party_user(request: Request, response: Response) -> User:
    user = await get_current_user_or_api_key(
        request=request, response=response,
        directus_service=request.app.state.directus_service,
        cache_service=request.app.state.cache_service,
        refresh_token=request.cookies.get("auth_refresh_token"),
    )
    auth = getattr(request.state, "auth_info", {}) or {}
    if auth.get("auth_source") != "session" and not (
        auth.get("auth_source") == "api_key" and auth.get("device_hash")
    ):
        raise HTTPException(status_code=403, detail="FIRST_PARTY_DEVICE_REQUIRED")
    return user


async def _tracked_user(request: Request, response: Response, user: User = Depends(_first_party_user)) -> User:
    """First-party user plus legacy-reader tracking (a session without `pq-envelopes-v2`)."""
    await pq.note_session(request.app.state.directus_service, request.app.state.cache_service,
                          request, hash_id(user.id))
    return user


# API classification: first-party client surface only (session or device-bound
# auth). Encryption boundary: the server stores opaque public keys and
# client-sealed envelopes and never opens them.
@router.get("/account/chat-encryption-key")
@limiter.limit("60/minute")
async def get_own_chat_encryption_key(request: Request, response: Response,
                                      user: User = Depends(_tracked_user)) -> dict[str, Any]:
    directus = request.app.state.directus_service
    row = await get_account_key(directus, user.id)
    return {"key": own_projection(row) if row else None,
            "legacy_reader_active": await pq.legacy_reader_active(
                directus, request.app.state.cache_service, hash_id(user.id))}


@router.put("/account/chat-encryption-key")
@limiter.limit("10/minute")
async def put_own_chat_encryption_key(body: AccountChatKeyRequest, request: Request, response: Response,
                                      user: User = Depends(_tracked_user)) -> dict[str, Any]:
    try:
        key = await register_account_key(
            request.app.state.directus_service, user.id,
            key_id=body.key_id, public_key=body.public_key,
            encrypted_private_key=body.encrypted_private_key,
        )
        return {"key": key}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except KeyConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except KeyStoreError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


# API classification: first-party client surface only; stores the opaque
# X-Wing identity (public key, seed wrapped under the account master key).
@router.put("/account/chat-encryption-key/pq")
@limiter.limit("10/minute")
async def put_own_pq_chat_encryption_key(body: PqAccountKeyRequest, request: Request, response: Response,
                                         user: User = Depends(_tracked_user)) -> dict[str, Any]:
    try:
        return {"key": await register_pq_key(request.app.state.directus_service, user.id,
                                             **body.model_dump())}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except KeyRequiredError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except KeyConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except KeyStoreError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


async def _require_member(directus: Any, team_id: str, user_id: str) -> None:
    try:
        await directus.team.require_team_role(team_id, user_id, TEAM_ROLES)
    except TeamPermissionError as exc:
        raise HTTPException(status_code=403, detail="TEAM_PERMISSION_DENIED") from exc


async def _recipient_membership(directus: Any, team_id: str, member_hash: str) -> dict[str, Any]:
    if not HASH_RE.fullmatch(member_hash):
        raise HTTPException(status_code=404, detail="TEAM_MEMBER_NOT_FOUND")
    rows = await directus.get_items(
        "team_memberships",
        params={"filter[hashed_team_id][_eq]": hash_id(team_id),
                "filter[hashed_user_id][_eq]": member_hash,
                "filter[status][_eq]": "active", "fields": "user_id,hashed_user_id", "limit": 1},
        no_cache=True, admin_required=True,
    )
    if not isinstance(rows, list):
        raise HTTPException(status_code=503, detail="TEAM_MEMBERSHIP_UNAVAILABLE")
    if not rows:
        raise HTTPException(status_code=404, detail="TEAM_MEMBER_NOT_FOUND")
    return rows[0]


async def _recipient_user_id(directus: Any, team_id: str, member: dict[str, Any]) -> str | None:
    member_hash = member["hashed_user_id"]
    user_id = member.get("user_id")
    if isinstance(user_id, str) and hash_id(user_id) == member_hash:
        return user_id
    user_id = await directus.get_user_id_from_hashed_user_id(member_hash)
    if isinstance(user_id, str) and hash_id(user_id) == member_hash:
        return user_id
    # Legacy password-only memberships can lack user_id. Reuse the bounded
    # identity resolution already used by Team notification fanout.
    from backend.core.api.app.services.team_chat_notification_service import active_team_recipient_ids
    for user_id in await active_team_recipient_ids(directus, team_id, "", exclude_sender=False):
        if hash_id(user_id) == member_hash:
            return user_id
    return None


@router.get("/teams/{team_id}/members/{member_hash}/chat-encryption-key")
@limiter.limit("60/minute")
async def get_member_chat_encryption_key(team_id: str, member_hash: str, request: Request,
                                         response: Response, user: User = Depends(_tracked_user)) -> dict[str, str]:
    directus = request.app.state.directus_service
    await _require_member(directus, team_id, user.id)
    await _recipient_membership(directus, team_id, member_hash)
    key = await get_account_key_by_hash(directus, member_hash)
    if not key:
        raise HTTPException(status_code=404, detail="CHAT_ENCRYPTION_KEY_PENDING")
    return public_projection(key)


async def _chat_by_id(directus: Any, chat_id: str) -> dict[str, Any] | None:
    rows = await directus.get_items("chats", params={"filter[id][_eq]": chat_id, "limit": 1},
                                   no_cache=True, admin_required=True)
    if not isinstance(rows, list):
        raise HTTPException(status_code=503, detail="DIRECT_CHAT_UNAVAILABLE")
    return rows[0] if rows else None


def _check_pq_envelope(envelope: dict[str, Any], account_key: dict[str, Any]) -> None:
    """v2 copy must match the account's registered X-Wing key; v1-only is refused after the cut-over."""
    registered = account_key.get("pq_key_id")
    if envelope.get("encrypted_chat_key_v2"):
        if envelope["pq_key_id"] != registered:
            raise HTTPException(status_code=409, detail="CHAT_ENCRYPTION_KEY_CHANGED")
    elif registered and pq.cutoff_passed():
        raise HTTPException(status_code=409, detail=pq.PQ_ENVELOPE_REQUIRED)


def _covers(stored: dict[str, Any], candidate: dict[str, Any]) -> bool:
    """A creation retry matches even after a later v2 upgrade or confirmed v1 retirement."""
    if stored["key_id"] != candidate["key_id"]:
        return False
    if stored.get("encrypted_chat_key") not in (None, candidate.get("encrypted_chat_key")):
        return False
    if candidate.get("encrypted_chat_key_v2"):
        return (stored.get("encrypted_chat_key_v2") == candidate["encrypted_chat_key_v2"]
                and stored.get("pq_key_id") == candidate["pq_key_id"])
    return True


def _same_creation(row: dict[str, Any], candidate: dict[str, Any]) -> bool:
    from backend.core.api.app.services.direct_chat_access import validate_direct_chat_metadata
    try:
        members, envelopes = validate_direct_chat_metadata(row)
    except ValueError:
        return False
    return (row.get("hashed_team_id") == candidate["hashed_team_id"]
            and set(members) == set(candidate["participant_user_hashes"])
            and all(_covers(envelopes[h], candidate["participant_key_envelopes"][h]) for h in envelopes)
            and row.get("encrypted_title") == candidate.get("encrypted_title"))


@router.post("/teams/{team_id}/direct-chats")
@limiter.limit("20/minute")
async def create_direct_chat(team_id: str, body: DirectChatCreateRequest, request: Request,
                             response: Response, user: User = Depends(_tracked_user)) -> dict[str, Any]:
    directus = request.app.state.directus_service
    await _require_member(directus, team_id, user.id)
    own_hash = hash_id(user.id)
    recipient_hash = body.recipient_user_hash
    if recipient_hash == own_hash:
        raise HTTPException(status_code=400, detail="DIRECT_CHAT_REQUIRES_TWO_MEMBERS")
    envelopes = {member_hash: item.stored() for member_hash, item in body.participant_key_envelopes.items()}
    if set(envelopes) != {own_hash, recipient_hash}:
        raise HTTPException(status_code=400, detail="DIRECT_CHAT_ENVELOPES_INVALID")
    recipient = await _recipient_membership(directus, team_id, recipient_hash)
    recipient_id = await _recipient_user_id(directus, team_id, recipient)
    if not recipient_id:
        raise HTTPException(status_code=409, detail="TEAM_MEMBER_IDENTITY_PENDING")
    own_key = await get_account_key(directus, user.id)
    recipient_key = await get_account_key_by_hash(directus, recipient_hash)
    if not own_key or not recipient_key:
        raise HTTPException(status_code=409, detail="CHAT_ENCRYPTION_KEY_PENDING")
    if envelopes[own_hash]["key_id"] != own_key["key_id"] or envelopes[recipient_hash]["key_id"] != recipient_key["key_id"]:
        raise HTTPException(status_code=409, detail="CHAT_ENCRYPTION_KEY_CHANGED")
    for member_hash, account_key in ((own_hash, own_key), (recipient_hash, recipient_key)):
        _check_pq_envelope(envelopes[member_hash], account_key)
    chat_id = str(body.chat_id)
    candidate = {
        "id": chat_id, "hashed_user_id": own_hash, "hashed_team_id": hash_id(team_id),
        "chat_visibility": "direct", "participant_user_hashes": [own_hash, recipient_hash],
        "participant_key_envelopes": envelopes, "encrypted_chat_key": None,
        "encrypted_title": body.encrypted_title, "created_at": int(time.time()),
        "updated_at": int(time.time()), "messages_v": 0, "title_v": 0, "metadata_v": 0,
        "last_edited_overall_timestamp": int(time.time()),
    }
    existing = await _chat_by_id(directus, chat_id)
    created = False
    if existing is None:
        created, _ = await directus.create_item("chats", candidate, admin_required=True,
                                                expected_unique_conflict_field="id")
        existing = await _chat_by_id(directus, chat_id)
        if not existing:
            raise HTTPException(status_code=503, detail="DIRECT_CHAT_UNAVAILABLE")
    if not _same_creation(existing, candidate):
        raise HTTPException(status_code=409, detail="DIRECT_CHAT_ID_CONFLICT")
    try:
        projected = await require_direct_chat_access(directus, existing, user.id, team_id)
    except (PermissionError, ValueError) as exc:
        raise HTTPException(status_code=403, detail="DIRECT_CHAT_ACCESS_DENIED") from exc
    projected["team_id"] = team_id
    if created:
        try:
            recipient_projected = await require_direct_chat_access(directus, existing, recipient_id, team_id)
            recipient_projected["team_id"] = team_id
            await _notify_recipient(request, recipient_id, team_id, chat_id, recipient_projected)
        except (PermissionError, ValueError) as exc:
            logger.warning("Direct chat recipient notification access check failed (%s)", type(exc).__name__)
    return {"chat": projected}


async def _notify_recipient(request: Request, recipient_id: str, team_id: str, chat_id: str,
                            recipient_chat: dict[str, Any]) -> None:
    """Best-effort content-free in-app delivery after the insert commits."""
    from backend.core.api.app.services.direct_chat_notification_service import notify_new_direct_chat
    try:
        await notify_new_direct_chat(
            request.app, recipient_id=recipient_id, team_id=team_id, chat_id=chat_id,
            recipient_chat=recipient_chat,
        )
    except Exception as exc:
        # Chat creation is committed; notification delivery is secondary.
        logger.warning("Direct chat notification dispatch failed (%s)", type(exc).__name__)


async def _participant_chat(directus: Any, chat_id: str, user_id: str) -> tuple[dict[str, Any], list[str], dict[str, Any]]:
    """Load a direct chat and verify the caller is an active participant."""
    from backend.core.api.app.services.direct_chat_access import validate_direct_chat_metadata
    chat = await _chat_by_id(directus, chat_id)
    if chat is None:
        raise HTTPException(status_code=404, detail="DIRECT_CHAT_NOT_FOUND")
    try:
        await require_direct_chat_access(directus, chat, user_id)
        members, envelopes = validate_direct_chat_metadata(chat)
    except (PermissionError, ValueError) as exc:
        raise HTTPException(status_code=403, detail="DIRECT_CHAT_ACCESS_DENIED") from exc
    return chat, members, dict(envelopes)


@asynccontextmanager
async def _envelope_lock(request: Request, chat_id: str):
    """Serialize the read-modify-write of one chat's participant envelopes, so a
    concurrent v2 upgrade and confirm by the two participants never drop each
    other's change (every write replaces the whole envelope map)."""
    client = await request.app.state.cache_service.client
    if client is None:
        raise HTTPException(status_code=503, detail="DIRECT_CHAT_UNAVAILABLE")
    async with client.lock(f"direct_chat:{chat_id}:envelopes_lock", timeout=30, blocking_timeout=10):
        yield


async def _store_envelopes(directus: Any, chat_id: str, envelopes: dict[str, Any]) -> None:
    if not await directus.update_item("chats", chat_id, {"participant_key_envelopes": envelopes},
                                      admin_required=True):
        raise HTTPException(status_code=503, detail="DIRECT_CHAT_UNAVAILABLE")


# API classification: first-party client surface only. Adds an OMDM2 copy of the
# same chat key for either participant; the server validates shape and that the
# key id is the participant's registered X-Wing key, and never opens it.
@router.put("/direct-chats/{chat_id}/key-envelopes/{participant_hash}/v2")
@limiter.limit("60/minute")
async def put_direct_chat_envelope_v2(chat_id: str, participant_hash: str, body: EnvelopeV2Request,
                                      request: Request, response: Response,
                                      user: User = Depends(_tracked_user)) -> dict[str, Any]:
    directus = request.app.state.directus_service
    async with _envelope_lock(request, chat_id):
        chat = await _upgrade_envelope(directus, chat_id, participant_hash, body, user.id)
    return {"chat": await require_direct_chat_access(directus, chat, user.id)}


async def _upgrade_envelope(directus: Any, chat_id: str, participant_hash: str,
                            body: "EnvelopeV2Request", user_id: str) -> dict[str, Any]:
    chat, members, envelopes = await _participant_chat(directus, chat_id, user_id)
    if participant_hash not in members:
        raise HTTPException(status_code=404, detail="TEAM_MEMBER_NOT_FOUND")
    if not pq.valid_omdm2(body.encrypted_chat_key_v2):
        raise HTTPException(status_code=400, detail="INVALID_ENVELOPE")
    account_key = await get_account_key_by_hash(directus, participant_hash)
    if not account_key or not account_key.get("pq_key_id") or account_key["pq_key_id"] != body.pq_key_id:
        raise HTTPException(status_code=409, detail="CHAT_ENCRYPTION_KEY_CHANGED")
    current = envelopes[participant_hash]
    if current.get("encrypted_chat_key_v2"):
        if (current["encrypted_chat_key_v2"], current["pq_key_id"]) != (body.encrypted_chat_key_v2, body.pq_key_id):
            raise HTTPException(status_code=409, detail="DIRECT_CHAT_ENVELOPE_V2_EXISTS")
    else:
        envelopes[participant_hash] = {**current, "pq_key_id": body.pq_key_id,
                                       "encrypted_chat_key_v2": body.encrypted_chat_key_v2}
        await _store_envelopes(directus, chat_id, envelopes)
        chat = {**chat, "participant_key_envelopes": envelopes}
    return chat


# API classification: first-party client surface only. The caller confirms it
# opened its v2 copy and got the same key as v1; v1 is deleted only when no
# legacy reader (session without `pq-envelopes-v2`, last 30 days) is active.
@router.post("/direct-chats/{chat_id}/key-envelopes/confirm-v2")
@limiter.limit("60/minute")
async def confirm_direct_chat_envelope_v2(chat_id: str, body: ConfirmV2Request, request: Request,
                                          response: Response, user: User = Depends(_tracked_user)) -> dict[str, Any]:
    directus = request.app.state.directus_service
    own_hash = hash_id(user.id)
    legacy = await pq.legacy_reader_active(directus, request.app.state.cache_service, own_hash)
    async with _envelope_lock(request, chat_id):
        chat, _members, envelopes = await _participant_chat(directus, chat_id, user.id)
        own = envelopes[own_hash]
        account_key = await get_account_key_by_hash(directus, own_hash)
        if (not own.get("encrypted_chat_key_v2") or own["pq_key_id"] != body.pq_key_id
                or not account_key or account_key.get("pq_key_id") != body.pq_key_id):
            raise HTTPException(status_code=409, detail=pq.PQ_ENVELOPE_REQUIRED)
        updated = {**own, "pq_confirmed": True}
        if not legacy:
            updated.pop("encrypted_chat_key", None)
        if updated != own:
            envelopes[own_hash] = updated
            await _store_envelopes(directus, chat_id, envelopes)
            chat = {**chat, "participant_key_envelopes": envelopes}
    return {"confirmed": True, "v1_retired": updated.get("encrypted_chat_key") is None,
            "legacy_reader_active": legacy,
            "chat": await require_direct_chat_access(directus, chat, user.id)}
