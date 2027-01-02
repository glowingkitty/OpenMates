#!/usr/bin/env python3
"""Recover stalled dev work chats without interrupting an active turn or owner wait."""

from __future__ import annotations

import argparse
import fcntl
import json
import re
import sqlite3
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import agent_question
import chat_compaction_handoff as handoff
import chat_crash_watch as crash_watch
import chat_usage_watch
import chat_wake_policy
import openmates_pause
import chat_coordinator_checks as coordinator_checks
import chat_coordinator_model as coordinator_model
import chat_coordinator_observe as observe
import chat_coordinator_state as coordinator_state
import claude_chat_continue
import claude_chat_pending
import claude_dispatch
import claude_chat_waiters as waiters
import claude_idle_chats as lifecycle
import chat_disk_waits
import codex_chats
import worktree_wip

OWNER_WAIT = re.compile(
    r"\b(?:marco|owner)(?:'s)?(?:\s+\w+){0,3}\s+(?:go|answer|approv\w*|decision|permission|confirm\w*|authoriz\w*)\b"
    r"|\b(?:ask|waiting (?:for|on))\s+(?:marco|(?:the )?owner)\b"
    r"|\b(?:authenticator|totp|ssh access window)\b", re.I)
RELEASE = re.compile(r"\brelease pr\b|\b(?:prod|production)\b.{0,30}\b(?:deploy\w*|rollout|release)\b"
                     r"|\b(?:deploy\w*|rollout|release)\b.{0,30}\b(?:prod|production)\b", re.I)
WAKE_GRACE = 120
ORDINARY_WAKE_GRACE = 300
MAX_WAKE_ATTEMPTS = 2
RELEASE_STALL = 10 * 60
EXACT_WAIT_KINDS = {"wait_ready", "wait_expired"}
DELIVERY_ESCALATION = 45 * 60
# A chat held by the disk coordinator is waiting, not stalled: queue the
# coordinator's cleanup instead of waking it or alerting Marco, and alert only
# when the wait outlasts DISK_WAIT_ALERT (cleanup could not free enough).
DISK_WAIT = re.compile(r"\bdisk (?:space|capacity|reserve|full)\b|\bwaiting for (?:free )?(?:disk|space)\b"
                       r"|\bfree (?:disk )?space\b", re.I)
DISK_WAIT_ALERT = 2 * 3600
DISK_CLEANUP_KINDS = ("host", "docker", "worktrees", "managed", "proof")
# A finished wait (wait_ready) is delivered like an owner message (2026-12-04: d87d24c3,
# c6c5b663 and 01a23eb8 got "could not wake the chat safely" pushes after two refused wakes):
# a refused wake is tried again every grace period, a typed wake the chat never acted on is
# typed again (a lost copy) up to WAIT_RETYPES times, and Marco is asked only when the chat
# cannot be recovered: a permanent failure, or wakes refused for REFUSED_WAKE_LIMIT seconds
# (a real draft or dialog in the way). A usage reserve is a wait, not a failure.
WAIT_RETYPES = 4
REFUSED_WAKE_LIMIT = 3600
PERMANENT_WAKE_OUTCOMES = waiters.PERMANENT_WAKE_FAILURES + ("its Codex thread is unknown",)
USAGE_WAIT = re.compile(r"weekly usage is at|reserved for essential work|no usage left|usage limit", re.I)
WAKE_RECOMMENDATION = "Yes, send it"
PROMPT = ("Continue your work. You stopped without a result. If you are done, say so in one line "
          "and send the done push.")


def cached_tasks(now: float) -> list[dict]:
    data = handoff._load(lifecycle.TASKS_CACHE)
    fetched = lifecycle._iso(data.get("fetched_at"))
    if not 0 <= now - fetched <= 2 * 3600:
        return []
    return (data.get("data") or {}).get("tasks") or []


def protected_chats(directory: Path, registered: dict, live: dict, now: float) -> set[str]:
    protected = set()
    for chat_id, chat in live.items():
        if chat.protected or chat.pushed_question or lifecycle.waiting_on_billing(chat):
            protected.add(chat_id)
    pending = {}
    for entry in registered.values():
        if not entry.get("fired_at") and entry.get("kind") != "timer":
            pending.setdefault(entry["chat_id"], []).append(entry["on"])
    protected.update(chat for chat, reasons in pending.items() if any(OWNER_WAIT.search(reason) for reason in reasons))
    for chat_id, entry in lifecycle.load_registry(directory).items():
        # A question that was only guessed from the reply's wording reached nobody: no protection,
        # the chat is woken to send it properly or to continue (entries without the flag: as before).
        asks = entry.get("open_question") or "waits on your answer" in entry.get("reason", "")
        if asks and entry.get("question_sent", True):
            protected.add(chat_id)
    for path in lifecycle.questions_dir().glob("*.json"):
        marker = handoff._load(path)
        if lifecycle._iso(marker.get("paused_until")) > now:
            protected.add(path.stem)
    return protected


def codex_age(chat_id: str, now: float) -> tuple[float, bool]:
    activity, state = codex_chats.turn_activity(chat_id)
    return now - activity if activity else 0, state == "working"


def recovery_prompt(text: str) -> bool:
    text = lifecycle.unwrap_pasted(text)  # a long wake arrives wrapped in <pasted_content> (TASK-352)
    return text.startswith((PROMPT, "The dev-host watchdog found", waiters.WAKE_PREFIX))


def transcript_step(rows: list[dict]) -> tuple[float, float, str]:
    """Return latest work, latest real user input, and a safe label for the current tool."""
    step = prompt = 0.0
    command = ""
    for row in rows:
        at = lifecycle._iso(row.get("timestamp"))
        kind, payload = row.get("type"), row.get("payload") or {}
        if kind == "response_item":
            event = payload.get("type")
            if event == "message" and payload.get("role") == "user":
                continue
            if event in {"message", "function_call", "custom_tool_call", "local_shell_call",
                         "function_call_output", "custom_tool_call_output"}:
                step = max(step, at)
                if event.endswith("_call"):
                    command = str(payload.get("arguments") or payload.get("action") or payload.get("input") or "")
        elif kind == "event_msg" and payload.get("type") == "user_message":
            if not recovery_prompt(str(payload.get("message") or "")):
                prompt = max(prompt, at)
        elif kind == "assistant":
            step = max(step, at)
            content = (row.get("message") or {}).get("content")
            for block in content if isinstance(content, list) else []:
                if isinstance(block, dict) and block.get("type") == "tool_use":
                    command = str(block.get("input") or "")
        elif kind == "user":
            if row.get("isMeta") or row.get("toolUseResult") is not None:
                step = max(step, at)
            elif not recovery_prompt(lifecycle._text(row)):
                prompt = max(prompt, at)
    label = "the current turn"
    if re.search(r"\binstall(?:er|ing)?\b|[_-]install\b", command, re.I):
        label = "an installer"
    elif re.search(r"\bwait-deploy\b|\bdeployment\b", command, re.I):
        label = "a deployment command"
    elif command:
        label = "a running command"
    return step, prompt, label


