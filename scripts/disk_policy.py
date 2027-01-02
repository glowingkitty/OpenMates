#!/usr/bin/env python3
"""The one disk cleanup system for the dev host and the build Mac (TASK-6543).

Owner, 5 Dec 2026: disk cleanup is deterministic and automatic, never an ad-hoc
deletion by a chat and never a question for Marco. What may be deleted, when and why
is written in versioned policy files, one per machine:

  config/disk-policy/dev-host.json   dev server (rules run by the disk coordinator)
  config/disk-policy/build-mac.json  shared build Mac (run through the Mac queue)

A sibling project may add ``<repo>/.disk-policy.json`` (budget_gib, rebuildable_names,
never_touch) for its own checkouts; without one the dev-host ``project-worktrees`` rule
applies as is.

The engines read their numbers from these files: host_disk_cleanup.py (age rules),
host_disk_budgets.py (budget_lru rules), host_disk_projects.py (project worktrees),
_apple_dev_cache_cleanup.py (Mac rules). docker-cleanup.sh and resource_budget.py keep
their constants, and scripts/tests/test_disk_policy.py fails when they drift from the
policy. Candidates are ordered by (last use, path), so the same disk state always gives
the same plan. Every run appends one JSON line per run to logs/disk-policy/<machine>.jsonl
with the policy version, mode, free space before and after and every deleted path,
its rule and its size.

Usage (every chat uses this, never rm by hand):
  python3 scripts/disk_policy.py show [--machine dev-host|build-mac]
  python3 scripts/disk_policy.py validate
  python3 scripts/disk_policy.py run --machine dev-host [--apply] [--reason TEXT]
  python3 scripts/disk_policy.py run --machine build-mac [--reason TEXT]   (queues it)
  python3 scripts/disk_policy.py log [--machine dev-host] [--limit 5]
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
POLICY_DIR = ROOT / "config" / "disk-policy"
SCHEMA = "openmates.disk-policy/1"
MACHINES = ("dev-host", "build-mac")
ENGINES = frozenset({"age", "budget_lru", "docker", "project_worktrees", "sessions_expiry", "dev_db", "root_container"})
PROJECT_POLICY = ".disk-policy.json"
# state_worktrees: [{"glob": "~/.local/state/<tool>/release-*", "keep_newest": 5}] linked worktrees
# of the project kept outside ~/projects (newest N by mtime stay; the rest go with the same
# saved-or-snapshot rule as other worktrees). state_files: [{"glob": "...", "max_age_days": 7}].
PROJECT_KEYS = frozenset({"schema", "budget_gib", "rebuildable_names", "never_touch", "note",
                          "state_worktrees", "state_files"})
GIB = 1024 ** 3


class PolicyError(ValueError):
    """The policy file is missing a field or asks for something no engine can do exactly."""


def log_dir() -> Path:
    # Worktrees log into the canonical checkout, where the coordinator writes too.
    common = subprocess.run(["git", "-C", str(ROOT), "rev-parse", "--path-format=absolute", "--git-common-dir"],
                            capture_output=True, text=True, check=False).stdout.strip()
    base = Path(common).parent if common else ROOT
    return Path(os.environ.get("OPENMATES_DISK_POLICY_LOG_DIR", base / "logs" / "disk-policy"))


def validate(policy: dict, machine: str) -> dict:
    if policy.get("schema") != SCHEMA or policy.get("machine") != machine:
        raise PolicyError(f"{machine}: schema must be {SCHEMA} and machine {machine}")
    for key in ("version", "thresholds", "triggers", "never_touch", "rules"):
        if not policy.get(key):
            raise PolicyError(f"{machine}: missing {key}")
    limits = policy["thresholds"]
    if not 0 < limits["minimum_free_gib"] < limits["target_free_gib"]:
        raise PolicyError(f"{machine}: need 0 < minimum_free_gib < target_free_gib")
    seen = set()
    for rule in policy["rules"]:
        rule_id = rule.get("id", "")
        if not rule_id or rule_id in seen or not rule.get("reason"):
            raise PolicyError(f"{machine}: every rule needs a unique id and a reason ({rule_id!r})")
        seen.add(rule_id)
        if machine == "dev-host":
            if rule.get("engine") not in ENGINES:
                raise PolicyError(f"rule {rule_id}: unknown engine {rule.get('engine')!r}")
            if rule["engine"] == "age" and not (rule.get("max_age_days") or rule.get("max_age_hours")):
                raise PolicyError(f"rule {rule_id}: an age rule needs max_age_days or max_age_hours")
            if rule["engine"] == "budget_lru" and not (rule.get("budget_gb") and rule.get("idle_seconds")):
                raise PolicyError(f"rule {rule_id}: a budget rule needs budget_gb (10^9 bytes) and idle_seconds")
    return policy


def load(machine: str = "dev-host", directory: Path | None = None) -> dict:
    if machine not in MACHINES:
        raise PolicyError(f"machine must be one of {MACHINES}")
    path = (directory or POLICY_DIR) / f"{machine}.json"
    return validate(json.loads(path.read_text()), machine)


def rule(policy: dict, rule_id: str) -> dict:
    for item in policy["rules"]:
        if item["id"] == rule_id:
            return item
    raise PolicyError(f"{policy['machine']}: no rule {rule_id}")


def project_override(repo: Path) -> dict:
    """A project's own .disk-policy.json, validated; {} when it has none."""
    path = repo / PROJECT_POLICY
    if not path.is_file():
        return {}
    data = json.loads(path.read_text())
    unknown = set(data) - PROJECT_KEYS
    if unknown or data.get("schema", SCHEMA) != SCHEMA:
        raise PolicyError(f"{path}: unknown keys {sorted(unknown)} (allowed: {sorted(PROJECT_KEYS)})")
    return data


