# contract-test-file: tooling
"""Persistent recovery and notification decisions across watchdog passes."""

import json
import sys

import pytest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import chat_recovery_watchdog as watchdog  # noqa: E402

CHAT = "a0533bd1-70ce-4f30-bf68-51b9781c1219"
NEXT_CHAT = "a6643bd1-70ce-4f30-bf68-51b9781c1219"
TASK = "29897543-0d79-447f-b810-82cbd0531ed4"


def task(title, chat=CHAT):
    return {"task_id": TASK, "title": title, "status": "in_progress", "short_id": "TASK-99",
            "external_chat": {"provider": "claude", "id": chat}}


@pytest.fixture(autouse=True)
def local_state(tmp_path, monkeypatch):
    monkeypatch.setattr(watchdog.agent_question, "record_push", lambda *a, **k: None)
    monkeypatch.setattr(watchdog.coordinator_state, "directory", lambda: tmp_path / "private")
    monkeypatch.setattr(watchdog.coordinator_model, "classify", lambda *_: ("", 0, 0.0))
    monkeypatch.setattr(watchdog.lifecycle, "canonical_root", lambda *args: tmp_path)
    monkeypatch.setattr(watchdog.waiters, "collect", lambda *args, **kwargs: {})
    monkeypatch.setattr(watchdog.claude_dispatch, "PENDING_DIR", tmp_path / "launches")
    monkeypatch.setattr(watchdog.observe, "delivered_pushes", lambda *args: ({}, set(), {}))
    monkeypatch.setattr(watchdog.codex_chats, "records", lambda: [])
    monkeypatch.setattr(watchdog.worktree_wip, "sessions_file", lambda: tmp_path / "sessions.json")
    monkeypatch.setattr(watchdog.worktree_wip, "state_dir", lambda: tmp_path)


def test_same_refusal_alerts_once_after_two_attempts(tmp_path, monkeypatch):
    monkeypatch.setattr(watchdog.lifecycle, "live_chats", lambda *a, **k: [])
    monkeypatch.setattr(watchdog.codex_chats, "live", lambda: {})
    monkeypatch.setattr(watchdog, "protected_chats", lambda *a: set())
    monkeypatch.setattr(watchdog, "cached_tasks", lambda _: [task("Workspace work")])
    monkeypatch.setattr(watchdog, "problems", lambda *a: {
        CHAT: {"kind": "handoff", "title": "Workspace work", "reason": "Task transfer failed", "since": 100}})
    messages, attempts = [], []
    monkeypatch.setattr(watchdog.chat_usage_watch, "send", lambda text, **kw: messages.append(text) or True)

    def attempt(chat_id, incident, *_):
        attempts.append((chat_id, incident["fresh_context"]))
        return "Task transfer could not be confirmed"

    monkeypatch.setattr(watchdog, "attempt", attempt)
    for timestamp in (1900, 2200):
        watchdog.cycle(tmp_path, timestamp)
    assert messages == []
    for timestamp in (2500, 2800):
        watchdog.cycle(tmp_path, timestamp)
    assert attempts == [(CHAT, False), (CHAT, True)]
    assert len(messages) == 1 and messages[0].startswith(f"Workspace work ({CHAT[:8]}) · Stuck on Task transfer failed.")


START = 1_799_200_000


@pytest.fixture
def fake_release(tmp_path, monkeypatch):
    rollout = tmp_path / "rollout.jsonl"
    messages, wakes = [], []
    meta = {"title": "Release PR dev to main", "thread_id": "thread"}
    monkeypatch.setattr(watchdog.lifecycle, "live_chats", lambda *a, **k: [])
    monkeypatch.setattr(watchdog.lifecycle, "questions_dir", lambda: tmp_path / "questions")
    monkeypatch.setattr(watchdog.lifecycle, "pushed", lambda *a: {})
    monkeypatch.setattr(watchdog, "cached_tasks", lambda _: [task(meta["title"])])
    monkeypatch.setattr(watchdog.codex_chats, "records", lambda: [{"chat_id": CHAT, **meta}])
    monkeypatch.setattr(watchdog.codex_chats, "live", lambda: {CHAT: {}})
    monkeypatch.setattr(watchdog.codex_chats, "load", lambda _: meta)
    monkeypatch.setattr(watchdog.codex_chats, "rollout_path", lambda _: rollout)
    monkeypatch.setattr(watchdog.codex_chats, "turn_activity", lambda _: (START, "working"))
    monkeypatch.setattr(watchdog.codex_chats, "type_into", lambda *a, **kw: wakes.append(a) or "ok")
    monkeypatch.setattr(watchdog.chat_usage_watch, "send", lambda text, **kw: messages.append(text) or True)
    monkeypatch.setattr(watchdog.worktree_wip, "state_dir", lambda: tmp_path)
    monkeypatch.setattr(watchdog.worktree_wip, "sessions_file", lambda: tmp_path / "sessions.json")

    def record(at, kind="function_call"):
        payload = {"type": kind, "arguments": "run an installer"}
        row = {"timestamp": watchdog.lifecycle._utc(at), "type": "response_item", "payload": payload}
        with rollout.open("a") as stream:
            stream.write(json.dumps(row) + "\n")

    record(START)
    return messages, wakes, record, meta