def active_stalls(now: float, live: dict, codex: dict, status: dict, registry: dict,
                  protected: set[str], tasks: list[dict]) -> dict:
    waiting = {entry["session_id"]: entry for entry in status.get("waiting") or []
               if entry.get("ready") or set(entry.get("kinds") or []) != {"timer"}}
    task_titles = {(task.get("external_chat") or {}).get("id"): task.get("title") or "" for task in tasks}
    cases = {}
    for chat_id in (set(live) | set(codex) | set(waiting)) - protected:
        wait = waiting.get(chat_id) or {}
        reasons = [str(line) for line in wait.get("waits_on") or []]
        external = [line for line in reasons if not OWNER_WAIT.search(line)]
        if reasons and not external:
            continue
        if external and not wait.get("ready") and not (wait.get("stalled") or wait.get("timed_out")) and all(line.startswith("ci:") for line in external):
            continue  # The CI coordinator owns a live job and retains its final result.
        chat = live.get(chat_id)
        codex_record = (codex_chats.load(chat_id) or {}) if chat_id in codex else {}
        native = codex_chats.rollout_path(codex_record.get("thread_id") or "") if chat_id in codex else None
        transcript = native or (Path(chat.transcript) if chat and chat.transcript else None)
        step, prompt, label = transcript_step(lifecycle._tail_records(transcript) if transcript else [])
        details = registry.get(chat_id) or {}
        if chat_id in codex:
            activity, turn = codex_chats.turn_activity(chat_id)
            marker = lifecycle.pushed(chat_id, prompt)
            if marker.get("kind") == "❓" and not external:
                continue
            working = turn == "working"
        elif chat:
            activity = chat.last_activity
            working = chat.status in {"busy", "working", "waiting"} or bool(chat.waiting_for) or any(
                lifecycle.TOOL_SERVER_MARKER not in command.lower() for command in chat.children)
        else:
            activity, working = lifecycle._iso(details.get("last_activity")), False
        if not working and not wait:
            continue
        title = (chat.title if chat else "") or codex_record.get("title") or wait.get("title") or (
            details.get("title") or task_titles.get(chat_id) or (chat.name if chat else "Untitled work chat"))
        release = bool(RELEASE.search(f"{title} {task_titles.get(chat_id, '')}"))
        if external:
            label = re.sub(r"^(?:background|ci|disk|timer|handoff):\s*", "", external[0].split(" (", 1)[0])
        elif chat and chat.waiting_for and not OWNER_WAIT.search(chat.waiting_for):
            label = chat.waiting_for
        since = max(step, prompt, lifecycle._iso(wait.get("since"))) or activity
        if since and now - since >= (RELEASE_STALL if release else lifecycle.STALLED_MINUTES * 60):
            cases[chat_id] = {"kind": "active_stall", "title": title, "reason": label,
                              "since": since, "release": release}
    return cases


def delivery_topic(entry: dict) -> str:
    """Classify the message without exposing its text in an alert."""
    text = str(entry.get("text") or entry.get("body") or "").casefold()
    if re.search(r"\bremote[- ]access\b", text) and re.search(r"\b(?:live editing|collaboration)\b", text):
        return "remote-access live editing"
    if re.search(r"\b(?:production rollout|production release|deploy to prod)\b", text):
        return "a production rollout"
    if re.search(r"\b(?:verify|verification|tests?|proof)\b", text):
        return "verification"
    return "a work follow-up"


def delivery_stalls(directory: Path, now: float) -> dict[str, dict]:
    """One aged unseen delivery per chat, with a safe topic label."""
    cases: dict[str, dict] = {}
    for key, entry in handoff._load(directory / "connector-deliveries.json").items():
        if entry.get("state") not in ("pending", "undelivered"):
            continue
        chat_id = entry.get("chat") or key.partition(":")[0]
        sent = entry.get("sent_at") or entry.get("typed_at")
        if not isinstance(sent, (int, float)) or not 600 <= now - sent <= 24 * 3600:
            continue
        if chat_id not in cases or sent < cases[chat_id]["since"]:
            cases[chat_id] = {"kind": "unseen_delivery", "title": entry.get("title"),
                              "reason": "a message unseen for ten minutes", "since": sent,
                              "topic": delivery_topic(entry), "receipt": key,
                              "alert_only": bool(entry.get("engine") or entry.get("needle"))}
    return cases


def problems(directory: Path, now: float, live: dict, codex: dict, status: dict,
             protected: set[str], tasks: list[dict]) -> dict[str, dict]:
    """One actionable current incident per chat. Parked patches and active turns stay intact."""
    handed = handoff._load(directory / "handed_off.json")
    refused = handoff._load(directory / "refused-handovers.json")
    registered = handoff._load(directory / "registered.json")
    waiting = {entry["chat_id"] for entry in registered.values() if not entry.get("deadline_wake")}
    registry = lifecycle.load_registry(directory)
    cases = {}
    for entry in status.get("stalled") or []:
        reason = entry.get("reason", "")
        if "last reply asks" in reason or "waiter timed out" in reason:
            continue
        chat_id = entry["session_id"]
        if "wait is over" in reason:
            cases[chat_id] = {"kind": "waiter", "reason": reason}
            continue
        if not reason.startswith(("working,", "runs a background")):
            cases[chat_id] = {"kind": "stalled", "reason": reason, "title": entry.get("title")}
    wip = handoff._load(worktree_wip.state_dir() / "status.json")
    sessions = handoff._load(worktree_wip.sessions_file()).get("sessions") or {}
    wip_owners = set()
    for entry in wip.get("unfinished") or []:
        chat_id = entry.get("chat_id")
        workspace = (sessions.get(entry.get("session_id")) or {}).get("worktree") or {}
        if not chat_id or entry.get("error") or entry.get("files", 0) <= 0:
            continue
        if workspace.get("status") == "merged":
            continue
        wip_owners.add(chat_id)
        if chat_id not in live and chat_id not in codex:
            continue  # The half-hour worktree recovery owns stopped WIP.
        parked = entry.get("parked") or {}
        reason = parked.get("reason", "")
        if worktree_wip.OWNER_HOLD.search(reason):
            continue
        if chat_id in waiting or (not reason and chat_id in set(live) | set(codex)):
            continue
        cases[chat_id] = {"kind": "parked", "reason": reason or "worktree still has unpublished work"}
    for chat_id, entry in refused.items():
        cases[chat_id] = {"kind": "handoff", **entry}
    open_chats = {link.get("id") for task in tasks if task.get("status") not in ("done", "cancelled")
                  if (link := task.get("external_chat")) and link.get("provider") == "claude"}
    for chat_id in open_chats:
        stopped = registry.get(chat_id) or {}
        if stopped.get("state") == "stopped" and chat_id not in waiting and chat_id not in wip_owners:
            cases.setdefault(chat_id, {"kind": "stalled", "reason": "stopped chat still has an open Task"})
    cases.update(active_stalls(now, live, codex, status, registry, protected, tasks))
    for chat_id, delivery in delivery_stalls(directory, now).items():
        previous = cases.get(chat_id, {})
        cases[chat_id] = {**previous, **delivery}
    return {chat: case for chat, case in cases.items()
            if chat not in protected and chat not in handed and waiters.UUID_RE.fullmatch(chat)
            and not (chat not in live and chat not in codex and
                     (registry.get(chat) or {}).get("reason") == "reported done")}



