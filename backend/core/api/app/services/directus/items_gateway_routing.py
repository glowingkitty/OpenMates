"""Route Directus item reads and writes to the private Rust items gateway.

`OPENMATES_DATA_ITEMS_BACKEND=rust` plus `OPENMATES_DATA_ITEMS_COLLECTIONS`
(comma list or `*`; `directus_users` covers `/users`) sends GET and SEARCH
requests for `/items/<collection>[/<id>]` and `/users[/<id>]` to
`OPENMATES_DATA_URL` with the gateway's own service token. POST, PATCH and
DELETE on `/items/<collection>[/<id>]` go to the gateway only for collections
in an explicit area write list (never `*` or `/users`) and carry the
separate write token `OPENMATES_DATA_ITEMS_WRITE_TOKEN`.
Paths, parameters and bodies are unchanged and no Directus login happens. There
is no fallback to Directus when the gateway fails, and the caller's existing
no-retry rule for non-idempotent writes stays in `_make_api_request`.
"""

import os
import re
from typing import Any

import httpx

from backend.core.api.app.services import data_layer_client
from backend.core.api.app.services.directus import billing_gateway_routing

BACKEND_SWITCH = "OPENMATES_DATA_ITEMS_BACKEND"
TOKEN_ENV = "OPENMATES_DATA_ITEMS_TOKEN"
COLLECTIONS_ENV = "OPENMATES_DATA_ITEMS_COLLECTIONS"
WRITE_TOKEN_ENV = "OPENMATES_DATA_ITEMS_WRITE_TOKEN"
WRITE_COLLECTIONS_ENV = "OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS"
WORKFLOW_WRITE_COLLECTIONS_ENV = "OPENMATES_DATA_WORKFLOW_WRITE_COLLECTIONS"
GATEWAY_METHODS = frozenset({"GET", "SEARCH"})
WRITE_METHODS = frozenset({"POST", "PATCH", "DELETE"})

_ITEM_PATH = re.compile(r"^/items/([A-Za-z0-9_]+)(?:/[^/?#]+)?$")
_USER_PATH = re.compile(r"^/users(?:/[^/?#]+)?$")

_client: httpx.AsyncClient | None = None
_write_client: httpx.AsyncClient | None = None
_sync_client: httpx.Client | None = None
_sync_write_client: httpx.Client | None = None


def _allowed_collections() -> frozenset[str]:
    raw = os.getenv(COLLECTIONS_ENV, "")
    return frozenset(part.strip() for part in raw.split(",") if part.strip())


def _write_collections() -> frozenset[str]:
    """Explicit write allow-list; `*` is not honored so no collection moves by accident."""
    return frozenset(
        name
        for setting in (WRITE_COLLECTIONS_ENV, WORKFLOW_WRITE_COLLECTIONS_ENV)
        for part in os.getenv(setting, "").split(",")
        if (name := part.strip()) and name != "*"
    )


def _collection_for_path(path: str) -> str | None:
    if _USER_PATH.match(path):
        return "directus_users"
    match = _ITEM_PATH.match(path)
    return match.group(1) if match else None


def _gateway_client() -> httpx.AsyncClient | None:
    global _client
    if _client is None:
        _client = data_layer_client.create_client(BACKEND_SWITCH, TOKEN_ENV)
    return _client


def _gateway_write_client() -> httpx.AsyncClient | None:
    global _write_client
    if _write_client is None:
        _write_client = data_layer_client.create_client(BACKEND_SWITCH, WRITE_TOKEN_ENV)
    return _write_client


def _billing_write_destination(relative: str) -> str | None:
    match = _ITEM_PATH.match(relative.split("?", 1)[0])
    if match is None or not billing_gateway_routing.selects(match.group(1)):
        return None
    return billing_gateway_routing.relative_path(relative)


def routes_to_gateway_write(method: str, url: str, base_url: str | None) -> bool:
    """True when this mutation must go to the Rust gateway instead of Directus."""
    if method.upper() not in WRITE_METHODS or not base_url or not url.startswith(base_url):
        return False
    relative = url[len(base_url):]
    if _billing_write_destination(relative) is not None:
        return True
    if os.getenv(BACKEND_SWITCH, "directus") == "directus":
        return False
    path = relative.split("?", 1)[0]
    if method.upper() == "POST" and path == "/items/email_delivery_suppressions":
        return os.getenv("OPENMATES_EMAIL_FEEDBACK_BACKEND") == "rust"
    match = _ITEM_PATH.match(path)
    return bool(match) and match.group(1) in _write_collections()


def routes_to_gateway(method: str, url: str, base_url: str | None) -> bool:
    """True when this read must go to the Rust gateway instead of Directus."""
    if os.getenv(BACKEND_SWITCH, "directus") == "directus":
        return False
    if method.upper() not in GATEWAY_METHODS or not base_url or not url.startswith(base_url):
        return False
    collection = _collection_for_path(url[len(base_url):].split("?", 1)[0])
    if collection is None:
        return False
    allowed = _allowed_collections()
    return "*" in allowed or collection in allowed


async def prefetch_legacy_credentials(service: Any) -> None:
    """Keep legacy task startup authentication while Rust mode authenticates each actual request."""
    if os.getenv(BACKEND_SWITCH, "directus") != "rust":
        await service.ensure_auth_token()


async def legacy_read_headers(service: Any, url: str, *, admin_required: bool) -> dict[str, str]:
    """Attach the CMS credential only to reads that still use the CMS transport."""
    if routes_to_gateway("GET", url, service.base_url):
        return {}
    token = await service.ensure_auth_token(admin_required=admin_required)
    return {"Authorization": f"Bearer {token}"}


def resolve(
    method: str, url: str, base_url: str | None,
) -> tuple[httpx.AsyncClient | data_layer_client.LoopBoundClient, str] | None:
    """Return the gateway client and relative path for a routed read or write, else None.

    Raises ValueError for an invalid switch or incomplete gateway configuration so a
    misconfigured deployment fails loudly instead of silently reading from Directus.
    """
    if routes_to_gateway_write(method, url, base_url):
        relative = url[len(base_url):]
        if billing_path := _billing_write_destination(relative):
            billing_writer = billing_gateway_routing.async_writer()
            if billing_writer is None:
                raise RuntimeError("The billing writer is not configured")
            return billing_writer, billing_path
        write_client = _gateway_write_client()
        if write_client is None:
            return None
        return write_client, relative
    if not routes_to_gateway(method, url, base_url):
        return None
    client = _gateway_client()
    if client is None:
        return None
    return client, url[len(base_url):]


def resolve_sync(method: str, url: str, base_url: str | None) -> tuple[httpx.Client, str] | None:
    """Blocking twin of resolve() for synchronous Directus clients (the workflow store).

    Same routing decision and the same loud failure on incomplete configuration.
    """
    global _sync_client, _sync_write_client
    if routes_to_gateway_write(method, url, base_url):
        relative = url[len(base_url):]
        if billing_path := _billing_write_destination(relative):
            billing_writer = billing_gateway_routing.sync_writer()
            if billing_writer is None:
                raise RuntimeError("The billing writer is not configured")
            return billing_writer, billing_path
        if _sync_write_client is None:
            _sync_write_client = data_layer_client.create_sync_client(BACKEND_SWITCH, WRITE_TOKEN_ENV)
        client = _sync_write_client
    elif routes_to_gateway(method, url, base_url):
        if _sync_client is None:
            _sync_client = data_layer_client.create_sync_client(BACKEND_SWITCH, TOKEN_ENV)
        client = _sync_client
    else:
        return None
    if client is None:
        return None
    return client, url[len(base_url):]

