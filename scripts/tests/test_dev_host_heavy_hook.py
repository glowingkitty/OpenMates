#!/usr/bin/env python3
# contract-test-file: tooling
"""Contracts for the host-wide dev-host build/test hook (scripts/dev_host_heavy_hook.py).

Every project's chats (Claude and Codex) run it; builds and test suites are refused before
they start, with the E2B route for that project, and each refusal is logged.
Run: python3 -m pytest scripts/tests/test_dev_host_heavy_hook.py
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))

import dev_host_heavy_hook as hook  # noqa: E402 - path set up above


@pytest.fixture()
def repo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    root = tmp_path / "onesies"
    root.mkdir()
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    monkeypatch.setenv("OPENMATES_HOST_LOAD_STATE_DIR", str(tmp_path / "state"))
    monkeypatch.setattr(hook.heavy_local_guard, "restricted_dev_host", lambda: True)
    return root


def payload(command: str, cwd: Path, tool: str = "Bash") -> dict:
    return {"tool_name": tool, "tool_input": {"command": command}, "cwd": str(cwd), "session_id": "chat-1"}


@pytest.mark.parametrize("command", [
    "npx playwright test tests/a.spec.ts",
    "pytest -q",
    "cargo build -p shop",
    "rtk cargo test",
    "pnpm build",
    "node ./node_modules/.bin/vite --port 5328",
    "vercel build",
    "npx vercel --cwd web build --prod",
    "trunk build --release",
    "bash ops/build-vercel-preview.sh",
    "bash -e ops/build-vercel-preview.sh",
    "./ops/build-vercel-preview.sh",
    "cd ops && sh build.sh",
])
def test_builds_and_tests_are_refused_in_any_project(repo: Path, command: str) -> None:
    code, message = hook.decide(payload(command, repo))
    assert code == 2
    assert "never run on the dev server" in message
    assert f"e2b-run --cwd {repo} -- " in message
    events = [json.loads(line) for line in (repo.parent / "state" / "events.jsonl").read_text().splitlines()]
    assert events[-1]["event"] == "dev_host_heavy_blocked"
    assert events[-1]["chat"] == "chat-1" and events[-1]["project"] == "onesies"


@pytest.mark.parametrize("command", ["git status", "ls -la", "python3 scripts/e2b_repo_run.py --repo . "
                                     "--sandbox-root /w -- pytest -q", "cargo fmt", "rtk gain"])
def test_light_commands_and_e2b_launchers_pass(repo: Path, command: str) -> None:
    assert hook.decide(payload(command, repo)) == (0, "")


def test_deploying_a_finished_build_and_scripts_that_use_e2b_pass(repo: Path) -> None:
    (repo / "ops").mkdir()
    (repo / "ops/build-remote.sh").write_text("#!/bin/sh\nexec e2b-run -- cargo build\n")
    (repo / "ops/build-local.sh").write_text("#!/bin/sh\n# run me with e2b-run\ncargo build\n")
    for command in ("vercel deploy --prebuilt --yes", "vercel ls", "bash ops/build-remote.sh", "bash -n ops/build-local.sh",
                    "cat ops/build-local.sh", "bash ops/deploy.sh",
                    "e2b-run -- bash ops/build-local.sh"):
        assert hook.decide(payload(command, repo)) == (0, ""), command
    assert hook.decide(payload("bash ops/build-local.sh", repo))[0] == 2


def test_other_tools_and_other_hosts_pass(repo: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    assert hook.decide(payload("pytest", repo, tool="Read")) == (0, "")
    monkeypatch.setattr(hook.heavy_local_guard, "restricted_dev_host", lambda: False)
    assert hook.decide(payload("pytest", repo)) == (0, "")


def test_route_gives_one_e2b_command_in_every_project(repo: Path) -> None:
    (repo / "scripts").mkdir()
    (repo / "scripts" / "e2b.sh").write_text("#!/bin/sh\n")
    assert "e2b-run --cwd" in hook.decide(payload("cargo build -p x", repo))[1]
    assert "apple_ci_queue.py request onesies" in hook.decide(payload("xcodebuild test", repo))[1]
    assert "/home/superdev/projects/openmates-dev-mcp/apple_ci_queue.py" in hook.decide(payload("xcodebuild test", repo))[1]


def test_a_worktree_is_named_after_its_project(repo: Path, tmp_path: Path) -> None:
    for args in (["commit", "-q", "--allow-empty", "-m", "start"], ["worktree", "add", "-q", str(tmp_path / "wt-reach")]):
        subprocess.run(["git", "-C", str(repo), "-c", "user.name=t", "-c", "user.email=t@example.org", *args], check=True)
    assert "apple_ci_queue.py request onesies" in hook.decide(payload("xcodebuild test", tmp_path / "wt-reach"))[1]
    events = [json.loads(line) for line in (tmp_path / "state" / "events.jsonl").read_text().splitlines()]
    assert events[-1]["project"] == "onesies"


def test_bad_payload_never_blocks() -> None:
    result = subprocess.run([sys.executable, str(SCRIPTS / "dev_host_heavy_hook.py")], input="not json",
                            text=True, capture_output=True, check=False)
    assert result.returncode == 0


# TASK-3137: toolchains of the host's other projects and project wrapper scripts
# (a sibling project's scripts/cargo.sh test ran locally and was only stopped after it started).
@pytest.mark.parametrize("command", [
    "timeout 900 scripts/cargo.sh test -p example-server --lib storage 2>&1 | tail -12",
    "./scripts/npm.sh run build",
    "bun test", "bun run build", "deno test", "go test ./...", "go build ./cmd/x",
    "make test", "make", "just build", "python3 -m unittest discover", "tox -e py312",
    "./gradlew test", "mvn package", "pio run -e esp32", "cmake --build build", "ninja -C build",
])
def test_other_toolchains_and_wrappers_are_refused(repo: Path, command: str) -> None:
    code, message = hook.decide(payload(command, repo))
    assert code == 2 and "BLOCKED" in message, command


@pytest.mark.parametrize("command", [
    "scripts/cargo.sh fmt", "bun install", "go mod tidy", "go version", "make -C docs help",
    "pio device list", "cmake -S . -B build", "task list", "scripts/e2b.sh cargo test",
    "python3 ~/projects/OpenMates/scripts/e2b_repo_run.py --repo . -- go test ./...",
    "python3 scripts/heavy_slot.py run -- make test",
    "e2b-run -- npm test", "e2b-run --cwd web -- 'pnpm build && pnpm test'", "which swift && swift --version",
])
def test_light_commands_and_remote_runners_stay_allowed(repo: Path, command: str) -> None:
    assert hook.decide(payload(command, repo)) == (0, ""), command


def test_wake_guard_passes_the_payload_to_devhost_and_refuses_on_exit_2(monkeypatch):
    calls = []

    def fake_run(argv, **kwargs):
        calls.append((argv, kwargs["input"]))
        return subprocess.CompletedProcess(argv, 2, "", "BLOCKED (waiting goes through the service)")

    monkeypatch.setattr(hook.subprocess, "run", fake_run)
    monkeypatch.setattr(hook.Path, "exists", lambda self: True)
    payload = {"tool_name": "Bash", "tool_input": {"command": "e2b-run -- x", "run_in_background": True}}
    assert hook.wake_guard(payload) == (2, "BLOCKED (waiting goes through the service)")
    assert calls[0][0][1:] == ["wake", "guard"] and "e2b-run" in calls[0][1]
    assert hook.wake_guard({"tool_name": "Read"}) == (0, "")
