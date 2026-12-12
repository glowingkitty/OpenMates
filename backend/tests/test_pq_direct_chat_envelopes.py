"""Post-quantum v2 identity, Direct-chat envelopes, upgrade/confirm/retire and cut-over rules.

Fake Directus storage only; the server validates shape and never opens an envelope.
"""

import base64
import hashlib
import time
from datetime import datetime, timezone
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from backend.core.api.app.routes import direct_chats
from backend.core.api.app.services import pq_envelope_service as pq
from backend.core.api.app.services.direct_chat_key_service import (
    KeyConflictError, KeyRequiredError, register_account_key, register_pq_key,
)
from backend.core.api.app.services.directus.team_methods import hash_id
from backend.tests.test_direct_chat_keys import FakeDirectus as BaseDirectus
from backend.tests.test_direct_chat_keys import _key

TEAM = "team"
V1 = "OMDM1." + "a" * 32
V1_BOB = "OMDM1." + "b" * 32
V2_ALICE = "OMDM2." + "A" * 40
V2_BOB = "OMDM2." + "B" * 40


def _pq(seed: int) -> dict[str, str]:
    public = bytes([seed]) * 1216
    return {"pq_key_id": hashlib.sha256(public).hexdigest(),
            "pq_public_key": base64.urlsafe_b64encode(public).decode().rstrip("="),
            "pq_encrypted_seed": f"seed-{seed}", "pq_algorithm": "xwing-d11"}


class FakeDirectus(BaseDirectus):
    async def create_item(self, collection, payload, **kwargs):
        if collection == "account_chat_keys":
            payload = {"id": str(uuid4()), **payload}
        return await super().create_item(collection, payload, **kwargs)

    async def update_item(self, collection, item_id, patch, **_kwargs):
        rows = self.keys.values() if collection == "account_chat_keys" else self.chats.values()
        for row in rows:
            if row.get("id") == item_id:
                row.update(patch)
                return row
        return None


class _Lock:
    """asyncio lock standing in for a Redis lock; records the held keys."""

    def __init__(self, owner, key):
        self.owner, self.key = owner, key

    async def __aenter__(self):
        self.owner.held.append(self.key)
        return self

    async def __aexit__(self, *exc):
        self.owner.held.remove(self.key)


class _Redis:
    def __init__(self):
        self.held = []
        self.taken = []

    def lock(self, key, timeout=None, blocking_timeout=None):
        self.taken.append(key)
        return _Lock(self, key)


class Cache:
    def __init__(self):
        self.data = {}
        self.redis = _Redis()

    @property
    async def client(self):
        return self.redis

    async def get(self, key):
        return self.data.get(key)

    async def set(self, key, value, ttl=None):
        self.data[key] = value
        return True


def _setup(pq_for=("alice", "bob")):
    directus = FakeDirectus()
    directus.active_teams.add(TEAM)
    for index, user in enumerate(("alice", "bob"), start=1):
        directus.members[(TEAM, hash_id(user))] = {"user_id": user, "hashed_user_id": hash_id(user)}
        row = {"id": f"row-{user}", "hashed_user_id": hash_id(user), **_key(index),
               "algorithm": "x25519-xsalsa20poly1305", "version": 1}
        if user in pq_for:
            row.update(_pq(index))
        directus.keys[hash_id(user)] = row
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(directus_service=directus,
                                                                         cache_service=Cache())),
                              headers={})
    return directus, request


def _body(*, v2=True, v1=True, chat_id=None):
    def env(index, v1_value, v2_value):
        data = {"key_id": _key(index)["key_id"], **({"encrypted_chat_key": v1_value} if v1 else {})}
        if v2:
            data.update(pq_key_id=_pq(index)["pq_key_id"], encrypted_chat_key_v2=v2_value)
        return data
    return direct_chats.DirectChatCreateRequest.model_validate({
        "chat_id": str(chat_id or uuid4()), "recipient_user_hash": hash_id("bob"),
        "participant_key_envelopes": {hash_id("alice"): env(1, V1, V2_ALICE), hash_id("bob"): env(2, V1_BOB, V2_BOB)},
    })


