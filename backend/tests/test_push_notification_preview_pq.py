"""Hybrid X-Wing APNs previews (plan post-quantum-hybrid D8).

A device that registered `notification_pq_public_key` gets its preview sealed
as xwing-aesgcm-v2; the test opens it with the device seed exactly as the
notification extension will, and checks the classical fallback.
"""
import base64
import json

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import x25519
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from backend.core.api.app.services.push_notification_service import (
    APNS_PQ_ENCRYPTION_INFO, APNS_PQ_ENCRYPTION_VERSION, PushNotificationService,
    valid_notification_pq_public_key,
)
from backend.shared.python_utils import xwing


def encode(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).decode().rstrip("=")


def decode(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


SEED = bytes(range(32))
CLASSICAL = encode(x25519.X25519PrivateKey.generate().public_key().public_bytes_raw())


def subscription(**extra):
    return {"notification_public_key": CLASSICAL, "encryption_version": "x25519-aesgcm-v1", **extra}


# contract-test: direct surface=rest_api assertions=apple-notifications.payload.post-quantum-preview
def test_a_device_with_an_xwing_key_gets_a_hybrid_preview_it_can_open():
    pq_key = encode(xwing.public_key(SEED))
    sealed = PushNotificationService()._build_encrypted_apns_payload(
        subscription(notification_pq_public_key=pq_key), "Your trip plan is ready.", title="Lisbon trip")
    assert sealed["version"] == APNS_PQ_ENCRYPTION_VERSION and set(sealed) == {"version", "ct", "nonce", "ciphertext"}
    secret = xwing.decapsulate(SEED, decode(sealed["ct"]))
    key = HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=APNS_PQ_ENCRYPTION_INFO).derive(secret)
    content = json.loads(AESGCM(key).decrypt(decode(sealed["nonce"]), decode(sealed["ciphertext"]), None))
    assert content["title"] == "Lisbon trip" and "Your trip plan is ready." in content["body"]
    assert len(json.dumps(sealed).encode()) < 4096


# contract-test: direct surface=rest_api assertions=apple-notifications.payload.post-quantum-preview
def test_without_a_valid_xwing_key_the_classical_preview_is_kept():
    for extra in ({}, {"notification_pq_public_key": encode(b"x" * 32)}):
        sealed = PushNotificationService()._build_encrypted_apns_payload(subscription(**extra), "Hello there.")
        assert sealed["version"] == "x25519-aesgcm-v1" and "ephemeral_public_key" in sealed
    assert valid_notification_pq_public_key(encode(xwing.public_key(SEED)))
    assert not valid_notification_pq_public_key(encode(xwing.public_key(SEED)) + "=")
    assert not valid_notification_pq_public_key(None)
