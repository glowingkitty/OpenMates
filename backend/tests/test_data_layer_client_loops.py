"""Rust data-layer clients stay usable across Celery's per-task event loops.

Each Celery chat task runs on a fresh event loop while the client factories are
cached; a connection pooled on the previous loop must never be reused.
"""
# contract-test-file: infrastructure

import asyncio

import httpx
import pytest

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


def test_closing_an_unused_client_opens_nothing(monkeypatch):
    client = _client(monkeypatch)
    opened = []
    monkeypatch.setattr(
        data_layer_client.httpx, "AsyncClient", lambda **kwargs: opened.append(kwargs) or pytest.fail("opened")
    )

    async def close_unused() -> None:
        await client.aclose()

    asyncio.run(close_unused())
    assert opened == []


def test_closing_a_used_client_closes_it_and_the_next_use_opens_a_fresh_one(monkeypatch):
    client = _client(monkeypatch)
    client._client_kwargs["transport"] = httpx.MockTransport(lambda request: httpx.Response(200, json={"ok": True}))

    async def use() -> None:
        first = client._current()
        assert (await client.get("/items/chats")).status_code == 200
        await client.aclose()
        assert first.is_closed
        await client.aclose()  # closing twice is harmless
        assert client._current() is not first
        assert (await client.get("/items/chats")).status_code == 200
        await client.aclose()

    asyncio.run(use())


async def _serve(counter: dict[str, int]) -> asyncio.Server:
    """A small keep-alive HTTP server that counts requests answered at the same time."""

    async def handle(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            while (await reader.readuntil(b"\r\n\r\n")):
                counter["now"] += 1
                counter["peak"] = max(counter["peak"], counter["now"])
                await asyncio.sleep(0.005)
                counter["now"] -= 1
                writer.write(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")
                await writer.drain()
        except (asyncio.IncompleteReadError, ConnectionError):
            pass
        finally:
            writer.close()

    return await asyncio.start_server(handle, "127.0.0.1", 0)


async def _abandon_requests(client, count: int) -> None:
    """Give up on requests at every early step, as closed browser tabs and timeouts do."""
    for index in range(count):
        task = asyncio.create_task(client.get("/items/embeds", timeout=1.0))
        for _ in range(index % 12):
            await asyncio.sleep(0)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


def _against_server(monkeypatch, scenario):
    async def run():
        counter = {"now": 0, "peak": 0}
        server = await _serve(counter)
        client = _client(monkeypatch)
        client._client_kwargs["base_url"] = f"http://127.0.0.1:{server.sockets[0].getsockname()[1]}"
        try:
            return await scenario(client, counter)
        finally:
            await client.aclose()
            server.close()

    return asyncio.run(run())


def test_reads_keep_working_after_many_abandoned_requests(monkeypatch):
    async def scenario(client, _counter):
        await _abandon_requests(client, 3000)
        responses = await asyncio.gather(*(client.get("/items/chats", timeout=1.0) for _ in range(150)))
        return [response.status_code for response in responses]

    assert _against_server(monkeypatch, scenario) == [200] * 150


def test_a_burst_waits_for_a_slot_instead_of_filling_the_pool(monkeypatch):
    async def scenario(client, counter):
        responses = await asyncio.gather(*(client.get("/items/embeds", timeout=5.0) for _ in range(600)))
        return {response.status_code for response in responses}, counter["peak"]

    statuses, peak = _against_server(monkeypatch, scenario)
    assert statuses == {200}
    assert 1 < peak <= data_layer_client.MAX_ACTIVE_REQUESTS


class _Body(httpx.AsyncByteStream):
    """An unread body, as a real connection returns it."""

    async def __aiter__(self):
        yield b"ok"


class _Pool(httpx.AsyncBaseTransport):
    """A stand-in pool: a leaked one never has a connection left."""

    def __init__(self, leaked: bool) -> None:
        self.leaked, self.requests, self.closed = leaked, 0, False
        self.gate: asyncio.Event | None = None

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        if self.gate is not None:
            await self.gate.wait()
        elif self.leaked:
            raise httpx.PoolTimeout("full", request=request)
        self.requests += 1
        return httpx.Response(200, stream=_Body())

    async def aclose(self) -> None:
        self.closed = True


def test_a_leaked_pool_is_replaced_once_and_closed_after_its_last_response():
    pools = []

    def factory():
        pools.append(_Pool(leaked=not pools))
        return pools[-1]

    async def run():
        transport = data_layer_client.AdmittedTransport(factory, max_active=5)
        async with httpx.AsyncClient(transport=transport, base_url="http://data-layer") as client:
            pools[0].gate = asyncio.Event()
            running = asyncio.create_task(client.get("/slow"))
            await asyncio.sleep(0.01)
            gate, pools[0].gate = pools[0].gate, None
            writes = await asyncio.gather(*(client.post("/items/chats", json={}) for _ in range(4)))
            closed_while_in_use = pools[0].closed
            gate.set()
            assert (await running).status_code == 200
            return [write.status_code for write in writes], closed_while_in_use, transport._slots._value

    assert asyncio.run(run()) == ([200] * 4, False, 5)
    assert len(pools) == 2
    assert pools[1].requests == 4  # each write was sent exactly once
    assert pools[0].closed


def test_waiting_for_a_slot_times_out_and_gives_nothing_away():
    async def run():
        pool = _Pool(leaked=False)
        pool.gate = asyncio.Event()
        transport = data_layer_client.AdmittedTransport(lambda: pool, max_active=1)
        async with httpx.AsyncClient(transport=transport, base_url="http://data-layer") as client:
            running = asyncio.create_task(client.get("/slow"))
            await asyncio.sleep(0.01)
            with pytest.raises(httpx.PoolTimeout):
                await client.get("/items/chats", timeout=0.05)
            pool.gate.set()
            await running
            return (await client.get("/items/chats", timeout=0.05)).status_code, transport._slots._value

    assert asyncio.run(run()) == (200, 1)
