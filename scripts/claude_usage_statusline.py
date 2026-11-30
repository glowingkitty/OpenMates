#!/usr/bin/env python3
"""Claude Code statusline: show the weekly usage and record it for the usage guard.

Claude Code gives every statusline call the subscription's ``rate_limits`` (seven_day:
used_percentage, resets_at) from its latest API response. Recording it here gives
``claude_usage_guard.fetch_weekly_usage`` a reading that needs no call to the rate-limited
usage endpoint (blind for 7 h on 29-30 Nov 2026). Configured as ``statusLine`` in
``.claude/settings.json``; it must stay fast and print one line even without a reading.
"""
from __future__ import annotations

import json
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

NAME = "statusline-usage.json"  # claude_usage_guard.STATUSLINE_NAME
REWRITE_SECONDS = 60  # an unchanged reading is rewritten at most once a minute


def state_path() -> Path:
    base = os.environ.get("OPENMATES_USAGE_GUARD_DIR") or Path.home() / ".cache/openmates/usage-guard"
    return Path(base) / NAME


def weekly(status: object) -> tuple[float, float] | None:
    """(used percent, reset epoch) from a statusline status; None without a weekly reading."""
    limits = status.get("rate_limits") if isinstance(status, dict) else None
    week = limits.get("seven_day") if isinstance(limits, dict) else None
    if not isinstance(week, dict):
        return None
    used, resets = week.get("used_percentage"), week.get("resets_at")
    if not isinstance(used, (int, float)) or not isinstance(resets, (int, float)):
        return None
    return float(used), float(resets)


def record(used: float, resets: float, now: float, path: Path) -> bool:
    """Store the reading unless the same one was stored under a minute ago; True when written."""
    try:
        old = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        old = {}
    resets_at = datetime.fromtimestamp(resets, timezone.utc).isoformat()
    if (isinstance(old, dict) and old.get("used") == used and old.get("resets_at") == resets_at
            and now - float(old.get("at") or 0) < REWRITE_SECONDS):
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f"{path.name}.{os.getpid()}.tmp")
    temporary.write_text(json.dumps({"used": used, "resets_at": resets_at, "at": now, "source": "statusline"}),
                         encoding="utf-8")
    temporary.replace(path)
    return True


def line(status: object, reading: tuple[float, float] | None) -> str:
    model = (status.get("model") or {}).get("display_name", "") if isinstance(status, dict) else ""
    if reading is None:
        return model
    resets = datetime.fromtimestamp(reading[1]).strftime("%a %H:%M")
    return " · ".join(part for part in (model, f"week {reading[0]:.0f}% used, resets {resets}") if part)


def main() -> int:
    try:
        status = json.loads(sys.stdin.read() or "{}")
    except ValueError:
        status = {}
    reading = weekly(status)
    if reading is not None:
        try:
            record(*reading, time.time(), state_path())
        except OSError:  # a full or read-only disk must not break the statusline; the guard then reports blind
            sys.stderr.write("weekly usage reading not saved\n")
    print(line(status, reading))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
