# contract-test-file: tooling
"""Chat coordinator checks: dialogs, safety-guard locks, unanswered questions, finished loops.

Fixtures are synthetic reductions of the real cases of 28-29 Nov 2026 (a question dialog left
for 19 h, a guard lock that blocked every command for an hour, a high-priority ❓ unanswered for
13 h, finished chats woken every 3 minutes)."""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import chat_coordinator_checks as checks
import chat_recovery_watchdog as watchdog
import claude_chat_continue
import claude_idle_chats as lifecycle

NOW = 1_799_200_000.0
CHAT = "a0533bd1-70ce-4f30-bf68-51b9781c1219"
GUARD_TEXT = "PreToolUse:Bash hook error: MAC_NO_DELETE_STOP: End this task immediately. Do not try another command."
DIALOG = """ ☐ Live accounts

│ To verify the fixes live I need two throwaway
│ accounts on the staging site (example.org).
│ May I create them?

❯ 1. Yes, create 2 smoke accounts (Recommended)
     Sign up 2 accounts on staging.
  2. No live accounts
  3. Type something.
────────────────────────────────────────────────
  4. Chat about this

Enter to select · ↑/↓ to navigate · Esc to
cancel
"""
COMPOSER = """● Deployed to dev.

────────────────────────────────────────────────
❯
────────────────────────────────────────────────
  ⏵⏵ auto mode on
"""


def stamp(offset: float) -> str:
    return lifecycle._utc(NOW + offset)


def write(path: Path, rows: list[dict]) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")
    return path


def user(text: str, at: float) -> dict:
    return {"type": "user", "timestamp": stamp(at), "message": {"role": "user", "content": text}}


def result(text: str, at: float) -> dict:
    return {"type": "user", "timestamp": stamp(at),
            "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t", "content": text}]}}


def reply(text: str, at: float) -> dict:
    return {"type": "assistant", "timestamp": stamp(at),
            "message": {"role": "assistant", "stop_reason": "end_turn", "content": [{"type": "text", "text": text}]}}


def chat(**fields) -> lifecycle.Chat:
    base = {"pid": 1, "session_id": CHAT, "name": "Fix settings", "status": "idle", "kind": "pane",
            "last_activity": NOW - 3600, "title": "Fix settings", "pane_id": "3"}
    return lifecycle.Chat(**{**base, **fields})


def collect(live, tasks=(), pushes=(), screen="", home=None, waits=None):
    return checks.collect(live, NOW, list(tasks), list(pushes), waits=waits or {}, lifecycle=lifecycle,
                          screen=lambda _: screen, continue_prompt=claude_chat_continue.CONTINUE_PROMPT,
                          claude_home=home or Path("/nonexistent"))


def test_dialog_screens_refuse_typed_prompts_and_composer_accepts():
    assert checks.screen_blocker(DIALOG) == "dialog"
    assert not lifecycle.accepts_chat_prompt(DIALOG)  # its "❯ 1. Yes" line once passed as the composer
    assert checks.screen_blocker(COMPOSER) == ""
    assert lifecycle.accepts_chat_prompt(COMPOSER)
    assert checks.dialog_question(DIALOG) == "May I create them?"


def test_dialog_without_question_push_alerts_once_with_question_and_link(tmp_path):
    (tmp_path / "sessions").mkdir()
    (tmp_path / "sessions" / "1.json").write_text(json.dumps({"sessionId": CHAT, "bridgeSessionId": "session_abc"}))
    waiting = chat(status="waiting", waiting_for="input needed", last_activity=NOW - 19 * 3600, pushed_done="done")
    case = collect({CHAT: waiting}, screen=DIALOG, home=tmp_path)[CHAT]
    assert case["kind"] == "dialog_open" and case["alert_only"]
    text = checks.alert(case, NOW, "Fix settings")
    assert "May I create them?" in text and "https://claude.ai/code/session_abc" in text and "19 h" in text
    assert collect({CHAT: chat(status="waiting", last_activity=NOW - 120)}, screen=DIALOG) == {}
    asked = chat(status="waiting", last_activity=NOW - 3600, pushed_question="May I create them?")
    assert collect({CHAT: asked}, screen=DIALOG) == {}  # a ❓ push is out: stale_question owns it


