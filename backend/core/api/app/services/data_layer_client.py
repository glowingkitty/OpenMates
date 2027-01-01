"""Connections for independently scoped private Rust data workloads."""

import asyncio
import logging
import os
import re
import weakref
from collections.abc import AsyncIterator
from typing import Any

import httpx

logger = logging.getLogger(__name__)

# Requests one client may have open at once; further ones wait here for a slot.
# httpcore compares all idle connections with each other on every request, so more
# connections make a burst slower: 100 of them needed 3.5 s for 300 local reads.
MAX_ACTIVE_REQUESTS = 32
# An admitted request never has to wait for a connection unless the pool leaked.
_LEAK_WAIT_SECONDS = 0.25
# More than the active requests, so a pool that is full despite the slots has leaked.
_POOL_LIMITS = httpx.Limits(
    max_connections=2 * MAX_ACTIVE_REQUESTS, max_keepalive_connections=MAX_ACTIVE_REQUESTS,
)


class _Pool:
    """One connection pool and the number of admitted requests using it."""

    def __init__(self, transport: httpx.AsyncBaseTransport) -> None:
        self.transport = transport
        self.active = 0


class _SlotStream(httpx.AsyncByteStream):
    """A response body that gives its request slot back when it is closed."""

    def __init__(self, stream: Any, transport: "AdmittedTransport", pool: _Pool) -> None:
        self._stream = stream
        self._transport = transport
        self._pool: _Pool | None = pool

    async def __aiter__(self) -> AsyncIterator[bytes]:
        async for chunk in self._stream:
            yield chunk

    async def aclose(self) -> None:
        pool, self._pool = self._pool, None
        if pool is None:
            return
        try:
            await self._stream.aclose()
        finally:
            await self._transport.release(pool)


class AdmittedTransport(httpx.AsyncBaseTransport):
    """Admits a bounded number of requests to a connection pool and replaces a leaked pool.

    httpcore 1.0 loses a connection for good when a request is cancelled or times
    out after the pool assigned it a new connection but before it was opened: the
    entry stays "CONNECTING" and counts against the limit until the process
    restarts. A burst of reads on a busy event loop does that to every slot
    (24 Dec 2026, all API reads failed for 7 minutes). It also scans all
    connections for every queued request, which blocks the loop further.

    Requests therefore wait here, not in the pool. An admitted request that still
    finds the pool full proves leaked entries: it was never sent, so it moves to a
    fresh pool, also for writes. The old pool closes after its last response.
    """

    def __init__(self, pool_factory: Any = None, max_active: int = MAX_ACTIVE_REQUESTS) -> None:
        self._pool_factory = pool_factory or (
            lambda: httpx.AsyncHTTPTransport(limits=_POOL_LIMITS, trust_env=False)
        )
        self._slots = asyncio.Semaphore(max_active)
        self._pool = _Pool(self._pool_factory())

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        wait = request.extensions.get("timeout", {}).get("pool")
        try:
            async with asyncio.timeout(wait):
                await self._slots.acquire()
        except TimeoutError as error:
            raise httpx.PoolTimeout("No free data layer request slot", request=request) from error

        extensions = request.extensions
        leak_wait = _LEAK_WAIT_SECONDS if wait is None else min(wait, _LEAK_WAIT_SECONDS)
        request.extensions = {**extensions, "timeout": {**extensions.get("timeout", {}), "pool": leak_wait}}
        pool = self._pool
        pool.active += 1
        try:
            try:
                response = await pool.transport.handle_async_request(request)
            except httpx.PoolTimeout:
                request.extensions = extensions
                previous = pool
                pool = self._replace(previous)
                pool.active += 1
                await self._leave(previous)
                response = await pool.transport.handle_async_request(request)
        except BaseException:
            await self.release(pool)
            raise
        response.stream = _SlotStream(response.stream, self, pool)
        return response

    def _replace(self, leaked: _Pool) -> _Pool:
        """The fresh pool; only the first request that finds the leak creates it."""
        if self._pool is leaked:
            logger.warning("Data layer connection pool leaked its connections; using a fresh pool")
            self._pool = _Pool(self._pool_factory())
        return self._pool

    async def _leave(self, pool: _Pool) -> None:
        pool.active -= 1
        if pool.active == 0 and pool is not self._pool:
            await pool.transport.aclose()

    async def release(self, pool: _Pool) -> None:
        """Give a request's slot back and close its pool if that was replaced meanwhile."""
        self._slots.release()
        await self._leave(pool)

    async def aclose(self) -> None:
        await self._pool.transport.aclose()


