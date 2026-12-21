"""Verify first-party access tokens and resolve only the authenticated identity."""

import os
from functools import lru_cache

import httpx
import jwt

from backend.core.api.app.services.data_layer_client import LoopBoundClient, create_client


@lru_cache(maxsize=1)
def native_account_identity_client() -> LoopBoundClient | None:
    """Use owner-scoped token verification when its separate setting is enabled."""
    return create_client("OPENMATES_ACCOUNT_ACCESS_IDENTITY_BACKEND", "OPENMATES_DATA_ACCOUNT_ACCESS_IDENTITY_TOKEN")


async def resolve_account_identity(client: LoopBoundClient, token: str) -> tuple[bool, dict[str, str] | None]:
    """Validate the existing issuer and check token-backed sessions in Postgres."""
    try:
        candidate = jwt.decode(token, options={"verify_signature": False})
    except jwt.InvalidTokenError:
        candidate = {}
    if candidate.get("iss") == "directus":
        signing_key = os.getenv("DIRECTUS_SECRET")
        if not signing_key:
            return False, None
        try:
            claims = jwt.decode(
                token, signing_key, algorithms=["HS256", "HS384", "HS512"], issuer="directus",
                options={"verify_aud": False},
            )
        except jwt.InvalidTokenError:
            return False, None
        if (
            "role" not in claims or not isinstance(claims.get("app_access"), bool)
            or not isinstance(claims.get("admin_access"), bool)
            or ("session" in claims and not isinstance(claims["session"], str))
        ):
            return False, None
        body = {"credential": "signed", "account_id": claims.get("id"), "share_id": claims.get("share"),
                "session_token": claims.get("session")}
    else:
        if len(token.encode()) > 255:
            return False, None
        body = {"credential": "static", "token": token}

    response = await client.post("/internal/v1/account-access-identity", json=body)
    if response.status_code != 200:
        return False, None
    result = response.json().get("data")
    if not isinstance(result, dict) or set(result) not in ({"id"}, {"share"}):
        return False, None
    if not all(isinstance(value, str) and value for value in result.values()):
        return False, None
    return True, result


async def read_login_account(
    legacy: httpx.AsyncClient, legacy_url: str, access_token: str, *, expected_account: str | None = None,
) -> tuple[int, dict]:
    """Resolve the self record for first-party accounts without CMS user read grants.

    The roleless account's self request returns its ID. Login loads the
    authorized application profile separately through the Items gateway.
    """
    native = native_account_identity_client()
    if native is None:
        response = await legacy.get(f"{legacy_url}/users/me", headers={"Authorization": f"Bearer {access_token}"})
        return response.status_code, response.json().get("data", {}) if response.status_code == 200 else {}
    valid, identity = await resolve_account_identity(native, access_token)
    if not valid or identity is None or not identity.get("id"):
        return 401, {}
    if expected_account is not None and identity["id"] != expected_account:
        return 401, {}
    return 200, identity
