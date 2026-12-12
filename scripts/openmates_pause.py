#!/usr/bin/env python3
"""OpenMates pauses when weekly Claude usage runs low (owner, 6 Dec 2026 18:07).

Other projects come before OpenMates (owner priorities). When the weekly Claude usage
left drops to PAUSE_LEFT_PERCENT (25%) or less, every OpenMates chat (Claude and Codex) stops
until the weekly reset:
- running OpenMates chats are told once (`tell_running`, from the usage guard's watch loop) to
  finish their current step, write a short handover into their Task, park and send no further turns;
- the chat lifecycle wakes none of them (waiters, held prompts, WIP safety, recovery watchdog);
- new OpenMates starts and the owner's connector messages to OpenMates chats are queued until the reset.
A start or message carrying the owner's `[override usage: reason]` tag goes through (owner_usage),
and that chat stays exempt (from the hard stop too). Other projects keep running down to the owner's hard stop
(owner_usage.DEFAULT_FLOOR). The rule's state is one line (`status_line`) in host_status and
chats_status.

    python3 scripts/openmates_pause.py status   # the status line
    python3 scripts/openmates_pause.py tell     # tell running OpenMates chats now (normally the usage guard does)
"""

from __future__ import annotations

import argparse
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import claude_weekly_model
import owner_usage

PAUSE_LEFT_PERCENT = 25.0
TIER = "openmates-pause"
REPO_ROOT = Path(__file__).resolve().parents[1]
CANONICAL_ROOT = REPO_ROOT.parents[1] if REPO_ROOT.parent.name == ".openmates-agent-worktrees" else REPO_ROOT
CLAUDE_PROJECTS = Path.home() / ".claude" / "projects"


def _encoded(path: Path) -> str:
    """Claude Code's transcript folder name for a working directory."""
    return re.sub(r"[^A-Za-z0-9]", "-", str(path))


def is_openmates_cwd(cwd: str | Path) -> bool:
    try:
        Path(cwd).resolve().relative_to(CANONICAL_ROOT)
    except ValueError:
        return False
    return bool(str(cwd))


def is_openmates_chat(chat_id: str, projects: Path | None = None) -> bool:
    """True for a Claude or Codex chat whose working folder is the OpenMates checkout or one of its worktrees."""
    if not owner_usage.CHAT_ID.fullmatch(chat_id or ""):
        return False
    import codex_chats

    record = codex_chats.load(chat_id)
    if record:
        return is_openmates_cwd(str(record.get("cwd") or ""))
    prefix = _encoded(CANONICAL_ROOT)
    return any(path.parent.name == prefix or path.parent.name.startswith(prefix + "-")
               for path in (projects or CLAUDE_PROJECTS).glob(f"*/{chat_id}.jsonl"))


def state(reading: dict | None = None, now: datetime | None = None) -> dict:
    """{'known', 'paused', 'left', 'resets'} for the current weekly Claude window."""
    record = claude_weekly_model.current() if reading is None else reading
    now = now or datetime.now(timezone.utc)
    resets = claude_weekly_model._resets(record)
    if "used" not in record or resets is None:
        return {"known": False, "paused": False, "left": None, "resets": resets}
    left = 100 - float(record["used"])
    return {"known": True, "paused": left <= PAUSE_LEFT_PERCENT and now < resets, "left": left, "resets": resets}


def _when(resets: datetime) -> str:
    return resets.astimezone(timezone.utc).strftime("%a %d %b %H:%M UTC")


def reason(usage_chat_id: str = "", reading: dict | None = None, now: datetime | None = None) -> str:
    """Why OpenMates work is held now ('' when it may run, or when `usage_chat_id` has the owner's override)."""
    if usage_chat_id and owner_usage.overridden(usage_chat_id):
        return ""
    current = state(reading, now)
    if not current["paused"]:
        return ""
    return (f"OpenMates paused: Claude usage <={PAUSE_LEFT_PERCENT:g}% ({current['left']:.0f}% left) until the "
            f"weekly reset ({_when(current['resets'])}); other projects come first. "
            "Marco can add [override usage: reason] to start or message one anyway.")


