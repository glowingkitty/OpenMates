"""Settings, headers and error mapping for calls from a self-hosted instance to the OpenMates cloud.

A self-hosted instance with an OpenMates API key sends model steps
(`/v1/inference/chat/completions`) and Jev decisions (`/v1/apps/ai/skills/decide`)
to the official cloud. This module holds what both callers share: where the key
and the instance identity live, the request headers, and the translation of the
cloud's error answers into messages an admin can act on.

The official cloud never calls itself: `cloud_enabled()` is false there.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import uuid
from dataclasses import dataclass
from typing import Any, Literal, Mapping, Optional

logger = logging.getLogger(__name__)

DEFAULT_CLOUD_API_URL = "https://api.openmates.org"
CLOUD_URL_ENV = "OPENMATES_CLOUD_API_URL"
API_KEY_PATH = "kv/data/providers/openmates_cloud"
API_KEY_FIELD = "api_key"
API_KEY_ENV = "SECRET__OPENMATES_CLOUD__API_KEY"
INSTANCE_ID_ENV = "OPENMATES_CLOUD_INSTANCE_ID"
# Random per-install secret that the installer writes to .env and every container receives.
INSTANCE_SEED_ENV = "DIRECTUS_SECRET"
INSTANCE_DOMAIN = b"openmates-cloud-instance-v1:"
IMPORTED_SENTINEL = "IMPORTED_TO_VAULT"
SDK_HEADER_VALUE = "selfhost"
CHAT_COMPLETIONS_PATH = "/v1/inference/chat/completions"
DECIDE_PATH = "/v1/apps/ai/skills/decide"

CloudErrorKind = Literal[
    "invalid_key", "device_not_approved", "missing_scope",
    "insufficient_credits", "rate_limited", "unavailable",
]

_USER_MESSAGES = {
    "invalid_key": ("The OpenMates API key was rejected (revoked, expired or invalid). "
                    "Replace it with `openmates server ai key openmates`."),
    "device_not_approved": ("Approve this server in openmates.org > Settings > Developers > Devices, "
                            "then try again."),
    "insufficient_credits": "Not enough OpenMates credits (account balance or this key's budget).",
    "rate_limited": "The OpenMates cloud is rate limiting this key. Try again in a moment.",
    "unavailable": "The OpenMates cloud is unavailable right now.",
}

_instance_identity_cache: Optional[str] = None


class OpenMatesCloudError(RuntimeError):
    """A failed cloud call, classified so the instance can tell the admin what to do."""

    def __init__(self, kind: CloudErrorKind, status: Optional[int], message: str = "") -> None:
        super().__init__(message or kind)
        self.kind = kind
        self.status = status
        self.message = message

    @property
    def user_message(self) -> str:
        if self.kind == "missing_scope":
            scope = self.message or "the required scope"
            return f"The OpenMates API key lacks the scope `{scope}`. Add it to the key in Settings > Developers."
        return _USER_MESSAGES[self.kind]


@dataclass(frozen=True)
class OpenMatesCloudSettings:
    base_url: str
    api_key: str
    instance_id: str

    def headers(self) -> dict[str, str]:
        return cloud_headers(self.api_key, self.instance_id)

    def url(self, path: str) -> str:
        return f"{self.base_url}{path}"


def _has_value(value: Optional[str]) -> bool:
    cleaned = (value or "").strip().strip('"').strip()
    return bool(cleaned) and cleaned != IMPORTED_SENTINEL


def _clean(value: Optional[str]) -> str:
    return (value or "").strip().strip('"').strip()


def cloud_enabled() -> bool:
    """Self-hosted instances only; the official cloud must never call itself."""
    return os.getenv("OPENMATES_DEPLOYMENT_MODE", "self_host") != "official_cloud"


def cloud_base_url() -> str:
    return (_clean(os.getenv(CLOUD_URL_ENV)) or DEFAULT_CLOUD_API_URL).rstrip("/")


def bearer_part(api_key: str) -> str:
    """The authenticating part of `sk-api-<bearer>[.<decryption secret>]`.

    The suffix after the dot unwraps the key owner's account key and must never leave
    the client: the cloud authenticates by the bearer alone (same split as the SDK).
    """
    return api_key.split(".", 1)[0]


async def get_cloud_api_key(secrets_manager: Any) -> Optional[str]:
    """The stored OpenMates key's bearer part (Vault first, then the environment), or None."""
    value: Optional[str] = None
    if secrets_manager is not None:
        value = await secrets_manager.get_secret(secret_path=API_KEY_PATH, secret_key=API_KEY_FIELD)
    if _has_value(value):
        return bearer_part(_clean(value))
    env_value = os.getenv(API_KEY_ENV)
    return bearer_part(_clean(env_value)) if _has_value(env_value) else None


def instance_identity() -> str:
    """Stable id of this instance, the same in every container and process; never derived from the key.

    The cloud approves each instance once as an API-key device keyed by this id, so every
    api/worker process and the status helper must send the same value. Order: an explicit
    `OPENMATES_CLOUD_INSTANCE_ID`, else a one-way hash of the install's random
    `DIRECTUS_SECRET` (both reach all containers through `.env`; the hash reveals nothing
    about the secret). Vault cannot hold it: services may only read provider secrets.
    """
    global _instance_identity_cache
    if _instance_identity_cache:
        return _instance_identity_cache
    explicit = _clean(os.getenv(INSTANCE_ID_ENV))
    seed = _clean(os.getenv(INSTANCE_SEED_ENV))
    if explicit:
        identity = explicit
    elif seed:
        identity = hashlib.sha256(INSTANCE_DOMAIN + seed.encode()).hexdigest()[:32]
    else:
        logger.warning("OpenMates instance identity has no %s or %s; using a per-process id that "
                       "the cloud sees as a new device", INSTANCE_ID_ENV, INSTANCE_SEED_ENV)
        identity = uuid.uuid4().hex
    _instance_identity_cache = identity
    return identity


