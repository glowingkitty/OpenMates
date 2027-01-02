"""Preview service: fetching a picture from a website, resizing and caching it."""

import importlib
import io
import socket
import sys
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest

PREVIEW_ROOT = Path(__file__).parents[1] / "preview"
PUBLIC_IP = "93.184.215.14"
ADDRESSES = {"public.example": PUBLIC_IP, "other.example": PUBLIC_IP}


@pytest.fixture
def preview(monkeypatch, tmp_path):
    """The real preview modules with a temporary cache and synthetic DNS answers."""
    monkeypatch.setenv("PREVIEW_CACHE_DIR", str(tmp_path / "cache"))
    monkeypatch.syspath_prepend(str(PREVIEW_ROOT))
    saved = {name: sys.modules.pop(name) for name in list(sys.modules)
             if name == "app" or name.startswith("app.")}

    def resolve(host, *_args, **_kwargs):
        # The real function encodes text names the same way.
        host = host.decode() if isinstance(host, bytes) else host.encode("idna").decode()
        address = ADDRESSES.get(host, host)
        try:
            family = socket.AF_INET6 if ":" in address else socket.AF_INET
            socket.inet_pton(family, address)
        except OSError:
            raise socket.gaierror(socket.EAI_NONAME, "unknown host") from None
        return [(family, socket.SOCK_STREAM, 6, "", (address, 0))]

    monkeypatch.setattr(socket, "getaddrinfo", resolve)
    modules = SimpleNamespace(
        fetch=importlib.import_module("app.services.fetch_service"),
        cache=importlib.import_module("app.services.cache_service"),
        image=importlib.import_module("app.routes.image"),
        favicon=importlib.import_module("app.routes.favicon"),
    )
    yield modules
    modules.cache.cache_service.close()
    for name in [n for n in sys.modules if n == "app" or n.startswith("app.")]:
        del sys.modules[name]
    sys.modules.update(saved)


def serve(monkeypatch, service, redirects, body=b"image", content_type="image/png"):
    """Answer the service's own client from memory; return the URLs that were reached."""
    reached = []

    def origin(request):
        reached.append(str(request.url))
        target = redirects.get(str(request.url))
        if target:
            return httpx.Response(302, headers={"location": target.encode()})
        return httpx.Response(200, headers={"content-type": content_type}, content=body)

    monkeypatch.setattr(service._client, "_transport", httpx.MockTransport(origin))
    monkeypatch.setattr(service._client, "_mounts", {})
    return reached


def route_client(preview):
    from fastapi import FastAPI

    app = FastAPI()
    app.include_router(preview.image.router)
    app.include_router(preview.favicon.router)
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://preview.test"
    )


# contract-test: infrastructure
@pytest.mark.asyncio
@pytest.mark.parametrize("host", ["public.example", "[2606:4700::1111]"])
async def test_public_addresses_are_fetched(preview, monkeypatch, host):
    service = preview.fetch.fetch_service
    start = "http://other.example/a"
    reached = serve(monkeypatch, service, {start: f"http://{host}/b"})
    assert await service.fetch_image(start) == (b"image", "image/png")
    assert len(reached) == 2


# contract-test: infrastructure
@pytest.mark.asyncio
@pytest.mark.parametrize("host", ["a" * 64 + ".example"])
async def test_unusable_host_name_is_a_client_error(preview, monkeypatch, host):
    serve(monkeypatch, preview.fetch.fetch_service, {})
    async with route_client(preview) as client:
        answer = await client.get("/api/v1/image", params={"url": f"http://{host}/a.png"})
    assert answer.status_code == 400


# contract-test: infrastructure
@pytest.mark.asyncio
async def test_image_route_processes_then_serves_from_cache(preview, monkeypatch):
    from PIL import Image

    source = io.BytesIO()
    Image.new("RGB", (400, 200), "red").save(source, "PNG")
    reached = serve(monkeypatch, preview.fetch.fetch_service, {}, body=source.getvalue())
    query = {"url": "http://public.example/photo.png", "max_width": 100}
    async with route_client(preview) as client:
        first = await client.get("/api/v1/image", params=query)
        second = await client.get("/api/v1/image", params=query)
        unchanged = await client.get(
            "/api/v1/image", params=query, headers={"if-none-match": first.headers["etag"]}
        )
    assert (first.status_code, first.headers["x-cache"]) == (200, "MISS")
    assert Image.open(io.BytesIO(first.content)).size == (100, 50)
    assert (second.status_code, second.headers["x-cache"]) == (200, "HIT")
    assert second.content == first.content
    assert second.headers["content-type"] == first.headers["content-type"]
    assert unchanged.status_code == 304
    assert len(reached) == 1
