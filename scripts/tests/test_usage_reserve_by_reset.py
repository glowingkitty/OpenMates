"""Voice reserve, engine priority and stale chat wake policy."""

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
def test_claude_voice_reserve_stays_five_percent_until_the_reset():
    reset = NOW + timedelta(days=4)
    for remaining in (96, 72, 30, 5, 1):
        now = reset - timedelta(hours=remaining)
        assert weekly.reserve_left(reset, now) == 5
        assert weekly.reserve_active(now, _claude(95, reset))
        assert not weekly.reserve_active(now, _claude(94.9, reset))
    assert not weekly.reserve_active(reset, _claude(98, reset))


# contract-test: tooling
def test_reset_order_does_not_displace_codex():
    codex_reset = NOW + timedelta(days=4)
    claude = _claude(80, NOW + timedelta(hours=2))
    assert weekly.route("claude-opus-5-6", now=NOW, reading=claude,
                        codex_reading=_codex(97, codex_reset)) == ("codex", weekly.CODEX_MODEL)
    assert weekly.route("claude-opus-5-6", now=NOW, reading=claude,
                        codex_reading=_codex(99, codex_reset))[0] == "claude"


# contract-test: tooling
def test_codex_has_no_additional_weekly_reserve():
    assert not dispatch.codex_reserve_reason(_codex(97, NOW + timedelta(hours=96)), NOW)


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
