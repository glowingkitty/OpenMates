#!/usr/bin/env python3
# contract-test-file: tooling
"""Triage gate of scripts/ci_triage_gate.py (tooling test)."""

import json
import sqlite3

import pytest

from scripts import ci_triage_gate as gate


def make_queue(tmp_path, jobs):
    path = tmp_path / "queue.sqlite3"
    db = sqlite3.connect(path)
    db.execute("CREATE TABLE jobs (id TEXT, owner TEXT, mode TEXT, specs TEXT, state TEXT, created REAL, error TEXT)")
    db.executemany("INSERT INTO jobs VALUES (?,?,?,?,?,?,?)", jobs)
    db.commit()
    db.close()
    (tmp_path / "triage-gate.json").write_text('{"enabled": true}')
    return path


def job(job_id, state, created, spec="a.spec.ts", owner="s1", mode="e2e", error="Expected the ready row"):
    return (job_id, owner, mode, json.dumps([spec]), state, created, error)


def test_two_failures_in_a_row_require_a_diagnosis(tmp_path):
    queue = make_queue(tmp_path, [job("j1", "failure", 1), job("j2", "failure", 2)])
    with pytest.raises(ValueError) as refused:
        gate.check(queue, "s1", "e2e", ["a.spec.ts"], "")
    assert "ci_coordinator.py failures j1 j2" in str(refused.value)
    assert "--after-triage" in str(refused.value)


def test_success_other_spec_other_chat_and_daily_do_not_count(tmp_path):
    queue = make_queue(tmp_path, [
        job("j1", "failure", 1), job("j2", "success", 2), job("j3", "failure", 3),
        job("k1", "failure", 4, spec="b.spec.ts"), job("k2", "failure", 5, spec="b.spec.ts"),
        job("o1", "failure", 6, owner="s2"), job("o2", "failure", 7, owner="s2"),
        job("d1", "failure", 8, owner="daily"), job("d2", "failure", 9, owner="daily"),
        job("c1", "cancelled", 10),
    ])
    gate.check(queue, "s1", "e2e", ["a.spec.ts"], "")
    gate.check(queue, "s1", "pytest", ["b.spec.ts"], "")
    gate.check(queue, "daily", "e2e", ["a.spec.ts"], "")
    with pytest.raises(ValueError):
        gate.check(queue, "s2", "e2e", ["a.spec.ts"], "")


def test_note_is_recorded_and_opens_the_gate_for_one_more_attempt(tmp_path):
    jobs = [job("j1", "failure", 1), job("j2", "failure", 2)]
    queue = make_queue(tmp_path, jobs)
    with pytest.raises(ValueError, match="at least"):
        gate.check(queue, "s1", "e2e", ["a.spec.ts"], "flaky")
    cause = "The chat list renders before sync finishes; this run waits for the sync marker."
    gate.check(queue, "s1", "e2e", ["a.spec.ts"], cause, clock=lambda: 3)
    note = json.loads(gate.notes_path(queue).read_text().splitlines()[0])
    assert note["cause"] == cause and note["failed_jobs"] == {"a.spec.ts": ["j1", "j2"]}
    gate.check(queue, "s1", "e2e", ["a.spec.ts"], "")

    db = sqlite3.connect(queue)
    db.execute("INSERT INTO jobs VALUES (?,?,?,?,?,?,?)", job("j3", "failure", 4))
    db.commit()
    db.close()
    # Third failure in a row: the loop brake (owner, 23 Nov) replaces a second pair of attempts.
    with pytest.raises(ValueError, match="Loop brake"):
        gate.check(queue, "s1", "e2e", ["a.spec.ts"], "")


def test_gate_is_off_without_the_switch(tmp_path):
    queue = make_queue(tmp_path, [job("j1", "failure", 1), job("j2", "failure", 2)])
    (tmp_path / "triage-gate.json").unlink()
    gate.check(queue, "s1", "e2e", ["a.spec.ts"], "")


def chat_queue(tmp_path, jobs):
    """Queue inside tmp_path/logs/ci-coordinator so brake records stay inside tmp_path."""
    path = tmp_path / "logs/ci-coordinator"
    path.mkdir(parents=True)
    return make_queue(path, jobs)


def add_failure(queue, key, created):
    db = sqlite3.connect(queue)
    db.execute("INSERT INTO jobs VALUES (?,?,?,?,?,?,?)", job(key, "failure", created))
    db.commit()
    db.close()


def test_loop_brake_after_three_failures_asks_for_a_new_approach_not_the_owner(tmp_path):
    """Owner decision 29 Nov: three identical failures switch the approach; they never ask "keep going?"."""
    queue = chat_queue(tmp_path, [job("j1", "failure", 1), job("j2", "failure", 2)])
    gate.check(queue, "s1", "e2e", ["a.spec.ts"], "the selector waited for a stale toast; now waits for the row",
               clock=lambda: 3)
    add_failure(queue, "j3", 4)
    with pytest.raises(ValueError) as refused:
        gate.check(queue, "s1", "e2e", ["a.spec.ts"], "another long enough cause for the next try")
    text = str(refused.value)
    assert "Loop brake" in text and "failures j1 j2 j3" in text and "--new-approach" in text
    assert "do not ask Marco whether to keep going" in text
    assert "agent_question.py ask" not in text and "--after-owner-answer" not in text
    gate.check(queue, "s1", "e2e", ["a.spec.ts"], "", chat_id="0e18f632-6225-4c90-a83d-dd2ee0ae089d",
               new_approach="Different hypothesis: the worker is never started, check its startup log first.")
    assert not gate.active_brake(tmp_path, "0e18f632-6225-4c90-a83d-dd2ee0ae089d")


