"""Select the single active source for private PostgreSQL sync hints."""

import hmac
import os
from string import hexdigits

from fastapi import HTTPException, Request


def uses_rust_sync_hints() -> bool:
    """Choose one receiver source for chat and Project Task hints."""
    setting = os.getenv("OPENMATES_SYNC_HINTS_BACKEND", "directus")
    if setting not in {"directus", "rust"}:
        raise HTTPException(status_code=503, detail="invalid_sync_hint_backend")
    return setting == "rust"


async def require_rust_sync_hint_token(request: Request) -> None:
    """Authenticate the listener without conferring the shared internal API authority."""
    configured = os.getenv("OPENMATES_DATA_SYNC_HINTS_TOKEN")
    if not configured or len(configured) != 64 or any(char not in hexdigits for char in configured):
        raise HTTPException(status_code=503, detail="sync_hint_token_unavailable")
    supplied = request.headers.get("x-sync-hints-token", "")
    if not supplied.isascii() or not hmac.compare_digest(configured, supplied):
        raise HTTPException(status_code=401, detail="invalid_sync_hint_token")
