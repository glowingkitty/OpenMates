"""Daily Brave Search request counter per environment.

Every real HTTP attempt to Brave is counted in the shared cache under
``brave_usage:<environment>:<UTC day>`` (total attempts, billable 2xx answers,
attempts per key label and per status). No query text and no key material is
stored: keys appear only as their configuration label (``vault:brave:default``).

Billable answers drive two guards:
- an operator alert at ``BRAVE_DAILY_ALERT_PERCENT`` (default 80) of the daily
  limit and again at the limit, once per environment and day;
- outside production a hard cap: once the day's billable answers reach the
  limit, further requests are refused before they reach Brave. Production is
  never capped so real users keep search; it only alerts.

``BRAVE_DAILY_REQUEST_LIMIT`` overrides the default limit (production 3000,
every other environment 150). Architecture: docs/architecture/apps/web-search.md.
"""

from __future__ import annotations

import logging
import os
from datetime import datetime, timezone
from typing import Any, Optional

import httpx

logger = logging.getLogger(__name__)

PRODUCTION_ENVIRONMENTS = frozenset({"production", "prod"})
DEFAULT_PRODUCTION_DAILY_LIMIT = 3000
DEFAULT_NON_PRODUCTION_DAILY_LIMIT = 150
DEFAULT_ALERT_PERCENT = 80
USAGE_TTL_SECONDS = 40 * 86400
ALERT_FLAG_TTL_SECONDS = 2 * 86400


class BraveDailyLimitReached(httpx.RequestError):
    """A non-production environment used its daily Brave allowance; no request was sent."""


def server_environment() -> str:
    """Return the normalized environment name used for counters and key policy."""
    value = os.getenv("SERVER_ENVIRONMENT", "development").strip().lower() or "development"
    return "production" if value in PRODUCTION_ENVIRONMENTS else value


def is_production() -> bool:
    return server_environment() == "production"


def daily_limit() -> int:
    """Return the configured daily billable-request limit for this environment."""
    default = DEFAULT_PRODUCTION_DAILY_LIMIT if is_production() else DEFAULT_NON_PRODUCTION_DAILY_LIMIT
    raw = os.getenv("BRAVE_DAILY_REQUEST_LIMIT", "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError:
        logger.warning("BRAVE_DAILY_REQUEST_LIMIT is not an integer; using the default of %d", default)
        return default
    return max(value, 0)


def alert_threshold(limit: int) -> int:
    raw = os.getenv("BRAVE_DAILY_ALERT_PERCENT", "").strip()
    try:
        percent = int(raw) if raw else DEFAULT_ALERT_PERCENT
    except ValueError:
        percent = DEFAULT_ALERT_PERCENT
    percent = min(max(percent, 1), 100)
    return max(1, (limit * percent + 99) // 100)


def usage_key(environment: str, day: Optional[str] = None) -> str:
    day = day or datetime.now(timezone.utc).strftime("%Y-%m-%d")
    return f"brave_usage:{environment}:{day}"


def _as_int(value: Any) -> int:
    if value is None:
        return 0
    if isinstance(value, bytes):
        value = value.decode()
    return int(value)


async def ensure_daily_allowance(client: Any) -> None:
    """Refuse a request outside production once the day's billable limit is reached."""
    if client is None or is_production():
        return
    limit = daily_limit()
    billable = _as_int(await client.hget(usage_key(server_environment()), "billable"))
    if billable >= limit:
        raise BraveDailyLimitReached(
            f"Brave daily request limit reached on {server_environment()} ({billable}/{limit}); "
            "request not sent"
        )


async def record_attempt(client: Any, key_label: str, status_code: int) -> None:
    """Count one HTTP attempt and send the threshold alerts when a limit is crossed."""
    if client is None:
        return
    environment = server_environment()
    key = usage_key(environment)
    await client.hincrby(key, "total", 1)
    await client.hincrby(key, f"key:{key_label}", 1)
    await client.hincrby(key, f"status:{status_code}", 1)
    billable = None
    if 200 <= status_code < 300:
        billable = _as_int(await client.hincrby(key, "billable", 1))
    await client.expire(key, USAGE_TTL_SECONDS)
    if billable is None:
        return
    limit = daily_limit()
    for stage, threshold in (("limit", limit), ("warning", alert_threshold(limit))):
        if billable >= threshold:
            await _alert_once(client, environment, stage, billable, limit)
            break


async def _alert_once(client: Any, environment: str, stage: str, billable: int, limit: int) -> None:
    day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    flag = f"brave_usage_alert:{environment}:{day}:{stage}"
    if not await client.set(flag, "1", ex=ALERT_FLAG_TTL_SECONDS, nx=True):
        return
    action = (
        "Production keeps searching; check the Brave dashboard spend limit."
        if environment == "production"
        else "Further Brave requests are refused on this environment until tomorrow (UTC)."
        if stage == "limit"
        else "At the limit further Brave requests are refused on this environment until tomorrow (UTC)."
    )
    message = (
        f"Brave Search usage on {environment}: {billable} of {limit} daily requests used ({day} UTC). {action}"
    )
    logger.warning("[BRAVE_USAGE_ALERT] %s", message)
    await _send_discord_alert(environment, message)


async def _send_discord_alert(environment: str, message: str) -> None:
    from backend.core.api.app.services.operational_monitoring import (
        resolve_operational_environment,
        resolve_operations_discord_destination,
    )

    try:
        target = resolve_operational_environment(
            os.getenv("OPENMATES_DEPLOYMENT_MODE", ""), os.getenv("SERVER_ENVIRONMENT", "development"),
        )
    except RuntimeError:
        logger.warning("Brave usage alert has no operational environment; logged only")
        return
    webhook = resolve_operations_discord_destination(target, os.environ).get("url")
    if not webhook:
        logger.warning("Brave usage alert has no Discord webhook for %s; logged only", target)
        return
    try:
        async with httpx.AsyncClient(timeout=10.0) as http:
            response = await http.post(
                webhook, json={"content": message[:1900], "username": "OpenMates Operations"},
            )
        status = response.status_code
        if status >= 300:
            logger.warning("Brave usage alert delivery failed with HTTP %s", status)
    except httpx.HTTPError as exc:
        logger.warning("Brave usage alert delivery failed: %s", type(exc).__name__)
