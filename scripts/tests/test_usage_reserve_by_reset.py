"""The usage reserve shrinks as the weekly reset nears, new chats prefer the engine whose leftover
expires first, and old chats are never woken on their own (owner, 6 Dec 2026)."""

from datetime import datetime, timedelta, timezone

import pytest

import scripts.chat_wake_policy as policy
import scripts.claude_dispatch as dispatch
import scripts.claude_weekly_model as weekly

NOW = datetime(2026, 12, 6, 11, 30, tzinfo=timezone.utc)


@pytest.fixture(autouse=True)
def state(tmp_path, monkeypatch):
    monkeypatch.setenv("OPENMATES_USAGE_GUARD_DIR", str(tmp_path))
    monkeypatch.setattr(weekly, "current", lambda **_: weekly.load())
    monkeypatch.setattr(weekly, "codex_used_up", lambda now=None: "")
    monkeypatch.setattr(weekly, "_codex_usage", lambda: {"known": False})


def _codex(used, resets):
    return {"known": True, "weekly": {"used_percent": used, "resets_at": resets.isoformat()}}


def _claude(used, resets):
    return {"used": used, "resets_at": resets.isoformat(), "active": used >= weekly.SWITCH_PERCENT}


# contract-test: tooling
def test_the_reserve_is_10_then_3_then_0_percent_as_the_reset_nears():
    assert weekly.reserve_left(NOW + timedelta(days=4), NOW) == 10
    assert weekly.reserve_left(NOW + timedelta(hours=72), NOW) == 3
    assert weekly.reserve_left(NOW + timedelta(hours=30), NOW) == 3
    assert weekly.reserve_left(NOW + timedelta(hours=24), NOW) == 0
    assert weekly.reserve_left(None, NOW) == 10


# contract-test: tooling
def test_codex_at_91_percent_waits_until_3_days_before_its_reset_then_runs():
    """6 Dec: Codex had 9% left 3.8 days before its reset and the 10% reserve held every chat."""
    resets = datetime(2026, 12, 10, 7, 38, tzinfo=timezone.utc)
    assert "the last 10% is reserved" in dispatch.codex_reserve_reason(_codex(91, resets), NOW)
    assert dispatch.codex_reserve_reason(_codex(91, resets), resets - timedelta(hours=60)) == ""
    assert "the last 3% is reserved" in dispatch.codex_reserve_reason(_codex(98, resets), resets - timedelta(hours=60))
    assert dispatch.codex_reserve_reason(_codex(99.5, resets), resets - timedelta(hours=10)) == ""


# contract-test: tooling
def test_the_claude_reserve_shrinks_the_same_way():
    resets = NOW + timedelta(days=4)
    record = _claude(92, resets)
    assert weekly.reserve_active(NOW, record)
    assert not weekly.reserve_active(resets - timedelta(hours=48), record)
    assert weekly.reserve_active(resets - timedelta(hours=48), _claude(98, resets))
    assert not weekly.reserve_active(resets - timedelta(hours=12), _claude(99.5, resets))


# contract-test: tooling
def test_within_3_days_new_chats_prefer_the_engine_whose_leftover_expires_first(monkeypatch):
    codex_resets = datetime(2026, 12, 10, 7, 38, tzinfo=timezone.utc)
    claude = _claude(59, datetime(2026, 12, 11, 10, 0, tzinfo=timezone.utc))
    monday = codex_resets - timedelta(hours=60)
    assert weekly.route("claude-opus-5-5", text="Fix the settings layout", now=NOW, reading=claude,
                        codex_reading=_codex(91, codex_resets)) == ("claude", "claude-opus-5-5"), "Codex is 3.8 days out"
    assert weekly.route("claude-opus-5-5", text="Fix the settings layout", now=monday, reading=claude,
                        codex_reading=_codex(91, codex_resets)) == ("codex", weekly.CODEX_MODEL)
    assert weekly.route("claude-opus-5-5", text="Fix the encryption key rotation", now=monday, reading=claude,
                        codex_reading=_codex(91, codex_resets))[0] == "claude", "security stays on Claude"
    assert weekly.route("claude-opus-5-5", explicit_model=True, now=monday, reading=claude,
                        codex_reading=_codex(91, codex_resets)) == ("claude", "claude-opus-5-5"), "a named model wins"
    assert weekly.route("claude-opus-5-5", text="x", now=monday, reading=claude,
                        codex_reading=_codex(99, codex_resets))[0] == "claude", "no usable Codex leftover"
    monkeypatch.setattr(weekly, "codex_used_up", lambda now=None: "Thu 08:38")
    assert weekly.route("claude-opus-5-5", text="x", now=monday, reading=claude,
                        codex_reading=_codex(91, codex_resets))[0] == "claude", "Codex cannot run a turn"