async def _create(directus, request, body, user="alice"):
    return await direct_chats.create_direct_chat(TEAM, body, request, None, SimpleNamespace(id=user))


# contract-test: supporting surface=rest_api assertions=teams.direct-chat.post-quantum-envelopes
@pytest.mark.asyncio
async def test_pq_identity_set_once_retry_conflict_and_v1_retry_still_ok():
    directus, request = _setup(pq_for=())
    first = _pq(1)
    with pytest.raises(KeyRequiredError):
        await register_pq_key(FakeDirectus(), "alice", **first)
    stored = await register_pq_key(directus, "alice", **first)
    assert stored["pq_key_id"] == first["pq_key_id"]
    assert await register_pq_key(directus, "alice", **first) == stored
    with pytest.raises(KeyConflictError):
        await register_pq_key(directus, "alice", **{**_pq(2)})
    with pytest.raises(KeyConflictError):
        await register_pq_key(directus, "alice", **{**first, "pq_encrypted_seed": "other"})
    with pytest.raises(ValueError):
        await register_pq_key(directus, "bob", **{**_pq(3), "pq_key_id": "0" * 64})
    with pytest.raises(ValueError):
        await register_pq_key(directus, "bob", **{**first, "pq_public_key": first["pq_public_key"][:-1]})
    # An old client re-PUTting its v1 record still gets the same answer.
    v1 = _key(1)
    again = await register_account_key(directus, "alice", **v1)
    assert again["key_id"] == v1["key_id"] and again["pq_key_id"] == first["pq_key_id"]
    own = await direct_chats.get_own_chat_encryption_key(request, None, SimpleNamespace(id="alice"))
    assert own["key"]["pq_encrypted_seed"] == "seed-1" and own["legacy_reader_active"] is False
    public = await direct_chats.get_member_chat_encryption_key(TEAM, hash_id("alice"), request, None,
                                                                SimpleNamespace(id="bob"))
    assert public == {"key_id": v1["key_id"], "public_key": v1["public_key"],
                      "pq_key_id": first["pq_key_id"], "pq_public_key": first["pq_public_key"]}


# contract-test: supporting surface=rest_api assertions=teams.direct-chat.post-quantum-envelopes
def test_envelope_validation():
    assert direct_chats.ParticipantKeyEnvelope(key_id="1" * 64, encrypted_chat_key=V1).stored() == {
        "key_id": "1" * 64, "encrypted_chat_key": V1}
    for bad in (
        {"key_id": "1" * 64, "pq_key_id": "2" * 64},
        {"key_id": "1" * 64, "encrypted_chat_key_v2": V2_ALICE},
        {"key_id": "1" * 64},
        {"key_id": "1" * 64, "encrypted_chat_key": V1, "pq_key_id": "2" * 64, "encrypted_chat_key_v2": "OMDM1.x" * 8},
        {"key_id": "1" * 64, "encrypted_chat_key": V1, "pq_key_id": "2" * 64, "encrypted_chat_key_v2": "OMDM2." + "A" * 5000},
        {"key_id": "1" * 64, "encrypted_chat_key": V1, "pq_key_id": "xyz", "encrypted_chat_key_v2": V2_ALICE},
    ):
        with pytest.raises(ValidationError):
            direct_chats.ParticipantKeyEnvelope.model_validate(bad)
    retired = direct_chats.ParticipantKeyEnvelope(key_id="1" * 64, pq_key_id="2" * 64, encrypted_chat_key_v2=V2_ALICE)
    assert "encrypted_chat_key" not in retired.stored()


