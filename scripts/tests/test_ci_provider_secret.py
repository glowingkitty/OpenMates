#!/usr/bin/env python3
# contract-test-file: tooling
"""Contracts for copying dev provider keys into protected CI environments without exposing them.

Owner rule (5 Dec 2026): an isolated CI/E2B run that needs a provider gets the dev
server's existing key as a CI secret; never a dev-server fallback, never a question.
Run: python3 -m pytest scripts/tests/test_ci_provider_secret.py
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

PROJECT_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(PROJECT_ROOT / "scripts"))

import ci_provider_secret as tool  # noqa: E402 - scripts/ is put on sys.path above
import dev_server_test_guard as guard  # noqa: E402 - scripts/ is put on sys.path above

FAKE_KEY = "sk-fake-value-never-shown"


class Recorder:
    def __init__(self, vault_exit: int = 0) -> None:
        self.calls: list[tuple[list[str], str | None]] = []
        self.vault_exit = vault_exit

    def __call__(self, argv, **kwargs):
        self.calls.append((argv, kwargs.get("input")))
        if argv[:2] == ["docker", "exec"]:
            out = FAKE_KEY if self.vault_exit == 0 else ""
            return subprocess.CompletedProcess(argv, self.vault_exit, stdout=out, stderr="")
        return subprocess.CompletedProcess(argv, 0, stdout="", stderr="")


# contract-test: supporting surface=cli assertions=dev-server-test-boundary.provider-keys-from-dev
def test_sync_passes_value_only_on_stdin_and_never_prints_it(monkeypatch, capsys) -> None:
    recorder = Recorder()
    monkeypatch.setattr(tool.subprocess, "run", recorder)
    assert tool.main(["sync", "--provider", "anthropic", "--name", "OPENMATES_REAL_ANTHROPIC_API_KEY"]) == 0
    vault, gh = recorder.calls
    assert vault[0][:4] == ["docker", "exec", "-i", "api"] and "providers/anthropic" in vault[0][-1]
    assert gh == (["gh", "secret", "set", "OPENMATES_REAL_ANTHROPIC_API_KEY", "--env", "real-inference"], FAKE_KEY)
    assert all(FAKE_KEY not in " ".join(argv) for argv, _ in recorder.calls)
    output = capsys.readouterr()
    assert FAKE_KEY not in output.out + output.err
    assert "OPENMATES_REAL_ANTHROPIC_API_KEY set" in output.out


# contract-test: supporting surface=cli assertions=dev-server-test-boundary.provider-keys-from-dev
@pytest.mark.parametrize("argv", [
    ["sync", "--provider", "anthropic", "--name", "ANTHROPIC_KEY"],
    ["sync", "--provider", "../x", "--name", "OPENMATES_REAL_X_API_KEY"],
    ["sync", "--provider", "e2b", "--name", "OPENMATES_REAL_E2B_API_KEY", "--env", "production"],
    ["sync", "--provider", "brave", "--field", "pro_api_key", "--name", "OPENMATES_REAL_BRAVE_API_KEY"],
    ["sync", "--provider", "brave", "--field", "paid_api_key", "--name", "OPENMATES_REAL_BRAVE_API_KEY"],
])
def test_bad_names_and_environments_are_refused_before_any_call(monkeypatch, argv) -> None:
    recorder = Recorder()
    monkeypatch.setattr(tool.subprocess, "run", recorder)
    assert tool.main(argv) == 1
    assert not any(call[0][0] == "gh" for call in recorder.calls)
    assert not any(call[0][0] == "docker" for call in recorder.calls if "_api_key" in " ".join(argv))


# contract-test: supporting surface=cli assertions=dev-server-test-boundary.provider-keys-from-dev
def test_missing_dev_key_sets_nothing(monkeypatch, capsys) -> None:
    recorder = Recorder(vault_exit=1)
    monkeypatch.setattr(tool.subprocess, "run", recorder)
    assert tool.main(["sync", "--provider", "e2b", "--name", "OPENMATES_REAL_E2B_API_KEY"]) == 1
    assert [argv[0] for argv, _ in recorder.calls] == ["docker"]
    assert "dev Vault has no e2b/api_key" in capsys.readouterr().err


# contract-test: supporting surface=cli assertions=dev-server-test-boundary.provider-keys-from-dev
def test_guard_refusal_names_the_key_copy_path() -> None:
    allowed, message = guard.decide("python3 scripts/chat_latency_benchmark.py", "chat-1")
    assert not allowed
    assert "ci_provider_secret.py sync" in message and "never ask Marco" in message