def test_release_wakes_at_ten_minutes_then_alerts_once_if_quiet(tmp_path, fake_release):
    messages, wakes, _, _ = fake_release
    assert watchdog.cycle(tmp_path, START + 599) == {}
    watchdog.cycle(tmp_path, START + 600)
    assert len(wakes) == 1 and not messages
    watchdog.cycle(tmp_path, START + 719)
    assert not messages
    watchdog.cycle(tmp_path, START + 720)
    assert len(wakes) == 2 and not messages
    assert wakes[-1][1] == wakes[0][1] == watchdog.PROMPT
    watchdog.cycle(tmp_path, START + 840)
    watchdog.cycle(tmp_path, START + 900)
    assert len(messages) == 1
    assert "Release PR dev to main" in messages[0]
    assert "an installer" in messages[0] and "got no new step" in messages[0]


def test_failed_wake_notifies_ordinary_chat_at_thirty_minutes(tmp_path, fake_release, monkeypatch):
    messages, wakes, _, meta = fake_release
    meta["title"] = "Fix settings"
    monkeypatch.setattr(watchdog.codex_chats, "type_into", lambda *a, **kw: wakes.append(a) or "pane unavailable")
    assert watchdog.cycle(tmp_path, START + 1799) == {}
    watchdog.cycle(tmp_path, START + 1800)
    watchdog.cycle(tmp_path, START + 2100)
    assert len(wakes) == 2 and not messages
    watchdog.cycle(tmp_path, START + 2400)
    assert len(messages) == 1 and "could not wake the chat safely" in messages[0]


def test_new_step_after_wake_suppresses_alert_until_a_new_stall(tmp_path, fake_release):
    messages, wakes, record, _ = fake_release
    watchdog.cycle(tmp_path, START + 600)
    record(START + 660, "function_call_output")
    watchdog.cycle(tmp_path, START + 720)
    assert not messages and len(wakes) == 1
    watchdog.cycle(tmp_path, START + 1260)
    watchdog.cycle(tmp_path, START + 1380)
    watchdog.cycle(tmp_path, START + 1500)
    assert len(messages) == 1 and len(wakes) == 3


def test_owner_only_wait_is_quiet(tmp_path, fake_release):
    messages, wakes, _, _ = fake_release
    (tmp_path / "registered.json").write_text(json.dumps({
        "owner": {"chat_id": CHAT, "kind": "handoff", "on": "Marco's approval"},
    }))
    assert watchdog.cycle(tmp_path, START + 3600) == {}
    assert not messages and not wakes


def test_waiting_claude_chat_uses_its_wait_description(tmp_path, monkeypatch):
    row = {"session_id": CHAT, "title": "Production rollout", "kinds": ["background"],
           "since": watchdog.lifecycle._utc(START), "waits_on": ["background: installer (waiting)"]}
    chat = watchdog.lifecycle.Chat(1, CHAT, "Worker", "idle", "pane", START)
    cases = watchdog.active_stalls(START + 600, {CHAT: chat}, {}, {"waiting": [row]}, {}, set(), [])
    assert cases[CHAT]["reason"] == "installer"
    woke = []
    monkeypatch.setattr(watchdog.lifecycle, "wake", lambda *a, **kw: woke.append(a) or True)
    assert watchdog.attempt(CHAT, cases[CHAT], {CHAT: chat}, {}) == "ok" and woke


