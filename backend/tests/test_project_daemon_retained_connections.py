"""Verification of session-scoped E2B daemon connection retention."""
# contract-test-file: infrastructure

import httpx
import pytest

from backend.shared.providers import e2b_project_sandbox as sandbox


@pytest.mark.asyncio
async def test_retained_connection_is_partitioned_by_session_and_exact_credentials(monkeypatch):
    make_client = httpx.AsyncClient
    clients = []
    observed = []

    def respond(request):
        observed.append(request.headers["Authorization"])
        return httpx.Response(200, json={"status": "ok"})

    def new_client(**kwargs):
        assert kwargs.get("transport") is None
        client = make_client(transport=httpx.MockTransport(respond))
        clients.append(client)
        return client

    monkeypatch.setattr(sandbox.httpx, "AsyncClient", new_client)
    first = sandbox.ProjectDaemonConnections()
    second = sandbox.ProjectDaemonConnections()
    same = sandbox.ProjectSandboxClient("https://sandbox.example.org", "proxy", "first")
    rotated = sandbox.ProjectSandboxClient("https://sandbox.example.org", "proxy", "rotated")
    try:
        async with first.activate(), sandbox.project_daemon_connection_scope():
            await same.call("/v1/hello")
        async with first.activate(), sandbox.project_daemon_connection_scope():
            await same.call("/v1/hello")
            await rotated.call("/v1/hello")
        assert len(clients) == 2
        assert not clients[0].is_closed and clients[1].is_closed

        async with second.activate(), sandbox.project_daemon_connection_scope():
            await same.call("/v1/hello")
        assert len(clients) == 3 and not clients[2].is_closed
        await first.aclose()
        assert clients[0].is_closed and not clients[2].is_closed
    finally:
        await first.aclose()
        await second.aclose()
    assert all(client.is_closed for client in clients)
    assert observed == ["Bearer first", "Bearer first", "Bearer rotated", "Bearer first"]
