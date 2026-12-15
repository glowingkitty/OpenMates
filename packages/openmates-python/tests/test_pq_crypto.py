"""X-Wing draft vectors and OMDM2/OMTK2 envelopes, shared with the Rust core.

Security: byte-exact vectors from crypto/xwing_vectors.json and
crypto/pq_seal_vectors.json, strict bindings, and the reader preference rules.
"""

import base64
import json
from pathlib import Path

import pytest

from openmates import OpenMates
from openmates.direct_chats import (
    DirectChatIdentity, PqIdentity, generate_identity, recover_pq_identity,
    open_direct_chat_key_v2, open_team_key_v2, resolve_direct_chat_key,
    seal_direct_chat_key, seal_direct_chat_key_v2, seal_team_key_v2,
)
from openmates.pq_crypto import (
    PqCryptoError, _assemble, pq_envelope_key_id, pq_key_id, pq_open, pq_seal,
    xwing_decapsulate, xwing_encapsulate, xwing_generate_seed, xwing_public_key,
)
from openmates.sdk import _encrypt_aes_gcm_text

CRYPTO = Path(__file__).resolve().parents[2] / "openmates-rust" / "src" / "crypto"
XWING = json.loads((CRYPTO / "xwing_vectors.json").read_text())["vectors"]
SEAL = json.loads((CRYPTO / "pq_seal_vectors.json").read_text())["vectors"]
RECIPIENT = "b" * 64
KEY = bytes(range(1, 33))


def _b64(data):
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def _identity():
    seed = xwing_generate_seed()
    public = xwing_public_key(seed)
    return PqIdentity(pq_key_id(public), seed), public


# contract-test: supporting surface=sdks.pip assertions=sdk.surface.semantic-parity,teams.direct-chat.account-key-exchange
@pytest.mark.parametrize("vector", XWING)
def test_xwing_draft_vectors(vector):
    seed, pk, ct, ss = (bytes.fromhex(vector[name]) for name in ("sk", "pk", "ct", "ss"))
    assert xwing_public_key(seed) == pk
    assert xwing_decapsulate(seed, ct) == ss
    shared, cipher = xwing_encapsulate(pk)
    assert xwing_decapsulate(seed, cipher) == shared
    assert len(cipher) == 1120


# contract-test: supporting surface=sdks.pip assertions=sdk.surface.semantic-parity,teams.direct-chat.account-key-exchange
def test_xwing_rejects_wrong_sizes_and_low_order_points():
    seed = xwing_generate_seed()
    public = xwing_public_key(seed)
    with pytest.raises(PqCryptoError):
        xwing_encapsulate(public[:-1])
    with pytest.raises(PqCryptoError):
        xwing_decapsulate(seed, bytes(1119))
    with pytest.raises(PqCryptoError):
        xwing_encapsulate(public[:1184] + bytes(32))
    _, ct = xwing_encapsulate(public)
    with pytest.raises(PqCryptoError):
        xwing_decapsulate(seed, ct[:1088] + bytes(32))


# contract-test: supporting surface=sdks.pip assertions=sdk.surface.semantic-parity,teams.direct-chat.account-key-exchange
@pytest.mark.parametrize("vector", SEAL)
def test_pq_seal_vectors_open_and_reassemble_byte_exact(vector):
    source = XWING[vector["xwing_vector"]]
    prefix, binding = vector["prefix"], bytes.fromhex(vector["binding_hex"])
    plain, nonce = bytes.fromhex(vector["plaintext_hex"]), bytes.fromhex(vector["nonce_hex"])
    seed, pk = bytes.fromhex(source["sk"]), bytes.fromhex(source["pk"])
    envelope = vector["envelope"]
    assert pq_open(prefix, seed, binding, envelope) == plain
    assert pq_envelope_key_id(prefix, envelope) == pq_key_id(pk)
    # pyca takes no ML-KEM encapsulation randomness, so the vector's fixed (ss, ct) is injected.
    assert _assemble(prefix, pk, binding, plain, bytes.fromhex(source["ss"]), bytes.fromhex(source["ct"]), nonce) == envelope
    with pytest.raises(PqCryptoError):
        pq_open(prefix, seed, binding + b"x", envelope)


# contract-test: supporting surface=sdks.pip assertions=sdk.surface.semantic-parity,teams.direct-chat.account-key-exchange
def test_pq_seal_rejects_other_prefix_recipient_and_tampering():
    identity, public = _identity()
    envelope = pq_seal("OMDM2.", public, b"a\0b", b"secret")
    assert pq_open("OMDM2.", identity.seed, b"a\0b", envelope) == b"secret"
    tail = "AAAAAA" if envelope[-6:] != "AAAAAA" else "BBBBBB"
    for bad in (
        lambda: pq_open("OMTK2.", identity.seed, b"a\0b", envelope),
        lambda: pq_open("OMDM2.", xwing_generate_seed(), b"a\0b", envelope),
        lambda: pq_open("OMDM2.", identity.seed, b"a\0b", "OMDM2."),
        lambda: pq_open("OMDM2.", identity.seed, b"a\0b", envelope[:-6] + tail),
    ):
        with pytest.raises(PqCryptoError):
            bad()


# contract-test: supporting surface=sdks.pip assertions=sdk.surface.semantic-parity,teams.direct-chat.account-key-exchange
def test_omdm2_round_trip_rejects_wrong_team_chat_and_recipient():
    identity, public = _identity()
    envelope = seal_direct_chat_key_v2(KEY, "team-1", "chat-1", RECIPIENT, public)
    assert open_direct_chat_key_v2(envelope, "team-1", "chat-1", RECIPIENT, identity) == KEY
    for args in (("team-2", "chat-1", RECIPIENT), ("team-1", "chat-2", RECIPIENT), ("team-1", "chat-1", "c" * 64)):
        with pytest.raises(ValueError):
            open_direct_chat_key_v2(envelope, *args, identity)
    with pytest.raises(ValueError):
        seal_direct_chat_key_v2(bytes(32), "team-1", "chat-1", RECIPIENT, public)


