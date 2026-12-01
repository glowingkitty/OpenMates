"""Route every internal LLM step through the hosts a self-hosted instance has keys for.

A self-hosted instance often has exactly one provider key, usually OpenRouter
(the workshop setup in docs/self-hosting/setup.md). The default model chain
names Google AI Studio, Vertex, Groq and Inception routes, which then fail one
by one with "API key missing" until the turn's retry budget is gone. On a
self-hosted instance with an OpenRouter key, this module rewrites each route
list before dispatch:

- routes whose host has a configured credential stay first, in their order;
- routes whose host has no credential are replaced by the same logical model
  on OpenRouter (the model's catalog `openrouter` server when it lists one,
  otherwise OpenRouter's mirror id, or a stated substitute when OpenRouter does
  not carry the model at all);
- duplicates are dropped.

The official cloud is never changed: the rewrite runs only when the
deployment mode is not `official_cloud`, the credential state is known, and an
OpenRouter key exists. Hosts whose credential location is unknown here are
kept untouched.
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
from typing import Any, Dict, Iterable, List, Optional, Tuple

from backend.core.api.app.utils.config_manager import config_manager

logger = logging.getLogger(__name__)

OPENROUTER_SERVER_ID = "openrouter"
CREDENTIAL_STATE_TTL_SECONDS = 60.0
IMPORTED_SENTINEL = "IMPORTED_TO_VAULT"

# server id -> (Vault path, secret key, environment fallback). Paths mirror the
# provider clients in backend/apps/ai/llm_providers/.
SERVER_CREDENTIALS: Dict[str, Tuple[str, str, Optional[str]]] = {
    "openrouter": ("kv/data/providers/openrouter", "api_key", "SECRET__OPENROUTER__API_KEY"),
    "google_ai_studio": ("kv/data/providers/google_ai_studio", "api_key", "SECRET__GOOGLE_AI_STUDIO__API_KEY"),
    "google": ("kv/data/providers/google", "service_account_json", None),
    "groq": ("kv/data/providers/groq", "api_key", "SECRET__GROQ__API_KEY"),
    "openai": ("kv/data/providers/openai", "api_key", "SECRET__OPENAI__API_KEY"),
    "anthropic": ("kv/data/providers/anthropic", "api_key", "SECRET__ANTHROPIC__API_KEY"),
    "mistral": ("kv/data/providers/mistral_ai", "api_key", "SECRET__MISTRAL_AI__API_KEY"),
    "cerebras": ("kv/data/providers/cerebras", "api_key", "SECRET__CEREBRAS__API_KEY"),
    "together": ("kv/data/providers/together", "api_key", "SECRET__TOGETHER__API_KEY"),
    "inception": ("kv/data/providers/inception_labs", "api_key", "SECRET__INCEPTION_LABS__API_KEY"),
    "aws_bedrock": ("kv/data/providers/aws", "access_key_id", None),
}

# Logical models OpenRouter does not carry, mapped to the closest model it does
# (checked against https://openrouter.ai/api/v1/models on 2026-11-28).
OPENROUTER_SUBSTITUTES: Dict[str, str] = {
    "inception/mercury-3": "google/gemini-3.5-flash-lite",
}

_configured_servers: Optional[frozenset] = None
_checked_at = 0.0
_refresh_lock = asyncio.Lock()


def _has_value(value: Optional[str]) -> bool:
    cleaned = (value or "").strip().strip('"').strip()
    return bool(cleaned) and cleaned != IMPORTED_SENTINEL


def rewrite_enabled() -> bool:
    """Self-hosted instances only; the official cloud keeps its catalog routes."""
    return os.getenv("OPENMATES_DEPLOYMENT_MODE", "self_host") != "official_cloud"


async def refresh_configured_servers(secrets_manager: Any, *, force: bool = False) -> Optional[frozenset]:
    """Cache which hosts have a credential (Vault first, then the environment)."""
    global _configured_servers, _checked_at
    if not rewrite_enabled():
        return None
    if not force and _configured_servers is not None and time.monotonic() - _checked_at < CREDENTIAL_STATE_TTL_SECONDS:
        return _configured_servers
    async with _refresh_lock:
        if not force and _configured_servers is not None and time.monotonic() - _checked_at < CREDENTIAL_STATE_TTL_SECONDS:
            return _configured_servers
        found = set()
        for server_id, (path, key, env_key) in SERVER_CREDENTIALS.items():
            value: Optional[str] = None
            if secrets_manager is not None:
                try:
                    value = await secrets_manager.get_secret(secret_path=path, secret_key=key)
                except Exception as exc:  # Vault errors must not block a chat turn.
                    logger.debug("Credential probe for %s failed: %s", server_id, exc)
            if _has_value(value) or (env_key and _has_value(os.getenv(env_key))):
                found.add(server_id)
        _configured_servers = frozenset(found)
        _checked_at = time.monotonic()
        logger.info("Self-host LLM hosts with credentials: %s", sorted(_configured_servers) or "none")
        return _configured_servers


def openrouter_credential_known_missing() -> bool:
    """True only when the credential state is known and holds no OpenRouter key."""
    return _configured_servers is not None and OPENROUTER_SERVER_ID not in _configured_servers


def set_configured_servers_for_tests(servers: Optional[Iterable[str]]) -> None:
    global _configured_servers, _checked_at
    _configured_servers = frozenset(servers) if servers is not None else None
    _checked_at = time.monotonic()


def _model_config(logical_model_id: str) -> Optional[Dict[str, Any]]:
    if "/" not in logical_model_id:
        return None
    provider_id, model_suffix = logical_model_id.split("/", 1)
    provider_config = config_manager.get_provider_config(provider_id) or {}
    for model in provider_config.get("models", []) or []:
        if isinstance(model, dict) and model.get("id") == model_suffix:
            return model
    return None


def openrouter_route(logical_model_id: str) -> str:
    """The OpenRouter route serving a logical model (or its stated substitute)."""
    substitute = OPENROUTER_SUBSTITUTES.get(logical_model_id)
    if substitute:
        return openrouter_route(substitute)
    for server in (_model_config(logical_model_id) or {}).get("servers", []) or []:
        if isinstance(server, dict) and server.get("id") == OPENROUTER_SERVER_ID and server.get("model_id"):
            return f"{OPENROUTER_SERVER_ID}/{server['model_id']}"
    return f"{OPENROUTER_SERVER_ID}/{logical_model_id}"


def _logical_model_for_route(route: str, logical_model_id: str) -> str:
    """Map a concrete `server/model` route back to its catalog model."""
    server_id, server_model_id = route.split("/", 1)
    primary = _model_config(logical_model_id) or {}
    for server in primary.get("servers", []) or []:
        if isinstance(server, dict) and server.get("id") == server_id and server.get("model_id") == server_model_id:
            return logical_model_id
    if _model_config(route) is not None:
        return route  # a logical cross-model fallback such as inception/mercury-3
    for provider_id, provider_config in (config_manager.get_provider_configs() or {}).items():
        for model in (provider_config or {}).get("models", []) or []:
            if not isinstance(model, dict):
                continue
            for server in model.get("servers", []) or []:
                if isinstance(server, dict) and server.get("id") == server_id and server.get("model_id") == server_model_id:
                    return f"{provider_id}/{model.get('id')}"
    return logical_model_id


def permit_then_adapt(
    logical_model_id: str, routes: List[str], allowed_server_ids: Optional[set], log_prefix: str = "",
) -> List[str]:
    """Apply the turn's permitted catalog hosts, then rewrite the permitted routes.

    The permitted set names catalog servers (Google AI Studio, Groq, ...), never
    the OpenRouter stand-in, so it must filter before the rewrite. Returns an
    empty list when no permitted route remains.
    """
    if allowed_server_ids is not None:
        routes = [route for route in routes if route.split("/", 1)[0] in allowed_server_ids]
    return adapt_routes(logical_model_id, routes, log_prefix) if routes else []

def adapt_routes(logical_model_id: str, routes: List[str], log_prefix: str = "") -> List[str]:
    """Rewrite one attempt list for the hosts this instance can actually call.

    `routes` holds concrete `server/model` routes or logical `provider/model`
    fallbacks, primary first. Returns them unchanged unless the self-host
    rewrite applies (see module docstring).
    """
    configured = _configured_servers
    if (not rewrite_enabled() or configured is None or OPENROUTER_SERVER_ID not in configured
            or not routes):
        return routes
    adapted: List[str] = []
    replaced: List[str] = []
    for route in routes:
        if "/" not in route:
            adapted.append(route)
            continue
        server_id = route.split("/", 1)[0]
        if server_id not in SERVER_CREDENTIALS or server_id in configured:
            adapted.append(route)
            continue
        target = openrouter_route(_logical_model_for_route(route, logical_model_id))
        replaced.append(f"{route} -> {target}")
        adapted.append(target)
    deduped = list(dict.fromkeys(adapted))
    if replaced:
        logger.info("%s Self-host: routed through OpenRouter (no key for the original host): %s",
                    log_prefix, "; ".join(replaced))
    return deduped


def adapt_primary_and_fallbacks(
    logical_model_id: str, fallbacks: Optional[List[str]], log_prefix: str = "",
) -> Tuple[str, List[str]]:
    """Preprocessing form: the primary stays logical when its default host works."""
    from backend.apps.ai.utils.llm_utils import resolve_default_server_from_provider_config

    configured = _configured_servers
    fallbacks = list(fallbacks or [])
    if not rewrite_enabled() or configured is None or OPENROUTER_SERVER_ID not in configured:
        return logical_model_id, fallbacks
    default_server, concrete = resolve_default_server_from_provider_config(logical_model_id)
    primary_route = concrete if default_server and concrete else logical_model_id
    adapted = adapt_routes(logical_model_id, [primary_route, *fallbacks], log_prefix)
    if adapted and adapted[0] == primary_route:
        return logical_model_id, [r for r in adapted[1:] if r != primary_route]
    return adapted[0], adapted[1:]
