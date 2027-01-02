#!/usr/bin/env python3
"""Choose Codex for new work, with Claude available at the Codex usage floor.

The owner may name a model. Live voice uses Claude and has its own admission policy.
Provider and project admission checks run before a launch or handover.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

SWITCH_PERCENT = 70.0
CLAUDE_FLOOR = 5.0
CODEX_FLOOR = 1.0
RESERVE_EXEMPT_ENV = "OPENMATES_CLAUDE_RESERVE_EXEMPT"
SAME_WINDOW_SECONDS = 12 * 3600  # reset times of one weekly window wobble by about a minute
SONNET_MODEL = "claude-sonnet-5-5"
OPUS_MODEL = "claude-opus-5-6"  # the one place that names the Opus version of coding chats
CODEX_MODEL = "gpt-6.2-sol"
STATE_NAME = "weekly-model.json"
PUSH_CHAT_ID = "claude-weekly-model"
PUSH_TITLE = "Weekly model switch"
PUSH_TIMEOUT = 90
LOCAL_TZ = ZoneInfo("Europe/Berlin")
REPO_ROOT = Path(__file__).resolve().parents[1]


def current_model(model: str) -> str:
    """The model a chat runs on now: any versioned Opus id (an older transcript, pin or queue entry) means OPUS_MODEL."""
    return OPUS_MODEL if model.startswith("claude-opus-") else model


def state_path() -> Path:
    base = os.environ.get("OPENMATES_USAGE_GUARD_DIR") or Path.home() / ".cache/openmates/usage-guard"
    return Path(base) / STATE_NAME


def load() -> dict:
    try:
        data = json.loads(state_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _save(record: dict) -> None:
    path = state_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(record, indent=1, sort_keys=True), encoding="utf-8")
    tmp.replace(path)


def _resets(record: dict) -> datetime | None:
    try:
        value = datetime.fromisoformat(str(record.get("resets_at", "")))
    except ValueError:
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def current(*, force: bool = False) -> dict:
    """Read current Claude usage for admission, independently of notification state."""
    import claude_usage_guard

    try:
        reading = claude_usage_guard.fetch_usage_reading(force=force)
    except claude_usage_guard.UsageUnavailable:
        return {}
    return {**reading, "active": float(reading["used"]) >= SWITCH_PERCENT}


def switch_active(now: datetime | None = None, record: dict | None = None) -> bool:
    """True while new chats go to Codex: the switch is on and its reset has not passed."""
    record = current() if record is None else record
    resets = _resets(record)
    now = now or datetime.now(timezone.utc)
    return bool(record.get("active")) and resets is not None and now < resets


sonnet_active = switch_active  # name used by older callers (dev connector)


def reserve_left(resets: datetime | None, now: datetime | None = None) -> float:
    """Keep five percent of each Claude weekly window for live voice."""
    return CLAUDE_FLOOR


def reserve_used(record: dict, now: datetime | None = None) -> float:
    return 100 - reserve_left(_resets(record), now)


def reserve_active(now: datetime | None = None, record: dict | None = None) -> bool:
    """True while Claude is within its weekly voice reserve."""
    import owner_usage

    record = current() if record is None else record
    reset = _resets(record)
    if owner_usage.reset_unrestricted("claude"):
        return False
    return bool(reset and (now or datetime.now(timezone.utc)) < reset
                and float(record.get("used") or 0) >= reserve_used(record, now))


def needs_handoff(chat_id: str, now: datetime | None = None, *, exemption: str = "") -> bool:
    """Existing Claude work must move engines when the reserve is active."""
    import owner_usage
    from codex_usage_handover import is_successor

    record = current()
    if is_successor(chat_id):
        return False
    if owner_usage.overridden(chat_id) or exemption in ("owner-model", "live-voice") or not reserve_active(now, record):
        return False
    try:
        finisher = json.loads(state_path().with_name("reserve-finisher.json").read_text())
    except (OSError, ValueError):
        finisher = {}
    return not (finisher.get("chat") == chat_id and finisher.get("resets_at") == record.get("resets_at"))


def allow_finisher(chat_id: str) -> None:
    """Allow one already-running chat to finish in the current weekly window."""
    record = current()
    if not reserve_active(record=record) or not re.fullmatch(r"[0-9a-fA-F-]{36}", chat_id):
        raise ValueError("The reserve finisher requires an active reserve and a full chat ID")
    path = state_path().with_name("reserve-finisher.json")
    tmp = path.with_suffix(f".{os.getpid()}.tmp")
    tmp.write_text(json.dumps({"chat": chat_id, "resets_at": record["resets_at"]}))
    tmp.replace(path)


SAVING = Path("/home/superdev/projects/openmates-dev-mcp/saving.json")


def codex_enabled() -> bool:
    """False while `codex` is false in saving.json: the owner has no Codex subscription (2 Jan 2027, TASK-3364).
    One switch turns it back; absent or unreadable means on, as before. Running Codex chats are not touched."""
    try:
        return json.loads(SAVING.read_text(encoding="utf-8")).get("codex", True) is not False
    except (OSError, ValueError):
        return True


def route(default: str, explicit_model: bool = False, text: str = "", now: datetime | None = None,
          *, live_voice: bool = False, notify=None, usage_override: bool = False,
          reading: dict | None = None, codex_reading: dict | None = None) -> tuple[str, str]:
    """Select a model by owner choice and measured capacity before admission."""
    import owner_usage

    default = current_model(default)
    codex_default = default.lower().startswith(("gpt-", "codex"))
    if not codex_enabled():
        named = explicit_model and not codex_default  # a Claude model the owner named stays; otherwise Sonnet
        return "claude", default if named else SONNET_MODEL
    if live_voice:
        return "claude", SONNET_MODEL if codex_default else default
    if explicit_model:
        return ("codex" if codex_default else "claude"), default
    codex = _codex_usage() if codex_reading is None else codex_reading
    if codex.get("known") and owner_usage.hard_reason("codex", CODEX_FLOOR, codex):
        cheaper = OPUS_MODEL if owner_usage.reset_unrestricted("claude") else SONNET_MODEL
        return "claude", cheaper if codex_default else default
    return "codex", default if codex_default else CODEX_MODEL


def _codex_usage() -> dict:
    import codex_chats

    return codex_chats.usage()


def codex_used_up(now: datetime | None = None) -> str:
    """'' while Codex can run a turn, else when its exhausted usage window resets ('Thu 13:08')."""
    import codex_chats

    windows = codex_chats.exhausted_windows()
    if windows:
        windows = codex_chats.exhausted_windows(codex_chats.usage(force=True))
    if not windows:
        return ""
    resets = [stamp for _, _, stamp in (w.partition(":") for w in windows) if stamp[:1].isdigit()]
    return _when(max(datetime.fromisoformat(r) for r in resets)) if resets else "its reset"


def sonnet_fallback_note(now: datetime | None = None) -> str:
    """Older callers may ask for a banner; admission now reports the provider actually selected."""
    return ""


def queued_route(model: str, now: datetime | None = None, record: dict | None = None, *,
                 explicit_model: bool = False, live_voice: bool = False) -> tuple[str, str]:
    """Re-evaluate capacity for a queued start while preserving a named model."""
    return route(model, explicit_model, now=now, live_voice=live_voice, reading=record)


def new_chat_model(default: str, explicit_model: bool = False, now: datetime | None = None) -> str:
    """The Claude model a new Claude chat starts on (the switch now moves chats to Codex, not Sonnet)."""
    return current_model(default)


def _when(resets: datetime) -> str:
    return resets.astimezone(LOCAL_TZ).strftime("%a %H:%M")


def on_message(used: float, resets: datetime) -> str:
    return f"Weekly Claude usage is at {used:.0f}%. The weekly window resets at {_when(resets)}."


def off_message() -> str:
    return "The weekly Claude usage window reset."


def push(text: str) -> str:
    """One ✅ push to the owner; '' or the error (never raises)."""
    command = [sys.executable, str(REPO_ROOT / "scripts" / "agent_question.py"), "done", "--force",
               "--summary", text]
    env = dict(os.environ, CLAUDE_CODE_SESSION_ID=PUSH_CHAT_ID, CLAUDE_CHAT_TITLE=PUSH_TITLE)
    try:
        result = subprocess.run(command, capture_output=True, text=True, timeout=PUSH_TIMEOUT, env=env,
                                check=False, cwd=str(REPO_ROOT))
    except (OSError, subprocess.TimeoutExpired) as error:
        return f"{type(error).__name__}: {error}"
    return "" if result.returncode == 0 else (result.stderr.strip() or result.stdout.strip())[-300:]


def update(used: float, resets: datetime, now: datetime | None = None, notify=push) -> str:
    """Record one usage reading; returns 'on', 'off' or '' (no change). Pushes on a change.

    The switch ends when the recorded reset time passes or a reading of a new weekly
    window is below the threshold (usage only falls at the reset)."""
    now = now or datetime.now(timezone.utc)
    record = load()
    was_on = bool(record.get("active"))
    recorded = _resets(record)
    # Readings of one window come from two sources (usage endpoint, statusline) that can differ
    # by a point; usage only falls at the reset, so a lower reading of the same window never turns
    # the switch off or lowers the stored value (it flapped on and off at 70% on 30 Nov).
    same_window = recorded is not None and abs((resets - recorded).total_seconds()) < SAME_WINDOW_SECONDS
    if was_on and same_window and now < recorded:
        used = max(used, float(record.get("used") or 0))
    is_on = used >= SWITCH_PERCENT and now < resets
    record.update({"used": used, "checked_at": now.isoformat(timespec="seconds")})
    change = ""
    if is_on and not switch_active(now, record):
        change = "on"
        record.update({"active": True, "since": now.isoformat(timespec="seconds"), "resets_at": resets.isoformat()})
        record["push_error"] = notify(on_message(used, resets))
    elif not is_on and was_on:
        change = "off"
        record.update({"active": False, "ended_at": now.isoformat(timespec="seconds")})
        record["push_error"] = notify(off_message())
    _save(record)
    return change


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("command", choices=("status", "check", "allow-finisher"))
    parser.add_argument("--chat", default="")
    args = parser.parse_args(argv)
    if args.command == "allow-finisher":
        allow_finisher(args.chat)
        print("The designated running Claude chat may finish in this weekly window.")
        return 0
    if args.command == "check":
        from claude_usage_guard import fetch_weekly_usage

        used, resets = fetch_weekly_usage()
        print(f"used {used:.1f}%, resets {resets.isoformat()}: {update(used, resets) or 'no change'}")
    record = load()
    print(json.dumps({**record, "codex_active": switch_active(record=record), "reserve_active": reserve_active(record=record)}, indent=1, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
