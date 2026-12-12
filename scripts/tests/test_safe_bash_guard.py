#!/usr/bin/env python3
# contract-test-file: tooling
"""Contracts for the shared shell safety guard.

The guard must keep all Docker Compose lifecycle mutations behind the
registered OpenMates server CLI while leaving read-only inspection available.
Run: python3 -m pytest scripts/tests/test_safe_bash_guard.py.
"""

from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path


# contract-test-file: tooling


PROJECT_ROOT = Path(__file__).resolve().parents[2]
GUARD = PROJECT_ROOT / "scripts" / "safe_bash_guard.py"


def _healthy_host_env() -> dict[str, str]:
    """Pin the load gate to a healthy fake /proc so results don't track host load."""
    import os
    import tempfile

    root = Path(tempfile.mkdtemp(prefix="safe-bash-guard-proc-"))
    (root / "loadavg").write_text("0.10 0.10 0.10 1/1 1\n")
    (root / "meminfo").write_text("MemAvailable: 20971520 kB\n")
    env = {k: v for k, v in os.environ.items() if k != "OPENMATES_IGNORE_HOST_LOAD"}
    env["OPENMATES_HOST_LOAD_PROC"] = str(root)
    env["OPENMATES_HOST_LOAD_STATE_DIR"] = str(root / "state")
    return env


HEALTHY_HOST_ENV = _healthy_host_env()


def run_guard(command: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["python3", str(GUARD), command],
        env=HEALTHY_HOST_ENV,
        cwd=PROJECT_ROOT,
        check=False,
        capture_output=True,
        text=True,
    )


def load_guard():
    spec = importlib.util.spec_from_file_location("openmates_safe_bash_guard", GUARD)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def test_allows_pytest_arguments_of_isolated_runners() -> None:
    commands = [
        "python3 scripts/e2b_repo_run.py --repo . --sandbox-root /work/src -- python3 -m pytest -q backend/tests",
        "python3 scripts/heavy_slot.py run -- python3 -m pytest -q backend/tests",
        """timeout 900 python3 scripts/heavy_slot.py run -- bash -c "python3 -m pytest -q backend/tests" """,
        "python3 scripts/ci_coordinator.py submit --mode pytest --runner e2b",
    ]
    for command in commands:
        result = run_guard(command)
        assert result.returncode == 0, (command, result.stderr)


def test_refuses_pytest_when_the_host_would_execute_it() -> None:
    commands = [
        "pytest -q backend/tests",
        "python3 -m pytest -q backend/tests",
        "python3 -Im pytest -q backend/tests",
        "python3 -W ignore -X dev -m pytest -q backend/tests",
        'bash -c "python3 -m pytest -q backend/tests"',
        "python3 scripts/e2b_repo_run.py --repo . --sandbox-root /work/src -- pytest && pytest",
    ]
    for command in commands:
        result = run_guard(command)
        assert result.returncode == 2, command
        assert "Pytest cannot fall back to the dev host" in result.stderr


def test_blocks_direct_docker_compose_lifecycle_mutations() -> None:
    commands = [
        "docker compose restart api",
        "docker compose --env-file .env -f backend/core/docker-compose.yml build api",
        "docker-compose up -d",
        "env OPENMATES_TEST=1 docker compose down",
        "timeout 30 docker compose stop worker",
    ]
    for command in commands:
        result = run_guard(command)
        assert result.returncode == 2, command
        payload = json.loads(result.stderr)
        assert payload["decision"] == "block"
        assert "openmates server" in payload["reason"]


def test_allows_compose_inspection_and_openmates_lifecycle_commands() -> None:
    for command in [
        "docker compose ps",
        "docker compose logs api",
        "docker compose config",
        "docker compose run --rm api python --version",
        "openmates server restart --rebuild --services api",
    ]:
        result = run_guard(command)
        assert result.returncode == 0, command
        assert result.stderr == ""


def test_blocks_local_branch_creation_and_mutation() -> None:
    for command in [
        "git branch feature",
        "git branch -D feature",
        "git switch -c feature",
        "git checkout -b feature",
        "git update-ref refs/heads/feature HEAD",
    ]:
        result = run_guard(command)
        assert result.returncode == 2, command
        assert "branch" in json.loads(result.stderr)["reason"].lower()


