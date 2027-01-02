"""Tooling contracts for the cross-project usage handover."""
from __future__ import annotations

import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import chat_mailbox
import claude_dispatch as dispatch
import claude_usage_guard as guard
import claude_weekly_model as weekly_model
import codex_chats
import codex_usage_handover as handover
import owner_usage

NOW = datetime(2026, 12, 7, tzinfo=timezone.utc)
RESET = NOW + timedelta(days=1)
SOURCE = "11111111-1111-4111-8111-111111111111"
OTHER = "22222222-2222-4222-8222-222222222222"
SUCCESSOR = "33333333-3333-4333-8333-333333333333"


def codex_reading(used, reset=RESET):
    return {"known": True, "weekly": {"used_percent": used, "resets_at": reset.isoformat()}}


def claude_reading(used, reset=RESET):
    return {"used": used, "resets_at": reset.isoformat()}


@pytest.fixture(autouse=True)
def isolate_usage(tmp_path, monkeypatch):
    monkeypatch.setenv("OPENMATES_USAGE_GUARD_DIR", str(tmp_path / "usage"))
    monkeypatch.setattr(handover, "ROOT", tmp_path)
    monkeypatch.setattr(handover.handoff, "canonical_root", lambda: tmp_path)


# contract-test: tooling
def test_threshold_retries_a_busy_composer_without_contacting_overridden_chats():
    directory = guard.state_dir()
    calls = []
    used = 98.9

    def send(chat, message, *, preserve_input):
        assert preserve_input and "existing worktree" in message and "test commands" in message
        calls.append(chat)
        return "has an unsent draft" if len(calls) == 1 else "ok"

    codex = SimpleNamespace(usage=lambda: codex_reading(used),
                            live=lambda: {SOURCE: {}, OTHER: {}}, type_into=send)
    owner_usage.record(OTHER, "keep this incident chat on Codex", None)
    assert guard.run_codex_check(False, 90, 24, directory, NOW, codex) == "near_reset"
    used = 99
    assert guard.run_codex_check(True, 90, 24, directory, NOW, codex) == "handover"
    assert not calls
    for _ in range(3):
        assert guard.run_codex_check(False, 90, 24, directory, NOW, codex) == "handover"
    assert calls == [SOURCE, SOURCE]


# contract-test: tooling
def test_voice_floor_and_either_provider_reset(monkeypatch):
    entry = {"window": RESET.isoformat()}
    assert handover.available_engine(entry, claude_reading(94.9), codex_reading(99), NOW) == "claude"
    assert not handover.available_engine(entry, claude_reading(95), codex_reading(99), NOW)
    assert not handover.available_engine(entry, {}, codex_reading(99), NOW)
    after = RESET + timedelta(minutes=5)
    new_reset = RESET + timedelta(days=7)
    assert handover.available_engine(entry, claude_reading(95, new_reset), codex_reading(2, new_reset), after) == "codex"
    assert handover.available_engine(entry, claude_reading(2, after + timedelta(days=7)),
                                     codex_reading(99), after) == "claude"
    exhausted = {**codex_reading(2, new_reset),
                 "five_hour": {"used_percent": 100, "resets_at": (after + timedelta(hours=4)).isoformat()}}
    assert not handover.available_engine(entry, claude_reading(95, new_reset), exhausted, after)
    same_claude_window = {**entry, "claude_window": RESET.isoformat()}
    assert not handover.available_engine(same_claude_window, claude_reading(94), codex_reading(99), NOW)
    codex_first = {**entry, "claude_window": (RESET + timedelta(minutes=2)).isoformat()}
    assert handover.available_engine(codex_first, claude_reading(1, new_reset),
                                     codex_reading(2, new_reset), after) == "codex"

    claude_reset_first = {**entry, "claude_window": (RESET - timedelta(days=1)).isoformat()}
    assert handover.available_engine(claude_reset_first, claude_reading(1, new_reset),
                                     codex_reading(2, new_reset), after) == "codex"

    monkeypatch.setattr(weekly_model, "current", lambda **_: claude_reading(95))
    assert "5% hard stop" in dispatch.claude_wait_reason(reserve_exempt=True, floor=1)
    assert not dispatch.claude_wait_reason(live_voice=True, reserve_exempt=True)
    assert not dispatch.claude_wait_reason(reserve_exempt=True, floor=owner_usage.start_floor("incident", None))
    owner_usage.record(OTHER, "", 1)
    payload = {"hook_event_name": "UserPromptSubmit", "session_id": OTHER}
    assert "5% hard stop" in chat_mailbox._usage_prompt_refusal(payload)
    owner_usage.record(OTHER, "override the voice reserve", 1)
    assert not chat_mailbox._usage_prompt_refusal(payload)