def test_unseen_delivery_recovers_once_without_exposing_message(tmp_path, fake_release):
    messages, wakes, _, meta = fake_release
    meta["title"] = "Collaboration"
    (tmp_path / "connector-deliveries.json").write_text(json.dumps({
        f"{CHAT}:a": {"chat": CHAT, "title": "Collaboration", "state": "pending",
                       "sent_at": START, "text": "Check live editing on remote access Projects",
                       "body": "private draft material"},
        f"{CHAT}:b": {"chat": CHAT, "title": "Collaboration", "state": "undelivered",
                       "sent_at": START + 1},
    }))
    assert not watchdog.cycle(tmp_path, START + 599)
    assert watchdog.cycle(tmp_path, START + 600)[CHAT]["kind"] == "unseen_delivery"
    assert len(wakes) == 1 and not messages
    watchdog.cycle(tmp_path, START + 900)
    assert len(wakes) == 2 and not messages
    watchdog.cycle(tmp_path, START + 1800)
    assert len(messages) == 1
    assert messages[0].startswith(
        f"Collaboration ({CHAT[:8]}) · Waiting for delivery of a message about remote-access live editing.")
    assert "resend the message" in messages[0] and "TASK-99 Collaboration" in messages[0]
    assert "private draft material" not in messages[0]
    assert "Check live editing" not in messages[0]
    assert "Collaboration" in (tmp_path / "watchdog-daily-list.json").read_text()


def test_completed_chat_with_old_open_task_cache_stays_quiet(tmp_path, fake_release, monkeypatch):
    messages, wakes, _, _ = fake_release
    monkeypatch.setattr(watchdog.codex_chats, "live", lambda: {})
    monkeypatch.setattr(watchdog.lifecycle, "load_registry", lambda _: {
        CHAT: {"state": "stopped", "reason": "reported done"},
    })
    monkeypatch.setattr(watchdog, "cached_tasks", lambda _: [{
        "title": "Finished work", "status": "todo", "external_chat": {"provider": "claude", "id": CHAT},
    }])
    assert not watchdog.cycle(tmp_path, START + 5000)
    assert not messages and not wakes



def test_queued_continuation_and_followup_worktree_reset_stale_alert(tmp_path, monkeypatch):
    (tmp_path / "handed_off.json").write_text(json.dumps({CHAT: {"successor": "queued, not started yet"}}))
    (tmp_path / "sessions.json").write_text(json.dumps({"sessions": {
        "previous": {"agent_task_id": NEXT_CHAT, "archived_agent_task_id": CHAT},
        "followup": {"agent_task_id": CHAT, "task": "Workspace parity (TASK-99)"},
    }}))
    monkeypatch.setattr(watchdog.codex_chats, "records", lambda: [
        {"chat_id": NEXT_CHAT, "title": f"Original work · continuation {CHAT[:8]}"},
    ])
    monkeypatch.setattr(watchdog, "progress", lambda cid, *_: (START if cid == CHAT else START + 1799, False))
    cases = {CHAT: {"kind": "stalled", "since": START}}
    assert watchdog.current_cases(cases, tmp_path, START + 1800, {}, {}, set(), [task("Parity", NEXT_CHAT)], {}) == {}


def test_clean_reply_closes_stale_workspace_incident(tmp_path, fake_release, monkeypatch):
    messages, wakes, _, _ = fake_release
    path = tmp_path / "rollout.jsonl"
    with path.open("a") as stream:
        stream.write(json.dumps({"timestamp": watchdog.lifecycle._utc(START + 30), "type": "event_msg",
                                 "payload": {"type": "task_complete", "last_agent_message": (
                                     "Session d262 is clean, and the composer fix is live on dev.")}}) + "\n")
    monkeypatch.setattr(watchdog, "problems", lambda *a: {CHAT: {"kind": "parked", "since": START}})
    monkeypatch.setattr(watchdog.observe, "delivered_pushes",
                        lambda *args: ({CHAT: {"kind": "done"}}, set(), {CHAT: START + 31}))
    assert watchdog.cycle(tmp_path, START + 3600) == {}
    assert not messages and not wakes


def test_live_ci_for_task_member_suppresses_old_collaboration_alert(tmp_path, monkeypatch):
    (tmp_path / "handed_off.json").write_text(json.dumps({
        CHAT: {"successor": f"claude/Live collaboration (codex chat {NEXT_CHAT})"},
    }))
    monkeypatch.setattr(watchdog, "progress", lambda *_: (START, False))
    waiting = {"waiting": [{"session_id": NEXT_CHAT, "waits_on": ["ci: CI e2e job (running)"]}]}
    cases = {CHAT: {"kind": "parked", "since": START}}
    assert watchdog.current_cases(cases, tmp_path, START + 3600, {}, waiting, set(),
                                  [task("Live collaboration", NEXT_CHAT)], {}) == {}


