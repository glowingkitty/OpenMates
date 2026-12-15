#!/usr/bin/env python3
# contract-test-file: tooling
"""Contracts for the guard that keeps tests, proofs and benchmarks off the shared dev server.

Owner rule (5 Dec 2026): tests run on isolated GitHub CI or E2B; only the physical-device
lane or a verified owner receipt may use the dev server.
Run: python3 -m pytest scripts/tests/test_dev_server_test_guard.py
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

PROJECT_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(PROJECT_ROOT / "scripts"))

import dev_server_test_guard as guard  # noqa: E402 - scripts/ is put on sys.path above

BASH_GUARD = PROJECT_ROOT / ".claude" / "hooks" / "bash-guard.sh"

BLOCKED = [
    "python3 scripts/agentic_cloud_project_web_real_test.py --session S --revision R "
    "--output-dir /tmp/x --personal-dev-test-account --allow-paid-dev-inference",
    "python3 scripts/design_embroidery_web_real_test.py --session S --revision R --output-dir /tmp/x",
    "node scripts/benchmark_chat_latency_web.cjs --runs 3",
    "python3 scripts/chat_latency_benchmark.py",
    "PLAYWRIGHT_TEST_BASE_URL=https://app.dev.openmates.org npx playwright test tests/a.spec.ts",
    "env OPENMATES_API_URL=https://api.dev.openmates.org pnpm exec vitest run",
    "python3 scripts/heavy_slot.py run -- npx playwright test --base-url https://app.dev.openmates.org",
    "python3 scripts/e2b_repo_run.py --repo . --sandbox-root /work/src -- pytest --base-url https://app.dev.openmates.org",
    "bash -c 'OPENMATES_PROOF_REAL_DEV=1 python3 scripts/some_proof.py'",
    "python3 scripts/some_proof.py --personal-dev-test-account",
    "python3 scripts/ci_coordinator.py submit --session S --source X --mode apple-ui "
    "--apple-dev-voice-evidence-recipient /tmp/cert.pem",
    'python3 scripts/sessions.py deploy --title "perf: x" --message "deploy only to test the bench on dev"',
    'python3 scripts/sessions.py deploy --title "wip deploy for proof" --message "x"',
    "openmates --api-url https://api.dev.openmates.org chats send hi",
    "python3 scripts/verify_chat_sidebar_title_live.py",
    "OPENMATES_PRIVATE_ACCOUNT_TIMINGS=1 npx playwright test tests/personal-devtest-chat-timings.spec.ts",
    "node frontend/apps/web_app/scripts/visual-smoke.mjs --url https://app.dev.openmates.org/chat --session S",
]

ALLOWED = [
    "grep -rn app.dev.openmates.org frontend/apps/web_app/tests",
    "curl -s https://api.dev.openmates.org/v1/health",
    "python3 scripts/ci_coordinator.py submit --session S --source X --mode e2e --spec tests/a.spec.ts",
    "python3 scripts/ci_coordinator.py submit --session S --source X --mode e2e --runner e2b "
    "--spec tests/real-inference-events-question.spec.ts --proof-video-profile web-phone",
    'python3 scripts/sessions.py deploy --title "fix(chat): x" --message "e2e green in CI job 1a2b"',
    "python3 scripts/mac_testflight_queue.py enqueue-device --commit abc --action ui-test",
    "python3 scripts/agentic_cloud_project_web_real_test.py --help",
    "sed -n 1,40p scripts/agentic_cloud_project_web_real_test.py",
    "npx playwright test tests/a.spec.ts",
    "python3 scripts/e2b_repo_run.py --repo . --sandbox-root /work/src -- pytest backend/tests/test_focus_mode_routing.py",
]


# contract-test: supporting surface=cli assertions=dev-server-test-boundary.tests-run-isolated,dev-server-test-boundary.deploy-only-to-test-refused
@pytest.mark.parametrize("command", BLOCKED)
def test_dev_server_test_commands_are_blocked(command: str) -> None:
    allowed, message = guard.decide(command, "chat-1")
    assert not allowed
    assert "ci_coordinator.py submit" in message and "agent_question.py ask" in message


# contract-test: supporting surface=cli assertions=dev-server-test-boundary.device-lane-and-ci-allowed
@pytest.mark.parametrize("command", ALLOWED)
def test_ci_device_and_read_only_commands_pass(command: str) -> None:
    assert guard.decide(command, "chat-1") == (True, "")


# contract-test: supporting surface=cli assertions=dev-server-test-boundary.owner-receipt-exception
def test_verified_owner_receipt_allows_and_logs(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[tuple[str, str]] = []

    def verified(receipt: str, chat: str) -> tuple[bool, str]:
        seen.append((receipt, chat))
        return True, "VERIFIED"

    monkeypatch.setattr(guard, "verify_receipt", verified)
    command = ("OPENMATES_DEV_TEST_APPROVAL=abc123 python3 scripts/agentic_cloud_project_web_real_test.py "
               "--personal-dev-test-account")
    allowed, _ = guard.decide(command, "chat-1", root=tmp_path)
    assert allowed and seen == [("abc123", "chat-1")]
    entry = json.loads((tmp_path / guard.APPROVAL_LOG).read_text().splitlines()[0])
    assert entry["receipt"] == "abc123" and entry["chat"] == "chat-1"


# contract-test: supporting surface=cli assertions=dev-server-test-boundary.owner-receipt-exception
def test_unverified_receipt_is_refused(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setattr(guard, "verify_receipt", lambda receipt, chat: (False, "NOT VERIFIED: other chat"))
    command = "OPENMATES_DEV_TEST_APPROVAL=copied python3 scripts/chat_latency_benchmark.py"
    allowed, message = guard.decide(command, "chat-1", root=tmp_path)
    assert not allowed and "NOT VERIFIED" in message
    assert not (tmp_path / guard.APPROVAL_LOG).exists()


# contract-test: supporting surface=cli assertions=dev-server-test-boundary.tests-run-isolated
def test_bash_hook_refuses_dev_target_and_allows_ci() -> None:
    def hook(command: str) -> subprocess.CompletedProcess[str]:
        payload = {"tool_name": "Bash", "session_id": "chat-1", "tool_input": {"command": command}}
        return subprocess.run(["bash", str(BASH_GUARD)], input=json.dumps(payload), text=True,
                              capture_output=True, cwd=PROJECT_ROOT, check=False)

    refused = hook("python3 scripts/chat_latency_benchmark.py --runs 2")
    assert refused.returncode == 2 and "dev server" in refused.stderr
    deploy = hook('python3 scripts/sessions.py deploy --title "x" --message "deploy just to test it on dev"')
    assert deploy.returncode == 2
    assert hook("grep -rn dev.openmates.org docs").returncode == 0
