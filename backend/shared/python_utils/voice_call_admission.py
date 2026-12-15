"""Call authority at canonical chat admission and paid inference boundaries.

The registry contains identities only. Partial speech is never issued there.
Ciphertext synchronization uses require_active_call directly and retains its
finalizing grace; a new paid request requires the stricter active state here.
"""
from __future__ import annotations

from dataclasses import dataclass
import re
from typing import Any, Mapping
from uuid import UUID, uuid5

from backend.shared.python_utils.voice_call_registry import VoiceCallBinding, require_active_call

_CALL_ID = re.compile(r"^[a-f0-9]{32}$")


@dataclass(frozen=True)
class VoiceCallDelivery:
    voice_mode: bool = False
    voice_call_id: str | None = None
    voice_turn_id: str | None = None
    state_cues: bool = False
    warm_speech: bool = False

    def speech_task_id(self) -> str | None:
        if not self.warm_speech or self.voice_turn_id is None:
            return None
        return call_speech_task_id(self.voice_turn_id)


def call_speech_task_id(voice_turn_id: str) -> str:
    """Keep transient audio and durable enqueue on one server-issued UUID."""
    return str(uuid5(UUID(voice_turn_id), "openmates-voice-inference"))


def _value(request: Any, key: str, default: Any = None) -> Any:
    return request.get(key, default) if isinstance(request, Mapping) else getattr(request, key, default)


def _identity(call_id: Any, turn_id: Any, message_id: Any) -> None:
    if (not isinstance(call_id, str) or not _CALL_ID.fullmatch(call_id)
            or not isinstance(turn_id, str) or not turn_id or len(turn_id) > 128
            or turn_id != message_id):
        raise ValueError("Voice turn is not bound to this authenticated call")


async def admit_voice_call_turn(
    cache: Any, *, message: Mapping[str, Any], websocket_scope: Mapping[str, Any],
    user_id: str, chat_id: str, message_id: str,
) -> VoiceCallDelivery:
    """Bind a completed canonical WS turn to the authenticated call session."""
    if message.get("voice_mode") is not True:
        return VoiceCallDelivery()
    session_id = websocket_scope.get("voice_call_session_id")
    call_id, turn_id = message.get("voice_call_id"), message.get("voice_turn_id")
    _identity(call_id, turn_id, message_id)
    if not isinstance(session_id, str) or not session_id:
        raise ValueError("Voice turn is not bound to this authenticated call")
    binding = await require_active_call(
        cache, user_id=user_id, session_id=session_id, chat_id=chat_id,
        call_id=call_id, message_id=message_id, role="user",
    )
    if binding.state != "active":
        raise ValueError("Voice call has ended")
    return VoiceCallDelivery(True, call_id, turn_id, binding.state_cues, binding.spoken and binding.warm_speech)


def _require_voice_scope(request: Any) -> None:
    """Structural call checks that never depend on whether the call is still live."""
    if any(_value(request, key) for key in ("is_external", "is_anonymous", "is_incognito", "team_id")):
        raise ValueError("Voice calls require a personal first-party chat")
    _identity(*(_value(request, key) for key in ("voice_call_id", "voice_turn_id", "message_id")))


_TEXT_DELIVERY = {
    "voice_mode": False, "auto_speak_response": False, "voice_call_id": None,
    "voice_turn_id": None, "voice_heard_boundary": None, "assistant_speech_lazy_dispatch": False,
}


def _deliver_as_text(request: Any) -> None:
    """Turn an admitted call turn into an ordinary text turn of the same chat."""
    for key, value in _TEXT_DELIVERY.items():
        if isinstance(request, dict):
            request[key] = value
        else:
            setattr(request, key, value)


async def voice_dispatch_or_text(cache: Any, request: Any) -> VoiceCallBinding | None:
    """Recheck a call turn before paid work; after hang-up it continues as text.

    Ending a call never interrupts work in progress (feature.video-call): a turn
    admitted while the call was live keeps running and its answer is shown as
    text; only the speech stops. Scope and identity errors still raise, so this
    never admits a turn the call did not bind. Returns the live binding, or
    None when the turn is (now) a text turn.
    """
    if _value(request, "voice_mode") is not True:
        return None
    _require_voice_scope(request)
    try:
        return await require_active_voice_dispatch(cache, request)
    except ValueError:
        if not await _call_ended_for(cache, request):
            raise
        _deliver_as_text(request)
        return None


