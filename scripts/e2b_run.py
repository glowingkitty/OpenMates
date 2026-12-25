#!/usr/bin/env python3
"""e2b-run: run a build, test, type check or Playwright command of any project in E2B.

The one command for every repository on the dev host (owner, 19 Dec 2026: E2B is the
obvious, fastest path; nothing heavy runs on the dev server). Run it from anywhere
inside a git checkout:

    e2b-run -- npm test
    e2b-run -- "cd frontend && npx playwright test tests/login.spec.ts"
    e2b-run --timeout 3600 -- cargo test --workspace

It uploads the checkout as it is on disk, including uncommitted and untracked files
(everything `git ls-files --cached --others --exclude-standard` lists; ignored files
such as node_modules stay behind), into the shared heavy-remote template (8 CPUs,
8 GB, Node, Rust, Python, Playwright browsers) inside the dev E2B capacity slot and
daily budget. JavaScript dependencies are installed there from the lockfile. The
command runs through `bash -lc` in the matching directory, so pipes and `&&` work;
its output streams back, the files it created or changed (test results, reports,
build output) are copied back into the checkout, and e2b-run exits with its status.

The host-wide hook (scripts/dev_host_heavy_hook.py) and the agent PATH shims
(scripts/agent_shims.py) send local builds and tests here. There is no dev-host
fallback: when E2B is unavailable it says so and exits 75.

Installed as ~/.local/bin/e2b-run by scripts/agent_shims.py install.
Tests: scripts/tests/test_e2b_run.py
"""

from __future__ import annotations

import argparse
import importlib.util
import io
import json
import os
import re
import shlex
import subprocess
import sys
import tarfile
import time
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

import e2b_dev_capacity  # noqa: E402 - sibling module; path set up above
import heavy_remote  # noqa: E402 - sibling module; path set up above

REMOTE_BASE = "/home/user/work"
STAGING = "/home/user"
RUN_MARKER = "/home/user/.e2b-run-start"
MAX_UPLOAD_FILE_BYTES = 50 * 2**20
# The committed tree is packed once per commit by `git archive` and reused; each run then packs
# only the files that differ from HEAD (TASK-790: packing every file of the checkout in Python
# for every run cost a full core per upload on the dev host).
BASE_CACHE = Path.home() / ".cache" / "openmates-e2b-run"
BASE_CACHE_KEEP = 3  # newest archives kept per repository, shared by all its worktrees
MAX_PULL_BYTES = 300 * 2**20
RUNS_LOG = Path.home() / ".local/state/devhost/e2b-runs.jsonl"
UNAVAILABLE = 75
NESTED_ENV = "OPENMATES_E2B_RUN"
SHELL_SYNTAX = re.compile(r"[|&;<>()$`*?\\[\]{}~\n]")
# Folders never copied back (dependency trees and caches the sandbox built for itself).
NO_PULL_DIRS = ("node_modules", ".git", ".pnpm-store", ".cache", "target", ".build", ".svelte-kit", ".vite",
                "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache")
INSTALLERS = (  # lockfile -> install command, first match wins
    ("pnpm-lock.yaml", "corepack pnpm install --frozen-lockfile --prefer-offline"),
    ("package-lock.json", "npm ci --no-audit --no-fund"),
    ("yarn.lock", "corepack yarn install --frozen-lockfile"),
    ("bun.lock", "bun install --frozen-lockfile"),
    ("bun.lockb", "bun install --frozen-lockfile"),
)
NODE_WORDS = ("npm", "npx", "pnpm", "yarn", "node", "bun", "vitest", "playwright", "jest", "tsc", "vite",
              "svelte", "eslint", "next", "astro", "turbo", "nx")


def say(message: str) -> None:
    print(f"e2b-run: {message}", file=sys.stderr, flush=True)


def repo_root(cwd: Path) -> Path:
    out = subprocess.run(["git", "-C", str(cwd), "rev-parse", "--show-toplevel"],
                         capture_output=True, text=True, check=False)
    if out.returncode != 0 or not out.stdout.strip():
        raise SystemExit("e2b-run: run it inside a git checkout (the checkout is what gets uploaded)")
    return Path(out.stdout.strip())


