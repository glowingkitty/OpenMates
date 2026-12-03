"""First-party HTTPS completion recovery for a session's own Personal turns."""

import asyncio
import hashlib
from typing import Any, Literal
from uuid import UUID, uuid4, uuid5

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from backend.core.api.app.models.user import User
from backend.core.api.app.routes.auth_routes.auth_dependencies import get_current_user
from backend.core.api.app.routes.handlers.websocket_handlers.chat_turn_preflight_handler import prepare_chat_turn
from backend.core.api.app.schemas.ai_skill_schemas import ModelRoutingRestrictions
from backend.core.api.app.services.chat_recovery_service import ChatRecoveryProtocolError, ChatRecoveryService
from backend.core.api.app.services.limiter import limiter
from backend.core.api.app.services.personal_privacy_snapshot import read_personal_privacy_snapshot
from backend.core.api.app.services.personal_send_context_snapshot import fresh_personal_project_candidates


router = APIRouter(prefix="/chats/{chat_id}/turns")
PRIVACY_RECEIPT_TTL_SECONDS = 30


class PersonalTurnText(BaseModel):
    """Bounded plaintext used by inference, separate from the durable ciphertext."""

    model_config = ConfigDict(extra="forbid")
    message_id: str = Field(min_length=1, max_length=255)
    role: Literal["user", "assistant", "system"]
    content: str = Field(min_length=1, max_length=200_000, repr=False)
    created_at: int = Field(strict=True, ge=0)
    sender_name: str | None = Field(default=None, max_length=255)


class AdmitPersonalTurn(BaseModel):
    """A signed-in Personal text turn with one encrypted user message."""

    model_config = ConfigDict(extra="forbid")
    turn_id: UUID
    privacy_receipt_id: UUID
    privacy_generation: str = Field(min_length=1, max_length=100)
    expected_messages_v: int = Field(strict=True, ge=0)
    chat_key_version: int = Field(strict=True, ge=1)
    encrypted_chat_key: str = Field(min_length=1, max_length=8_192, repr=False)
    recovery_public_key: str = Field(min_length=1, max_length=8_192)
    encrypted_content: str = Field(min_length=1, max_length=2_097_152, repr=False)
    encrypted_sender_name: str | None = Field(default=None, max_length=2_097_152, repr=False)
    encrypted_pii_mappings: str | None = Field(default=None, max_length=2_097_152, repr=False)
    encrypted_chat_metadata: dict[str, Any] | None = Field(default=None, max_length=32, repr=False)
    message: PersonalTurnText
    history: list[PersonalTurnText] = Field(default_factory=list, max_length=50, repr=False)
    model_routing_restrictions: ModelRoutingRestrictions = Field(default_factory=ModelRoutingRestrictions)

    def preflight(self, chat: str) -> dict[str, Any]:
        """Build the existing server-validated durable admission envelope."""
        message = self.message.model_dump(exclude_none=True)
        inference = {
            "chat_id": chat, "turn_id": str(self.turn_id), "message": message,
            "encrypted_chat_key": self.encrypted_chat_key, "chat_key_version": self.chat_key_version,
            "recovery_public_key": self.recovery_public_key,
            "model_routing_restrictions": self.model_routing_restrictions.model_dump(),
        }
        if self.history:
            inference["message_history"] = [row.model_dump(exclude_none=True) for row in self.history] + [message]
        payload = {
            "protocol_version": 1, "chat_id": chat, "turn_id": str(self.turn_id),
            "message_id": self.message.message_id, "chat_key_version": self.chat_key_version,
            "encrypted_chat_key": self.encrypted_chat_key, "recovery_public_key": self.recovery_public_key,
            "expected_messages_v": self.expected_messages_v, "inference_request": inference,
            "encrypted_user_message": {
                "chat_id": chat, "client_message_id": self.message.message_id, "role": "user",
                "created_at": self.message.created_at, "updated_at": self.message.created_at,
                "encrypted_content": self.encrypted_content,
            },
        }
        for field in ("encrypted_sender_name", "encrypted_pii_mappings"):
            if (value := getattr(self, field)) is not None:
                payload["encrypted_user_message"][field] = value
        if self.encrypted_chat_metadata is not None:
            payload["encrypted_chat_metadata"] = self.encrypted_chat_metadata
        return payload


class PersistPersonalCompletion(BaseModel):
    """Lease proof and client-encrypted assistant message for one saved turn."""

    model_config = ConfigDict(extra="forbid")
    lease_generation: int = Field(strict=True, ge=1)
    lease_token: str = Field(min_length=1, max_length=64)
    expected_messages_v: int = Field(strict=True, ge=0)
    encrypted_assistant_message: dict[str, Any]