async def _call_ended_for(cache: Any, request: Any) -> bool:
    """True only when this turn's own call is gone or no longer live.

    A registry entry bound to another owner or chat, or a turn the call never
    issued, is a binding error and must keep failing. An entry that expired
    entirely carries nothing to compare; WS admission already bound the turn
    to its owner and chat, so it continues as that owner's text turn.
    """
    client = await cache.client
    if client is None:
        raise RuntimeError("Voice call authority unavailable")
    key = f"voice:call:{_value(request, 'voice_call_id')}"
    owner, chat = (v.decode() if isinstance(v, bytes) else v for v in await client.hmget(key, "user", "chat"))
    if owner is None and chat is None:
        return True
    if owner != _value(request, "user_id") or chat != _value(request, "chat_id"):
        return False
    role = await client.hget(f"{key}:messages", _value(request, "message_id"))
    return (role.decode() if isinstance(role, bytes) else role) == "user"


async def require_active_voice_dispatch(cache: Any, request: Any) -> VoiceCallBinding | None:
    """Recheck trusted ordinary-request identities immediately before paid work.

    WS admission already checked the exact authenticated session. A queued
    worker reloads that registry session instead of adding its ID to payloads.
    Ownership, chat, issued role, and lifecycle are checked again atomically by
    require_active_call. This does not select any model or provider.
    """
    if _value(request, "voice_mode") is not True:
        return
    _require_voice_scope(request)
    call_id, message_id = _value(request, "voice_call_id"), _value(request, "message_id")
    client = await cache.client
    if client is None:
        raise RuntimeError("Voice call authority unavailable")
    session_id = await client.hget(f"voice:call:{call_id}", "session")
    if isinstance(session_id, bytes):
        session_id = session_id.decode()
    if not isinstance(session_id, str) or not session_id:
        raise ValueError("Voice call has ended")
    binding = await require_active_call(
        cache, user_id=_value(request, "user_id"), session_id=session_id,
        chat_id=_value(request, "chat_id"), call_id=call_id, message_id=message_id, role="user",
    )
    if binding.state != "active":
        raise ValueError("Voice call has ended")
    return binding


def queued_voice_delivery(members: list[dict[str, Any]]) -> dict[str, Any]:
    """Retain the first queued request's delivery mode when legacy batching it.

    Every voice member is separately checked before dispatch; mixed batches do
    not acquire call delivery merely from a later member's client metadata.
    """
    first = members[0]
    voice = first.get("voice_mode") is True
    return {"voice_mode": voice,
            "voice_call_id": first.get("voice_call_id") if voice else None,
            "voice_turn_id": first.get("voice_turn_id") if voice else None,
            "voice_heard_boundary": first.get("voice_heard_boundary") if voice else None,
            "auto_speak_response": voice or first.get("auto_speak_response") is True,
            "assistant_speech_lazy_dispatch": False if voice else first.get("assistant_speech_lazy_dispatch") is True}


def paused_voice_delivery(request: Any) -> dict[str, Any]:
    """Delivery mode of a turn that pauses for a permission, kept for its continuation.

    The continuation is a new task built from the pending context. Without these
    identities it would answer a call turn as a silent text turn.
    """
    boundary = _value(request, "voice_heard_boundary")
    if hasattr(boundary, "model_dump"):
        boundary = boundary.model_dump(mode="json")
    return {
        "auto_speak_response": _value(request, "auto_speak_response") is True,
        "voice_mode": _value(request, "voice_mode") is True,
        "voice_call_id": _value(request, "voice_call_id"),
        "voice_turn_id": _value(request, "voice_turn_id"),
        "voice_heard_boundary": boundary,
        "assistant_speech_lazy_dispatch": _value(request, "assistant_speech_lazy_dispatch") is True,
        "assistant_response_source_revision": _value(request, "assistant_response_source_revision") or 1,
    }


async def resumed_voice_delivery(
    cache: Any, pending_context: Mapping[str, Any], *, user_id: str, chat_id: str,
) -> dict[str, Any]:
    """Delivery mode for the continuation of a paused turn.

    A permission can be answered long after the call ended. Then the turn
    continues as an ordinary text turn instead of failing its call recheck.
    """
    delivery = paused_voice_delivery(pending_context)
    if not delivery["voice_mode"]:
        return delivery | {"voice_call_id": None, "voice_turn_id": None, "voice_heard_boundary": None}
    try:
        await require_active_voice_dispatch(cache, {
            **delivery, "user_id": user_id, "chat_id": chat_id,
            "message_id": pending_context.get("message_id"),
            "is_incognito": pending_context.get("is_incognito"),
        })
    except ValueError:
        return delivery | {
            "auto_speak_response": False, "voice_mode": False, "voice_call_id": None,
            "voice_turn_id": None, "voice_heard_boundary": None,
        }
    return delivery