def test_guard_stop_is_found_from_its_first_stop_and_cleared_by_a_tool_that_ran(tmp_path):
    path = write(tmp_path / "t.jsonl", [result("ok", -4000), result(GUARD_TEXT, -3600), user("Continue!", -600),
                                         result(GUARD_TEXT, -500), reply("I'm still locked.", -490)])
    assert checks.guard_stop(path, lifecycle._iso) == ("MAC_NO_DELETE_STOP", NOW - 3600)
    write(path, [result("'MAC_NO_DELETE_STOP: quoted in a source file'", -100)])  # reading the guard's source
    assert checks.guard_stop(path, lifecycle._iso) == ("", 0.0)
    write(path, [result(GUARD_TEXT, -300), result("2 files changed", -100)])
    assert checks.guard_stop(path, lifecycle._iso) == ("", 0.0)


def test_guard_locked_chat_alerts_and_is_never_woken_by_the_lifecycle(tmp_path):
    path = write(tmp_path / "t.jsonl", [result(GUARD_TEXT, -3600), reply("Blocked; I can't send a push.", -3590)])
    locked = chat(transcript=str(path), last_activity=NOW - 3590)
    case = collect({CHAT: locked})[CHAT]
    assert case["kind"] == "guard_stop" and case["scope_step"] == NOW - 3600
    assert "Mac no-delete" in checks.alert(case, NOW, "Fix settings")
    decision = lifecycle.decide(locked, NOW, {**lifecycle.load_config(), "idle_stop_minutes": 3}, "")
    assert decision.action == "keep" and "safety guard" in decision.reason


def test_unanswered_question_on_high_priority_task_alerts_until_marco_answers(tmp_path):
    ask = {"ts": NOW - 3 * 3600, "source": "agent_question", "kind": "ask", "chat_id": CHAT,
           "title": "Remote access demo", "asks": "Keep debugging?"}
    task = {"task_id": "t1", "title": "Remote access demo", "priority_level": "high", "status": "in_progress",
            "external_chat": {"provider": "claude", "id": CHAT}}
    path = write(tmp_path / "projects" / "x" / f"{CHAT}.jsonl", [
        user("<task-notification>\n<task-id>b1</task-id>", -3600),
        user(claude_chat_continue.CONTINUE_PROMPT, -1800),
        {"type": "user", "isCompactSummary": True, "timestamp": stamp(-900),
         "message": {"content": "This session is being continued from a previous conversation."}}])
    case = collect({}, [task], [ask], home=tmp_path)[CHAT]
    assert case["kind"] == "stale_question" and "Keep debugging?" in checks.alert(case, NOW, "Remote access demo")
    assert collect({}, [{**task, "priority_level": "medium"}], [ask], home=tmp_path) == {}
    assert collect({}, [task], [{**ask, "ts": NOW - 600}], home=tmp_path) == {}
    rows = path.read_text() + json.dumps(user("[From Marco (owner) via the connector] Yes, keep going", -60)) + "\n"
    path.write_text(rows)
    assert collect({}, [task], [ask], home=tmp_path) == {}


def test_long_transcripts_are_read_back_to_the_question(tmp_path, monkeypatch):
    monkeypatch.setattr(checks, "TAIL_BYTES", 400)
    filler = [result("x" * 300, -1000 + index) for index in range(20)]
    path = write(tmp_path / "t.jsonl", [user("[From Marco] Yes", -2000), *filler])
    assert checks.human_prompt_after(path, NOW - 2500, lifecycle._iso)
    assert not checks.human_prompt_after(path, NOW - 1500, lifecycle._iso)