def test_allows_branch_inventory_and_detached_checkout() -> None:
    for command in ["git branch --show-current", "git branch --list", "git switch --detach HEAD"]:
        result = run_guard(command)
        assert result.returncode == 0, command


def test_blocks_destructive_git_cleanup() -> None:
    for command in ["git reset --hard HEAD", "git clean -fd", "git clean --force -d"]:
        result = run_guard(command)
        assert result.returncode == 2, command
        assert "destroy" in json.loads(result.stderr)["reason"].lower()


def test_allows_scoped_static_frontend_checks() -> None:
    commands = [
        "pnpm --dir frontend/apps/web_app lint",
        "pnpm --dir frontend/apps/web_app check-types",
        "pnpm exec tsc --noEmit",
        "pnpm exec tsc --watch=false --noEmit",
        "npx eslint frontend/packages/ui/src",
    ]
    for command in commands:
        result = run_guard(command)
        assert result.returncode == 0, (command, result.stderr)


def test_whole_package_type_check_script_needs_the_heavy_slot() -> None:
    # The `check` script runs the whole-package type-check (several GB per run).
    result = run_guard("pnpm --dir frontend/apps/web_app check")
    assert result.returncode == 2, result.stderr
    assert "heavy_slot.py" in json.loads(result.stderr)["reason"]


def test_local_unit_tests_and_builds_go_to_ci() -> None:
    # Builds/tests never run on the shared dev host (2026-11-03 overload incident).
    commands = [
        "pnpm --dir frontend/packages/ui test:run",
        "pnpm --dir frontend/packages/openmates-cli build",
        "npx vitest run frontend/packages/ui/src/example.test.ts",
        "npx vitest run --watch false frontend/packages/ui/src/example.test.ts",
    ]
    for command in commands:
        result = run_guard(command)
        assert result.returncode == 2, command
        assert "ci_coordinator.py submit" in json.loads(result.stderr)["reason"]


def test_blocks_dev_browser_product_and_watching_commands() -> None:
    commands = [
        "pnpm --dir frontend/apps/web_app dev",
        "pnpm --dir frontend/apps/web_app preview",
        "pnpm --dir frontend/apps/web_app test:integration",
        "pnpm --dir frontend/apps/web_app test",
        "pnpm --dir frontend/packages/openmates-cli test:real-sdk-projects",
        "npx playwright test frontend/apps/web_app/tests/example.spec.ts",
        "npx vitest --watch",
        "pnpm dlx eslint .",
        "pnpm exec /tmp/tsc --noEmit",
        "npx ./untrusted/eslint .",
    ]
    for command in commands:
        result = run_guard(command)
        assert result.returncode == 2, command
        assert json.loads(result.stderr)["decision"] == "block"


def test_inspects_script_body_instead_of_trusting_safe_sounding_name(
    tmp_path: Path, monkeypatch,
) -> None:
    guard = load_guard()
    package = tmp_path / "package.json"
    package.write_text(
        json.dumps({"scripts": {"lint": "vite dev", "check": "eslint .", "loop": "pnpm loop"}}),
        encoding="utf-8",
    )
    monkeypatch.setattr(guard, "REPO_ROOT", tmp_path)

    assert guard.check_package_script(tmp_path, "check") is None
    assert "unapproved command" in guard.check_package_script(tmp_path, "lint")
    assert "recursive package script" in guard.check_package_script(tmp_path, "loop")


