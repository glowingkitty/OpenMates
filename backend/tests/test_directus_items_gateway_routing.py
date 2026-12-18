"""Item reads route to the Rust items gateway only when enabled, without Directus credentials."""
# contract-test-file: infrastructure
from unittest.mock import AsyncMock

import httpx
import pytest

from backend.core.api.app.services.directus import items_gateway_routing
from backend.core.api.app.services.directus.api_methods import _make_api_request

TOKEN = "a" * 64


def _service():
    service = type("Service", (), {})()
    service.max_retries = 3
    service.base_url = "http://cms:8055"
    service.ensure_auth_token = AsyncMock(return_value="directus-token")
    return service


def _gateway(monkeypatch, collections, requests):
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_BACKEND", "rust")
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_COLLECTIONS", collections)

    def handle(request):
        requests.append(request)
        return httpx.Response(200, json={"data": []})

    client = httpx.AsyncClient(
        base_url="http://data:8073",
        headers={"Authorization": f"Bearer {TOKEN}"},
        transport=httpx.MockTransport(handle),
    )
    monkeypatch.setattr(items_gateway_routing, "_client", client)
    return client


async def _directus_request(service, method, url, monkeypatch, **kwargs):
    seen = []

    def handle(request):
        seen.append(request)
        return httpx.Response(200, json={"data": []})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
        service._client = client
        await _make_api_request(service, method, url, **kwargs)
    return seen


@pytest.mark.asyncio
@pytest.mark.parametrize("method", ["GET", "SEARCH"])
async def test_enabled_collection_read_goes_to_gateway_with_service_token(monkeypatch, method):
    gateway_requests = []
    client = _gateway(monkeypatch, "embeds", gateway_requests)
    service = _service()
    seen = await _directus_request(
        service, method, "http://cms:8055/items/embeds/abc",
        monkeypatch, headers={"Authorization": "Bearer directus-admin"}, params={"fields": "id"},
    )
    await client.aclose()
    assert seen == []
    assert len(gateway_requests) == 1
    request = gateway_requests[0]
    assert str(request.url) == "http://data:8073/items/embeds/abc?fields=id"
    assert request.headers["Authorization"] == f"Bearer {TOKEN}"
    service.ensure_auth_token.assert_not_awaited()


@pytest.mark.asyncio
async def test_users_read_routes_through_directus_users_entry(monkeypatch):
    gateway_requests = []
    client = _gateway(monkeypatch, "directus_users", gateway_requests)
    await _directus_request(_service(), "GET", "http://cms:8055/users", monkeypatch)
    await client.aclose()
    assert [r.url.path for r in gateway_requests] == ["/users"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "method,url",
    [
        ("GET", "http://cms:8055/items/chats"),
        ("POST", "http://cms:8055/items/embeds"),
        ("PATCH", "http://cms:8055/items/embeds/abc"),
        ("GET", "http://cms:8055/roles"),
        ("GET", "http://cms:8055/server/ping"),
    ],
)
async def test_other_requests_stay_on_directus(monkeypatch, method, url):
    gateway_requests = []
    client = _gateway(monkeypatch, "embeds", gateway_requests)
    seen = await _directus_request(_service(), method, url, monkeypatch, headers={"Authorization": "Bearer x"})
    await client.aclose()
    assert gateway_requests == []
    assert len(seen) == 1


@pytest.mark.asyncio
async def test_default_backend_never_uses_gateway(monkeypatch):
    monkeypatch.delenv("OPENMATES_DATA_ITEMS_BACKEND", raising=False)
    seen = await _directus_request(_service(), "GET", "http://cms:8055/items/embeds", monkeypatch,
                                   headers={"Authorization": "Bearer x"})
    assert len(seen) == 1


@pytest.mark.asyncio
async def test_wildcard_routes_every_item_collection(monkeypatch):
    gateway_requests = []
    client = _gateway(monkeypatch, "*", gateway_requests)
    await _directus_request(_service(), "GET", "http://cms:8055/items/chats", monkeypatch)
    await client.aclose()
    assert len(gateway_requests) == 1


@pytest.mark.asyncio
async def test_gateway_failure_is_returned_not_retried_against_directus(monkeypatch):
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_BACKEND", "rust")
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_COLLECTIONS", "embeds")
    client = httpx.AsyncClient(base_url="http://data:8073",
                               transport=httpx.MockTransport(lambda r: httpx.Response(403, json={"errors": []})))
    monkeypatch.setattr(items_gateway_routing, "_client", client)
    service = _service()
    seen = await _directus_request(service, "GET", "http://cms:8055/items/embeds", monkeypatch)
    await client.aclose()
    assert seen == []


WRITE_TOKEN = "b" * 64


def _write_gateway(monkeypatch, write_collections, requests, status=200):
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_BACKEND", "rust")
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_COLLECTIONS", "*")
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS", write_collections)

    def handle(request):
        requests.append(request)
        return httpx.Response(status, json={"data": {"id": "x"}})

    client = httpx.AsyncClient(
        base_url="http://data:8073",
        headers={"Authorization": f"Bearer {WRITE_TOKEN}"},
        transport=httpx.MockTransport(handle),
    )
    monkeypatch.setattr(items_gateway_routing, "_write_client", client)
    return client


@pytest.mark.asyncio
@pytest.mark.parametrize("method", ["POST", "PATCH", "DELETE"])
async def test_listed_collection_write_goes_to_gateway_with_write_token(monkeypatch, method):
    gateway_requests = []
    client = _write_gateway(monkeypatch, "chats,messages", gateway_requests)
    seen = await _directus_request(
        _service(), method, "http://cms:8055/items/chats/abc",
        monkeypatch, headers={"Authorization": "Bearer directus-admin"}, json={"title": "t"},
    )
    await client.aclose()

    assert seen == []
    assert len(gateway_requests) == 1
    request = gateway_requests[0]
    assert request.method == method
    assert request.url.path == "/items/chats/abc"
    assert request.headers["authorization"] == f"Bearer {WRITE_TOKEN}"


@pytest.mark.asyncio
async def test_unlisted_collection_write_stays_on_directus(monkeypatch):
    gateway_requests = []
    client = _write_gateway(monkeypatch, "chats", gateway_requests)
    seen = await _directus_request(
        _service(), "POST", "http://cms:8055/items/invoices", monkeypatch, json={"a": 1},
    )
    await client.aclose()

    assert gateway_requests == []
    assert [request.url.path for request in seen] == ["/items/invoices"]


def test_wildcard_write_list_and_users_never_route(monkeypatch):
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_BACKEND", "rust")
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS", "*,directus_users")

    assert not items_gateway_routing.routes_to_gateway_write("POST", "http://cms:8055/items/chats", "http://cms:8055")
    assert not items_gateway_routing.routes_to_gateway_write("PATCH", "http://cms:8055/users/abc", "http://cms:8055")


def test_write_switch_off_keeps_directus(monkeypatch):
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_BACKEND", "directus")
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS", "chats")

    assert not items_gateway_routing.routes_to_gateway_write("DELETE", "http://cms:8055/items/chats/a", "http://cms:8055")


@pytest.mark.asyncio
async def test_gateway_write_error_is_not_retried_or_redirected_to_directus(monkeypatch):
    gateway_requests = []
    client = _write_gateway(monkeypatch, "chats", gateway_requests, status=503)
    service = _service()
    seen = await _directus_request(service, "POST", "http://cms:8055/items/chats", monkeypatch, json={})
    await client.aclose()

    assert seen == []
    assert len(gateway_requests) == 1