def held(chat_id: str, why: str | None = None) -> str:
    """The pause reason for one chat: '' unless it is an OpenMates chat without the owner's override."""
    from codex_usage_handover import is_successor

    why = reason() if why is None else why
    if not why or owner_usage.overridden(chat_id) or is_successor(chat_id) or not is_openmates_chat(chat_id):
        return ""
    return why


def status_line(reading: dict | None = None, now: datetime | None = None) -> str:
    current = state(reading, now)
    if not current["known"]:
        return f"OpenMates pause rule (<={PAUSE_LEFT_PERCENT:g}% Claude left): Claude usage unknown"
    if current["paused"]:
        return (f"OpenMates paused: Claude usage <={PAUSE_LEFT_PERCENT:g}% ({current['left']:.0f}% left); "
                f"new starts and messages queued until {_when(current['resets'])}")
    return f"OpenMates running: Claude {current['left']:.0f}% left (pauses at <={PAUSE_LEFT_PERCENT:g}%)"


def stop_message(left: float, resets: datetime) -> str:
    return (
        f"OpenMates is paused: weekly Claude usage is down to {left:.0f}% left (rule: OpenMates stops at "
        f"{PAUSE_LEFT_PERCENT:g}% or less, owner 6 Dec; other projects come first). The pause lasts until "
        f"the weekly reset ({_when(resets)}).\n"
        "1. Finish only the step you are in now; start nothing new (no sub-agents, CI runs, deploys or waits).\n"
        "2. Leave the workspace consistent and park it: python3 scripts/worktree_wip.py park --session <id> "
        "--reason \"OpenMates paused at low Claude usage\".\n"
        "3. Write a short handover into your linked OpenMates Task: done (commits, deploys, verification), open, "
        "and the exact next step. Never mark it Done while incomplete; no Task: create one with /new-task.\n"
        "4. Then stop and send no further turns: no push, no waiter, no message to other chats. "
        "Automated by scripts/openmates_pause.py. A newer message from Marco with [override usage: ...] overrides this."
    )


def tell_running(dry_run: bool = False, now: datetime | None = None, *, deliver=None) -> list[str]:
    """Tell each active OpenMates chat once per weekly window; returns the chat ids told this call."""
    import claude_usage_guard as guard
    import codex_chats
    import codex_usage_handover as handover

    current = state(now=now)
    if not current["paused"]:
        return []
    directory = guard.state_dir()
    window = guard.window_key(current["resets"])
    record = guard.load_record(directory, TIER) or {}
    notified = set(record.get("notified", [])) if record.get("window") == window else set()
    message = stop_message(current["left"], current["resets"])
    deliver = deliver or guard.deliver
    told: list[str] = []

    def done(chat_id: str) -> None:
        notified.add(chat_id)
        told.append(chat_id)
        guard.save_record(directory, {"window": window, "notified": sorted(notified)}, TIER)

    def due(chat_id: str) -> bool:
        return chat_id not in notified and bool(held(chat_id, "paused"))

    rows = guard.list_background_agents()
    for target in guard.active_targets(rows, CANONICAL_ROOT, time.time(), guard.ACTIVE_MINUTES):
        if not due(target["sessionId"]):
            continue
        guard.log(f"[{TIER}] {'dry run: ' if dry_run else ''}telling {target['name']}")
        if dry_run:
            continue
        try:
            deliver([target], message, CANONICAL_ROOT, guard.sender_mode([target])[0])
        except guard.DeliveryFailed as error:
            guard.log(f"[{TIER}] {error}")
            continue
        done(target["sessionId"])
    weekly = guard.codex_weekly(codex_chats.usage())
    if weekly and weekly[0] >= handover.TRIGGER_USED and weekly[1] > (now or datetime.now(timezone.utc)):
        return told  # the 1% instruction takes precedence for running Codex chats
    for chat_id in codex_chats.live():
        if not due(chat_id):
            continue
        guard.log(f"[{TIER}] {'dry run: ' if dry_run else ''}telling Codex chat {chat_id[:8]}")
        if not dry_run and codex_chats.type_into(chat_id, message, preserve_input=True) == "ok":
            done(chat_id)
    return told


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("command", choices=("status", "tell"))
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    if args.command == "tell":
        print(f"told {len(tell_running(args.dry_run))} chats")
    print(status_line())
    return 0


if __name__ == "__main__":
    sys.exit(main())
