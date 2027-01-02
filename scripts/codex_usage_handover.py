#!/usr/bin/env python3
"""Preserve stopped Codex work and launch its successor from the usage guard."""
from __future__ import annotations

import argparse
import fcntl
import os
import shlex
import subprocess
import sys
import time
import uuid
from datetime import datetime
from pathlib import Path

import chat_compaction_handoff as handoff
import claude_usage_guard as guard
import owner_usage
from worktree_expiry_policy import usage_handover_pending

TRIGGER_USED = 99
ROOT = handoff.canonical_root()


def queue(directory: Path | None = None) -> Path:
    return (directory or guard.state_dir()) / "codex-handovers"


def is_successor(chat_id: str) -> bool:
    """This specific takeover is authorized above the hard voice floor."""
    return bool(chat_id) and any(
        row.get("successor") == chat_id and row.get("state") in ("ready", "launched")
        for row in map(guard._read_json, queue().glob("*.json"))
    )


def instruction() -> str:
    command = shlex.quote(str(ROOT / "scripts" / "codex_usage_handover.py"))
    return (
        "Codex weekly usage has reached 1% remaining. Finish only the current small step. "
        "Deploy finished, verified work through your normal authorized dev workflow if it is ready. "
        "Save everything else in the existing worktree: use the OpenMates local WIP checkpoint "
        "or commit to your existing task branch using the project's workflow. Never publish unfinished work. "
        "Write a Markdown handover in that worktree with sections Done, Not done, Next step, Open decisions, "
        "and References. Include commits, deploy status, and exact test commands. Use an ignored path "
        "(logs/ in OpenMates, or the project's local scratch directory). From the root of that worktree run "
        f"python3 {command} ready --note <relative-note-path> "
        "(pass --task <full Task ID> if your chat has multiple Tasks). Then end this turn and stop. "
        "The host starts or queues a successor in the same folder and sends the handover notice. "
        "If the Task is already finished, close it and report completion normally."
    )


def offer(codex, resets: datetime, directory: Path, dry_run: bool) -> None:
    for chat_id in codex.live():
        if not owner_usage.CHAT_ID.fullmatch(chat_id) or owner_usage.overridden(chat_id):
            continue
        path = queue(directory) / f"{chat_id}.json"
        entry = guard._read_json(path)
        if entry.get("state") == "ready" or guard.same_window(entry, resets):
            continue
        guard.log(f"[codex-handover] {'would tell' if dry_run else 'offering'} {chat_id}")
        if dry_run:
            continue
        # Persist before delivery so a fast recipient can register the handover immediately.
        guard._write_json(path, {"state": "offered", "window": resets.isoformat()})
        result = codex.type_into(chat_id, instruction(), preserve_input=True)
        if result != "ok":
            if guard._read_json(path).get("state") == "offered":
                path.unlink(missing_ok=True)
            guard.log(f"[codex-handover] {chat_id}: {result}; will retry")


def git(path: Path, *args: str) -> str:
    return subprocess.check_output(["git", "-C", str(path), *args], text=True, timeout=30).strip()


