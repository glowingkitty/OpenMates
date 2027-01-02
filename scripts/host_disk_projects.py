#!/usr/bin/env python3
"""Free disk used by sibling projects' git worktrees (TASK-6543).

Sibling projects are git repositories directly under ~/projects (not OpenMates and
not its ``.openmates-*`` folders); OpenMates' own ``.claude/worktrees`` sub-agent
checkouts are treated the same way. Agent worktrees of OpenMates itself are
handled by sessions.py and never touched here. Rules:

* A worktree is ACTIVE when a process has its cwd or an open file inside it, or
  its newest source mtime (ignoring node_modules, target, .git, .vite,
  .svelte-kit, dist) is inside the idle window. Idle windows: rebuildable 12 h
  (emergency 4 h), whole-worktree removal 24 h (emergency 12 h).
* Tier 1, rebuildable dirs (node_modules, .vite, .svelte-kit, playwright-report,
  test-results, and dist/build only when git ignores them; never tracked paths),
  deleted least recently used first until the project fits its budget (20 GiB,
  half in emergency; env OPENMATES_HOST_PROJECT_BUDGET_GIB or a dict).
* Tier 2, idle linked worktrees (never the main checkout, never locked). A fully
  saved one (clean status incl. untracked, no stash for its branch, HEAD on a
  remote-tracking ref) is removed with ``git worktree remove``. Any other is first
  snapshotted to ``refs/openmates/wip/<repo>/<name>`` (temporary index, commit
  of the whole tree with parent HEAD) AND archived to
  ``~/projects/.openmates-worktree-recovery/<repo>/<name>-<utc>.tar.gz``; only when
  both succeed is it removed with ``--force``. Any failure skips and reports.
* Stray dev servers (vite, pnpm/npm dev, next dev, wrangler dev, cargo watch,
  trunk serve) older than 2 h, inside a linked worktree idle for 6 h, without a
  claude/codex ancestor, get SIGTERM to their process group.
Default is a dry run. Every deletion is logged with path and bytes.
"""

from __future__ import annotations

import argparse
import fnmatch
import glob
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tarfile
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

HOUR = 3600
GIB = 1 << 30
sys.path.insert(0, str(Path(__file__).resolve().parent))
import disk_policy  # noqa: E402 - sibling module, path set just above
import worktree_expiry_policy  # noqa: E402 - sibling module, path set just above

# Every number here comes from the dev-host policy rule "project-worktrees"
# (config/disk-policy/dev-host.json); a project may extend it with <repo>/.disk-policy.json.
RULE = disk_policy.rule(disk_policy.load("dev-host"), "project-worktrees")
REBUILD_NAMES = frozenset(RULE["rebuildable_names"])
IGNORED_ONLY_NAMES = frozenset(RULE["ignored_only_names"])
ACTIVITY_SKIP = frozenset({"node_modules", "target", ".git", ".vite", ".svelte-kit", "dist"})
IDLE = {False: {key: RULE["idle_hours"][key] * HOUR for key in ("rebuild", "remove")},
        True: {key: RULE["emergency_idle_hours"][key] * HOUR for key in ("rebuild", "remove")}}
SERVER_MIN_AGE = RULE["dev_server_min_age_hours"] * HOUR
SERVER_IDLE = RULE["idle_hours"]["dev_server"] * HOUR
BUDGET_ENV = "OPENMATES_HOST_PROJECT_BUDGET_GIB"
DEFAULT_BUDGET = RULE["budget_gib"] * GIB
SERVER_PATTERN = re.compile(
    r"(^|[/\s])(vite|next dev|wrangler dev|cargo watch|trunk serve)(\s|$)|(pnpm|npm|yarn)( run)? dev(\s|$)")
AGENT_PATTERN = re.compile(r"claude|codex")
PROJECTS_ROOT = Path.home() / "projects"
WIP_PREFIX = "refs/openmates/wip/"
# Worktrees other tools own and expire themselves: sessions.py agent workspaces (nightly
# expiry with archives) and Codex worktrees. A worktree is managed here only when it
# lies under ~/projects and outside these folders; tool state checkouts elsewhere
# (for example a project's staging tool under ~/.local/state) are never touched.
FOREIGN_PARTS = frozenset(part for part in RULE["foreign"] if part.startswith("."))


def _git(path: Path, *args: str, env: dict | None = None, check: bool = False) -> subprocess.CompletedProcess:
    return subprocess.run(["git", "-C", str(path), *args], capture_output=True, text=True,
                          env=env, check=check, timeout=600)


