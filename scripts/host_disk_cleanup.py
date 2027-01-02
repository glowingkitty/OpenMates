#!/usr/bin/env python3
"""Age-based cleanup of host scratch space that no repository inventory owns.

Covers what the repository-scoped `managed` cleanup cannot see:
  * top-level entries in /tmp owned by this user, untouched for TMP_MAX_AGE_DAYS
    (newest mtime anywhere inside) and not used by any running process;
  * worktree recovery archives older than RECOVERY_MAX_AGE_DAYS.

Also applies the approved retention rule (age by mtime, never while in use):
  * CI artifact dirs under test-results/ci-runs and logs/ci-candidates older than
    CI_ARTIFACT_MAX_AGE_DAYS, unless a queued, running, preparing or otherwise
    non-terminal job in logs/ci-coordinator/queue.sqlite3 references them (the
    queue is opened read-only; an unreadable queue skips these categories);
  * old screenshots and videos under dev proof directories; preserve receipts,
    recent files, and captures from active jobs;
  * Rust target/ dirs of managed worktrees, ~/.cache/openmates-rust-* caches and
    other cargo target dirs ~/.cache/*-target unchanged for RUST_IDLE_HOURS,
    unless a cargo/rustc process uses them;
  * per-session agent scratch in ~/.cache (entries named after a 4-hex session
    id, e.g. ``3e82-pkgs``) untouched for CACHE_SCRATCH_MAX_AGE_DAYS and not in
    use. Shared tool caches (pip, uv, ms-playwright, ...) are never touched.
  * packed checkout copies that e2b-run keeps in ~/.cache/openmates-e2b-run,
    untouched for E2B_UPLOAD_MAX_AGE_HOURS; the next run packs them again.
  * videos and pictures of AI test user runs in ~/.openmates/ai-test-users older than
    AI_TEST_USER_MEDIA_MAX_AGE_DAYS; reports, run records and secrets stay.
  * generated product-runtime translations older than one day, preserving the
    runtime checkout's commit and every container bind mount.

Then enforces the per-category size budgets (scripts/host_disk_budgets.py).

Runs as the disk coordinator's `host` cleanup kind. Outside the elected owner it
only queues that maintenance (same handoff as docker-cleanup.sh), so cleanup
never races admission. `--dry-run` (default without --apply) reports only.
Architecture: scripts/disk_coordinator.py, scripts/resource_budget.py.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import stat
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import disk_policy  # noqa: E402 - sibling module, path set just above

# Ages come from the versioned policy (config/disk-policy/dev-host.json).
_POLICY = disk_policy.load("dev-host")
TMP_MAX_AGE_DAYS = disk_policy.rule(_POLICY, "tmp-scratch")["max_age_days"]
RECOVERY_MAX_AGE_DAYS = disk_policy.rule(_POLICY, "recovery-archives")["max_age_days"]
CI_ARTIFACT_MAX_AGE_DAYS = disk_policy.rule(_POLICY, "ci-artifacts-age")["max_age_days"]
PROOF_MEDIA_MAX_AGE_DAYS = disk_policy.rule(_POLICY, "proof-media")["max_age_days"]
PROOF_MEDIA_SUFFIXES = {".webm", ".mp4", ".mov", ".mkv", ".png", ".jpg", ".jpeg"}
RUST_IDLE_HOURS = disk_policy.rule(_POLICY, "rust-idle")["max_age_hours"]
CACHE_SCRATCH_MAX_AGE_DAYS = disk_policy.rule(_POLICY, "session-cache-scratch")["max_age_days"]
E2B_UPLOAD_MAX_AGE_HOURS = disk_policy.rule(_POLICY, "e2b-run-uploads")["max_age_hours"]
E2B_UPLOAD_CACHE = "openmates-e2b-run"
AI_TEST_USER_MEDIA_MAX_AGE_DAYS = disk_policy.rule(_POLICY, "ai-test-user-media")["max_age_days"]
AI_TEST_USER_RUN_RE = re.compile(r"^[0-9]{8}-[0-9]{6}(?:-[A-Za-z0-9._-]+)?$")
TRANSLATION_MAX_AGE_DAYS = disk_policy.rule(_POLICY, "runtime-translations")["max_age_days"]
TRANSLATION_ARTIFACT_RE = re.compile(r"([0-9a-f]{40})-v[0-9]+")
SESSION_SCRATCH_RE = re.compile(r"^[0-9a-f]{4}-[A-Za-z0-9._-]+$")
# Sibling folders holding one-off worktree recovery archives (same retention).
EXTRA_RECOVERY_DIRS = ("OpenMates-worktree-recovery-archives",)
TERMINAL_JOB_STATES = ("success", "failure", "cancelled")
# Exit status of an applied pass that still leaves less than the floor free.
FLOOR_BREACH_EXIT = 2
JOB_REFERENCE_COLUMNS = ("id", "source", "run_id", "prepared_run_id", "preparation_id",
                         "preparation_key", "candidate_tree", "candidate_base")
CARGO_COMMANDS = frozenset({"cargo", "rustc", "rustdoc", "clippy-driver", "cargo-clippy"})
# Sockets, session runtimes and live agent scratch spaces are never touched.
PROTECTED_TMP_PREFIXES = (
    "claude-", "tmux-", "systemd-private-", "snap-private-tmp", ".X", ".ICE-unix",
    ".font-unix", ".XIM-unix", ".Test-unix", "ssh-", "pulse-", "dbus-", "vscode-",
    "openmates-docker-cleanup.lock",
)


def _in_use_paths(uid: int) -> list[str]:
    """Working directories and open files of this user's processes."""
    used: list[str] = []
    for proc in Path("/proc").iterdir():
        if not proc.name.isdigit():
            continue
        try:
            if proc.stat().st_uid != uid:
                continue
            used.append(os.readlink(proc / "cwd"))
            for fd in (proc / "fd").iterdir():
                target = os.readlink(fd)
                if target.startswith("/"):
                    used.append(target)
        except OSError:
            continue
    return used


