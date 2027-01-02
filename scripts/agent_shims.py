#!/usr/bin/python3 -I
"""Agent PATH shims: build and test tools started by agents run in E2B, the rest runs as usual.

Owner, 19 Dec 2026: keep build toolchains out of the agents' default environment on
the dev host and make E2B the path that just works. The pre-run hook
(dev_host_heavy_hook.py) sees only the command an agent types; on 19 Dec most local
builds came in another way: project wrapper scripts (scripts/cargo.sh test), git
pre-commit hooks running tsc and Playwright, Python scripts launching browsers. The
watchdog then stopped them after they had started.

Agent shells put SHIM_DIR first on PATH (the managed block this script adds to
~/.bashrc and ~/.profile applies only when OPENMATES_CHAT_ID or CLAUDECODE is set,
so services, deploy units and Marco's own shells are unchanged). Each tool name in
SHIM_DIR links here. On every call the shim asks the shared classifier
(heavy_local_guard.heavy_reason, the same rule the hook and the watchdog use):

* not heavy (lint, format, `npm install`, `cargo fmt`, `go mod tidy`): exec the real tool;
* heavy inside a git checkout: exec `e2b-run --cwd <cwd> -- <tool args>`, which runs it
  in E2B and copies created files back, so scripts and hooks keep working;
* heavy Apple build (swift, xcodebuild): refuse with the macOS CI queue command;
* heavy outside a checkout: refuse with the e2b-run hint.

No environment switch turns this off; the watchdog still stops anything that
reaches a toolchain by absolute path.

Usage: agent_shims.py install | status        (as a tool name: the shim itself)
Tests: scripts/tests/test_agent_shims.py
"""

from __future__ import annotations

import os
import shlex
import sys
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

SHIM_DIR = Path.home() / ".local" / "share" / "openmates" / "agent-shims"
E2B_RUN_LINK = Path.home() / ".local" / "bin" / "e2b-run"
CANONICAL_SCRIPTS = Path.home() / "projects" / "OpenMates" / "scripts"
TOOLS = ("cargo", "rustc", "wasm-pack", "npm", "npx", "pnpm", "yarn", "bun", "deno", "go", "vitest",
         "playwright", "jest", "tsc", "vite", "svelte-check", "svelte-kit", "pytest", "tox", "nox", "gradle",
         "mvn", "make", "gmake", "just", "ninja", "cmake", "meson", "pio", "platformio", "swift", "swiftc",
         "xcodebuild", "eslint", "prettier", "ruff", "mypy", "pyright", "biome", "stylelint", "black")
# Light checks (lint, format, type checks, `npm run <check>`) run on the host, capped to one
# core at the lowest CPU and IO priority, so a burst of them in many chats cannot overload it
# (owner, 22 Dec 2026, TASK-790).
LIGHT_CPU_QUOTA = "100%"
LOCAL_SLOT_ENV = "OPENMATES_HEAVY_SLOT_LOCAL"  # heavy_slot.LOCAL_SLOT_ENV
APPLE_TOOLS = {"swift", "swiftc", "xcodebuild"}
BLOCK_START = "# >>> openmates agent shims >>>"
BLOCK_END = "# <<< openmates agent shims <<<"
RC_BLOCK = f"""{BLOCK_START}
# Agent chats (Claude, Codex) run builds and tests in E2B: see {CANONICAL_SCRIPTS}/agent_shims.py
if [ -n "${{OPENMATES_CHAT_ID:-}}${{CLAUDECODE:-}}" ]; then
  # Always first: later lines (cargo env, nvm, ~/.local/bin) prepend their own directories.
  PATH="{SHIM_DIR}:$(printf %s ":$PATH:" | sed 's#:{SHIM_DIR}:#:#g; s#^:##; s#:$##')"; export PATH
fi
{BLOCK_END}
"""
REFUSED = 2


def real_tool(name: str, path: str | None = None) -> str | None:
    """The first `name` on PATH that is not a shim."""
    shim_dir = os.path.realpath(SHIM_DIR)
    me = os.path.realpath(__file__)
    for entry in (path if path is not None else os.environ.get("PATH", "")).split(os.pathsep):
        if not entry or os.path.realpath(entry) == shim_dir:
            continue
        candidate = os.path.join(entry, name)
        if os.path.isfile(candidate) and os.access(candidate, os.X_OK) and os.path.realpath(candidate) != me:
            return candidate
    return None


def capped(argv: list[str]) -> list[str]:
    """``argv`` in its own user scope with one core, nice 15 and idle IO.

    Without a reachable user manager (no XDG_RUNTIME_DIR bus) it falls back to one
    pinned CPU, which caps it to one core as well. Inside an already capped run
    (OPENMATES_LIGHT_CAPPED) it runs as is, so nested tool calls do not stack scopes.
    """
    if os.environ.get("OPENMATES_LIGHT_CAPPED"):
        return argv
    low = ["/usr/bin/env", "OPENMATES_LIGHT_CAPPED=1", "/usr/bin/nice", "-n", "15", "/usr/bin/ionice", "-c", "3"]
    runtime = os.environ.get("XDG_RUNTIME_DIR") or f"/run/user/{os.getuid()}"
    if os.path.exists("/usr/bin/systemd-run") and os.path.exists(os.path.join(runtime, "bus")):
        return ["/usr/bin/systemd-run", "--user", "--scope", "--quiet", "--collect",
                "-p", f"CPUQuota={LIGHT_CPU_QUOTA}", "-p", "IOWeight=10", "--", *low, *argv]
    cpu = sorted(os.sched_getaffinity(0))[-1]
    return ["/usr/bin/taskset", "-c", str(cpu), *low, *argv]


