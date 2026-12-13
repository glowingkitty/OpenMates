"""Private Rust adapter for Daily Inspiration reads during the Directus transition."""

import logging
import os
import re
from typing import Any

import httpx

logger = logging.getLogger(__name__)


def create_inspiration_data_client() -> httpx.AsyncClient | None:
    """Choose the existing or Rust read path once per backend service instance."""
    return _create_client("OPENMATES_INSPIRATION_DEFAULTS_BACKEND", "OPENMATES_DATA_INSPIRATIONS_TOKEN")


def create_inspiration_write_client() -> httpx.AsyncClient | None:
    """Provision the separate curation writer only on workloads configured for it."""
    return _create_client("OPENMATES_INSPIRATION_DEFAULTS_WRITE_BACKEND", "OPENMATES_DATA_INSPIRATIONS_WRITE_TOKEN")


def _create_client(switch: str, credential: str) -> httpx.AsyncClient | None:
    backend = os.getenv(switch, "directus")
    if backend == "directus":
        return None
    if backend != "rust":
        raise ValueError(f"Invalid value for {switch}")

    url = os.getenv("OPENMATES_DATA_URL")
    token = os.getenv(credential, "")
    if not url or not re.fullmatch(r"[a-fA-F0-9]{64}", token):
        raise ValueError(f"Rust inspiration access requires a service URL and {credential}")
    service_url = httpx.URL(url)
    if (
        service_url.scheme not in {"http", "https"} or not service_url.host
        or service_url.userinfo or service_url.query or service_url.fragment
        or service_url.path != "/"
    ):
        raise ValueError("Rust inspiration reads require a bare internal service origin")
    return httpx.AsyncClient(
        base_url=service_url,
        headers={"Authorization": f"Bearer {token}"},
        timeout=6.0,
        trust_env=False,
    )


async def read_inspiration_records(
    client: httpx.AsyncClient, path: str, params: dict[str, str | int], limit: int,
) -> list[dict[str, Any]]:
    """Keep the caller's empty-result contract for a failed or invalid response."""
    try:
        response = await client.get(path, params=params)
        response.raise_for_status()
        items = response.json()
    except (httpx.HTTPError, ValueError) as error:
        logger.warning("Rust inspiration read failed: %s", type(error).__name__)
        return []
    if not isinstance(items, list) or len(items) > limit or not all(
        isinstance(item, dict) for item in items
    ):
        logger.warning("Rust inspiration read returned an invalid response")
        return []
    return items
