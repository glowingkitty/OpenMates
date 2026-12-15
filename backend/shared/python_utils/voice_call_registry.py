"""Ephemeral authority for encrypted messages issued by a live voice call.

Only identities and lifecycle state are stored in Redis. Transcript text and
audio never enter this registry. A completed call retains its issued identities
briefly so a browser can retry ciphertext synchronization after hangup.
The session identity comes from the authenticated session ledger and survives
rotation of its refresh credential.
"""

from __future__ import annotations

from dataclasses import dataclass
import time
from typing import Any


ACTIVE_TTL_SECONDS = 90
FINALIZATION_GRACE_SECONDS = 300


@dataclass(frozen=True)
class VoiceCallBinding:
    state: str
    grace_expires_at: int | None
    state_cues: bool = False
    spoken: bool = False
    warm_speech: bool = False


def _keys(call_id: str) -> tuple[str, str]:
    if len(call_id) != 32 or any(c not in "0123456789abcdef" for c in call_id):
        raise ValueError("Invalid call identity")
    key = f"voice:call:{call_id}"
    return key, f"{key}:messages"


async def _client(cache: Any) -> Any:
    client = await cache.client
    if client is None:
        raise RuntimeError("Voice call authority unavailable")
    return client


async def register_active_call(
    cache: Any, *, user_id: str, session_id: str, chat_id: str, call_id: str,
    ttl_seconds: int = ACTIVE_TTL_SECONDS,
    instant_feedback: bool = False, state_cues: bool = False,
    playback_on_call_socket: bool = False,
) -> None:
    key, _ = _keys(call_id)
    if not all(isinstance(value, str) and value for value in (user_id, session_id, chat_id)):
        raise ValueError("Invalid call binding")
    client = await _client(cache)
    created = await client.eval(
        "if redis.call('EXISTS', KEYS[1]) ~= 0 then return 0 end "
        "redis.call('HSET', KEYS[1], 'user', ARGV[1], 'session', ARGV[2], 'chat', ARGV[3], 'state', 'active', 'instant_feedback', ARGV[5], 'state_cues', ARGV[6], 'playback_on_call_socket', ARGV[7]) "
        "redis.call('EXPIRE', KEYS[1], ARGV[4]) return 1",
        1, key, user_id, session_id, chat_id, ttl_seconds, int(instant_feedback or state_cues), int(state_cues),
        int(playback_on_call_socket),
    )
    if created != 1:
        raise RuntimeError("Call identity already exists")


async def renew_active_call(
    cache: Any, *, user_id: str, session_id: str, chat_id: str, call_id: str,
    ttl_seconds: int = ACTIVE_TTL_SECONDS,
) -> None:
    key, messages_key = _keys(call_id)
    client = await _client(cache)
    renewed = await client.eval(
        "if redis.call('HGET', KEYS[1], 'user') ~= ARGV[1] or "
        "redis.call('HGET', KEYS[1], 'session') ~= ARGV[2] or "
        "redis.call('HGET', KEYS[1], 'chat') ~= ARGV[3] or "
        "redis.call('HGET', KEYS[1], 'state') ~= 'active' then return 0 end "
        "redis.call('EXPIRE', KEYS[1], ARGV[4]) "
        "if redis.call('EXISTS', KEYS[2]) == 1 then redis.call('EXPIRE', KEYS[2], ARGV[4]) end return 1",
        2, key, messages_key, user_id, session_id, chat_id, ttl_seconds,
    )
    if renewed != 1:
        raise RuntimeError("Voice call authority lost")


async def issue_message_id(
    cache: Any, *, user_id: str, session_id: str, chat_id: str, call_id: str,
    message_id: str, role: str,
    spoken: bool = False,
) -> None:
    key, messages_key = _keys(call_id)
    if role not in ("user", "assistant") or not isinstance(message_id, str) or not (1 <= len(message_id) <= 128):
        raise ValueError("Invalid call message identity")
    client = await _client(cache)
    issued = await client.eval(
        "if redis.call('HGET', KEYS[1], 'user') ~= ARGV[1] or "
        "redis.call('HGET', KEYS[1], 'session') ~= ARGV[2] or "
        "redis.call('HGET', KEYS[1], 'chat') ~= ARGV[3] or "
        "redis.call('HGET', KEYS[1], 'state') ~= 'active' then return 0 end "
        "local previous = redis.call('HGET', KEYS[2], ARGV[4]) "
        "if previous and previous ~= ARGV[5] then return -1 end "
        "redis.call('HSET', KEYS[2], ARGV[4], ARGV[5]) "
        "if ARGV[6] == '1' then redis.call('HSET', KEYS[2], 'spoken:' .. ARGV[4], '1') end "
        "redis.call('EXPIRE', KEYS[2], redis.call('TTL', KEYS[1])) return 1",
        2, key, messages_key, user_id, session_id, chat_id, message_id, role, int(spoken and role == "user"),
    )
    if issued != 1:
        raise ValueError("Call message not authorized")