def _session_connection(request: Request, user: User) -> str:
    """Get the originating connection from authenticated session metadata."""
    auth = getattr(request.state, "auth_info", None)
    connection = auth.get("connection_hash") if isinstance(auth, dict) else None
    if (
        not isinstance(connection, str) or not connection
        or auth.get("auth_source") != "session" or auth.get("user_id") != user.id
    ):
        raise HTTPException(status_code=403, detail={"error": "verified_session_required"})
    return connection


def _privacy_receipt_key(user: User, connection: str, chat_id: UUID, turn_id: UUID, receipt: UUID) -> str:
    """Keep receipts single-use per originating session, chat and turn."""
    digest = hashlib.sha256(f"{receipt}:{chat_id}:{turn_id}:{user.id}:{connection}".encode()).hexdigest()
    return f"personal-http-privacy:{digest}"


@router.post("/{turn_id}/privacy")
@limiter.limit("30/minute")
async def prepare_personal_text_turn(
    request: Request, response: Response, chat_id: UUID, turn_id: UUID,
    user: User = Depends(get_current_user),
) -> dict[str, Any]:
    """Load current encrypted Personal privacy settings and issue a one-use receipt."""
    connection = _session_connection(request, user)
    state = request.app.state
    privacy, candidates = await asyncio.gather(
        read_personal_privacy_snapshot(state.directus_service, user.id),
        fresh_personal_project_candidates(state.directus_service, user.id),
    )
    if not privacy or privacy["unchanged"]:
        raise HTTPException(status_code=503, detail={"error": "privacy_snapshot_unavailable"})
    generation = privacy["privacy_generation"]
    receipt = uuid4()
    if not await state.cache_service.set(
        _privacy_receipt_key(user, connection, chat_id, turn_id, receipt),
        {"generation": generation},
        ttl=PRIVACY_RECEIPT_TTL_SECONDS,
    ):
        raise HTTPException(status_code=503, detail={"error": "privacy_snapshot_unavailable"})
    response.headers["Cache-Control"] = "private, no-store"
    return {
        "success": True, "unchanged": False, "turn_id": str(turn_id), "receipt_id": str(receipt),
        "privacy_generation": generation, "personal_memories": privacy["personal_memories"],
        "project_candidates": candidates,
    }


async def _consume_privacy_receipt(
    request: Request, user: User, connection: str, chat_id: UUID, body: AdmitPersonalTurn,
) -> None:
    """Spend the exact receipt and recheck its durable privacy generation before any send."""
    state = request.app.state
    key = _privacy_receipt_key(user, connection, chat_id, body.turn_id, body.privacy_receipt_id)
    stored = await state.cache_service.get_and_delete(key)
    if stored != {"generation": body.privacy_generation}:
        raise HTTPException(status_code=409, detail={"error": "invalid_personal_privacy_receipt"})
    current = await read_personal_privacy_snapshot(state.directus_service, user.id, body.privacy_generation)
    if not current or not current["unchanged"] or current["privacy_generation"] != body.privacy_generation:
        raise HTTPException(status_code=409, detail={"error": "invalid_personal_privacy_receipt"})


async def _recover(
    request: Request,
    response: Response,
    user: User,
    chat_id: UUID,
    turn_id: UUID,
    job_id: UUID,
    operation: Literal["lease_job", "persist_terminal"],
    fields: dict[str, Any],
) -> dict[str, Any]:
    """Bind the transaction to the server-verified session and exact Personal turn."""
    connection = _session_connection(request, user)
    owner_hash = hashlib.sha256(user.id.encode()).hexdigest()
    data = {
        **fields,
        "protocol_version": 1,
        "job_id": str(job_id),
        "hashed_user_id": owner_hash,
        "device_hash": connection,
        "personal_chat_id": str(chat_id),
        "personal_turn_id": str(turn_id),
    }
    if operation == "persist_terminal":
        message = dict(data["encrypted_assistant_message"])
        message["hashed_user_id"] = owner_hash
        data["encrypted_assistant_message"] = message
    try:
        result = await ChatRecoveryService(request.app.state.directus_service).execute(operation, data)
    except ChatRecoveryProtocolError as error:
        status = 412 if operation == "persist_terminal" and error.code == "version_conflict" else error.status_code
        raise HTTPException(status_code=status, detail={"error": error.code}) from error
    response.headers["Cache-Control"] = "private, no-store"
    return result


