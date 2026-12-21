"""Private Rust adapters for Daily Inspiration during the Directus transition."""

import logging
from typing import Any

import httpx

from backend.core.api.app.services.data_layer_client import create_client

logger = logging.getLogger(__name__)


def create_inspiration_data_client() -> httpx.AsyncClient | None:
    """Choose the existing or Rust read path once per backend service instance."""
    return create_client("OPENMATES_INSPIRATION_DEFAULTS_BACKEND", "OPENMATES_DATA_INSPIRATIONS_TOKEN")


def create_inspiration_write_client() -> httpx.AsyncClient | None:
    """Provision the separate curation writer only on workloads configured for it."""
    return create_client("OPENMATES_INSPIRATION_DEFAULTS_WRITE_BACKEND", "OPENMATES_DATA_INSPIRATIONS_WRITE_TOKEN")


def create_inspiration_audit_client() -> httpx.AsyncClient | None:
    """Provision the separate audit credential for scheduled and scripted removals."""
    return create_client("OPENMATES_INSPIRATION_AUDIT_DELETE_BACKEND", "OPENMATES_DATA_INSPIRATIONS_AUDIT_TOKEN")


def create_inspiration_counter_client() -> httpx.AsyncClient | None:
    """Provision the separate credential for interaction tracking."""
    return create_client(
        "OPENMATES_INSPIRATION_COUNTER_BACKEND", "OPENMATES_DATA_INSPIRATIONS_COUNTER_TOKEN"
    )


def create_inspiration_pool_writer() -> httpx.AsyncClient | None:
    """Provision the separate credential for publishing candidates and pruning the pool."""
    return create_client(
        "OPENMATES_INSPIRATION_POOL_WRITE_BACKEND", "OPENMATES_DATA_INSPIRATIONS_POOL_WRITE_TOKEN"
    )


def create_user_inspirations_reader() -> httpx.AsyncClient | None:
    """Provision the separate credential for reading personalized ciphertext."""
    return create_client(
        "OPENMATES_USER_INSPIRATIONS_READ_BACKEND", "OPENMATES_DATA_USER_INSPIRATIONS_TOKEN"
    )


def create_user_inspirations_open_writer() -> httpx.AsyncClient | None:
    """Provision the separate credential for opened-state metadata updates."""
    return create_client(
        "OPENMATES_USER_INSPIRATIONS_OPEN_BACKEND", "OPENMATES_DATA_USER_INSPIRATIONS_OPEN_TOKEN"
    )


def create_user_inspirations_writer() -> httpx.AsyncClient | None:
    """Provision the separate credential for ciphertext upserts and retention."""
    return create_client(
        "OPENMATES_USER_INSPIRATIONS_WRITE_BACKEND", "OPENMATES_DATA_USER_INSPIRATIONS_WRITE_TOKEN"
    )


async def read_inspiration_records(
    client: httpx.AsyncClient, path: str, params: dict[str, str | int], limit: int,
) -> list[dict[str, Any]]:
    """Keep the caller's empty-result contract for a failed or invalid response."""
    try:
        response = await client.get(path, params=params)
        response.raise_for_status()
        return _inspiration_records(response.json(), limit)
    except (httpx.HTTPError, ValueError) as error:
        logger.warning("Rust inspiration read failed: %s", type(error).__name__)
        return []


async def read_user_inspirations(
    client: httpx.AsyncClient, owner_hash: str, since: int | None, limit: int,
) -> list[dict[str, Any]]:
    """Send only the established owner hash and keep it out of the request URL."""
    try:
        response = await client.post(
            "/internal/v1/user-inspirations/list",
            json={"owner_hash": owner_hash, "since": since, "limit": limit},
        )
        response.raise_for_status()
        records = _inspiration_records(response.json(), limit)
        if any(record.get("hashed_user_id") != owner_hash for record in records):
            logger.warning("Rust personalized inspiration read returned an unexpected owner")
            return []
        return records
    except (httpx.HTTPError, ValueError) as error:
        logger.warning("Rust personalized inspiration read failed: %s", type(error).__name__)
        return []


def _inspiration_records(items: Any, limit: int) -> list[dict[str, Any]]:
    if not isinstance(items, list) or len(items) > limit or not all(
        isinstance(item, dict) for item in items
    ):
        logger.warning("Rust inspiration read returned an invalid response")  # sensitive-logging: allow - constant text and status only
        return []
    return items


async def write_inspiration_count(
    client: httpx.AsyncClient, path: str, payload: dict[str, Any], result_key: str, maximum: int,
) -> int:
    """Return the committed count without exposing internal credentials in logs."""
    result = await _post_inspiration(client, path, payload)
    if result is None:
        return 0
    count = result.get(result_key)
    if type(count) is not int or not 0 <= count <= maximum:
        logger.warning("Rust inspiration write returned an invalid row count")
        return 0
    return count


async def write_inspiration_record(
    client: httpx.AsyncClient, path: str, payload: dict[str, Any],
) -> dict[str, Any] | None:
    """Return the committed candidate or the existing duplicate."""
    result = await _post_inspiration(client, path, payload)
    if result is not None and not isinstance(result.get("id"), str):
        logger.warning("Rust inspiration write returned an invalid record")
        return None
    return result


async def _post_inspiration(
    client: httpx.AsyncClient, path: str, payload: dict[str, Any],
) -> dict[str, Any] | None:
    try:
        response = await client.post(path, json=payload)
        response.raise_for_status()
        result = response.json()
    except (httpx.HTTPError, ValueError) as error:
        logger.warning("Rust inspiration write failed: %s", type(error).__name__)
        return None
    if not isinstance(result, dict):
        logger.warning("Rust inspiration write returned an invalid response")  # sensitive-logging: allow - constant text and status only
        return None
    return result
