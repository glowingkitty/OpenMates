"""Routing of the chat hot reads between Directus and the private Rust data service."""
# contract-test-file: infrastructure

import httpx
import pytest

from backend.core.api.app.services.chat_sync_feed_service import ChatSyncFeedService
from backend.core.api.app.services.directus.chat_methods import ChatMethods

TOKEN = "a" * 64


class _Directus:
    base_url = "http://directus:8055"

    def __init__(self):
        self.calls = []

    async def _make_api_request(self, method, url, **kwargs):
        self.calls.append((method, url, kwargs))
        return httpx.Response(200, json={"data": {"messages": [], "cursor": "e:1|e:2"}})


def _rust_env(monkeypatch, switch, credential):
    monkeypatch.setenv(switch, "rust")
    monkeypatch.setenv(credential, TOKEN)
    monkeypatch.setenv("OPENMATES_DATA_URL", "http://data:8073")


def _methods(directus):
    methods = ChatMethods.__new__(ChatMethods)
    methods.directus_service = directus
    return methods


@pytest.mark.asyncio
async def test_message_window_defaults_to_directus(monkeypatch):
    monkeypatch.delenv("OPENMATES_CHAT_MESSAGE_WINDOW_BACKEND", raising=False)
    monkeypatch.setenv("INTERNAL_API_SHARED_TOKEN", "internal")
    directus = _Directus()
    assert await _methods(directus)._fetch_message_window_rows("c1", direction="latest", limit=5) == []
    assert directus.calls[0][1].endswith("/chat-archive-transaction")
    assert directus.calls[0][2]["headers"] == {"X-Internal-Service-Token": "internal"}


@pytest.mark.asyncio
async def test_message_window_rust_switch_posts_same_body_without_directus(monkeypatch):
    _rust_env(monkeypatch, "OPENMATES_CHAT_MESSAGE_WINDOW_BACKEND", "OPENMATES_DATA_CHAT_MESSAGE_WINDOW_TOKEN")
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"data": {"messages": []}})

    directus = _Directus()
    methods = _methods(directus)
    client = methods._message_window_client()
    assert client is not None
    # Set before first use: the client of this event loop is created on first access.
    client._client_kwargs["transport"] = httpx.MockTransport(handler)
    assert client.headers["Authorization"] == f"Bearer {TOKEN}"
    await methods._fetch_message_window_rows("c1", direction="before", limit=3, cursor_timestamp=7)
    assert seen[0].url.path == "/internal/v1/chat-message-window/read"
    assert b'"operation":"hot_message_window"' in seen[0].content.replace(b" ", b"")
    assert directus.calls == []


@pytest.mark.asyncio
async def test_sync_feed_defaults_to_directus(monkeypatch):
    monkeypatch.delenv("OPENMATES_CHAT_SYNC_FEED_BACKEND", raising=False)
    monkeypatch.setenv("INTERNAL_API_SHARED_TOKEN", "internal")
    directus = _Directus()
    service = ChatSyncFeedService(directus, None, None)
    assert (await service._call("clock", {"scope": "s"}))["cursor"] == "e:1|e:2"
    assert directus.calls[0][1].endswith("/chat-sync/clock")


@pytest.mark.asyncio
async def test_sync_feed_rust_switch_uses_private_route_and_never_falls_back(monkeypatch):
    _rust_env(monkeypatch, "OPENMATES_CHAT_SYNC_FEED_BACKEND", "OPENMATES_DATA_CHAT_SYNC_FEED_TOKEN")
    directus = _Directus()
    service = ChatSyncFeedService(directus, None, None)
    assert service.rust_feed is not None
    service.rust_feed._client_kwargs["transport"] = httpx.MockTransport(lambda request: httpx.Response(503, json={"error": "chat_sync_read_failed"}))
    with pytest.raises(Exception, match="sync_deferred"):
        await service._call("changes", {"scope": "s"})
    assert directus.calls == []


def test_invalid_switch_value_is_rejected(monkeypatch):
    monkeypatch.setenv("OPENMATES_CHAT_SYNC_FEED_BACKEND", "sqlite")
    with pytest.raises(ValueError):
        ChatSyncFeedService(_Directus(), None, None)
