"""Contract checks for the shared Discord completion sender."""
# contract-test-file: tooling

import json
import sqlite3
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import agent_question as sender  # noqa: E402
import push_completion as policy  # noqa: E402


CHAT = "a18d37f9-6cc2-4c6c-9412-f7e767b58870"


@pytest.fixture
def state(tmp_path, monkeypatch):
    state = tmp_path / "logs/claude-chat-lifecycle"
    state.mkdir(parents=True)
    (tmp_path / ".claude").mkdir()
    (tmp_path / ".claude/sessions.json").write_text(json.dumps({
        "sessions": {"aa11": {"agent_task_id": CHAT}},
    }))
    monkeypatch.setenv("OPENMATES_CANONICAL_ROOT", str(tmp_path))
    monkeypatch.setenv("OPENMATES_CHAT_LIFECYCLE_DIR", str(state))
    monkeypatch.setenv("CLAUDE_CODE_SESSION_ID", CHAT)
    monkeypatch.setenv("CLAUDE_CHAT_TITLE", "Delivery settings")
    monkeypatch.setattr(policy, "check_background", lambda *_: None)
    monkeypatch.setattr(policy, "linked_tasks", lambda *_: [{"status": "done", "short_id": "TASK-1"}])
    return tmp_path, state


def done(*args):
    return sender.main(["done", "--summary", "Delivery settings are ready.", *args])


def assert_refused(capsys, match, **kwargs):
    assert done("--verification", "Checked on dev.", *kwargs.get("extra", [])) == 1
    assert match in capsys.readouterr().err


def test_registered_wait_refuses_force_and_actual_send(state, capsys, monkeypatch):
    root, lifecycle = state
    policy.claude_chat_waiters.add(lifecycle, CHAT, "background", "The release proof")
    monkeypatch.setattr(sender, "webhook", lambda *_: pytest.fail("delivery attempted"))
    assert_refused(capsys, "still has a registered wait", extra=["--force", "--urgent"])
    assert not sender.marker_path(root, CHAT).exists()


def test_active_ci_refuses_done(state, capsys):
    root, _ = state
    queue = root / "logs/ci-coordinator/queue.sqlite3"
    queue.parent.mkdir()
    with sqlite3.connect(queue) as db:
        db.execute("CREATE TABLE jobs (id, owner, mode, state, created)")
        db.execute("INSERT INTO jobs VALUES ('one', 'aa11', 'e2e', 'running', 1)")
    assert_refused(capsys, "active check", extra=["--dry-run"])


def test_dirty_workspace_refuses_done(state, capsys):
    root, _ = state
    (root / ".claude/sessions.json").write_text(json.dumps({
        "sessions": {"aa11": {"agent_task_id": CHAT, "workspace_state": "changes_pending"}},
    }))
    assert_refused(capsys, "changes waiting to be deployed", extra=["--dry-run"])


def test_running_background_refuses_done(state, capsys, monkeypatch):
    def running(*_):
        raise policy.Incomplete("A background command is still running.")

    monkeypatch.setattr(policy, "check_background", running)
    assert_refused(capsys, "background command", extra=["--dry-run"])


def test_status_line_refresh_is_not_a_background_command(monkeypatch):
    import claude_idle_chats

    tree = {10: [11, 12], 12: [13]}
    argv = {11: ["/bin/sh", "-c", "python3 /repo/scripts/claude_usage_statusline.py"],
            12: ["/bin/sh", "-c", "python3 /repo/scripts/claude_usage_statusline.py"],
            13: ["python3", "/repo/scripts/claude_usage_statusline.py"]}

    class FakePath(type(policy.Path())):
        def read_text(self, *args, **kwargs):
            parts = self.parts
            if parts[:2] == ("/", "proc") and parts[-1] == "children":
                return " ".join(map(str, tree.get(int(parts[2]), [])))
            return super().read_text(*args, **kwargs)

    monkeypatch.setattr(policy, "Path", FakePath)
    monkeypatch.setattr(claude_idle_chats, "_cmdline_args", lambda pid: argv.get(pid, []))
    assert not policy.other_commands(10)
    argv[11] = ["sleep", "600"]
    assert policy.other_commands(10)


def test_live_task_and_private_verification_required(state, capsys, monkeypatch):
    monkeypatch.setattr(policy, "linked_tasks", lambda *_: [{"status": "todo", "short_id": "TASK-2"}])
    assert_refused(capsys, "Mark TASK-2 done", extra=["--dry-run"])
    assert done("--dry-run") == 1
    assert "--verification" in capsys.readouterr().err


def test_verified_completion_preview_and_progress_refusal(state, capsys):
    assert done("--dry-run", "--verification", "private deploy evidence") == 0
    assert capsys.readouterr().out.strip() == "[repo] Delivery settings — ✅ Delivery settings are ready."
    assert sender.main(["done", "--summary", "Step 2 done, now testing.", "--dry-run"]) == 1
    assert "Put progress and next steps" in capsys.readouterr().err


