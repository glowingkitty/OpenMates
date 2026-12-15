"""Deterministic chat-coordinator checks for chats that need Marco, not a nudge.

The recovery watchdog (scripts/chat_recovery_watchdog.py) runs these every minute next to its
wait and stall observations. They cover the cases that cost hours in the week of 23-29 Nov 2026:

  dialog_open     a chat sits at a question dialog or permission prompt and sent no ❓ push
                  (3d0fd39f: a ✅ push, then a "may I create test accounts?" dialog for 19 h);
  guard_stop      a safety guard locked the chat, so it cannot even send a push
                  (d6c48628: MAC_NO_DELETE_STOP at 15:09, silent until Marco looked at 16:11);
  stale_question  a ❓ push on an urgent or high priority Task unanswered for hours;
  done_slot       a chat that reported done still holds an admission slot;
  finished_loop   a finished chat that answers each lifecycle continue prompt with "finished"
                  (1bdec046, 3b175396: woken every 3 minutes for hours).

Turns that end mid-intent ("Now queuing ...") without a waiter are woken by the lifecycle's
continue rule (scripts/claude_chat_continue.py); the watchdog escalates when that does not help.

None of these types into a chat that shows a dialog or a safety stop: dialog, guard and question
cases only alert Marco, once per occurrence. Only finished_loop acts, by archiving the chat
through the lifecycle's own clean exit, and only when the chat's composer is free.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

import agent_question

DIALOG_AGE = 10 * 60
GUARD_AGE = 3 * 60
QUESTION_AGE = 2 * 3600
QUESTION_WINDOW = 24 * 3600
DONE_SLOT_AGE = 45 * 60
FINISHED_LOOP_REPLIES = 2
TOP_PRIORITY = {"urgent", "high"}
TAIL_BYTES = 2_000_000

# Claude Code dialogs: AskUserQuestion, permission prompts, edit confirmations.
DIALOG_MARKS = ("enter to select", "esc to cancel", "do you want to proceed", "do you want to make this edit",
                "do you want to create", "chat about this", "enter to confirm")
OPTION_LINE = re.compile(r"^\s*❯\s*\d+\.\s")
# A guard's stop line as a hook error or command output (not a quoted source line).
GUARD = re.compile(r"(?:^|\n|error: )([A-Z][A-Z0-9_]*_STOP): ")
GUARD_ACTION = {
    "MAC_NO_DELETE_STOP": ("It cannot run any command, and nothing typed in that chat unlocks it. "
                           "Run any Mac deletion it lists yourself, then hand its Task to a new chat."),
}
GUARD_NAMES = {"MAC_NO_DELETE_STOP": "Mac no-delete"}
GUARD_DEFAULT = "Open the chat, read the guard's message and decide how it may continue."
FINISHED = re.compile(r"\b(?:this (?:chat|session|task) (?:is|has) (?:finished|done|complete|no unfinished work)|"
                      r"no unfinished work|nothing (?:is )?left to do|(?:is|are) (?:all )?(?:finished|done|complete)|"
                      r"deployed to dev|already done)\b", re.I)
UNFINISHED = re.compile(r"\b(?:still (?:waiting|pending|running|open)|remains? (?:blocked|open)|not (?:yet )?"
                        r"(?:deployed|done|finished)|will (?:continue|resume)|next step|waiting (?:on|for))\b", re.I)
# User-role records that are not a person writing: notifications, nudges, peer messages.
AUTOMATED = re.compile(r"^\s*(?:<task-notification>|<agent-message|<cross-session-message|\(Chat lifecycle\)|"
                       r"\[chat lifecycle\]|The dev-host watchdog|Continue your work\.|Another Claude session|"
                       r"<system-reminder>|<local-command|<command-name>|Caveat:|This session is being continued from a previous)", re.I)


def screen_blocker(screen: str) -> str:
    """'dialog' when the pane shows a question, permission or confirmation dialog, else ''."""
    lines = screen.splitlines()[-40:]
    tail = "\n".join(lines).casefold()
    if any(mark in tail for mark in DIALOG_MARKS) or any(OPTION_LINE.match(line) for line in lines):
        return "dialog"
    return ""


def dialog_question(screen: str) -> str:
    """The question the dialog asks, from the text above its first option (bounded, plain)."""
    lines = screen.splitlines()[-60:]
    first = next((index for index, line in enumerate(lines) if OPTION_LINE.match(line)), len(lines))
    words = " ".join(line.strip(" │|☐☒✔") for line in lines[:first]).split()
    text = " ".join(words)
    asked = [part.strip() for part in re.findall(r"[^.?!]*\?", text)]
    return (asked[-1] if asked else text[-160:]).strip()[:200]


def _parse(lines: list[bytes]) -> list[dict]:
    rows = []
    for line in lines:
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if isinstance(row, dict):
            rows.append(row)
    return rows


def _records(path: str | Path) -> list[dict]:
    """The records in the transcript's last TAIL_BYTES."""
    try:
        with open(path, "rb") as handle:
            start = max(0, handle.seek(0, 2) - TAIL_BYTES)
            handle.seek(start)
            return _parse(handle.read().splitlines()[1 if start else 0:])  # a cut first line is dropped
    except OSError:
        return []


