"""Durable eligibility and verified address lookup for optional notification email."""

from __future__ import annotations

import json
import logging
from datetime import datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

from backend.core.api.app.utils.newsletter_utils import hash_email


logger = logging.getLogger(__name__)

NOTIFICATION_USER_FIELDS = [
    "id", "status", "hashed_email", "vault_key_id", "encrypted_notification_email",
    "email_notifications_enabled", "email_notification_preferences",
    "email_notification_preference_choices", "backup_reminder_interval_days", "language", "darkmode",
]
DEFAULT_NOTIFICATION_PREFERENCES = {
    "aiResponses": True,
    "workflowRuns": True,
    "includeContent": False,
    "backupReminder": False,
    "webhookChats": False,
}
NOTIFICATION_CATEGORIES = frozenset(("aiResponses", "workflowRuns"))


def _json_object(value: Any) -> dict[str, Any]:
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except (TypeError, ValueError):
            return {}
    return value if isinstance(value, dict) else {}


def notification_category_enabled(user: dict[str, Any] | None, category: str) -> bool:
    """Require master permission and a category choice; legacy workflow mail stays off."""
    if category not in NOTIFICATION_CATEGORIES or not isinstance(user, dict):
        return False
    if user.get("email_notifications_enabled") is not True:
        return False
    choices = _json_object(user.get("email_notification_preference_choices"))
    master_choice = choices.get("enabled")
    category_choice = choices.get(category)
    if isinstance(master_choice, dict) and master_choice.get("source") == "user" and master_choice.get("value") is False:
        return False
    if isinstance(category_choice, dict) and category_choice.get("source") == "user" and category_choice.get("value") is False:
        return False
    preferences = _json_object(user.get("email_notification_preferences"))
    return preferences.get(category, category == "aiResponses") is True


def preview_enabled(user: dict[str, Any] | None) -> bool:
    """Content is never included just because notification email is enabled."""
    if not isinstance(user, dict) or user.get("email_notifications_enabled") is not True:
        return False
    choices = _json_object(user.get("email_notification_preference_choices"))
    master_choice = choices.get("enabled")
    if isinstance(master_choice, dict) and master_choice.get("source") == "user" and master_choice.get("value") is False:
        return False
    choice = choices.get("includeContent")
    return (
        _json_object(user.get("email_notification_preferences")).get("includeContent") is True
        and isinstance(choice, dict)
        and choice.get("value") is True
        and choice.get("source") == "user"
    )


def push_chat_title_enabled(push_preferences: Any) -> bool:
    """Same default-on rule for the push channel's own preference map."""
    return _json_object(push_preferences).get("includeChatTitle", True) is not False

def push_preview_enabled(push_preferences: Any) -> bool:
    """Answer excerpt in the device-sealed push body: default on, explicit opt-out
    (owner decision, 27 Nov: notifications must show the actual answer). The older
    default-off `includePreview` key is deliberately not read: web settings stored
    its default `false`, which is indistinguishable from a real opt-out."""
    return _json_object(push_preferences).get("includeAnswerText", True) is not False


def _minute_of_day(value: Any) -> int:
    hours, minutes = str(value).split(":")
    return int(hours) * 60 + int(minutes)


def quiet_hours_now(quiet: dict[str, Any], local: datetime) -> bool:
    """Whether the user's local time lies in their quiet hours. A night across
    midnight belongs to the day it starts on; days count from 0 (Sunday)."""
    if quiet.get("on") is not True:
        return False
    start, end = _minute_of_day(quiet["from"]), _minute_of_day(quiet["until"])
    minute = local.hour * 60 + local.minute
    if start <= end:
        inside, began = start <= minute < end, local
    else:
        inside = minute >= start or minute < end
        began = local if minute >= start else local - timedelta(days=1)
    return inside and began.isoweekday() % 7 in quiet["days"]


def saved_quiet_hours_preferences(push_preferences: Any) -> dict[str, Any] | None:
    """The push preferences for the session answer, only for users with saved quiet hours."""
    preferences = _json_object(push_preferences)
    return preferences if isinstance(preferences.get("quietHours"), dict) else None


def quiet_hours_reminder_key(task_id: str) -> str:
    """Cache key that marks the answer of this AI task as one a timed reminder asked for."""
    return f"quiet_hours_reminder:{task_id}"


