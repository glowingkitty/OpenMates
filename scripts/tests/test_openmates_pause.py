"""OpenMates pauses at <=25% weekly Claude usage left (owner, 6 Dec 2026 18:07)."""
from __future__ import annotations

import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import claude_weekly_model  # noqa: E402 - sibling script
import codex_chats  # noqa: E402 - sibling script
import openmates_pause  # noqa: E402 - sibling script
import owner_usage  # noqa: E402 - sibling script

NOW = datetime(2026, 12, 6, 18, 0, tzinfo=timezone.utc)
RESETS = datetime(2026, 12, 11, 10, 0, tzinfo=timezone.utc)
OPENMATES = "11111111-1111-4111-8111-111111111111"
WORKTREE = "22222222-2222-4222-8222-222222222222"
OTHER = "33333333-3333-4333-8333-333333333333"
CLOUD = "44444444-4444-4444-8444-444444444444"
CODEX_OM = "55555555-5555-4555-8555-555555555555"
CODEX_OTHER = "66666666-6666-4666-8666-666666666666"


def reading(used: float) -> dict:
    return {"used": used, "resets_at": RESETS.isoformat(), "active": used >= 70}


@pytest.fixture
def world(monkeypatch, tmp_path):
    """Transcript folders for OpenMates, one of its worktrees, another project and a sibling with a similar name."""
    root = Path("/home/dev/projects/OpenMates")
    monkeypatch.setattr(openmates_pause, "CANONICAL_ROOT", root)
    projects = tmp_path / "claude-projects"
    for folder, chat in ((root, OPENMATES), (root / ".openmates-agent-worktrees" / "agent-ab12", WORKTREE),
                         (Path("/home/dev/projects/my_project"), OTHER),
                         (Path("/home/dev/projects/OpenMatesCloud"), CLOUD)):
        (projects / openmates_pause._encoded(folder)).mkdir(parents=True, exist_ok=True)
        (projects / openmates_pause._encoded(folder) / f"{chat}.jsonl").write_text("{}\n")
    monkeypatch.setattr(openmates_pause, "CLAUDE_PROJECTS", projects)
    codex = {CODEX_OM: {"cwd": str(root / ".openmates-agent-worktrees" / "agent-cd34")},
             CODEX_OTHER: {"cwd": "/home/dev/projects/my_project"}}
    monkeypatch.setattr(codex_chats, "load", codex.get)
    monkeypatch.setattr(claude_weekly_model, "state_path", lambda: tmp_path / "usage" / "weekly-model.json")
    live = {"used": 76.0}
    monkeypatch.setattr(claude_weekly_model, "current", lambda **_: reading(live["used"]))
    return live


# contract-test: tooling
def test_the_pause_starts_at_25_percent_left_and_ends_at_the_reset():
    assert not openmates_pause.state(reading(74.9), NOW)["paused"]
    assert openmates_pause.state(reading(75.0), NOW)["paused"]
    assert not openmates_pause.state(reading(99.0), RESETS + timedelta(minutes=1))["paused"]
    assert openmates_pause.state({}, NOW) == {"known": False, "paused": False, "left": None, "resets": None}
    why = openmates_pause.reason(reading=reading(76), now=NOW)
    assert why.startswith("OpenMates paused: Claude usage <=25% (24% left)") and "Fri 11 Dec 10:00 UTC" in why
    assert "[override usage: reason]" in why


# contract-test: tooling
def test_status_line_names_the_rule_state():
    assert openmates_pause.status_line(reading(71), NOW) == "OpenMates running: Claude 29% left (pauses at <=25%)"
    assert openmates_pause.status_line(reading(80), NOW) == (
        "OpenMates paused: Claude usage <=25% (20% left); new starts and messages queued until Fri 11 Dec 10:00 UTC")
    assert "unknown" in openmates_pause.status_line({}, NOW)


