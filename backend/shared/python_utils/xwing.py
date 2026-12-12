"""X-Wing hybrid KEM (X25519 + ML-KEM-768) for server-side sealing.

Implements draft-connolly-cfrg-xwing-kem-11 on pyca/cryptography, byte for
byte like the Rust client core (`packages/openmates-rust/src/crypto/xwing.rs`)
and the Python SDK (`openmates/pq_crypto.py`); proven by the draft vectors in
`packages/openmates-rust/src/crypto/xwing_vectors.json`. The server only
encapsulates to client keys (chat-recovery v3, plan post-quantum-hybrid D6);
decapsulation exists for tests and vector checks.
"""

from __future__ import annotations

import hashlib

from cryptography.hazmat.primitives.asymmetric.mlkem import MLKEM768PrivateKey, MLKEM768PublicKey
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

SEED_LEN = 32
PUBLIC_KEY_LEN = 1216
CIPHERTEXT_LEN = 1120
KEM_ID = "xwing-d11"

_MLKEM_PK_LEN = 1184
_MLKEM_CT_LEN = 1088
_LABEL = bytes([0x5C, 0x2E, 0x2F, 0x2F, 0x5E, 0x5C])


def _expand(seed: bytes) -> tuple[MLKEM768PrivateKey, X25519PrivateKey]:
    if len(seed) != SEED_LEN:
        raise ValueError("X-Wing seed must contain exactly 32 bytes")
    expanded = hashlib.shake_256(bytes(seed)).digest(96)
    return MLKEM768PrivateKey.from_seed_bytes(expanded[:64]), X25519PrivateKey.from_private_bytes(expanded[64:])


def _raw(public: X25519PublicKey) -> bytes:
    return public.public_bytes(Encoding.Raw, PublicFormat.Raw)


def _exchange(private: X25519PrivateKey, peer: bytes) -> bytes:
    shared = private.exchange(X25519PublicKey.from_public_bytes(peer))
    if shared == bytes(32):
        # A low-order peer point makes the X25519 half non-contributory.
        raise ValueError("Invalid X-Wing X25519 key")
    return shared


def _combine(ss_m: bytes, ss_x: bytes, ct_x: bytes, pk_x: bytes) -> bytes:
    return hashlib.sha3_256(ss_m + ss_x + ct_x + pk_x + _LABEL).digest()


def public_key(seed: bytes) -> bytes:
    """Return the 1216-byte X-Wing public key of ``seed`` (ML-KEM pk || X25519 pk)."""

    mlkem, x25519 = _expand(seed)
    return mlkem.public_key().public_bytes_raw() + _raw(x25519.public_key())


def encapsulate(recipient: bytes) -> tuple[bytes, bytes]:
    """Return ``(shared_secret, ciphertext)`` for an X-Wing public key; raises ValueError for an invalid key."""

    if len(recipient) != PUBLIC_KEY_LEN:
        raise ValueError("X-Wing public key must contain exactly 1216 bytes")
    pk_x = bytes(recipient[_MLKEM_PK_LEN:])
    ss_m, ct_m = MLKEM768PublicKey.from_public_bytes(bytes(recipient[:_MLKEM_PK_LEN])).encapsulate()
    ephemeral = X25519PrivateKey.generate()
    ct_x = _raw(ephemeral.public_key())
    return _combine(ss_m, _exchange(ephemeral, pk_x), ct_x, pk_x), ct_m + ct_x


def decapsulate(seed: bytes, ciphertext: bytes) -> bytes:
    """Return the shared secret of ``ciphertext``; ML-KEM rejects implicitly, so callers authenticate it."""

    if len(ciphertext) != CIPHERTEXT_LEN:
        raise ValueError("X-Wing ciphertext must contain exactly 1120 bytes")
    mlkem, x25519 = _expand(seed)
    ss_m = mlkem.decapsulate(bytes(ciphertext[:_MLKEM_CT_LEN]))
    ct_x = bytes(ciphertext[_MLKEM_CT_LEN:])
    return _combine(ss_m, _exchange(x25519, ct_x), ct_x, _raw(x25519.public_key()))
