"""Issued voice transcript identities remain owner/session scoped through retry grace."""

from __future__ import annotations

import uuid

import fakeredis.aioredis
import pytest

from backend.shared.python_utils.voice_call_registry import (
    active_call_session, claim_live_playback, finalize_active_call, issue_message_id, register_active_call,
    require_active_call, renew_active_call,
)


class Cache:
    def __init__(self) -> None:
        self.redis = fakeredis.aioredis.FakeRedis()

    @property
    async def client(self):
        return self.redis


# contract-test: supporting surface=gui.web assertions=video-call.privacy,video-call.chat.transcripts
@pytest.mark.asyncio
async def test_registry_rejects_forged_identity_and_keeps_issued_retry() -> None:
    cache = Cache()
    call_id = uuid.uuid4().hex
    base = dict(user_id="owner", session_id="session-hash", chat_id="personal-chat", call_id=call_id)
    await register_active_call(cache, **base, instant_feedback=True)
    lookup = {"user_id": base["user_id"], "chat_id": base["chat_id"], "call_id": call_id}
    assert await active_call_session(cache, **lookup, require_instant_feedback=True) == "session-hash"
    await issue_message_id(cache, **base, message_id="transcript-1", role="assistant")
    binding = await require_active_call(cache, **base, message_id="transcript-1", role="assistant")
    assert binding.state == "active"
    for changed in (
        {"user_id": "intruder"}, {"session_id": "other-session"},
        {"chat_id": "other-chat"}, {"message_id": "forged"}, {"role": "user"},
    ):
        with pytest.raises(ValueError, match="not authorized"):
            await require_active_call(cache, **{**base, "message_id": "transcript-1", "role": "assistant", **changed})
    await finalize_active_call(cache, **base, grace_seconds=30)
    assert await active_call_session(cache, **lookup, require_instant_feedback=True) is None
    retry = await require_active_call(cache, **base, message_id="transcript-1", role="assistant")
    assert retry.state == "finalizing" and retry.grace_expires_at is not None
    # Ciphertext already issued by the older server still has its original
    # authenticated credential binding until the existing retry grace expires.
    upgraded = {**base, "session_id": "logical-session", "message_id": "transcript-1", "role": "assistant"}
    assert await require_active_call(cache, **upgraded, legacy_session_hash=base["session_id"]) == retry
    with pytest.raises(ValueError, match="not authorized"):
        await require_active_call(cache, **upgraded, legacy_session_hash="another-login-hash")
    with pytest.raises(ValueError, match="not authorized"):
        await issue_message_id(cache, **base, message_id="late-forgery", role="assistant")


# contract-test: supporting surface=gui.web assertions=video-call.privacy,video-call.lifecycle.recovery-and-billing
@pytest.mark.asyncio
async def test_registry_lease_loss_fails_closed() -> None:
    cache = Cache()
    base = dict(user_id="owner", session_id="session-hash", chat_id="chat", call_id=uuid.uuid4().hex)
    await register_active_call(cache, **base)
    await cache.redis.delete(f"voice:call:{base['call_id']}")
    with pytest.raises(RuntimeError, match="authority lost"):
        await renew_active_call(cache, **base)
    with pytest.raises(ValueError, match="not authorized"):
        await require_active_call(cache, **base, message_id="anything", role="user")


# contract-test: supporting surface=gui.web assertions=video-call.audio.single-owner,video-call.privacy
@pytest.mark.asyncio
async def test_status_session_lookup_requires_active_owner_chat_binding():
    cache = Cache()
    base = dict(user_id="owner", session_id="call-session", chat_id="call-chat", call_id=uuid.uuid4().hex)
    await register_active_call(cache, **base)
    lookup = {key: base[key] for key in ("user_id", "chat_id", "call_id")}
    assert await active_call_session(cache, **lookup) == "call-session"
    assert await active_call_session(cache, **lookup, require_instant_feedback=True) is None
    for changed in ({"user_id": "other"}, {"chat_id": "different"}, {"call_id": "malformed"}, {"call_id": uuid.uuid4().hex}):
        assert await active_call_session(cache, **{**lookup, **changed}) is None
    await finalize_active_call(cache, **base)
    assert await active_call_session(cache, **lookup) is None


# contract-test: supporting surface=gui.web assertions=video-call.audio.intentional-interruption,video-call.provider.boundary
@pytest.mark.asyncio
async def test_state_cue_capability_is_bound_to_registered_call():
    cache = Cache()
    base = dict(user_id="owner", session_id="session", chat_id="chat", call_id=uuid.uuid4().hex)
    await register_active_call(cache, **base, state_cues=True)
    await issue_message_id(cache, **base, message_id="turn", role="user")
    binding = await require_active_call(cache, **base, message_id="turn", role="user")
    assert binding.state_cues is True


# contract-test: supporting surface=gui.web assertions=video-call.audio.authenticated-playback-socket,assistant-speech.playback.fast-call-order
@pytest.mark.asyncio
async def test_fast_track_claim_requires_issued_user_turn_and_cannot_repeat() -> None:
    cache = Cache()
    base = dict(user_id="owner", session_id="session", chat_id="chat", call_id=uuid.uuid4().hex)
    await register_active_call(cache, **base)
    claim = {key: base[key] for key in ("user_id", "chat_id", "call_id")}
    assert not await claim_live_playback(cache, **claim, message_id="turn", track_id="a" * 64)
    await issue_message_id(cache, **base, message_id="turn", role="user", spoken=True)
    assert await claim_live_playback(cache, **claim, message_id="turn", track_id="a" * 64)
    assert not await claim_live_playback(cache, **claim, message_id="turn", track_id="a" * 64)
    await finalize_active_call(cache, **base)
    assert not await claim_live_playback(cache, **claim, message_id="turn", track_id="b" * 64)
