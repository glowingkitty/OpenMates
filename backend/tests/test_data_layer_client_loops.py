"""Rust data-layer clients stay usable across Celery's per-task event loops.

Each Celery chat task runs on a fresh event loop while the client factories are
cached; a connection pooled on the previous loop must never be reused.
"""
# contract-test-file: infrastructure

import asyncio

import httpx

from backend.core.api.app.services import data_layer_client

TOKEN = "a" * 64


def _client(monkeypatch):
    monkeypatch.setenv("SWITCH", "rust")
    monkeypatch.setenv("OPENMATES_DATA_URL", "http://data-layer:8073/")
    monkeypatch.setenv("TOKEN", TOKEN)
    return data_layer_client.create_client("SWITCH", "TOKEN")


def test_each_event_loop_gets_its_own_connection_pool(monkeypatch):
    client = _client(monkeypatch)
    seen = []

    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"loop": id(asyncio.get_running_loop())})

    transport = httpx.MockTransport(handler)
    client._client_kwargs["transport"] = transport

    async def one_task():
        inner = client._current()
        seen.append(inner)
        response = await client.get("/items/chats")
        assert response.status_code == 200
        assert response.request.headers["Authorization"] == f"Bearer {TOKEN}"
        assert client._current() is inner  # reused within the loop

    asyncio.run(one_task())
    asyncio.run(one_task())  # a second Celery task: new loop, must not reuse the first pool
    assert seen[0] is not seen[1]


def test_directus_switch_keeps_the_legacy_path(monkeypatch):
    monkeypatch.setenv("SWITCH", "directus")
    assert data_layer_client.create_client("SWITCH", "TOKEN") is None


def test_async_with_opens_and_closes_this_loops_client(monkeypatch):
    client = _client(monkeypatch)
    client._client_kwargs["transport"] = httpx.MockTransport(lambda request: httpx.Response(200, json={"ok": True}))

    async def use() -> tuple[int, bool]:
        async with client as inner:
            response = await inner.get("/items/chats")
        return response.status_code, inner.is_closed

    assert asyncio.run(use()) == (200, True)
    # The wrapper stays usable: the next loop gets a fresh client.
    assert asyncio.run(use()) == (200, True)