def _within(path: str, root: str) -> bool:
    return path == root or path.startswith(root.rstrip("/") + "/")


def _cargo_paths(uid: int) -> list[str]:
    """Directories named by running cargo/rustc processes (cwd, env, arguments)."""
    found: list[str] = []
    for proc in Path("/proc").iterdir():
        if not proc.name.isdigit():
            continue
        try:
            if proc.stat().st_uid != uid:
                continue
            if (proc / "comm").read_text().strip() not in CARGO_COMMANDS:
                continue
            found.append(os.readlink(proc / "cwd"))
            values = (proc / "environ").read_bytes().split(b"\0")
            values += (proc / "cmdline").read_bytes().split(b"\0")
        except OSError:
            continue
        for raw in values:
            text = raw.decode(errors="ignore").split("=", 1)[-1]
            if text.startswith("/"):
                found.append(text)
    return found


def _active_job_references(repository: Path) -> set[str] | None:
    """Identifiers held by non-terminal jobs; None when the queue cannot be read."""
    queue = repository / "logs/ci-coordinator/queue.sqlite3"
    if not queue.is_file():
        return set()
    marks = ",".join("?" * len(TERMINAL_JOB_STATES))
    try:
        with sqlite3.connect(f"file:{queue}?mode=ro", uri=True, timeout=2) as db:
            rows = db.execute(
                f"SELECT {','.join(JOB_REFERENCE_COLUMNS)} FROM jobs WHERE state NOT IN ({marks})",
                TERMINAL_JOB_STATES).fetchall()
    except sqlite3.Error:
        return None
    return {str(value) for row in rows for value in row if value}


def _translation_references(runtime: Path) -> tuple[str, list[str]] | None:
    """Keep generated data when either Git or Docker cannot report its users."""
    try:
        containers = subprocess.check_output(
            ["docker", "ps", "-aq"], text=True, timeout=30).split()
        mounts = subprocess.check_output(
            ["docker", "inspect", "--format", "{{range .Mounts}}{{println .Source}}{{end}}",
             *containers], text=True, timeout=30).splitlines() if containers else []
        commit = subprocess.check_output(
            ["git", "-C", str(runtime / "product-stack"), "rev-parse", "--verify", "HEAD"],
            text=True, timeout=15).strip()
    except (OSError, subprocess.SubprocessError):
        return None
    if not re.fullmatch(r"[0-9a-f]{40}", commit):
        return None
    return commit, [mount for mount in mounts if mount.startswith("/")]


def _translation_candidates(repository: Path, now: float) -> list[tuple[Path, str, float, None]]:
    runtime = repository.parent / ".openmates-runtime"
    store = runtime / "translations"
    if not store.is_dir() or store.resolve() != store:
        return []
    references = _translation_references(runtime)
    if references is None:
        return []
    commit, mounts = references
    cutoff = now - TRANSLATION_MAX_AGE_DAYS * 86400
    found = []
    for path in store.iterdir():
        match = TRANSLATION_ARTIFACT_RE.fullmatch(path.name)
        if not match or match[1] == commit or path.is_symlink() or not path.is_dir():
            continue
        if _mtime_after(path, cutoff) or any(
            _within(mount, str(path)) or _within(str(path), mount) for mount in mounts
        ):
            continue
        if {entry.name for entry in path.iterdir()} == {
            "manifest.json", "locales", "docker-compose.translations.json",
        }:
            found.append((path, "translations", cutoff, None))
    return found