def test_disk_wait_queues_cleanup_instead_of_alerting_as_stalled(tmp_path, monkeypatch):
    """A chat held by the disk coordinator is waiting, not stalled (TASK-5181)."""
    monkeypatch.setattr(watchdog.lifecycle, "live_chats", lambda *a, **k: [])
    monkeypatch.setattr(watchdog.codex_chats, "live", lambda: {})
    monkeypatch.setattr(watchdog, "protected_chats", lambda *a: set())
    monkeypatch.setattr(watchdog, "cached_tasks", lambda _: [task("Apple startup")])
    monkeypatch.setattr(watchdog, "problems", lambda *a: {
        CHAT: {"kind": "parked", "title": "Apple startup",
               "reason": "CI held: waiting for disk space before the snapshot", "since": 100}})
    messages, attempts, cleanups = [], [], []
    monkeypatch.setattr(watchdog.chat_usage_watch, "send", lambda text, **kw: messages.append(text) or True)
    monkeypatch.setattr(watchdog, "attempt", lambda *a: attempts.append(a) or "ok")
    monkeypatch.setattr(watchdog, "queue_disk_cleanup", lambda: cleanups.append(1) or True)
    for timestamp in range(1900, 1900 + 7200, 300):
        watchdog.cycle(tmp_path, timestamp)
    assert attempts == [] and messages == []
    assert len(cleanups) >= 2
    watchdog.cycle(tmp_path, 1900 + 7200)
    assert len(messages) == 1
    assert messages[0].startswith(f"Apple startup ({CHAT[:8]}) · Waiting for disk space")
    assert "stalled" not in messages[0]


def test_disk_wait_matches_a_waiting_ledger_request_of_the_task(tmp_path):
    import sqlite3

    database = tmp_path / "ledger.sqlite3"
    with sqlite3.connect(database) as db:
        db.execute("CREATE TABLE requests (state TEXT, task_id TEXT, reason TEXT)")
        db.execute("INSERT INTO requests VALUES ('waiting', ?, 'Waiting for disk capacity: 1 additional bytes')",
                   (TASK,))

    class Ledger:
        def db(self):
            connection = sqlite3.connect(database)
            return connection

    assert watchdog.disk_wait({"reason": "a work step", "task": TASK}, Ledger())
    assert not watchdog.disk_wait({"reason": "a work step", "task": "other"}, Ledger())


def test_owner_park_keeps_stale_completion_quiet_across_restart(tmp_path, fake_release, monkeypatch):
    messages, wakes, _, _ = fake_release
    path = tmp_path / "rollout.jsonl"
    with path.open("a") as out:
        out.write(json.dumps({"timestamp": watchdog.lifecycle._utc(START), "type": "event_msg",
                              "payload": {"type": "task_complete", "last_agent_message":
                                          "The earlier fix is live on dev. Owner pause is in effect."}}) + "\n")
    (tmp_path / "sessions.json").write_text(json.dumps({"sessions": {"abc": {"agent_task_id": CHAT}}}))
    (tmp_path / "parked.json").write_text(json.dumps(
        {"abc": {"at": watchdog.lifecycle._utc(START), "reason": "Owner pause. Only Marco may restart."}}))
    for state in ("stopped", "archived"):
        (tmp_path / "stopped.json").write_text(json.dumps({CHAT: {"state": state, "title": "Terminal Codex chat"}}))
        for now in range(START + 3600, START + 5400, 60):
            assert watchdog.cycle(tmp_path, now) == {}
    status = json.loads((tmp_path / "private/status.json").read_text())
    assert status["chats"][CHAT]["state"] == "parked"
    assert not wakes and not messages


def test_delivery_receipt_dedupes_after_progress_and_task_binding_change(tmp_path, monkeypatch):
    sent = []
    monkeypatch.setattr(watchdog.chat_usage_watch, "send", lambda text, **_: sent.append(text) or True)
    human = {"timestamp": watchdog.lifecycle._utc(START), "type": "event_msg",
             "payload": {"type": "user_message", "message": "Implement the settings fix"}}
    recovery = {"timestamp": watchdog.lifecycle._utc(START + 6000), "type": "event_msg",
                "payload": {"type": "user_message", "message": watchdog.PROMPT}}
    first = {"kind": "unseen_delivery", "topic": "verification", "receipt": "same",
             "since": START, "scope_step": START, "title": "Settings", "alert_only": True}
    watchdog.recover_cases({CHAT: first}, tmp_path, START + 3000, {}, {}, {}, {CHAT: [human]}, {}, None, True)
    again = {**first, "task": TASK, "scope_step": START + 6000}
    watchdog.recover_cases({CHAT: again}, tmp_path, START + 7000, {}, {}, {},
                           {CHAT: [human, recovery]}, {}, None, True)
    assert len(sent) == 1
    watchdog.recover_cases({CHAT: {**again, "receipt": "different"}}, tmp_path, START + 7060, {}, {}, {},
                           {CHAT: [human, recovery]}, {}, None, True)
    assert len(sent) == 2