# contract-test: tooling
def test_claude_leftover_that_expires_first_brings_new_chats_back_to_claude():
    resets = NOW + timedelta(hours=40)
    claude = _claude(80, resets)  # past the 70% switch, but 17% usable expires in 40 h
    assert weekly.route("claude-opus-5-5", text="Fix the settings layout", now=NOW, reading=claude,
                        codex_reading=_codex(20, NOW + timedelta(days=6))) == ("claude", "claude-opus-5-5")
    assert weekly.route("claude-opus-5-5", text="Fix the settings layout", now=NOW,
                        reading=_claude(80, NOW + timedelta(days=4)),
                        codex_reading=_codex(20, NOW + timedelta(days=6)))[0] == "codex"


TASKS = [
    {"task_id": "t-1", "short_id": "TASK-1", "status": "todo", "external_chat": {"id": "chat-new"}},
    {"task_id": "t-2", "short_id": "TASK-2", "status": "done", "external_chat": {"id": "chat-done"}},
    {"task_id": "t-3", "short_id": "TASK-3", "status": "in_progress", "external_chat": {"id": "chat-live"}},
]
SESSIONS = {"aa": {"agent_task_id": "chat-old", "task": "TASK-1: Apple loading work"}}
HOUR = 3600.0
T = 1_796_556_000.0


# contract-test: tooling
def test_old_done_or_taken_over_chats_are_listed_not_woken():
    assert policy.hold_reason("chat-live", T - HOUR, T, TASKS, SESSIONS) == ""
    assert policy.hold_reason("chat-x", 0, T, TASKS, SESSIONS) == "", "unknown end, no Task: wake as before"
    assert policy.hold_reason("chat-live", T - 13 * HOUR, T, TASKS, SESSIONS) == "its wait ended 13 h ago"
    assert policy.hold_reason("chat-done", T - HOUR, T, TASKS, SESSIONS) == "its Task TASK-2 is done"
    assert policy.hold_reason("chat-old", T - HOUR, T, TASKS, SESSIONS) == "its Task TASK-1 was taken over by chat chat-new"
    assert policy.hold_reason("codex-chat", T - HOUR, T, TASKS, {}, ("t-1",)).startswith("its Task TASK-1 was taken over")
    assert "resume, hand over or archive" in policy.listed("its wait ended 13 h ago")


# contract-test: tooling
def test_the_waiter_delivery_lists_a_held_chat_and_keeps_its_waiters(tmp_path):
    import scripts.claude_chat_waiters as cw

    old = cw.Waiter(chat_id="chat-old", kind="ci", key="ci:42", detail="CI job 42", since=T - 20 * HOUR,
                    timeout_at=T, ready=True, ready_text="finished", ready_at=T - 14 * HOUR)
    resumed = []
    delivered, failures = cw.deliver({"chat-old": [old]}, {}, {}, tmp_path, T,
                                     type_into=lambda *a: True, resume=lambda cid, text: resumed.append(cid) or "ok",
                                     room=3, log=lambda event: None,
                                     hold=lambda cid, ended: policy.hold_reason(cid, ended, T, [], {}))
    assert resumed == [] and delivered == set()
    assert failures[0]["held"] and "not woken automatically: its wait ended 14 h ago" in failures[0]["reason"]