# contract-test: supporting surface=rest_api assertions=teams.direct-chat.participant-isolation
@pytest.mark.asyncio
async def test_create_with_v2_projects_only_callers_copy_and_retry_is_idempotent():
    directus, request = _setup()
    body = _body()
    alice = (await _create(directus, request, body))["chat"]
    assert alice["encrypted_chat_key"] == V1 and alice["encrypted_chat_key_v2"] == V2_ALICE
    assert alice["pq_key_id"] == _pq(1)["pq_key_id"]
    flat = str(alice)
    assert V1_BOB not in flat and V2_BOB not in flat and "participant_key_envelopes" not in alice
    assert (await _create(directus, request, body))["chat"] == alice
    bob = (await _create(directus, request, body.model_copy(update={"recipient_user_hash": hash_id("alice")}), "bob"))["chat"]
    assert bob["encrypted_chat_key_v2"] == V2_BOB and V2_ALICE not in str(bob)
    wrong = _body()
    wrong.participant_key_envelopes[hash_id("bob")].pq_key_id = _pq(9)["pq_key_id"]
    with pytest.raises(HTTPException) as err:
        await _create(directus, request, wrong)
    assert err.value.status_code == 409


# contract-test: supporting surface=rest_api assertions=teams.direct-chat.post-quantum-envelopes
@pytest.mark.asyncio
async def test_upgrade_confirm_and_retire_rules():
    directus, request = _setup()
    body = _body(v2=False)
    chat_id = str(body.chat_id)
    await _create(directus, request, body)
    alice = SimpleNamespace(id="alice")
    upgrade = direct_chats.EnvelopeV2Request(pq_key_id=_pq(1)["pq_key_id"], encrypted_chat_key_v2=V2_ALICE)
    # Creating a v1-only chat before the cut-over is accepted; a retry after upgrade still matches.
    result = await direct_chats.put_direct_chat_envelope_v2(chat_id, hash_id("alice"), upgrade, request, None, alice)
    assert result["chat"]["encrypted_chat_key_v2"] == V2_ALICE
    assert await direct_chats.put_direct_chat_envelope_v2(chat_id, hash_id("alice"), upgrade, request, None, alice)
    assert (await _create(directus, request, body))["chat"]["encrypted_chat_key"] == V1
    different = direct_chats.EnvelopeV2Request(pq_key_id=_pq(1)["pq_key_id"], encrypted_chat_key_v2="OMDM2." + "Z" * 40)
    with pytest.raises(HTTPException) as err:
        await direct_chats.put_direct_chat_envelope_v2(chat_id, hash_id("alice"), different, request, None, alice)
    assert err.value.status_code == 409
    wrong_key = direct_chats.EnvelopeV2Request(pq_key_id=_pq(9)["pq_key_id"], encrypted_chat_key_v2=V2_BOB)
    with pytest.raises(HTTPException) as err:
        await direct_chats.put_direct_chat_envelope_v2(chat_id, hash_id("bob"), wrong_key, request, None, alice)
    assert err.value.status_code == 409
    # Alice can add Bob's copy, but the response never shows it to her.
    bob_copy = direct_chats.EnvelopeV2Request(pq_key_id=_pq(2)["pq_key_id"], encrypted_chat_key_v2=V2_BOB)
    shown = await direct_chats.put_direct_chat_envelope_v2(chat_id, hash_id("bob"), bob_copy, request, None, alice)
    assert V2_BOB not in str(shown)
    stranger = SimpleNamespace(id="mallory")
    with pytest.raises(HTTPException):
        await direct_chats.put_direct_chat_envelope_v2(chat_id, hash_id("alice"), upgrade, request, None, stranger)

    # Confirm needs the matching v2 copy; a legacy reader keeps v1.
    confirm = direct_chats.ConfirmV2Request(pq_key_id=_pq(1)["pq_key_id"])
    with pytest.raises(HTTPException):
        await direct_chats.confirm_direct_chat_envelope_v2(
            chat_id, direct_chats.ConfirmV2Request(pq_key_id=_pq(2)["pq_key_id"]), request, None, alice)
    await pq.note_session(directus, request.app.state.cache_service, request, hash_id("alice"))
    kept = await direct_chats.confirm_direct_chat_envelope_v2(chat_id, confirm, request, None, alice)
    assert kept["legacy_reader_active"] is True and kept["v1_retired"] is False
    assert kept["chat"]["encrypted_chat_key"] == V1
    # A new-client session is not a legacy reader; an old sighting expires after 30 days.
    old = int(time.time()) - 31 * 24 * 3600
    directus.keys[hash_id("alice")]["legacy_reader_seen_at"] = old
    request.app.state.cache_service.data.clear()
    assert await pq.legacy_reader_active(directus, request.app.state.cache_service, hash_id("alice")) is False
    retired = await direct_chats.confirm_direct_chat_envelope_v2(chat_id, confirm, request, None, alice)
    assert retired["v1_retired"] is True
    assert retired["chat"]["encrypted_chat_key"] == V2_ALICE == retired["chat"]["encrypted_chat_key_v2"]
    assert "encrypted_chat_key" not in directus.chats[chat_id]["participant_key_envelopes"][hash_id("alice")]
    assert directus.chats[chat_id]["participant_key_envelopes"][hash_id("bob")]["encrypted_chat_key"] == V1_BOB
    # Creation retry still matches the stored chat after v1 retirement.
    assert (await _create(directus, request, body))["chat"]["encrypted_chat_key_v2"] == V2_ALICE
    # Every envelope read-modify-write ran under the per-chat lock, released after.
    redis = request.app.state.cache_service.redis
    assert set(redis.taken) == {f"direct_chat:{chat_id}:envelopes_lock"} and len(redis.taken) >= 6
    assert redis.held == []