async def require_active_call(
    cache: Any, *, user_id: str, session_id: str, chat_id: str, call_id: str,
    message_id: str, role: str, legacy_session_hash: str | None = None,
) -> VoiceCallBinding:
    key, messages_key = _keys(call_id)
    client = await _client(cache)
    values = await client.hmget(key, "user", "session", "chat", "state", "grace_expires_at", "state_cues", "warm_speech")
    decoded = [value.decode() if isinstance(value, bytes) else value for value in values]
    owner, bound_session, bound_chat, state, expires_at, state_cues, warm_speech = decoded
    session_matches = bound_session == session_id or (
        bool(legacy_session_hash) and bound_session == legacy_session_hash
    )
    if owner != user_id or not session_matches or bound_chat != chat_id or state not in ("active", "finalizing"):
        raise ValueError("Call message not authorized")
    if role == "user":
        issued_role, spoken = await client.hmget(messages_key, message_id, f"spoken:{message_id}")
    else:
        issued_role = await client.hget(messages_key, message_id)
        spoken = None
    if isinstance(issued_role, bytes):
        issued_role = issued_role.decode()
    if issued_role != role:
        raise ValueError("Call message not authorized")
    expiry = int(expires_at) if expires_at else None
    if state == "finalizing" and (expiry is None or expiry <= int(time.time())):
        raise ValueError("Call message not authorized")
    return VoiceCallBinding(state=state, grace_expires_at=expiry, state_cues=state_cues == "1",
                            spoken=spoken in (b"1", "1"), warm_speech=state == "active" and warm_speech == "1")


async def claim_live_playback(
    cache: Any, *, user_id: str, chat_id: str, call_id: str, message_id: str, track_id: str,
) -> bool:
    """Reserve one track for the lifetime of the authenticated call, without storing audio."""
    key, messages_key = _keys(call_id)
    if len(track_id) != 64 or any(char not in "0123456789abcdef" for char in track_id):
        raise ValueError("Invalid live playback identity")
    client = await _client(cache)
    claimed = await client.eval(
        "if redis.call('HGET', KEYS[1], 'user') ~= ARGV[1] or "
        "redis.call('HGET', KEYS[1], 'chat') ~= ARGV[2] or "
        "redis.call('HGET', KEYS[1], 'state') ~= 'active' or "
        "redis.call('HGET', KEYS[2], ARGV[3]) ~= 'user' then return 0 end "
        "return redis.call('HSETNX', KEYS[2], 'playback:' .. ARGV[4], '1')",
        2, key, messages_key, user_id, chat_id, message_id, track_id,
    )
    return claimed == 1


async def finalize_active_call(
    cache: Any, *, user_id: str, session_id: str, chat_id: str, call_id: str,
    grace_seconds: int = FINALIZATION_GRACE_SECONDS,
) -> None:
    key, messages_key = _keys(call_id)
    client = await _client(cache)
    expiry = int(time.time()) + grace_seconds
    finalized = await client.eval(
        "if redis.call('HGET', KEYS[1], 'user') ~= ARGV[1] or "
        "redis.call('HGET', KEYS[1], 'session') ~= ARGV[2] or "
        "redis.call('HGET', KEYS[1], 'chat') ~= ARGV[3] then return 0 end "
        "redis.call('HSET', KEYS[1], 'state', 'finalizing', 'grace_expires_at', ARGV[4]) "
        "redis.call('EXPIRE', KEYS[1], ARGV[5]) "
        "if redis.call('EXISTS', KEYS[2]) == 1 then redis.call('EXPIRE', KEYS[2], ARGV[5]) end return 1",
        2, key, messages_key, user_id, session_id, chat_id, expiry, grace_seconds,
    )
    if finalized != 1:
        raise RuntimeError("Voice call authority lost")


async def active_call_session(
    cache: Any, *, user_id: str, chat_id: str, call_id: str, require_instant_feedback: bool = False,
) -> str | None:
    """Return the owning session only while this owner/chat call is active.

    Speech status delivery uses call ownership rather than the visible chat.
    This lookup exposes identities only and never extends finalization grace.
    """
    if not all(isinstance(value, str) and value for value in (user_id, chat_id, call_id)):
        return None
    try:
        key, _ = _keys(call_id)
    except ValueError:
        return None
    client = await _client(cache)
    values = await client.hmget(key, "user", "session", "chat", "state", "instant_feedback")
    values = [value.decode() if isinstance(value, bytes) else value for value in values]
    if values[0] != user_id or values[2:4] != [chat_id, "active"]:
        return None
    if require_instant_feedback and values[4] != "1":
        return None
    session_id = values[1]
    return session_id if isinstance(session_id, str) and session_id else None
