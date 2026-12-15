"""Post-quantum v2 envelope rules shared by Direct chats and Team key rotation.

The server never opens an envelope; it validates shape only (docs/plans/
post-quantum-hybrid/plan.yml). This module owns the v2 shape checks, the
cut-over date after which v1-only writes for X-Wing-enrolled recipients are
refused, and legacy-reader tracking: the last time a first-party session
WITHOUT the `pq-envelopes-v2` client capability was seen for an account.

Legacy-reader hook point: the first-party dependency of the Direct-chat key
routes (`_tracked_user`). Old clients call these routes on every Team start and
before every Direct chat, and new clients are the only ones that send the
capability header, so this is the narrowest place that observes every
client generation without touching the global auth path.
"""

from __future__ import annotations

import base64
import binascii
import json
import re
import time
from datetime import datetime, timezone
from typing import Any

PQ_CAPABILITY = "pq-envelopes-v2"
CAPABILITY_HEADER = "X-OpenMates-Client-Capabilities"
PQ_V1_WRITE_CUTOFF = datetime(2027, 3, 31, tzinfo=timezone.utc)
LEGACY_READER_WINDOW_SECONDS = 30 * 24 * 3600
LEGACY_WRITE_THROTTLE_SECONDS = 3600
PQ_ENVELOPE_REQUIRED = "PQ_ENVELOPE_REQUIRED"
MAX_ENVELOPE_CHARS = 4096
KEM_ID = "xwing-d11"

OMDM2_RE = re.compile(r"^OMDM2\.[A-Za-z0-9_-]{16,}$")
OMTK2_RE = re.compile(r"^OMTK2\.[A-Za-z0-9_-]{16,}$")
PQ_KEY_ID_RE = re.compile(r"^[0-9a-f]{64}$")


def now() -> datetime:
    """Injectable clock: tests monkeypatch this function."""
    return datetime.now(timezone.utc)


def cutoff_passed() -> bool:
    return now() >= PQ_V1_WRITE_CUTOFF


def valid_omdm2(value: Any) -> bool:
    return isinstance(value, str) and len(value) <= MAX_ENVELOPE_CHARS and bool(OMDM2_RE.fullmatch(value))


def valid_omtk2(value: Any) -> bool:
    return isinstance(value, str) and len(value) <= MAX_ENVELOPE_CHARS and bool(OMTK2_RE.fullmatch(value))


def envelope_key_id(value: Any, prefix: str) -> str | None:
    """The recipient X-Wing key id named in a v2 envelope's outer header, or None.

    Mirrors `pq_seal::envelope_key_id` in the Rust core: the body after the
    prefix is base64url (no padding) JSON with `v` 2, `kem` xwing-d11 and a
    64-hex `key_id`. The server cannot open the envelope; it only checks that
    it is addressed to the recipient's registered key.
    """
    if not isinstance(value, str) or len(value) > MAX_ENVELOPE_CHARS or not value.startswith(prefix):
        return None
    body = value[len(prefix):]
    try:
        outer = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
    except (ValueError, binascii.Error):
        return None
    if not isinstance(outer, dict) or outer.get("v") != 2 or outer.get("kem") != KEM_ID:
        return None
    key_id = outer.get("key_id")
    return key_id if isinstance(key_id, str) and PQ_KEY_ID_RE.fullmatch(key_id) else None


def parse_capabilities(header_value: str | None) -> set[str]:
    return {part.strip() for part in (header_value or "").split(",") if part.strip()}


def request_has_pq_capability(request: Any) -> bool:
    headers = getattr(request, "headers", None) or {}
    return PQ_CAPABILITY in parse_capabilities(headers.get(CAPABILITY_HEADER))


def _cache_key(user_hash: str) -> str:
    return f"pq_legacy_reader_seen:{user_hash}"


async def note_session(directus: Any, cache: Any, request: Any, user_hash: str) -> None:
    """Record a legacy session (no capability) at most hourly: cache first, DB persisted."""
    if request_has_pq_capability(request):
        return
    ts = int(time.time())
    cached = await cache.get(_cache_key(user_hash))
    if isinstance(cached, int) and ts - cached < LEGACY_WRITE_THROTTLE_SECONDS:
        return
    rows = await directus.get_items(
        "account_chat_keys",
        params={"filter[hashed_user_id][_eq]": user_hash, "fields": "id,legacy_reader_seen_at", "limit": 1},
        no_cache=True, admin_required=True,
    )
    if isinstance(rows, list) and rows:
        stored = rows[0].get("legacy_reader_seen_at")
        if not (isinstance(stored, int) and ts - stored < LEGACY_WRITE_THROTTLE_SECONDS):
            await directus.update_item("account_chat_keys", rows[0]["id"],
                                       {"legacy_reader_seen_at": ts}, admin_required=True)
    # Accounts without an identity row have no v2 copy to protect yet.
    await cache.set(_cache_key(user_hash), ts, ttl=LEGACY_WRITE_THROTTLE_SECONDS)


async def legacy_reader_active(directus: Any, cache: Any, user_hash: str) -> bool:
    """Seen a session without the capability within 30 days (cache, DB fallback on miss)."""
    seen = await cache.get(_cache_key(user_hash)) if cache is not None else None
    if not isinstance(seen, int):
        rows = await directus.get_items(
            "account_chat_keys",
            params={"filter[hashed_user_id][_eq]": user_hash, "fields": "legacy_reader_seen_at", "limit": 1},
            no_cache=True, admin_required=True,
        )
        seen = rows[0].get("legacy_reader_seen_at") if isinstance(rows, list) and rows else None
        seen = seen if isinstance(seen, int) else 0
        if cache is not None:
            await cache.set(_cache_key(user_hash), seen, ttl=LEGACY_WRITE_THROTTLE_SECONDS)
    return seen > 0 and int(time.time()) - seen < LEGACY_READER_WINDOW_SECONDS
