"""Use the native refresh transaction with the existing access-token format."""

import os
import time
from functools import lru_cache
from typing import Any

import jwt

from backend.core.api.app.services.cache_config import ACCESS_TOKEN_TTL_SECONDS
from backend.core.api.app.services.data_layer_client import LoopBoundClient, create_client


@lru_cache(maxsize=1)
def native_refresh_client() -> LoopBoundClient | None:
    """Select the isolated refresh workload when its independent switch is enabled."""
    return create_client(
        "OPENMATES_ACCOUNT_SESSION_REFRESH_BACKEND", "OPENMATES_DATA_ACCOUNT_SESSION_REFRESH_TOKEN",
    )


def mint_first_party_access_token(result: dict[str, Any], signing_key: str) -> str:
    """Keep the issuer, claims and expiry understood by existing session callers."""
    now = int(time.time())
    return jwt.encode(
        {
            "id": result["id"],
            "role": result["role"],
            "app_access": result["app_access"],
            "admin_access": result["admin_access"],
            "iat": now,
            "exp": now + ACCESS_TOKEN_TTL_SECONDS,
            "iss": "directus",
        },
        signing_key,
        algorithm="HS256",
    )


async def refresh_with_rust(
    client: LoopBoundClient, previous_token: str,
) -> tuple[bool, dict[str, Any] | None, str]:
    """Rotate the credential in Rust and mint a compatible first-party access token."""
    from backend.core.api.app.utils.session_refresh import SessionRefreshUnavailable

    signing_key = os.getenv("DIRECTUS_SECRET")
    if not signing_key:
        raise SessionRefreshUnavailable()
    response = await client.post(
        "/internal/v1/account-session-refresh", json={"refresh_token": previous_token}, timeout=2.0,
    )
    if response.status_code in {401, 403}:
        return False, None, "Token refresh failed"
    if response.status_code != 200:
        raise SessionRefreshUnavailable()
    result = response.json()
    replacement = result["refresh_token"]
    if not isinstance(replacement, str) or not replacement or replacement == previous_token:
        raise SessionRefreshUnavailable()
    access_token = mint_first_party_access_token(result, signing_key)
    return True, {
        "cookies": {"directus_refresh_token": replacement},
        "data": {"access_token": access_token, "expires": ACCESS_TOKEN_TTL_SECONDS * 1000},
    }, "Token refreshed"
