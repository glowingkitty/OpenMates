#!/usr/bin/env python3
"""Chat coordinator: chats held by the disk coordinator get a full cleanup, Marco an alert only if it fails.

On 30 Nov 2026 the Apple performance chat and others sat 5+ hours waiting on disk space for CI
and nothing reacted: the watchdog only looked at chats it already saw as stalled and matched
them by Task id, while disk ledger requests carry no Task id. This check reads the ledger itself.

- A wait older than CLEANUP_AFTER (15 min) queues every cleanup kind at once, and again at most
  every CLEANUP_AFTER while the wait lasts.
- Requests still waiting SETTLE seconds after the first cleanup of a spell mean the cleanup could
  not free enough: Marco gets one alert per wait spell.
- A spell ends when no request has waited CLEANUP_AFTER; the next one starts fresh.
"""
from __future__ import annotations

import json
import re
import sqlite3
import sys
from pathlib import Path

CLEANUP_AFTER = 15 * 60
SETTLE = 15 * 60
STATE_NAME = "disk-waits.json"
WAITING_REASON = "Waiting for disk capacity%"
NEEDED = re.compile(r"(\d+) additional bytes needed; free=(\d+)")


def waiting_requests(coordinator) -> list[dict]:
    """The ledger's waiting disk requests whose owning process is still alive."""
    with coordinator.db() as db:
        db.row_factory = sqlite3.Row
        rows = db.execute("SELECT * FROM requests WHERE state='waiting' AND reason LIKE ?",
                          (WAITING_REASON,)).fetchall()
    alive = []
    for row in rows:
        try:
            dead = coordinator.owner_dead(row)
        except (OSError, ValueError, KeyError, IndexError):
            dead = False  # unknown owner state: count it as waiting rather than hide a held chat
        if not dead:
            alive.append(dict(row))
    return alive


def _load(path: Path) -> dict:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def _save(path: Path, value: dict) -> None:
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(json.dumps(value, sort_keys=True), encoding="utf-8")
    temporary.replace(path)


def alert_text(held: list[dict], now: float) -> str:
    chats = len({row["thread"] for row in held})
    minutes = int((now - min(row["created_at"] for row in held)) // 60)
    waited = f"{minutes // 60} h {minutes % 60} min" if minutes >= 60 else f"{minutes} min"
    text = (f"{chats} chat{'s' if chats != 1 else ''} waited {waited} for disk space; "
            "full cleanup ran but did not free enough")
    sizes = [match for row in held if (match := NEEDED.search(row.get("reason") or ""))]
    if sizes:
        need = max(int(match[1]) for match in sizes)
        text += f" ({need / 1e9:.1f} GB more needed, {int(sizes[0][2]) / 1e9:.1f} GB free)"
    return text + "."


def check(directory: Path, now: float, *, coordinator, queue_cleanup, send, notify: bool = True) -> dict:
    """One pass; returns the spell state. ``queue_cleanup()`` queues every kind, ``send(text, chats)`` alerts."""
    path = directory / STATE_NAME
    held = [row for row in waiting_requests(coordinator) if now - row["created_at"] >= CLEANUP_AFTER]
    if not held:
        path.unlink(missing_ok=True)
        return {}
    state = _load(path) or {"since": min(row["created_at"] for row in held), "cleanups": 0}
    state["chats"] = sorted({row["thread"] for row in held})
    if now - state.get("cleanup_at", 0) >= CLEANUP_AFTER:
        try:
            queued = bool(queue_cleanup())
        except (OSError, RuntimeError, ValueError, sqlite3.Error) as error:
            print(f"disk wait cleanup not queued: {type(error).__name__}", file=sys.stderr)
            queued = False
        if queued:
            state["cleanup_at"] = now
            state.setdefault("first_cleanup_at", now)
            state["cleanups"] = state.get("cleanups", 0) + 1
    first = state.get("first_cleanup_at")
    if (notify and first and not state.get("alerted") and state.get("alert_attempts", 0) < 3
            and now - first >= SETTLE):
        state["alert_attempts"] = state.get("alert_attempts", 0) + 1
        state["alerted"] = bool(send(alert_text(held, now), state["chats"]))
    _save(path, state)
    return state