def task_scope(directory: Path, tasks: list[dict]) -> tuple[dict, dict, dict]:
    """Associate continuation chats and workspace owners using recorded bindings."""
    sessions = handoff._load(worktree_wip.sessions_file()).get("sessions") or {}
    handed = handoff._load(directory / "handed_off.json")
    pending = handoff._load(directory / "pending-task-handovers.json")
    records = {row["chat_id"]: row for row in codex_chats.records()}
    threads = {row["thread_id"]: cid for cid, row in records.items() if row.get("thread_id")}
    ids = set(records) | set(handed) | set(pending)
    edges: dict[str, set[str]] = {}
    owners: dict[str, set[str]] = {}
    short_ids: dict[str, set[str]] = {}
    for task in tasks:
        if task.get("task_id") and task.get("short_id"):
            short_ids.setdefault(task["short_id"], set()).add(task["task_id"])

    def link(first, second):
        if first and second and first != second:
            edges.setdefault(first, set()).add(second)
            edges.setdefault(second, set()).add(first)

    def own(task_id, cid):
        if task_id and cid:
            owners.setdefault(task_id, set()).add(cid)
            ids.add(cid)

    for task in tasks:
        binding = task.get("external_chat") or {}
        cid = binding.get("id")
        own(task.get("task_id"), threads.get(cid, cid))
    for source, value in pending.items():
        if isinstance(value, str):
            own(value, source)
    for session in sessions.values():
        cid = session.get("agent_task_id")
        old = session.get("archived_agent_task_id")
        link(cid, old)
        label = str(session.get("task") or "")
        match = re.search(r"\((TASK-\d+)\)\s*$", label)
        if match:
            task_ids = short_ids.get(match[1], set())
            if len(task_ids) == 1:
                task_id = next(iter(task_ids))
                own(task_id, cid)
                own(task_id, old)
    for source, entry in handed.items():
        destination = re.search(r"\(codex chat ([0-9a-f-]{36})\)$", str(entry.get("successor") or ""))
        if destination:
            link(source, destination[1])
            ids.add(destination[1])
    prefixes: dict[str, set[str]] = {}
    for cid in ids:
        prefixes.setdefault(cid[:8], set()).add(cid)
    for cid, row in records.items():
        for prefix in re.findall(r"· continuation ([0-9a-f]{8})\b", str(row.get("title") or "")):
            matches = prefixes.get(prefix, set())
            if len(matches) == 1:
                link(cid, next(iter(matches)))
    return edges, owners, records


def connected(start: set[str], edges: dict) -> set[str]:
    group = set(start)
    pending = list(start)
    while pending:
        members = edges.get(pending.pop(), set()) - group
        group.update(members)
        pending.extend(members)
    return group


def progress(chat_id: str, records: dict, live: dict, registry: dict) -> tuple[float, bool]:
    record = records.get(chat_id) or {}
    chat = live.get(chat_id)
    native = codex_chats.rollout_path(record["thread_id"]) if record.get("thread_id") else None
    path = native or (Path(chat.transcript) if chat and chat.transcript else None)
    if not path:
        path = next((Path.home() / ".claude" / "projects").glob(f"*/{chat_id}.jsonl"), None)
    rows = lifecycle._tail_records(path) if path else []
    step, prompt, _ = transcript_step(rows)
    reply = ""
    if native:
        for row in reversed(rows):
            payload = row.get("payload") or {}
            if payload.get("type") == "task_complete" and payload.get("last_agent_message"):
                reply = str(payload["last_agent_message"])
                break
            if payload.get("type") == "user_message":
                break
    else:
        speaker, text = lifecycle.last_turn(rows)
        if speaker == "assistant":
            reply = text
    complete = bool(re.search(r"\bthis session has no unfinished work\b", reply, re.I) or (
        re.search(r"\bsession.{0,32}\bis clean\b", reply, re.I)
        and re.search(r"\b(?:fix|change|work).{0,40}\b(?:live on dev|deployed)\b", reply, re.I)))
    marker = lifecycle.pushed(chat_id, prompt)
    complete = complete or bool(lifecycle.pushed_done(marker))
    observed = max(step, prompt, lifecycle._iso((registry.get(chat_id) or {}).get("last_activity")))
    return observed, complete


