"""The mock-mode HTTP client keeps the environment proxy of an isolated stack."""
# contract-test-file: infrastructure

import httpcore
import pytest

from backend.shared.testing.caching_http_transport import create_http_client


def _pool(client):
    return client._transport._real_transport._pool


@pytest.mark.asyncio
async def test_mock_mode_client_routes_through_environment_proxy(monkeypatch):
    monkeypatch.setenv("MOCK_EXTERNAL_APIS", "true")
    monkeypatch.setenv("HTTPS_PROXY", "http://egress-gateway.example.org:3128")
    client = create_http_client("my_provider", timeout=5.0)
    try:
        assert isinstance(_pool(client), httpcore.AsyncHTTPProxy)
    finally:
        await client.aclose()


@pytest.mark.asyncio
async def test_mock_mode_client_without_proxy_connects_directly(monkeypatch):
    monkeypatch.setenv("MOCK_EXTERNAL_APIS", "true")
    monkeypatch.delenv("HTTPS_PROXY", raising=False)
    monkeypatch.delenv("https_proxy", raising=False)
    client = create_http_client("my_provider", timeout=5.0)
    try:
        assert not isinstance(_pool(client), httpcore.AsyncHTTPProxy)
    finally:
        await client.aclose()
