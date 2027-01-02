#!/usr/bin/env python3
"""Host-wide PreToolUse hook: no builds or test suites on the dev server, in any project.

Owner rule (TASK-1761, 18 Dec 2026): builds and tests run only in E2B (first) or
GitHub CI; only physical-device tests use the build Mac. OpenMates and one other project
already ran the classifier (scripts/heavy_local_guard.py) in their own Bash hooks,
but chats in other projects (onesies, OpenDates, the dev connector, ...) had no
pre-run check at all. There, only the connector's process watchdog stopped a
local Playwright or pytest run after it had started. One chat was stopped 37
times in an hour and the host load rose each time.

The user-level Claude settings (~/.claude/settings.json) and the Codex user hooks
(~/.codex/hooks.json) run this script for every Bash call in every project. Codex
sends Claude-compatible payloads. The hook:

* classifies the command with heavy_local_guard.shell_reason (same rules as the
  OpenMates guard and the watchdog), and only on the restricted dev host;
* refuses it (exit 2) with the exact command that runs it in E2B instead:
  `e2b-run -- <command>` (scripts/e2b_run.py; the same command in every project,
  in OpenMates it hands over to heavy_slot), or the macOS CI queue for Apple builds.
  A refusal rather than a rewrite: Claude Code runs several PreToolUse hooks on the
  same call (the rtk rewrite, project test guards) and Codex has no rewrite, so
  only a refusal behaves the same everywhere; the agent repeats the line at once.
  Builds that scripts, git hooks or Makefiles start are redirected transparently by
  the agent PATH shims (scripts/agent_shims.py);
* logs `dev_host_heavy_blocked` with chat, project and command in the
  host-load-guard event log, so a refused chat is visible next to the load data.

There is no override: the rule has no exceptions on this host. A hook failure
(bad payload, import error) never blocks, as Claude Code treats only exit 2 as
a refusal.

Usage: dev_host_heavy_hook.py < hook-payload.json
Tests: scripts/tests/test_dev_host_heavy_hook.py
"""

from __future__ import annotations

import json
import os
import shlex
import subprocess
import sys
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

import heavy_local_guard  # noqa: E402 - sibling module; path set up above for direct-file loading
import host_load_guard  # noqa: E402 - sibling module; path set up above for direct-file loading

BASH_TOOLS = {"Bash", "exec_command", "shell", "local_shell"}
MAX_LOGGED_COMMAND = 300


def project_root(cwd: Path) -> Path | None:
    result = subprocess.run(["git", "-C", str(cwd), "rev-parse", "--show-toplevel"],
                            capture_output=True, text=True, timeout=10, check=False)
    return Path(result.stdout.strip()) if result.returncode == 0 and result.stdout.strip() else None


def project_name(root: Path | None) -> str:
    """The project's name, also from one of its worktrees (named after the main checkout)."""
    if root is None:
        return ""
    result = subprocess.run(["git", "-C", str(root), "rev-parse", "--path-format=absolute", "--git-common-dir"],
                            capture_output=True, text=True, timeout=10, check=False)
    common = Path(result.stdout.strip()) if result.returncode == 0 and result.stdout.strip() else None
    return common.parent.name if common and common.name == ".git" else root.name


def route(reason: str, command: str, root: Path | None, cwd: Path | None = None) -> str:
    """Where this command runs instead, for the refusal text."""
    if "Apple builds" in reason or "Swift" in reason:
        project = project_name(root) or "<project>"
        return ("Apple builds and tests go through the macOS CI queue: "
                f"python3 /home/superdev/projects/openmates-dev-mcp/apple_ci_queue.py request {project}.")
    where = f"--cwd {shlex.quote(str(cwd))} " if cwd and root else ""
    return ("Run the same command in E2B instead (8 CPUs; output streams back, created files are copied "
            f"back): e2b-run {where}-- {shlex.quote(command[:400])}")

def decide(payload: dict) -> tuple[int, str]:
    """(exit code, stderr text) for one hook payload."""
    if payload.get("tool_name") not in BASH_TOOLS or not heavy_local_guard.restricted_dev_host():
        return 0, ""
    tool_input = payload.get("tool_input") or {}
    command = str(tool_input.get("command") or tool_input.get("cmd") or "")
    if isinstance(tool_input.get("command"), list):
        command = shlex.join(tool_input["command"])
    if not command.strip():
        return 0, ""
    cwd = Path(str(tool_input.get("workdir") or payload.get("cwd") or os.getcwd()))
    reason = heavy_local_guard.shell_reason(command, cwd)
    if not reason:
        return 0, ""
    root = project_root(cwd) if cwd.is_dir() else None
    host_load_guard.append_event(host_load_guard.state_dir(), "dev_host_heavy_blocked", {
        "chat": str(payload.get("session_id") or os.environ.get("OPENMATES_CHAT_ID") or ""),
        "project": project_name(root),
        "cwd": str(cwd),
        "reason": reason,
        "command": command[:MAX_LOGGED_COMMAND],
    })
    return 2, (f"BLOCKED: {reason.rstrip('.')}. Builds and test suites never run on the dev server "
               f"(owner rule). {route(reason, command, root, cwd)}")


DEVHOST = "/home/superdev/.local/bin/devhost"


def wake_guard(payload: dict) -> tuple[int, str]:
    """A chat's own background wait is refused with the right command, in every project (TASK-3364): this hook
    runs for all projects, the service decides by its `wake_jobs` switch. Without devhost nothing is refused."""
    if payload.get("tool_name") not in BASH_TOOLS or not Path(DEVHOST).exists():
        return 0, ""
    try:
        done = subprocess.run([DEVHOST, "wake", "guard"], input=json.dumps(payload), capture_output=True,
                              text=True, timeout=5, check=False)
    except (OSError, subprocess.SubprocessError):
        return 0, ""
    return (2, done.stderr.strip()) if done.returncode == 2 else (0, "")


def main() -> int:
    try:
        payload = json.load(sys.stdin)
    except json.JSONDecodeError:
        return 0
    if not isinstance(payload, dict):
        return 0
    code, message = decide(payload)
    if not code:
        code, message = wake_guard(payload)
    if message:
        print(message, file=sys.stderr)
    return code


if __name__ == "__main__":
    raise SystemExit(main())