def source_files(root: Path) -> tuple[list[str], list[str]]:
    """Files to upload (tracked plus untracked, not ignored) and the ones skipped as too large."""
    listing = subprocess.run(["git", "-C", str(root), "ls-files", "-z", "--cached", "--others",
                              "--exclude-standard"], capture_output=True, check=True).stdout
    keep, large = [], []
    for raw in sorted(set(listing.split(b"\0"))):
        if not raw:
            continue
        rel = os.fsdecode(raw)
        path = root / rel
        if path.is_symlink():
            keep.append(rel)
        elif path.is_file():
            (large if path.stat().st_size > MAX_UPLOAD_FILE_BYTES else keep).append(rel)
    return keep, large


def _git_names(root: Path, *args: str) -> set[str]:
    out = subprocess.run(["git", "-C", str(root), *args], capture_output=True, check=False)
    return {os.fsdecode(raw) for raw in out.stdout.split(b"\0") if raw} if out.returncode == 0 else set()


def _archive_altered(root: Path, names: set[str]) -> set[str]:
    """Files `git archive` would leave out or rewrite (export-ignore, export-subst attributes)."""
    if not names:
        return set()
    out = subprocess.run(["git", "-C", str(root), "check-attr", "-z", "--stdin", "export-ignore", "export-subst"],
                         input=b"\0".join(os.fsencode(name) for name in sorted(names)) + b"\0",
                         capture_output=True, check=True).stdout.split(b"\0")
    return {os.fsdecode(out[index]) for index in range(0, len(out) - 2, 3)
            if out[index + 2] not in (b"unspecified", b"unset")}


def cache_name(root: Path) -> str:
    """One name for a repository and all its worktrees, so equal commits are packed only once.

    Named after the worktree before: 13 copies of 290 MB on the dev disk, several of them
    byte for byte the same commit (25 Dec 2026).
    """
    common = subprocess.run(["git", "-C", str(root), "rev-parse", "--path-format=absolute", "--git-common-dir"],
                            capture_output=True, text=True, check=True).stdout.strip()
    folder = Path(common)
    name = folder.parent.name if folder.name == ".git" else folder.name
    return re.sub(r"[^A-Za-z0-9._-]", "_", name)


def split_upload(root: Path, files: list[str]) -> tuple[Path | None, list[str], list[str]]:
    """(cached HEAD archive or None, files that differ from HEAD, HEAD files to delete after unpacking).

    Unpacking the HEAD archive, then the overlay, then deleting the listed files gives exactly
    ``files``: the overlay holds modified and untracked files, the delete list holds files that
    are gone locally or skipped as too large.
    """
    head = subprocess.run(["git", "-C", str(root), "rev-parse", "--verify", "-q", "HEAD^{tree}"],
                          capture_output=True, text=True, check=False).stdout.strip()
    if not re.fullmatch(r"[0-9a-f]{40,64}", head):
        return None, files, []
    head_files = _git_names(root, "ls-tree", "-r", "-z", "--name-only", "HEAD")
    changed = _git_names(root, "diff", "--name-only", "-z", "--no-renames", "HEAD")
    wanted = set(files)
    changed |= _archive_altered(root, head_files)
    overlay = [rel for rel in files if rel not in head_files or rel in changed]
    remove = sorted(rel for rel in head_files if rel not in wanted)
    BASE_CACHE.mkdir(parents=True, exist_ok=True)
    name = cache_name(root)
    base = BASE_CACHE / f"{name}-{head}.tar.gz"
    if not base.is_file():
        partial = base.with_suffix(f".{os.getpid()}.tmp")
        subprocess.run(["git", "-C", str(root), "-c", "core.compression=1", "archive", "--format=tar.gz",
                        "-o", str(partial), head], check=True)
        partial.replace(base)
        # Exact name match: the archives of "shop-refined" are not archives of "shop".
        own = re.compile(rf"{re.escape(name)}-[0-9a-f]{{40,64}}\.tar\.gz")
        siblings = []
        for path in BASE_CACHE.iterdir():
            try:
                if own.fullmatch(path.name):
                    siblings.append((path.stat().st_mtime, path))
            except FileNotFoundError:
                continue  # another worktree's run removed it in the meantime
        siblings = [path for _, path in sorted(siblings, reverse=True)]
        for old in siblings[BASE_CACHE_KEEP:]:
            old.unlink(missing_ok=True)
    else:
        os.utime(base)
    return base, overlay, remove