def test_completion_observation_never_wakes_or_alerts(tmp_path, monkeypatch):
    def unexpected(*args, **kwargs):
        pytest.fail("completion inference must not wake or alert")
    monkeypatch.setattr(watchdog, "attempt", unexpected)
    monkeypatch.setattr(watchdog.chat_usage_watch, "send", unexpected)
    for offset in range(0, 3600, 60):
        case = {"kind": "missing_push", "alertable": True, "scope_step": START + offset}
        watchdog.recover_cases({CHAT: case}, tmp_path, START + 3600 + offset, {}, {}, {}, {}, {}, None, True)
        assert case["outcome"] == "Listed in the daily digest"


def test_watchdog_prompt_is_not_a_new_request_that_rearms_a_stall_alert(tmp_path, monkeypatch):
    sends, wakes = [], []
    monkeypatch.setattr(watchdog.chat_usage_watch, "send", lambda text, **_: sends.append(text) or True)
    monkeypatch.setattr(watchdog, "attempt", lambda *args: wakes.append(args) or "ok")
    def row(text, ts):
        return {"timestamp": watchdog.lifecycle._utc(ts), "type": "event_msg",
                "payload": {"type": "user_message", "message": text}}

    human = row("Fix settings", START)
    prompt = row(watchdog.PROMPT, START + 900)
    incident = {"kind": "stalled", "title": "Fix settings", "since": START, "scope_step": START, "alertable": True}
    monkeypatch.setattr(watchdog.observe, "transcript", lambda *_: [human])
    for offset in (1800, 2100, 2400):
        watchdog.recover_cases({CHAT: dict(incident)}, tmp_path, START + offset, {}, {}, {}, {}, {}, None, True)
    assert len(sends) == 1 and len(wakes) == 2

    monkeypatch.setattr(watchdog.observe, "transcript", lambda *_: [human, prompt])
    later = {**incident, "since": START + 900, "scope_step": START + 900, "task": TASK}
    for offset in (2700, 3000, 3300):
        watchdog.recover_cases({CHAT: dict(later)}, tmp_path, START + offset, {}, {}, {}, {}, {}, None, True)
    assert len(sends) == 1 and len(wakes) == 2


def test_lifecycle_does_not_deliver_a_completed_wait_to_an_owner_park(tmp_path, monkeypatch):
    (tmp_path / "status.json").write_text(json.dumps({"unfinished": [
        {"chat_id": CHAT, "parked": {"reason": "Owner pause. Only Marco may restart."}},
    ]}))
    offered = []
    lifecycle = watchdog.lifecycle
    monkeypatch.setattr(lifecycle.claude_weekly_model, "reserve_active", lambda: False)
    monkeypatch.setattr(lifecycle, "slot_holders", lambda *args: ([], []))
    monkeypatch.setattr(watchdog.codex_chats, "live", lambda: {})
    monkeypatch.setattr(watchdog.waiters, "deliver", lambda items, *a, **k: offered.extend(items) or (set(), []))
    monkeypatch.setattr(watchdog.waiters, "remember", lambda *args: None)
    ready = {cid: [watchdog.waiters.Waiter(cid, "ci", "ci:job", "CI job", START, START + 900, ready=True)]
             for cid in (CHAT, NEXT_CHAT)}
    assert lifecycle.wake_waiting(ready, [], {}, tmp_path, START + 120, lifecycle.load_config()) == []
    assert offered == [NEXT_CHAT]


def _ready_wait(since=START):
    waiter = watchdog.waiters.Waiter(CHAT, "ci", "ci:job", "CI job", since, since + 900, ready=True)
    return {"kind": "wait_ready", "title": "Public profiles", "since": since, "scope_step": since,
            "alertable": True, "waiters": [waiter], "reason": "a completed wait was not delivered"}


