"""Authoritative participant access and per-recipient projection for Team direct chats.

These checks deliberately use Directus membership rows, never the Team chat
cache or the creator's ownership. A removed member loses access immediately.
"""

from __future__ import annotations

import json
import re
from typing import Any, Iterable

from backend.core.api.app.services.directus.team_methods import hash_id
from backend.core.api.app.services.pq_envelope_service import PQ_KEY_ID_RE, valid_omdm2


_HASH = re.compile(r"^[0-9a-f]{64}$")
_KEY_ID = re.compile(r"^[A-Za-z0-9_.:-]{1,128}$")
_ENVELOPE = re.compile(r"^OMDM1\.[A-Za-z0-9._-]{16,16378}$")
DIRECT_FIELDS = frozenset({"chat_visibility", "participant_user_hashes", "participant_key_envelopes"})


def is_personal_retention_chat(metadata: dict[str, Any] | None, owner_hash: str) -> bool:
    """Personal retention must not delete shared Team or malformed private rows."""
    return (
        isinstance(metadata, dict)
        and metadata.get("hashed_user_id") == owner_hash
        and metadata.get("hashed_team_id") is None
        and not is_direct_chat(metadata)
    )


class _DirectProjection(dict):
    """In-process marker; never serialized as a key in an outbound payload."""

    def __init__(self, metadata: dict[str, Any], user_hash: str):
        super().__init__(metadata)
        self.user_hash = user_hash


def is_direct_chat(metadata: dict[str, Any] | None) -> bool:
    return isinstance(metadata, dict) and (
        metadata.get("chat_visibility") not in (None, "team")
        or metadata.get("participant_user_hashes") is not None
        or metadata.get("participant_key_envelopes") is not None
    )


def _json_field(value: Any) -> Any:
    if isinstance(value, str):
        try:
            return json.loads(value)
        except (TypeError, ValueError) as exc:
            raise ValueError("Malformed direct chat metadata") from exc
    return value


def validate_direct_chat_metadata(metadata: dict[str, Any]) -> tuple[list[str], dict[str, dict[str, str]]]:
    """Fail closed if either participant or envelope is missing or malformed."""
    if metadata.get("chat_visibility") != "direct":
        raise ValueError("Not a direct chat")
    members = _json_field(metadata.get("participant_user_hashes"))
    envelopes = _json_field(metadata.get("participant_key_envelopes"))
    if (
        not isinstance(members, list)
        or len(members) != 2
        or any(not isinstance(item, str) or not _HASH.fullmatch(item) for item in members)
        or len(set(members)) != 2
        or not isinstance(envelopes, dict)
        or set(envelopes) != set(members)
        or not isinstance(metadata.get("hashed_team_id"), str)
        or not _HASH.fullmatch(metadata["hashed_team_id"])
        or metadata.get("encrypted_chat_key") not in (None, "")
    ):
        raise ValueError("Malformed direct chat metadata")
    for envelope in envelopes.values():
        if not _valid_envelope(envelope):
            raise ValueError("Malformed direct chat metadata")
    return members, envelopes


_V2_FIELDS = frozenset({"pq_key_id", "encrypted_chat_key_v2"})


def _valid_envelope(envelope: Any) -> bool:
    """key_id plus an OMDM1 and/or OMDM2 copy; v1 may be absent only with v2; the v2 pair is both-or-neither."""
    if not isinstance(envelope, dict) or "key_id" not in envelope:
        return False
    extra = set(envelope) - {"key_id", "encrypted_chat_key"}
    has_v2 = bool(extra & _V2_FIELDS)
    if extra - _V2_FIELDS - {"pq_confirmed"} or (has_v2 and not _V2_FIELDS <= extra):
        return False
    if "pq_confirmed" in extra and (not has_v2 or not isinstance(envelope["pq_confirmed"], bool)):
        return False
    if not isinstance(envelope["key_id"], str) or not _KEY_ID.fullmatch(envelope["key_id"]):
        return False
    v1 = envelope.get("encrypted_chat_key")
    if v1 is None:
        if not has_v2:
            return False
    elif not isinstance(v1, str) or not _ENVELOPE.fullmatch(v1):
        return False
    if has_v2 and (not isinstance(envelope["pq_key_id"], str) or not PQ_KEY_ID_RE.fullmatch(envelope["pq_key_id"])
                   or not valid_omdm2(envelope["encrypted_chat_key_v2"])):
        return False
    return True


