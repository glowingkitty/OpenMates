#!/usr/bin/env python3
"""Chats whose Claude process died mid-turn: detect them, resume them, tell Marco once.

On 2026-11-28 the zellij server of one project's chats had been started as a child of the
dev connector broker, so it lived in the broker's systemd cgroup. One OOM kill inside that
cgroup (systemd OOMPolicy=stop) and one broker restart (KillMode=control-group) each killed
every chat in it, mid-deploy and mid-push. Nothing noticed: the lifecycle no longer saw a
process, so the chats only looked "closed", without a done push or an error, until Marco
found them two hours later.

The chat recovery watchdog (scripts/chat_recovery_watchdog.py, every minute) calls run():

- It remembers every pane chat that is at work (not idle, or running a command) with its
  process id and start time (`crash-watch.json` in the lifecycle state folder).
- A chat remembered at work whose process is gone on the next pass, with no lifecycle stop
  or archive after it was seen, no ✅ push for its last prompt and no newer process of the
  same session, crashed. A typed /exit is no crash.
- Crashed chats whose folder is this repository or one of its worktrees are reopened with
  `claude --resume` (scripts/claude_dispatch.resume_chat) and RESUME_PROMPT, which tells
  them to check the real state of a deploy, push or background run before repeating it.
  A chat that crashes again within REPEAT_WINDOW is not resumed a second time.
- Chats of other projects are listed for a manual resume (connector send_message).
- Marco gets ONE Discord message per pass listing every crashed chat and what happened.
"""

from __future__ import annotations

import json
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

sys.path.insert(0, str(Path(__file__).resolve().parent))

STATE_FILE = "crash-watch.json"
REPEAT_WINDOW = 30 * 60
FORGET_AFTER = 7 * 86400
MAX_LISTED = 8
EXIT_COMMAND = re.compile(r"<command-name>/(?:exit|quit)</command-name>")
RESUME_PROMPT = (
    "Your Claude process ended in the middle of a step without a done push (detected by the dev-host "
    "crash watch). Before you continue, check the real state of what you were doing: a deploy (did "
    "every stage finish, or is it half applied?), a push (is the remote at your commit?), a CI job or "
    "background run (still running, finished, or gone: check its log, job id or process). Do not "
    "blindly repeat a step that may have completed. Then continue the work, or send your done push "
    "if it is finished.")


@dataclass
class Crash:
    session_id: str
    title: str
    cwd: str
    seen_status: str
    outcome: str = ""


def working(chat) -> bool:
    """At work: busy, running a shell command, waiting on a tool, or with a child process."""
    import claude_idle_chats as lifecycle

    return chat.status != "idle" or any(lifecycle.TOOL_SERVER_MARKER not in command.lower()
                                        for command in chat.children)


def _stamp(value) -> float:
    import claude_idle_chats as lifecycle

    return lifecycle._iso(value) if isinstance(value, str) else float(value or 0)


def _exited_on_purpose(transcript: str, since: float) -> bool:
    """A /exit typed into the chat after it was last seen."""
    import claude_idle_chats as lifecycle

    if not transcript:
        return False
    for record in lifecycle._tail_records(Path(transcript)):
        content = json.dumps((record.get("message") or {}).get("content", ""))
        if EXIT_COMMAND.search(content) and _stamp(record.get("timestamp")) >= since - 5:
            return True
    return False


def in_repo(cwd: str, root: Path) -> bool:
    try:
        path = Path(cwd).resolve()
    except (OSError, RuntimeError):
        return False
    return path == root or root in path.parents


def detect(seen: dict, live: dict, registry: dict, done: Callable[[str], bool]) -> list[Crash]:
    crashes = []
    for session_id, row in seen.items():
        if session_id in live:
            continue  # still running, or resumed in a newer process
        entry = registry.get(session_id) or {}
        handled = max(_stamp(entry.get("stopped_at")), _stamp(entry.get("archived_at")))
        if handled >= row["seen_at"] - 5:
            continue  # the lifecycle stopped or archived it
        if done(session_id) or _exited_on_purpose(row.get("transcript", ""), row["seen_at"]):
            continue
        crashes.append(Crash(session_id, row.get("title") or row.get("name") or session_id[:8],
                             row.get("cwd", ""), row.get("status", "")))
    return crashes