def _records_since(path: str | Path, since: float, iso) -> list[dict]:
    """The records written after `since`, read backward in TAIL_BYTES chunks (long chats pass 20 MB)."""
    try:
        with open(path, "rb") as handle:
            end = handle.seek(0, 2)
            start, data = end, b""
            while start > 0:
                start = max(0, start - TAIL_BYTES)
                handle.seek(start)
                data = handle.read(end - start)
                lines = data.splitlines()[1 if start else 0:]
                stamps = [iso(row.get("timestamp")) for row in _parse(lines[:50]) if row.get("timestamp")]
                if stamps and min(stamps) <= since:
                    break
    except OSError:
        return []
    return [row for row in _parse(data.splitlines()[1 if start else 0:]) if iso(row.get("timestamp")) > since]


def _content(row: dict) -> list:
    content = (row.get("message") or {}).get("content")
    return content if isinstance(content, list) else [{"type": "text", "text": content}] if isinstance(content, str) else []


def _result_text(block: dict) -> str:
    content = block.get("content")
    if isinstance(content, list):
        return "\n".join(str(part.get("text", "")) for part in content if isinstance(part, dict))
    return str(content or "")


def guard_stop(transcript: str | Path, iso) -> tuple[str, float]:
    """(guard, since) when a guard's stop answered the chat's latest tool calls, else ('', 0).

    `since` is the first stop of the current run of stops, so Marco's replies in between do not
    make it a new occurrence; a tool call that ran ends the run."""
    last, since = "", 0.0
    for row in _records(transcript) if transcript else []:
        if row.get("type") != "user":
            continue
        for block in _content(row):
            if isinstance(block, dict) and block.get("type") == "tool_result":
                match = GUARD.search(_result_text(block))
                if not match:
                    last, since = "", 0.0
                elif match[1] != last:
                    last, since = match[1], iso(row.get("timestamp"))
    return last, since


def human_prompt_after(transcript: str | Path, since: float, iso) -> bool:
    """Whether a person (Marco, typed or via the connector) wrote in the chat after `since`."""
    for row in _records_since(transcript, since, iso) if transcript else []:
        if row.get("type") != "user" or row.get("isMeta") or row.get("isCompactSummary"):
            continue
        text = " ".join(str(block.get("text", "")) for block in _content(row)
                        if isinstance(block, dict) and block.get("type") == "text").strip()
        if text and not AUTOMATED.match(text):
            return True
    return False


def finished_replies(transcript: str | Path, continue_prompt: str | tuple[str, ...]) -> int:
    """How many of the latest automated continue prompts (lifecycle or watchdog) in a row were
    answered with 'finished'."""
    prefixes = tuple(text[:40] for text in ((continue_prompt,) if isinstance(continue_prompt, str) else continue_prompt))
    turns: list[tuple[str, str]] = []  # (prompt, final reply text)
    for row in _records(transcript) if transcript else []:
        text = " ".join(str(block.get("text", "")) for block in _content(row)
                        if isinstance(block, dict) and block.get("type") == "text").strip()
        if row.get("type") == "user" and not row.get("isMeta") and text:
            turns.append((text, ""))
        elif row.get("type") == "assistant" and text and turns:
            turns[-1] = (turns[-1][0], text)
    count = 0
    for prompt, reply in reversed(turns):
        if not prompt.startswith(prefixes) or not reply:
            break
        if not FINISHED.search(reply) or UNFINISHED.search(reply):
            break
        count += 1
    return count


def guard_action(guard: str) -> str:
    return GUARD_ACTION.get(guard, GUARD_DEFAULT)


def where(chat_id: str, bridge: str) -> str:
    """Where Marco answers: the chat's remote-control link when it has one."""
    return f"https://claude.ai/code/{bridge}" if bridge.startswith("session_") else f"chat {chat_id[:8]} on the dev host"


def bridge_ids(claude_home: Path) -> dict[str, str]:
    """chat id -> remote-control session id, from Claude Code's live session records."""
    found = {}
    for path in (claude_home / "sessions").glob("*.json"):
        try:
            record = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if isinstance(record, dict) and record.get("sessionId") and record.get("bridgeSessionId"):
            found[str(record["sessionId"])] = str(record["bridgeSessionId"])
    return found


def priorities(tasks: list[dict]) -> dict[str, dict]:
    """chat id -> its open urgent/high Task (most urgent first)."""
    rank = {"urgent": 0, "high": 1}
    linked: dict[str, dict] = {}
    for task in tasks:
        level = str(task.get("priority_level") or "").lower()
        chat = (task.get("external_chat") or {}).get("id")
        if not chat or level not in TOP_PRIORITY or task.get("status") in {"done", "cancelled"}:
            continue
        if chat not in linked or rank[level] < rank[str(linked[chat].get("priority_level")).lower()]:
            linked[chat] = task
    return linked


