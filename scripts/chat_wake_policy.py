#!/usr/bin/env python3
"""Which old chats the lifecycle may wake on its own (owner, 6 Dec 2026).

A chat is never auto-woken when its wait ended more than STALE_HOURS ago, when its Task is
done or cancelled, or when its Task was taken over by another chat: its work may be
outdated or already continued elsewhere. Such a chat is listed instead, for the owner or
the orchestrator to decide: resume, hand over or archive. Used by the waiter delivery
(`claude_chat_waiters`) and the recovery watchdog (`chat_recovery_watchdog`).
"""

from __future__ import annotations

import json
import re
from pathlib import Path

STALE_HOURS = 12.0
CLOSED = ("done", "cancelled")
DECIDE = "listed for Marco or the orchestrator to decide: resume, hand over or archive"
TASK_HANDLE = re.compile(r"\bTASK-\d+\b")


def load_tasks(path: Path) -> list[dict]:
    """The cached Task list (scripts/daily_meeting_tasks_cache.py); [] when unreadable."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    return ((data.get("data") or {}).get("tasks") or []) if isinstance(data, dict) else []


def load_sessions(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return (data.get("sessions") or {}) if isinstance(data, dict) else {}


def _bound(task: dict) -> str:
    return str((task.get("external_chat") or {}).get("id") or "")


def chat_tasks(chat_id: str, tasks: list[dict], sessions: dict, task_ids: tuple[str, ...] = ()) -> list[dict]:
    """Tasks this chat works on: bound to it, named in the task label of one of its sessions, or
    given (`task_ids`, e.g. the watchdog's Task scope of a Codex chat)."""
    handles = set(task_ids)
    for session in sessions.values():
        if chat_id in (session.get("agent_task_id"), session.get("archived_agent_task_id")):
            handles.update(TASK_HANDLE.findall(str(session.get("task") or "")))
    return [task for task in tasks if _bound(task) == chat_id or task.get("short_id") in handles
            or task.get("task_id") in handles]


def hold_reason(chat_id: str, ended_at: float, now: float, tasks: list[dict], sessions: dict,
                task_ids: tuple[str, ...] = ()) -> str:
    """'' when the chat may be woken automatically, else why it is only listed."""
    if ended_at and now - ended_at > STALE_HOURS * 3600:
        return f"its wait ended {(now - ended_at) / 3600:.0f} h ago"
    owned = chat_tasks(chat_id, tasks, sessions, task_ids)
    if not owned:
        return ""
    open_here = [t for t in owned if t.get("status") not in CLOSED and _bound(t) in ("", chat_id)]
    if open_here:
        return ""
    moved = [t for t in owned if t.get("status") not in CLOSED and _bound(t) not in ("", chat_id)]
    if moved:
        return f"its Task {moved[0].get('short_id') or ''} was taken over by chat {_bound(moved[0])[:8]}".replace("  ", " ")
    return f"its Task {owned[0].get('short_id') or ''} is {owned[0].get('status')}".replace("  ", " ")


def listed(reason: str) -> str:
    return f"not woken automatically: {reason}; {DECIDE}"