# contract-test: supporting surface=rest_api assertions=teams.direct-chat.post-quantum-envelopes
@pytest.mark.asyncio
async def test_capability_header_and_hourly_legacy_write():
    directus, request = _setup()
    cache = request.app.state.cache_service
    new_client = SimpleNamespace(headers={pq.CAPABILITY_HEADER: "other, pq-envelopes-v2"})
    await pq.note_session(directus, cache, new_client, hash_id("alice"))
    assert "legacy_reader_seen_at" not in directus.keys[hash_id("alice")]
    await pq.note_session(directus, cache, request, hash_id("alice"))
    seen = directus.keys[hash_id("alice")]["legacy_reader_seen_at"]
    await pq.note_session(directus, cache, request, hash_id("alice"))
    assert directus.keys[hash_id("alice")]["legacy_reader_seen_at"] == seen
    cache.data.clear()
    assert await pq.legacy_reader_active(directus, cache, hash_id("alice")) is True
    own = await direct_chats.get_own_chat_encryption_key(request, None, SimpleNamespace(id="alice"))
    assert own["legacy_reader_active"] is True


# contract-test: supporting surface=rest_api assertions=teams.direct-chat.post-quantum-envelopes
@pytest.mark.asyncio
async def test_cutover_guard_refuses_v1_only_for_pq_recipients(monkeypatch):
    directus, request = _setup()
    monkeypatch.setattr(pq, "now", lambda: datetime(2027, 3, 30, 23, 59, tzinfo=timezone.utc))
    assert (await _create(directus, request, _body(v2=False)))["chat"]["encrypted_chat_key"] == V1
    monkeypatch.setattr(pq, "now", lambda: datetime(2027, 3, 31, tzinfo=timezone.utc))
    with pytest.raises(HTTPException) as err:
        await _create(directus, request, _body(v2=False))
    assert (err.value.status_code, err.value.detail) == (409, "PQ_ENVELOPE_REQUIRED")
    assert await _create(directus, request, _body())
    plain, plain_request = _setup(pq_for=())
    assert await _create(plain, plain_request, _body(v2=False))
