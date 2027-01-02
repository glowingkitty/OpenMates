"""Authenticated connector exemptions and provider admission at the owner's usage floor."""
from __future__ import annotations

import json
import os
import re
import time
from datetime import datetime, timezone
from pathlib import Path

import claude_weekly_model

DEFAULT_FLOOR = 5.0
OVERRIDE_HINT = ("Marco can lift this, hard stop included, by putting [override usage: reason] anywhere in the "
                 "message or prompt (a reason is required).")
HOLD_PREFIX = "Waiting for provider usage:"
TAG = re.compile(r"\[override usage:\s*([^\]\r\n]+)\]", re.I)
FLOOR_TAG = re.compile(r"\[usage floor:\s*(\d+(?:\.\d+)?)\s*%\]", re.I)
CHAT_ID = re.compile(r"[0-9a-f-]{36}")


RESET_STATE_NAME = "reset-state.json"
RESET_SOURCES = ("owner-confirmed", "cli", "official-api")


def reset_state_path() -> Path:
    base = os.environ.get("OPENMATES_USAGE_GUARD_DIR") or Path.home() / ".cache/openmates/usage-guard"
    return Path(base) / RESET_STATE_NAME


def reset_unrestricted(engine: str, now: float | None = None) -> bool:
    """Rule A (owner, 23 Dec): while a weekly reset is still available for this provider, nothing is restricted.

    Reads the stored reset state (see docs/architecture/infrastructure/usage-resets.md). Unreadable, stale,
    unknown-source or used-up state returns False, which is rule C (the normal limits). Stopgap Python reader
    until the Rust decision in the devhost replaces it."""
    try:
        entry = json.loads(reset_state_path().read_text(encoding="utf-8")).get(engine) or {}
        valid_until = datetime.fromisoformat(str(entry.get("valid_until", ""))).astimezone(timezone.utc)
    except (OSError, ValueError, AttributeError):
        return False
    count = entry.get("count")
    return bool(entry.get("available") and entry.get("source") in RESET_SOURCES and not entry.get("applied_at")
                and (count is None or count > 0)
                and (time.time() if now is None else now) < valid_until.timestamp())


def parse(text: str) -> tuple[str, str, float | None]:
    """Extract usage metadata at the authenticated connector boundary."""
    match, floor = TAG.search(text), FLOOR_TAG.search(text)
    limit = float(floor[1]) if floor else None
    if limit is not None and not 0 <= limit <= 100:
        raise ValueError("Usage floor must be between 0% and 100%.")
    return FLOOR_TAG.sub("", TAG.sub("", text)).strip(), match[1].strip() if match else "", limit


def _path(chat_id: str):
    return claude_weekly_model.state_path().parent / "owner-overrides" / f"{chat_id}.json"


def settings(chat_id: str) -> dict:
    if not CHAT_ID.fullmatch(chat_id):
        return {}
    try:
        return json.loads(_path(chat_id).read_text())
    except (OSError, ValueError):
        return {}


class _AuthenticatedFloor(float):
    """The broker's start gate runs before it has a chat ID to attach the override to."""


def start_floor(reason: str, floor: float | None) -> float | None:
    """Preserve the authenticated override through provider admission before assigning a chat ID."""
    return _AuthenticatedFloor(floor if floor is not None else 0.0) if reason else floor


def record(chat_id: str, reason: str, floor: float | None) -> None:
    if not CHAT_ID.fullmatch(chat_id):
        raise ValueError("An owner usage override needs a chat ID.")
    from claude_usage_guard import _write_json

    prior = settings(chat_id)
    explicit = floor is not None or bool(prior.get("explicit_floor"))
    entry = {"reason": reason or prior.get("reason", ""), "at": time.time(), "explicit_floor": explicit,
             "floor": floor if floor is not None else prior.get("floor") if explicit else None}
    _write_json(_path(chat_id), entry)
    log = _path(chat_id).parent / "audit.jsonl"
    with log.open("a") as handle:
        handle.write(json.dumps({"who": "owner via authenticated dev connector", "chat": chat_id, **entry}) + "\n")


def overridden(chat_id: str) -> bool:
    return bool(settings(chat_id).get("reason"))


def hard_floor(chat_id: str = "") -> float:
    """The owner's own [usage floor: X%] wins; otherwise an override lifts the default stop."""
    entry = settings(chat_id)
    floor = entry.get("floor")
    # Records written before 2026-12-07 stored the default floor next to every override.
    if floor is None or (entry.get("reason") and floor == DEFAULT_FLOOR and not entry.get("explicit_floor")):
        return 0.0 if entry.get("reason") else DEFAULT_FLOOR
    return float(floor)


def claude_floor(chat_id: str = "", floor: float | None = None, *, live_voice: bool = False) -> float:
    """Only live voice or an authenticated override may enter Claude's last five percent."""
    if reset_unrestricted("claude"):
        return 0.0
    if live_voice and floor is None and not settings(chat_id):
        return 0.0
    limit = hard_floor(chat_id) if floor is None else floor
    return limit if isinstance(floor, _AuthenticatedFloor) or overridden(chat_id) else max(DEFAULT_FLOOR, limit)


def configured_floors() -> dict[str, float]:
    """Floors for chats with an explicit override or a per-chat floor."""
    return {path.stem: hard_floor(path.stem) for path in _path("").parent.glob("*.json")
            if CHAT_ID.fullmatch(path.stem)}


def hard_reason(engine: str, floor: float, reading: dict) -> str:
    """Explain a confirmed floor crossing across the provider's current windows."""
    if reset_unrestricted(engine):
        return ""
    if engine == "claude":
        usage = [reading["used"]] if "used" in reading else []
    else:
        usage = [reading[key]["used_percent"] for key in ("weekly", "five_hour") if key in reading]
    if any(100 - used <= floor for used in usage):
        return f"{engine.title()} reached Marco's {floor:g}% hard stop."
    return ""