def ready(chat_id: str, worktree: Path, note: Path, task_id: str) -> None:
    import codex_chats
    import worktree_wip

    if not owner_usage.CHAT_ID.fullmatch(chat_id or "") or owner_usage.overridden(chat_id):
        raise ValueError("A source Codex chat without a usage override is required.")
    path = queue() / f"{chat_id}.json"
    entry = guard._read_json(path)
    if entry.get("state") == "ready":
        return
    record = codex_chats.load(chat_id)
    process = codex_chats.live().get(chat_id)
    if entry.get("state") != "offered" or not record or not process:
        raise ValueError("This chat has no active host handover request.")

    worktree = worktree.resolve()
    note = note.resolve(strict=True)
    if not note.is_relative_to(worktree) or Path(git(worktree, "rev-parse", "--show-toplevel")) != worktree:
        raise ValueError("Run from the existing worktree root and keep the note in that worktree.")
    summary = note.read_text(encoding="utf-8").strip()
    if not summary or len(summary) > handoff.ACTIVITY_MAX_CHARS or handoff.missing_sections(summary):
        raise ValueError(f"Use these note sections and at most {handoff.ACTIVITY_MAX_CHARS} characters:\n"
                         f"{handoff.NOTE_TEMPLATE}")

    session_id = handoff._find_session(chat_id)
    if usage_handover_pending(str(worktree), queue()):
        raise ValueError("This workspace already has a queued handover.")
    head = git(worktree, "rev-parse", "HEAD")
    branch = git(worktree, "rev-parse", "--abbrev-ref", "HEAD")
    if session_id:
        rows = [row for row in worktree_wip.session_worktrees()
                if row["session_id"] == session_id and Path(row["path"]).resolve() == worktree]
        if len(rows) != 1:
            raise ValueError("The worktree does not match the chat's existing session.")
        saved = worktree_wip.snapshot(rows[0], "Codex weekly usage handover", push=False)
        if saved.get("skipped"):
            raise ValueError("Checkpoint skipped files. Preserve them in the existing workspace before retrying.")
        checkpoint = saved.get("commit", head)
    else:
        source_root = Path(record["cwd"])
        common = git(worktree, "rev-parse", "--path-format=absolute", "--git-common-dir")
        if common != git(source_root, "rev-parse", "--path-format=absolute", "--git-common-dir"):
            raise ValueError("The worktree does not belong to the source repository.")
        if git(worktree, "status", "--porcelain", "--", ".", f":(exclude,literal){note.relative_to(worktree)}"):
            raise ValueError("Commit your work using the existing project workflow before handing it over.")
        checkpoint = head

    environment = codex_chats._proc_env(process["pid"])
    terminal = environment.get("ZELLIJ_SESSION_NAME")
    if not terminal:
        raise ValueError("The source terminal session could not be verified.")
    task_id = task_id or handoff._find_task(chat_id)
    if task_id:
        task_id = handoff._full_task_id(task_id)
    entry.update(state="ready", worktree=str(worktree), note=str(note), head=head, branch=branch, checkpoint=checkpoint,
                 session=session_id, terminal=terminal, title=record["title"], task=task_id,
                 successor=str(uuid.uuid4()), ready_at=time.time(),
                 change_scope=environment.get("OPENMATES_CHANGE_SCOPE", ""))
    guard._write_json(path, entry)
    seal_source(chat_id)
    guard.log(f"[codex-handover] queued {chat_id} in {worktree} at {checkpoint}")


def seal_source(chat_id: str) -> None:
    """Use the existing idle reaper and turn off automatic wakes for the source."""
    if chat_id not in handoff._load(handoff.handed_off_file(ROOT)):
        handoff.mark_handed_off(chat_id, "queued for provider usage")
    marker = ROOT / "logs" / "claude-idle-chats" / "questions" / f"{chat_id}.json"
    if handoff._load(marker).get("source") != "chat_compaction_handoff":
        handoff.archive_marker(ROOT, chat_id, "usage handover", time.time())


def available_engine(entry: dict, claude: dict, codex: dict, now: datetime) -> str:
    import claude_weekly_model
    import codex_chats

    reset = claude_weekly_model._resets(claude)
    claude_window = entry.get("claude_window")
    claude_usable = (reset and reset > now and "used" in claude
                     and not owner_usage.hard_reason("claude", owner_usage.DEFAULT_FLOOR, claude)
                     and (not claude_window or not guard.same_window({"window": claude_window}, reset)))
    # Codex may take over only in a new weekly window, and only with usable capacity.
    week = guard.codex_weekly(codex)
    codex_reset = guard.parse_ts(entry["window"])
    codex_usable = (week and now >= codex_reset and week[1] > now
                    and not guard.same_window(entry, week[1]) and not codex_chats.exhausted_windows(codex, now)
                    and not owner_usage.hard_reason("codex", claude_weekly_model.CODEX_FLOOR, codex))
    if codex_usable:
        return "codex"
    return "claude" if claude_usable else ""


def prepare_task(chat_id: str, entry: dict) -> str:
    task_id = entry["task"]
    if not task_id:
        return ""
    task = handoff._reply(handoff.task_cli("show", task_id)).get("task")
    if not task:
        raise ValueError("The linked Task could not be read.")
    if task.get("status") in ("done", "cancelled") or task.get("primary_chat_id"):
        return "closed"
    owner = handoff._external_link(task)
    successor = f"claude:{entry['successor']}"
    if owner == successor:
        return ""
    if owner and (owner not in handoff.task_links(chat_id) or not handoff.release_expected_link(task_id, owner)):
        raise ValueError("The original Task owner could not be released.")
    result = handoff.task_cli("edit", task_id, "--external-chat", successor)
    if result.returncode:
        # The Task service lets only the owning Claude Code session claim a Task. The successor does it as its
        # first step (the handover prompt says so); the Task stays unlinked, not dropped, until then.
        if "owning Claude Code session" in (result.stdout or "") + (result.stderr or ""):
            return "claim"
        raise ValueError("The Task could not be linked to the successor.")
    return ""


