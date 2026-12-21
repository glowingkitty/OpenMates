"""Open first-party cookie sessions through the independently scoped data workload."""

import os
import re
from dataclasses import dataclass, field
from functools import lru_cache

import httpx

from backend.core.api.app.services.data_layer_client import LoopBoundClient, create_client
from backend.core.api.app.services.directus.account_session_refresh_client import mint_first_party_access_token


@lru_cache(maxsize=1)
def native_login_client() -> LoopBoundClient | None:
    """Keep the legacy cookie path available through one setting."""
    return create_client("OPENMATES_ACCOUNT_SESSION_LOGIN_BACKEND", "OPENMATES_DATA_ACCOUNT_SESSION_LOGIN_TOKEN")


@dataclass(frozen=True)
class CookieLogin:
    """Credentials for the existing sign-in flow to send after its policy checks."""

    status_code: int
    access_token: str | None = None
    cookies: dict[str, str] = field(default_factory=dict)


async def open_cookie_session(legacy_client: httpx.AsyncClient, legacy_url: str, email: str, password: str) -> CookieLogin:
    """Preserve the session credentials expected by the existing sign-in callers."""
    body = {"email": email, "password": password}
    native = native_login_client()
    if native is None:
        legacy = await legacy_client.post(f"{legacy_url}/auth/login", json={**body, "mode": "cookie"})
        if legacy.status_code != 200:
            return CookieLogin(legacy.status_code)
        return CookieLogin(200, legacy.json().get("data", {}).get("access_token"), dict(legacy.cookies))

    signing_key = os.getenv("DIRECTUS_SECRET")
    if not signing_key:
        return CookieLogin(503)
    response = await native.post("/internal/v1/account-session-login", json=body)
    if response.status_code != 200:
        return CookieLogin(response.status_code)
    result = response.json()
    refresh = result.get("refresh_token")
    if not isinstance(refresh, str) or re.fullmatch(r"[A-Za-z0-9_-]{64}", refresh) is None:
        return CookieLogin(503)
    return CookieLogin(200, mint_first_party_access_token(result, signing_key), {"directus_refresh_token": refresh})
