#!/usr/bin/env python3
"""Route dev work chats by the weekly Claude usage and the owner's named model.

Default routes preserve Opus and Sonnet below 70% used. At 70% used new chats
start on Codex, with security and encryption staying on Claude until it reaches
90% used. Above 90% used existing Claude chats hand off before their next run.

When Codex has no usage left either (owner, 30 Nov), new chats are not refused below
90% used: they start on Claude Sonnet, even when Opus was asked for, the start answer
carries a warning (`sonnet_fallback_note`) and one push tells the owner when this mode
first kicks in. From 90% used the hard stop stays: only security and encryption work
starts (on its own model); everything else waits for Codex or the reset.

The reserve shrinks as the reset nears (owner, 6 Dec): unused usage is lost at the reset, so
the last 10% is kept only until 3 days before it, then 3%, and nothing in the last 24 hours
(`reserve_left`). This applies to Claude and to Codex (`claude_dispatch.codex_reserve_reason`).
Within 3 days of a reset, new chats without a named model prefer the engine whose usable
leftover expires first (`expiring_engine`), even below the 70% switch.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

SWITCH_PERCENT = 70.0
RESERVE_PERCENT = 90.0  # used percent where the full (10%) reserve starts
# (hours before the reset, percent kept in reserve), checked in order; further out: 100 - RESERVE_PERCENT.
RESERVE_SCHEDULE = ((24.0, 0.0), (72.0, 3.0))
PREFER_EXPIRING_HOURS = 72.0
MIN_USABLE_LEFTOVER = 1.0  # percent above the reserve worth steering new chats to
RESERVE_EXEMPT_ENV = "OPENMATES_CLAUDE_RESERVE_EXEMPT"
SAME_WINDOW_SECONDS = 12 * 3600  # reset times of one weekly window wobble by about a minute
SONNET_MODEL = "claude-sonnet-5-5"
CODEX_MODEL = "gpt-6.2-sol"
# Security work and encryption stay on Claude while more than 10% remains.
CLAUDE_ONLY_RE = re.compile(
    r"\b(security|secur(e|ity)[- ]fix|vulnerab\w*|cve-\d+|exploit\w*|pentest\w*|encrypt\w*|decrypt\w*|"
    r"crypto\w*|e2ee|end-to-end|cipher\w*|master[- ]key|chat[- ]key|key[- ](mismatch|rotation|derivation|wrap\w*)|"
    r"zero[- ]knowledge)\b", re.IGNORECASE)
STATE_NAME = "weekly-model.json"
PUSH_CHAT_ID = "claude-weekly-model"
PUSH_TITLE = "Weekly model switch"
PUSH_TIMEOUT = 90
LOCAL_TZ = ZoneInfo("Europe/Berlin")
REPO_ROOT = Path(__file__).resolve().parents[1]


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
    """Percent of weekly usage kept for essential work: 10%, 3% within 3 days of the reset, 0 in the last 24 h."""
    if resets is None:
        return 100 - RESERVE_PERCENT
    hours = (resets - (now or datetime.now(timezone.utc))).total_seconds() / 3600
    for within, kept in RESERVE_SCHEDULE:
        if hours <= within:
            return kept
    return 100 - RESERVE_PERCENT


def reserve_used(record: dict, now: datetime | None = None) -> float:
    """Claude used percent at which the reserve starts for this record's window."""
    return 100 - reserve_left(_resets(record), now)


def reserve_active(now: datetime | None = None, record: dict | None = None) -> bool:
    """True while Claude is inside its time-dependent reserve, until this week's reset."""
    record = current() if record is None else record
    if not switch_active(now, record):
        return False
    kept = reserve_left(_resets(record), now)
    return kept > 0 and float(record.get("used") or 0) > 100 - kept


def _codex_window(reading: dict | None) -> tuple[float, datetime | None]:
    week = ((reading or {}).get("weekly") or {}) if (reading or {}).get("known") else {}
    try:
        resets = datetime.fromisoformat(str(week.get("resets_at")))
    except ValueError:
        return 0.0, None
    return float(week.get("used_percent") or 0), resets if resets.tzinfo else resets.replace(tzinfo=timezone.utc)