def current_cases(cases: dict, directory: Path, now: float, live: dict, status: dict, protected: set[str],
                  tasks: list[dict], registry: dict) -> dict:
    edges, owners, records = task_scope(directory, tasks)
    task_rows = {task["task_id"]: task for task in tasks if task.get("task_id")}
    active_ci = {row["session_id"] for row in status.get("waiting") or []
                 if not row.get("stalled") and any(reason.startswith("ci:") and re.search(r"\((?:running|queued|preparing)\)", reason)
                        for reason in row.get("waits_on") or [])}
    observed = {}
    current = {}
    for cid, incident in cases.items():
        group = connected({cid}, edges)
        related = {tid for tid, chats in owners.items() if group & chats}
        direct = {tid for tid in related if cid in owners[tid]}
        choices = direct or related
        open_choices = {tid for tid in choices if task_rows.get(tid, {}).get("status")
                        not in (None, "done", "cancelled", "blocked")}
        if choices and not open_choices and incident["kind"] != "missing_push":
            continue
        eligible = open_choices or choices
        task_id = next(iter(eligible)) if len(eligible) == 1 else ""
        if task_id:
            group = connected(group | owners[task_id], edges)
        for member in group:
            if member not in observed:
                observed[member] = progress(member, records, live, registry)
        if (observed[cid][1] and incident["kind"] not in {"missing_push", "unseen_delivery"}) or group & (protected | active_ci):
            continue
        if any(observed[member][1] and observed[member][0] > observed[cid][0] for member in group - {cid}):
            continue
        latest = max((observed[chat][0] for chat in group), default=0)
        if incident["kind"] in EXACT_WAIT_KINDS | {"missing_push", "unseen_delivery"}:
            latest = incident.get("since") or latest
        else:
            latest = max(latest, incident.get("since") or 0)
        delay = RELEASE_STALL if incident.get("release") else lifecycle.STALLED_MINUTES * 60
        if latest and now - latest < delay and incident["kind"] not in EXACT_WAIT_KINDS | {"unseen_delivery", "missing_push"}:
            continue
        task = task_rows.get(task_id, {})
        case = {**incident, "task": task_id, "task_handle": task.get("short_id"),
                "task_title": task.get("title"),
                "scope_step": latest, "alertable": bool(latest and now - latest >= delay)}
        key = task_id or cid
        previous = current.get(key)
        if previous is None or observed[cid][0] > observed[previous[0]][0]:
            current[key] = (cid, case)
    return dict(current.values())


def disk_wait(incident: dict, coordinator=None) -> bool:
    """True when the chat is held by disk capacity (its reason, or a waiting ledger request of its Task)."""
    if DISK_WAIT.search(incident.get("reason") or ""):
        return True
    task = incident.get("task")
    if not task:
        return False
    if coordinator is None:
        import disk_coordinator

        coordinator = disk_coordinator.configured(lifecycle.canonical_root())
        if coordinator is None:
            return False
    try:
        with coordinator.db() as db:
            row = db.execute("SELECT 1 FROM requests WHERE state='waiting' AND task_id=? "
                             "AND reason LIKE 'Waiting for disk capacity%' LIMIT 1", (task,)).fetchone()
    except sqlite3.Error:
        return False
    return row is not None


def queue_disk_cleanup(coordinator=None) -> bool:
    """Ask the elected disk coordinator to run every cleanup kind now; False if it is not configured."""
    import disk_coordinator

    repository = lifecycle.canonical_root()
    coordinator = coordinator or disk_coordinator.configured(repository)
    if coordinator is None:
        return False
    for kind in DISK_CLEANUP_KINDS:
        coordinator.enqueue_maintenance(repository, kind)
    return True


def check_disk_waits(directory: Path, now: float, notify: bool, snapshot: dict) -> dict:
    """Chats held by the disk ledger over 15 min: full cleanup now, Marco alerted only if it fails."""
    import disk_coordinator

    coordinator = disk_coordinator.configured(lifecycle.canonical_root())
    if coordinator is None:
        return {}
    def send(text: str, chats: list[str]) -> bool:
        # Never a request to delete things by hand (owner, 5 Dec 2026, TASK-6543): name what
        # uses the space; the chats are woken automatically once cleanup frees enough.
        import host_disk_usage

        root = lifecycle.canonical_root()
        growth = host_disk_usage.growth_summary(root / "logs" / "host-disk", root.parent)
        lines = [text + (f" {growth[0].upper()}{growth[1:]}." if growth else "")
                 + " Waiting chats are woken automatically once space is back."]
        for cid in chats[:3]:
            row = snapshot.get(cid) or agent_question.chat_push_context(lifecycle.canonical_root(), cid, "", "")
            lines.append(f"{agent_question.chat_label(cid, row.get('title') or '')} · "
                         f"{agent_question.push_context(row.get('task') or '', row.get('task_title') or '', row.get('work') or '')}")
        if len(chats) > 3:
            lines.append(f"Also waiting — {', '.join(cid[:8] for cid in chats[3:12])}")
        return chat_usage_watch.send("\n".join(lines), chats=chats)

    try:
        return chat_disk_waits.check(directory, now, coordinator=coordinator, queue_cleanup=queue_disk_cleanup,
                                     send=send,
                                     notify=notify)
    except (OSError, sqlite3.Error) as error:
        print(f"chat coordinator disk wait check failed: {type(error).__name__}", file=sys.stderr)
        return {}


def pane_screen(chat) -> str:
    """The visible screen of a zellij pane chat ('' for other chats or when it cannot be read)."""
    if chat.kind != "pane" or not chat.pane_id:
        return ""
    shown = lifecycle.zellij(chat.zellij_session, "dump-screen", "--pane-id", f"terminal_{chat.pane_id}")
    return "" if shown.returncode else shown.stdout


def attempt(chat_id: str, incident: dict, live: dict, codex: dict) -> str:
    prompt = PROMPT
    if incident["kind"] == "wait_ready":
        prompt = waiters.wake_text(incident["waiters"])
    elif incident["kind"] == "wait_expired":
        prompt += " Check the expired wait before retrying its operation."
    if incident.get("tailored"):
        prompt += "\nRecovery suggestion (keep the current Task scope and approvals): " + incident["tailored"]
    if chat_id in codex:
        return codex_chats.type_into(chat_id, prompt, preserve_input=True)
    if chat := live.get(chat_id):
        if not OWNER_WAIT.search(chat.waiting_for or "") and lifecycle.wake(chat, prompt, preserve_input=True):
            return "ok"
        return "The active chat could not accept a safe wake"
    if codex_chats.is_codex_chat(chat_id):
        return claude_dispatch.resume_codex_chat(chat_id, prompt, title=incident.get("title") or "")
    return handoff.resume_on_codex(chat_id, prompt, task_id=incident.get("task") or "")


def friendly_reason(incident: dict) -> str:
    reason = incident.get("reason") or ""
    if incident["kind"] == "unseen_delivery":
        return f"a message about {incident['topic']} that the chat had not read after ten minutes"
    if incident["kind"] == "handoff":
        return "a transfer of unfinished work"
    if incident["kind"] in EXACT_WAIT_KINDS | {"waiter"}:
        return "work that was ready to continue"
    if incident["kind"] == "missing_push":
        return "finished work with no confirmed done push"
    if incident["kind"] == "queued_start":
        return "scheduled start failed" if incident.get("failed") else "an extended wait for a chat slot"
    if incident["kind"] == "parked":
        return "unfinished work"
    if reason in {"an installer", "a deployment command", "a running command", "the current turn"}:
        return reason
    if "installer" in reason.casefold():
        return "an installer"
    if "ci " in reason.casefold() or "check" in reason.casefold():
        return "an automated check"
    return "a work step that did not advance"


