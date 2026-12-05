#!/usr/bin/env python3
"""Twice-weekly progress report for the owner on Discord, written by a fresh headless Claude run.

Usage: progress_report.py run [--dry-run]

``openmates-progress-report.timer`` runs ``run`` on Monday and Wednesday at 10:30 Europe/Berlin.
Each run is live: it collects what happened since the previous report (finished agent work from
``logs/agent-questions/pushes.jsonl``, dev commits) and starts one headless ``claude -p`` in the
canonical checkout with read-only tools (Read, Grep, Glob, ``git log``, ``openmates tasks list/show``)
so it can also read notes and open Tasks itself. The areas, their order and what to recommend come
from the private ``report-rules.md`` and ``priorities.md`` in the daily focus data folder; commits of the
repositories listed in ``report-repos`` there are added. The report has three numbered areas.
Delivery uses the webhook lookup and push log of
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
AREAS = ("**1.", "**2.", "**3.")
SYSTEM_PROMPT = (
    "You write a short progress report for one person on Discord. The report rules and priorities in the input "
    "define the areas, their order and what to recommend. Read the current state yourself where useful: the data "
    "below, open Tasks (`openmates tasks list --json`), notes in vaults/memory/ and `git log`. Never edit "
    "anything. Report only what the sources show, as concrete facts with dates, and say when you cannot see an "
    "area. Keep the whole report under 1800 characters, plain Discord markdown, no preamble, no closing line. "
    "Output the report only."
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


def other_commits(since: dt.datetime, run: Callable[..., subprocess.CompletedProcess] = subprocess.run) -> list[str]:
    """Commit subjects since the last report of the extra repositories listed in ``<DATA_DIR>/report-repos``."""
    found = []
    for repo in filter(None, (line.strip() for line in focus.private_text("report-repos").splitlines())):
        done = run(["git", "-C", repo, "log", "--all", f"--since={since.isoformat()}", "--date=short",
                    "--pretty=%ad %s", "-n", "30"], capture_output=True, text=True, timeout=60)
        if done.returncode != 0:
            raise ReportError(f"git log failed for {repo}: {done.stderr.strip()[:200]}")
        found.append(f"Commits in {Path(repo).name} since the last report:\n" + (done.stdout.strip() or "(none)"))
    return found


def build_prompt(now: dt.datetime, since: dt.datetime, work: list[str], extra: list[str] | None = None) -> str:
    lines = [f"Now: {now:%A %d %b %Y %H:%M} Berlin. Last report: {since:%A %d %b %Y %H:%M}.",
             "Report what happened since the last report."]
    for title, name in (("Report rules", "report-rules.md"), ("Current priorities", "priorities.md")):
        text = focus.private_text(name).strip()
        if not text:
            raise ReportError(f"missing {focus.DATA_DIR / name}")
        lines.append(f"{title}:\n{text}")
    lines.append("Agent chat results and questions since the last report (Discord push log):\n- "
                 + ("\n- ".join(work) if work else "(none)"))
    return "\n\n".join(lines + (extra or []))


def generate(prompt: str, run: Callable[..., subprocess.CompletedProcess] = subprocess.run) -> str:
    command = ["claude", "-p", "--model", MODEL, "--no-session-persistence", "--tools", TOOLS,
               "--allowedTools", *ALLOWED, "--permission-mode", "dontAsk", "--max-budget-usd", BUDGET_USD,
               "--system-prompt", SYSTEM_PROMPT]
    done = run(command, input=prompt, capture_output=True, text=True, timeout=TIMEOUT, cwd=ROOT)
    report = done.stdout.strip()
    if done.returncode != 0 or not all(area in report for area in AREAS):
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
    report = generate(build_prompt(now, since, finished_work(since), other_commits(since)), run)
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
