#!/usr/bin/env python3
"""Weekday focus message for the owner on Discord: one short, concrete reminder of the current focus.

Usage: daily_focus_message.py send [--date YYYY-MM-DD] [--dry-run] [--test]
       daily_focus_message.py refresh [--week this|next]
       daily_focus_message.py show [--week this|next]
       daily_focus_message.py pause --until YYYY-MM-DD | resume | status

Schedule (user systemd units in scripts/systemd/): ``openmates-daily-focus.timer`` runs ``send``
Monday to Friday at 11:00 Europe/Berlin; ``openmates-daily-focus-refresh.timer`` runs ``refresh
--week next`` on Sunday at 19:00 Europe/Berlin. No messages on Saturdays and Sundays (owner, 28 Nov).

Private data never lives in the repository. Everything is under ``DATA_DIR``
(``~/.config/openmates/daily-focus``, override with ``OPENMATES_DAILY_FOCUS_DIR``):
  priorities.md        the owner's current focus, its order and why it matters (edited by hand
                       or by a chat when the owner changes priorities)
  week-YYYY-Www.json   the five prepared messages of one ISO week plus which ones were sent
  paused-until         optional ISO date; ``send`` stays quiet up to and including that day

``refresh`` writes the five Monday-to-Friday messages of a week with one headless ``claude -p`` call
(no tools, no project instructions) from priorities.md, the Today's focus / week goals part of the
canonical ``FOCUS.md`` and the titles of recently finished agent work (``logs/agent-questions/
pushes.jsonl``). ``send`` posts today's message once (a sent day is recorded, a second run is a
no-op); when the current week has no prepared file it runs ``refresh --week this`` first. Delivery
uses the daily meeting webhook lookup (``DISCORD_WEBHOOK_DAILY_FOCUS``, then the keys of
scripts/agent_question.py) and the confirmed post is recorded in the push log.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Callable
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parent))
import agent_question  # noqa: E402  (sibling script, loaded after the path insert above)
import discord_webhook  # noqa: E402  (sibling script, loaded after the path insert above)

BERLIN = ZoneInfo("Europe/Berlin")
ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("OPENMATES_DAILY_FOCUS_DIR", Path.home() / ".config/openmates/daily-focus"))
WEBHOOK_KEYS = ("DISCORD_WEBHOOK_DAILY_FOCUS", *agent_question.WEBHOOK_KEYS)
WEEKDAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday")
MIN_LINES, MAX_LINES, MAX_CHARS = 3, 6, 700
MODEL, BUDGET_USD, TIMEOUT = "sonnet", "1.00", 300
FOCUS_SECTIONS = ("## Current week's goals", "## Today's focus")
SYSTEM_PROMPT = (
    "You write short weekday Discord messages to a solo founder that remind him of his current focus and why it "
    "matters. Tone: empowering, warm, direct, concrete. Never generic motivational fluff, no cliches, no hashtags, "
    "no emoji walls (at most one emoji per message), no markdown headings. Each message has 3 to 6 short lines: "
    "the focus of the day, why it matters now, and exactly one concrete action for today (a named person to "
    "contact, a thing to publish, a session to submit). Vary the wording across the week and follow the order of "
    "the priorities. When it fits, name his 'never ready' pattern gently (holding back releases or outreach to "
    "avoid criticism, with bugs as the reason): good enough to show beats perfect. Use dated events from the "
    "priorities on their day. Answer with JSON only: {\"messages\": [m1, m2, m3, m4, m5]} for Monday to Friday, "
    "each message one string with \\n between lines."
)


class FocusError(RuntimeError):
    """A configuration, model or delivery failure that must reach the caller (non-zero exit)."""


def week_monday(day: dt.date, which: str = "this") -> dt.date:
    monday = day - dt.timedelta(days=day.weekday())
    return monday + dt.timedelta(days=7) if which == "next" else monday


def week_file(monday: dt.date) -> Path:
    year, week, _ = monday.isocalendar()
    return DATA_DIR / f"week-{year}-W{week:02d}.json"


def today_berlin() -> dt.date:
    return dt.datetime.now(BERLIN).date()


def validate(messages: object) -> list[str]:
    """Five non-empty messages of 3-6 lines each, at most MAX_CHARS characters."""
    if not isinstance(messages, list) or len(messages) != len(WEEKDAYS):
        raise FocusError(f"expected {len(WEEKDAYS)} messages, got {messages!r:.200}")
    clean = []
    for index, message in enumerate(messages):
        if not isinstance(message, str):
            raise FocusError(f"message {index + 1} is not text")
        lines = [line.rstrip() for line in message.strip().splitlines() if line.strip()]
        if not MIN_LINES <= len(lines) <= MAX_LINES or len("\n".join(lines)) > MAX_CHARS:
            raise FocusError(f"message {index + 1} has {len(lines)} lines / {len(message)} chars")
        clean.append("\n".join(lines))
    return clean


def focus_context(root: Path = ROOT) -> str:
    """The week goals and today's focus sections of the canonical FOCUS.md (empty when missing)."""
    path = root / "FOCUS.md"
    if not path.is_file():
        return ""
    parts, keep = [], False
    for line in path.read_text().splitlines():
        if line.startswith("## "):
            keep = line.startswith(FOCUS_SECTIONS)
        if keep:
            parts.append(line)
    return "\n".join(parts)[:3000]


