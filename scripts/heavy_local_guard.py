#!/usr/bin/env python3
"""Classify heavy local build/test/benchmark commands for the Bash guard.

The shared dev host dispatches heavyweight work to E2B. The same classifier
is used by the shell guard, the heavy command launcher, and the host worker.
Lightweight formatting and repository inspection remain available locally.
"""

from __future__ import annotations

import os
import re
from pathlib import Path

OVERRIDE_ENV = "OPENMATES_ALLOW_LOCAL_HEAVY"
OVERRIDE_VALUE = "real-inference"
OVERRIDE_TOKEN = f"{OVERRIDE_ENV}={OVERRIDE_VALUE}"

CI_HINT = (
    "Run builds and test suites in E2B using python3 scripts/heavy_slot.py run -- <command> "
    "or ci_coordinator.py submit for isolated GitHub CI. Apple checks go through the macOS CI queue, with TestFlight "
    "and physical devices on the build Mac."
)


def restricted_dev_host() -> bool:
    """The host installs this slice as part of the shared workload policy."""
    return (Path.home() / ".config/systemd/user/openmateswork.slice").is_file()


# Cargo subcommands that do not compile crates.
CARGO_LIGHT = {
    "fmt", "metadata", "tree", "locate-project", "pkgid", "update", "generate-lockfile",
    "fetch", "clean", "search", "version", "help", "verify-project", "read-manifest",
}
CARGO_OPTIONS_WITH_VALUES = {"-C", "-Z", "--config", "--color", "--manifest-path"}
INFO_FLAGS = {"--version", "-V", "--help", "-h", "help"}
RUST_COMPILERS = {"rustc", "wasm-pack", "wasm-bindgen", "cross", "cargo-nextest", "cargo-llvm-cov"}
MATURIN_HEAVY = {"build", "develop", "publish"}
PACKAGE_MANAGERS = {"pnpm", "npm", "yarn"}
PACKAGE_MANAGER_OPTIONS_WITH_VALUES = {
    # pnpm's -w means --workspace-root (no value); npm/yarn's -w takes a workspace name.
    "pnpm": {"-C", "--dir", "--prefix", "--filter", "-F"},
    "npm": {"-C", "--prefix", "-w", "--workspace"},
    "yarn": {"--cwd"},
}
HEAVY_SCRIPT_NAME = re.compile(r"^(build|test|t|bench|benchmark|e2e|playwright|vitest)(:|$)")
BROWSERS = {"chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "chrome", "chrome-headless-shell"}
BENCH_SCRIPT = re.compile(r"(^|[/_.-])(web_rust_bench|rust_bench|bench|benchmark)([/_.-]|$)", re.IGNORECASE)
INTERPRETERS = {"node", "python", "python3", "bun", "deno", "tsx", "ts-node"}


def _first_non_option(args: list[str], options_with_values: set[str]) -> tuple[str, int]:
    index = 0
    while index < len(args):
        arg = args[index]
        if arg == "--":
            index += 1
            continue
        if arg.startswith("+"):  # cargo +toolchain
            index += 1
            continue
        if arg.startswith("-"):
            index += 2 if arg in options_with_values else 1
            continue
        return arg, index
    return "", len(args)


def _info_only(args: list[str]) -> bool:
    return bool(args) and all(arg in INFO_FLAGS for arg in args)


def _cargo_reason(args: list[str]) -> str | None:
    if _info_only(args) or "--list" in args:
        return None
    sub, _ = _first_non_option(args, CARGO_OPTIONS_WITH_VALUES)
    if not sub or sub in CARGO_LIGHT:
        return None
    return f"cargo {sub} compiles Rust locally"


def _package_manager_reason(command: str, args: list[str]) -> str | None:
    action, index = _first_non_option(args, PACKAGE_MANAGER_OPTIONS_WITH_VALUES[command])
    rest = args[index + 1 :]
    if action in {"exec", "x", "dlx"}:
        binary, binary_index = _first_non_option(rest, set())
        return heavy_reason(Path(binary).name, rest[binary_index + 1 :]) if binary else None
    if action in {"run", "run-script", "workspace"}:
        if action == "workspace":  # yarn workspace <name> <script>
            rest = rest[1:]
        action, _ = _first_non_option(rest, set())
    elif action == "turbo":
        return heavy_reason("turbo", rest)
    if action and HEAVY_SCRIPT_NAME.match(action):
        return f"{command} {action} runs a build/test script locally"
    # Bare binaries via `pnpm vitest` / `yarn playwright`.
    return heavy_reason(action, rest) if action in {"jest", "vitest", "playwright", "vite", "svelte-kit", "svelte-check", "wasm-pack"} else None


def _script_path_reason(path: str) -> str | None:
    if BENCH_SCRIPT.search(path) or BENCH_SCRIPT.search(Path(path).name):
        return f"{path} is a local benchmark (headless browser / native load)"
    return None


def pytest_invocation(command: str, args: list[str]) -> bool:
    """Recognize pytest executables and Python module invocations."""
    tool = Path(command).name
    if tool in {"pytest", "py.test"}:
        return True
    if not re.fullmatch(r"python(?:\d+(?:\.\d+)?)?", tool):
        return False
    options = iter(args)
    for arg in options:
        if arg == "--" or not arg.startswith("-") or arg == "-":
            break
        if arg == "--check-hash-based-pycs":
            next(options, None)
            continue
        if arg.startswith("--"):
            continue
        for offset, option in enumerate(arg[1:], 2):
            if option == "m":
                return (arg[offset:] or next(options, "")) == "pytest"
            if option == "c":
                return False
            if option in {"W", "X"}:
                if not arg[offset:]:
                    next(options, None)
                break
    return False


def pytest_command(argv: list[str]) -> bool:
    """Recognize pytest in a wrapper command or an inline shell payload."""
    # Import lazily because the Bash guard imports this module for its classifier.
    from safe_bash_guard import SHELL_EXECUTABLES, segments, shell_command_payload, tokenize, unwrap_invocation

    executable, args = unwrap_invocation(argv)
    if pytest_invocation(executable, args):
        return True
    if executable in SHELL_EXECUTABLES and (payload := shell_command_payload(args)):
        return any(pytest_command(segment) for segment in segments(tokenize(payload)))
    return False


PYTEST_CI_HINT = ("Run pytest on an isolated runner. Use e2b_repo_run.py or heavy_slot.py run "
                  "for standalone checks, or ci_coordinator.py submit --mode pytest "
                  "for the product test environment. Pytest cannot fall back to the dev host.")


def heavy_reason(command: str, args: list[str]) -> str | None:
    """Return why `command args` is heavy local work, or None when allowed."""
    if not command or _info_only(args):
        return None
    if pytest_invocation(command, args):
        return PYTEST_CI_HINT
    if command in {"docker", "podman", "buildctl"} and (
            set(args) & {"build", "buildx", "bake"}):
        return "container builds must run off the dev server; openmates server uses prebuilt images"
    if command == "xcodebuild":
        return "Apple builds and tests require the macOS CI queue or the build Mac"
    if command in {"jest", "mocha", "ava"} or (command == "node" and "--test" in args):
        return f"{command} runs a test suite locally"
    if command == "cargo":
        return _cargo_reason(args)
    if command in RUST_COMPILERS:
        if command == "rustc" and any(arg.startswith("--print") for arg in args):
            return None
        return f"{command} compiles Rust/WASM locally"
    if command == "maturin" and args and args[0] in MATURIN_HEAVY:
        return f"maturin {args[0]} compiles Rust locally"
    if command == "vitest":
        return "vitest runs locally"
    if command == "playwright":
        return "playwright runs browsers locally"
    if command == "svelte-check":
        # Three parallel lanes running it directly held ~8 GB and froze the host (2026-11-11).
        return "svelte-check type-checks the whole UI package locally (several GB)"
    if command == "vite" and _first_non_option(args, set())[0] == "build":
        return "vite build runs locally"
    if command == "svelte-kit" and _first_non_option(args, set())[0] == "build":
        return "svelte-kit build runs locally"
    if command == "turbo":
        task = _first_non_option(args[1:] if args[:1] == ["run"] else args, set())[0]
        if task and HEAVY_SCRIPT_NAME.match(task):
            return f"turbo {task} runs a build/test task locally"
        return None
    if command == "npx":
        binary, index = _first_non_option(args, {"-p", "--package", "-c", "--call"})
        return heavy_reason(Path(binary).name, args[index + 1 :]) if binary else None
    if command in PACKAGE_MANAGERS:
        return _package_manager_reason(command, args)
    if command in BROWSERS and any(arg.startswith("--headless") for arg in args):
        return f"{command} --headless runs a local browser"
    if command in INTERPRETERS:
        if command.startswith("python") and len(args) >= 2 and args[0] == "-m":
            return _script_path_reason(args[1].replace(".", "/"))
        target, _ = _first_non_option(args, set())
        if target and command == "node":
            normalized = Path(target).as_posix()
            if (any(f"/{tool}/" in f"/{normalized}" for tool in ("playwright", "vitest", "jest", "webpack"))
                    or ("build" in args and any(f"/{tool}/" in f"/{normalized}" for tool in ("vite", "next")))):
                return f"{Path(target).name} runs a Node build or test suite locally"
        return _script_path_reason(target) if target else None
    if "/" in command or command.endswith((".sh", ".py", ".cjs", ".mjs", ".js")):
        return _script_path_reason(command)
    return None


def override_requested(tokens: list[str]) -> bool:
    return not restricted_dev_host() and (
        OVERRIDE_TOKEN in tokens or os.environ.get(OVERRIDE_ENV) == OVERRIDE_VALUE
    )


def block_message(reason: str) -> str:
    return f"BLOCKED: {reason}. {CI_HINT}"


def command_reason(argv: list[str]) -> str | None:
    """Classify the effective program inside wrappers and nested shell -c commands."""
    from safe_bash_guard import SHELL_EXECUTABLES, segments, shell_command_payload, tokenize, unwrap_invocation

    executable, args = unwrap_invocation(argv)
    if executable in SHELL_EXECUTABLES and (payload := shell_command_payload(args)):
        return next((reason for segment in segments(tokenize(payload)) if (reason := command_reason(segment))), None)
    return heavy_reason(executable, args)