def test_parked_is_separate_and_requires_a_blocker(state, capsys):
    _, lifecycle = state
    args = ["parked", "--summary", "Delivery will wait for tomorrow.", "--why-notify", "Marco expects it", "--dry-run"]
    assert sender.main(args) == 1
    assert "Register what will resume" in capsys.readouterr().err
    policy.claude_chat_waiters.add(lifecycle, CHAT, "background", "Usage reset")
    assert sender.main(args) == 0
    assert capsys.readouterr().out.strip() == "[repo] Delivery settings — ⏸️ Delivery will wait for tomorrow."
    assert done("--paused-until", "tomorrow", "--dry-run") == 1
    assert "Use parked" in capsys.readouterr().err


def test_queued_completion_is_rechecked_before_network(state, monkeypatch):
    root, lifecycle = state
    sender.enqueue(root, {"message": "✅ Delivery settings: Delivery settings are ready.", "title": "Delivery settings",
                          "kind": "done", "chat_id": CHAT, "due": 1, "verification": "Checked on dev.",
                          "asks": "Delivery settings are ready."})
    policy.claude_chat_waiters.add(lifecycle, CHAT, "background", "The next requested check")
    assert sender.flush(root, 2, post=lambda **_: pytest.fail("posted")) == []
    assert not sender.marker_path(root, CHAT).exists()


@pytest.fixture
def git_project(state, tmp_path, monkeypatch):
    import subprocess

    root, _ = state
    project = tmp_path / "private-project"
    project.mkdir()

    def git(*args):
        return subprocess.check_output(["git", "-C", str(project), *args], text=True).strip()

    git("init", "--quiet")
    git("config", "user.email", "test@example.org")
    git("config", "user.name", "Test")
    git("commit", "--quiet", "--allow-empty", "-m", "Finished work")
    merged = git("rev-parse", "HEAD")
    git("update-ref", "refs/remotes/origin/main", merged)
    git("commit", "--quiet", "--allow-empty", "-m", "Unmerged work")
    unmerged = git("rev-parse", "HEAD")
    config = root / policy.PROJECTS
    config.parent.mkdir(parents=True)
    config.write_text(json.dumps({str(project): "origin/main"}))
    monkeypatch.setattr(policy, "chat_workspace", lambda _: project / ".local/removed-worktree")
    monkeypatch.setattr(policy, "linked_tasks", lambda *_: pytest.fail("queried OpenMates Tasks"))
    return merged, unmerged


def test_git_project_completion_checks_merged_revision_and_proof(state, git_project, capsys):
    merged, unmerged = git_project
    assert done("--dry-run", "--merged-revision", merged) == 1
    assert "--verification" in capsys.readouterr().err
    assert_refused(capsys, "Use --merged-revision", extra=["--dry-run"])
    assert_refused(capsys, "supplied commit is not on origin/main",
                   extra=["--dry-run", "--merged-revision", unmerged])
    assert done("--dry-run", "--verification", "Tests passed.", "--merged-revision", merged) == 0
    assert "[repo] Delivery settings — ✅" in capsys.readouterr().out


def test_git_project_completion_still_checks_waits(state, git_project, capsys):
    _, lifecycle = state
    policy.claude_chat_waiters.add(lifecycle, CHAT, "background", "Release verification")
    assert_refused(capsys, "still has a registered wait",
                   extra=["--dry-run", "--merged-revision", git_project[0], "--force"])


def test_platform_evidence_receives_the_reported_release_revision(tmp_path, monkeypatch):
    connector = tmp_path / "projects/openmates-dev-mcp/chat_completion.py"
    connector.parent.mkdir(parents=True)
    connector.touch()
    monkeypatch.setattr(policy.Path, "home", lambda: tmp_path)
    calls = []

    def run(command, **kwargs):
        calls.append((command, kwargs["env"]["OPENMATES_CHAT_ID"]))
        return policy.subprocess.CompletedProcess(command, 0)

    monkeypatch.setattr(policy.subprocess, "run", run)
    policy.check_platform_evidence(CHAT, tmp_path, "a" * 40)
    assert calls == [(["python3", str(connector), "check-repo", str(tmp_path), "a" * 40], CHAT)]


def test_git_project_queued_completion_rechecks_merged_commit(state, git_project, monkeypatch):
    root, _ = state
    merged, unmerged = git_project
    for revision in (merged, unmerged):
        sender.enqueue(root, {"message": "✅ Delivery settings: Delivery settings are ready.",
                              "title": "Delivery settings", "kind": "done", "chat_id": CHAT, "due": 1,
                              "verification": "Tests passed.", "merged_revision": revision,
                              "asks": "Delivery settings are ready."})
    monkeypatch.setattr(sender, "webhook", lambda _: "https://example.org/hook")
    posted = []
    assert len(sender.flush(root, 2, post=lambda **kw: posted.append(kw) or {"id": "test"})) == 1
    assert len(posted) == 1


def test_unknown_workspace_cannot_replace_openmates_task_with_git_revision(state, git_project, capsys, monkeypatch):
    monkeypatch.setattr(policy, "chat_workspace", lambda _: None)
    monkeypatch.setattr(policy, "linked_tasks", lambda _: [])
    assert_refused(capsys, "Link the Task to this chat",
                   extra=["--dry-run", "--merged-revision", git_project[0]])
