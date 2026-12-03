# contract-test-file: tooling
"""Coordinator transitions, request persistence and model budget regressions."""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import chat_coordinator_model as model
import chat_coordinator_observe as observe
import chat_coordinator_state as state
import chat_recovery_watchdog as watchdog
import claude_chat_waiters as waiters

NOW = 1_799_200_000
CHAT = "a0533bd1-70ce-4f30-bf68-51b9781c1219"
NEXT = "a6643bd1-70ce-4f30-bf68-51b9781c1218"


def test_records_requests_without_prompt_history_and_keeps_original_queue_time(tmp_path):
    path = tmp_path / "status.json"
    state.record_request("start_chat", {"title": "Fix settings", "prompt": "A" * 4000}, "Queued for tomorrow. Queue id abc123.",
                         NOW, path=path)
    state.record_request("start_chat", {"title": "Fix settings", "prompt": "A" * 4000},
                         f"Started Codex chat: chat id {CHAT}. Task: TASK-44", NOW + 120, queue_id="abc123", path=path)
    state.record_request("send_message", {"chat": CHAT[:8], "message": "Continue the test"},
                         "Queued, not typed yet", NOW + 130, {"id": "receipt", "chat": CHAT}, path=path)
    rows = state.read(path)["requests"]
    assert set(rows) == {"abc123", "receipt"}
    assert rows["abc123"]["requested_at"] == NOW and rows["abc123"]["task"] == "TASK-44"
    assert rows["abc123"]["chat_id"] == CHAT and len(rows["abc123"]["asked"]) == 280
    assert rows["receipt"]["state"] == "queued" and rows["receipt"]["chat_id"] == CHAT
    assert path.stat().st_mode & 0o777 == 0o600


def test_late_queued_reply_preserves_slot_launch(tmp_path):
    path = tmp_path / "status.json"
    args = {"title": "Fix settings", "prompt": "Check the settings"}
    state.record_request("start_chat", args, f"Started queued chat: chat id {CHAT}",
                         NOW + 1, queue_id="slot123", path=path)
    state.record_request("start_chat", args, "Queued: position 1 of 1. Queue id slot123.", NOW, path=path)
    row = state.read(path)["requests"]["slot123"]
    assert row["state"] == "accepted" and row["chat_id"] == CHAT
    assert row["requested_at"] == NOW


def test_aged_due_slot_start_detected_while_future_schedule_is_respected(tmp_path):
    dispatch = tmp_path / "pending"
    dispatch.mkdir()
    state.write(dispatch / "queued.json", {"title": "Kitchen renovation", "queued_at": NOW - observe.QUEUE_AGE})
    broker = tmp_path / "build.json"
    broker.write_text(json.dumps([{"id": "later", "verb": "start_chat", "queued": NOW - 3600,
                                  "release": NOW + 60, "args": {"title": "Future request"}}]))
    slots = broker.with_name("chat-queue.json")
    slots.write_text(json.dumps([
        {"id": "slot", "state": "queued", "queued_at": NOW - 3600, "title": "Slot request"},
        {"id": "capacity", "state": "queued", "queued_at": NOW - 3600,
         "why": "Waiting for provider usage: reset tomorrow"},
        {"id": "started", "state": "started", "queued_at": NOW - 3600},
    ]))
    assert set(observe.queued_cases(tmp_path, NOW, dispatch, broker)) == {"dispatch:queued.json", "slot:slot"}
    (dispatch / "queued.json").unlink()
    slots.unlink()
    assert not observe.queued_cases(tmp_path, NOW, dispatch, broker)


def test_waits_use_deadline_and_delivery_receipt():
    ci = waiters.Waiter(CHAT, "ci", "ci:job", "CI job", NOW - 600, NOW + 60)
    disk = waiters.Waiter(CHAT, "disk", "disk:request", "disk reservation", NOW - 600, NOW + 60,
                          ready=True, ready_at=NOW - observe.READY_GRACE)
    assert observe.wait_state([ci, disk], {}, NOW) == (True, [disk], [])
    assert observe.wait_state([ci, disk], {f"{disk.key} {disk.since:.6f}": "sent"}, NOW + 60) == (
        False, [], [ci])


def test_old_chat_stays_moved_even_when_its_successor_is_also_quiet(tmp_path):
    state.write(tmp_path / "handed_off.json", {CHAT: {"successor": f"work (codex chat {NEXT})"}})
    successors, moved = observe.next_chats(tmp_path, {NEXT: {}}, {}, {})
    assert observe.chain(CHAT, successors) == [CHAT, NEXT]
    assert CHAT in moved and NEXT not in moved