@router.post("", status_code=202)
@limiter.limit("30/minute")
async def admit_personal_text_turn(
    request: Request, response: Response, chat_id: UUID, body: AdmitPersonalTurn,
    user: User = Depends(get_current_user),
) -> dict[str, Any]:
    """Commit a Personal text turn before dispatching its existing inference pipeline."""
    from backend.core.api.app.routes.handlers.websocket_handlers.message_received_handler import handle_message_received

    connection = _session_connection(request, user)
    chat = str(chat_id)
    if (
        body.message.role != "user" or not body.message.content.strip()
        or any(row.message_id == body.message.message_id for row in body.history)
    ):
        raise HTTPException(status_code=400, detail={"error": "invalid_personal_text_turn"})
    await _consume_privacy_receipt(request, user, connection, chat_id, body)
    state = request.app.state
    recovery = ChatRecoveryService(state.directus_service)
    try:
        cutover = await recovery.execute("get_cutover_state", {"protocol_version": 1})
    except ChatRecoveryProtocolError as error:
        raise HTTPException(status_code=error.status_code, detail={"error": error.code}) from error
    if cutover.get("protocol_epoch") != 1 or cutover.get("sends_paused"):
        raise HTTPException(status_code=503, detail={"error": "durable_send_unavailable"})

    payload = body.preflight(chat)
    rejection = None
    replay = None

    async def receive_preflight(frame: dict[str, Any]) -> None:
        nonlocal rejection
        if frame.get("type") == "error":
            rejection = frame["payload"]["code"]

    async def receive_finished(finished: dict[str, Any]) -> None:
        nonlocal replay
        replay = finished

    admitted = await prepare_chat_turn(
        send_response=receive_preflight, confirm_finished=receive_finished, app_state=state,
        manager=state.connection_manager, directus_service=state.directus_service, user_id=user.id,
        user_id_hash=hashlib.sha256(user.id.encode()).hexdigest(), device_fingerprint_hash=connection,
        payload=payload, stable_device_fingerprint_hash=None, user_otel_attrs=None, atomic_before_ack=None,
        allow_atomic_first_personal=False, server_queued_after_task_id=None,
    )
    reply = {"chat_id": chat, "turn_id": str(body.turn_id), "user_message_id": body.message.message_id}
    response.headers["Cache-Control"] = "private, no-store"
    if replay is not None:
        if replay.get("turn_id") != str(body.turn_id):
            raise HTTPException(status_code=409, detail={"error": "turn_identity_mismatch"})
        return {**reply, "state": "finished", "assistant_message_id": replay.get("assistant_message_id")}
    if not admitted or not admitted.get("preflight_id") or admitted.get("state") == "LEGACY":
        raise HTTPException(status_code=409 if rejection else 503,
                            detail={"error": rejection or "durable_send_unavailable"})
    if admitted["state"] in ("RUNNING", "TERMINAL", "CONSUMED"):
        # A matched durable replay already has a worker identity. ENQUEUED can
        # still have a held outbox, so it must go through the dispatch handler.
        task = admitted.get("inference_task_id")
    else:
        task = await handle_message_received(
            websocket=request, manager=state.connection_manager, cache_service=state.cache_service,
            directus_service=state.directus_service, encryption_service=state.encryption_service,
            user_id=user.id, device_fingerprint_hash=connection,
            payload={**payload["inference_request"], "protocol_version": 1, "preflight_id": admitted["preflight_id"]},
        )
    if not task:
        raise HTTPException(status_code=409, detail={"error": "turn_dispatch_not_confirmed"})
    assistant_id = UUID(task)
    return {
        **reply, "state": "processing", "assistant_message_id": str(assistant_id),
        "recovery_job_id": str(uuid5(assistant_id, "recovery-job")),
    }


@router.post("/{turn_id}/recovery/{job_id}/claim")
@limiter.limit("60/minute")
async def claim_personal_completion(
    request: Request, response: Response, chat_id: UUID, turn_id: UUID, job_id: UUID,
    user: User = Depends(get_current_user),
) -> dict[str, Any]:
    """Lease the sealed reply to the session that sent the turn."""
    return await _recover(request, response, user, chat_id, turn_id, job_id, "lease_job", {})


@router.post("/{turn_id}/recovery/{job_id}/persist")
@limiter.limit("60/minute")
async def persist_personal_completion(
    request: Request, response: Response, chat_id: UUID, turn_id: UUID, job_id: UUID,
    body: PersistPersonalCompletion, user: User = Depends(get_current_user),
) -> dict[str, Any]:
    """Persist the encrypted reply and finish its recovery lease."""
    if body.encrypted_assistant_message.get("chat_id") != str(chat_id):
        raise HTTPException(status_code=409, detail={"error": "message_identity_mismatch"})
    return await _recover(request, response, user, chat_id, turn_id, job_id, "persist_terminal", body.model_dump())
