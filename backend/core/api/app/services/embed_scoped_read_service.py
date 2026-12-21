"""Internal typed-UUID continuation reads for already authorized embed scopes."""

import os
from functools import lru_cache
from typing import Any

from backend.core.api.app.services.data_layer_client import LoopBoundClient, create_client


@lru_cache(maxsize=1)
def _rust_reader() -> LoopBoundClient | None:
    return create_client("OPENMATES_EMBED_SCOPED_READ_BACKEND", "OPENMATES_DATA_EMBED_SCOPED_READ_TOKEN")


async def _legacy_response(directus: Any, request: dict[str, Any]):
    # Directus's UUID filter validator rejects REST _lt/_gt. Its internal
    # extension compares PostgreSQL UUIDs without changing public cursors.
    token = os.getenv("INTERNAL_API_SHARED_TOKEN")
    if not token:
        raise RuntimeError("INTERNAL_API_SHARED_TOKEN is required for embed continuation")
    return await directus._make_api_request(
        "POST", f"{directus.base_url.rstrip('/')}/embed-version-transaction/scoped-read",
        headers={"X-Internal-Service-Token": token}, json=request,
    )


async def read_embed_uuid_page(directus: Any, request: dict[str, Any]) -> list[dict[str, Any]]:
    reader = _rust_reader()
    if reader is not None:
        response = await reader.post("/internal/v1/embed-scoped-read", json=request, timeout=3.0)
    else:
        response = await _legacy_response(directus, request)
    response.raise_for_status()
    payload = response.json()
    rows = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(rows, list):
        raise RuntimeError("Embed continuation page unavailable")
    return rows