def expiring_engine(record: dict, codex_reading: dict | None, now: datetime | None = None) -> str:
    """'claude' or 'codex' when that engine resets within 3 days with usable leftover (the earlier
    reset wins), else ''. Usable means more than MIN_USABLE_LEFTOVER above its current reserve."""
    now = now or datetime.now(timezone.utc)
    candidates = []
    claude_resets = _resets(record)
    if record and claude_resets is not None:
        candidates.append(("claude", float(record.get("used") or 0), claude_resets))
    codex_used, codex_resets = _codex_window(codex_reading)
    if codex_resets is not None:
        candidates.append(("codex", codex_used, codex_resets))
    usable = [(resets, engine) for engine, used, resets in candidates
              if now < resets <= now + timedelta(hours=PREFER_EXPIRING_HOURS)
              and 100 - used - reserve_left(resets, now) > MIN_USABLE_LEFTOVER]
    return min(usable)[1] if usable else ""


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


def claude_only(text: str) -> bool:
    """Security or encryption work with the Claude preference above the reserve."""
    return bool(CLAUDE_ONLY_RE.search(text or ""))


def route(default: str, explicit_model: bool = False, text: str = "", now: datetime | None = None,
          *, live_voice: bool = False, notify=None, usage_override: bool = False,
          reading: dict | None = None, codex_reading: dict | None = None) -> tuple[str, str]:
    """(engine, model) of a new chat: 'claude' or 'codex' per the routing rule in the module doc."""
    notify = notify or push
    if explicit_model or usage_override:
        return ("codex" if default.lower().startswith(("gpt-", "codex")) else "claude"), default
    if default.lower().startswith(("gpt-", "codex")):
        return "codex", default
    if live_voice:
        return "claude", default
    record = current() if reading is None else reading
    in_reserve = float(record.get("used") or 0) >= reserve_used(record, now)
    prefer = expiring_engine(record, _codex_usage() if codex_reading is None else codex_reading, now)
    if prefer == "claude" and not (switch_active(now, record) and in_reserve):
        return "claude", default  # Claude's leftover expires first (owner, 6 Dec)
    if prefer == "codex" and not codex_used_up() and not (claude_only(text) and not in_reserve):
        return "codex", CODEX_MODEL  # Codex's leftover expires first (owner, 6 Dec)
    if switch_active(now, record) and (in_reserve or not claude_only(text)):
        if until := codex_used_up():
            if not in_reserve:
                _notify_fallback(record, until, notify)
                return "claude", SONNET_MODEL
            if claude_only(text):
                return "claude", default  # essential security work at the reserve
        return "codex", CODEX_MODEL
    return "claude", default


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


def fallback_message(used: float, until: str) -> str:
    return f"Low usage: Claude {100 - used:.0f}% left, Codex used up until {until}; new chats start on Sonnet."


def sonnet_fallback_note(now: datetime | None = None) -> str:
    """The warning for a start answer while new chats fall back to Sonnet, else ''."""
    record = current()
    used = float(record.get("used") or 0)
    if not switch_active(now, record) or used >= reserve_used(record, now):
        return ""
    until = codex_used_up(now)
    return fallback_message(used, until).replace("new chats start", "started") if until else ""


def _notify_fallback(record: dict, until: str, notify) -> None:
    """One push per weekly window when the Sonnet fallback first kicks in."""
    record = {**record, **load(), "used": record.get("used"), "resets_at": record.get("resets_at")}
    if record.get("sonnet_fallback_for") == record.get("resets_at"):
        return
    record["sonnet_fallback_for"] = record.get("resets_at")
    record["sonnet_fallback_push_error"] = notify(fallback_message(float(record.get("used") or 0), until))
    _save(record)


def queued_route(model: str, now: datetime | None = None, record: dict | None = None) -> tuple[str, str]:
    """Scheduled and pending starts follow the usage policy, including saved model choices."""
    record = current() if record is None else record
    if switch_active(now, record):
        if float(record.get("used") or 0) < reserve_used(record, now) and (until := codex_used_up(now)):
            _notify_fallback(record, until, push)
            return "claude", SONNET_MODEL
        return "codex", CODEX_MODEL
    return route(model, explicit_model=True, now=now)


def new_chat_model(default: str, explicit_model: bool = False, now: datetime | None = None) -> str:
    """The Claude model a new Claude chat starts on (the switch now moves chats to Codex, not Sonnet)."""
    return default


def _when(resets: datetime) -> str:
    return resets.astimezone(LOCAL_TZ).strftime("%a %H:%M")


def on_message(used: float, resets: datetime) -> str:
    return (f"Weekly Claude usage is at {used:.0f}%: new chats go to Codex until the weekly "
            f"reset ({_when(resets)}), with Claude reserved by the weekly usage rules.")


def off_message() -> str:
    return "Weekly Claude usage reset: new chats start on Claude again."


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
