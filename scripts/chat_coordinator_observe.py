"""Deterministic observations consumed by the existing recovery watchdog."""

import re
from pathlib import Path

import agent_question
import chat_coordinator_model as model
import chat_coordinator_state as state
import claude_idle_chats as lifecycle
import codex_chats

QUEUE_AGE = 45 * 60
DELIVERY_AGE = 10 * 60
READY_GRACE = 4 * 60
FINISH_GRACE = 5 * 60
RECENT = 48 * 3600
OWNER_DECISION = re.compile(r"(?:^|\n)\s*(?:I(?:'m| am) )?(?:waiting (?:on|for)|paused for) "
                            r"(?:Marco|your (?:answer|decision|approval)|the owner)\b", re.I)
FINISHED = re.compile(r"\b(?:deployed to dev|live on dev|no unfinished work|task (?:is |was )?(?:done|complete)|"
                      r"nothing left to do|already deployed)\b", re.I)
# A turn that ends by announcing its next step ("Now queuing the build.") with no waiter is not a
# gray case: it is woken with the fixed prompt, no model call (owner, 29 Nov).
INTENT = re.compile(r"(?:^|\n)[ *_]*(?:(?:now|next|then)\b[ ,:]|(?:I'll|I will|let me|going to) (?:now )?\w+)[^\n]*$"
                    r"|[:…]\s*$|\.\.\.\s*$", re.I)
UNFINISHED = re.compile(r"\b(?:still waiting|still pending|remains blocked|not (?:yet )?deployed|"
                        r"will (?:continue|resume)|waiting on|needs approval)\b", re.I)


def transcript(cid: str, live: dict, records: dict) -> list[dict]:
    record = records.get(cid) or {}
    chat = live.get(cid)
    path = codex_chats.rollout_path(record.get("thread_id") or "") if record else None
    if path is None:
        path = Path(chat.transcript) if chat and chat.transcript else next(
            (Path.home() / ".claude" / "projects").glob(f"*/{cid}.jsonl"), None)
    return lifecycle._tail_records(path) if path else []


def evidence(rows: list[dict]) -> tuple[str, str, list[str], str]:
    assistant = owner = boundary = ""
    tools = []
    for row in rows:
        kind, payload = row.get("type"), row.get("payload") or {}
        if kind == "event_msg":
            event = payload.get("type")
            if event in ("task_complete", "turn_aborted", "task_started", "user_message"):
                boundary = event
            if event == "agent_message" and payload.get("message"):
                assistant = str(payload["message"])
            if event == "task_complete" and payload.get("last_agent_message"):
                assistant = str(payload["last_agent_message"])
            if event == "user_message" and "owner's authenticated dev connector" in str(payload.get("message") or ""):
                owner = str(payload["message"]).partition("]\n")[2] or str(payload["message"])
        elif kind == "response_item":
            event = payload.get("type")
            if event in ("function_call", "custom_tool_call", "local_shell_call"):
                tools.append(str(payload.get("name") or event))
            elif event in ("function_call_output", "custom_tool_call_output"):
                tools.append("tool result")
            elif event == "message" and payload.get("role") == "assistant":
                text = lifecycle._text({"content": [
                    {"type": "text", "text": part.get("text", "")}
                    for part in payload.get("content", []) if isinstance(part, dict)
                ]})
                if text:
                    assistant = text
        elif kind == "assistant":
            text = lifecycle._text(row)
            if text:
                assistant, boundary = text, "assistant"
            content = (row.get("message") or {}).get("content")
            for block in content if isinstance(content, list) else []:
                if isinstance(block, dict) and block.get("type") == "tool_use":
                    tools.append(str(block.get("name") or "tool"))
                    boundary = "tool"
        elif kind == "user" and not row.get("isMeta"):
            text = lifecycle._text(row)
            if text:
                boundary = "user_message"
                if "owner's authenticated dev connector" in text:
                    owner = text.partition("]\n")[2] or text
    return assistant, owner, tools[-4:], boundary