def record_run(machine: str, policy: dict, *, mode: str, reason: str, free_before: int, free_after: int,
               deleted: list[dict], extra: dict | None = None, now: float | None = None) -> dict:
    """Append one run record (what was or would be deleted, by which rule, and why)."""
    entry = {"run_id": uuid.uuid4().hex[:12], "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now)),
             "machine": machine, "policy_version": policy["version"], "mode": mode, "reason": reason,
             "free_before": free_before, "free_after": free_after,
             "reclaimed_bytes": sum(int(item.get("bytes", 0)) for item in deleted),
             "deleted": sorted(deleted, key=lambda item: (item.get("rule", ""), item["path"]))}
    entry.update(extra or {})
    folder = log_dir()
    folder.mkdir(parents=True, exist_ok=True)
    with (folder / f"{machine}.jsonl").open("a") as handle:
        handle.write(json.dumps(entry, sort_keys=True) + "\n")
    return entry


def deleted_from_host_report(report: dict) -> list[dict]:
    """Flatten a host_disk_cleanup report into {rule, path, bytes, why} rows."""
    rows = [{"rule": item["category"], "path": item["path"], "bytes": item["bytes"], "why": "age"}
            for item in report.get("deleted", [])]
    for item in (report.get("budgets") or {}).get("deleted", []):
        rows.append({"rule": f"{item.get('category', 'budget')}-budget", "path": item["path"],
                     "bytes": item.get("bytes", 0), "why": "over budget, least recently used"})
    for name, info in (report.get("projects") or {}).get("projects", {}).items():
        for item in info.get("tier1", []):
            rows.append({"rule": "project-worktrees", "path": item["path"], "bytes": item["bytes"],
                         "why": f"{name}: rebuildable, over project budget"})
        for item in info.get("tier2", []):
            rows.append({"rule": "project-worktrees", "path": item["path"], "bytes": item["bytes"],
                         "why": f"{name}: idle worktree ({item['action']})"})
    return rows


def run_dev(apply: bool, reason: str) -> dict:
    sys.path.insert(0, str(ROOT / "scripts"))
    import host_disk_cleanup  # noqa: E402 - repo-local module, path set above
    from disk_coordinator_state import canonical_repository  # noqa: E402

    policy = load("dev-host")
    repository = canonical_repository(ROOT)
    free_before = shutil.disk_usage(repository).free
    if apply:
        # Applying goes through the disk coordinator, which owns every deletion on the host.
        for kind in ("host", "docker"):
            subprocess.run([sys.executable, str(ROOT / "scripts" / "disk_coordinator.py"), "maintenance",
                            "--repository", str(repository), "--kind", kind], check=False)
        return {"queued": ["host", "docker"], "free_before": free_before,
                "root_cleanup": start_root_cleanup(repository),
                "log": str(log_dir() / "dev-host.jsonl")}
    report = host_disk_cleanup.run(Path("/tmp"), repository.parent / ".openmates-worktree-recovery",
                                   apply=False, repository=repository, budgets=True)
    return record_run("dev-host", policy, mode="dry-run", reason=reason, free_before=free_before,
                      free_after=free_before, deleted=deleted_from_host_report(report))