def pack(root: Path, rels: list[str]) -> bytes:
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz", compresslevel=1) as archive:
        for rel in rels:
            archive.add(root / rel, arcname=rel, recursive=False)
    return buffer.getvalue()


def shell_command(words: list[str]) -> str:
    """One shell line: a single argument is taken as written, several are quoted."""
    return words[0] if len(words) == 1 else shlex.join(words)


def install_dirs(root: Path, rel_cwd: Path, command: str) -> list[tuple[str, str]]:
    """(directory relative to root, install command) for the JavaScript projects the command needs."""
    words = command.replace("&&", " ").replace(";", " ").split()
    if not any(w.split("/")[-1] in NODE_WORDS or w.startswith("npm:") for w in words):
        return []
    if any(w in {"install", "ci", "i", "add"} for w in words[1:3]) and words[0] in {"npm", "pnpm", "yarn", "bun"}:
        return []  # the command is itself the install
    found: list[tuple[str, str]] = []
    candidates = [rel_cwd, *rel_cwd.parents]
    for rel in candidates:
        directory = root / rel
        if not (directory / "package.json").is_file():
            continue
        for lockfile, installer in INSTALLERS:
            if (directory / lockfile).is_file():
                found.append((str(rel), installer))
                break
    # A workspace installs once at its root: keep only the outermost directory with a lockfile.
    return found[-1:] if found else []


def pull_script(remote_root: str) -> str:
    prune = " -o ".join(f"-name {shlex.quote(name)}" for name in NO_PULL_DIRS)
    return (f"cd {shlex.quote(remote_root)} && find . \\( {prune} \\) -prune -o -type f -newer {RUN_MARKER} -print")


def pull_back(sbx, root: Path, remote_root: str) -> int:
    listing = heavy_remote.checked(sbx, pull_script(remote_root), 120, "listing changed files")
    rels = [line[2:] for line in listing.splitlines() if line.startswith("./") and ".." not in Path(line[2:]).parts]
    if not rels:
        return 0
    sbx.files.write(f"{STAGING}/e2b-run-pull.txt", "\n".join(rels))
    size = int(heavy_remote.checked(
        sbx, f"cd {shlex.quote(remote_root)} && tr '\\n' '\\0' < {STAGING}/e2b-run-pull.txt "
             "| du -cb --files0-from=- | tail -1 | cut -f1", 120, "measuring outputs").strip() or 0)
    if size > MAX_PULL_BYTES:
        say(f"outputs are {size / 2**20:.0f} MB, over the {MAX_PULL_BYTES / 2**20:.0f} MB copy-back limit; "
            "not copied back (narrow the command or write fewer artifacts)")
        return 0
    heavy_remote.checked(sbx, f"cd {shlex.quote(remote_root)} && tar -czf {STAGING}/e2b-run-pull.tgz "
                              f"-T {STAGING}/e2b-run-pull.txt", 600, "packing outputs")
    data = bytes(sbx.files.read(f"{STAGING}/e2b-run-pull.tgz", format="bytes"))
    count = 0
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        for member in archive.getmembers():
            rel = Path(member.name)
            if not member.isfile() or rel.is_absolute() or ".." in rel.parts:
                continue
            local = root / rel
            local.parent.mkdir(parents=True, exist_ok=True)
            local.write_bytes(archive.extractfile(member).read())
            os.chmod(local, member.mode & 0o777)
            count += 1
    return count


