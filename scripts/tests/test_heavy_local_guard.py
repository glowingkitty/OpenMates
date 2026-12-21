#!/usr/bin/env python3
# contract-test-file: tooling
"""Contracts for the Bash guard's heavy local build/test/benchmark block.

Builds, tests and benchmarks run in isolated CI or through the resource-limited heavy_slot wrapper.
Run: python3 -m pytest scripts/tests/test_heavy_local_guard.py
"""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

import pytest

PROJECT_ROOT = Path(__file__).resolve().parents[2]
BASH_GUARD = PROJECT_ROOT / ".claude" / "hooks" / "bash-guard.sh"
CPUS = os.cpu_count() or 1


def run_bash_guard(command: str, env: dict | None = None) -> subprocess.CompletedProcess[str]:
    payload = {"tool_name": "Bash", "tool_input": {"command": command}}
    return subprocess.run(["bash", str(BASH_GUARD)], input=json.dumps(payload), text=True,
                          capture_output=True, cwd=PROJECT_ROOT, env=env, check=False)


def fake_host_env(tmp_path: Path, *, overloaded: bool) -> dict:
    proc = tmp_path / "proc"
    (proc / "pressure").mkdir(parents=True)
    load = 5 * CPUS if overloaded else 0.1
    mem_kb = (1 if overloaded else 20) * 1024 * 1024
    (proc / "loadavg").write_text(f"{load} 1 1 1/1 1\n")
    (proc / "meminfo").write_text(f"MemAvailable: {mem_kb} kB\n")
    (proc / "pressure" / "memory").write_text("some avg10=0.00 avg60=0 avg300=0 total=0\n")
    env = {k: v for k, v in os.environ.items()
           if k not in {"OPENMATES_ALLOW_LOCAL_HEAVY", "OPENMATES_IGNORE_HOST_LOAD"}}
    env["OPENMATES_HOST_LOAD_PROC"] = str(proc)
    env["OPENMATES_HOST_LOAD_STATE_DIR"] = str(tmp_path / "state")
    return env


@pytest.mark.parametrize(
    "command",
    [
        "cargo build -p openmates_sdk",
        "rtk cargo build -p openmates_sdk",
        "rtk proxy cargo test",
        "cargo +nightly test --workspace",
        "cargo check",
        "cargo clippy --all-targets",
        "cargo run --bin openmates",
        "cargo bench",
        "env RUSTFLAGS=-g cargo test",
        "bash -c 'cargo build --release'",
        "rustc main.rs",
        "wasm-pack build frontend/packages/x",
        "wasm-bindgen target/x.wasm",
        "vitest run",
        "pnpm vitest run",
        "npx vitest run",
        "pnpm exec vitest run",
        "playwright test",
        "npx playwright test foo.spec.ts",
        "pnpm build",
        "pnpm -C frontend/apps/web_app build",
        "cd frontend/apps/web_app && pnpm test",
        "npm run build",
        "npx vite build",
        "npx svelte-kit build",
        "npx svelte-check --tsconfig ./tsconfig.json",
        "pnpm exec svelte-check",
        "timeout 900 node_modules/.bin/svelte-check --threshold error",
        "node scripts/web_rust_bench/bench.cjs",
        "python3 -m scripts.rust_bench",
        # benchmark_chat_latency_web.cjs targets the dev server: the earlier dev-server
        # test guard refuses it (test_dev_server_test_guard.py BLOCKED list).
        "chromium --headless=new about:blank",
        "/tmp/toolchain/bin/swift build --package-path apple",
        "/tmp/toolchain/bin/swift-frontend -frontend -c Main.swift",
        "pnpm exec tsc --noEmit",
        "pnpm --dir frontend/apps/web_app check-types",
        "node node_modules/typescript/bin/tsc --noEmit",
        "node node_modules/typescript/lib/tsc.js --noEmit",
        "pnpm --dir frontend/apps/web_app dev",
        "node node_modules/vite/bin/vite.js --host 127.0.0.1",
        "taskset -c 0-3 bash -lc 'nice -n 10 npx playwright test foo.spec.ts'",
        "git status && chromium --headless about:blank",
        "python3 -u - <<'PY'\nfrom playwright.sync_api import sync_playwright\nPY",
        """node -e 'const { chromium } = require("playwright")'""",
    ],
)
def test_heavy_local_commands_are_blocked_with_ci_pointer(command: str, tmp_path: Path) -> None:
    result = run_bash_guard(command, fake_host_env(tmp_path, overloaded=False))
    assert result.returncode == 2, command
    reason = json.loads(result.stderr)["reason"]
    assert "ci_coordinator.py submit" in reason and "rust-check" in reason
    assert "scripts/heavy_slot.py run --" in reason