def last_human_message(rows: list[dict]) -> tuple[float, str]:
    """Get the latest human message, ignoring prompts from recovery or the lifecycle."""
    from chat_coordinator_checks import AUTOMATED

    for row in reversed(rows):
        if row.get("type") == "user" and not row.get("isMeta") and not row.get("isCompactSummary"):
            text = lifecycle._text(row)
        elif row.get("type") == "event_msg" and (row.get("payload") or {}).get("type") == "user_message":
            text = str(row["payload"].get("message") or "")
        else:
            continue
        if text and not AUTOMATED.match(text):
            return lifecycle._iso(row.get("timestamp")), text
    return 0, ""



def next_chats(directory: Path, records: dict, sessions: dict, requests: dict) -> tuple[dict, set]:
    handed = state.read(directory / "handed_off.json")
    successors = {}
    for cid, row in handed.items():
        match = state.START_ID.search(str(row.get("successor") or ""))
        if match:
            successors[cid] = match[1]
    for item in sessions.values():
        source, target = item.get("archived_agent_task_id"), item.get("agent_task_id")
        if source and target and source != target:
            successors.setdefault(source, target)
    ids = set(handed) | set(records) | {row["chat_id"] for row in requests.values() if row.get("chat_id")}
    prefixes = {}
    for cid in ids:
        prefixes.setdefault(cid[:8], []).append(cid)
    for cid, row in records.items():
        match = re.search(r" · continuation ([0-9a-f]{8})$", row.get("title") or "")
        if match and len(prefixes.get(match[1], [])) == 1 and prefixes[match[1]][0] != cid:
            successors.setdefault(prefixes[match[1]][0], cid)
    return successors, set(handed) | set(successors)


def chain(cid: str, successors: dict) -> list[str]:
    result = [cid]
    while cid in successors and successors[cid] not in result:
        cid = successors[cid]
        result.append(cid)
    return result


def queued_cases(directory: Path, now: float, dispatch_path: Path, broker_path: Path) -> dict:
    """Keep queue ownership with the dispatcher/broker; tell the owner about aged due starts."""
    cases = {}
    with_dispatch = [(path.name, state.read(path), "queued_at") for path in dispatch_path.glob("*.json")]
    build = [(str(row.get("id") or row["queued"]), row, "queued") for row in state.read(broker_path, [])
             if row.get("verb") == "start_chat"]
    slots = [(row["id"], row, "queued_at") for row in state.read(broker_path.with_name("chat-queue.json"), [])
             if row.get("id") and row.get("state") == "queued"
             and not str(row.get("why", "")).startswith("Waiting for provider usage:")]
    scheduled = [(key, row, "since") for key, row in state.read(directory / "registered.json").items()
                 if row.get("fired_at") and ((row.get("start") or {}).get("verb") == "start_chat"
                                              or (row.get("start") and row.get("failed")))]
    for source, rows in (("dispatch", with_dispatch), ("build", build), ("slot", slots), ("scheduled", scheduled)):
        for key, row, field in rows:
            entered = row.get(field)
            entered = lifecycle._iso(entered) if isinstance(entered, str) else entered
            due = max(entered or now, row.get("release") or 0, row.get("at") or 0, row.get("explicit_at") or 0)
            failed = source == "scheduled" and row.get("failed")
            if not failed and now - due < QUEUE_AGE:
                continue
            args = row.get("args") or (row.get("start") or {}).get("args") or row
            cases[f"{source}:{key}"] = {"kind": "queued_start", "since": due, "failed": bool(failed),
                                         "target_chat": args.get("chat") or "", "attempts": row.get("attempts", 0),
                                         "title": args.get("title") or "A work chat",
                                         "task": args.get("task") or (row.get("start") or {}).get("task") or "",
                                         "work": agent_question.push_line(args.get("prompt") or args.get("message") or ""),
                                         "queue_id": key}
    return cases