def _mtime_after(path: Path, cutoff: float) -> bool:
    try:
        return path.stat().st_mtime > cutoff
    except OSError:
        return True


def _retention_candidates(repository: Path, cache_root: Path, now: float,
                          references: set[str] | None) -> list[tuple[Path, str, float, Path | None]]:
    """(path, category, cutoff, owner_root) for the CI artifact and Rust rules."""
    found: list[tuple[Path, str, float, Path | None]] = []
    ci_cutoff = now - CI_ARTIFACT_MAX_AGE_DAYS * 86400
    rust_cutoff = now - RUST_IDLE_HOURS * 3600
    if references is not None:
        for category, base in (("ci_run", repository / "test-results/ci-runs"),
                               ("ci_candidate", repository / "logs/ci-candidates")):
            if not base.is_dir():
                continue
            for entry in base.iterdir():
                if entry.is_dir() and not entry.is_symlink() and entry.name not in references:
                    found.append((entry, category, ci_cutoff, None))
    if references is not None:
        proof_cutoff = now - PROOF_MEDIA_MAX_AGE_DAYS * 86400
        proof_roots = (repository / "test-results/recordings",
                       repository.parent / ".openmates-runtime/product-stack/test-results")
        for base in proof_roots:
            if not base.is_dir() or base.resolve(strict=False) != base:
                continue
            for directory, folders, files in os.walk(base):
                parent = Path(directory)
                folders[:] = [name for name in folders
                              if name not in references and not (parent / name).is_symlink()]
                for name in files:
                    path = parent / name
                    if (path.suffix.lower() in PROOF_MEDIA_SUFFIXES and path.stem not in references
                            and not path.is_symlink()):
                        found.append((path, "proof_media", proof_cutoff, None))
    for worktree in sorted((repository / ".openmates-agent-worktrees").glob("agent-*")):
        target = worktree / "target"
        if target.is_dir() and not target.is_symlink():
            found.append((target, "rust_target", rust_cutoff, worktree))
    if cache_root.is_dir():
        scratch_cutoff = now - CACHE_SCRATCH_MAX_AGE_DAYS * 86400
        for entry in sorted(cache_root.iterdir()):
            if entry.is_symlink() or not (entry.is_dir() or entry.is_file()):
                continue
            if entry.name.startswith("openmates-rust-") or (
                    entry.name.endswith("-target") and entry.is_dir()):
                found.append((entry, "rust_cache", rust_cutoff, None))
            elif SESSION_SCRATCH_RE.match(entry.name):
                found.append((entry, "cache_scratch", scratch_cutoff, None))
        uploads = cache_root / E2B_UPLOAD_CACHE
        if uploads.is_dir() and not uploads.is_symlink():
            upload_cutoff = now - E2B_UPLOAD_MAX_AGE_HOURS * 3600
            for entry in sorted(uploads.iterdir()):
                if entry.is_file() and not entry.is_symlink():
                    found.append((entry, "e2b_upload", upload_cutoff, None))
    return found


def _ai_test_user_media(runs: Path, now: float) -> list[tuple[Path, str, float, None]]:
    """Recordings inside dated run folders only; every other file there is left alone."""
    if not runs.is_dir() or runs.is_symlink():
        return []
    cutoff = now - AI_TEST_USER_MEDIA_MAX_AGE_DAYS * 86400
    return [(path, "ai_test_user_media", cutoff, None)
            for run_dir in sorted(runs.iterdir())
            if AI_TEST_USER_RUN_RE.match(run_dir.name) and run_dir.is_dir() and not run_dir.is_symlink()
            for path in sorted(run_dir.rglob("*"))
            if path.suffix.lower() in PROOF_MEDIA_SUFFIXES and path.is_file() and not path.is_symlink()]


def _scan(path: Path, cutoff: float) -> tuple[bool, int]:
    """Return (stale, bytes). Stops at the first entry newer than cutoff."""
    total = 0
    pending = [path]
    while pending:
        current = pending.pop()
        try:
            info = current.lstat()
        except OSError:
            continue
        if info.st_mtime > cutoff:
            return False, 0
        total += info.st_blocks * 512
        if stat.S_ISDIR(info.st_mode):
            try:
                pending.extend(current.iterdir())
            except OSError:
                return False, 0  # unreadable content is not provably stale
    return True, total


