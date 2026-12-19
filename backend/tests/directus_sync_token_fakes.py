"""Test doubles for the process-wide Directus admin token (sync_admin_token)."""
from __future__ import annotations

from typing import Any

from backend.core.api.app.services.directus import sync_admin_token


class FakeTokenCache:
    """In-memory stand-in for the shared cache, with the redis calls the module uses."""

    def __init__(self) -> None:
        self.values: dict[str, Any] = {}
        self.ttls: dict[str, int | None] = {}

    def get(self, key: str) -> Any:
        return self.values.get(key)

    def set(self, key: str, value: Any, ex: int | None = None) -> None:
        self.values[key] = value
        self.ttls[key] = ex

    def delete(self, key: str) -> None:
        self.values.pop(key, None)


def reset_shared_token(monkeypatch, cache: FakeTokenCache | None = None) -> FakeTokenCache:
    """Start a test with no cached, local or rejected token and a fake cache."""
    fake = cache or FakeTokenCache()
    monkeypatch.setattr(sync_admin_token, "_local_token", None)
    monkeypatch.setattr(sync_admin_token, "_local_until", 0.0)
    monkeypatch.setattr(sync_admin_token, "_rejected_static", set())
    monkeypatch.setattr(sync_admin_token, "_cache", lambda: fake)
    return fake