def recent_work(root: Path = ROOT, now: float | None = None, days: int = 7, limit: int = 25) -> list[str]:
    """Short texts of finished agent work in the last ``days`` (the ✅ pushes), newest last."""
    path = root / agent_question.PUSH_LOG
    if not path.is_file():
        return []
    cutoff = (now if now is not None else dt.datetime.now().timestamp()) - days * 86400
    items = []
    for line in path.read_text().splitlines():
        try:
            entry = json.loads(line)
        except json.JSONDecodeError:
            continue
        if entry.get("kind") == "done" and float(entry.get("ts") or 0) >= cutoff:
            items.append(str(entry.get("asks") or entry.get("text") or "")[:200])
    return items[-limit:]


def build_prompt(monday: dt.date, priorities: str, focus: str, work: list[str]) -> str:
    days = ", ".join(f"{name} {(monday + dt.timedelta(days=i)).strftime('%d %b %Y')}" for i, name in enumerate(WEEKDAYS))
    sections = [f"Week: {days}.", "Current priorities (source of truth):\n" + priorities.strip()]
    if focus:
        sections.append("Notes from the latest daily meeting (may be outdated; use only if it fits the priorities):\n" + focus)
    if work:
        sections.append("Work finished by agents in the last 7 days (progress signal):\n- " + "\n- ".join(work))
    else:
        sections.append("No progress information is available; write from the priorities.")
    return "\n\n".join(sections)


def generate(monday: dt.date, run: Callable[..., subprocess.CompletedProcess] = subprocess.run) -> list[str]:
    priorities_path = DATA_DIR / "priorities.md"
    if not priorities_path.is_file():
        raise FocusError(f"missing {priorities_path}")
    prompt = build_prompt(monday, priorities_path.read_text(), focus_context(), recent_work())
    command = ["claude", "-p", "--model", MODEL, "--no-session-persistence", "--tools", "", "--setting-sources", "",
               "--max-budget-usd", BUDGET_USD, "--system-prompt", SYSTEM_PROMPT]
    last_error = ""
    for _attempt in range(2):
        with tempfile.TemporaryDirectory() as neutral:  # no project instructions are loaded
            done = run(command, input=prompt, capture_output=True, text=True, timeout=TIMEOUT, cwd=neutral)
        match = re.search(r"\{.*\}", done.stdout, re.S)
        if done.returncode != 0 or not match:
            last_error = f"claude exit {done.returncode}: {done.stderr.strip()[:200]}"
            continue
        try:
            return validate(json.loads(match.group(0)).get("messages"))
        except (json.JSONDecodeError, FocusError) as error:
            last_error = str(error)
    raise FocusError(f"could not generate the week's messages: {last_error}")