def _candidates(tmp_root: Path, recovery_root: Path, now: float, uid: int) -> list[tuple[Path, str, float]]:
    found: list[tuple[Path, str, float]] = []
    tmp_cutoff = now - TMP_MAX_AGE_DAYS * 86400
    recovery_cutoff = now - RECOVERY_MAX_AGE_DAYS * 86400
    if tmp_root.is_dir():
        for entry in tmp_root.iterdir():
            try:
                info = entry.lstat()
            except OSError:
                continue
            if info.st_uid != uid or entry.name.startswith(PROTECTED_TMP_PREFIXES):
                continue
            if not (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode)):
                continue  # sockets, fifos and links stay
            found.append((entry, "tmp", tmp_cutoff))
    extra = [recovery_root.parent / name for name in EXTRA_RECOVERY_DIRS]
    for base in (recovery_root / "expired-worktrees", recovery_root, *extra):
        if not base.is_dir():
            continue
        for entry in base.iterdir():
            if entry.name == "expired-worktrees" or entry.is_symlink():
                continue
            found.append((entry, "worktree_recovery", recovery_cutoff))
    return found


def run(tmp_root: Path, recovery_root: Path, *, apply: bool, now: float | None = None,
        uid: int | None = None, in_use: list[str] | None = None,
        repository: Path | None = None, cache_root: Path | None = None,
        cargo_paths: list[str] | None = None, budgets: bool = False,
        free_bytes: int | None = None, dev_db: bool = False) -> dict:
    now = time.time() if now is None else now
    uid = os.getuid() if uid is None else uid
    in_use = _in_use_paths(uid) if in_use is None else in_use
    report = {"apply": apply, "inspected": 0, "deleted": [], "reclaimed_bytes": 0,
              "skipped": {"recent": 0, "in_use": 0, "permission": 0}, "failures": []}
    jobs = []
    if repository is not None:
        references = _active_job_references(repository)
        if references is None:
            report["skipped"]["queue_unreadable"] = 1
        cargo = _cargo_paths(uid) if cargo_paths is None else cargo_paths
        cache = cache_root or Path.home() / ".cache"
        jobs = _retention_candidates(repository, cache, now, references)
        jobs += _ai_test_user_media(cache.parent / ".openmates/ai-test-users", now)
    work = [(p, c, cut, None) for p, c, cut in _candidates(tmp_root, recovery_root, now, uid)]
    if repository is not None:
        jobs = _translation_candidates(repository, now) + jobs
    root_owned: list[tuple[Path, str, int]] = []
    for path, category, cutoff, owner in work + jobs:
        report["inspected"] += 1
        prefix = str(path)
        if any(item == prefix or item.startswith(prefix + "/") for item in in_use):
            report["skipped"]["in_use"] += 1
            continue
        if category.startswith("rust_") and any(
                _within(item, prefix) or (owner is not None and _within(item, str(owner)))
                for item in cargo):
            report["skipped"]["in_use"] += 1
            continue
        stale, size = _scan(path, cutoff)
        if not stale:
            report["skipped"]["recent"] += 1
            continue
        if apply:
            try:
                if path.is_dir() and not path.is_symlink():
                    shutil.rmtree(path)
                else:
                    path.unlink()
            except PermissionError:
                # Root-owned leftovers written by containers: removed below through a
                # throwaway container (scripts/host_disk_root_leftovers.py).
                root_owned.append((path, category, size))
                continue
            except OSError as error:
                report["failures"].append({"path": prefix, "error": type(error).__name__})
                continue
        report["deleted"].append({"path": prefix, "category": category, "bytes": size})
        report["reclaimed_bytes"] += size
    if root_owned:
        _remove_root_owned(report, root_owned, [r for r in (repository, recovery_root) if r is not None])
    if budgets and repository is not None:
        # Size budgets after the age rules: whatever is still over its cap goes, oldest first.
        import host_disk_budgets  # noqa: E402 - repo-local module; main() puts scripts/ on sys.path

        report["budgets"] = host_disk_budgets.enforce(repository, apply=apply, in_use=in_use, cargo=cargo,
                                                      references=references, now=now)
        report["reclaimed_bytes"] += report["budgets"]["reclaimed_bytes"]
        import host_disk_projects  # noqa: E402 - repo-local module, same path as above

        # Sibling projects' worktrees (rebuildable dirs, idle checkouts, stray dev servers).
        report["projects"] = host_disk_projects.run(apply=apply, now=now, free_bytes=free_bytes)
        report["reclaimed_bytes"] += report["projects"]["reclaimed_bytes"]
        if dev_db:
            import host_disk_dev_db  # noqa: E402 - repo-local module, same path as above

            # Old dev database history (rule dev-db-history; owner, 22 Dec 2026).
            try:
                report["dev_db"] = host_disk_dev_db.run(apply=apply)
            except (RuntimeError, OSError, subprocess.SubprocessError) as error:
                report["failures"].append({"path": "dev-db-history", "error": f"{type(error).__name__}: {error}"[:300]})
            else:
                report["reclaimed_bytes"] += report["dev_db"]["reclaimed_bytes"]
    if repository is not None:
        # The floor check (TASK-5181): a pass that leaves less than the 10 GiB floor
        # fails, so the coordinator records it, retries after its backoff and shows it.
        try:
            from scripts import resource_budget
        except ModuleNotFoundError:
            import resource_budget  # main() puts scripts/ on sys.path

        measured = Path(repository)
        while not measured.exists() and measured != measured.parent:
            measured = measured.parent  # same filesystem as the repository would be on
        free = shutil.disk_usage(measured).free if free_bytes is None else free_bytes
        report["free_after"] = free
        report["floor_breached"] = free < resource_budget.MIN_FREE
        report["below_cleanup_target"] = free < resource_budget.CLEANUP_TARGET_FREE
    return report