def discover_repos(projects: Path) -> list[Path]:
    """Sibling git repositories plus OpenMates (only for its .claude/worktrees checkouts)."""
    found = []
    for entry in sorted(projects.iterdir()) if projects.is_dir() else []:
        # Only main checkouts: a sibling "<repo>-<topic>" folder with a .git FILE is a linked
        # worktree of another repo and is listed (once) through that repo.
        if entry.name.startswith(".") or not (entry / ".git").is_dir() or entry.is_symlink():
            continue
        found.append(entry)
    return found


def list_worktrees(repo: Path) -> list[dict]:
    """Worktrees of ``repo`` from ``git worktree list --porcelain``; first one is the main checkout."""
    out = _git(repo, "worktree", "list", "--porcelain").stdout
    rows: list[dict] = []
    for block in out.strip().split("\n\n"):
        row: dict = {"locked": False, "branch": None, "main": not rows}
        for line in block.splitlines():
            key, _, value = line.partition(" ")
            if key == "worktree":
                row["path"] = Path(value)
            elif key == "HEAD":
                row["head"] = value
            elif key == "branch":
                row["branch"] = value.removeprefix("refs/heads/")
            elif key == "locked":
                row["locked"] = True
        if "path" in row:
            rows.append(row)
    return rows


def project_worktrees(repo: Path, projects: Path) -> list[dict]:
    """Rows to manage for a repo; OpenMates contributes only its .claude/worktrees checkouts."""
    rows = [r for r in list_worktrees(repo) if r["main"] or managed_path(r["path"], projects)]
    if repo.name == "OpenMates":
        keep = repo / ".claude" / "worktrees"
        return [dict(r, main=False) for r in rows if not r["main"] and keep in r["path"].parents]
    return rows


def managed_path(path: Path, projects: Path) -> bool:
    """A linked worktree under ~/projects that no other tool owns."""
    return projects in path.parents and not FOREIGN_PARTS.intersection(path.parts)


def dir_size(path: Path) -> int:
    result = subprocess.run(["du", "-sb", "--", str(path)], capture_output=True, text=True, timeout=900)
    try:
        return int(result.stdout.split()[0])
    except (IndexError, ValueError):
        return 0


def newest_mtime(path: Path) -> float:
    """Newest mtime of source files, skipping build and dependency folders."""
    newest = path.stat().st_mtime
    for root, dirs, files in os.walk(path):
        dirs[:] = [d for d in dirs if d not in ACTIVITY_SKIP]
        for name in files:
            if name == ".git":
                continue  # a linked worktree's .git pointer file is git bookkeeping, not work
            try:
                newest = max(newest, os.lstat(os.path.join(root, name)).st_mtime)
            except OSError:
                continue
    return newest


def read_in_use(uid: int) -> list[tuple[int, str]]:
    """(pid, path) for the cwd and open files of this user's processes."""
    used: list[tuple[int, str]] = []
    for proc in Path("/proc").iterdir():
        if not proc.name.isdigit():
            continue
        try:
            if proc.stat().st_uid != uid:
                continue
            pid = int(proc.name)
            used.append((pid, os.readlink(proc / "cwd")))
            for fd in (proc / "fd").iterdir():
                target = os.readlink(fd)
                if target.startswith("/"):
                    used.append((pid, target))
        except OSError:
            continue
    return used


def read_processes(uid: int) -> list[dict]:
    """Process table: pid, ppid, pgid, comm, cmdline, cwd, age in seconds."""
    ticks = os.sysconf("SC_CLK_TCK")
    uptime = float(Path("/proc/uptime").read_text().split()[0])
    procs = []
    for proc in Path("/proc").iterdir():
        if not proc.name.isdigit():
            continue
        try:
            if proc.stat().st_uid != uid:
                continue
            stat = (proc / "stat").read_text()
            comm = stat[stat.index("(") + 1:stat.rindex(")")]
            fields = stat[stat.rindex(")") + 2:].split()
            procs.append({
                "pid": int(proc.name), "ppid": int(fields[1]), "pgid": int(fields[2]), "comm": comm,
                "cmdline": (proc / "cmdline").read_bytes().replace(b"\0", b" ").decode(errors="ignore").strip(),
                "cwd": os.readlink(proc / "cwd"),
                "age": uptime - int(fields[19]) / ticks})
        except (OSError, ValueError, IndexError):
            continue
    return procs