def recovery_exhausted(kind: str, mark: dict, count: int, now: float) -> bool:
    """True once automatic recovery is over and Marco has to act."""
    if kind != "wait_ready":
        return count >= MAX_WAKE_ATTEMPTS
    if str(mark.get("outcome") or "").startswith(PERMANENT_WAKE_OUTCOMES):
        return True
    if mark.get("refused_since") is not None and now - mark["refused_since"] >= REFUSED_WAKE_LIMIT:
        return True
    return mark.get("typed", 0) >= WAIT_RETYPES


def note_wake(mark: dict, outcome: str, now: float) -> str:
    """Record one wake of a finished wait; returns the outcome to show."""
    if outcome == "ok":
        mark["typed"] = mark.get("typed", 0) + 1
        mark.pop("refused_since", None)
        return outcome
    if USAGE_WAIT.search(outcome):
        mark.pop("refused_since", None)  # waits for usage; the next wake after the reset delivers it
        return f"Waiting for usage: {outcome}"
    mark.setdefault("refused_since", now)
    return outcome


def wake_question(cid: str, incident: dict) -> str:
    """The one-tap push for a chat whose finished wait could not be delivered (with the answer <= 120)."""
    head = f"Chat {cid[:8]} "
    title = agent_question.push_line(incident.get("title") or "", 34)
    tail = " missed its finished wait and cannot be woken. Send it the wake now?"
    room = 120 - len(WAKE_RECOMMENDATION) - len(head) - len(tail) - 3
    return head + (f"({title[:max(room, 0)]})" if room > 8 and title else "").rstrip() + tail


def ask_wake(cid: str, incident: dict, mark: dict, now: float) -> bool:
    """Ask Marco as that chat, so his answer (one tap) is delivered into it by the dev connector."""
    import os

    details = (f"{alert_text(cid, incident, mark, now)}\nLast wake: {mark.get('outcome') or 'none'}. "
               f"Answering yes sends this to the chat (the connector delivers into busy and closed "
               f"chats):\n{waiters.wake_text(incident['waiters'])}")
    command = [sys.executable, str(Path(__file__).resolve().parent / "agent_question.py"), "ask", "--urgent",
               "--force", "--question", wake_question(cid, incident), "--recommendation", WAKE_RECOMMENDATION,
               "--no-proof", "a wait the chat lifecycle could not deliver", "--details", details[:3000]]
    env = dict(os.environ, CLAUDE_CODE_SESSION_ID=cid, CLAUDE_CHAT_TITLE=incident.get("title") or "")
    try:
        result = subprocess.run(command, capture_output=True, text=True, timeout=90, env=env, check=False,
                                cwd=str(lifecycle.canonical_root()))
    except (OSError, subprocess.SubprocessError) as error:
        print(f"wake question failed: {type(error).__name__}", file=sys.stderr)
        return False
    if result.returncode:
        print(f"wake question refused: {(result.stderr or result.stdout).strip()[-300:]}", file=sys.stderr)
    return result.returncode == 0


def alert_text(cid: str, incident: dict, mark: dict, now: float) -> str:
    """Render a chat incident with its scope, observed state, and owner action."""
    kind = incident["kind"]
    target = incident.get("target_chat", "") if kind == "queued_start" else cid
    title = agent_question.chat_label(target, incident["title"])
    context = agent_question.push_context(
        incident.get("task_handle") or incident.get("task", ""), incident.get("task_title") or "",
        incident.get("work") or incident.get("reason") or "",
    )
    if incident.get("coordinator"):
        state = coordinator_checks.alert(incident, now, title)
    elif mark.get("disk_wait"):
        # Never a request to free space by hand (owner, 5 Dec 2026, TASK-6543).
        state = (f"{title} · Waiting for disk space; the disk policy keeps cleaning and the chat "
                 "is woken automatically once space is back. Log: python3 scripts/disk_policy.py log.")
    elif kind == "queued_start":
        queue_id = agent_question.push_line(incident.get("queue_id", cid), 58)
        if incident.get("failed"):
            operation = "Message delivery" if target else "Start"
            state = (f"{title} · {operation} failed after {incident['attempts']} attempts. "
                     f"Use run_queued_chat with {queue_id} in the dev connector to retry.")
        else:
            state = (f"{title} · Queued for over 45 minutes. If urgent, free a chat slot or run "
                     f"queued start {queue_id} now.")
    elif kind == "unseen_delivery":
        state = (f"{title} · Waiting for delivery of a message about {incident['topic']}. "
                 "Open the chat and resend the message if it is missing from the conversation.")
    else:
        reason = agent_question.push_line(incident.get("reason") or friendly_reason(incident))
        result = "got no new step" if mark.get("outcome") == "ok" else "could not wake the chat safely"
        action = ("Check with the release team before continuing the rollout."
                  if incident.get("release") else "Open the chat and send its next step to resume work.")
        state = (f"{title} · Stuck on {reason}. {'Recovery' if kind == 'wait_ready' else 'Two recovery attempts'} {result}. {action}")
    return f"{state}\n{context}"



def daily_list(directory: Path, now: float, cases: dict, stats: dict) -> None:
    """Keep a short daily list on the dev host, independent of Discord pushes."""
    day = datetime.fromtimestamp(now, timezone.utc).date().isoformat()
    rows = []
    for cid, case in cases.items():
        kind = case["kind"]
        target = case.get("target_chat", "") if kind == "queued_start" else cid
        label = agent_question.chat_label(target, case.get("title") or "")
        context = agent_question.push_context(case.get("task_handle") or case.get("task", ""),
                                              case.get("task_title") or "", case.get("work") or "")
        action = " · Nothing to do" if kind == "missing_push" else ""
        if str(case.get("outcome") or "").startswith("not woken automatically"):
            action = " · " + case["outcome"]  # held old chat: the owner or orchestrator decides
        rows.append(f"{label} · {friendly_reason(case)} · {context}{action}")
    waiters._write_json(directory / "watchdog-daily-list.json", {"date": day, "items": rows[:12], "coordinator": {
        "checked": len(stats.get("checked_chats", [])), "pushed": stats.get("pushed", 0),
        "alerts": stats.get("alerts", 0), "estimated_usd": stats.get("estimated_usd", 0.0),
        "model_cap_reached": stats.get("model_cap_reached", False),
    }})


