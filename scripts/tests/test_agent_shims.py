"""Agent PATH shims: heavy tools go to E2B, light ones run, nothing loops (scripts/agent_shims.py)."""

# contract-test-file: tooling

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import agent_shims  # noqa: E402 - path set up above
import heavy_local_guard  # noqa: E402 - path set up above


@pytest.fixture
def checkout(tmp_path, monkeypatch):
    (tmp_path / ".git").mkdir()
    tool_dir = tmp_path / "bin"
    tool_dir.mkdir()
    for name in ("npm", "make", "go", "cargo"):
        tool = tool_dir / name
        tool.write_text("#!/bin/sh\n")
        tool.chmod(0o755)
    monkeypatch.setenv("PATH", f"{agent_shims.SHIM_DIR}:{tool_dir}")
    monkeypatch.delenv("OPENMATES_E2B_RUN", raising=False)
    monkeypatch.setattr(heavy_local_guard, "restricted_dev_host", lambda: True)
    monkeypatch.delenv("OPENMATES_LIGHT_CAPPED", raising=False)
    monkeypatch.delenv("OPENMATES_HEAVY_SLOT_LOCAL", raising=False)
    return tmp_path


@pytest.mark.parametrize("name,args", [("npm", ["install"]), ("make", ["lint"]), ("go", ["mod", "tidy"]),
                                       ("cargo", ["fmt"])])
def test_light_commands_run_the_real_tool(checkout, name, args):
    action, argv = agent_shims.decide(name, args, checkout)
    assert action == "exec"
    assert argv[-1 - len(args):] == [str(checkout / "bin" / name), *args]
    assert "OPENMATES_LIGHT_CAPPED=1" in argv and ("CPUQuota=100%" in argv or "/usr/bin/taskset" in argv)


# contract-test: tooling
def test_light_checks_are_capped_to_one_core_once(checkout, monkeypatch):
    """Lint and type checks run on the host in a one-core, lowest-priority scope; nested calls are not wrapped again."""
    monkeypatch.setenv("XDG_RUNTIME_DIR", str(checkout))
    (checkout / "bus").write_text("")
    monkeypatch.setattr(agent_shims.os.path, "exists", lambda p: True)
    argv = agent_shims.capped(["/bin/eslint", "src"])
    assert argv[:3] == ["/usr/bin/systemd-run", "--user", "--scope"]
    assert "CPUQuota=100%" in argv and argv[-2:] == ["/bin/eslint", "src"]
    assert argv[argv.index("/usr/bin/nice") + 1:argv.index("/usr/bin/nice") + 3] == ["-n", "15"]
    monkeypatch.setenv("OPENMATES_LIGHT_CAPPED", "1")
    assert agent_shims.capped(["/bin/eslint", "src"]) == ["/bin/eslint", "src"]
    monkeypatch.delenv("OPENMATES_LIGHT_CAPPED")
    monkeypatch.setattr(agent_shims.os.path, "exists", lambda p: False)
    fallback = agent_shims.capped(["/bin/eslint"])
    assert fallback[:3] == ["/usr/bin/taskset", "-c", fallback[2]] and fallback[-1] == "/bin/eslint"


@pytest.mark.parametrize("name,args", [("npm", ["test"]), ("make", ["test"]), ("cargo", ["test", "-p", "x"]),
                                       ("go", ["test", "./..."])])
def test_heavy_commands_in_a_checkout_run_in_e2b(checkout, name, args):
    action, argv = agent_shims.decide(name, args, checkout)
    assert action == "exec"
    assert argv[1].endswith("e2b_run.py")
    assert argv[2:5] == ["--cwd", str(checkout), "--"]
    assert argv[5] == " ".join([name, *args])


def test_apple_builds_point_to_the_macos_queue(checkout):
    action, message = agent_shims.decide("xcodebuild", ["test"], checkout)
    assert action == "refuse"
    assert "apple_ci_queue.py request" in message


def test_heavy_outside_a_checkout_is_refused_with_the_e2b_command(tmp_path, checkout):
    outside = tmp_path / "bin"
    action, message = agent_shims.decide("cargo", ["build"], outside.parent.parent)
    assert action == "refuse"
    assert "e2b-run -- cargo build" in message


def test_inside_e2b_run_a_local_fallback_is_refused_not_looped(checkout, monkeypatch):
    monkeypatch.setenv("OPENMATES_E2B_RUN", "1")
    action, message = agent_shims.decide("cargo", ["test"], checkout)
    assert action == "refuse"
    assert "inside e2b-run" in message


def test_real_tool_skips_the_shim_directory(checkout):
    assert agent_shims.real_tool("npm") == str(checkout / "bin" / "npm")
    assert agent_shims.real_tool("no-such-tool") is None


def test_rc_block_is_added_once_and_replaced_in_place(tmp_path):
    rc = tmp_path / ".profile"
    rc.write_text("export A=1\n")
    assert agent_shims.upsert_block(rc)
    assert not agent_shims.upsert_block(rc)
    text = rc.read_text()
    assert text.count(agent_shims.BLOCK_START) == 1
    assert text.startswith("export A=1\n")
    assert 'OPENMATES_CHAT_ID:-}${CLAUDECODE:-}' in text
    assert text.rstrip().endswith(agent_shims.BLOCK_END)


# contract-test: tooling
def test_tools_of_an_admitted_heavy_slot_run_as_they_are(checkout, monkeypatch):
    """heavy_slot's own local runs are capped already; the shim neither reroutes nor wraps them."""
    monkeypatch.setenv(agent_shims.LOCAL_SLOT_ENV, "1")
    assert agent_shims.decide("cargo", ["test", "-p", "x"], checkout) == (
        "exec", [str(checkout / "bin" / "cargo"), "test", "-p", "x"])