def launch(chat_id: str, entry: dict, engine: str) -> str:
    import claude_dispatch as dispatch
    import claude_weekly_model

    worktree = Path(entry["worktree"])
    title = f"{entry['title'][:45]} · handover {chat_id[:8]}"
    terminal = entry["terminal"]
    tab = dispatch._zellij("--session", terminal, "action", "query-tab-names")
    if title in tab.stdout.splitlines():
        return title
    if (git(worktree, "rev-parse", "HEAD") != entry["head"]
            or git(worktree, "rev-parse", "--abbrev-ref", "HEAD") != entry["branch"]
            or not Path(entry["note"]).is_file()):
        raise ValueError("The preserved worktree or note changed while queued.")
    if prepare_task(chat_id, entry) == "closed":
        return ""
    if entry["session"]:
        import sessions

        sessions.release_archived_agent_bindings({chat_id})
        sessions.bind_agent_task_session(entry["session"], entry["successor"],
                                         expected_worktree=str(worktree), previous_owner_stopped=True)

    prompt = dispatch.with_push_rule(
        f"Continue the stopped Codex chat's work in this exact workspace, {worktree}. "
        f"Read its handover note at {entry['note']} before acting. "
        f"Existing session: {entry['session'] or 'none'}. Linked Task: {entry['task'] or 'none'}. "
        f"Preserved commit: {entry['checkpoint']}. Continue only the approved scope, verify the remaining work, "
        "and deploy through the project's workflow. Use this same worktree and existing branch."
    )
    if engine == "claude":
        command = dispatch._chat_command("--session-id", entry["successor"], "--remote-control", title,
                                         "--model", claude_weekly_model.SONNET_MODEL, "--effort",
                                         dispatch.CLAUDE_EFFORT, "--permission-mode", "auto", prompt)
        command.insert(2, f"CLAUDE_CHAT_TITLE={title}")
    else:
        import codex_chats

        record = codex_chats.new_record(title, claude_weekly_model.CODEX_MODEL, codex_chats.MAX_EFFORT,
                                         str(worktree), False)
        record["chat_id"] = entry["successor"]
        codex_chats.save(record)
        command = codex_chats.tab_command(record, prompt)
    if scope := entry.get("change_scope"):
        command.insert(2, f"OPENMATES_CHANGE_SCOPE={scope}")
    dispatch._zellij("--session", terminal, "action", "new-tab", "--name", title,
                     "--cwd", str(worktree), "--", *command)
    return title


def drain(codex: dict, now: datetime, directory: Path, dry_run: bool) -> None:
    if dry_run or not queue(directory).is_dir():
        return
    with (queue(directory) / "dispatch.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        _drain(codex, now, directory)


def _drain(codex: dict, now: datetime, directory: Path) -> None:
    paths = sorted(queue(directory).glob("*.json"))
    if not paths:
        return
    import claude_dispatch as dispatch
    import claude_weekly_model

    for path in paths:
        entry = guard._read_json(path)
        chat_id = path.stem
        if entry.get("state") == "ready" and not owner_usage.overridden(chat_id):
            seal_source(chat_id)
            if handoff.source_running(chat_id):
                continue
            claude = claude_weekly_model.current()
            if claude.get("resets_at") and float(claude["used"]) >= 95 and not entry.get("claude_window"):
                entry["claude_window"] = claude["resets_at"]
                guard._write_json(path, entry)
            engine = available_engine(entry, claude, codex, now)
            if not engine:
                continue
            try:
                if dispatch.host_load_guard.gate("starting a usage handover") or dispatch.admit_new_chat():
                    continue
                title = launch(chat_id, entry, engine)
            except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
                guard.log(f"[codex-handover] {chat_id} still queued: {error}")
                continue
            entry.update(state="launched" if title else "closed", engine=engine, launched_at=time.time())
            guard._write_json(path, entry)
            if title:
                handoff.mark_handed_off(chat_id, title)
                guard.log(f"[codex-handover] {chat_id} -> {entry['successor']} ({engine}) in {entry['worktree']}")
        if entry.get("state") == "launched" and not entry.get("notified"):
            label = "Claude" if entry["engine"] == "claude" else "Codex after its reset"
            error = claude_weekly_model.push(f"Codex handed over its existing workspace to {label}.")
            if error:
                guard.log(f"[codex-handover] Discord delivery pending for {chat_id}: {error}")
                continue
            guard._write_json(path, {**entry, "notified": True})


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["ready"])
    parser.add_argument("--note", type=Path, required=True)
    parser.add_argument("--task", default="")
    args = parser.parse_args()
    try:
        # Only the host watcher launches; concurrent command invocations serialize at readiness.
        directory = queue()
        directory.mkdir(parents=True, exist_ok=True)
        with (directory / "ready.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            ready(os.environ.get("OPENMATES_CHAT_ID", ""), Path.cwd(), args.note, args.task)
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        print(f"Usage handover: {error}", file=sys.stderr)
        return 2
    print("Handover saved. End this turn so the host can start the successor.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