def record_run(root: Path, code: int) -> None:
    """Note the finished run for the orchestration service, which reads it as test evidence of the chat.

    Stopgap until the Rust replacement of this runner: one line per run, no command text.
    """
    chat = os.environ.get("CLAUDE_CODE_SESSION_ID") or os.environ.get("CODEX_THREAD_ID") or ""
    line = json.dumps({"at": int(time.time()), "chat": chat, "root": str(root), "exit": code})
    try:
        RUNS_LOG.parent.mkdir(parents=True, exist_ok=True)
        with RUNS_LOG.open("a", encoding="utf-8") as handle:
            handle.write(line + "\n")
    except OSError as error:
        say(f"run not recorded as test evidence: {error}")


def run(root: Path, rel_cwd: Path, command: str, timeout: int, pull: bool) -> int:
    from e2b import CommandExitException, Sandbox, SandboxException, TimeoutException

    files, large = source_files(root)
    for rel in large:
        say(f"not uploaded (over {MAX_UPLOAD_FILE_BYTES // 2**20} MB): {rel}")
    base, overlay, remove = split_upload(root, files)
    # Opened now: a run of another worktree may remove the file while this one waits for a slot.
    base_file = base.open("rb") if base is not None else None
    archive = pack(root, overlay)
    remote_root = f"{REMOTE_BASE}/{root.name}"
    remote_cwd = str(Path(remote_root) / rel_cwd)
    slot = e2b_dev_capacity.acquire(f"e2b-run: {root.name}", timeout + 900, announce=say)
    if slot is None:
        say("no E2B capacity available right now; nothing ran (retry, or use the project's CI)")
        return UNAVAILABLE
    with slot:
        if exhausted := e2b_dev_capacity.budget_exhausted():
            say(f"E2B budget used up: {exhausted}; nothing ran (use the project's CI)")
            return UNAVAILABLE
        started = time.monotonic()
        sbx = Sandbox.create(template=heavy_remote.TEMPLATE_ALIAS, timeout=timeout + 900,
                             api_key=heavy_remote.e2b_api_key(), metadata={**heavy_remote.owner_labels("e2b-run", str(root), command[:100], timeout),
                                                                      "repo": root.name})
        try:
            quoted = shlex.quote(remote_root)
            unpack = f"mkdir -p {quoted}"
            if base_file is not None:
                with base_file:
                    sbx.files.write(f"{STAGING}/e2b-run-base.tgz", base_file.read())
                unpack += f" && tar -xzf {STAGING}/e2b-run-base.tgz -C {quoted}"
            sbx.files.write(f"{STAGING}/e2b-run-src.tgz", archive)
            unpack += f" && tar -xzf {STAGING}/e2b-run-src.tgz -C {quoted}"
            if remove:
                sbx.files.write(f"{STAGING}/e2b-run-delete.txt", "\0".join(remove))
                unpack += f" && (cd {quoted} && xargs -0 rm -f -- < {STAGING}/e2b-run-delete.txt)"
            # Absolute paths of the dev host (configs, scripts) resolve to the uploaded copy.
            heavy_remote.checked(
                sbx, f"{unpack} && "
                     f"sudo mkdir -p {shlex.quote(str(root.parent))} && sudo ln -sfn {quoted} {shlex.quote(str(root))} && "
                     f"cd {quoted} && git init -q && git add -A >/dev/null 2>&1 && "
                     "git -c user.name=e2b -c user.email=e2b@example.org commit -qm snapshot >/dev/null 2>&1; true",
                300, "unpacking the checkout")
            env = heavy_remote.sandbox_env("playwright" if "playwright" in command else "node")
            for rel, installer in install_dirs(root, rel_cwd, command):
                say(f"installing dependencies in {rel or '.'} ({installer.split()[0:2]})")
                heavy_remote.checked(sbx, f"cd {shlex.quote(str(Path(remote_root) / rel))} && CI=1 {installer}",
                                     1200, "dependency install")
            heavy_remote.checked(sbx, f"touch {RUN_MARKER} && sleep 1", 30, "marking the run start")
            say(f"running in E2B ({heavy_remote.SANDBOX_CPUS} CPUs; {len(files)} files, {len(overlay)} changed since HEAD packed; "
                f"setup {time.monotonic() - started:.0f}s): {command[:160]}")
            try:
                result = sbx.commands.run(
                    f"bash -lc {shlex.quote(command)}", cwd=remote_cwd, envs=env, timeout=timeout,
                    on_stdout=lambda data: (sys.stdout.write(data), sys.stdout.flush()),
                    on_stderr=lambda data: (sys.stderr.write(data), sys.stderr.flush()),
                    retain_output=False)
                code = result.exit_code
            except CommandExitException as error:
                code = error.exit_code
            except TimeoutException:
                say(f"command timed out after {timeout}s")
                code = 124
            if pull:
                copied = pull_back(sbx, root, remote_root)
                if copied:
                    say(f"copied back {copied} created or changed files")
            say(f"exit {code} after {time.monotonic() - started:.0f}s")
            record_run(root, code)
            return code
        except heavy_remote.RemoteUnavailable as error:
            say(f"E2B setup failed, nothing ran: {error}")
            return UNAVAILABLE
        finally:
            try:
                sbx.kill()
            except SandboxException as error:
                say(f"sandbox cleanup failed; it expires on its own: {error}")
            e2b_dev_capacity.record_spend(time.monotonic() - started, heavy_remote.SANDBOX_CPUS,
                                          heavy_remote.SANDBOX_MEMORY_MB)


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog="e2b-run", description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--timeout", type=int, default=3600, help="command timeout in seconds (default 3600)")
    parser.add_argument("--cwd", type=Path, default=None, help="directory to run in (default: current)")
    parser.add_argument("--no-pull", action="store_true", help="do not copy created or changed files back")
    parser.add_argument("command", nargs=argparse.REMAINDER, help="-- then the command")
    args = parser.parse_args(argv)
    args.command = args.command[1:] if args.command[:1] == ["--"] else args.command
    if not args.command or args.timeout <= 0:
        parser.error("give the command after --, e.g. e2b-run -- npm test")
    return args