def test_chained_commands_are_all_checked_but_quoted_data_is_not_executed() -> None:
    blocked = run_guard("pnpm --dir frontend/apps/web_app lint && pnpm --dir frontend/apps/web_app dev")
    assert blocked.returncode == 2
    substituted = run_guard("echo $(pnpm --dir frontend/apps/web_app dev)")
    assert substituted.returncode == 2
    multiline = run_guard("pnpm --dir frontend/apps/web_app lint\npnpm --dir frontend/apps/web_app dev")
    assert multiline.returncode == 2
    shell_wrapped = run_guard("sh -c 'git reset --hard HEAD'")
    assert shell_wrapped.returncode == 2
    grouped = run_guard("(pnpm --dir frontend/apps/web_app dev)")
    assert grouped.returncode == 2
    unknown_nested_shell = run_guard("bash scripts/example.sh")
    assert unknown_nested_shell.returncode == 2

    quoted = run_guard("python3 -c 'print(\"pnpm dev && npx playwright test\")'")
    assert quoted.returncode == 0
    quoted_substitution = run_guard("echo '$(pnpm --dir frontend/apps/web_app dev)'")
    assert quoted_substitution.returncode == 0
    quoted_shell = run_guard("printf '%s' \"sh -c 'git reset --hard HEAD'\"")
    assert quoted_shell.returncode == 0


def test_worktree_may_cd_to_canonical_checkout_and_sibling_worktrees(
    tmp_path: Path, monkeypatch,
) -> None:
    """Session worktrees run scripts/sessions.py from the canonical checkout via cd."""
    guard = load_guard()
    canonical = tmp_path / "OpenMates"
    worktree = canonical / ".openmates-agent-worktrees" / "agent-aaaa"
    sibling = canonical / ".openmates-agent-worktrees" / "agent-bbbb"
    gitdir = canonical / ".git" / "worktrees" / "agent-aaaa"
    for directory in (gitdir, worktree, sibling, canonical / "test-results"):
        directory.mkdir(parents=True)
    (worktree / ".git").write_text(f"gitdir: {gitdir}\n", encoding="utf-8")
    outside = tmp_path / "elsewhere"
    outside.mkdir()
    monkeypatch.setattr(guard, "REPO_ROOT", worktree)

    assert guard._canonical_root() == canonical.resolve()
    for allowed in (canonical, sibling, canonical / "test-results"):
        assert guard._resolved_repo_path(worktree, str(allowed)) == allowed.resolve()
    assert guard._resolved_repo_path(worktree, str(outside)) is None
    assert guard._resolved_repo_path(worktree, "/tmp") is None


def test_cd_outside_repository_is_still_blocked() -> None:
    assert run_guard("cd /tmp && ls").returncode == 2
    assert run_guard(f"cd {PROJECT_ROOT} && ls").returncode == 0


def test_block_messages_name_the_working_alternative() -> None:
    """A refused command says what to run instead, so agents do not retry blindly."""
    cases = {
        "cd /tmp && ls": "absolute paths",
        "bash scripts/lint_changed.sh": "Run the script file directly",
        "git stash": "sessions.py deploy --only",
    }
    for command, hint in cases.items():
        result = run_guard(command)
        assert result.returncode == 2, command
        assert hint in json.loads(result.stderr)["reason"], command


def test_cd_into_own_scratchpad_is_allowed_but_not_into_other_tmp(tmp_path) -> None:
    """TASK-9435: 390 blocked calls were cd into the chat's own scratchpad."""
    scratch = Path(f"/tmp/claude-{os.getuid()}/-home-x-OpenMates/chat-1/scratchpad/sub")
    guard = load_guard()
    assert guard._scratchpad_path(Path("/"), str(scratch)) == scratch
    assert guard._scratchpad_path(Path("/"), f"/tmp/claude-{os.getuid()}/-home-x-OpenMates") is None
    assert guard._scratchpad_path(Path("/"), "/tmp/claude-0/p/c/scratchpad") is None
    assert run_guard(f"cd {scratch} && ls").returncode == 0
    assert run_guard("cd /tmp && ls").returncode == 2


def test_foreground_sleep_polling_is_blocked_with_a_pointer() -> None:
    blocked = run_guard("sleep 300 && python3 scripts/ci_coordinator.py status")
    assert blocked.returncode == 2 and "ci_coordinator.py wait" in blocked.stderr
    assert run_guard("sleep 1m").returncode == 2
    assert run_guard("sleep 2 && ls").returncode == 0
    background = subprocess.run(["python3", str(GUARD), "sleep 600 && ls"], text=True, capture_output=True,
                                env={**HEALTHY_HOST_ENV, "OPENMATES_BASH_BACKGROUND": "true"}, check=False)
    assert background.returncode == 0
