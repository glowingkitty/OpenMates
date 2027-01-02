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
- Chats of other projects are resumed the same way where `crash_resume` in the dev connector's
  saving.json covers them (true, or a list of project folder names; chats in `keep_today` stay
  manual), otherwise listed for a manual resume (connector send_message). TASK-3364: the Seamwright
  chat died twice on 1 Jan in the kernel's OOM killer (2 GiB chat limit) and nothing woke it.
- The resume note names the cause when the chat's cgroup counted a new OOM kill since it was seen.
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
EXIT_COMMAND = re.compile(r"<command-name>/(?:exit|quit)</command-name>")
RESUME_PROMPT = (
    "Your Claude process ended in the middle of a step without a done push (detected by the dev-host "
    "crash watch). Before you continue, check the real state of what you were doing: a deploy (did "
    "every stage finish, or is it half applied?), a push (is the remote at your commit?), a CI job or "
    "background run (still running, finished, or gone: check its log, job id or process). Do not "
    "blindly repeat a step that may have completed. Then continue the work, or send your done push "
    "if it is finished.")


SAVING = Path("/home/superdev/projects/openmates-dev-mcp/saving.json")
CGROUP_ROOT = Path("/sys/fs/cgroup/user.slice/user-1001.slice/user@1001.service/openmateswork.slice")
LOST_NOTE = (" Agents that ran inside your process and E2B runs you started from it were stopped with it: list "
             "them from your transcript, check which results exist, and restart only what is missing.")


def oom_kills(session_id: str) -> int:
    """Kernel OOM kills counted in the chat's own cgroup (0 when unreadable)."""
    slice_dir = CGROUP_ROOT / f"openmateswork-{session_id.replace('-', '')}.slice"
    try:
        for line in (slice_dir / "memory.events").read_text(encoding="utf-8").splitlines():
            if line.startswith("oom_kill "):
                return int(line.split()[1])
    except (OSError, ValueError):
        pass
    return 0


def project_resumable(cwd: str, session_id: str) -> bool:
    """saving.json `crash_resume`: true (every project) or a list of project folder names; keep_today is excluded."""
    try:
        rules = json.loads(SAVING.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    if any(session_id.startswith(str(kept)) for kept in rules.get("keep_today") or [] if len(str(kept)) >= 8):
        return False
    allowed = rules.get("crash_resume")
    return allowed is True or (isinstance(allowed, list) and Path(cwd).name in allowed)


@dataclass
class Crash:
    session_id: str
    title: str
    cwd: str
    seen_status: str
    outcome: str = ""
    oom: bool = False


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
                             row.get("cwd", ""), row.get("status", ""),
                             oom=oom_kills(session_id) > int(row.get("oom_kills", 0))))
    return crashes


def alert_text(crashes: list[Crash]) -> str:
    import agent_question

    lines = []
    for crash in crashes:
        title = agent_question.chat_label(crash.session_id, crash.title)
        outcome = agent_question.push_line(crash.outcome)
        action = ("Nothing to do." if crash.outcome.startswith("resumed with") else
                  "Open the chat and send a message to resume it.")
        lines.append(f"{title} · Stopped mid-step ({outcome}). {action}")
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
        if not in_repo(crash.cwd, root) and not project_resumable(crash.cwd, crash.session_id):
            crash.outcome = "another project's chat; resume it with the connector's send_message"
        elif earlier and now - float(earlier.get("at", 0)) < REPEAT_WINDOW:
            crash.outcome = "crashed again within 30 minutes; not resumed (check it by hand)"
        elif dry_run:
            crash.outcome = "would be resumed"
        else:
            try:
                cause = (" The kernel's out-of-memory killer ended it: your chat, its agents and their runs share one "
                         "memory limit, so keep fewer agents and large uploads at the same time." if crash.oom else "")
                result = resume(crash.session_id, RESUME_PROMPT + cause + LOST_NOTE, crash.title)
            except (OSError, RuntimeError, ValueError) as error:
                result = f"{type(error).__name__}: {error}"
            crash.outcome = ("resumed with a check-state-first message" if result == "ok" else f"not resumed ({result})"
                             ) + (" after a kernel out-of-memory kill" if crash.oom else "")
        history[crash.session_id] = {"at": now, "title": crash.title, "cwd": crash.cwd,
                                     "seen_status": crash.seen_status, "outcome": crash.outcome}
    new_seen = {chat.session_id: {"pid": chat.pid, "process_start": chat.process_start, "status": chat.status,
                                  "title": chat.title, "name": chat.name, "cwd": chat.cwd,
                                  "transcript": chat.transcript, "seen_at": now, "oom_kills": oom_kills(chat.session_id)}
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
             dry_run: bool = False, protected: set | None = None) -> list[Crash]:
    """run() wired to the real lifecycle, dispatcher and Discord channel."""
    import agent_question
    import chat_usage_watch
    import claude_dispatch
    import claude_idle_chats as lifecycle

    claude_home = Path.home() / ".claude"
    protected = protected or set()

    def done(session_id: str) -> bool:
        if session_id in protected:
            return True
        prompt_at = lifecycle.last_prompt_at(claude_home, session_id)
        return bool(lifecycle.pushed_done(lifecycle.pushed(session_id, prompt_at)))

    def resume(session_id: str, prompt: str, title: str) -> str:
        return claude_dispatch.resume_chat(session_id, prompt, title=title)

    def send(message: str, chats: list[str]) -> bool:
        if not notify:
            return False
        root = lifecycle.canonical_root()
        delivered = True
        for line, cid in zip(message.splitlines(), chats):
            if line.endswith("Nothing to do."):
                continue
            row = agent_question.chat_push_context(root, cid, "", "")
            notice = f"{line}\n{agent_question.push_context(row['task'], row['task_title'], row['work'])}"
            sent = chat_usage_watch.send(notice, chats=[cid])
            delivered = delivered and sent
            if sent:
                agent_question.record_push(root, notice, now, chat_id=cid, title=row["title"],
                                           task_id=row["task"], source="chat-crash-watch")
        return delivered

    return run(directory, now, live_chats, root=lifecycle.canonical_root(), registry=lifecycle.load_registry(directory),
               done=done, resume=resume, send=send, dry_run=dry_run)
