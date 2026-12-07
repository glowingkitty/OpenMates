"""Authenticated connector exemptions and provider admission at the owner's usage floor."""
from __future__ import annotations

import json
import re
import time

import claude_weekly_model

DEFAULT_FLOOR = 5.0
OVERRIDE_HINT = ("Marco can lift this, hard stop included, by putting [override usage: reason] anywhere in the "
                 "message or prompt (a reason is required).")
HOLD_PREFIX = "Waiting for provider usage:"
TAG = re.compile(r"\[override usage:\s*([^\]\r\n]+)\]", re.I)
FLOOR_TAG = re.compile(r"\[usage floor:\s*(\d+(?:\.\d+)?)\s*%\]", re.I)
CHAT_ID = re.compile(r"[0-9a-f-]{36}")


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


def start_floor(reason: str, floor: float | None) -> float | None:
    """The floor for a start that has no chat ID yet: the owner's override lifts the hard stop."""
    return 0.0 if reason and floor is None else floor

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


def configured_floors() -> dict[str, float]:
    """Floors for chats with an explicit override or a per-chat floor."""
    return {path.stem: hard_floor(path.stem) for path in _path("").parent.glob("*.json")
            if CHAT_ID.fullmatch(path.stem)}


def hard_reason(engine: str, floor: float, reading: dict) -> str:
    """Explain a confirmed floor crossing across the provider's current windows."""
    if engine == "claude":
        usage = [reading["used"]] if "used" in reading else []
    else:
        usage = [reading[key]["used_percent"] for key in ("weekly", "five_hour") if key in reading]
    if any(100 - used <= floor for used in usage):
        return f"{engine.title()} reached Marco's {floor:g}% hard stop."
    return ""
