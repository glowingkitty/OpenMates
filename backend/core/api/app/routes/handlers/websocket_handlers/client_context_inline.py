"""Inline turn context carried by `chat_turn_admit` (capability chat_turn_admit_inline_context_v1).

Each inline phase goes through the same live team check and the same
`receive_client_context` validation as a separate `chat_turn_context_ready` frame.
"""
from __future__ import annotations

import logging
from typing import Any

from redis.exceptions import RedisError

from backend.core.api.app.services.client_context_continuation import (
    ClientContextUnavailable,
    receive_client_context,
    store_new_personal_inline_phases,
)
from backend.shared.python_utils import turn_timeline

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
    built_for_activation: str | None = None, confirmed_activation: str | None = None,
    snapshot_confirmed: bool = True, built_without_focus: bool = False,
) -> None:
    """Store inline phases (routing first) and ack each like a separate frame.

    A client that built `details` before admission from its own view of the
    chat's Project focus names that activation (`built_for_activation`); the
    details are then stored only when admission confirmed exactly that
    activation and, when the client built them from a prepared Project
    snapshot, admission confirmed that snapshot's revision
    (`snapshot_confirmed`); otherwise they are acked `not_applied` and the
    client sends a freshly built details frame for the confirmed focus.
    """
    contexts: dict[str, dict] = {}
    # An ordinary turn prepared both phases without a Project activation. If
    # admission confirms one, rebuild both from the authoritative focus.
    if bound and not (built_without_focus and focus_confirmed):
        if "routing" in inline:
            contexts["routing"] = inline["routing"]
        elif focus_confirmed:
            contexts["routing"] = {}
        details_match = built_for_activation is None or (
            focus_confirmed and confirmed_activation == built_for_activation and snapshot_confirmed)
        if "details" in inline and "routing" in contexts and details_match:
            contexts["details"] = inline["details"]
    paired_commit = False
    if built_without_focus and team_id is None and len(contexts) == 2:
        try:
            paired_commit = await store_new_personal_inline_phases(
                cache_service=cache_service, encryption_service=encryption_service,
                user_id=user_id, device_fingerprint_hash=device_fingerprint_hash,
                chat_id=chat_id, turn_id=turn_id, message_id=message_id, request_id=request_id,
                routing=contexts["routing"], details=contexts["details"],
            )
        except (ClientContextUnavailable, RedisError, ValueError, OSError):
            # The ordinary phase path handles replays, concurrent writes and rejected payloads.
            pass
    if paired_commit:
        turn_timeline.mark("api_inline_context_pair_committed", turn_id=turn_id, user_id=user_id)
    for phase in INLINE_PHASES:
        if paired_commit:
            status = "accepted"
        elif phase in contexts:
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