def heavy_slot_words(root: Path, command: list[str]) -> list[str]:
    """argv for OpenMates' heavy_slot when `root` has one and the command is a plain one.

    heavy_slot runs a single program, no shell syntax; a pipeline or `&&` chain takes
    the generic path below, which works in every repository.
    """
    if not ((root / "scripts" / "heavy_slot.py").is_file() and (root / "scripts" / "heavy_remote.py").is_file()):
        return []
    if len(command) > 1:
        return command
    if not command or SHELL_SYNTAX.search(command[0]):
        return []
    return shlex.split(command[0])


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    args = parse_args(argv)
    # Agent PATH shims refuse instead of re-entering e2b-run when a runner falls back to local.
    os.environ[NESTED_ENV] = "1"
    cwd = (args.cwd or Path.cwd()).resolve()
    root = repo_root(cwd)
    if words := heavy_slot_words(root, args.command):
        # OpenMates keeps a prebuilt template of its own tree: same E2B slot, faster start.
        os.chdir(cwd)
        os.execv(sys.executable, [sys.executable, str(root / "scripts" / "heavy_slot.py"), "run", "--", *words])
    if importlib.util.find_spec("e2b") is None:
        python = heavy_remote.VENV_DIR / "bin" / "python"
        if python.is_file() and Path(sys.executable) != python:
            os.execv(python, [str(python), str(Path(__file__).resolve()), *argv])
        say("E2B SDK missing; run python3 /home/superdev/projects/OpenMates/scripts/heavy_slot.py remote-setup")
        return UNAVAILABLE
    try:
        return run(root, cwd.relative_to(root), shell_command(args.command), args.timeout, not args.no_pull)
    except heavy_remote.RemoteUnavailable as error:
        say(f"E2B unavailable, nothing ran: {error}")
        return UNAVAILABLE


if __name__ == "__main__":
    sys.exit(main())
