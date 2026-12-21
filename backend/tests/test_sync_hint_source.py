# contract-test-file: infrastructure
"""Both sync receivers must authenticate their own source before publishing."""

from secrets import token_hex
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.core.api.app.routes import chat_sync_feed, task_sync_hints
from backend.core.api.app.utils import internal_auth


@pytest.mark.parametrize("backend", ["directus", "rust"])
def test_only_the_selected_authenticated_source_publishes(monkeypatch, backend):
    legacy_key, listener_key = token_hex(32), token_hex(32)
    monkeypatch.setattr(internal_auth, "INTERNAL_API_SHARED_TOKEN", legacy_key)
    monkeypatch.setenv("OPENMATES_DATA_SYNC_HINTS_TOKEN", listener_key)
    monkeypatch.setenv("OPENMATES_SYNC_HINTS_BACKEND", backend)
    app = FastAPI()
    app.include_router(chat_sync_feed.internal_router)
    app.include_router(chat_sync_feed.rust_hint_router)
    app.include_router(task_sync_hints.legacy_router)
    app.include_router(task_sync_hints.rust_hint_router)
    app.state.chat_sync_feed = AsyncMock()
    app.state.cache_service = AsyncMock()
    scope = "team:" + "a" * 64
    inputs = {
        "/internal/chat-sync/changed": {"hints": [{"scope": scope, "revision": "41"}]},
        "/internal/task-sync/changed": {"scopes": [scope, scope]},
    }

    with TestClient(app) as client:
        for path, body in inputs.items():
            native = f"{path}/rust"
            assert client.post(native, json=body, headers={"X-Internal-Service-Token": legacy_key}).status_code == 401
            assert client.post(path, json=body, headers={"X-Sync-Hints-Token": listener_key}).status_code == 401
            old_response = client.post(path, json=body, headers={"X-Internal-Service-Token": legacy_key})
            new_response = client.post(native, json=body, headers={"X-Sync-Hints-Token": listener_key})
            assert old_response.status_code == new_response.status_code == 200
            assert old_response.json() == {"accepted": backend == "directus"}
            assert new_response.json() == {"accepted": backend == "rust"}

    app.state.chat_sync_feed.publish_hints.assert_awaited_once_with([{"scope": scope, "revision": 41}])
    app.state.cache_service.publish_event.assert_awaited_once_with(f"project_task_sync:{scope}", {"changed": True})