def refresh(monday: dt.date, run: Callable[..., subprocess.CompletedProcess] = subprocess.run) -> Path:
    messages = generate(monday, run)
    path = week_file(monday)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    data = {"week_start": monday.isoformat(), "generated_at": dt.datetime.now(BERLIN).isoformat(timespec="seconds"),
            "messages": {WEEKDAYS[i]: text for i, text in enumerate(messages)}, "sent": {}}
    if path.is_file():  # keep the record of days already sent this week
        data["sent"] = json.loads(path.read_text()).get("sent", {})
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n")
    path.chmod(0o600)
    return path


def paused_until() -> dt.date | None:
    path = DATA_DIR / "paused-until"
    return dt.date.fromisoformat(path.read_text().strip()) if path.is_file() else None


def post(text: str, root: Path = ROOT, poster: Callable[..., dict | None] = discord_webhook.post_message) -> str:
    url = next((value for key in WEBHOOK_KEYS if (value := agent_question.configured_value(root, key))), "")
    if not url:
        raise FocusError("no Discord webhook configured (" + ", ".join(WEBHOOK_KEYS) + ")")
    result = poster(webhook_url=url, payload={"content": text, "allowed_mentions": {"parse": []}})
    if not result:
        raise FocusError("Discord did not confirm the message")
    agent_question.record_push(root, text, dt.datetime.now().timestamp(), title="Daily focus", source="daily_focus")
    return result["message_id"]


def send(day: dt.date, *, dry_run: bool = False, test: bool = False,
         run: Callable[..., subprocess.CompletedProcess] = subprocess.run,
         poster: Callable[..., dict | None] = discord_webhook.post_message) -> str:
    if day.weekday() >= len(WEEKDAYS):
        return f"{day} is a weekend day: no focus message"
    pause = paused_until()
    if pause and day <= pause and not test:
        return f"paused until {pause}: nothing sent"
    path = week_file(week_monday(day))
    if not path.is_file():
        refresh(week_monday(day), run)
    data = json.loads(path.read_text())
    name = WEEKDAYS[day.weekday()]
    if name in data.get("sent", {}) and not test:
        return f"{name} already sent"
    text = data["messages"][name]
    if test:
        text = "(Test of the daily focus message)\n" + text
    if dry_run:
        return text
    message_id = post(text, poster=poster)
    if not test:
        data.setdefault("sent", {})[name] = {"at": dt.datetime.now(BERLIN).isoformat(timespec="seconds"), "id": message_id}
        path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n")
    return f"sent {name} message"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    send_p = sub.add_parser("send")
    send_p.add_argument("--date", type=dt.date.fromisoformat)
    send_p.add_argument("--dry-run", action="store_true")
    send_p.add_argument("--test", action="store_true", help="send even if sent or paused, marked as a test")
    for name in ("refresh", "show"):
        sub.add_parser(name).add_argument("--week", choices=("this", "next"), default="next" if name == "refresh" else "this")
    sub.add_parser("pause").add_argument("--until", type=dt.date.fromisoformat, required=True)
    sub.add_parser("resume")
    sub.add_parser("status")
    args = parser.parse_args(argv)
    try:
        if args.command == "send":
            print(send(args.date or today_berlin(), dry_run=args.dry_run, test=args.test))
        elif args.command == "refresh":
            print(f"wrote {refresh(week_monday(today_berlin(), args.week))}")
        elif args.command == "show":
            path = week_file(week_monday(today_berlin(), args.week))
            print(path.read_text() if path.is_file() else f"no messages prepared yet ({path})")
        elif args.command == "pause":
            DATA_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
            (DATA_DIR / "paused-until").write_text(args.until.isoformat() + "\n")
            print(f"paused until {args.until} (inclusive)")
        elif args.command == "resume":
            (DATA_DIR / "paused-until").unlink(missing_ok=True)
            print("resumed")
        else:
            pause = paused_until()
            print(f"data: {DATA_DIR}; paused until: {pause or 'not paused'}")
    except FocusError as error:
        print(f"daily focus: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