def _within(path: str | Path, root: Path) -> bool:
    # Callers pass /proc cwd strings and Path objects (waiting checkouts).
    path = str(path)
    return path == str(root) or path.startswith(str(root).rstrip("/") + "/")


def protected(path: Path, repo: Path, never: list[str]) -> bool:
    """A project's never_touch globs (relative to the repo or to the worktree, or absolute)."""
    text = str(path)
    for pattern in never:
        if fnmatch.fnmatch(text, pattern) or fnmatch.fnmatch(text, str(repo / pattern)) \
                or fnmatch.fnmatch(path.name, pattern):
            return True
    return False


def _holds_protected(root: Path, never: list[str]) -> bool:
    """True when any entry below ``root`` matches a never_touch name glob.

    An aged state folder that contains, say, a ``previous-release-*`` rollback copy
    stays whole instead of being deleted with it.
    """
    for directory, folders, files in os.walk(root):
        if any(fnmatch.fnmatch(name, pattern) for name in (*folders, *files) for pattern in never):
            return True
        folders[:] = [name for name in folders if not os.path.islink(os.path.join(directory, name))]
    return False


def rebuildable_dirs(wt: dict, others: list[Path], extra: frozenset[str] = frozenset()) -> list[Path]:
    """Rebuildable, untracked directories of a worktree (ignored-only for dist/build)."""
    root: Path = wt["path"]
    names = REBUILD_NAMES | extra
    found: list[Path] = []
    for cur, dirs, _ in os.walk(root):
        keep = []
        for name in dirs:
            full = Path(cur) / name
            if name == ".git" or full in others:
                continue
            if name in names:
                found.append(full)
            elif name in IGNORED_ONLY_NAMES:
                if _git(root, "check-ignore", "-q", "--", str(full)).returncode == 0:
                    found.append(full)
            else:
                keep.append(name)
        dirs[:] = keep
    return [p for p in found if not _git(root, "ls-files", "--", str(p)).stdout.strip()]


def fully_saved(wt: dict) -> tuple[bool, str]:
    """(saved, reason when not): clean tree, no stash on its branch, HEAD on a remote ref."""
    path = wt["path"]
    if _git(path, "status", "--porcelain", "--untracked-files=all").stdout.strip():
        return False, "uncommitted changes"
    branch = wt.get("branch")
    if branch:
        stash = _git(path, "stash", "list").stdout
        if re.search(rf"(WIP )?[Oo]n {re.escape(branch)}:", stash):
            return False, "stash entries"
    if not _git(path, "branch", "-r", "--contains", "HEAD").stdout.strip():
        return False, "HEAD not on a remote-tracking ref"
    return True, ""