def test_refused_wake_of_a_finished_wait_keeps_retrying_and_asks_only_when_unrecoverable(tmp_path, monkeypatch):
    """2026-12-04 (d87d24c3, c6c5b663, 01a23eb8): two refused wakes ended in a push. A refused wake is
    retried every grace period; Marco gets one one-tap question after an hour of refusals."""
    asks, wakes, sends = [], [], []
    monkeypatch.setattr(watchdog.observe, "transcript", lambda *_: [])
    monkeypatch.setattr(watchdog.chat_usage_watch, "send", lambda text, **_: sends.append(text) or True)
    monkeypatch.setattr(watchdog, "ask_wake", lambda cid, incident, mark, now: asks.append(cid) or True)
    monkeypatch.setattr(watchdog, "attempt", lambda *a: wakes.append(a) or "The active chat could not accept a safe wake")
    for offset in range(0, watchdog.REFUSED_WAKE_LIMIT, watchdog.ORDINARY_WAKE_GRACE):
        watchdog.recover_cases({CHAT: _ready_wait()}, tmp_path, START + 300 + offset, {}, {}, {}, {}, {}, None, True)
    assert len(wakes) == watchdog.REFUSED_WAKE_LIMIT // watchdog.ORDINARY_WAKE_GRACE and asks == [] and sends == []
    for offset in (3600, 3900, 4200):
        watchdog.recover_cases({CHAT: _ready_wait()}, tmp_path, START + 300 + offset, {}, {}, {}, {}, {}, None, True)
    assert asks == [CHAT] and sends == []  # one question, as that chat, never the old plain alert


def test_usage_reserve_is_a_wait_and_a_permanent_failure_asks_at_once(tmp_path, monkeypatch):
    asks, reserve = [], "Codex weekly usage is at 90%: the last 10% is reserved for essential work"
    monkeypatch.setattr(watchdog.observe, "transcript", lambda *_: [])
    monkeypatch.setattr(watchdog, "ask_wake", lambda cid, *a: asks.append(cid) or True)
    monkeypatch.setattr(watchdog, "attempt", lambda *a: reserve)
    for offset in range(0, 3 * 3600, watchdog.ORDINARY_WAKE_GRACE):
        case = _ready_wait()
        watchdog.recover_cases({CHAT: case}, tmp_path, START + 300 + offset, {}, {}, {}, {}, {}, None, True)
    assert asks == [] and case["outcome"].startswith("Waiting for usage")
    monkeypatch.setattr(watchdog, "attempt", lambda *a: "its folder is gone (/w/agent-1)")
    for offset in (0, 300):
        watchdog.recover_cases({CHAT: _ready_wait(START + 10)}, tmp_path, START + 20000 + offset, {}, {}, {}, {}, {},
                               None, True)
    assert asks == [CHAT]


def test_wake_question_fits_the_lock_screen():
    question = watchdog.wake_question(CHAT, {"title": "Public profiles in People and message requests"})
    assert question.startswith(f"Chat {CHAT[:8]} (Public profiles") and question.endswith("Send it the wake now?")
    assert len(question) + len(watchdog.WAKE_RECOMMENDATION) <= 120


def test_wrapped_wake_prompt_is_still_a_recovery_prompt_not_owner_input():
    """TASK-352: Claude Code wraps a long wake in <pasted_content>; it must not count as real user input."""
    wrapped = '\n\n<pasted_content id="a1">\n[chat lifecycle] A wait of this chat is over, so it was woken\n</pasted_content>\n'
    assert watchdog.recovery_prompt(wrapped)
    rows = [{"type": "user", "timestamp": "2026-12-05T09:00:00Z", "message": {"content": wrapped}}]
    assert watchdog.transcript_step(rows)[1] == 0.0


def test_a_chat_stopped_on_a_merely_guessed_question_is_not_protected_from_recovery(tmp_path, monkeypatch):
    """24 Dec: a lead chat was stopped as "waits on your answer" on its reply's wording alone.
    No question had reached the owner, so nothing would ever have reopened it."""
    reason = "waits on your answer (process stopped; the answer reopens it)"
    registry = {
        "guessed": {"open_question": "Shall I go on?", "reason": reason, "question_sent": False},
        "asked": {"open_question": "Deploy it?", "reason": reason, "question_sent": True},
        "older-record": {"open_question": "Deploy it?", "reason": reason},
    }
    monkeypatch.setattr(watchdog.lifecycle, "load_registry", lambda directory: registry)
    monkeypatch.setattr(watchdog.lifecycle, "questions_dir", lambda: tmp_path / "questions")
    assert watchdog.protected_chats(tmp_path, {}, {}, 1000.0) == {"asked", "older-record"}