def reset_instance_identity_cache_for_tests() -> None:
    global _instance_identity_cache
    _instance_identity_cache = None


def cloud_headers(api_key: str, instance_id: str) -> dict[str, str]:
    return {
        "Authorization": f"Bearer {api_key}",
        "X-OpenMates-SDK": SDK_HEADER_VALUE,
        "X-OpenMates-Device-Identity": instance_id,
        "Content-Type": "application/json",
    }


async def load_cloud_settings(secrets_manager: Any) -> Optional[OpenMatesCloudSettings]:
    """Settings when this is a self-hosted instance with an OpenMates key; otherwise None."""
    if not cloud_enabled():
        return None
    api_key = await get_cloud_api_key(secrets_manager)
    if not api_key:
        return None
    return OpenMatesCloudSettings(
        base_url=cloud_base_url(), api_key=api_key,
        instance_id=instance_identity(),
    )


def _error_fields(body: Any) -> tuple[str, str]:
    """(code, message) from `{"error": {...}}` or FastAPI `{"detail": ...}` bodies."""
    if not isinstance(body, Mapping):
        return "", ""
    detail: Any = body.get("error", body.get("detail"))
    if isinstance(detail, Mapping):
        return str(detail.get("code") or detail.get("type") or ""), str(detail.get("message") or "")
    return "", str(detail or "")


def classify_error(status: int, raw_body: str | bytes | None) -> OpenMatesCloudError:
    """Translate a cloud error answer into an `OpenMatesCloudError`."""
    try:
        body = json.loads(raw_body) if raw_body else None
    except (ValueError, UnicodeDecodeError):
        body = None
    code, message = _error_fields(body)
    lowered = f"{code} {message}".lower()
    if status == 401:
        return OpenMatesCloudError("invalid_key", status, message)
    if status == 402 or "insufficient_credits" in lowered or "credit_limit" in lowered:
        return OpenMatesCloudError("insufficient_credits", status, message)
    if status == 403:
        if "missing_scope" in lowered or "scope" in lowered:
            return OpenMatesCloudError("missing_scope", status, _scope_name(message))
        if "device" in lowered:
            return OpenMatesCloudError("device_not_approved", status, message)
        return OpenMatesCloudError("invalid_key", status, message)
    if status == 429 or "rate_limited" in lowered:
        return OpenMatesCloudError("rate_limited", status, message)
    return OpenMatesCloudError("unavailable", status, message)


def _scope_name(message: str) -> str:
    """Pull a scope such as `ai:inference` out of a message, else keep the text."""
    for token in message.replace("`", " ").replace("'", " ").replace('"', " ").split():
        cleaned = token.strip(".,;()")
        if ":" in cleaned and "/" not in cleaned:
            return cleaned
    return message

# --- Instance-wide record of a terminal key problem --------------------------
#
# A revoked key, an unapproved device, missing credits or a missing scope affect
# every request of this instance, not one turn. The provider clients record the
# kind (never the cloud's text) for a short time, and the chat's error
# presentation appends the fixed admin message for that kind. Any successful
# cloud call clears the record.

TERMINAL_ERROR_KINDS = frozenset({"invalid_key", "device_not_approved", "insufficient_credits", "missing_scope"})
TERMINAL_ERROR_CACHE_KEY = "openmates_cloud:terminal_error"
TERMINAL_ERROR_TTL_SECONDS = 600


def _cache() -> Any:
    from backend.core.api.app.services.cache import CacheService

    return CacheService()


async def record_cloud_result(error: Optional[OpenMatesCloudError], cache: Any = None) -> None:
    """Remember a terminal key problem, or clear it after a successful call."""
    cache = cache or _cache()
    if error is None:
        await cache.delete(TERMINAL_ERROR_CACHE_KEY)
        return
    if error.kind in TERMINAL_ERROR_KINDS:
        await cache.set(TERMINAL_ERROR_CACHE_KEY, {"kind": error.kind}, ttl=TERMINAL_ERROR_TTL_SECONDS)


async def current_terminal_hint(cache: Any = None) -> Optional[str]:
    """The fixed admin message for a recent terminal key problem, if any (self-host only)."""
    # The key's env entry exists (as the value or the Vault import marker) on every
    # instance that set one; others never touch the cache here.
    if not cloud_enabled() or not _clean(os.getenv(API_KEY_ENV)):
        return None
    cache = cache or _cache()
    record = await cache.get(TERMINAL_ERROR_CACHE_KEY)
    kind = record.get("kind") if isinstance(record, Mapping) else None
    if kind not in TERMINAL_ERROR_KINDS:
        return None
    # The scope name is not kept, so missing_scope gives the generic scope text.
    return OpenMatesCloudError(kind, None).user_message


def with_cloud_hint(message: str, hint: Optional[str]) -> str:
    """Append the admin hint after the standard error text (kept as its prefix)."""
    return f"{message} {hint}" if hint else message
