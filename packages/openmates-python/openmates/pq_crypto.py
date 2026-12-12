"""X-Wing hybrid KEM and the OpenMates v2 sealed envelope (OMDM2/OMTK2).

Implements draft-connolly-cfrg-xwing-kem-11 (X25519 + ML-KEM-768) on
pyca/cryptography and the ``pq_seal`` envelope of the Rust client core:
``PREFIX + b64url(JSON{v:2,kem,key_id,ct,nonce,ciphertext})`` with an
AES-256-GCM key derived by HKDF-SHA256 from the KEM secret, salted with
SHA-256(prefix || ct), and AAD ``prefix || 0x00 || binding``. All post-quantum
cryptography of the SDK lives in this module.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric.mlkem import MLKEM768PrivateKey, MLKEM768PublicKey
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

# Qualified names covered by the SDK capability matrix.
_SDK_PUBLIC_EXPORTS = [
    "KEM_ID",
    "MAX_ENVELOPE_LENGTH",
    "PqCryptoError",
    "pq_envelope_key_id",
    "pq_key_id",
    "pq_open",
    "pq_seal",
    "xwing_decapsulate",
    "xwing_encapsulate",
    "xwing_generate_seed",
    "xwing_public_key",
]

XWING_SEED_LEN = 32
XWING_PUBLIC_KEY_LEN = 1216
XWING_CIPHERTEXT_LEN = 1120
KEM_ID = "xwing-d11"
MAX_ENVELOPE_LENGTH = 4096

_MLKEM_PK_LEN = 1184
_MLKEM_CT_LEN = 1088
_LABEL = bytes([0x5C, 0x2E, 0x2F, 0x2F, 0x5E, 0x5C])
_INFO = b"openmates-pq-seal-v2"
_BASE64URL = re.compile(r"[A-Za-z0-9_-]*\Z")
_OUTER_FIELDS = {"v", "kem", "key_id", "ct", "nonce", "ciphertext"}


class PqCryptoError(ValueError):
    """Raised for any invalid, mismatched or unauthenticated post-quantum input."""


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def _unb64(value: object) -> bytes:
    if not isinstance(value, str) or not _BASE64URL.fullmatch(value):
        raise PqCryptoError("Invalid post-quantum base64url field")
    try:
        raw = base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
    except ValueError as error:
        raise PqCryptoError("Invalid post-quantum base64url field") from error
    if _b64(raw) != value:
        raise PqCryptoError("Invalid post-quantum base64url field")
    return raw


def _expand(seed: bytes) -> tuple[MLKEM768PrivateKey, X25519PrivateKey]:
    if not isinstance(seed, (bytes, bytearray)) or len(seed) != XWING_SEED_LEN:
        raise PqCryptoError("Invalid X-Wing seed")
    expanded = hashlib.shake_256(bytes(seed)).digest(96)
    return MLKEM768PrivateKey.from_seed_bytes(expanded[:64]), X25519PrivateKey.from_private_bytes(expanded[64:])


def _raw(public: X25519PublicKey) -> bytes:
    return public.public_bytes(Encoding.Raw, PublicFormat.Raw)


def _exchange(private: X25519PrivateKey, peer: bytes) -> bytes:
    try:
        shared = private.exchange(X25519PublicKey.from_public_bytes(peer))
    except ValueError as error:
        raise PqCryptoError("Invalid X-Wing X25519 key") from error
    if shared == bytes(32):
        raise PqCryptoError("Invalid X-Wing X25519 key")
    return shared


def _combine(ss_m: bytes, ss_x: bytes, ct_x: bytes, pk_x: bytes) -> bytes:
    return hashlib.sha3_256(ss_m + ss_x + ct_x + pk_x + _LABEL).digest()


def xwing_generate_seed() -> bytes:
    """Return a fresh random 32-byte X-Wing decapsulation seed."""

    return os.urandom(XWING_SEED_LEN)


def xwing_public_key(seed: bytes) -> bytes:
    """Return the 1216-byte X-Wing public key derived from ``seed``."""

    mlkem, x25519 = _expand(seed)
    return mlkem.public_key().public_bytes_raw() + _raw(x25519.public_key())


def xwing_encapsulate(public_key: bytes) -> tuple[bytes, bytes]:
    """Return ``(shared_secret, ciphertext)`` for an X-Wing public key."""

    if not isinstance(public_key, (bytes, bytearray)) or len(public_key) != XWING_PUBLIC_KEY_LEN:
        raise PqCryptoError("Invalid X-Wing public key")
    public_key = bytes(public_key)
    pk_x = public_key[_MLKEM_PK_LEN:]
    try:
        ss_m, ct_m = MLKEM768PublicKey.from_public_bytes(public_key[:_MLKEM_PK_LEN]).encapsulate()
    except ValueError as error:
        raise PqCryptoError("Invalid X-Wing ML-KEM key") from error
    ephemeral = X25519PrivateKey.generate()
    ct_x = _raw(ephemeral.public_key())
    ss_x = _exchange(ephemeral, pk_x)
    return _combine(ss_m, ss_x, ct_x, pk_x), ct_m + ct_x


def xwing_decapsulate(seed: bytes, ciphertext: bytes) -> bytes:
    """Return the shared secret of ``ciphertext``; callers must authenticate it (ML-KEM rejects implicitly)."""

    if not isinstance(ciphertext, (bytes, bytearray)) or len(ciphertext) != XWING_CIPHERTEXT_LEN:
        raise PqCryptoError("Invalid X-Wing ciphertext")
    mlkem, x25519 = _expand(seed)
    ct_m, ct_x = bytes(ciphertext[:_MLKEM_CT_LEN]), bytes(ciphertext[_MLKEM_CT_LEN:])
    try:
        ss_m = mlkem.decapsulate(ct_m)
    except ValueError as error:
        raise PqCryptoError("Invalid X-Wing ciphertext") from error
    ss_x = _exchange(x25519, ct_x)
    return _combine(ss_m, ss_x, ct_x, _raw(x25519.public_key()))


def pq_key_id(public_key: bytes) -> str:
    """Return ``hex(SHA-256(public_key))``, the stable ID of an account X-Wing key."""

    return hashlib.sha256(bytes(public_key)).hexdigest()


def _aead_key(prefix: str, shared_secret: bytes, ct: bytes) -> bytes:
    salt = hashlib.sha256(prefix.encode("ascii") + ct).digest()
    return HKDF(algorithm=hashes.SHA256(), length=32, salt=salt, info=_INFO).derive(shared_secret)


def _aad(prefix: str, binding: bytes) -> bytes:
    return prefix.encode("ascii") + b"\x00" + binding


def _assemble(prefix: str, public_key: bytes, binding: bytes, plaintext: bytes,
              shared_secret: bytes, ct: bytes, nonce: bytes) -> str:
    ciphertext = AESGCM(_aead_key(prefix, shared_secret, ct)).encrypt(nonce, plaintext, _aad(prefix, binding))
    outer = json.dumps({
        "v": 2, "kem": KEM_ID, "key_id": pq_key_id(public_key), "ct": _b64(ct),
        "nonce": _b64(nonce), "ciphertext": _b64(ciphertext),
    }, separators=(",", ":")).encode("utf-8")
    envelope = prefix + _b64(outer)
    if len(envelope) > MAX_ENVELOPE_LENGTH:
        raise PqCryptoError("Post-quantum envelope too large")
    return envelope


def pq_seal(prefix: str, public_key: bytes, binding: bytes, plaintext: bytes) -> str:
    """Seal ``plaintext`` to an X-Wing public key under ``binding``."""

    shared_secret, ct = xwing_encapsulate(public_key)
    return _assemble(prefix, bytes(public_key), binding, plaintext, shared_secret, ct, os.urandom(12))


def _parse(prefix: str, envelope: object) -> dict[str, object]:
    if not isinstance(envelope, str) or len(envelope) > MAX_ENVELOPE_LENGTH or not envelope.startswith(prefix):
        raise PqCryptoError("Invalid post-quantum envelope")
    try:
        outer = json.loads(_unb64(envelope[len(prefix):]).decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise PqCryptoError("Invalid post-quantum envelope") from error
    if (not isinstance(outer, dict) or set(outer) != _OUTER_FIELDS or type(outer["v"]) is not int
            or outer["v"] != 2 or outer["kem"] != KEM_ID):
        raise PqCryptoError("Invalid post-quantum envelope version or fields")
    return outer


def pq_envelope_key_id(prefix: str, envelope: str) -> str:
    """Return the recipient key ID named in an envelope without opening it."""

    key_id = _parse(prefix, envelope)["key_id"]
    if not isinstance(key_id, str):
        raise PqCryptoError("Invalid post-quantum envelope")
    return key_id


def pq_open(prefix: str, seed: bytes, binding: bytes, envelope: str) -> bytes:
    """Open an envelope with the recipient seed; returns plaintext only when the AEAD authenticates it."""

    outer = _parse(prefix, envelope)
    if outer["key_id"] != pq_key_id(xwing_public_key(seed)):
        raise PqCryptoError("Post-quantum envelope addressed to another key")
    ct, nonce, ciphertext = _unb64(outer["ct"]), _unb64(outer["nonce"]), _unb64(outer["ciphertext"])
    if len(nonce) != 12 or len(ciphertext) < 16:
        raise PqCryptoError("Invalid post-quantum envelope")
    shared_secret = xwing_decapsulate(seed, ct)
    try:
        return AESGCM(_aead_key(prefix, shared_secret, ct)).decrypt(nonce, ciphertext, _aad(prefix, binding))
    except InvalidTag as error:
        raise PqCryptoError("Post-quantum envelope authentication failed") from error
