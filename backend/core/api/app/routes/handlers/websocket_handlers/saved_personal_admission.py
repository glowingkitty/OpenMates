"""Atomic admission of an ordinary turn in a saved Personal chat.

The chat-recovery transaction ``admit_saved_personal`` runs the preflight
prepare and the HELD-outbox enqueue of ``enqueue_inference`` together, so the
turn needs one durable round trip instead of two. The receive path then uses
that enqueue result in place of its own enqueue call, but only for the exact
admitted turn and only when its request has the admitted commitment, the same
check ``enqueue_inference`` applies. Every other turn shape, and any turn the
transaction does not admit atomically, keeps the established two-step path.
"""

from __future__ import annotations

import hmac
from typing import Any

from backend.core.api.app.services.chat_recovery_service import ChatRecoveryProtocolError

# Shapes whose ordering or transport the two-step path handles (embeds stored
# before enqueue, queued follow-ups, forks, Team AI, explicit Project activation).
# A Personal turn's client history is kept: the receive path does not rewrite it
# before the enqueue, and the commitment covers it like every other request field.
_EXCLUDED_REQUEST_KEYS = (
    "embeds", "encrypted_embeds", "attachments", "is_fork",
    "queue_mode", "queue_revision", "queued_message_id", "accepted_plan_context",
    "explicit_project_activation", "team_ai_invocation",
)
_EXCLUDED_MESSAGE_KEYS = (
    "embeds", "encrypted_embeds", "attachments", "queue_mode", "queue_revision",
)


def saved_personal_admission_exclusions(
    payload: dict[str, Any], request: Any, *, queued_after_task_id: str | None,
) -> list[str]:
    """Names of the conditions that keep a turn off the one-transaction path (field names only)."""
    if not isinstance(request, dict):
        return ["request"]
    message = request.get("message")
    reasons = [name for name, excluded in (
        ("team", payload.get("team_id") is not None or request.get("team_id") is not None),
        ("expected_messages_v", not (type(payload.get("expected_messages_v")) is int
                                     and payload["expected_messages_v"] > 0)),
        ("encrypted_chat_metadata", payload.get("encrypted_chat_metadata") is not None),
        ("queued_after_task", bool(queued_after_task_id)),
        ("is_incognito", bool(request.get("is_incognito"))),
        ("message", not isinstance(message, dict) or message.get("role") != "user"
         or message.get("chat_id") not in (None, payload.get("chat_id"))),
    ) if excluded]
    reasons += [key for key in _EXCLUDED_REQUEST_KEYS if payload.get(key) or request.get(key)]
    if isinstance(message, dict):
        reasons += ["message." + key for key in _EXCLUDED_MESSAGE_KEYS if message.get(key)]
    return reasons


def saved_personal_admission_eligible(
    payload: dict[str, Any], request: Any, *, queued_after_task_id: str | None,
) -> bool:
    """True for an ordinary user turn in an existing Personal chat."""
    return not saved_personal_admission_exclusions(payload, request, queued_after_task_id=queued_after_task_id)


def saved_personal_enqueue_result(
    hint: Any, payload: dict[str, Any], message: dict[str, Any], *,
    chat_id: str, is_team_chat: bool, is_incognito: bool, commitment: str,
) -> dict[str, Any] | None:
    """The atomic admission's enqueue result for this exact turn, or None to enqueue as before.

    Raises ``preflight_mismatch`` when the request differs from the admitted
    commitment, exactly as ``enqueue_inference`` refuses it.
    """
    if not isinstance(hint, dict) or is_team_chat or is_incognito:
        return None
    if any(hint.get(key) != payload.get(key) for key in ("chat_id", "turn_id", "preflight_id")):
        return None
    if hint.get("chat_id") != chat_id or hint.get("message_id") != message.get("message_id"):
        return None
    if any(payload.get(key) for key in ("embeds", "encrypted_embeds", "is_fork")):
        return None
    result = hint.get("enqueue_result")
    if (not isinstance(result, dict) or result.get("preflight_id") != payload.get("preflight_id")
            or result.get("state") != "ENQUEUED"):
        return None
    admitted = hint.get("commitment")
    if not isinstance(admitted, str) or not hmac.compare_digest(admitted, commitment):
        raise ChatRecoveryProtocolError(409, "preflight_mismatch")
    return result