def project_direct_chat_metadata(metadata: dict[str, Any], user_id: str) -> dict[str, Any]:
    """Return only the caller's wrapper in the legacy outbound key field."""
    user_hash = hash_id(user_id)
    if isinstance(metadata, _DirectProjection):
        if metadata.user_hash != user_hash:
            raise PermissionError("Direct chat access denied")
        return metadata
    members, envelopes = validate_direct_chat_metadata(metadata)
    if user_hash not in members:
        raise PermissionError("Direct chat access denied")
    projected = dict(metadata)
    projected["participant_user_hashes"] = members
    projected.pop("participant_key_envelopes", None)
    own = envelopes[user_hash]
    # Never null: the caller's OMDM1 copy while it exists, else its OMDM2 copy, so
    # per-turn opaque comparisons keep working after v1 retirement.
    projected["encrypted_chat_key"] = own.get("encrypted_chat_key") or own.get("encrypted_chat_key_v2")
    if own.get("encrypted_chat_key_v2"):
        projected["encrypted_chat_key_v2"] = own["encrypted_chat_key_v2"]
        projected["pq_key_id"] = own["pq_key_id"]
    return _DirectProjection(projected, user_hash)


async def require_direct_chat_access(
    directus_service: Any,
    metadata: dict[str, Any] | None,
    user_id: str,
    team_id: str | None = None,
) -> dict[str, Any]:
    """Check active Team and participant rows, then return caller-safe metadata."""
    if not is_direct_chat(metadata):
        raise ValueError("Not a direct chat")
    projected = project_direct_chat_metadata(metadata, user_id)
    team_hash = metadata["hashed_team_id"]
    if team_id is not None and hash_id(team_id) != team_hash:
        raise PermissionError("Direct chat access denied")
    params = {
        "filter[hashed_team_id][_eq]": team_hash,
        "filter[hashed_user_id][_eq]": hash_id(user_id),
        "filter[status][_eq]": "active",
        "fields": "id",
        "limit": 1,
    }
    rows = await directus_service.get_items(
        "team_memberships", params=params, no_cache=True, admin_required=True,
    )
    teams = await directus_service.get_items(
        "teams",
        params={
            "filter[hashed_team_id][_eq]": team_hash,
            "filter[status][_eq]": "active",
            "fields": "id",
            "limit": 1,
        },
        no_cache=True,
        admin_required=True,
    )
    if not isinstance(rows, list) or not rows or not isinstance(teams, list) or not teams:
        raise PermissionError("Direct chat access denied")
    return projected


async def filter_direct_chat_metadata(
    directus_service: Any,
    rows: list[dict[str, Any]],
    user_id: str,
    team_id: str | None = None,
) -> list[dict[str, Any]]:
    """Filter and project mixed Team list/sync rows without exposing peer wrappers."""
    result = []
    for row in rows:
        if is_direct_chat(row):
            try:
                result.append(await require_direct_chat_access(directus_service, row, user_id, team_id))
            except (PermissionError, ValueError):
                continue
        else:
            result.append(row)
    return result


async def team_chat_relay_recipient_hashes(
    directus_service: Any,
    chat_id: str,
    team_id: str,
    active_member_hashes: Iterable[str],
) -> list[str]:
    """Narrow a Team message relay to who may see the chat.

    A Direct chat's live messages go only to its two active participants; other
    Team members must not learn that the pair exchanged a message, even as
    ciphertext. Ordinary Team chats keep the full active-member fan-out.
    Fails closed: a missing, unreadable or malformed row relays to no one (the
    recipients still receive the message through sync).
    """
    rows = await directus_service.get_items(
        "chats",
        params={
            "filter[id][_eq]": chat_id,
            "fields": "id,hashed_team_id,chat_visibility,participant_user_hashes,"
                      "participant_key_envelopes,encrypted_chat_key",
            "limit": 1,
        },
        no_cache=True, admin_required=True,
    )
    # The relay runs after the message commit, so the chat row exists; a missing
    # or unreadable row is treated like a malformed one.
    if not isinstance(rows, list) or not rows or not isinstance(rows[0], dict):
        return []
    if not is_direct_chat(rows[0]):
        return list(dict.fromkeys(active_member_hashes))
    row = rows[0]
    try:
        members, _ = validate_direct_chat_metadata(row)
    except ValueError:
        return []
    if row["hashed_team_id"] != hash_id(team_id):
        return []
    return [member for member in dict.fromkeys(active_member_hashes) if member in members]