def cycle(directory: Path, now: float, *, dry_run: bool = False, notify: bool = True) -> dict:
    registered = handoff._load(directory / "registered.json")
    status = handoff._load(directory / "status.json")
    config = lifecycle.load_config()
    live = {chat.session_id: chat for chat in lifecycle.live_chats(Path.home() / ".claude", config, waiters={})}
    codex = codex_chats.live()
    owner_paused = worktree_wip.owner_paused_chats()
    protected = protected_chats(directory, registered, live, now) | owner_paused
    tasks = cached_tasks(now)
    if not dry_run:
        task_status = {task["task_id"]: task["status"] for task in tasks if task.get("task_id") and task.get("status")}
        short_ids: dict[str, list[str]] = {}
        for task in tasks:
            if task.get("short_id") and task.get("status"):
                short_ids.setdefault(task["short_id"], []).append(task["status"])
        task_status.update({key: states[0] for key, states in short_ids.items() if len(states) == 1})
        waiters.settle_external_waits(directory, now, task_status, protected)
    root = lifecycle.canonical_root()
    private = coordinator_state.directory()
    snapshot_path = private / "status.json"
    try:
        requests = coordinator_state.read(snapshot_path).get("requests", {})
    except (OSError, ValueError, AttributeError) as error:
        print(f"chat coordinator request status unavailable: {type(error).__name__}", file=sys.stderr)
        requests, snapshot_path = {}, None
    registry = lifecycle.load_registry(directory)
    records = {row["chat_id"]: row for row in codex_chats.records()}
    sessions = handoff._load(worktree_wip.sessions_file()).get("sessions") or {}
    sources = waiters.Sources(root=root, state=directory, sessions=claude_chat_pending.session_ids_by_chat(root))
    try:
        waits = waiters.collect(sources, now, settle=False)
    except RuntimeError as error:
        print(f"chat coordinator skipped recovery: {error}", file=sys.stderr)
        return {}
    successors, _ = observe.next_chats(directory, records, sessions, requests)
    for source in list(waits):
        target = observe.chain(source, successors)[-1]
        if target != source:
            waits.setdefault(target, []).extend(waits.pop(source))
    # Chats that need Marco (dialog, safety guard, unanswered question) or are finished: never nudged.
    coordinated = coordinator_checks.collect(
        live, now, tasks, lifecycle._tail_records(root / agent_question.PUSH_LOG), waits=waits,
        lifecycle=lifecycle, screen=pane_screen, continue_prompt=(claude_chat_continue.CONTINUE_PROMPT, PROMPT, "The dev-host watchdog found"),
        claude_home=Path.home() / ".claude")
    for cid in owner_paused:
        coordinated.pop(cid, None)
    protected.update(coordinated)
    snapshot, detected, transcripts, moved = observe.observations(
        directory, now, live, codex, tasks, waits, requests, records, sessions,
        transcript_step, protected, root, parked=owner_paused, registry=registry,
    )
    # Chats whose process died mid-turn (2026-11-28 mass chat stop): resume and report them once.
    crash_watch.run_live(directory, now, list(live.values()), protected=owner_paused, notify=notify, dry_run=dry_run)
    cases = problems(directory, now, live, codex, status, protected, tasks)
    for cid, incident in detected.items():
        if incident["kind"] != "inactive_work" or cid not in cases:
            cases[cid] = incident
    for cid in moved:
        cases.pop(cid, None)
    fresh_status = {**status, "waiting": waiters.status_entries(waits, live, registry, now)}
    cases = current_cases(cases, directory, now, live, fresh_status, protected, tasks, registry)
    cases.update(coordinated)
    broker_queue = root.parent / "openmates-dev-mcp" / "run" / "build-gate-queue.json"
    cases.update(observe.queued_cases(directory, now, claude_dispatch.PENDING_DIR, broker_queue))
    tasks_by_id = {task["task_id"]: task for task in tasks if task.get("task_id")}
    by_handle: dict[str, list[dict]] = {}
    for task in tasks:
        if task.get("short_id"):
            by_handle.setdefault(task["short_id"], []).append(task)
    tasks_by_id.update({key: matches[0] for key, matches in by_handle.items() if len(matches) == 1})
    for cid, incident in cases.items():
        target = incident.get("target_chat") or cid
        row = snapshot.get(target) or {}
        if incident.get("target_chat") and not row:
            matches = [meta for chat, meta in snapshot.items() if chat.startswith(target)]
            if len(matches) == 1:
                row = matches[0]
        task = tasks_by_id.get(incident.get("task") or row.get("task")) or {}
        incident.update(title=row.get("title") or incident.get("title") or "Untitled chat",
                        task=incident.get("task") or row.get("task") or "",
                        task_handle=task.get("short_id"),
                        task_title=incident.get("task_title") or task.get("title") or row.get("task_title"),
                        work=incident.get("work") or row.get("work"))
    if dry_run:
        return public_cases(cases)
    check_disk_waits(directory, now, notify, snapshot)
    if snapshot_path is not None:
        try:
            refresh_status(snapshot_path, directory, now, snapshot)
        except (OSError, ValueError, TypeError) as error:
            print(f"chat coordinator status update failed: {type(error).__name__}", file=sys.stderr)
    meter_path = private / "model-usage.json"
    try:
        meter = coordinator_model.Meter(coordinator_state.read(meter_path), now,
                                        lambda data: coordinator_state.write(meter_path, data))
    except (OSError, ValueError, TypeError) as error:
        print(f"chat coordinator model budget unavailable: {type(error).__name__}", file=sys.stderr)
        meter = None
    if meter:
        checked = set(meter.today.get("checked_chats", [])) | set(snapshot)
        meter.today["checked_chats"] = sorted(checked)
    recover_cases(cases, directory, now, live, codex, records, transcripts, snapshot, meter, notify)
    if meter:
        meter.today["model_cap_reached"] = meter.capped
        meter.save(meter.data)
    daily_list(directory, now, cases, meter.today if meter else {})
    return public_cases(cases)