def test_closed_final_turn_reports_missing_push_only_without_delivery(tmp_path, monkeypatch):
    final = {"timestamp": observe.lifecycle._utc(NOW - 360), "type": "event_msg",
             "payload": {"type": "task_complete", "last_agent_message": "The fix is deployed to dev."}}
    step = {"timestamp": observe.lifecycle._utc(NOW - 360), "type": "response_item",
            "payload": {"type": "message", "role": "assistant"}}
    monkeypatch.setattr(observe, "transcript", lambda *args: [step, final])
    monkeypatch.setattr(observe.lifecycle, "pushed", lambda *args: {})
    monkeypatch.setattr(observe, "delivered_pushes", lambda *args: ({}, set(), {}))
    task = {"status": "in_progress", "external_chat": {"id": CHAT}}

    def check():
        return observe.observations(tmp_path, NOW, {}, {}, [task], {}, {}, {}, {},
                                    watchdog.transcript_step, set(), tmp_path)[1]

    assert check()[CHAT]["kind"] == "missing_push"
    monkeypatch.setattr(observe, "delivered_pushes", lambda *args: ({}, {CHAT}, {}))
    assert check() == {}
    monkeypatch.setattr(observe, "delivered_pushes", lambda *args: ({}, set(), {CHAT: NOW - 350}))
    assert check() == {}


def test_daily_budget_persists_restarts_and_charges_failed_calls(tmp_path, monkeypatch):
    monkeypatch.setattr(model, "DAILY_TOKENS", 2 * model.CALL_TOKENS)
    monkeypatch.setattr(model, "DAILY_CALLS", 5)
    path = tmp_path / "budget.json"
    attempts = []

    def record(*args):
        attempts.append(args)
        raise OSError("provider unreachable")

    def meter(at):
        return model.Meter(state.read(path), at, lambda data: state.write(path, data))

    assert meter(NOW).call(CHAT, {}, record) == ""
    assert meter(NOW + 1).call(CHAT, {}, record) == ""  # same chat, after restart
    assert meter(NOW + 2).call(NEXT, {}, record) == ""
    assert meter(NOW + 3).call("third", {}, record) == "" and meter(NOW + 3).capped
    assert len(attempts) == 2
    assert meter(NOW + 3).today["tokens"] == model.DAILY_TOKENS
    assert meter(NOW + 86_400).call(CHAT, {}, lambda _: ("stuck", 20, 0.0)) == "stuck"


def test_call_limit_and_cooldown_also_apply_with_small_provider_usage(monkeypatch):
    monkeypatch.setattr(model, "DAILY_CALLS", 1)
    meter = model.Meter({}, NOW, lambda _: None)
    assert meter.call(CHAT, {}, lambda _: ("stuck", 1, 0.0)) == "stuck"
    assert meter.call(NEXT, {}, lambda _: ("tailored", 1, 0.01), strong=True) == ""
    assert meter.capped


def test_model_packet_is_bounded_and_uses_latest_tool_steps(monkeypatch):
    captured = []
    monkeypatch.setattr(model.jev, "blocked_words", lambda: set())
    monkeypatch.setattr(model.jev, "run_in_container",
                        lambda request, _: captured.append(request) or {"answers": {"decision": "stuck"}, "input_tokens": 42})
    data = model.context("字" * 2000, "Å" * 2000, ["discard", "read", "write", "pytest", "deploy"], {"kind": "inactive_work"})
    verdict, tokens, _ = model.classify(data)
    request = captured[0]
    assert verdict == "stuck" and tokens == 42
    assert len(json.dumps(request, ensure_ascii=False).encode()) < model.CALL_TOKENS
    assert data["last_tools"] == ["read", "write", "pytest", "deploy"]
    assert request["no_retry"]


def test_queue_alert_is_once_and_does_not_send_a_chat_prompt(tmp_path, monkeypatch):
    messages = []
    incident = {"kind": "queued_start", "title": "Fix settings", "task": "TASK-44", "since": NOW}
    monkeypatch.setattr(watchdog.chat_usage_watch, "send", lambda text, **_: messages.append(text) or True)
    monkeypatch.setattr(watchdog.agent_question, "record_push", lambda *args, **kwargs: None)

    def cannot_wake(*args):
        raise AssertionError("the original dispatcher owns this start")

    monkeypatch.setattr(watchdog, "attempt", cannot_wake)
    for at in (NOW + 2700, NOW + 2760, NOW + 3000):
        watchdog.recover_cases({"dispatch:entry": dict(incident)}, tmp_path, at, {}, {}, {}, {}, {}, None, True)
    assert len(messages) == 1 and "TASK-44" in messages[0]


