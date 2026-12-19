"""Directus admin token for the blocking (sync) workflow repositories.

The workflow repositories run outside the event loop and used to log in to
Directus on their own: every new repository instance (several are built per
request, also on the AI chat path) paid one `/auth/login`, about 500 ms of
password hashing in Directus. They now share the admin token the async
`DirectusService` already keeps in the cache under the same key, and log in only
when that token is missing or Directus rejected it.

A static `DIRECTUS_TOKEN` stays first choice. Once Directus rejects it, the whole
process stops sending it instead of each new instance retrying it.
"""

from __future__ import annotations

import logging
import os
import threading
import time

import httpx
import redis

logger = logging.getLogger(__name__)

# Same key and lifetime as auth_methods.py, so async and sync callers share one token.
CACHE_KEY = "directus_admin_token"
_TOKEN_TTL_SECONDS = int(os.getenv("DIRECTUS_TOKEN_TTL", "840"))
# A token read from the cache is reused in-process this long before re-reading it.
_LOCAL_REUSE_SECONDS = 60.0

_lock = threading.Lock()
_local_token: str | None = None
_local_until = 0.0
_rejected_static: set[str] = set()
_cache_client: redis.Redis | None = None


def static_token(token: str | None) -> str | None:
    """Return the configured static token unless Directus already rejected it."""
    return token if token and token not in _rejected_static else None


def reject(token: str | None, *, static: str | None) -> None:
    """Forget a token Directus answered 401 for, everywhere it is shared."""
    global _local_token, _local_until
    if not token:
        return
    with _lock:
        if token == static:
            _rejected_static.add(token)
            logger.warning("Directus rejected the static service credential; switching to the shared admin login")
        if token == _local_token:
            _local_token, _local_until = None, 0.0
        client = _cache()
        if client is not None:
            try:
                if _decode(client.get(CACHE_KEY)) == token:
                    client.delete(CACHE_KEY)
            except redis.RedisError as error:
                logger.warning("Could not clear the rejected shared Directus credential: %s", type(error).__name__)


def admin_token(client: httpx.Client, base_url: str, email: str | None, password: str | None) -> str:
    """Return a shared admin token, logging in only when none is cached."""
    global _local_token, _local_until
    now = time.monotonic()
    if _local_token and now < _local_until:
        return _local_token
    with _lock:
        now = time.monotonic()
        if _local_token and now < _local_until:
            return _local_token
        cached = _read_cached()
        if cached:
            _local_token, _local_until = cached, now + _LOCAL_REUSE_SECONDS
            return cached
        token = _login(client, base_url, email, password)
        _local_token, _local_until = token, now + min(_LOCAL_REUSE_SECONDS, _TOKEN_TTL_SECONDS)
        _write_cached(token)
        return token


def _login(client: httpx.Client, base_url: str, email: str | None, password: str | None) -> str:
    if not email or not password:
        raise RuntimeError("Directus workflow storage requires DIRECTUS_TOKEN or admin credentials")
    response = client.post(f"{base_url}/auth/login", json={"email": email, "password": password})
    if not (200 <= response.status_code < 300):
        raise RuntimeError(f"Directus admin login failed: {response.status_code}")
    token = (response.json().get("data") or {}).get("access_token")
    if not isinstance(token, str) or not token:
        raise RuntimeError("Directus admin login did not return an access token")
    return token


def _read_cached() -> str | None:
    client = _cache()
    if client is None:
        return None
    try:
        return _decode(client.get(CACHE_KEY))
    except redis.RedisError as error:
        logger.warning("Shared Directus credential read failed (%s); logging in locally", type(error).__name__)
        return None


def _write_cached(token: str) -> None:
    client = _cache()
    if client is None:
        return
    try:
        client.set(CACHE_KEY, token, ex=_TOKEN_TTL_SECONDS)
    except redis.RedisError as error:
        logger.warning("Shared Directus credential write failed (%s)", type(error).__name__)


def _decode(value: object) -> str | None:
    if isinstance(value, bytes):
        value = value.decode("utf-8")
    return value if isinstance(value, str) and value else None


def _cache() -> redis.Redis | None:
    global _cache_client
    if _cache_client is None:
        from backend.core.api.app.services.cache import CacheService

        settings = CacheService()
        _cache_client = redis.Redis(
            host=settings.host,
            port=settings.port,
            password=settings.DRAGONFLY_PASSWORD,
            socket_connect_timeout=0.5,
            socket_timeout=0.5,
        )
    return _cache_client