# contract-test: tooling
def test_only_the_queued_source_exits_then_exact_workspace_launches_once(monkeypatch, tmp_path):
    directory = guard.state_dir()
    worktree = tmp_path / "existing-worktree"
    worktree.mkdir()
    note = worktree / "handover.md"
    note.write_text(handover.handoff.NOTE_TEMPLATE)
    entry = {"state": "ready", "window": RESET.isoformat(), "worktree": str(worktree), "note": str(note),
             "session": "", "task": "", "head": "saved", "branch": "existing-branch", "terminal": "project-session",
             "title": "Project support", "successor": SUCCESSOR, "checkpoint": "saved"}
    queue_entry = handover.queue() / f"{SOURCE}.json"
    guard._write_json(queue_entry, entry)
    live = {SOURCE}
    launched = []
    notes = []

    def zellij(*args):
        if "query-tab-names" in args:
            return subprocess.CompletedProcess(args, 0, stdout="")
        launched.append(args)
        return subprocess.CompletedProcess(args, 0)

    monkeypatch.setattr(handover.handoff, "source_running", live.__contains__)
    monkeypatch.setattr(dispatch, "_zellij", zellij)
    monkeypatch.setattr(handover, "git", lambda _, *args: "existing-branch" if "--abbrev-ref" in args else "saved")
    monkeypatch.setattr(dispatch.host_load_guard, "gate", lambda _: "")
    monkeypatch.setattr(dispatch, "admit_new_chat", lambda: None)
    monkeypatch.setattr(weekly_model, "current", lambda **_: claude_reading(96))
    monkeypatch.setattr(weekly_model, "push", lambda note: notes.append(note) or "")
    handover.drain(codex_reading(99), NOW, directory, False)
    assert not launched and handover.usage_handover_pending(str(worktree))
    live.clear()
    handover.drain(codex_reading(99), NOW, directory, False)
    assert not launched and handover.usage_handover_pending(str(worktree))
    after_reset = RESET + timedelta(minutes=1)
    monkeypatch.setattr(weekly_model, "current", lambda **_: claude_reading(2, RESET + timedelta(days=7)))
    handover.drain(codex_reading(99), after_reset, directory, False)
    handover.drain(codex_reading(99), after_reset, directory, False)
    assert len(launched) == len(notes) == 1
    command = launched[0]
    assert command[:4] == ("--session", "project-session", "action", "new-tab")
    assert command[command.index("--cwd") + 1] == str(worktree)
    assert command[command.index("--session-id") + 1] == SUCCESSOR
    assert str(note) in command[-1]
    result = guard._read_json(queue_entry)
    assert (result["state"], result["engine"], result["notified"]) == ("launched", "claude", True)
    assert not handover.usage_handover_pending(str(worktree))


# contract-test: tooling
def test_reaper_does_not_schedule_a_reset_wake_for_handed_over_codex(monkeypatch):
    now = NOW.timestamp()
    monkeypatch.setattr(codex_chats, "live", lambda: {SOURCE: {"pid": 99}})
    monkeypatch.setattr(codex_chats, "turn_activity", lambda _: (now - 1000, "idle"))
    monkeypatch.setattr(codex_chats, "turn_end", lambda _: (0, "idle", codex_chats.USAGE_LIMIT_ERROR))
    monkeypatch.setattr(codex_chats, "last_times", lambda _: (now - 1000, now - 1200))
    marker = {"kind": "✅", "ts": now - 1000, "source": "chat_compaction_handoff"}
    stopped = codex_chats.reap(lambda *_: marker, 1, {SOURCE}, now, act=False, can_suspend=lambda *_: True, ready={SOURCE})
    assert stopped == [{"chat_id": SOURCE, "pid": 99, "why": "handed over", "archived": True}]


