"""Remote-safe app skills a self-hosted instance may run on the OpenMates cloud.

When a self-hosted instance has an OpenMates API key and no working local
provider for one of these skills, the skill runs on the official cloud through
the public developer route `POST /v1/apps/<app>/skills/<skill>`, billed to the
key owner. Only skills whose input is the user's request text are listed: never
a skill that reads instance data (memories, files, Projects, chats, embeds).

What leaves the instance is the skill's `requests` list with every internal
`_`-prefixed field removed; no user, chat, team, key or embed id is sent.
Design: docs/architecture/ai/self-host-openmates-cloud-key.md
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any, Optional

import httpx

from backend.shared.providers.openmates_cloud.client import (
    OpenMatesCloudError,
    OpenMatesCloudSettings,
    classify_error,
    load_cloud_settings,
    record_cloud_result,
)

logger = logging.getLogger(__name__)

# (app_id, skill_id) pairs that may run remotely. Their input is search text only.
# Add a skill only after checking it reads no instance data.
REMOTE_SAFE_SKILLS: frozenset[tuple[str, str]] = frozenset({
    ("web", "search"),
})
TASK_POLL_INTERVAL_SECONDS = 1.0
TASK_POLL_LIMIT_SECONDS = 90.0
REQUEST_TIMEOUT = httpx.Timeout(90.0, connect=10.0)

_transport_for_tests: Optional[httpx.AsyncBaseTransport] = None


def set_transport_for_tests(transport: Optional[httpx.AsyncBaseTransport]) -> None:
    global _transport_for_tests
    _transport_for_tests = transport


def is_remote_safe(app_id: str, skill_id: str) -> bool:
    return (app_id, skill_id) in REMOTE_SAFE_SKILLS


async def remote_skill_settings(app_id: str, skill_id: str, secrets_manager: Any) -> Optional[OpenMatesCloudSettings]:
    """Cloud settings when this skill may run remotely here; otherwise None."""
    if not is_remote_safe(app_id, skill_id) or secrets_manager is None:
        return None
    return await load_cloud_settings(secrets_manager)


def _public(value: Any) -> Any:
    """Drop internal `_` fields at every level."""
    if isinstance(value, dict):
        return {k: _public(v) for k, v in value.items() if not str(k).startswith("_")}
    if isinstance(value, list):
        return [_public(item) for item in value]
    return value


def remote_request_body(request_body: dict[str, Any]) -> dict[str, Any]:
    """Only the user's `requests` list, without internal fields."""
    requests = request_body.get("requests")
    if not isinstance(requests, list) or not requests:
        raise OpenMatesCloudError("unavailable", None, "Remote skills need a non-empty requests list")
    return {"requests": _public(requests)}


async def _poll_task(client: httpx.AsyncClient, settings: OpenMatesCloudSettings, task_id: str) -> Any:
    waited = 0.0
    while waited < TASK_POLL_LIMIT_SECONDS:
        response = await client.get(settings.url(f"/v1/tasks/{task_id}"), headers=settings.headers())
        if response.status_code >= 400:
            raise classify_error(response.status_code, response.content)
        body = response.json()
        status = str(body.get("status") or "").lower()
        if status in ("completed", "success", "succeeded"):
            return body.get("result") if "result" in body else body.get("data")
        if status in ("failed", "failure", "error", "cancelled"):
            raise OpenMatesCloudError("unavailable", response.status_code, "The remote skill task failed")
        await asyncio.sleep(TASK_POLL_INTERVAL_SECONDS)
        waited += TASK_POLL_INTERVAL_SECONDS
    raise OpenMatesCloudError("unavailable", None, "The remote skill task did not finish in time")


async def run_remote_skill(
    settings: OpenMatesCloudSettings, app_id: str, skill_id: str, request_body: dict[str, Any],
) -> dict[str, Any]:
    """Run one remote-safe skill on the cloud and return its result dict (the route's `data`)."""
    payload = remote_request_body(request_body)
    try:
        async with httpx.AsyncClient(timeout=REQUEST_TIMEOUT, transport=_transport_for_tests) as client:
            response = await client.post(settings.url(f"/v1/apps/{app_id}/skills/{skill_id}"),
                                         headers=settings.headers(), json=payload)
            if response.status_code >= 400:
                raise classify_error(response.status_code, response.content)
            body = response.json()
            if not body.get("success", True):
                raise OpenMatesCloudError("unavailable", response.status_code, "The remote skill failed")
            data = body.get("data")
            if isinstance(data, dict) and data.get("task_id") and "results" not in data:
                data = await _poll_task(client, settings, str(data["task_id"]))
    except httpx.HTTPError as exc:
        logger.error("Remote skill %s.%s could not reach the OpenMates cloud: %s", app_id, skill_id, type(exc).__name__)
        raise OpenMatesCloudError("unavailable", None, type(exc).__name__) from exc
    except ValueError as exc:
        raise OpenMatesCloudError("unavailable", None, "The OpenMates cloud returned an unreadable answer") from exc
    except OpenMatesCloudError as exc:
        await record_cloud_result(exc)
        raise
    if not isinstance(data, dict):
        raise OpenMatesCloudError("unavailable", None, "The remote skill returned no result")
    await record_cloud_result(None)
    logger.info("Remote skill %s.%s ran on the OpenMates cloud (credits=%s)", app_id, skill_id,
                body.get("credits_charged"))
    return data