def test_a_bounded_jeff_decision_can_tailor_only_after_two_fixed_wakes(tmp_path, monkeypatch):
    wakes = []
    requested = []
    incident = {"kind": "inactive_work", "since": NOW, "alertable": True}
    monkeypatch.setattr(watchdog.observe, "transcript", lambda *args: [])
    monkeypatch.setattr(watchdog.lifecycle, "pushed", lambda *args: {})
    monkeypatch.setattr(watchdog, "attempt", lambda cid, case, *_: wakes.append(case.get("tailored")) or "ok")

    def classify(_):
        requested.append("classify")
        return ("tailor" if len(wakes) == 2 else "stuck"), 50, 0.0

    def tailor(_):
        requested.append("tailor")
        return "Check the deployed result and finish the Task.", 50, 0.01

    monkeypatch.setattr(model, "classify", classify)
    monkeypatch.setattr(model, "tailor", tailor)
    data = {}
    for at in (NOW, NOW + 300, NOW + 600, NOW + model.COOLDOWN):
        meter = model.Meter(data, at, lambda _: None)
        watchdog.recover_cases({CHAT: dict(incident)}, tmp_path, at, {}, {}, {}, {}, {}, meter, False)
    assert requested == ["classify", "classify", "tailor"]
    assert wakes == [None, None, "Check the deployed result and finish the Task."]


def test_a_turn_ending_with_its_next_step_is_woken_without_a_model_call(tmp_path, monkeypatch):
    wakes, requested = [], []
    monkeypatch.setattr(watchdog.observe, "transcript", lambda *args: [])
    monkeypatch.setattr(watchdog.lifecycle, "pushed", lambda *args: {})
    monkeypatch.setattr(watchdog, "attempt", lambda cid, case, *_: wakes.append(case["kind"]) or "ok")
    monkeypatch.setattr(model, "classify", lambda _: requested.append("classify") or ("waiting", 50, 0.0))
    assert observe.INTENT.search("Tests are green.\n\nNow queuing the TestFlight build.")
    assert not observe.INTENT.search("Deployed to dev and the Task is done.")
    incident = {"kind": "inactive_work", "since": NOW, "alertable": True, "intent": True}
    meter = model.Meter({}, NOW, lambda _: None)
    watchdog.recover_cases({CHAT: incident}, tmp_path, NOW, {}, {}, {}, {}, {}, meter, False)
    assert wakes == ["inactive_work"] and requested == []


def test_failed_scheduled_start_is_actionable_and_uses_its_own_queue_id(tmp_path, monkeypatch):
    state.write(tmp_path / "registered.json", {"failed42": {
        "since": NOW - 180, "fired_at": NOW - 60, "failed": True, "attempts": 3,
        "start": {"verb": "start_chat", "args": {"title": "Investigate settings", "task": "TASK-44",
                                                 "prompt": "Find the missing settings entry\nContact me@example.org"}},
    }})
    cases = observe.queued_cases(tmp_path, NOW, tmp_path / "dispatch", tmp_path / "broker.json")
    case = cases["scheduled:failed42"]
    case["task_title"] = "Fix missing settings"
    messages = []
    monkeypatch.setattr(watchdog.chat_usage_watch, "send", lambda text, **_: messages.append(text) or True)
    monkeypatch.setattr(watchdog.agent_question, "record_push", lambda *args, **kwargs: None)
    for at in (NOW, NOW + 60):
        watchdog.recover_cases(cases, tmp_path, at, {}, {}, {}, {}, {}, None, True)
    assert len(messages) == 1
    assert "Investigate settings (chat not started) · Start failed after 3 attempts." in messages[0]
    assert "run_queued_chat with failed42" in messages[0]
    assert "TASK-44 Fix missing settings" in messages[0] and "Find the missing settings entry" in messages[0]
    assert case["work"] == "Find the missing settings entry"


def test_failed_scheduled_message_uses_the_recipient_chat(tmp_path):
    state.write(tmp_path / "registered.json", {"failed42": {
        "since": NOW - 180, "fired_at": NOW - 60, "failed": True, "attempts": 3,
        "start": {"verb": "send_message", "args": {"chat": CHAT, "message": "Continue the settings fix"}},
    }})
    case = observe.queued_cases(tmp_path, NOW, tmp_path / "dispatch", tmp_path / "broker.json")["scheduled:failed42"]
    case.update(title="Fix settings", task="TASK-44", task_title="Fix missing settings")
    assert watchdog.alert_text("scheduled:failed42", case, {}, NOW).startswith(
        f"Fix settings ({CHAT[:8]}) · Message delivery failed after 3 attempts.")
