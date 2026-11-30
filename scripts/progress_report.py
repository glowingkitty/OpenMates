#!/usr/bin/env python3
"""Twice-weekly progress report for the owner on Discord, written by a fresh headless Claude run.

Usage: progress_report.py run [--dry-run]

``openmates-progress-report.timer`` runs ``run`` on Monday and Wednesday at 10:30 Europe/Berlin.
Each run is live: it collects what happened since the previous report (finished agent work from
``logs/agent-questions/pushes.jsonl``, dev commits) and starts one headless ``claude -p`` in the
canonical checkout with read-only tools (Read, Grep, Glob, ``git log``, ``openmates tasks list/show``)
so it can also read FOCUS.md, GOALS.md, ``vaults/memory/`` and the open Tasks itself. The report has
three areas in this order: business development and funding, marketing, software development
(brief); each with what happened and 2-3 next steps. Delivery uses the webhook lookup and push log of
scripts/daily_focus_message.py; the time of the last delivered report is stored in
``<DATA_DIR>/progress-report-last`` (the private folder of the daily focus message).
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import subprocess
import sys
from pathlib import Path
from typing import Callable

sys.path.insert(0, str(Path(__file__).resolve().parent))
import agent_question  # noqa: E402  (sibling script, loaded after the path insert above)
import daily_focus_message as focus  # noqa: E402  (sibling script, loaded after the path insert above)

ROOT = Path(__file__).resolve().parent.parent
MODEL, BUDGET_USD, TIMEOUT = "sonnet", "3.00", 900
DEFAULT_LOOKBACK_DAYS = 5
PART_CHARS = 1900
TOOLS = "Read,Grep,Glob,Bash"
ALLOWED = ["Read", "Grep", "Glob", "Bash(git log:*)", "Bash(git show:*)", "Bash(openmates tasks list:*)",
           "Bash(openmates tasks show:*)"]
SYSTEM_PROMPT = (
    "You write a short progress report for a solo founder (Marco) on Discord. Read the current state yourself: "
    "the data below, FOCUS.md and GOALS.md (milestones and goals), notes in vaults/memory/ (for example media "
    "outreach), open Tasks (`openmates tasks list --json`) and `git log` on dev. Never edit anything. "
    "Output exactly three sections in this order, each starting with a bold title line: "
    "**1. Business development and funding** (angels, founders, co-founders, incubators like SIBB, in-person "
    "outreach), **2. Marketing** (videos, journalists, flyers, 40C3 workshops and sessions, social media), "
    "**3. Software development** (last, 2-4 lines only). For each: what happened since the last report, as "
    "concrete facts with dates; then 'Next:' with 2 to 3 concrete recommended steps. If business development "
    "or marketing shows no progress, say so plainly (no blame) and recommend one small action for today. "
    "Only report what the sources show; say when you cannot see an area. Keep the whole report under 1800 "
    "characters, plain Discord markdown, no preamble, no closing line. Output the report only."
)


class ReportError(RuntimeError):
    """A model or delivery failure that must reach the caller (non-zero exit)."""


def last_report_path() -> Path:
    return focus.DATA_DIR / "progress-report-last"


def since_time(now: dt.datetime) -> dt.datetime:
    path = last_report_path()
    if path.is_file():
        return dt.datetime.fromisoformat(path.read_text().strip())
    return now - dt.timedelta(days=DEFAULT_LOOKBACK_DAYS)


def finished_work(since: dt.datetime, root: Path | None = None, limit: int = 60) -> list[str]:
    path = (root or ROOT) / agent_question.PUSH_LOG
    if not path.is_file():
        return []
    items = []
    for line in path.read_text().splitlines():
        try:
            entry = json.loads(line)
        except json.JSONDecodeError:
            continue
        if entry.get("source") in ("daily_focus", "progress_report") or float(entry.get("ts") or 0) < since.timestamp():
            continue
        items.append(f"{entry.get('at', '')[:16]} {entry.get('kind') or 'note'}: {str(entry.get('text') or '')[:220]}")
    return items[-limit:]


def build_prompt(now: dt.datetime, since: dt.datetime, work: list[str]) -> str:
    lines = [f"Now: {now:%A %d %b %Y %H:%M} Berlin. Last report: {since:%A %d %b %Y %H:%M}.",
             "Report what happened since the last report."]
    priorities = focus.DATA_DIR / "priorities.md"
    if priorities.is_file():
        lines.append("Marco's current priorities:\n" + priorities.read_text().strip())
    lines.append("Agent chat results and questions since the last report (Discord push log):\n- "
                 + ("\n- ".join(work) if work else "(none)"))
    return "\n\n".join(lines)


def generate(prompt: str, run: Callable[..., subprocess.CompletedProcess] = subprocess.run) -> str:
    command = ["claude", "-p", "--model", MODEL, "--no-session-persistence", "--tools", TOOLS,
               "--allowedTools", *ALLOWED, "--permission-mode", "dontAsk", "--max-budget-usd", BUDGET_USD,
               "--system-prompt", SYSTEM_PROMPT]
    done = run(command, input=prompt, capture_output=True, text=True, timeout=TIMEOUT, cwd=ROOT)
    report = done.stdout.strip()
    if done.returncode != 0 or "Business development" not in report or "Marketing" not in report:
        raise ReportError(f"claude exit {done.returncode}: {(done.stderr or report).strip()[:300]}")
    return report


def split(report: str, size: int = PART_CHARS) -> list[str]:
    """Discord messages of at most ``size`` characters, cut at paragraph boundaries."""
    parts, current = [], ""
    for block in report.split("\n\n"):
        candidate = f"{current}\n\n{block}" if current else block
        if len(candidate) <= size:
            current = candidate
            continue
        if current:
            parts.append(current)
        while len(block) > size:
            parts.append(block[:size])
            block = block[size:]
        current = block
    return parts + ([current] if current else [])


def run_report(*, dry_run: bool = False, run: Callable[..., subprocess.CompletedProcess] = subprocess.run,
               poster=focus.discord_webhook.post_message) -> str:
    now = dt.datetime.now(focus.BERLIN)
    since = since_time(now)
    report = generate(build_prompt(now, since, finished_work(since)), run)
    if dry_run:
        return report
    header = f"📊 Progress report, {now:%a %d %b}\n\n"
    for part in split(header + report):
        try:
            focus.post(part, poster=poster)
        except focus.FocusError as error:
            raise ReportError(str(error)) from error
    last_report_path().parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    last_report_path().write_text(now.isoformat(timespec="seconds") + "\n")
    return "sent progress report"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("run").add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    try:
        print(run_report(dry_run=args.dry_run))
    except ReportError as error:
        print(f"progress report: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