def wait_state(items: list, marks: dict, now: float) -> tuple[bool, list, list]:
    pending = [item for item in items if f"{item.key} {item.since:.6f}" not in marks]
    real = any(not item.ready and now < item.timeout_at for item in pending)
    ready = [item for item in pending if item.ready and now - (item.ready_at or item.since) >= READY_GRACE]
    expired = [item for item in pending if not item.ready and now >= item.timeout_at]
    return real, ready, expired


def delivered_pushes(root: Path, now: float) -> tuple[dict, set, dict]:
    """Distinguish a queued done notification from one Discord actually accepted."""
    pushes = {}
    done = {}
    for row in lifecycle._tail_records(root / agent_question.PUSH_LOG):
        cid, stamp = row.get("chat_id"), row.get("ts", 0)
        if cid and isinstance(stamp, (int, float)) and stamp >= now - RECENT:
            summary = {"at": stamp, "kind": row.get("kind"), "state": "sent"}
            pushes[cid] = summary
            if row.get("kind") == "done":
                done[cid] = stamp
    pending = set()
    for row in agent_question._queue_lines(root):
        if row.get("kind") == "done" and (cid := row.get("chat_id")):
            pending.add(cid)
            if row.get("queued_at", 0) >= (pushes.get(cid) or {}).get("at", 0):
                pushes[cid] = {"at": row.get("queued_at"), "kind": "done", "state": "queued"}
    return pushes, pending, done


def case_context(incident: dict, rows: list[dict], request: dict, attempts: int) -> dict:
    reply, owner, tools, boundary = evidence(rows)
    return model.context(reply, owner or request.get("asked", ""), tools,
                         {"kind": incident["kind"], "boundary": boundary, "attempts": attempts})


