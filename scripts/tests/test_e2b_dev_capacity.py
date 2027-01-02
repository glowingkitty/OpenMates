#!/usr/bin/env python3
# contract-test-file: tooling
"""Contracts for the dev E2B cap: 70% of the team limit, queue, daily budget, overrides.

Scope: local slot files and ledger only; no E2B key or network.
Run: python3 -m pytest scripts/tests/test_e2b_dev_capacity.py
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import e2b_dev_capacity as cap  # noqa: E402 - scripts/ is added to sys.path above


@pytest.fixture(autouse=True)
def state(tmp_path: Path, monkeypatch) -> Path:
    monkeypatch.setattr(cap.host_load_guard, "state_dir", lambda: tmp_path)
    for name, _ in cap.ENV_OVERRIDES.values():
        monkeypatch.delenv(name, raising=False)
    monkeypatch.delenv("OPENMATES_CHAT_ID", raising=False)
    monkeypatch.delenv("CLAUDE_CODE_SESSION_ID", raising=False)
    monkeypatch.setattr(cap, "admission", lambda label: False)  # the local rule, unless a test sets one
    return tmp_path


def test_the_coordinators_pools_are_taken_in_order(monkeypatch) -> None:
    monkeypatch.setattr(cap, "admission", lambda label: [("openmates", 2), ("other", 1)])
    taken = [cap.try_acquire(f"j{n}") for n in range(4)]
    assert [slot is not None for slot in taken] == [True, True, True, False]
    assert [json.loads(p.read_text())["pool"] for p in sorted(cap.capacity_dir().glob("slot-*.lock"))] == [
        "openmates", "openmates", "other"]
    for slot in taken[:3]:
        slot.release()


def test_the_coordinator_says_wait(monkeypatch) -> None:
    monkeypatch.setattr(cap, "admission", lambda label: None)
    monkeypatch.setattr(cap, "POLL_SECONDS", 0.01)
    assert cap.try_acquire("x") is None
    assert cap.acquire("x", timeout=0.03) is None


def test_admission_reads_the_rust_answer(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.undo()
    fake = tmp_path / "devhost"
    fake.write_text("#!/bin/sh\necho '{\"pools\": [{\"pool\": \"other\", \"places\": 20}]}'\n")
    fake.chmod(0o755)
    monkeypatch.setattr(cap, "DEVHOST", fake)
    assert cap.admission("t") == [("other", 20)]
    fake.write_text("#!/bin/sh\necho '{\"wait\": \"full\"}'; exit 75\n")
    assert cap.admission("t") is None
    fake.write_text("#!/bin/sh\nexit 2\n")
    assert cap.admission("t") is False
    monkeypatch.setattr(cap, "DEVHOST", tmp_path / "missing")
    assert cap.admission("t") is False


def test_dev_share_is_seventy_percent_of_the_pro_limit() -> None:
    config = cap.settings()
    assert config.team_concurrency_limit == 100
    assert config.dev_slots == 70


def test_limit_is_configurable_by_file_and_env(state: Path, monkeypatch) -> None:
    (state / "e2b-dev-capacity.json").write_text(json.dumps({"team_concurrency_limit": 600}))
    assert cap.settings().dev_slots == 420
    monkeypatch.setenv("OPENMATES_E2B_DEV_SHARE", "0.5")
    assert cap.settings().dev_slots == 300


def test_cap_is_enforced_and_the_queue_times_out(monkeypatch) -> None:
    monkeypatch.setenv("OPENMATES_E2B_TEAM_LIMIT", "3")  # 70% of 3 -> 2 dev slots
    monkeypatch.setattr(cap, "POLL_SECONDS", 0.01)
    first, second = cap.try_acquire("a"), cap.try_acquire("b")
    assert first and second
    assert cap.try_acquire("c") is None
    messages = []
    assert cap.acquire("c", timeout=0.05, announce=messages.append) is None
    assert "waiting in the E2B queue" in messages[0]
    assert len(cap.status()["running"]) == 2
    first.release()
    third = cap.acquire("c", timeout=1)
    assert third is not None
    second.release()
    third.release()


def test_daily_budget_stops_new_runs(monkeypatch) -> None:
    monkeypatch.setenv("OPENMATES_E2B_DAILY_BUDGET_USD", "0.03")
    assert cap.budget_exhausted() is None
    cost = cap.record_spend(240, 8, 8192)  # a 4-minute cargo test at 8 vCPU / 8 GiB
    assert cost == pytest.approx(240 * (8 * 0.000014 + 8 * 0.0000045))
    assert cap.spent_today()["runs"] == 1
    assert cap.budget_exhausted() is not None


def test_one_project_holds_at_most_half_of_the_dev_slots(state: Path, monkeypatch) -> None:
    monkeypatch.setenv("OPENMATES_E2B_TEAM_LIMIT", "10")  # 7 dev slots, 3 per project
    monkeypatch.setattr(cap, "caller_project", lambda cwd=None: "alpha")
    held = [cap.try_acquire(f"a{n}") for n in range(4)]
    assert [slot is not None for slot in held] == [True, True, True, False]
    monkeypatch.setattr(cap, "caller_project", lambda cwd=None: "beta")
    assert cap.try_acquire("b0") is not None


def test_priority_chats_get_reserved_slots_and_no_project_cap(state: Path, monkeypatch) -> None:
    monkeypatch.setenv("OPENMATES_E2B_TEAM_LIMIT", "10")
    monkeypatch.setattr(cap, "caller_project", lambda cwd=None: "alpha")
    others = [cap.try_acquire(f"a{n}") for n in range(3)]
    monkeypatch.setattr(cap, "caller_project", lambda cwd=None: "beta")
    others += [cap.try_acquire(f"b{n}") for n in range(3)]
    monkeypatch.setattr(cap, "caller_project", lambda cwd=None: "gamma")
    others += [cap.try_acquire("c0")]
    assert all(others) and cap.try_acquire("c1") is None  # the dev share is full
    (state / "e2b-priority.json").write_text(json.dumps({"chats": ["79d51c2f"]}))
    monkeypatch.setenv("CLAUDE_CODE_SESSION_ID", "79d51c2f-aaaa")
    slot = cap.try_acquire("payments")
    assert slot is not None and slot.index >= 7


def test_project_comes_from_the_working_directory() -> None:
    assert cap.caller_project("/home/superdev/projects/alpha-feature-worktree/x") == "alpha"
    assert cap.caller_project("/home/superdev/projects/OpenMates/.openmates-agent-worktrees/a") == "openmates"


def test_priority_chats_are_not_stopped_by_the_daily_budget(state: Path, monkeypatch) -> None:
    monkeypatch.setenv("OPENMATES_E2B_DAILY_BUDGET_USD", "0")
    assert cap.budget_exhausted()
    (state / "e2b-priority.json").write_text(json.dumps({"chats": ["79d51c2f"]}))
    monkeypatch.setenv("CLAUDE_CODE_SESSION_ID", "79d51c2f-aaaa")
    assert cap.budget_exhausted() is None
