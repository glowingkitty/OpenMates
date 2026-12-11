"""Inline Project context carried by `chat_turn_admit` (capability chat_turn_admit_inline_context_v1).

Each inline phase goes through the same live team check and the same
`receive_client_context` validation as a separate `chat_turn_context_ready` frame.
"""
from __future__ import annotations

import logging
from typing import Any

from backend.core.api.app.services.client_context_continuation import receive_client_context

logger = logging.getLogger(__name__)

INLINE_PHASES = ("routing", "details")


def inline_context_is_valid(value: Any) -> bool:
    """True for an object whose keys are only routing/details, each an object."""
    return (isinstance(value, dict) and not set(value) - set(INLINE_PHASES)
            and all(isinstance(item, dict) for item in value.values()))


async def store_context_phase(
    *, cache_service: Any, directus_service: Any, encryption_service: Any,
    user_id: str, device_fingerprint_hash: str, chat_id: str, turn_id: str,
    message_id: str, request_id: str, team_id: str | None, phase: str, context: dict,
) -> str:
    """Store one phase and return the ack status (`rejected` on any failure)."""
    try:
        # The live membership check supplements the exact admission binding;
        # neither the payload nor cached metadata can grant Team authority.
        if team_id:
            await directus_service.team.require_team_role(
                team_id, user_id, {"owner", "admin", "member", "viewer"})
        return await receive_client_context(
            cache_service=cache_service, encryption_service=encryption_service,
            user_id=user_id, device_fingerprint_hash=device_fingerprint_hash,
            chat_id=chat_id, turn_id=turn_id, message_id=message_id,
            request_id=request_id, team_id=team_id, phase=phase, context=context,
        )
    except Exception:
        # Deliberate catch-all mirroring handle_client_context_ready: no private
        # payload or error detail is reflected or logged, and the socket stays open.
        return "rejected"


async def store_inline_context(
    *, manager: Any, cache_service: Any, directus_service: Any, encryption_service: Any,
    user_id: str, device_fingerprint_hash: str, chat_id: str, turn_id: str,
    message_id: str, request_id: str, team_id: str | None,
    inline: dict[str, Any], focus_confirmed: bool, bound: bool,
) -> None:
    """Store inline phases (routing first) and ack each like a separate frame."""
    contexts: dict[str, dict] = {}
    if bound:
        if "routing" in inline:
            contexts["routing"] = inline["routing"]
        elif focus_confirmed:
            contexts["routing"] = {}
        if "details" in inline and ("routing" in contexts):
            contexts["details"] = inline["details"]
    phases = INLINE_PHASES
    for phase in phases:
        if phase in contexts:
            status = await store_context_phase(
                cache_service=cache_service, directus_service=directus_service,
                encryption_service=encryption_service, user_id=user_id,
                device_fingerprint_hash=device_fingerprint_hash, chat_id=chat_id,
                turn_id=turn_id, message_id=message_id, request_id=request_id,
                team_id=team_id, phase=phase, context=contexts[phase],
            )
        else:
            status = "not_applied"
        await manager.send_personal_message(
            {"type": "chat_turn_context_ack", "payload": {
                "chat_id": chat_id, "turn_id": turn_id, "message_id": message_id,
                "request_id": request_id, "phase": phase, "status": status}},
            user_id, device_fingerprint_hash,
        )
    logger.info("Inline context stage=stored phases=%s", ",".join(contexts) or "none")
