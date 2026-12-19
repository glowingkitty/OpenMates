"""Connections for independently scoped private Rust data workloads."""

import asyncio
import os
import re
import weakref
from typing import Any

import httpx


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
            client = httpx.AsyncClient(**self._client_kwargs)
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

    def __getattr__(self, name: str) -> Any:
        # Delegates request/get/post/patch/delete/aclose/base_url to this loop's client.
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
