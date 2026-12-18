"""Route Directus item reads to the private Rust items gateway.

`OPENMATES_DATA_ITEMS_BACKEND=rust` plus `OPENMATES_DATA_ITEMS_COLLECTIONS`
(comma list or `*`; `directus_users` covers `/users`) sends GET and SEARCH
requests for `/items/<collection>[/<id>]` and `/users[/<id>]` to
`OPENMATES_DATA_URL` with the gateway's own service token. Paths, parameters
and bodies are unchanged and no Directus login happens. There is no fallback
to Directus when the gateway fails: callers see the error as they do today.
"""

import os
import re

import httpx

from backend.core.api.app.services import data_layer_client

BACKEND_SWITCH = "OPENMATES_DATA_ITEMS_BACKEND"
TOKEN_ENV = "OPENMATES_DATA_ITEMS_TOKEN"
COLLECTIONS_ENV = "OPENMATES_DATA_ITEMS_COLLECTIONS"
GATEWAY_METHODS = frozenset({"GET", "SEARCH"})

_ITEM_PATH = re.compile(r"^/items/([A-Za-z0-9_]+)(?:/[^/?#]+)?$")
_USER_PATH = re.compile(r"^/users(?:/[^/?#]+)?$")

_client: httpx.AsyncClient | None = None


def _allowed_collections() -> frozenset[str]:
    raw = os.getenv(COLLECTIONS_ENV, "")
    return frozenset(part.strip() for part in raw.split(",") if part.strip())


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


def resolve(method: str, url: str, base_url: str | None) -> tuple[httpx.AsyncClient, str] | None:
    """Return the gateway client and relative path for a routed read, else None.

    Raises ValueError for an invalid switch or incomplete gateway configuration so a
    misconfigured deployment fails loudly instead of silently reading from Directus.
    """
    if not routes_to_gateway(method, url, base_url):
        return None
    client = _gateway_client()
    if client is None:
        return None
    return client, url[len(base_url):]
