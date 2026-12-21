"""Shared App Store Connect signer for the Apple release helpers."""

import base64
import json
import os
import subprocess
import sys
import time

def require_env(name):
    value = os.environ.get(name)
    if not value:
        print(f"missing_env={name}")
        sys.exit(2)
    return value


def b64url(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def der_ecdsa_to_raw_jws_signature(der_signature):
    index = 2
    if der_signature[1] & 0x80:
        index = 2 + (der_signature[1] & 0x7F)
    r_length = der_signature[index + 1]
    r_start = index + 2
    r = der_signature[r_start:r_start + r_length].lstrip(b"\x00")
    s_index = r_start + r_length
    s_length = der_signature[s_index + 1]
    s_start = s_index + 2
    s = der_signature[s_start:s_start + s_length].lstrip(b"\x00")
    return r.rjust(32, b"\x00") + s.rjust(32, b"\x00")


def app_store_connect_jwt():
    now = int(time.time())
    key_path = os.path.expanduser(require_env("APP_STORE_CONNECT_API_KEY_PATH"))
    header = {"alg": "ES256", "kid": require_env("APP_STORE_CONNECT_API_KEY_ID"), "typ": "JWT"}
    payload = {"iss": require_env("APP_STORE_CONNECT_API_ISSUER_ID"), "iat": now, "exp": now + 1200, "aud": "appstoreconnect-v1"}
    signing_input = ".".join([
        b64url(json.dumps(header, separators=(",", ":")).encode("utf-8")),
        b64url(json.dumps(payload, separators=(",", ":")).encode("utf-8")),
    ])
    signer = subprocess.run(
        ["openssl", "dgst", "-sha256", "-sign", key_path, "-binary"],
        input=signing_input.encode("ascii"),
        capture_output=True,
        timeout=30,
        check=True,
    )
    return f"{signing_input}.{b64url(der_ecdsa_to_raw_jws_signature(signer.stdout))}"