def test_heavy_command_through_slot_wrapper_is_allowed(tmp_path: Path) -> None:
    result = run_bash_guard(
        "python3 scripts/heavy_slot.py run -- cargo build --release",
        fake_host_env(tmp_path, overloaded=False),
    )
    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize(
    "command",
    [
        "cargo fmt --all -- --check",
        "cargo metadata --format-version 1",
        "cargo tree -p openmates_sdk",
        "rustfmt src/lib.rs",
        "cargo --version",
        "swift --version",
        "tsc --version",
        "pnpm install",
        "python3 scripts/ci_coordinator.py submit --mode rust-check",
        "git status",
        "cat <<'EOF'\nplaywright test example.spec.ts\nEOF",
        "python3 - <<'PY'\nprint('from playwright.sync_api import sync_playwright')\nPY",
    ],
)
def test_light_commands_stay_allowed_on_a_healthy_host(command: str, tmp_path: Path) -> None:
    assert run_bash_guard(command, fake_host_env(tmp_path, overloaded=False)).returncode == 0, command


def test_real_inference_override_is_logged_and_still_load_gated(tmp_path: Path) -> None:
    command = "OPENMATES_ALLOW_LOCAL_HEAVY=real-inference cargo run --bin openmates"
    healthy = fake_host_env(tmp_path / "ok", overloaded=False)
    assert run_bash_guard(command, healthy).returncode == 0
    events = (Path(healthy["OPENMATES_HOST_LOAD_STATE_DIR"]) / "events.jsonl").read_text()
    assert "heavy_local_override" in events

    busy = fake_host_env(tmp_path / "busy", overloaded=True)
    result = run_bash_guard(command, busy)
    assert result.returncode == 2
    assert "overloaded" in json.loads(result.stderr)["reason"]


@pytest.mark.parametrize("command", [
    "pytest backend/tests/test_mock_replay.py",
    "python3 scripts/heavy_slot.py run --local -- bash -lc 'python3 -m pytest scripts/tests'",
    "python3 -m pytest scripts/tests",
    "rtk proxy python3 -m pytest scripts/tests",
    "/home/superdev/.venv/bin/python3.12 -I -m pytest backend/tests/test_mock_replay.py",
    "OPENMATES_ALLOW_LOCAL_HEAVY=real-inference python -m pytest backend/tests",
])
def test_host_pytest_points_to_an_isolated_runner(tmp_path: Path, command: str) -> None:
    result = run_bash_guard(command, fake_host_env(tmp_path, overloaded=False))
    assert result.returncode == 2
    assert "Run pytest on an isolated runner" in json.loads(result.stderr)["reason"]


@pytest.mark.parametrize("command", [
    "python3 scripts/e2b_repo_run.py --repo . --sandbox-root /work/src -- python3 -m pytest scripts/tests",
    "python3 scripts/heavy_slot.py run -- python3 -m pytest scripts/tests",
    "python3 scripts/ci_coordinator.py submit --mode pytest --runner e2b",
])
def test_isolated_pytest_launcher_passes_the_bash_hook(tmp_path: Path, command: str) -> None:
    result = run_bash_guard(command, fake_host_env(tmp_path, overloaded=False))
    assert result.returncode == 0, result.stderr


def test_shared_hook_catches_a_standalone_browser_proof(tmp_path: Path) -> None:
    script = tmp_path / "profile-proof.mjs"
    script.write_text('import { chromium } from "playwright";', encoding="utf-8")
    payload = {"tool_name": "Bash", "tool_input": {"command": "node profile-proof.mjs", "workdir": str(tmp_path)}}
    result = subprocess.run(
        ["bash", str(BASH_GUARD)], input=json.dumps(payload), text=True, capture_output=True,
        cwd=PROJECT_ROOT, check=False,
    )
    assert result.returncode == 2, result.stderr
    assert "browser automation script" in json.loads(result.stderr)["reason"]
