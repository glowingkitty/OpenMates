# contract-test-file: tooling
"""Chats that die mid-turn are found, resumed once and reported in one alert (2026-11-28)."""

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import chat_crash_watch as crash  # noqa: E402
import claude_idle_chats as lc  # noqa: E402

ROOT = Path("/srv/repo")
NOW = 1_800_000_000.0


def chat(session_id, status="busy", cwd="/srv/repo", children=(), title="Deploy the thing", transcript=""):
    return lc.Chat(pid=hash(session_id) % 50000 + 100, session_id=session_id, name="n", status=status, kind="pane",
                   last_activity=NOW, children=list(children), title=title, cwd=cwd, transcript=transcript)


class Harness:
    def __init__(self, tmp_path):
        self.dir = tmp_path
        self.registry, self.done_ids = {}, set()
        self.resumed, self.sent = [], []
        self.resume_result = "ok"

    def run(self, live, now, dry_run=False):
        return crash.run(self.dir, now, live, root=ROOT, registry=self.registry,
                         done=lambda sid: sid in self.done_ids,
                         resume=lambda sid, prompt, title: self.resumed.append((sid, prompt, title)) or self.resume_result,
                         send=lambda text, chats: self.sent.append((text, chats)) or True, dry_run=dry_run)


@pytest.fixture
def h(tmp_path):
    return Harness(tmp_path)


def test_working_chat_that_vanishes_is_resumed_and_reported_once(h):
    h.run([chat("a"), chat("b", cwd="/srv/repo/.openmates-agent-worktrees/agent-1", title="Push it")], NOW)
    found = h.run([], NOW + 60)
    assert [c.session_id for c in found] == ["a", "b"]
    assert [r[0] for r in h.resumed] == ["a", "b"]
    assert "check the real state" in h.resumed[0][1] and "deploy" in h.resumed[0][1]
    assert len(h.sent) == 1 and h.sent[0][1] == ["a", "b"]
    assert "Push it (b) · Stopped mid-step (resumed" in h.sent[0][0]
    assert "Nothing to do." in h.sent[0][0]
    assert h.run([], NOW + 120) == [] and len(h.sent) == 1  # no repeat alert
    state = json.loads((h.dir / crash.STATE_FILE).read_text())
    assert state["crashed"]["a"]["alerted"] is True


def test_idle_stopped_done_and_still_running_chats_are_no_crash(h):
    h.run([chat("idle", status="idle"), chat("stopped"), chat("done"), chat("alive"), chat("shell", status="shell")], NOW)
    h.registry["stopped"] = {"stopped_at": lc_iso(NOW + 30)}
    h.done_ids.add("done")
    assert h.run([chat("alive"), chat("shell", status="shell")], NOW + 60) == []
    assert h.resumed == [] and h.sent == []


def test_typed_exit_is_no_crash(h, tmp_path):
    transcript = tmp_path / "t.jsonl"
    transcript.write_text(json.dumps({"type": "user", "timestamp": lc_iso(NOW + 20), "message": {
        "content": "<command-name>/exit</command-name>"}}) + "\n")
    h.run([chat("a", transcript=str(transcript))], NOW)
    assert h.run([], NOW + 60) == []


def test_other_project_is_listed_not_resumed_and_repeat_crash_is_not_resumed(h):
    h.run([chat("other", cwd="/home/someone/projects/elsewhere"), chat("mine")], NOW)
    h.run([], NOW + 60)
    assert [r[0] for r in h.resumed] == ["mine"]
    assert "another project's chat" in h.sent[0][0]
    h.run([chat("mine")], NOW + 120)  # resumed process seen at work again
    [again] = h.run([], NOW + 180)
    assert again.outcome.startswith("crashed again") and [r[0] for r in h.resumed] == ["mine"]


def test_failed_resume_is_reported(h):
    h.resume_result = "no free chat slot (cap reached)"
    h.run([chat("a")], NOW)
    [found] = h.run([], NOW + 60)
    assert found.outcome == "not resumed (no free chat slot (cap reached))"
    assert "not resumed" in h.sent[0][0]


def test_dry_run_changes_nothing(h):
    h.run([chat("a")], NOW)
    [found] = h.run([], NOW + 60, dry_run=True)
    assert found.outcome == "would be resumed" and h.resumed == [] and h.sent == []
    assert [c.session_id for c in h.run([], NOW + 120)] == ["a"]  # state was kept for the real pass


def test_shell_status_is_labelled_as_a_running_command():
    wrapper = ("/bin/bash -c source /home/u/.claude/shell-snapshots/snapshot-bash-1.sh 2>/dev/null || true && "
               "eval 'python3 scripts/ci_coordinator.py wait 1486eef6' < /dev/null && pwd -P >| /tmp/x")
    assert lc.state_label(chat("a", status="shell", children=[wrapper])) == \
        "running a shell command: python3 scripts/ci_coordinator.py wait 1486eef6"
    assert lc.state_label(chat("a", status="busy")) == "state is busy"


def lc_iso(ts):
    from datetime import datetime, timezone
    return datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def test_other_project_named_in_saving_json_is_resumed_and_the_note_names_the_oom_kill(h, tmp_path, monkeypatch):
    rules = tmp_path / "saving.json"
    rules.write_text(json.dumps({"crash_resume": ["onesie-patterns"], "keep_today": ["kept1234"]}))
    monkeypatch.setattr(crash, "SAVING", rules)
    kills = {"now": 0}
    monkeypatch.setattr(crash, "oom_kills", lambda sid: kills["now"])
    h.run([chat("seam", cwd="/home/x/projects/onesie-patterns"),
           chat("kept1234", cwd="/home/x/projects/onesie-patterns"),
           chat("else", cwd="/home/x/projects/other")], NOW)
    kills["now"] = 1  # the kernel killed them meanwhile
    h.run([], NOW + 60)
    resumed = {r[0]: r[1] for r in h.resumed}
    assert list(resumed) == ["seam"] and "out-of-memory killer" in resumed["seam"] and "Agents that ran" in resumed["seam"]