def alert_text(crashes: list[Crash]) -> str:
    import chat_recovery_watchdog as watchdog

    lines = [f"{len(crashes)} chat{'s' if len(crashes) != 1 else ''} stopped mid-step without a done push "
             "(process gone, not stopped by the lifecycle):"]
    for crash in crashes[:MAX_LISTED]:
        lines.append(f"- {watchdog.display_title(crash.title)}: {crash.outcome}")
    if len(crashes) > MAX_LISTED:
        lines.append(f"- and {len(crashes) - MAX_LISTED} more (crash-watch.json on the dev host)")
    return "\n".join(lines)


def run(directory: Path, now: float, live_chats: list, *, root: Path, registry: dict,
        done: Callable[[str], bool], resume: Callable[[str, str, str], str],
        send: Callable[[str, list[str]], bool], dry_run: bool = False) -> list[Crash]:
    """One pass; returns the chats found crashed in it."""
    import claude_chat_waiters as waiters

    path = directory / STATE_FILE
    try:
        state = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        state = {}
    seen: dict = state.get("seen") or {}
    history: dict = {key: value for key, value in (state.get("crashed") or {}).items()
                     if now - float(value.get("at", 0)) < FORGET_AFTER}
    live = {chat.session_id: chat for chat in live_chats}
    crashes = detect(seen, live, registry, done)
    for crash in crashes:
        earlier = history.get(crash.session_id) or {}
        if not in_repo(crash.cwd, root):
            crash.outcome = "another project's chat; resume it with the connector's send_message"
        elif earlier and now - float(earlier.get("at", 0)) < REPEAT_WINDOW:
            crash.outcome = "crashed again within 30 minutes; not resumed (check it by hand)"
        elif dry_run:
            crash.outcome = "would be resumed"
        else:
            try:
                result = resume(crash.session_id, RESUME_PROMPT, crash.title)
            except (OSError, RuntimeError, ValueError) as error:
                result = f"{type(error).__name__}: {error}"
            crash.outcome = "resumed with a check-state-first message" if result == "ok" else f"not resumed ({result})"
        history[crash.session_id] = {"at": now, "title": crash.title, "cwd": crash.cwd,
                                     "seen_status": crash.seen_status, "outcome": crash.outcome}
    new_seen = {chat.session_id: {"pid": chat.pid, "process_start": chat.process_start, "status": chat.status,
                                  "title": chat.title, "name": chat.name, "cwd": chat.cwd,
                                  "transcript": chat.transcript, "seen_at": now}
                for chat in live_chats if chat.kind == "pane" and working(chat)}
    if dry_run:
        return crashes
    if crashes:
        message = alert_text(crashes)
        for crash in crashes:
            history[crash.session_id]["alerted"] = False
        if send(message, [crash.session_id for crash in crashes]):
            for crash in crashes:
                history[crash.session_id]["alerted"] = True
    waiters._write_json(path, {"seen": new_seen, "crashed": history})
    return crashes


def run_live(directory: Path, now: float, live_chats: list, *, notify: bool = True,
             dry_run: bool = False) -> list[Crash]:
    """run() wired to the real lifecycle, dispatcher and Discord channel."""
    import agent_question
    import chat_usage_watch
    import claude_dispatch
    import claude_idle_chats as lifecycle

    claude_home = Path.home() / ".claude"

    def done(session_id: str) -> bool:
        return bool(lifecycle.pushed_done(lifecycle.pushed(session_id,
                                                           lifecycle.last_prompt_at(claude_home, session_id))))

    def resume(session_id: str, prompt: str, title: str) -> str:
        return claude_dispatch.resume_chat(session_id, prompt, title=title)

    def send(message: str, chats: list[str]) -> bool:
        if not notify:
            return False
        sent = chat_usage_watch.send(message, chats=chats)
        if sent:
            agent_question.record_push(lifecycle.canonical_root(), message, now, chat_id=chats[0],
                                       title="Chats stopped mid-step", task_id="", source="chat-crash-watch")
        return sent

    return run(directory, now, live_chats, root=lifecycle.canonical_root(), registry=lifecycle.load_registry(directory),
               done=done, resume=resume, send=send, dry_run=dry_run)