def test_finished_chat_answering_continue_prompts_is_archived_not_woken(tmp_path):
    prompt = claude_chat_continue.CONTINUE_PROMPT
    path = write(tmp_path / "t.jsonl", [
        user("Answer the two image tests", -4000), reply("Both answered.", -3900),
        user(prompt, -700), reply("This chat is finished. Both image tests are answered.", -690),
        user(prompt, -400), reply("This session has no unfinished work.", -390)])
    case = collect({CHAT: chat(transcript=str(path), last_activity=NOW - 390)})[CHAT]
    assert case["kind"] == "finished_loop" and not case["alert_only"]
    watchdog_prompt = "The dev-host watchdog found unfinished work in this chat. Verify the current Task."
    write(path, [user(prompt, -700), reply("Both self-tests are finished.", -690),
                 user(watchdog_prompt, -400), reply("This session has no unfinished work.", -390)])
    assert checks.finished_replies(path, (prompt, watchdog_prompt)) == 2  # both automated prompts count
    assert checks.finished_replies(path, prompt) == 0
    write(path, [user(prompt, -700), reply("This chat is finished.", -690),
                 user(prompt, -400), reply("Not deployed yet; I will continue after the check.", -390)])
    assert collect({CHAT: chat(transcript=str(path), last_activity=NOW - 390)}) == {}
    write(path, [user(prompt, -700), reply("Finished.", -690), user(prompt, -400), reply("All done.", -390)])
    waits = {CHAT: ["ci"]}
    assert collect({CHAT: chat(transcript=str(path), last_activity=NOW - 390)}, waits=waits) == {}


def test_done_chat_still_holding_a_slot_alerts(monkeypatch):
    monkeypatch.setattr(lifecycle, "command_usage", lambda _: (0.75, 50))
    busy = chat(status="shell", pushed_done="done", children=["python build_index.py"],
                last_activity=NOW - 3600)
    case = collect({CHAT: busy})[CHAT]
    assert case["kind"] == "done_slot" and "running a shell command" in case["reason"]
    assert "/exit" in checks.alert(case, NOW, "Fix settings")
    assert collect({CHAT: chat(status="shell", pushed_done="done", last_activity=NOW - 60)}) == {}


def test_watchdog_alerts_coordinator_case_once_and_archives_finished_loop(tmp_path, monkeypatch):
    sent, exits = [], []
    monkeypatch.setattr(watchdog.chat_usage_watch, "send", lambda text, chats=None: sent.append(text) or True)
    monkeypatch.setattr(watchdog.agent_question, "record_push", lambda *args, **kwargs: None)
    monkeypatch.setattr(watchdog.lifecycle, "exit_cleanly", lambda target: exits.append(target.session_id) or True)
    monkeypatch.setattr(watchdog.lifecycle, "log_event", lambda *args: None)
    monkeypatch.setattr(watchdog.lifecycle, "state_dir", lambda: tmp_path)
    marks, path = {}, tmp_path / "marks.json"
    incident = {"kind": "dialog_open", "since": NOW - 3600, "scope_step": NOW - 3600, "alert_only": True,
                "title": "Fix settings", "where": "https://claude.ai/code/session_abc", "question": "May I?",
                "coordinator": True}
    for _ in range(3):
        watchdog.coordinate(CHAT, dict(incident), marks, path, NOW, {}, None, True)
    assert len(sent) == 1
    assert f"Fix settings ({CHAT[:8]}) is waiting on Marco" in sent[0]
    assert "Task unlinked" in sent[0] and "Answer it there" in sent[0]
    watchdog.coordinate(CHAT, {**incident, "since": NOW, "scope_step": NOW}, marks, path, NOW, {}, None, True)
    assert len(sent) == 2  # a new dialog is a new occurrence
    loop = {**incident, "kind": "finished_loop", "alert_only": False}
    for _ in range(2):
        watchdog.coordinate(CHAT, dict(loop), marks, path, NOW, {CHAT: chat()}, None, True)
    assert exits == [CHAT] and len(sent) == 2