def _remove_root_owned(report: dict, found: list[tuple[Path, str, int]], roots: list[Path]) -> None:
    """Chosen candidates this user could not remove: hand them to the root-owned leftover helper."""
    try:
        from scripts import host_disk_root_leftovers
    except ModuleNotFoundError:
        import host_disk_root_leftovers  # main() puts scripts/ on sys.path

    result = host_disk_root_leftovers.remove([path for path, _, _ in found],
                                             [Path(root) for root in roots], apply=True)
    removed = set(result["removed"])
    for path, category, size in found:
        if str(path) in removed:
            report["deleted"].append({"path": str(path), "category": category, "bytes": size, "as": "root"})
            report["reclaimed_bytes"] += size
        else:
            report["skipped"]["permission"] += 1
    report["root_leftovers"] = {"removed": len(removed), "refused": len(result["refused"]),
                                "failed": result["failed"][:5], "image": result["image"]}


def _coordinated(repository: Path) -> bool:
    """Return True when this process may clean; otherwise queue the coordinator."""
    sys.path.insert(0, str(repository / "scripts"))
    import disk_coordinator  # noqa: E402 - repo-local module, path set just above

    active = disk_coordinator.configured(repository)
    if active is None:
        return True
    if disk_coordinator.owner_check(active):
        return True
    active.enqueue_maintenance(repository, "host")
    print(json.dumps({"queued": True, "kind": "host"}))
    return False


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--apply", action="store_true", help="delete; default is a dry run")
    parser.add_argument("--repository", type=Path, default=ROOT)
    parser.add_argument("--tmp-root", type=Path, default=Path("/tmp"))
    parser.add_argument("--recovery-root", type=Path)
    args = parser.parse_args(argv)
    sys.path.insert(0, str(args.repository.resolve() / "scripts"))
    from disk_coordinator_state import canonical_repository  # noqa: E402 - repo-local module

    # Worktrees share the canonical checkout's sibling recovery directory.
    repository = canonical_repository(args.repository)
    recovery = args.recovery_root or repository.parent / ".openmates-worktree-recovery"
    if args.apply and not _coordinated(repository):
        return 0
    free_before = shutil.disk_usage(repository).free
    report = run(args.tmp_root, recovery, apply=args.apply, repository=repository, budgets=True, dev_db=True)
    # One line per run in logs/disk-policy/dev-host.jsonl: every path, its rule and why.
    disk_policy.record_run("dev-host", _POLICY, mode="apply" if args.apply else "dry-run",
                           reason=os.environ.get("OPENMATES_DISK_CLEANUP_REASON", "coordinator host cleanup"),
                           free_before=free_before, free_after=report.get("free_after", free_before),
                           deleted=disk_policy.deleted_from_host_report(report))
    print(json.dumps(report, indent=1))
    return FLOOR_BREACH_EXIT if args.apply and report.get("floor_breached") else 0


if __name__ == "__main__":
    sys.exit(main())
