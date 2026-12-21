"""Internal client for the durable supplier credit ledger."""

import os
from datetime import datetime, timezone
from decimal import Decimal
from functools import lru_cache
from typing import Any

import httpx

from backend.core.api.app.services.data_layer_client import LoopBoundClient, create_client, create_sync_client

_PATH = "/provider-spend-transaction/"
_MAX_MICROUSD = 1_000_000_000_000
_READS = frozenset({"list", "spend_history"})
_WRITES = frozenset({"create_pool", "reconcile_pool", "set_paid", "set_budget", "bind_key", "reserve", "settle"})


class ProviderSpendError(RuntimeError):
    """The supplier credit ledger rejected an operation or was unavailable."""


def utc_timestamp(value: datetime) -> str:
    """Encode an unambiguous UTC timestamp for the ledger."""
    if value.tzinfo is None:
        raise ValueError("A timezone is required")
    return value.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def microusd(usd: Decimal) -> int:
    """Convert a dollar amount to the ledger's integer unit."""
    if not usd.is_finite() or not 0 <= usd <= Decimal(_MAX_MICROUSD) / 1_000_000:
        raise ValueError("USD amount is out of range")
    scaled = int(usd * 1_000_000)
    if usd != Decimal(scaled) / 1_000_000:
        raise ValueError("USD amounts must have at most six decimal places")
    return scaled


def spend_managed(key_id: str) -> bool:
    """Return whether runtime requests using this key must reserve supplier spend."""
    return key_id in {
        item.strip() for item in os.environ.get("OPENMATES_PROVIDER_SPEND_MANAGED_KEYS", "").split(",")
    }


def _request(operation: str, data: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    token = os.environ.get("INTERNAL_API_SHARED_TOKEN")
    if not token:
        raise ProviderSpendError("Provider spend service token is unavailable")
    base_url = os.environ.get("CMS_URL", "http://cms:8055").rstrip("/")
    return base_url + _PATH, {
        "headers": {"X-Internal-Service-Token": token},
        "json": {"operation": operation, "data": {"protocol_version": 1, **data}},
        "follow_redirects": False,
    }


def _native_path(operation: str) -> tuple[str, str] | None:
    if os.getenv("OPENMATES_PROVIDER_SPEND_BACKEND", "directus") == "directus":
        return None
    if operation in _READS:
        return f"/internal/v1/provider-spend-reads/{operation}", "OPENMATES_DATA_PROVIDER_SPEND_READ_TOKEN"
    if operation in _WRITES:
        return f"/internal/v1/provider-spend-writes/{operation}", "OPENMATES_DATA_PROVIDER_SPEND_WRITE_TOKEN"
    raise ProviderSpendError("Provider spend ledger rejected the request (invalid_operation)")


@lru_cache(maxsize=2)
def _native_async(credential: str) -> LoopBoundClient:
    client = create_client("OPENMATES_PROVIDER_SPEND_BACKEND", credential)
    if client is None:
        raise ProviderSpendError("Provider spend ledger is unavailable")
    return client


@lru_cache(maxsize=2)
def _native_sync(credential: str) -> httpx.Client:
    client = create_sync_client("OPENMATES_PROVIDER_SPEND_BACKEND", credential)
    if client is None:
        raise ProviderSpendError("Provider spend ledger is unavailable")
    return client


def _response(response: httpx.Response) -> dict[str, Any]:
    try:
        payload = response.json()
    except ValueError as exc:
        raise ProviderSpendError("Provider spend ledger is unavailable") from exc
    if not isinstance(payload, dict):
        raise ProviderSpendError("Provider spend ledger returned an invalid response")
    if response.status_code != 200:
        error = payload.get("error")
        code = error.get("code") if isinstance(error, dict) else None
        if not isinstance(code, str) or not code.replace("_", "").isalnum() or len(code) > 64:
            code = "transaction_failed"
        raise ProviderSpendError(f"Provider spend ledger rejected the request ({code})")
    result = payload.get("data")
    if not isinstance(result, dict):
        raise ProviderSpendError("Provider spend ledger returned invalid data")
    return result


class ProviderSpendLedger:
    """Call the selected private supplier credit ledger."""

    def __init__(self, client: httpx.AsyncClient) -> None:
        self.client = client

    async def execute(self, operation: str, **data: Any) -> dict[str, Any]:
        """Run an accounting operation; never retry a dispatch reservation."""
        try:
            if (route := _native_path(operation)) is not None:
                path, credential = route
                return _response(await _native_async(credential).post(path, json={"protocol_version": 1, **data}))
            url, request = _request(operation, data)
            return _response(await self.client.post(url, **request))
        except httpx.HTTPError as exc:
            raise ProviderSpendError("Provider spend ledger is unavailable") from exc


def execute_sync(client: httpx.Client, operation: str, **data: Any) -> dict[str, Any]:
    """Run the same transaction protocol from synchronous SDK boundaries."""
    try:
        if (route := _native_path(operation)) is not None:
            path, credential = route
            return _response(_native_sync(credential).post(path, json={"protocol_version": 1, **data}))
        url, request = _request(operation, data)
        return _response(client.post(url, **request))
    except httpx.HTTPError as exc:
        raise ProviderSpendError("Provider spend ledger is unavailable") from exc