ROOT_CLEANUP_UNIT = "openmates-host-disk-root.service"
# At this use the root-only part runs too (orphaned Docker layers, container logs, journal):
# 45 GB of orphaned layers were out of the user coordinator's reach (TASK-3137).
ROOT_CLEANUP_PERCENT = 85.0


def start_root_cleanup(repository: Path, usage=None, run=subprocess.run) -> str:
    """Start the root cleanup unit through its one-command sudoers rule when the disk is high."""
    usage = usage or shutil.disk_usage(repository)
    # Same measure as df and the host_resources disk levels: root-reserved blocks count as
    # used (on 19 Dec used/total read 84% while df and the alert read 88%).
    percent = 100.0 * (usage.total - usage.free) / usage.total if usage.total else 100.0
    if percent < ROOT_CLEANUP_PERCENT:
        return f"not needed ({percent:.0f}% used)"
    result = run(["sudo", "-n", "/usr/bin/systemctl", "start", "--no-block", ROOT_CLEANUP_UNIT],
                 capture_output=True, text=True, check=False, timeout=30)
    if result.returncode == 0:
        return f"started {ROOT_CLEANUP_UNIT} ({percent:.0f}% used)"
    # Not installed yet: sudo bash scripts/host-disk-root-setup.sh (owner, once).
    return f"unavailable: {(result.stderr or result.stdout).strip()[:200]}"


def run_mac(reason: str) -> dict:
    result = subprocess.run([sys.executable, str(ROOT / "scripts" / "mac_testflight_queue.py"),
                             "enqueue-maintenance", "--reason", reason], capture_output=True, text=True, check=False)
    return {"queued": result.returncode == 0, "output": result.stdout.strip() or result.stderr.strip()}


def summary(policy: dict) -> str:
    lines = [f"{policy['machine']} policy {policy['version']}: keep {policy['thresholds']['target_free_gib']} GiB "
             f"free, floor {policy['thresholds']['minimum_free_gib']} GiB"]
    for item in policy["rules"]:
        numbers = ", ".join(f"{key} {item[key]}" for key in ("budget_gb", "budget_gib", "budget_mb", "max_age_days", "max_age_hours")
                            if key in item)
        keep = item.get("select", {}).get("keep")
        lines.append(f"  {item['id']}: {numbers or ''}{' keep ' + str(keep) if keep else ''} - {item['reason']}")
    lines.append("  never: " + "; ".join(policy["never_touch"]))
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    show = sub.add_parser("show")
    show.add_argument("--machine", choices=MACHINES)
    sub.add_parser("validate")
    run = sub.add_parser("run")
    run.add_argument("--machine", choices=MACHINES, required=True)
    run.add_argument("--apply", action="store_true", help="dev-host: delete (through the coordinator)")
    run.add_argument("--reason", default="on demand")
    log = sub.add_parser("log")
    log.add_argument("--machine", choices=MACHINES, default="dev-host")
    log.add_argument("--limit", type=int, default=5)
    args = parser.parse_args(argv)
    if args.command == "show":
        print("\n\n".join(summary(load(machine)) for machine in ([args.machine] if args.machine else MACHINES)))
    elif args.command == "validate":
        for machine in MACHINES:
            print(f"{machine}: {load(machine)['version']} ok")
    elif args.command == "run" and args.machine == "dev-host":
        print(json.dumps(run_dev(args.apply, args.reason), indent=1))
    elif args.command == "run":
        print(json.dumps(run_mac(args.reason), indent=1))
    else:
        path = log_dir() / f"{args.machine}.jsonl"
        lines = path.read_text().splitlines()[-args.limit:] if path.exists() else []
        for line in lines:
            entry = json.loads(line)
            print(f"{entry['at']} {entry['mode']} v{entry['policy_version']} {entry['reclaimed_bytes'] / GIB:.1f} GiB "
                  f"({len(entry['deleted'])} paths) free {entry['free_before'] / GIB:.0f}->{entry['free_after'] / GIB:.0f} GiB"
                  f" - {entry['reason']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