# contract-test: supporting surface=sdks.pip assertions=sdk.surface.semantic-parity,teams.direct-chat.account-key-exchange
def test_omtk2_round_trip_rejects_wrong_team_epoch_and_member():
    identity, public = _identity()
    envelope = seal_team_key_v2(KEY, "team-1", 7, RECIPIENT, public)
    assert open_team_key_v2(envelope, "team-1", 7, RECIPIENT, identity) == KEY
    for args in (("team-2", 7, RECIPIENT), ("team-1", 8, RECIPIENT), ("team-1", 7, "c" * 64)):
        with pytest.raises(ValueError):
            open_team_key_v2(envelope, *args, identity)
    with pytest.raises(ValueError):
        open_direct_chat_key_v2(envelope, "team-1", "7", RECIPIENT, identity)


# contract-test: supporting surface=sdks.pip assertions=sdk.surface.semantic-parity,teams.direct-chat.account-key-exchange
def test_inner_payload_fields_are_checked_strictly():
    identity, public = _identity()
    binding = "\0".join(("team-1", "chat-1", RECIPIENT, identity.key_id)).encode()
    inner = {"v": 2, "team_id": "team-1", "chat_id": "chat-1", "recipient_hash": RECIPIENT,
             "key_id": identity.key_id, "key": _b64(KEY)}
    for changed in ({**inner, "extra": 1}, {**inner, "v": 1}, {**inner, "chat_id": "chat-2"}, {**inner, "key": _b64(bytes(32))}):
        envelope = pq_seal("OMDM2.", public, binding, json.dumps(changed).encode())
        with pytest.raises(ValueError):
            open_direct_chat_key_v2(envelope, "team-1", "chat-1", RECIPIENT, identity)


# contract-test: supporting surface=sdks.pip assertions=sdk.surface.semantic-parity,teams.direct-chat.account-key-exchange
def test_reader_preference_rules():
    identity, public = _identity()
    classic = generate_identity()
    v1 = seal_direct_chat_key(KEY, DirectChatIdentity("team-1", "chat-1", RECIPIENT, classic.key_id), classic.public_key)
    other = bytes(range(40, 72))
    v2 = seal_direct_chat_key_v2(other, "team-1", "chat-1", RECIPIENT, public)
    args = ("team-1", "chat-1", RECIPIENT, classic)
    assert resolve_direct_chat_key({"encrypted_chat_key": v1, "encrypted_chat_key_v2": v2}, *args, identity) == other
    assert resolve_direct_chat_key({"encrypted_chat_key": v2}, *args, identity) == other
    assert resolve_direct_chat_key({"encrypted_chat_key": v1}, *args, identity) == KEY
    assert resolve_direct_chat_key({"encrypted_chat_key": v1}, *args, None) == KEY
    assert resolve_direct_chat_key({"encrypted_chat_key": v1, "encrypted_chat_key_v2": v2}, *args, None) == KEY
    wrong, _ = _identity()
    with pytest.raises(ValueError):  # a failing v2 with the key present never falls back to v1
        resolve_direct_chat_key({"encrypted_chat_key": v1, "encrypted_chat_key_v2": v2}, *args, wrong)
    with pytest.raises(ValueError):  # v2 only and no X-Wing key
        resolve_direct_chat_key({"encrypted_chat_key": v2}, *args, None)


def _record(seed, master=bytes(range(32))):
    public = xwing_public_key(seed)
    wrapped = base64.b64decode(_encrypt_aes_gcm_text(_b64(seed), master))
    return {"pq_key_id": pq_key_id(public), "pq_public_key": _b64(public), "pq_algorithm": "xwing-d11",
            "pq_encrypted_seed": _b64(wrapped)}


# contract-test: supporting surface=sdks.pip assertions=sdk.surface.semantic-parity,teams.direct-chat.account-key-exchange
def test_recover_pq_identity_verifies_key_id_and_public_key():
    seed = xwing_generate_seed()
    record = _record(seed)
    assert recover_pq_identity(record, _b64(seed)).seed == seed
    assert recover_pq_identity({}, None) is None
    other = _b64(xwing_generate_seed())
    other_public = _b64(xwing_public_key(xwing_generate_seed()))
    for bad in (({**record, "pq_public_key": other_public}, _b64(seed)),
                (record, other), ({**record, "pq_algorithm": "other"}, _b64(seed)), (record, None)):
        with pytest.raises(ValueError):
            recover_pq_identity(*bad)


# contract-test: supporting surface=sdks.pip assertions=sdk.surface.semantic-parity,teams.direct-chat.account-key-exchange
def test_sdk_recovers_pq_identity_and_damaged_backup_leaves_it_absent():
    client = OpenMates(api_key="sk-test")
    master = bytes(range(32))
    seed = xwing_generate_seed()
    record = _record(seed, master)
    assert client._recover_pq_identity(record, master).seed == seed
    assert client._recover_pq_identity({**record, "pq_encrypted_seed": "AAAA"}, master) is None
    assert client._recover_pq_identity({**record, "pq_key_id": "f" * 64}, master) is None
    assert client._recover_pq_identity({}, master) is None
    assert "pq-envelopes-v2" in client._public_headers()["X-OpenMates-Client-Capabilities"]