def refresh_status(path: Path, directory: Path, now: float, snapshot: dict) -> None:
    deliveries = handoff._load(directory / "connector-deliveries.json")
    by_receipt = {entry.get("needle"): entry for entry in deliveries.values() if entry.get("needle")}
    launched = {row["file"]: row for row in lifecycle._tail_records(claude_dispatch.LAUNCH_LOG)
                if row.get("kind") == "pending" and row.get("status") == "launched" and row.get("file")}
    with coordinator_state.update(path) as state:
        state["observed_at"], state["chats"] = now, snapshot
        for rid, row in state.get("requests", {}).items():
            if row["requested_at"] > now:
                continue
            if rid in launched and row["state"] == "queued":
                launch = launched[rid]
                match = coordinator_state.START_ID.search(launch.get("session") or "")
                candidates = [cid for cid, chat in snapshot.items() if chat["title"] == launch.get("title")
                              and (chat.get("last_step_at") or 0) >= lifecycle._iso(launch.get("at")) - 2]
                row["state"] = "accepted"
                row["chat_id"] = match[1] if match else candidates[0] if len(candidates) == 1 else ""
            if delivery := by_receipt.get(rid):
                row["delivery_state"] = delivery.get("state")
            if chat := snapshot.get(row["chat_id"]):
                row.update(continuation_chain=chat["continuation_chain"], last_step_at=chat["last_step_at"],
                           last_push=chat["last_push"], observed_state=chat["state"])
                if row.get("delivery_state") != "pending":
                    row["expected_next_signal"] = chat["expected_next_signal"]
                row["task"] = row["task"] or chat["task"]


def public_cases(cases: dict) -> dict:
    return {key: {field: value for field, value in case.items() if field not in {"waiters", "tailored"}}
            for key, case in cases.items()}


def coordinate(cid, incident, marks, marks_path, now, live, meter, notify) -> None:
    """A coordinator case: archive a finished loop, else alert Marco once per occurrence.

    Nothing is typed into a chat here except /exit for a finished loop, through the lifecycle's
    clean exit, which refuses a pane that shows a dialog or has text in its prompt box."""
    kind = incident["kind"]
    key = f"coordinator:{kind}:{cid}"
    mark = marks.get(key) or {}
    if mark.get("scope_step") != incident["scope_step"]:
        mark = {"kind": kind, "scope_step": incident["scope_step"], "chat": cid}
    marks[key] = mark
    if kind == "finished_loop" and not mark.get("archive_tried"):
        mark["archive_tried"] = now
        waiters._write_json(marks_path, marks)
        chat = live.get(cid)
        archived = bool(chat) and lifecycle.exit_cleanly(chat)
        incident["outcome"] = mark["outcome"] = "Archived the finished chat" if archived else "Archive failed"
        lifecycle.log_event(lifecycle.state_dir(), {"event": "coordinator_archive", "session_id": cid,
                                                    "title": incident.get("title") or "", "archived": archived})
        waiters._write_json(marks_path, marks)
        return
    if kind == "finished_loop" and mark.get("outcome") == "Archived the finished chat":
        incident["outcome"] = mark["outcome"]
        return
    if mark.get("alerted") or mark.get("alert_attempts", 0) >= 2 or not notify:
        incident["outcome"] = "Marco alerted" if mark.get("alerted") else "Alert not sent"
        return
    title = incident["title"]
    message = alert_text(cid, incident, mark, now)
    mark["alert_attempts"] = mark.get("alert_attempts", 0) + 1
    waiters._write_json(marks_path, marks)
    mark["alerted"] = chat_usage_watch.send(message, chats=[cid])
    if mark["alerted"]:
        if meter:
            meter.today["alerts"] = meter.today.get("alerts", 0) + 1
        agent_question.record_push(lifecycle.canonical_root(), message, now, chat_id=cid, title=title,
                                   task_id=incident.get("task", ""), source="chat-coordinator")
    incident["outcome"] = "Marco alerted" if mark["alerted"] else "Alert failed"
    waiters._write_json(marks_path, marks)