async def quiet_hours_hold_push(
    push_preferences: Any, user_id: str, *, profile: dict[str, Any], directus: Any,
    cache: Any = None, task_id: str | None = None, now: datetime | None = None,
) -> bool:
    """True when the user's saved quiet hours hold this push back; it is dropped, not
    sent later. Without a saved entry nothing is looked up and nothing changes.
    A reminder with a time still comes through when the user allows it.
    """
    quiet = _json_object(push_preferences).get("quietHours")
    if not isinstance(quiet, dict):
        return False
    zone = profile.get("timezone")
    if not zone and directus is not None:
        row = await directus.get_user_fields_direct(user_id, ["timezone"])
        zone = row.get("timezone") if isinstance(row, dict) else None
    try:
        local = (now or datetime.now(timezone.utc)).astimezone(ZoneInfo(zone))
        held = quiet_hours_now(quiet, local)
    except (KeyError, TypeError, ValueError, OSError) as exc:
        # Unknown local time: a push too many is better than one silently lost.
        logger.warning("Quiet hours not applied, time zone or entry unreadable (%s)", type(exc).__name__)
        return False
    if held and task_id and cache is not None and "reminders" in (quiet.get("allow") or []):
        return not await cache.get(quiet_hours_reminder_key(task_id))
    return held


def notification_headline(sender: str, title: str | None) -> str:
    """Short, shared wording for push and email: "<Mate> in <chat title>"."""
    sender = " ".join((sender or "").split())[:60] or "Mate"
    title = " ".join((title or "").split())[:60]
    return f"{sender} in {title}" if title else ""

def workflow_identity_enabled(user: dict[str, Any] | None) -> bool:
    """Match reminder identity defaults while preserving explicit hide-content.

    Stored legacy/default includeContent=False is not a deliberate user choice.
    Output excerpts still require the independent preview_enabled opt-in.
    """
    if not isinstance(user, dict):
        return False
    choices = user.get("email_notification_preference_choices") or {}
    if isinstance(choices, str):
        try:
            choices = json.loads(choices)
        except ValueError:
            return False
    if not isinstance(choices, dict):
        return False
    choice = choices.get("includeContent")
    return not (isinstance(choice, dict) and choice.get("source") == "user" and choice.get("value") is False)


async def load_notification_user(directus: Any, user_id: str) -> dict[str, Any] | None:
    """Read from Directus, bypassing potentially stale or missing user cache."""
    if not user_id:
        return None
    user = await directus.get_user_fields_direct(user_id, NOTIFICATION_USER_FIELDS, no_cache=True)
    if not isinstance(user, dict) or user.get("id") != user_id:
        return None
    return user


async def resolve_notification_email(directus: Any, encryption: Any, user: dict[str, Any]) -> str | None:
    """Use only the verified account address; never trust a caller-supplied address."""
    user_id = user.get("id")
    hashed_email = user.get("hashed_email")
    if not user_id or not hashed_email:
        return None
    rows = await directus.get_items(
        "account_contact_emails",
        params={
            "filter": {"user_id": {"_eq": user_id}, "hashed_email": {"_eq": hashed_email},
                       "purpose": {"_eq": "account_lifecycle"}, "verified_at": {"_nnull": True}},
            "fields": "user_id,hashed_email,purpose,verified_at,encrypted_email_address",
            "limit": 1,
        },
        admin_required=True,
        raise_on_error=True,
        no_cache=True,
    )
    row = rows[0] if rows else None
    if not isinstance(row, dict) or row.get("user_id") != user_id or row.get("hashed_email") != hashed_email:
        return None
    if row.get("purpose") != "account_lifecycle" or not row.get("verified_at"):
        return None
    ciphertext = row.get("encrypted_email_address")
    if not ciphertext:
        return None
    email = await encryption.decrypt_account_contact_email(ciphertext)
    if not isinstance(email, str) or not email.strip():
        return None
    email = email.strip()
    # The global block endpoint hashes lowercased, trimmed email. Account
    # hashed_email can reflect the original signup casing, so derive it anew.
    ignored = await directus.get_items(
        "ignored_emails",
        params={"filter": {"hashed_email": {"_eq": hash_email(email.lower())}},
                "fields": "id", "limit": 1},
        admin_required=True,
        raise_on_error=True,
        no_cache=True,
    )
    return None if ignored else email