def snapshot_and_archive(repo: Path, wt: dict, recovery: Path, now: float) -> dict:
    """WIP ref plus tar.gz recovery archive; raises RuntimeError when either fails."""
    path, name = wt["path"], wt["path"].name
    ref = f"{WIP_PREFIX}{repo.name}/{name}"
    with tempfile.TemporaryDirectory(prefix="wip-snap-") as scratch:
        env = {**os.environ, "GIT_INDEX_FILE": str(Path(scratch) / "index"),
               "GIT_AUTHOR_NAME": "OpenMates WIP snapshot", "GIT_AUTHOR_EMAIL": "wip@example.org",
               "GIT_COMMITTER_NAME": "OpenMates WIP snapshot", "GIT_COMMITTER_EMAIL": "wip@example.org"}
        steps = [("read-tree", "HEAD"), ("add", "-A")]
        for step in steps:
            if _git(path, *step, env=env).returncode:
                raise RuntimeError(f"git {step[0]} failed")
        tree = _git(path, "write-tree", env=env)
        if tree.returncode:
            raise RuntimeError("git write-tree failed")
        commit = subprocess.run(["git", "-C", str(path), "commit-tree", tree.stdout.strip(), "-p", "HEAD",
                                 "-m", f"wip: idle worktree {name}"], capture_output=True, text=True, env=env)
        if commit.returncode:
            raise RuntimeError("git commit-tree failed")
        sha = commit.stdout.strip()
        if _git(repo, "update-ref", ref, sha).returncode:
            raise RuntimeError("git update-ref failed")
        stamp = datetime.fromtimestamp(now, timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        archive = recovery / repo.name / f"{name}-{stamp}.tar.gz"
        archive.parent.mkdir(parents=True, exist_ok=True)
        snap_tar, patch = Path(scratch) / "snapshot.tar", Path(scratch) / "changes.patch"
        if _git(repo, "archive", "--format=tar", "-o", str(snap_tar), sha).returncode:
            raise RuntimeError("git archive failed")
        diff = _git(path, "diff", "HEAD", sha)
        if diff.returncode:
            raise RuntimeError("git diff failed")
        patch.write_text(diff.stdout)
        with tarfile.open(archive, "w:gz") as tar:
            tar.add(snap_tar, "snapshot.tar")
            tar.add(patch, "changes.patch")
    return {"ref": ref, "commit": sha, "archive": str(archive)}


def remove_worktree(repo: Path, wt: dict, force: bool) -> None:
    args = ["worktree", "remove", *(["--force"] if force else []), str(wt["path"])]
    result = _git(repo, *args)
    if result.returncode:
        raise RuntimeError(result.stderr.strip() or "git worktree remove failed")
    _git(repo, "worktree", "prune")


def has_agent_ancestor(proc: dict, by_pid: dict[int, dict]) -> bool:
    seen = set()
    while proc and proc["pid"] not in seen:
        seen.add(proc["pid"])
        if AGENT_PATTERN.search(proc["comm"]) or AGENT_PATTERN.search(proc["cmdline"]):
            return True
        proc = by_pid.get(proc["ppid"])
    return False


def find_stray_servers(procs: list[dict], worktrees: list[dict], idle_since: dict[Path, float], now: float,
                       own_pgid: int) -> list[dict]:
    """Dev servers in idle linked worktrees without an agent ancestor."""
    by_pid = {p["pid"]: p for p in procs}
    strays = []
    for proc in procs:
        if proc["pid"] == 1 or proc["pgid"] in (0, 1, own_pgid) or proc["age"] <= SERVER_MIN_AGE:
            continue
        if not SERVER_PATTERN.search(proc["cmdline"]) or has_agent_ancestor(proc, by_pid):
            continue
        for wt in worktrees:
            if not wt["main"] and _within(proc["cwd"], wt["path"]) and now - idle_since[wt["path"]] >= SERVER_IDLE:
                strays.append({"pid": proc["pid"], "pgid": proc["pgid"], "cmdline": proc["cmdline"][:200],
                               "worktree": str(wt["path"])})
                break
    return strays


def _remove_idle_worktree(repo: Path, wt: dict, recovery: Path, now: float, apply: bool) -> dict:
    """Remove one worktree: plain when fully saved, else after WIP ref + recovery archive."""
    entry = {"path": str(wt["path"]), "bytes": dir_size(wt["path"])}
    saved, why = fully_saved(wt)
    if saved:
        entry["action"] = "remove"
        if apply:
            remove_worktree(repo, wt, force=False)
    else:
        entry["action"], entry["reason"] = "snapshot_remove", why
        if apply:
            entry.update(snapshot_and_archive(repo, wt, recovery, now))
            remove_worktree(repo, wt, force=True)
    return entry


def state_rules(repo: Path, override: dict, *, apply: bool, now: float, live: list[str], recovery: Path,
                info: dict, report: dict) -> None:
    """A project's own keep-newest worktree globs and aged state files outside ~/projects."""
    never = list(override.get("never_touch", []))
    linked = {str(row["path"]): row for row in list_worktrees(repo) if not row["main"]}
    for spec in override.get("state_worktrees", []):
        found = sorted((Path(p) for p in glob.glob(os.path.expanduser(spec["glob"])) if p in linked),
                       key=lambda p: (p.stat().st_mtime, str(p)), reverse=True)
        for path in found[int(spec["keep_newest"]):]:
            if any(_within(item, path) for item in live) or protected(path, repo, never):
                continue
            try:
                entry = _remove_idle_worktree(repo, linked[str(path)], recovery, now, apply)
            except (RuntimeError, OSError, subprocess.SubprocessError) as error:
                info["skipped"].append({"path": str(path), "error": str(error)})
                report["counts"]["skipped"] += 1
                continue
            info["tier2"].append(entry)
            info["tier2_bytes"] += entry["bytes"]
            report["counts"]["worktrees_removed" if entry["action"] == "remove" else "worktrees_snapshotted"] += 1
    for spec in override.get("state_files", []):
        limit = now - float(spec["max_age_days"]) * 86400
        for name in sorted(glob.glob(os.path.expanduser(spec["glob"]))):
            path = Path(name)
            if (name in linked or path.is_symlink() or protected(path, repo, never)
                    or any(_within(item, path) for item in live)):
                continue
            newest = newest_mtime(path) if path.is_dir() else path.lstat().st_mtime
            if newest >= limit or (path.is_dir() and _holds_protected(path, never)):
                continue
            size = dir_size(path)
            if apply:
                if path.is_dir():
                    shutil.rmtree(path, ignore_errors=True)
                else:
                    path.unlink(missing_ok=True)
            info["tier1"].append({"path": name, "bytes": size, "tier": "state_file"})
            info["tier1_bytes"] += size
            report["counts"]["tier1_dirs"] += 1


def project_budget(name: str, emergency: bool, budgets: dict[str, int] | None, override: dict | None = None) -> int:
    value = (budgets or {}).get(name)
    if value is None and (override or {}).get("budget_gib"):
        value = int(override["budget_gib"] * GIB)
    if value is None:
        env = os.environ.get(BUDGET_ENV)
        value = int(float(env) * GIB) if env else DEFAULT_BUDGET
    return value // 2 if emergency else value


def is_emergency(free_bytes: int | None = None, projects: Path | None = None) -> bool:
    try:
        from scripts import resource_budget
    except ModuleNotFoundError:
        import resource_budget
    if os.environ.get(resource_budget.EMERGENCY_ENV):
        return True
    free = shutil.disk_usage(projects or Path.home()).free if free_bytes is None else free_bytes
    return free < resource_budget.CLEANUP_TARGET_FREE


def _delete(path: Path, apply: bool, report: list, tier: str) -> int:
    size = dir_size(path)
    if apply:
        shutil.rmtree(path, ignore_errors=True)
    report.append({"path": str(path), "bytes": size, "tier": tier})
    print(f"[host_disk_projects] {'deleted' if apply else 'would delete'} {path} ({size} bytes)", file=sys.stderr)
    return size


def run(*, apply: bool = False, emergency: bool | None = None, projects: Path | None = None,
        recovery: Path | None = None, now: float | None = None, uid: int | None = None,
        in_use: list[tuple[int, str]] | None = None, processes: list[dict] | None = None,
        budgets: dict[str, int] | None = None, kill=os.killpg, free_bytes: int | None = None) -> dict:
    projects = projects or PROJECTS_ROOT
    recovery = recovery or projects / ".openmates-worktree-recovery"
    now = time.time() if now is None else now
    uid = os.getuid() if uid is None else uid
    emergency = is_emergency(free_bytes, projects) if emergency is None else emergency
    windows = IDLE[emergency]
    procs = read_processes(uid) if processes is None else processes
    used = read_in_use(uid) if in_use is None else in_use
    report: dict = {"apply": apply, "emergency": emergency, "projects": {}, "dev_servers": [],
                    "counts": {"tier1_dirs": 0, "worktrees_removed": 0, "worktrees_snapshotted": 0,
                               "dev_servers_stopped": 0, "skipped": 0}, "reclaimed_bytes": 0}
    repos = []
    for repo in discover_repos(projects):
        rows = project_worktrees(repo, projects)
        if rows:
            repos.append((repo, rows))
    idle_since = {wt["path"]: newest_mtime(wt["path"]) for _, rows in repos for wt in rows if wt["path"].is_dir()}
    waiting = worktree_expiry_policy.waiting_checkouts(projects / "OpenMates")
    all_wts = [wt for _, rows in repos for wt in rows if wt["path"] in idle_since
               and not any(_within(path, wt["path"]) for path in waiting)]
    strays = find_stray_servers(procs, all_wts, idle_since, now, os.getpgrp())
    stopped = {s["pgid"] for s in strays}
    dead_pids = {p["pid"] for p in procs if p["pgid"] in stopped}
    for stray in strays:
        stray["stopped"] = False
        if apply:
            try:
                kill(stray["pgid"], signal.SIGTERM)
                stray["stopped"] = True
            except OSError as error:
                stray["error"] = type(error).__name__
        report["dev_servers"].append(stray)
        report["counts"]["dev_servers_stopped"] += stray["stopped"] if apply else 1
    live = [path for pid, path in used if pid not in dead_pids] + list(waiting)
    for repo, rows in repos:
        info = {"tier1": [], "tier2": [], "skipped": [], "size": 0, "budget": 0, "tier1_bytes": 0, "tier2_bytes": 0}
        report["projects"][repo.name] = info
        wts = [wt for wt in rows if wt["path"] in idle_since]
        paths = [wt["path"] for wt in wts]
        # Project size: the main checkout (which may contain linked ones) plus the linked ones outside it.
        main = next((wt["path"] for wt in wts if wt["main"]), None)
        size = dir_size(main) if main else 0
        size += sum(dir_size(p) for p in paths if p != main and (main is None or main not in p.parents))
        try:
            override = disk_policy.project_override(repo)
        except (disk_policy.PolicyError, ValueError) as error:
            info["skipped"].append({"path": str(repo), "error": f"invalid .disk-policy.json: {error}"})
            report["counts"]["skipped"] += 1
            continue  # a broken project policy means nothing of that project is touched
        never = list(override.get("never_touch", []))
        extra = frozenset(override.get("rebuildable_names", []))
        info["size"], info["budget"] = size, project_budget(repo.name, emergency, budgets, override)
        quiet = {wt["path"]: not any(_within(p, wt["path"]) for p in live) for wt in wts}
        idle = {p: now - idle_since[p] for p in paths}
        # Tier 1: LRU rebuildable dirs from idle worktrees until under budget.
        candidates = []
        for wt in wts:
            if quiet[wt["path"]] and idle[wt["path"]] >= windows["rebuild"]:
                candidates += [(d.stat().st_mtime, d) for d in rebuildable_dirs(wt, [p for p in paths if p != wt["path"]], extra)
                               if not protected(d, repo, never)]
        removed_t1: dict[Path, int] = {}
        for _, directory in sorted(candidates):
            if size <= info["budget"]:
                break
            freed = _delete(directory, apply, info["tier1"], "rebuildable")
            size -= freed
            info["tier1_bytes"] += freed
            report["counts"]["tier1_dirs"] += 1
            for p in paths:
                if p in directory.parents:
                    removed_t1[p] = removed_t1.get(p, 0) + freed
        # Tier 2: idle linked worktrees.
        for wt in wts:
            path = wt["path"]
            if (wt["main"] or wt["locked"] or not quiet[path] or idle[path] < windows["remove"]
                    or protected(path, repo, never)):
                continue
            entry = {"path": str(path), "bytes": max(dir_size(path) - (removed_t1.get(path, 0) if not apply else 0), 0)}
            try:
                saved, why = fully_saved(wt)
                if saved:
                    entry["action"] = "remove"
                    if apply:
                        remove_worktree(repo, wt, force=False)
                else:
                    entry["action"], entry["reason"] = "snapshot_remove", why
                    if apply:
                        entry.update(snapshot_and_archive(repo, wt, recovery, now))
                        remove_worktree(repo, wt, force=True)
            except (RuntimeError, OSError, subprocess.SubprocessError) as error:
                info["skipped"].append({"path": str(path), "error": str(error)})
                report["counts"]["skipped"] += 1
                continue
            info["tier2"].append(entry)
            info["tier2_bytes"] += entry["bytes"]
            key = "worktrees_removed" if entry["action"] == "remove" else "worktrees_snapshotted"
            report["counts"][key] += 1
            print(f"[host_disk_projects] {'removed' if apply else 'would remove'} worktree {path} "
                  f"({entry['bytes']} bytes, {entry['action']})", file=sys.stderr)
        state_rules(repo, override, apply=apply, now=now, live=live, recovery=recovery, info=info, report=report)
        report["reclaimed_bytes"] += info["tier1_bytes"] + info["tier2_bytes"]
    return report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--apply", action="store_true", help="delete; default is a dry run")
    parser.add_argument("--emergency", action="store_true", help="use the emergency windows and budgets")
    parser.add_argument("--format", choices=("json", "text"), default="text")
    args = parser.parse_args(argv)
    report = run(apply=args.apply, emergency=True if args.emergency else None)
    if args.format == "json":
        print(json.dumps(report, indent=1))
    else:
        print(f"{'applied' if args.apply else 'dry run'}: {report['reclaimed_bytes'] / GIB:.1f} GiB, {report['counts']}")
        for name, info in report["projects"].items():
            print(f"  {name}: size {info['size'] / GIB:.1f} GiB, tier1 {info['tier1_bytes'] / GIB:.1f} GiB, "
                  f"tier2 {info['tier2_bytes'] / GIB:.1f} GiB ({len(info['tier2'])} worktrees)")
    return 0


if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    sys.exit(main())