def in_checkout(cwd: Path) -> bool:
    return any((parent / ".git").exists() for parent in (cwd, *cwd.parents))


def decide(name: str, args: list[str], cwd: Path) -> tuple[str, list[str] | str]:
    """("exec", argv) to run, or ("refuse", message)."""
    import heavy_local_guard

    if os.environ.get(LOCAL_SLOT_ENV):
        # Inside a heavy_slot local run: already admitted, capped and in its own scope.
        real = real_tool(name)
        return ("exec", [real, *args]) if real else ("refuse", f"{name}: command not found")
    reason = heavy_local_guard.heavy_reason(name, args, cwd) if heavy_local_guard.restricted_dev_host() else ""
    if not reason:
        real = real_tool(name)
        if real is None:
            return "refuse", f"{name}: command not found"
        return "exec", capped([real, *args]) if heavy_local_guard.restricted_dev_host() else [real, *args]
    command = shlex.join([name, *args])
    if os.environ.get("OPENMATES_E2B_RUN"):
        return "refuse", (f"BLOCKED: {reason.rstrip('.')}, and this call comes from inside e2b-run, which "
                          "fell back to the dev host (E2B unavailable or full). Nothing ran; retry later.")
    if name in APPLE_TOOLS or "Apple" in reason or "Swift" in reason:
        return "refuse", (f"BLOCKED: {reason.rstrip('.')}. Apple builds and tests go through the macOS CI "
                          "queue: python3 /home/superdev/projects/openmates-dev-mcp/apple_ci_queue.py request <project>")
    if not in_checkout(cwd):
        return "refuse", (f"BLOCKED: {reason.rstrip('.')}. Builds and tests run in E2B, from inside a git "
                          f"checkout: e2b-run -- {command}")
    print(f"agent shim: {reason.rstrip('.')}; running it in E2B: e2b-run -- {command}", file=sys.stderr, flush=True)
    return "exec", [sys.executable, str(CANONICAL_SCRIPTS / "e2b_run.py"), "--cwd", str(cwd), "--", command]


def shim(name: str, args: list[str]) -> int:
    action, value = decide(name, args, Path.cwd())
    if action == "refuse":
        print(value, file=sys.stderr)
        return REFUSED if value.startswith("BLOCKED") else 127
    os.execv(value[0], value)
    return 0  # not reached


def upsert_block(path: Path) -> bool:
    text = path.read_text() if path.exists() else ""
    if BLOCK_START in text:
        head, rest = text.split(BLOCK_START, 1)
        tail = rest.split(BLOCK_END, 1)[1] if BLOCK_END in rest else ""
        new = head + RC_BLOCK.rstrip("\n") + tail
    else:
        new = text + ("" if text.endswith("\n") or not text else "\n") + RC_BLOCK
    if new == text:
        return False
    path.write_text(new)
    return True


def install() -> int:
    SHIM_DIR.mkdir(parents=True, exist_ok=True)
    target = CANONICAL_SCRIPTS / "agent_shims.py"
    for name in TOOLS:
        link = SHIM_DIR / name
        if link.is_symlink() or link.exists():
            link.unlink()
        link.symlink_to(target)
    E2B_RUN_LINK.parent.mkdir(parents=True, exist_ok=True)
    if E2B_RUN_LINK.is_symlink() or E2B_RUN_LINK.exists():
        E2B_RUN_LINK.unlink()
    E2B_RUN_LINK.symlink_to(CANONICAL_SCRIPTS / "e2b_run.py")
    changed = [str(rc) for rc in (Path.home() / ".bashrc", Path.home() / ".profile") if upsert_block(rc)]
    print(f"{len(TOOLS)} shims in {SHIM_DIR}; e2b-run at {E2B_RUN_LINK}; rc blocks updated: {changed or 'none'}")
    return 0


def status() -> int:
    missing = [name for name in TOOLS if not (SHIM_DIR / name).is_symlink()]
    rc_ok = all(BLOCK_START in (Path.home() / rc).read_text() for rc in (".bashrc", ".profile")
                if (Path.home() / rc).exists())
    active = os.path.realpath(SHIM_DIR) in {os.path.realpath(p) for p in os.environ.get("PATH", "").split(":") if p}
    print(f"shims installed: {len(TOOLS) - len(missing)}/{len(TOOLS)}; e2b-run: {E2B_RUN_LINK.is_symlink()}; "
          f"rc blocks: {rc_ok}; active in this shell: {active}")
    return 0 if not missing and rc_ok else 1


def main(argv: list[str]) -> int:
    name = Path(argv[0]).name
    if name in TOOLS:
        return shim(name, argv[1:])
    command = argv[1] if len(argv) > 1 else "status"
    if command == "install":
        return install()
    if command == "status":
        return status()
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