# contract-test: tooling
def test_managed_session_checkpoints_and_binds_the_same_worktree(monkeypatch, tmp_path):
    import sessions
    import worktree_wip

    worktree = tmp_path / "existing-session"
    worktree.mkdir()
    note = worktree / "handover.md"
    note.write_text(handover.handoff.NOTE_TEMPLATE)
    path = handover.queue() / f"{SOURCE}.json"
    guard._write_json(path, {"state": "offered", "window": RESET.isoformat()})
    monkeypatch.setattr(codex_chats, "load", lambda _: {"title": "Project support", "cwd": str(tmp_path)})
    monkeypatch.setattr(codex_chats, "live", lambda: {SOURCE: {"pid": 99}})
    monkeypatch.setattr(codex_chats, "_proc_env", lambda _: {"ZELLIJ_SESSION_NAME": "project"})
    monkeypatch.setattr(handover.handoff, "_find_session", lambda _: "1234")
    monkeypatch.setattr(handover.handoff, "_find_task", lambda _: "")
    monkeypatch.setattr(worktree_wip, "session_worktrees",
                        lambda: [{"session_id": "1234", "path": str(worktree), "chat_id": SOURCE}])
    monkeypatch.setattr(worktree_wip, "snapshot", lambda row, reason, push: {"commit": "checkpoint"})
    values = {"--show-toplevel": str(worktree), "HEAD": "head"}
    monkeypatch.setattr(handover, "git",
                        lambda _, *args: "existing-branch" if "--abbrev-ref" in args else values[args[-1]])

    handover.ready(SOURCE, worktree, note, "")
    entry = guard._read_json(path)
    assert entry["checkpoint"] == "checkpoint" and entry["worktree"] == str(worktree)
    operations = []
    monkeypatch.setattr(sessions, "release_archived_agent_bindings", lambda ids: operations.append(("release", ids)))
    monkeypatch.setattr(sessions, "bind_agent_task_session",
                        lambda sid, successor, **kw: operations.append(("bind", sid, successor, kw)))
    monkeypatch.setattr(dispatch, "_zellij",
                        lambda *args: operations.append(args) or subprocess.CompletedProcess(args, 0, stdout=""))
    assert handover.launch(SOURCE, entry, "claude")
    assert operations[1:3] == [
        ("release", {SOURCE}),
        ("bind", "1234", entry["successor"], {"expected_worktree": str(worktree), "previous_owner_stopped": True}),
    ]
    assert operations[3][operations[3].index("--cwd") + 1] == str(worktree)


# contract-test: tooling
def test_task_claim_refused_for_host_leaves_it_to_the_successor(monkeypatch):
    task = {"status": "open", "primary_chat_id": "", "external_chat": None}
    monkeypatch.setattr(handover.handoff, "task_cli", lambda *a, **k: SimpleNamespace(returncode=1, stdout="", stderr=""))
    monkeypatch.setattr(handover.handoff, "_reply", lambda _: {"task": task})
    monkeypatch.setattr(handover.handoff, "_external_link", lambda _: "")
    refused = SimpleNamespace(returncode=1, stdout='{"error":{"message":"Only the owning Claude Code session can claim a Task."}}', stderr="")
    calls = iter([SimpleNamespace(returncode=0, stdout="{}", stderr=""), refused])
    monkeypatch.setattr(handover.handoff, "task_cli", lambda *a, **k: next(calls))
    assert handover.prepare_task(SOURCE, {"task": "t", "successor": SUCCESSOR}) == "claim"
    other = SimpleNamespace(returncode=1, stdout="boom", stderr="")
    monkeypatch.setattr(handover.handoff, "task_cli", lambda *a, **k: other)
    with pytest.raises(ValueError):
        handover.prepare_task(SOURCE, {"task": "t", "successor": SUCCESSOR})