def observations(directory: Path, now: float, live: dict, codex: dict, tasks: list,
                 waits: dict, requests: dict, records: dict, sessions: dict, step_for, protected: set,
                 root: Path, *, parked: set | None = None, registry: dict | None = None) -> tuple[dict, dict, dict, set]:
    successors, moved = next_chats(directory, records, sessions, requests)
    native_ids = {row["thread_id"]: cid for cid, row in records.items() if row.get("thread_id")}
    task_rows = {native_ids.get(cid, cid): row for row in tasks
                 if (cid := (row.get("external_chat") or {}).get("id"))}
    for item in sessions.values():
        if (cid := item.get("agent_task_id")) and cid not in task_rows:
            task_rows[cid] = {"title": item.get("task"), "status": (item.get("worktree") or {}).get("status")}
    latest = {}
    for request in sorted(requests.values(), key=lambda item: item["requested_at"]):
        if state.CHAT_ID.fullmatch(request.get("chat_id") or "") and request["state"] != "failed":
            latest[request["chat_id"]] = request
    marks = state.read(directory / "waiter_wakes.json")
    pushes, pending_pushes, done_pushes = delivered_pushes(root, now)
    response, cases, transcripts = {}, {}, {}
    registry = registry or {}
    parked = parked or set()
    for cid in (set(live) | set(codex) | set(waits) | set(task_rows) | set(latest) | parked) - {None, ""}:
        if not state.CHAT_ID.fullmatch(cid):
            continue
        chat, record = live.get(cid), records.get(cid, {})
        linked, request = task_rows.get(cid, {}), latest.get(cid, {})
        title = (chat.title if chat else "") or record.get("title") or request.get("title") or (
            registry.get(cid) or {}).get("title")
        row = {"chat_id": cid, "continuation_chain": chain(cid, successors),
               "task": linked.get("short_id") or linked.get("task_id") or request.get("task", ""),
               "title": title, "task_title": linked.get("title"), "asked": request.get("asked", ""), "requested_at": request.get("requested_at"),
               "last_step_at": None, "last_push": pushes.get(cid), "state": "closed",
               "expected_next_signal": None}
        response[cid] = row
        if cid in moved:
            row.update(state="continued", expected_next_signal="successor progress")
            continue
        rows = transcript(cid, live, records)
        step, prompt, _ = step_for(rows)
        assistant, owner, _, boundary = evidence(rows)
        last = max(step, prompt, request.get("requested_at") or 0)
        row["work"] = agent_question.push_line(
            assistant or owner or last_human_message(rows)[1] or row["asked"] or linked.get("title"))
        stopped = (registry.get(cid) or {}).get("state")
        if cid in parked or (chat and getattr(chat, "pushed_done", "") == "parked"):
            row.update(state="parked", expected_next_signal="Marco resumes the chat")
            continue
        real_wait, ready, expired = wait_state(waits.get(cid, []), marks, now)
        marker = lifecycle.pushed(cid, prompt)
        real_wait = (real_wait or cid in protected or marker.get("kind") == "❓"
                     or (boundary in {"assistant", "task_complete"} and (lifecycle.ends_with_question(assistant) or OWNER_DECISION.search(assistant))))
        if lifecycle.pushed_done(marker) == "parked":
            row.update(state="parked", expected_next_signal="registered resume or Marco's message")
            continue
        if real_wait:
            protected.add(cid)
        row.update(last_step_at=step or None, asked=row["asked"] or state.short(owner))
        if real_wait:
            row.update(state="waiting", expected_next_signal="owner decision or registered wait")
        elif ready:
            row.update(state="waiting", expected_next_signal="delivery of completed wait")
            cases[cid] = {"kind": "wait_ready", "since": max(item.ready_at or item.since for item in ready),
                          "title": title, "reason": "a completed wait was not delivered", "waiters": ready}
        elif expired:
            row.update(state="stalled", expected_next_signal="wait recovery")
            cases[cid] = {"kind": "wait_expired", "since": max(item.timeout_at for item in expired),
                          "title": title, "reason": "a registered wait passed its deadline", "waiters": expired}
        elif stopped in {"archived", "done"} and cid not in live and cid not in codex:
            row.update(state=stopped)
        elif done_pushes.get(cid, 0) > prompt or cid in pending_pushes:
            row.update(state="done", expected_next_signal="queued Discord delivery" if cid in pending_pushes else None)
        elif last and now - last <= RECENT and (linked or request):
            final = boundary in {"assistant", "task_complete"}
            completed = (linked.get("status") in {"done", "merged", "integrated"} or
                         (FINISHED.search(assistant) and not UNFINISHED.search(assistant)) or
                         lifecycle.pushed_done(marker) == "done")
            if final and completed and now - last >= FINISH_GRACE:
                row.update(state="done" if linked.get("status") == "done" or lifecycle.pushed_done(marker) == "done"
                           else "completion reported", expected_next_signal=None)
                cases[cid] = {"kind": "missing_push", "since": last, "title": title,
                              "reason": "finished work has no confirmed done push"}
            elif (final or boundary in {"task_started", "user_message", "turn_aborted", "tool"}) and (
                    now - last >= lifecycle.STALLED_MINUTES * 60 and linked.get("status") not in {"done", "cancelled", "blocked"}):
                row.update(state="stopped" if stopped == "stopped" else "stalled", expected_next_signal="next chat step")
                cases[cid] = {"kind": "inactive_work", "since": last, "title": title,
                              "reason": "the last turn did not leave a work result",
                              "intent": bool(final and INTENT.search(assistant.strip()[-300:]))}
        if row["state"] == "closed" and stopped == "stopped" and cid not in live and cid not in codex:
            row.update(state="stopped")
        if row["state"] == "closed" and (cid in live or cid in codex):
            working = boundary in {"task_started", "user_message", "tool"}
            row.update(state="running" if working else "idle",
                       expected_next_signal="next chat step" if working else None)
        if cid in cases:
            transcripts[cid] = rows
    return response, cases, transcripts, moved