def test_a_new_approach_opens_the_brake_once_and_cannot_be_reused(tmp_path):
    queue = make_queue(tmp_path, [job("j1", "failure", 1), job("j2", "failure", 2), job("j3", "failure", 3)])
    with pytest.raises(ValueError, match="at least"):
        gate.check(queue, "s1", "e2e", ["a.spec.ts"], "", new_approach="retry")
    approach = "Same timeout each run; add worker logs and reproduce with one message instead of the full flow."
    gate.check(queue, "s1", "e2e", ["a.spec.ts"], "", new_approach=approach, clock=lambda: 3.5)
    note = json.loads(gate.notes_path(queue).read_text().splitlines()[-1])
    assert note["kind"] == "approach" and note["approach"] == approach
    gate.check(queue, "s1", "e2e", ["a.spec.ts"], "")  # the identical streak and triage count start over
    for n, key in enumerate(("j4", "j5", "j6"), 4):
        add_failure(queue, key, n)
    with pytest.raises(ValueError, match="already tried"):
        gate.check(queue, "s1", "e2e", ["a.spec.ts"], "", new_approach=approach.upper() + "!")
    gate.check(queue, "s1", "e2e", ["a.spec.ts"], "",
               new_approach="Logs show the worker never gets the job; test the queue routing in isolation now.",
               clock=lambda: 7)


def test_cost_cap_stops_after_ten_failures_and_needs_the_owner(tmp_path):
    queue = chat_queue(tmp_path, [job(f"j{n}", "failure", n) for n in range(1, gate.ATTEMPT_CAP + 1)])
    chat = "0e18f632-6225-4c90-a83d-dd2ee0ae089d"
    with pytest.raises(ValueError) as refused:
        gate.check(queue, "s1", "e2e", ["a.spec.ts"], "", chat_id=chat,
                   new_approach="A completely different hypothesis that would normally open the brake.")
    text = str(refused.value)
    assert "Cost cap" in text and "agent_question.py ask" in text and "--after-owner-answer" in text
    assert gate.active_brake(tmp_path, chat)["targets"] == {"a.spec.ts": [f"j{n}" for n in range(1, 11)]}


def test_only_a_verified_owner_answer_opens_the_cost_cap_and_restarts_the_count(tmp_path):
    queue = make_queue(tmp_path, [job(f"j{n}", "failure", n) for n in range(1, gate.ATTEMPT_CAP + 1)])
    with pytest.raises(ValueError) as refused:
        gate.check(queue, "s1", "e2e", ["a.spec.ts"], "", owner_answer="abc", chat_id="c1",
                   verify=lambda receipt, chat: (False, "issued for another chat"))
    assert "not the owner's answer" in str(refused.value)
    seen = []
    gate.check(queue, "s1", "e2e", ["a.spec.ts"], "", owner_answer="abc", chat_id="c1", clock=lambda: 20,
               verify=lambda receipt, chat: seen.append((receipt, chat)) or (True, "VERIFIED"))
    assert seen == [("abc", "c1")]
    notes = [json.loads(line) for line in (tmp_path / "triage-notes.jsonl").read_text().splitlines()]
    assert notes[-1]["kind"] == "owner" and notes[-1]["receipt"] == "abc"
    gate.check(queue, "s1", "e2e", ["a.spec.ts"], "")  # after the answer: no cap, brake or triage due


def test_brake_is_off_with_the_gate_switch_off(tmp_path):
    queue = make_queue(tmp_path, [job("j1", "failure", 1), job("j2", "failure", 2), job("j3", "failure", 3)])
    (tmp_path / "triage-gate.json").write_text('{"enabled": false}')
    gate.check(queue, "s1", "e2e", ["a.spec.ts"], "")


def test_different_diagnostics_break_the_streak(tmp_path):
    queue = make_queue(tmp_path, [
        job("j1", "failure", 1), job("j2", "failure", 2, error="Worker did not start"),
        job("j3", "failure", 3), job("j4", "failure", 4),
    ])
    assert gate.braked_targets(queue, "s1", "e2e", ["a.spec.ts"]) == {}


def test_identical_proof_failures_use_report_evidence(tmp_path):
    path = tmp_path / "logs/ci-coordinator"
    path.mkdir(parents=True)
    queue = make_queue(path, [
        job(key, "failure", n, mode="artifact", error=None) for n, key in enumerate(("j1", "j2", "j3"), 1)
    ])
    for n, key in enumerate(("j1", "j2", "j3"), 1):
        folder = tmp_path / "test-results/ci-runs" / key
        report = folder / "subject/test-results"
        report.mkdir(parents=True)
        (folder / "receipt.json").write_text(json.dumps({
            "mode": "artifact", "state": "failure", "directory": str(folder),
        }))
        (report / "ci-spec-proof.json").write_text(json.dumps({
            "suites": [{"specs": [{"title": "opens preview", "tests": [{
                "status": "unexpected", "results": [{"error": {"message": f"Preview timed out in {n} ms"}}],
            }]}]}],
        }))
    assert gate.braked_targets(queue, "s1", "artifact", ["a.spec.ts"]) == {"a.spec.ts": ["j1", "j2", "j3"]}
