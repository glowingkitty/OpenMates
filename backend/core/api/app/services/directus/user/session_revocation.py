"""Directus-independent refresh credential revocation for first-party sessions."""

import httpx

from backend.core.api.app.services.data_layer_client import LoopBoundClient, create_client

_REVOCATION_PREFIX = "/internal/v1/session-revocation"


def create_session_revocation_client() -> LoopBoundClient | None:
    """Keep revocation credential authority apart from issuing sessions."""
    return create_client("OPENMATES_SESSION_REVOCATION_BACKEND", "OPENMATES_DATA_SESSION_REVOCATION_TOKEN")


async def revoke_refresh_credential(client: LoopBoundClient, refresh_token: str) -> tuple[bool, str]:
    try:
        response = await client.post(f"{_REVOCATION_PREFIX}/credential", json={"refresh_token": refresh_token})
    except httpx.TransportError:
        return False, "Logout service unavailable"
    if response.status_code != 204:
        return False, "Logout failed to revoke the session"
    return True, "Logout successful"


async def revoke_account_credentials(client: LoopBoundClient, user_id: str) -> tuple[bool, str]:
    try:
        response = await client.post(f"{_REVOCATION_PREFIX}/account", json={"user_id": user_id})
        response.raise_for_status()
        decoded = response.json()
    except (httpx.HTTPError, ValueError):
        return False, "Logout service unavailable"
    data = decoded.get("data") if isinstance(decoded, dict) else None
    revoked = data.get("revoked") if isinstance(data, dict) else None
    if type(revoked) is not int or revoked < 0:
        return False, "Logout service returned an invalid revocation count"
    return True, f"All {revoked} sessions logged out" if revoked else "No active sessions to logout"