class LoopBoundClient:
    """An httpx.AsyncClient per running event loop, created on first use.

    Celery tasks run each task on a new event loop, while the factories below are
    cached at module or service level. A pooled connection belongs to the loop
    that opened it, so reusing it from the next task's loop fails with a
    RuntimeError (and cost the first read of every chat turn a 1 s retry). Each
    loop gets its own client; a client of a closed loop is dropped with the loop.
    """

    def __init__(self, **client_kwargs: Any) -> None:
        self._client_kwargs = client_kwargs
        self._clients: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, httpx.AsyncClient] = (
            weakref.WeakKeyDictionary()
        )

    def _current(self) -> httpx.AsyncClient:
        loop = asyncio.get_running_loop()
        client = self._clients.get(loop)
        if client is None or client.is_closed:
            client = httpx.AsyncClient(**{"transport": AdmittedTransport(), **self._client_kwargs})
            self._clients[loop] = client
        return client

    async def __aenter__(self) -> httpx.AsyncClient:
        # Same contract as httpx: entering opens this loop's client, leaving closes it.
        return await self._current().__aenter__()

    async def __aexit__(self, *exc_info: Any) -> None:
        loop = asyncio.get_running_loop()
        client = self._clients.pop(loop, None)
        if client is not None:
            await client.__aexit__(*exc_info)

    async def aclose(self) -> None:
        """Close this loop's client, if one was opened.

        Delegating this would open a client only to close it. A service holds about
        35 of these and every background job closes one service, and each opened
        client loads the certificate store twice: 0.4 s and 40 MiB per closing.
        """
        client = self._clients.pop(asyncio.get_running_loop(), None)
        if client is not None:
            await client.aclose()

    def __getattr__(self, name: str) -> Any:
        # Delegates request/get/post/patch/delete/base_url to this loop's client.
        return getattr(self._current(), name)


def _service_settings(switch: str, credential: str) -> "tuple[httpx.URL, str] | None":
    """The workload's validated service origin and token, or None while it stays on Directus."""
    backend = os.getenv(switch, "directus")
    if backend == "directus":
        return None
    if backend != "rust":
        raise ValueError(f"Invalid value for {switch}")

    url = os.getenv("OPENMATES_DATA_URL")
    token = os.getenv(credential, "")
    if not url or not re.fullmatch(r"[a-fA-F0-9]{64}", token):
        raise ValueError(f"Rust data access requires a service URL and {credential}")
    service_url = httpx.URL(url)
    if (
        service_url.scheme not in {"http", "https"} or not service_url.host
        or service_url.userinfo or service_url.query or service_url.fragment
        or service_url.path != "/"
    ):
        raise ValueError("Rust data access requires a bare internal service origin")
    return service_url, token


def create_client(switch: str, credential: str) -> "LoopBoundClient | None":
    """Keep the legacy data path when this workload's Rust switch is disabled."""
    settings = _service_settings(switch, credential)
    if settings is None:
        return None
    service_url, token = settings
    return LoopBoundClient(
        base_url=service_url,
        headers={"Authorization": f"Bearer {token}"},
        timeout=6.0,
        trust_env=False,
    )


def create_sync_client(switch: str, credential: str) -> "httpx.Client | None":
    """Blocking twin of create_client for synchronous repositories (thread-safe, no event loop)."""
    settings = _service_settings(switch, credential)
    if settings is None:
        return None
    service_url, token = settings
    return httpx.Client(
        base_url=service_url,
        headers={"Authorization": f"Bearer {token}"},
        timeout=6.0,
        trust_env=False,
    )
