#!/usr/bin/env python3
"""Classify heavy local build/test/benchmark commands for the Bash guard.

The shared dev host dispatches heavyweight work to E2B. The same classifier
is used by the shell guard, the heavy command launcher, and the host worker.
Lightweight formatting and repository inspection remain available locally.
"""

from __future__ import annotations

import os
import re
import stat
from io import BytesIO
from pathlib import Path
import tokenize as python_tokenize

OVERRIDE_ENV = "OPENMATES_ALLOW_LOCAL_HEAVY"
OVERRIDE_VALUE = "real-inference"
OVERRIDE_TOKEN = f"{OVERRIDE_ENV}={OVERRIDE_VALUE}"

CI_HINT = (
    "Run builds and test suites in E2B using python3 scripts/heavy_slot.py run -- <command> "
    "or ci_coordinator.py submit (for example, --mode rust-check) for isolated GitHub CI. "
    "Apple checks go through the macOS CI queue, with TestFlight and physical devices on the build Mac."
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
SWIFT_COMPILERS = {"swiftc", "swift-frontend", "swift-build", "swift-test", "swift-run"}
FRONTEND_TOOLS = {"tsc", "tsserver", "tsup", "vite", "vitest", "webpack", "jest", "playwright",
                  "svelte-kit", "svelte-check", "wasm-pack", "next", "esbuild", "rollup"}
PACKAGE_MANAGER_OPTIONS_WITH_VALUES = {
    # pnpm's -w means --workspace-root (no value); npm/yarn's -w takes a workspace name.
    "pnpm": {"-C", "--dir", "--prefix", "--filter", "-F"},
    "npm": {"-C", "--prefix", "-w", "--workspace"},
    "yarn": {"--cwd"},
}
HEAVY_SCRIPT_NAME = re.compile(r"^(build|test|t|bench|benchmark|e2e|playwright|vitest|dev|preview|typecheck|type-check|check-types)(:|$)")
BROWSERS = {"chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "chrome", "chrome-headless-shell"}
BENCH_SCRIPT = re.compile(r"(^|[/_.-])(web_rust_bench|rust_bench|bench|benchmark)([/_.-]|$)", re.IGNORECASE)
INTERPRETERS = {"node", "python", "python3", "bun", "deno", "tsx", "ts-node"}
# Toolchains of other projects on the host (TASK-3137): any non-informational call builds or tests.
JVM_BUILDERS = {"gradle", "gradlew", "mvn", "mvnw", "sbt", "bazel", "bazelisk", "buck2"}
NATIVE_BUILDERS = {"ninja", "ctest", "scons"}
GO_HEAVY = {"build", "test", "install", "run", "vet", "generate"}
BUN_HEAVY = {"test", "build"}
DENO_HEAVY = {"test", "bench", "compile", "check"}
MESON_HEAVY = {"compile", "test", "install"}
PLATFORMIO = {"pio", "platformio"}
PLATFORMIO_HEAVY = {"run", "test", "check", "debug", "remote"}
TASK_RUNNERS = {"make", "gmake", "just"}
TASK_RUNNER_OPTIONS_WITH_VALUES = {"-C", "-f", "--file", "--directory", "-j", "--jobs", "-d", "--justfile",
                                   "--working-directory", "-t", "--taskfile", "-o", "-W"}
# A project's own build script, e.g. ops/build-vercel-preview.sh (25 Dec 2026: the guard saw only "bash").
BUILD_SCRIPT = re.compile(r"^build(?:[-_.][\w.-]+)?\.(?:sh|bash)$", re.IGNORECASE)
REMOTE_LAUNCHERS = ("e2b-run", "e2b.sh", "e2b_repo_run.py", "heavy_slot.py")
VERCEL_OPTIONS_WITH_VALUES = {"--cwd", "--token", "-t", "--scope", "-S", "--team", "-T", "-A", "--local-config",
                              "-Q", "--global-config"}
PYTHON_TEST_RUNNERS = {"tox", "nox", "hatch", "unittest"}
# Project wrappers such as scripts/cargo.sh or scripts/swift.sh: judged like the tool they wrap.
WRAPPED_TOOLS = {"cargo", "rustc", "swift", "swiftc", "xcodebuild", "npm", "pnpm", "yarn", "npx", "bun", "deno",
                 "go", "pytest", "vitest", "playwright", "tsc", "vite", "jest", "gradle", "mvn", "make",
                 "pio", "platformio", "docker"}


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
    return heavy_reason(action, rest) if action in FRONTEND_TOOLS else None


def _script_path_reason(path: str) -> str | None:
    if BENCH_SCRIPT.search(path) or BENCH_SCRIPT.search(Path(path).name):
        return f"{path} is a local benchmark (headless browser / native load)"
    return None


def _build_script_reason(path: str, cwd: Path | None) -> str | None:
    """A shell script named build*.sh, unless it only hands the work to E2B itself."""
    if not BUILD_SCRIPT.match(Path(path).name):
        return None
    try:
        lines = ((cwd or Path.cwd()) / path).read_text(errors="replace").splitlines()
    except OSError:
        lines = []
    if any(name in line for line in lines if not line.lstrip().startswith("#") for name in REMOTE_LAUNCHERS):
        return None
    return f"{path} is a build script"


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


def heavy_reason(command: str, args: list[str], cwd: Path | None = None) -> str | None:
    """Return why `command args` is heavy local work, or None when allowed."""
    if not command or _info_only(args):
        return None
    if pytest_invocation(command, args):
        return PYTEST_CI_HINT
    if command in {"docker", "podman", "buildctl"} and (
            set(args) & {"build", "buildx", "bake"}):
        return "container builds must run off the dev server; openmates server uses prebuilt images"
    if command in SWIFT_COMPILERS or (
            command == "swift" and args and args[0] not in {"package", "format", "sdk", "help", *INFO_FLAGS}
    ):
        return "Swift compilation and tests require E2B or the macOS CI queue"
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
    if command in {"tsc", "tsserver", "tsup"}:
        return f"{command} compiles or type-checks TypeScript locally"
    if command in {"vite", "webpack", "esbuild", "rollup"}:
        return f"{command} builds or serves frontend code locally"
    if command == "next" and _first_non_option(args, set())[0] in {"build", "dev", "start"}:
        return "Next.js builds or serves frontend code locally"
    # `vercel deploy` uploads a finished or remote build and stays allowed.
    if command in {"vercel", "vc"} and _first_non_option(args, VERCEL_OPTIONS_WITH_VALUES)[0] == "build":
        return "vercel build builds the site locally"
    # Remotion renders stay allowed: their source recordings are gitignored, so e2b-run would not upload them.
    if command == "trunk" and _first_non_option(args, set())[0] in {"build", "serve", "watch"}:
        return "trunk compiles Rust/WASM locally"
    if command == "svelte-kit" and _first_non_option(args, set())[0] == "build":
        return "svelte-kit build runs locally"
    if command == "turbo":
        task = _first_non_option(args[1:] if args[:1] == ["run"] else args, set())[0]
        if task and HEAVY_SCRIPT_NAME.match(task):
            return f"turbo {task} runs a build/test task locally"
        return None
    other = _other_toolchain_reason(command, args)
    if other:
        return other
    if command in {"npx", "bunx"}:
        binary, index = _first_non_option(args, {"-p", "--package", "-c", "--call"})
        return heavy_reason(Path(binary).name, args[index + 1 :]) if binary else None
    if command in PACKAGE_MANAGERS:
        return _package_manager_reason(command, args)
    if command.startswith("playwright_chromium") or command == "chrome-headless-shell" or (
            command in BROWSERS and any(arg.startswith("--headless") for arg in args)
    ):
        return f"{command} --headless runs a local browser"
    if command in INTERPRETERS and command.startswith("python") and args[:2] in (["-m", "unittest"],
                                                                                   ["-m", "tox"], ["-m", "nox"]):
        return f"python -m {args[1]} runs a test suite locally"
    if command in INTERPRETERS:
        code_flags = {"-c"} if command.startswith("python") else {"-e", "--eval"}
        if len(args) > 1 and args[0] in code_flags:
            return _browser_source_reason(args[1].encode(), python=command.startswith("python"))
        if command.startswith("python") and len(args) >= 2 and args[0] == "-m":
            return _script_path_reason(args[1].replace(".", "/"))
        target, _ = _first_non_option(args, set())
        if target and command in {"node", "bun", "deno", "tsx", "ts-node"}:
            tool = Path(target).stem
            if tool in FRONTEND_TOOLS:
                return heavy_reason(tool, args[args.index(target) + 1:])
            if "/playwright/" in target or "/@playwright/test/" in target:
                return "Playwright runs browsers locally"
        if target:
            return _script_path_reason(target) or _browser_script_reason(target, cwd)
        return None
    if "/" in command or command.endswith((".sh", ".py", ".cjs", ".mjs", ".js")):
        wrapped = Path(command).name.split(".")[0]
        if wrapped in WRAPPED_TOOLS and wrapped != Path(command).name:
            return heavy_reason(wrapped, args, cwd)
        return _build_script_reason(command, cwd) or _script_path_reason(command)
    return None


def _other_toolchain_reason(command: str, args: list[str]) -> str | None:
    """Builds and tests of the host's other toolchains (Go, Bun, Deno, JVM, C/C++, PlatformIO, task runners)."""
    sub, index = _first_non_option(args, set())
    if command == "go" and sub in GO_HEAVY:
        return f"go {sub} compiles Go locally"
    if command == "bun" and (sub in BUN_HEAVY or (
            sub == "run" and HEAVY_SCRIPT_NAME.match(_first_non_option(args[index + 1:], set())[0] or ""))):
        return f"bun {sub} runs a build/test locally"
    if command == "deno" and sub in DENO_HEAVY:
        return f"deno {sub} runs locally"
    if Path(command).name in JVM_BUILDERS and sub:
        return f"{Path(command).name} {sub} builds or tests locally"
    if command in NATIVE_BUILDERS or (command == "cmake" and "--build" in args) or (
            command == "meson" and sub in MESON_HEAVY):
        return f"{command} compiles native code locally"
    if command in PLATFORMIO and sub in PLATFORMIO_HEAVY:
        return f"{command} {sub} builds firmware locally"
    if command in PYTHON_TEST_RUNNERS:
        return f"{command} runs a test suite locally"
    if command in TASK_RUNNERS:
        target, _ = _first_non_option(args, TASK_RUNNER_OPTIONS_WITH_VALUES)
        # A bare `make` builds the default target; named targets count when they build or test.
        if not target or HEAVY_SCRIPT_NAME.match(target) or target in {"all", "install", "check", "ci", "lint-all"}:
            return f"{command} {target or '(default target)'} runs a build/test locally"
    return None


def override_requested(tokens: list[str]) -> bool:
    return not restricted_dev_host() and (
        OVERRIDE_TOKEN in tokens or os.environ.get(OVERRIDE_ENV) == OVERRIDE_VALUE
    )


def block_message(reason: str) -> str:
    return f"BLOCKED: {reason}. {CI_HINT}"


def _browser_script_reason(target: str, cwd: Path | None) -> str | None:
    if cwd is None or Path(target).suffix not in {".js", ".cjs", ".mjs", ".ts", ".py"}:
        return None
    path = cwd / target
    try:
        if not stat.S_ISREG(path.stat().st_mode):
            return None
        with path.open("rb") as source:
            body = source.read(64 * 1024)
    except OSError:
        return None
    return _browser_source_reason(body, python=path.suffix == ".py")


def _browser_source_reason(body: bytes, *, python: bool) -> str | None:
    if python:
        # A Python proof harness may store another program's source in a string.
        # Only inspect import tokens in the program that will actually execute.
        previous = ""
        try:
            for token in python_tokenize.tokenize(BytesIO(body).readline):
                name = token.string if token.type == python_tokenize.NAME else ""
                if name == "playwright" and previous in {"from", "import"}:
                    return "browser automation script runs locally"
                previous = name
        except (SyntaxError, UnicodeDecodeError, python_tokenize.TokenError):
            return None
        return None
    if re.search(
            rb"""(?:\bfrom\s+|\b(?:require|import)\s*\(\s*)['"]"""
            rb"""(?:@playwright/test|playwright(?:-core)?|puppeteer(?:-core)?)['"]""",
            body,
    ):
        return "browser automation script runs locally"
    return None


HEREDOC = re.compile(r"""(?<!<)<<-?\s*(?P<quote>['"]?)(?P<tag>[A-Za-z_]\w*)(?P=quote)\s*$""")


def inspect_heredocs(payload: str) -> tuple[str, str | None]:
    """Keep shell commands separate from data passed on standard input."""
    from safe_bash_guard import segments, tokenize

    lines = iter(payload.splitlines())
    shell_lines = []
    for line in lines:
        shell_lines.append(line)
        redirect = HEREDOC.search(line)
        if redirect is None:
            continue
        commands = segments(tokenize(line[:redirect.start()]))
        executable, args = unwrap_local_invocation(commands[-1] if commands else [])
        inspect_source = executable in INTERPRETERS and (not args or args[-1] == "-")
        body = []
        for source_line in lines:
            if source_line.lstrip("\t") == redirect["tag"]:
                break
            if inspect_source:
                body.append(source_line)
        if inspect_source and (
                reason := _browser_source_reason("\n".join(body).encode(), python=executable.startswith("python"))
        ):
            return "", reason
    return "\n".join(shell_lines), None


def unwrap_local_invocation(argv: list[str]) -> tuple[str, list[str]]:
    from safe_bash_guard import unwrap_invocation

    executable, args = unwrap_invocation(argv)
    while executable in {"exec", "nohup", "setsid", "taskset", "nice", "ionice", "xvfb-run", "rtk"}:
        if executable == "rtk":
            # The token-saving proxy runs its argument (`rtk cargo build`, `rtk proxy pytest`);
            # its own meta commands (gain, discover) classify as unknown programs and pass.
            executable, args = unwrap_invocation(args[1:] if args[:1] == ["proxy"] else args)
            continue
        options = {"-n", "-c", "-p", "-s", "--nice", "--server-args"} if executable != "taskset" else set()
        _, index = _first_non_option(args, options)
        if executable == "taskset":
            index += 1  # CPU list/mask
        executable, args = unwrap_invocation(args[index:])
    return executable, args


def shell_reason(payload: str, cwd: Path) -> str | None:
    """Check each executable with the working directory it will use."""
    from safe_bash_guard import embedded_shell_commands, segments, tokenize

    payload, reason = inspect_heredocs(payload)
    if reason:
        return reason
    for embedded in embedded_shell_commands(payload):
        if reason := shell_reason(embedded, cwd):
            return reason
    for segment in segments(tokenize(payload)):
        executable, args = unwrap_local_invocation(segment)
        if executable == "cd" and args:
            cwd /= args[-1]
        elif reason := command_reason(segment, cwd):
            return reason
    return None


def command_reason(argv: list[str], cwd: Path | None = None) -> str | None:
    """Classify the effective program inside wrappers and nested shell -c commands."""
    from safe_bash_guard import SHELL_EXECUTABLES, shell_command_payload

    executable, args = unwrap_local_invocation(argv)
    if executable in SHELL_EXECUTABLES and (payload := shell_command_payload(args)):
        return shell_reason(payload, cwd or Path.cwd())
    if executable in SHELL_EXECUTABLES:
        script, _ = _first_non_option(args, {"-o", "+o", "-O", "+O", "--rcfile", "--init-file"})
        # `bash -n build.sh` only checks the syntax.
        return _build_script_reason(script, cwd) if script and "-n" not in args else None
    return heavy_reason(executable, args, cwd)


if __name__ == "__main__":
    import sys

    from safe_bash_guard import tokenize

    if not override_requested(tokenize(sys.argv[1])) and (reason := shell_reason(sys.argv[1], Path(sys.argv[2]))):
        print(block_message(reason), file=sys.stderr)
        raise SystemExit(2)
