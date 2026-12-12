"""Print the OpenMates cloud key state of this self-hosted instance as one JSON line.

Run inside the api container by `openmates server ai status`:

    python -m backend.shared.providers.openmates_cloud.status

Output contract (read by frontend/packages/openmates-cli/src/serverCloudKey.ts):
`{"configured", "state", "message", "credits", "key"}` where state is one of
ok, not_configured, invalid_key, device_not_approved, missing_scope,
insufficient_credits, rate_limited, unavailable, and `key` carries the cloud's
`credit_limit`, `spent_credits` and `remaining_credits`. The API key itself is
never printed.
"""

from __future__ import annotations

import asyncio
import json
from typing import Any, Optional

import httpx

from backend.shared.providers.openmates_cloud.client import (
    OpenMatesCloudError,
    classify_error,
    cloud_enabled,
    load_cloud_settings,
    record_cloud_result,
)

STATUS_PATH = "/v1/api-key/status"


def _result(state: str, message: str, credits: Optional[int] = None,
            key: Optional[dict[str, Any]] = None, configured: bool = True) -> dict[str, Any]:
    return {"configured": configured, "state": state, "message": message,
            "credits": credits, "key": key}


async def read_status(secrets_manager: Any, transport: Optional[httpx.AsyncBaseTransport] = None) -> dict[str, Any]:
    """Ask the cloud about this instance's key; every failure becomes a fixed admin message."""
    if not cloud_enabled():
        return _result("not_configured", "This is the official cloud; no OpenMates key is used.", configured=False)
    settings = await load_cloud_settings(secrets_manager)
    if settings is None:
        return _result("not_configured", "No OpenMates API key is configured.", configured=False)
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(15.0, connect=5.0), transport=transport) as client:
            response = await client.get(settings.url(STATUS_PATH), headers=settings.headers())
    except httpx.HTTPError:
        error = OpenMatesCloudError("unavailable", None)
        return _result(error.kind, error.user_message)
    if response.status_code >= 400:
        error = classify_error(response.status_code, response.content)
        await record_cloud_result(error)
        return _result(error.kind, error.user_message)
    try:
        body = response.json()
    except ValueError:
        return _result("unavailable", "The OpenMates cloud returned an unreadable answer.")
    await record_cloud_result(None)
    credits = body.get("credits") if isinstance(body.get("credits"), int) else None
    key = body.get("key") if isinstance(body.get("key"), dict) else None
    return _result("ok", "The OpenMates API key works and this server is approved.", credits, key)


async def _main() -> dict[str, Any]:
    from backend.core.api.app.utils.secrets_manager import SecretsManager

    secrets_manager = SecretsManager()
    await secrets_manager.initialize()
    try:
        return await read_status(secrets_manager)
    finally:
        close = getattr(secrets_manager, "aclose", None)
        if close is not None:
            await close()


if __name__ == "__main__":
    print(json.dumps(asyncio.run(_main())))