# contract-test: tooling
def test_only_openmates_chats_are_held(world):
    assert openmates_pause.is_openmates_chat(OPENMATES) and openmates_pause.is_openmates_chat(WORKTREE)
    assert openmates_pause.is_openmates_chat(CODEX_OM)
    assert not any(map(openmates_pause.is_openmates_chat, (OTHER, CLOUD, CODEX_OTHER, "not-a-chat")))
    assert openmates_pause.held(OPENMATES).startswith("OpenMates paused")
    assert openmates_pause.held(OTHER) == "" and openmates_pause.held(CODEX_OTHER) == ""
    world["used"] = 74
    assert openmates_pause.held(OPENMATES) == ""


# contract-test: tooling
def test_the_owner_override_exempts_one_chat(world):
    owner_usage.record(OPENMATES, "release fix", None)
    assert openmates_pause.held(OPENMATES) == "" and openmates_pause.reason(OPENMATES) == ""
    assert openmates_pause.held(WORKTREE).startswith("OpenMates paused")


# contract-test: tooling
def test_running_openmates_chats_are_told_once_per_window(world, monkeypatch, tmp_path):
    import claude_usage_guard as guard

    rows = [{"name": name, "sessionId": cid, "status": "busy"} for name, cid in
            (("om", OPENMATES), ("wt", WORKTREE), ("sh", OTHER))]
    monkeypatch.setattr(guard, "state_dir", lambda: tmp_path / "guard")
    monkeypatch.setattr(guard, "list_background_agents", lambda: rows)
    monkeypatch.setattr(guard, "active_targets", lambda rows, *a, **k: [dict(r, permissionMode="auto") for r in rows])
    monkeypatch.setattr(guard, "log", lambda text: None)
    typed = []
    monkeypatch.setattr(codex_chats, "live", lambda: {CODEX_OM: {}, CODEX_OTHER: {}})
    monkeypatch.setattr(codex_chats, "type_into", lambda cid, text, **kw: typed.append((cid, text)) or "ok")
    sent = []
    deliver = lambda targets, message, root, mode: sent.append((targets[0]["sessionId"], message))  # noqa: E731
    owner_usage.record(WORKTREE, "owner keeps this one running", None)

    told = openmates_pause.tell_running(deliver=deliver, now=NOW)
    assert told == [OPENMATES, CODEX_OM]
    assert [cid for cid, _ in sent] == [OPENMATES] and [cid for cid, _ in typed] == [CODEX_OM]
    message = sent[0][1]
    assert "Finish only the step you are in now" in message and "handover" in message
    assert "worktree_wip.py park" in message and "send no further turns" in message
    assert openmates_pause.tell_running(deliver=deliver, now=NOW) == [] and len(sent) == 1

    world["used"] = 60
    assert openmates_pause.tell_running(deliver=deliver, now=NOW) == []


# contract-test: tooling
def test_dispatch_holds_resumes_and_queues_new_openmates_chats(world, monkeypatch):
    import claude_dispatch

    assert claude_dispatch.resume_chat(OPENMATES, "wake up").startswith("OpenMates paused")
    assert claude_dispatch.resume_codex_chat(CODEX_OM, "wake up").startswith("OpenMates paused")
    monkeypatch.setattr(claude_dispatch, "claude_wait_reason", lambda **_: "")
    monkeypatch.setattr(claude_dispatch, "host_load_guard", SimpleNamespace(gate=lambda _: ""))
    with pytest.raises(claude_dispatch.DispatchError, match="OpenMates paused"):
        claude_dispatch._launch_routed_chat("Kitchen renovation", "Plan it", "claude", claude_dispatch.CLAUDE_MODEL,
                                            "medium", queue_if_unavailable=False)
    opened = []
    monkeypatch.setattr(claude_dispatch, "_open_chat_tab", lambda *a, **k: opened.append(a) or "claude/voice")
    monkeypatch.setattr(claude_dispatch, "admit_new_chat", lambda **_: None)
    assert claude_dispatch._launch_routed_chat("Voice call", "Talk", "claude", claude_dispatch.CLAUDE_MODEL,
                                               "medium", live_voice=True, queue_if_unavailable=False) == "claude/voice"