def recover_cases(cases, directory, now, live, codex, records, transcripts, snapshot, meter, notify):
    marks_path = directory / "watchdog-incidents.json"
    marks = handoff._load(marks_path)
    alerts_path = directory / "watchdog-alerts.json"
    alerts = handoff._load(alerts_path)
    attempted = 0
    paused = openmates_pause.reason()  # owner, 6 Dec: OpenMates chats are not woken at <=25% Claude left
    initial_calls = meter.today["calls"] if meter else 0
    order = sorted(cases, key=lambda cid: (not cases[cid].get("release"),
                   marks.get(cases[cid].get("task") or cid, {}).get("attempted_at", 0), cid))
    for cid in order:
        incident = cases[cid]
        incident["title"] = incident.get("title") or (snapshot.get(cid) or {}).get("title") or "A work chat"
        kind = incident["kind"]
        if kind == "missing_push":
            incident["outcome"] = "Listed in the daily digest"
            continue
        if incident.get("coordinator"):
            coordinate(cid, incident, marks, marks_path, now, live, meter, notify)
            continue
        alert_only = kind == "queued_start" or incident.get("alert_only")
        if kind == "unseen_delivery" and alert_only and now - incident["since"] < DELIVERY_ESCALATION:
            incident["outcome"] = "Connector owns delivery retries"
            continue
        key = cid if kind == "queued_start" else (incident.get("task") or cid)
        fingerprint = {"kind": kind, "scope_step": incident.get("scope_step") or incident.get("since"),
                       "receipt": incident.get("receipt"), "chat": cid}
        mark = marks.get(key) or {}
        if any(mark.get(field) != value for field, value in fingerprint.items()):
            mark = {**fingerprint}
        marks[key] = mark
        rows = transcripts.get(cid)
        if rows is None:
            rows = observe.transcript(cid, live, records) if coordinator_state.CHAT_ID.fullmatch(cid) else []
        occurrence = incident.get("receipt") or (incident.get("since") if kind in EXACT_WAIT_KINDS | {"queued_start"}
                                                   else observe.last_human_message(rows)[0])
        alert_kind = "failed_start" if kind == "queued_start" and incident.get("failed") else kind
        alert_id = f"{cid}:{alert_kind}:{occurrence or 0}"
        if alert_kind == "failed_start" and not mark.get("failed_start"):
            mark["failed_start"] = True
            mark.pop("alerted", None)
        sent = alerts.get(alert_id) or {}
        if sent:
            sent["updated_at"] = now
        if disk_wait(incident):
            # Waiting for disk space is not a stall: trigger cleanup, never wake or count attempts.
            mark.setdefault("attempts", 0)  # keeps the mark (and the wait start) across passes
            mark.setdefault("disk_wait", now)
            if now - mark.get("disk_cleanup_at", 0) >= ORDINARY_WAKE_GRACE:
                try:
                    queued = queue_disk_cleanup()
                except (OSError, RuntimeError, sqlite3.Error) as error:
                    queued = False
                    incident["cleanup_error"] = type(error).__name__
                mark["disk_cleanup_at"] = now
                mark["disk_cleanup_queued"] = queued
            incident["outcome"] = "Waiting for disk space; cleanup queued"
            spell = handoff._load(directory / chat_disk_waits.STATE_NAME)
            if (notify and incident.get("alertable") and not mark.get("alerted") and not spell.get("alerted")
                    and now - mark["disk_wait"] >= DISK_WAIT_ALERT):
                message = alert_text(cid, incident, mark, now)
                mark["alerted"] = chat_usage_watch.send(message, chats=[cid])
                if mark["alerted"]:
                    agent_question.record_push(lifecycle.canonical_root(), message, now, chat_id=cid,
                                               title=incident["title"],
                                               task_id=incident.get("task", ""), source="chat-recovery-watchdog")
            waiters._write_json(marks_path, marks)
            continue
        mark.pop("disk_wait", None)
        count = mark.get("attempts", 0)
        grace = WAKE_GRACE if incident.get("release") else ORDINARY_WAKE_GRACE
        if mark.get("attempted_at") is not None and now - mark["attempted_at"] < grace:
            continue
        if mark.get("alerted") or sent.get("at") or attempted >= 4:
            continue
        data = observe.case_context(incident, rows, snapshot.get(cid) or {}, count)
        verdict = mark.get("verdict", "") if meter and not meter.capped else ""
        if (meter and meter.today["calls"] - initial_calls < 2 and not alert_only and kind not in EXACT_WAIT_KINDS
                and not incident.get("intent")):
            if not verdict or (count >= MAX_WAKE_ATTEMPTS and mark.get("classified_at") is not None
                               and now - mark["classified_at"] >= coordinator_model.COOLDOWN):
                verdict = meter.call(key, data) or verdict
                if verdict:
                    mark.update(verdict=verdict, classified_at=now)
        if verdict == "waiting" and now - mark["classified_at"] < coordinator_model.COOLDOWN:
            continue
        if verdict == "done" and kind != "unseen_delivery":
            incident.update(kind="missing_push", reason="completion inferred from the last reply",
                            outcome="Listed in the daily digest")
            continue
        # A handoff or a new step can land while a model request is in flight.
        if coordinator_state.CHAT_ID.fullmatch(cid):
            if cid in handoff._load(directory / "handed_off.json") or cid in worktree_wip.owner_paused_chats():
                continue
            step, prompt, _ = transcript_step(observe.transcript(cid, live, records))
            old_step, old_prompt, _ = transcript_step(rows)
            if step > old_step or prompt > old_prompt or lifecycle.pushed(cid, prompt).get("kind") == "❓":
                continue
        if (meter and not meter.capped and not alert_only and count == MAX_WAKE_ATTEMPTS
                and verdict in {"waiting", "stuck", "done"} and now - mark["classified_at"] < coordinator_model.COOLDOWN):
            continue
        if not alert_only and count == MAX_WAKE_ATTEMPTS and verdict == "tailor" and meter:
            incident["tailored"] = meter.call(key, data, strong=True)
        if alert_only or (recovery_exhausted(kind, mark, count, now) and not incident.get("tailored")):
            incident["outcome"] = "Recovery limit reached" if not alert_only else "Queue operator action may be needed"
            if (notify and (alert_only or incident.get("alertable")) and not mark.get("alerted")
                    and not sent.get("at") and sent.get("attempts", 0) < 2):
                attempted += 1
                sent["attempts"] = sent.get("attempts", 0) + 1
                sent["updated_at"] = now
                alerts[alert_id] = sent
                waiters._write_json(alerts_path, alerts)
                message = alert_text(cid, incident, mark, now)
                target = incident.get("target_chat", "") if kind == "queued_start" else cid
                if kind == "wait_ready":  # agent_question records this push itself
                    mark["alerted"] = ask_wake(cid, incident, mark, now)
                    if mark["alerted"]:
                        sent["at"] = now
                        waiters._write_json(alerts_path, alerts)
                    continue
                mark["alerted"] = chat_usage_watch.send(message, chats=[target] if target else [])
                if mark["alerted"]:
                    sent["at"] = now
                    waiters._write_json(alerts_path, alerts)
                    if meter:
                        meter.today["alerts"] = meter.today.get("alerts", 0) + 1
                    agent_question.record_push(lifecycle.canonical_root(), message, now,
                                               chat_id=target,
                                               title=incident["title"],
                                               task_id=incident.get("task", ""), source="chat-recovery-watchdog")
            continue
        if why := openmates_pause.held(cid, paused) or chat_wake_policy.hold_reason(cid, incident.get("scope_step") or incident.get("since") or 0, now,
                                               cached_tasks(now), handoff._load(worktree_wip.sessions_file()).get("sessions") or {},
                                               tuple(filter(None, [incident.get("task")]))):
            incident["outcome"] = mark["outcome"] = chat_wake_policy.listed(why)
            mark["held"] = why
            waiters._write_json(marks_path, marks)
            continue  # owner, 6 Dec: old or taken-over chats are listed, never woken on their own
        attempted += 1
        incident["fresh_context"] = bool(count)
        mark.update(attempts=count + 1, attempted_at=now)
        waiters._write_json(marks_path, marks)
        try:
            outcome = attempt(cid, incident, live, codex)
        except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
            outcome = f"Recovery failed ({type(error).__name__})"
        if kind == "wait_ready":
            outcome = note_wake(mark, outcome, now)
        incident["outcome"] = mark["outcome"] = outcome
        if outcome == "ok":
            if meter:
                meter.today["pushed"] = meter.today.get("pushed", 0) + 1
            if kind == "wait_ready":
                path = directory / "waiter_wakes.json"
                wakes = handoff._load(path)
                for item in incident["waiters"]:
                    wakes[f"{item.key} {item.since:.6f}"] = lifecycle._utc(now)
                waiters._write_json(path, wakes)
        waiters._write_json(marks_path, marks)
    waiters._write_json(alerts_path, {key: entry for key, entry in alerts.items()
                                    if now - entry["updated_at"] <= observe.RECENT + 7 * 86400})
    # Retain recent resolved incidents so brief disappearance cannot reset an alert.
    waiters._write_json(marks_path, {key: mark for key, mark in marks.items()
                                   if now - (mark.get("scope_step") or now) <= 7 * 86400})


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--no-notify", action="store_true")
    args = parser.parse_args()
    directory = lifecycle.state_dir()
    directory.mkdir(parents=True, exist_ok=True)
    with (directory / "watchdog.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return 0
        with (directory / "waiter-delivery.lock").open("a") as wake_lock:
            try:
                fcntl.flock(wake_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return 0
            report = cycle(directory, time.time(), dry_run=args.dry_run, notify=not args.no_notify)
        print(json.dumps(report, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
