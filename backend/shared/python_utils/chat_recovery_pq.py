"""Hybrid (X-Wing) chat-recovery envelopes: payload v3 and output v4.

Plan post-quantum-hybrid D6. The client derives an X-Wing seed from the chat
key (``derive_recovery_pq_seed``) and sends its public key as
``recovery_pq_public_key``; the server seals to it only when every device of
the account can open v3/v4 (decided at turn preflight), otherwise it keeps the
classical v1/v2 envelopes of ``chat_completion_recovery``. A v3/v4 envelope is
``{"v", "ct", "nonce", "ciphertext"}``: ``ct`` is the 1120-byte X-Wing
ciphertext, the AES-256-GCM key is HKDF-SHA256(ikm = shared secret, salt =
SHA-256(label || ct), info = SHA-256(aad)) and the AAD is the unchanged v1/v2
AAD, so identity binding is exactly as before. Stays secret while either
X25519 or ML-KEM-768 holds. Mirrors the Rust core (``crypto/recovery_pq.rs``).
"""

from __future__ import annotations

import hashlib
import os
import struct
from collections.abc import Mapping
from typing import Any

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from backend.shared.python_utils import xwing
from backend.shared.python_utils.chat_completion_recovery import (
    KEY_LENGTH,
    MAX_PAYLOAD_BYTES,
    NONCE_LENGTH,
    _associated_data,
    _canonical_uuid,
    _decode,
    _encode,
    _key_version,
    _length_prefixed,
    _output_associated_data,
)

PAYLOAD_PQ_VERSION = 3
OUTPUT_PQ_VERSION = 4
PQ_ENVELOPE_FIELDS = {"v", "ct", "nonce", "ciphertext"}
PQ_SEED_SALT = hashlib.sha256(b"openmates:chat-recovery-pq:v3").digest()
_LABELS = {
    PAYLOAD_PQ_VERSION: b"openmates:chat-recovery-envelope:v3",
    OUTPUT_PQ_VERSION: b"openmates:chat-recovery-output:v4",
}


def valid_recovery_pq_public_key(value: Any) -> bool:
    """True for a canonical unpadded base64url X-Wing public key (1216 bytes)."""

    try:
        return isinstance(value, str) and len(_decode(value, "recovery_pq_public_key")) == xwing.PUBLIC_KEY_LEN
    except ValueError:
        return False


def derive_recovery_pq_seed(chat_key: str, chat_id: str, key_version: int) -> bytes:
    """The client-side X-Wing seed of a chat (tests and vectors only; the server never sees a chat key)."""

    chat_key_bytes = _decode(chat_key, "chat_key")
    if len(chat_key_bytes) != KEY_LENGTH:
        raise ValueError("chat_key must contain exactly 32 bytes")
    return HKDF(
        algorithm=hashes.SHA256(), length=xwing.SEED_LEN, salt=PQ_SEED_SALT,
        info=_length_prefixed(_canonical_uuid(chat_id, "chat_id")) + struct.pack(">I", _key_version(key_version)),
    ).derive(chat_key_bytes)


def _aead_key(version: int, shared_secret: bytes, ct: bytes, aad: bytes) -> bytes:
    return HKDF(
        algorithm=hashes.SHA256(), length=KEY_LENGTH,
        salt=hashlib.sha256(_LABELS[version] + ct).digest(), info=hashlib.sha256(aad).digest(),
    ).derive(shared_secret)


def _seal(version: int, payload: bytes, recovery_pq_public_key: str, aad: bytes) -> dict[str, str | int]:
    if len(payload) > MAX_PAYLOAD_BYTES:
        raise ValueError("recovery payload exceeds 16 MiB")
    if not valid_recovery_pq_public_key(recovery_pq_public_key):
        raise ValueError("recovery_pq_public_key must be a 1216-byte X-Wing key")
    shared, ct = xwing.encapsulate(_decode(recovery_pq_public_key, "recovery_pq_public_key"))
    nonce = os.urandom(NONCE_LENGTH)
    return {
        "v": version,
        "ct": _encode(ct),
        "nonce": _encode(nonce),
        "ciphertext": _encode(AESGCM(_aead_key(version, shared, ct, aad)).encrypt(nonce, payload, aad)),
    }


def _open(version: int, envelope: Mapping[str, Any], seed: bytes, aad: bytes) -> bytes:
    if set(envelope) != PQ_ENVELOPE_FIELDS or envelope.get("v") != version:
        raise ValueError("unsupported hybrid recovery envelope")
    ct = _decode(envelope["ct"], "ct")
    nonce = _decode(envelope["nonce"], "nonce")
    ciphertext = _decode(envelope["ciphertext"], "ciphertext")
    if len(ct) != xwing.CIPHERTEXT_LEN or len(nonce) != NONCE_LENGTH or not 16 <= len(ciphertext) <= MAX_PAYLOAD_BYTES + 16:
        raise ValueError("invalid hybrid recovery envelope sizes")
    return AESGCM(_aead_key(version, xwing.decapsulate(seed, ct), ct, aad)).decrypt(nonce, ciphertext, aad)


def seal_recovery_payload_pq(payload: bytes, *, recovery_pq_public_key: str, **identity: Any) -> dict[str, str | int]:
    """Seal a completion payload as v3; ``identity`` is the v1 identity (owner, chat, turn, job, message, key_version)."""

    return _seal(PAYLOAD_PQ_VERSION, payload, recovery_pq_public_key, _associated_data(**identity))


def open_recovery_payload_pq(envelope: Mapping[str, Any], *, seed: bytes, **identity: Any) -> bytes:
    """Open a v3 payload (tests; clients open in the Rust core)."""

    return _open(PAYLOAD_PQ_VERSION, envelope, seed, _associated_data(**identity))


def seal_recovery_output_pq(payload: bytes, *, recovery_pq_public_key: str, **identity: Any) -> dict[str, str | int]:
    """Seal one typed unattended output as v4 under the v2 output AAD."""

    return _seal(OUTPUT_PQ_VERSION, payload, recovery_pq_public_key, _output_associated_data(**identity))


def open_recovery_output_pq(envelope: Mapping[str, Any], *, seed: bytes, **identity: Any) -> bytes:
    """Open a v4 output (tests; clients open in the Rust core)."""

    return _open(OUTPUT_PQ_VERSION, envelope, seed, _output_associated_data(**identity))