def latest_questions(push_rows: list[dict], now: float) -> dict[str, dict]:
    """chat id -> its latest push when that push is a ❓ from the last day."""
    latest: dict[str, dict] = {}
    for row in push_rows:
        cid, stamp = row.get("chat_id"), row.get("ts")
        if cid and isinstance(stamp, (int, float)) and row.get("source") in {"agent_question", "agent_question_queue"}:
            if stamp >= (latest.get(cid) or {}).get("ts", 0):
                latest[cid] = row
    return {cid: row for cid, row in latest.items()
            if row.get("kind") == "ask" and now - row["ts"] <= QUESTION_WINDOW}


def age_text(seconds: float) -> str:
    minutes = max(1, int(seconds // 60))
    return f"{minutes} min" if minutes < 90 else f"{minutes / 60:.1f} h".replace(".0 h", " h")


def collect(live: dict, now: float, tasks: list[dict], push_rows: list[dict], *, waits: dict, lifecycle, screen,
            continue_prompt: str | tuple[str, ...], claude_home: Path) -> dict[str, dict]:
    """Coordinator incidents by chat id (see the module doc); `screen(chat)` dumps a pane ('' if none)."""
    bridges = bridge_ids(claude_home)
    config = lifecycle.load_config()
    cases: dict[str, dict] = {}

    def case(cid: str, kind: str, since: float, **fields) -> None:
        chat = live.get(cid)
        cases[cid] = {"kind": kind, "since": since, "scope_step": since, "alert_only": kind != "finished_loop",
                      "alertable": True, "title": (chat.title or chat.name) if chat else fields.pop("title", ""),
                      "where": where(cid, bridges.get(cid, "")), "coordinator": True, **fields}

    for cid, chat in live.items():
        idle = now - chat.last_activity
        if chat.transcript and chat.status in {"idle", "waiting"} and idle >= GUARD_AGE:
            guard, since = guard_stop(chat.transcript, lifecycle._iso)
            if guard:
                case(cid, "guard_stop", since or chat.last_activity, guard=guard, reason=f"locked by {guard}")
                continue
        if chat.status == "waiting" and idle >= DIALOG_AGE and not chat.pushed_question:
            shown = screen(chat)
            if lifecycle.SETUP_OFFER in shown:
                continue  # the lifecycle closes Claude Code's own setup offer itself
            question = dialog_question(shown) if screen_blocker(shown) else ""
            case(cid, "dialog_open", chat.last_activity, question=question or chat.waiting_for or "a dialog",
                 reason="a question dialog with no push")
            continue
        if chat.pushed_done == "done":
            holding = lifecycle.slot_reason(chat, now, config)
            if holding and not holding.startswith("active ") and idle >= DONE_SLOT_AGE:
                case(cid, "done_slot", chat.last_activity, reason=holding)
                continue
        if (chat.status == "idle" and chat.kind == "pane" and not chat.pushed_question and not waits.get(cid)
                and not chat.agents and chat.transcript
                and finished_replies(chat.transcript, continue_prompt) >= FINISHED_LOOP_REPLIES):
            case(cid, "finished_loop", chat.last_activity, reason="finished, but woken again and again")

    top = priorities(tasks)
    for cid, row in latest_questions(push_rows, now).items():
        task = top.get(cid)
        if not task or cid in cases or now - row["ts"] < QUESTION_AGE:
            continue
        transcripts = list((claude_home / "projects").glob(f"*/{cid}.jsonl"))
        if not transcripts or any(human_prompt_after(path, row["ts"], lifecycle._iso) for path in transcripts):
            continue
        case(cid, "stale_question", row["ts"], title=row.get("title") or task.get("title") or "",
             question=str(row.get("asks") or "")[:200], priority=str(task.get("priority_level")),
             task=task.get("task_id", ""), task_title=task.get("title") or "", reason="an unanswered question")
    return cases


def alert(incident: dict, now: float, title: str) -> str:
    """One plain Discord line for Marco: what happened, what he must do, where."""
    kind, where_to = incident["kind"], incident["where"]
    waited = age_text(now - incident["since"])
    question = agent_question.push_line(incident.get("question", ""))
    if kind == "dialog_open":
        return (f"{title} is waiting on Marco at a chat dialog ({waited}): "
                f"\"{question}\" Answer it there: {where_to}")
    if kind == "guard_stop":
        guard = GUARD_NAMES.get(incident["guard"]) or incident["guard"].removesuffix("_STOP").replace("_", " ").lower()
        return f"{title} is locked by the {guard} safety guard ({waited}). {guard_action(incident['guard'])} Chat: {where_to}"
    if kind == "stale_question":
        return (f"{title} is waiting on Marco ({incident['priority']} priority, {waited}): "
                f"\"{question}\" Answer in its chat: {where_to}")
    if kind == "done_slot":
        return (f"{title} reported done but still holds a chat slot ({agent_question.push_line(incident['reason'])}). "
                f"If it is finished, type /exit in it: {where_to}")
    return f"{title} could not be archived after finishing. Type /exit in it: {where_to}"
