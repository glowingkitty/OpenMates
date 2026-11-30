# contract-test-file: tooling
#!/usr/bin/env python3
"""Tests for the global Mac TestFlight queue and the Mac test-verb refusal."""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import mac_testflight_queue as q  # noqa: E402


@pytest.fixture(autouse=True)
def isolated(tmp_path, monkeypatch):
    monkeypatch.setenv("MAC_TESTFLIGHT_QUEUE_DIR", str(tmp_path))
    monkeypatch.setattr(q, "register_waiter", lambda *a, **k: None)
    apps = tmp_path / "apps.json"
    apps.write_text('{"other-app": {"repo": "/srv/other", "release": "scripts/release.sh"}}')
    monkeypatch.setenv("MAC_TESTFLIGHT_APPS", str(apps))


NOTES = "\n".join(f"line {i}" for i in range(5))

def add(app, sha, chat="c"):
    return q.enqueue(app, sha, "dev", chat, NOTES if app == "openmates" else "")


def test_newest_commit_of_same_app_wins_and_older_are_superseded():
    add("openmates", "a" * 40, "c1")
    b = add("openmates", "b" * 40, "c2")
    told = []
    chosen = q.pick_next(lambda chat, key, msg: told.append((chat, msg)))
    assert chosen["id"] == b["id"]
    assert [e["status"] for e in q._load()] == ["superseded", "running"]
    assert told[0][0] == "c1" and "bbbbbbbbbb" in told[0][1]


def test_one_at_a_time_across_apps():
    add("openmates", "a" * 40)
    add("other-app", "b" * 40)
    first = q.pick_next(lambda *a: None)
    assert q.pick_next(lambda *a: None) is None
    q.finish(first["id"], 0, lambda *a: None)
    assert q.pick_next(lambda *a: None)["app"] == "other-app"


def test_work_runs_clean_step_before_build_and_stops_on_failure():
    add("openmates", "a" * 40)
    calls = []

    def runner(argv, env, out):
        calls.append(argv)
        assert env[q.WORKER_ENV] == "1"
        return 0

    assert q.work(runner, lambda *a: None) == 1
    assert len(calls) == 1 and "sync-repo" not in calls[0]
    assert "deploy-latest-testflight" in calls[0] and calls[0][calls[0].index("--commit") + 1] == "a" * 40
    notes = Path(calls[0][calls[0].index("--whats-new-file") + 1])
    assert notes.read_text().strip() == NOTES
    add("openmates", "c" * 40)
    q.work(lambda a, e, o: 3, lambda *a: None)
    assert q._load()[-1]["status"] == "failed"


def test_test_verbs_refused_builds_allowed():
    for verb in ("test-ios", "test-macos", "test-watch", "verify-ios-startup"):
        with pytest.raises(q.QueueError, match="skipped"):
            q.refuse_mac_test(verb)
    with pytest.raises(q.QueueError):
        q.refuse_mac_test("run", "xcodebuild -scheme X test")
    q.refuse_mac_test("build-ios")
    q.refuse_mac_test("run", "xcodebuild -scheme X build")


def test_upload_verbs_only_from_worker(monkeypatch):
    with pytest.raises(q.QueueError, match="queue"):
        q.require_queue_worker("deploy-latest-testflight")
    monkeypatch.setenv(q.WORKER_ENV, "1")
    q.require_queue_worker("deploy-latest-testflight")


# contract-test: tooling
def test_other_apps_come_from_operator_config_and_ship_the_exact_commit(tmp_path, monkeypatch):
    [argv] = q.build_steps("other-app", "c" * 40, "main")
    assert argv[:2] == ["bash", "-c"] and argv[4:] == ["/srv/other", "c" * 40, str(tmp_path / f"other-app-{'c' * 12}"),
                                                    "scripts/release.sh"]
    assert "worktree add --detach" in argv[2] and "trap" in argv[2]
    with pytest.raises(q.QueueError, match="unknown app"):
        q.build_steps("nope", "c" * 40, "main")
    (tmp_path / "apps.json").write_text('{"bad": {"repo": "/x", "release": "../evil.sh"}}')
    with pytest.raises(q.QueueError, match="relative release script"):
        q.other_apps()


# contract-test: tooling
def test_openmates_requests_need_what_to_test_text():
    with pytest.raises(q.QueueError, match="whats-new-file"):
        q.enqueue("openmates", "a" * 40, "dev", "c")
    with pytest.raises(q.QueueError, match="5 non-empty lines"):
        q.enqueue("openmates", "a" * 40, "dev", "c", "one\ntwo")
    assert q._load() == []


def test_run_entry_env_binds_the_entry_chat_not_the_worker_spawner(monkeypatch):
    monkeypatch.setenv("CODEX_THREAD_ID", "spawner-codex")
    monkeypatch.setenv("CLAUDE_CODE_SESSION_ID", "spawner-chat")
    entry = add("openmates", "a" * 40, "chat-b")
    seen = []
    q.run_entry(entry, lambda argv, env, out: seen.append(env) or 0)
    env = seen[0]
    assert env[q.WORKER_ENV] == "1"
    assert env["CLAUDE_SESSION_ID"] == env["CLAUDE_CODE_SESSION_ID"] == "chat-b"
    assert "CODEX_THREAD_ID" not in env and "CODEX_SESSION_ID" not in env
