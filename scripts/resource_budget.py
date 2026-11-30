"""Shared, fail-closed disk reservations and dry-run inventory for managed CI bytes.

Cleanup owns only proven disposable successful CI payloads and integrated,
expired candidate patches. Worktree expiry owns worktree deletion; dependency
copies are reported but kept. Cleanup eligibility still requires reviewed opt-in; the elected host service
schedules cleanup for migrated repositories. Callers never clean on admission.
"""

from __future__ import annotations
try:
    from scripts.agent_identity import agent_thread_id
except ModuleNotFoundError:
    from agent_identity import agent_thread_id

from contextlib import contextmanager
from datetime import datetime
import ctypes
import fcntl
import hashlib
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
import uuid

GIB = 1024 ** 3
# One hard floor, an emergency line only (owner decision 2026-11-17, TASK-7646): the
# hourly category budgets keep the disk near 57%. No percent ceiling (100 = off).
MIN_FREE = 10 * GIB
# Cleanup aims above the floor, not at it (TASK-5181): below CLEANUP_TARGET_FREE the
# coordinator runs every cleanup kind every few minutes and the budgets switch to
# their emergency windows, so the 10 GiB floor is reached only if nothing is left
# that is safe to delete.
# One CI source snapshot needs about 12.1 GB free (its 10 GiB reserve plus the
# snapshot); the target keeps room for two concurrent sources plus build margin
# above the floor (owner, 30 Nov), so "above the floor" never still blocks CI.
CI_SOURCE_PEAK = int(12.5 * GIB)
CONCURRENT_CI_SOURCES = 2
BUILD_MARGIN = 10 * GIB
CLEANUP_TARGET_FREE = int(float(os.environ.get(
    "OPENMATES_DISK_CLEANUP_TARGET_GIB",
    (MIN_FREE + CONCURRENT_CI_SOURCES * CI_SOURCE_PEAK + BUILD_MARGIN) / GIB,
)) * GIB)
# Set by the disk coordinator for its cleanup children while a disk request waits
# that the free space cannot satisfy: the budgets then run in emergency mode.
EMERGENCY_ENV = "OPENMATES_DISK_EMERGENCY"
MAX_USED_PERCENT = 100
RESULT_AGE_SECONDS = 14 * 24 * 3600
# Hard age cap: after this, terminal CI payloads and candidate patches of
# inactive owners are disposable even when failed or never delivered. Receipts
# and manifests stay, so history and identities remain inspectable.
STALE_PAYLOAD_SECONDS = 21 * 24 * 3600
TERMINAL_JOB_STATES = frozenset({"success", "failure", "cancelled"})
CANDIDATE_PAYLOAD_NAMES = ("candidate.patch", "candidate.patch.gz")
RESULT_ID = re.compile(r"[A-Za-z0-9_-]{6,100}")
RETAINED_RESULT_NAMES = frozenset({
    "receipt.json", "ci-cleanup.json", "ci-evidence.json", "ci-evidence.lock",
    # Inventories written before the ci_evidence rename.
    "codex-evidence.json", "codex-evidence.lock",
    "ci-environment.json", "ci-results.json", "ci-startup-phases.json",
    "ci-runtime-images.json", "ci-artifacts.json",
})


def _control(root: Path) -> Path:
    return root / ".claude" / "resource-budget"


class _ProcBSDInfo(ctypes.Structure):
    """Darwin proc_bsdinfo from sys/proc_info.h (PROC_PIDTBSDINFO)."""

    _fields_ = [(name, ctypes.c_uint32) for name in (
        "pbi_flags", "pbi_status", "pbi_xstatus", "pbi_pid", "pbi_ppid",
        "pbi_uid", "pbi_gid", "pbi_ruid", "pbi_rgid", "pbi_svuid",
        "pbi_svgid", "rfu_1",
    )] + [
        ("pbi_comm", ctypes.c_char * 16),
        ("pbi_name", ctypes.c_char * 32),
    ] + [(name, ctypes.c_uint32) for name in (
        "pbi_nfiles", "pbi_pgid", "pbi_pjobc", "e_tdev", "e_tpgid",
    )] + [
        ("pbi_nice", ctypes.c_int32),
        ("pbi_start_tvsec", ctypes.c_uint64),
        ("pbi_start_tvusec", ctypes.c_uint64),
    ]


def _darwin_start_time(pid: int) -> str:
    try:
        libproc = ctypes.CDLL("/usr/lib/libproc.dylib", use_errno=True)
        query = libproc.proc_pidinfo
        query.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_uint64,
                          ctypes.c_void_p, ctypes.c_int]
        query.restype = ctypes.c_int
        info = _ProcBSDInfo()
        # Full struct, matching PID and valid timeval are required. A failed or
        # short query cannot establish a reservation owner.
        if query(pid, 3, 0, ctypes.byref(info), ctypes.sizeof(info)) != ctypes.sizeof(info):
            return ""
        if info.pbi_pid != pid or not info.pbi_start_tvsec or info.pbi_start_tvusec >= 1_000_000:
            return ""
        return f"darwin:{info.pbi_start_tvsec}:{info.pbi_start_tvusec:06d}"
    except (OSError, AttributeError):
        return ""


def _start_time(pid: int) -> str:
    if pid <= 0:
        return ""
    if sys.platform == "darwin":
        return _darwin_start_time(pid)
    try:
        return Path(f"/proc/{pid}/stat").read_text().rsplit(") ", 1)[1].split()[19]
    except (OSError, IndexError):
        return ""


def _owner_is_dead(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return True
    except OSError:
        pass
    return False


@contextmanager
def _locked(root: Path):
    directory = _control(root)
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (directory / "budget.lock").open("a+") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        try:
            yield directory
        finally:
            fcntl.flock(handle, fcntl.LOCK_UN)


def _reservations(directory: Path) -> list[dict]:
    live = []
    for path in directory.glob("reservation-*.json"):
        try:
            item = json.loads(path.read_text())
            start = _start_time(item["pid"])
            if item["pid"] > 0 and not start and not _owner_is_dead(item["pid"]):
                raise RuntimeError(f"Cannot establish existing disk reservation owner: {path}")
            if (item["pid"] > 0 and item["start"]
                    and start == item["start"]
                    and type(item["bytes"]) is int and item["bytes"] >= 0):
                live.append(item)
            else:
                path.unlink()
        except (OSError, ValueError, KeyError, TypeError):
            # An unreadable reservation may still own bytes. Never ignore it.
            raise RuntimeError(f"Uncertain disk reservation: {path}")
    return live


def admission(root: Path, requested: int, *, min_free: int = MIN_FREE,
              max_used_percent: int = MAX_USED_PERCENT, usage=None,
              reserved: int = 0) -> dict:
    usage = usage or shutil.disk_usage(root)
    free_after = usage.free - reserved - requested
    used_after = usage.used + reserved + requested
    percent = 100 * used_after / usage.total if usage.total else 100
    return {"allowed": requested >= 0 and free_after >= min_free and percent < max_used_percent,
            "free_after": free_after, "used_percent_after": percent,
            "reserved_bytes": reserved, "requested_bytes": requested}


def _coordinated_reserve(root, amount, *, min_free, max_used_percent, operation, thread, task_id):
    try:
        from scripts import disk_coordinator
    except ModuleNotFoundError:
        import disk_coordinator
    coordinator = disk_coordinator.configured(root)
    if coordinator is None:
        return None
    row = coordinator.request(root, amount, operation=operation, thread=thread,
                              task_id=task_id, min_free=min_free,
                              max_used_percent=max_used_percent)
    # Wait briefly for the service's normal metadata tick, never run cleanup in
    # the requesting process. A chat then yields; its durable ticket survives.
    deadline = time.monotonic() + 3
    while True:
        if row["state"] == "granted" and coordinator.available():
            claimed = coordinator.claim(row["id"], row["grant_id"])
            if claimed is not None:
                return coordinator, claimed
        if row["state"] == "claimed":
            raise RuntimeError("Disk operation already has a live allocation owner")
        if time.monotonic() >= deadline:
            raise disk_coordinator.DiskWait(row)
        time.sleep(0.1)
        row = coordinator.get(row["id"])


@contextmanager
def reserve(root: Path, amount: int, *, min_free: int = MIN_FREE,
            max_used_percent: int = MAX_USED_PERCENT, operation="allocation",
            thread=None, task_id=""):
    """Gate a disk allocation; coordinated waits outlive short-lived chat tools.

    Unmigrated repositories retain fail-closed admission without caller-driven
    cleanup. All migrated repositories on a filesystem share the host ledger.
    The yielded lease supports explicit materialization accounting through the
    coordinator; writers without reliable attribution retain conservative peaks.
    """
    if type(amount) is not int or amount < 0:
        raise ValueError("Negative or invalid disk reservation")
    try:
        from scripts.disk_coordinator import canonical_repository, configured
    except ModuleNotFoundError:
        from disk_coordinator import canonical_repository, configured
    root = canonical_repository(root)
    thread = agent_thread_id() if thread is None else thread
    coordinated = _coordinated_reserve(root, amount, min_free=min_free,
        max_used_percent=max_used_percent, operation=operation, thread=thread, task_id=task_id)
    if coordinated:
        coordinator, row = coordinated
        try:
            yield {**row, "coordinator": coordinator}
        finally:
            coordinator.release(row["id"])
        return
    token = uuid.uuid4().hex
    path = None
    with _locked(root) as directory:
        # Registration uses this same lock. Recheck after acquiring it so a
        # concurrent cutover cannot leave a second legacy reservation writer.
        if configured(root) is None:
            existing = sum(item["bytes"] for item in _reservations(directory))
            decision = admission(root, amount, min_free=min_free,
                                 max_used_percent=max_used_percent, reserved=existing)
            if not decision["allowed"]:
                raise RuntimeError("Disk budget exceeded: " + json.dumps(decision, sort_keys=True)
                                   + "; no caller cleanup is allowed; enable the host disk coordinator")
            start = _start_time(os.getpid())
            if not start:
                raise RuntimeError("Cannot establish disk reservation owner")
            path = directory / f"reservation-{token}.json"
            path.write_text(json.dumps({"pid": os.getpid(), "start": start,
                                        "bytes": amount, "created": time.time()}))
    if path is None:
        with reserve(root, amount, min_free=min_free, max_used_percent=max_used_percent,
                     operation=operation, thread=thread, task_id=task_id) as lease:
            yield lease
        return
    try:
        yield decision
    finally:
        with _locked(root):
            path.unlink(missing_ok=True)


def _bytes(path: Path, *, seen: set[tuple[int, int]] | None = None) -> tuple[int, bool]:
    """Count allocated inodes once without following links; report unsafe types."""
    total = 0
    safe = True
    seen = seen if seen is not None else set()
    paths = [path]
    while paths:
        current = paths.pop()
        try:
            info = current.lstat()
            if stat.S_ISDIR(info.st_mode):
                total += info.st_blocks * 512
                paths.extend(current.iterdir())
            elif stat.S_ISREG(info.st_mode):
                key = (info.st_dev, info.st_ino)
                if key not in seen:
                    seen.add(key)
                    total += info.st_blocks * 512
            else:
                total += info.st_blocks * 512
                safe = False
        except OSError:
            safe = False
    return total, safe


def _queue_rows(root: Path) -> list[dict] | None:
    path = root / "logs/ci-coordinator/queue.sqlite3"
    if not path.is_file():
        return None
    try:
        with sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=2) as db:
            db.row_factory = sqlite3.Row
            return [dict(row) for row in db.execute("SELECT id,source,state,owner FROM jobs")]
    except sqlite3.Error:
        return None


def _active_owners(root: Path) -> set[str] | None:
    path = root / ".claude/sessions.json"
    if not path.exists():
        return set()
    try:
        sessions = json.loads(path.read_text())["sessions"]
        if not isinstance(sessions, dict):
            return None
        return {str(key) for key, session in sessions.items()
                if isinstance(session, dict) and
                ((session.get("worktree") or {}).get("status") in
                 {"active", "merged", "changes_pending", "recovery_needed"}
                 or _recent_session(session))}
    except (OSError, ValueError, KeyError, AttributeError):
        return None


def _recent_session(session: dict) -> bool:
    """Protect recently active Tasks even before their workspace is created."""
    try:
        stamp = datetime.fromisoformat(str(session["last_active"]).replace("Z", "+00:00"))
        return stamp.tzinfo is not None and time.time() - stamp.timestamp() < 7 * 86400
    except (KeyError, ValueError, TypeError):
        return False


def _runtime_leases(root: Path) -> dict:
    """Report local leases; remote dev-stack leases do not own CI payload paths."""
    backend = os.environ.get("OPENMATES_COORDINATION_BACKEND", "").strip().lower()
    remote_config = Path.home() / ".config/openmates/engineering-control-plane.env"
    remote = backend == "api" or (backend != "local" and remote_config.is_file())
    authority = "persistent_dev_stack_unenumerated" if remote else "local"
    path = root / ".claude/sessions.json"
    if not path.exists():
        return {"known": True, "authority": authority,
                "test_lease_count": 0, "active_operation_count": 0}
    try:
        infrastructure = json.loads(path.read_text())["infrastructure"]
        leases = infrastructure.get("test_leases", {})
        operations = infrastructure.get("docker_operations", [])
        if not isinstance(leases, dict) or not isinstance(operations, list):
            raise ValueError("Invalid runtime lease inventory")
        return {"known": True, "authority": authority, "test_lease_count": len(leases),
                "active_operation_count": sum(
                    isinstance(item, dict) and item.get("status") in
                    {"queued", "admitted", "draining_tests", "restarting", "verifying"}
                    for item in operations)}
    except (OSError, ValueError, KeyError, AttributeError, TypeError):
        return {"known": False, "authority": authority,
                "test_lease_count": None, "active_operation_count": None}


def _payload_snapshot(paths: list[Path], base: Path) -> str:
    digest = hashlib.sha256()
    for path in paths:
        descendants = [path, *sorted(path.rglob("*"))] if path.is_dir() else [path]
        for entry in descendants:
            info = entry.lstat()
            if not (stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode)):
                raise RuntimeError("Unsafe result payload type")
            digest.update(json.dumps([str(entry.relative_to(base)), info.st_mode,
                                      info.st_ino, info.st_size, info.st_mtime_ns],
                                     separators=(",", ":")).encode())
    return digest.hexdigest()


def _evidence_complete(directory: Path) -> bool:
    path = directory / "ci-evidence.json"
    if not path.is_file():
        # Inventories written before the ci_evidence rename.
        path = directory / "codex-evidence.json"
    if not path.is_file():
        return False
    try:
        records = json.loads(path.read_text())["records"]
        return isinstance(records, dict) and all(
            record.get("recording") != "available"
            or (record.get("upload") == "uploaded" and record.get("delivery") == "delivered")
            for record in records.values()
        )
    except (OSError, ValueError, KeyError, AttributeError):
        return False


def _integrated_candidate(path: Path, root: Path, rows: list[dict] | None,
                          active_owners: set[str] | None, now: float) -> bool:
    """A patch is redundant only when its exact commit is retained on dev."""
    if rows is None or active_owners is None or not re.fullmatch(r"[0-9a-f]{40}", path.name):
        return False
    manifest, patch = path / "manifest.json", path / "candidate.patch"
    try:
        if set(path.iterdir()) != {manifest, patch} or not patch.is_file() or patch.is_symlink():
            return False
        item = json.loads(manifest.read_text())
        expiry = datetime.fromisoformat(item["artifact_expires_at"])
        if (expiry.tzinfo is None or now - expiry.timestamp() < RESULT_AGE_SECONDS
                or item.get("source") != path.name or item.get("session") in active_owners
                or Path(item.get("local_patch", "")).resolve() != patch.resolve()
                or hashlib.sha256(patch.read_bytes()).hexdigest() != item.get("patch_sha256")
                or any(row["source"] == path.name and row["state"] not in
                       {"success", "failure", "cancelled"} for row in rows)):
            return False
        check = subprocess.run(["git", "merge-base", "--is-ancestor", path.name, "dev"],
                               cwd=root, capture_output=True, timeout=5)
        return check.returncode == 0
    except (OSError, ValueError, KeyError, TypeError, subprocess.TimeoutExpired):
        return False


def _stale_candidate(path: Path, rows: list[dict] | None, active_owners: set[str] | None,
                     pending_sources: set[str], now: float) -> list[Path]:
    """Candidate patch payloads abandoned past the hard age cap."""
    if rows is None or active_owners is None or path.name in pending_sources:
        return []
    manifest = path / "manifest.json"
    try:
        newest = max(child.lstat().st_mtime for child in path.iterdir())
        session = json.loads(manifest.read_text()).get("session") if manifest.is_file() else None
    except (OSError, ValueError, AttributeError):
        return []
    if now - newest < STALE_PAYLOAD_SECONDS or session in active_owners:
        return []
    return [path / name for name in CANDIDATE_PAYLOAD_NAMES
            if (path / name).is_file() and not (path / name).is_symlink()]


def inventory(root: Path, *, now: float | None = None, count_bytes: bool = True) -> dict:
    """Return a dry-run manifest; fast revalidation omits worktree byte walks."""
    root = root.resolve()
    now = time.time() if now is None else now
    rows = _queue_rows(root)
    jobs = {row["id"]: row for row in rows or []}
    active_owners = _active_owners(root)
    pending_sources = {row["source"] for row in rows or []
                       if row["state"] not in {"success", "failure", "cancelled"}}
    leases = _runtime_leases(root)
    runtime_busy = (not leases["known"] or bool(leases["test_lease_count"])
                    or bool(leases["active_operation_count"]))
    entries = []
    categories = {
        "worktrees": root / ".openmates-agent-worktrees",
        "candidates": root / "logs/ci-candidates",
        "results": root / "test-results/ci-runs",
    }
    category_inodes: dict[str, set[tuple[int, int]]] = {name: set() for name in categories}
    dependency_inodes: set[tuple[int, int]] = set()
    for category, base in categories.items():
        if not base.is_dir():
            continue
        for path in sorted(base.iterdir()):
            if not path.is_dir() or path.is_symlink():
                continue
            if category == "worktrees" and not count_bytes:
                size, safe = None, True
            else:
                size, safe = _bytes(path, seen=category_inodes[category])
            item = {"category": category, "path": str(path), "bytes": size,
                    "action": "retain", "reason": "owner_or_recovery_state"}
            if category == "worktrees":
                item["reason"] = "worktree_expiry_is_sole_owner"
                if count_bytes:
                    item["dependency_bytes"] = sum(
                        _bytes(dep, seen=dependency_inodes)[0] for dep in path.rglob("node_modules")
                        if dep.is_dir() and not dep.is_symlink()
                        and not any(part == "node_modules" for part in dep.relative_to(path).parts[:-1])
                    )
                else:
                    item["dependency_bytes"] = None
            elif category == "candidates":
                item["reason"] = "candidate_source_or_recovery_patch"
                if safe and not runtime_busy and _integrated_candidate(path, root, rows, active_owners, now):
                    patch = path / "candidate.patch"
                    item.update(action="remove_candidate_patch", reason="exact_commit_integrated_on_dev",
                                payload_paths=[str(patch)],
                                payload_info=[{"path": str(patch), "size": patch.stat().st_size,
                                               "mtime_ns": patch.stat().st_mtime_ns,
                                               "inode": patch.stat().st_ino}],
                                payload_snapshot=_payload_snapshot([patch], path),
                                reclaim_bytes=_bytes(patch)[0])
                elif safe and not runtime_busy and (
                        stale := _stale_candidate(path, rows, active_owners, pending_sources, now)):
                    item.update(action="remove_candidate_patch", reason="stale_candidate_payload",
                                payload_paths=[str(p) for p in stale],
                                payload_info=[{"path": str(p), "size": p.stat().st_size,
                                               "mtime_ns": p.stat().st_mtime_ns,
                                               "inode": p.stat().st_ino} for p in stale],
                                payload_snapshot=_payload_snapshot(stale, path),
                                reclaim_bytes=sum(_bytes(p)[0] for p in stale))
            elif not safe:
                item["reason"] = "unsafe_or_unreadable_payload"
            elif rows is None or active_owners is None or not RESULT_ID.fullmatch(path.name):
                item["reason"] = "unknown_queue_or_result_identity"
            else:
                row = jobs.get(path.name)
                receipt = path / "receipt.json"
                try:
                    proof = json.loads(receipt.read_text())
                    identity_ok = row and proof.get("id") == path.name and proof.get("source_commit") == row["source"]
                    age = now - receipt.stat().st_mtime
                    age_ok = age >= RESULT_AGE_SECONDS
                except (OSError, ValueError):
                    identity_ok = age_ok = False
                    age, proof = 0, {}
                stale = bool(identity_ok and age >= STALE_PAYLOAD_SECONDS
                             and row["state"] in TERMINAL_JOB_STATES
                             and row["owner"] not in active_owners
                             and row["source"] not in pending_sources and not runtime_busy)
                removable = "stale_terminal_result" if stale else "terminal_delivered_success"
                retain_reason = None
                if stale:
                    pass
                elif not identity_ok:
                    retain_reason = "unverified_result_identity"
                elif row["state"] != "success" or proof.get("state") != "success":
                    retain_reason = "non_success_or_active_job"
                elif row["owner"] in active_owners:
                    retain_reason = "active_session_owner"
                elif row["source"] in pending_sources:
                    retain_reason = "pending_source_consumer"
                elif runtime_busy:
                    retain_reason = "runtime_lease_or_operation"
                elif not age_ok:
                    retain_reason = "retention_window"
                elif not _evidence_complete(path):
                    retain_reason = "evidence_delivery_pending"
                if retain_reason:
                    item["reason"] = retain_reason
                else:
                    payload = [child for child in path.rglob("*")
                               if child.is_file() and child.name not in RETAINED_RESULT_NAMES]
                    if any(child.is_symlink() for child in payload):
                        item["reason"] = "unsafe_payload"
                    elif payload:
                        payload_info = [
                            {"path": str(child), "size": child.stat().st_size,
                             "mtime_ns": child.stat().st_mtime_ns, "inode": child.stat().st_ino}
                            for child in payload
                        ]
                        item.update(action="remove_result_payload", reason=removable,
                                    payload_paths=[str(child) for child in payload],
                                    payload_info=payload_info,
                                    payload_snapshot=_payload_snapshot(payload, path),
                                    reclaim_bytes=sum(_bytes(child)[0] for child in payload))
                    else:
                        item["reason"] = "compact_receipt_only"
            entries.append(item)
    return {"dry_run": True, "root": str(root), "entries": entries,
            "physical_bytes_counted": count_bytes,
            "runtime_leases": leases, "pending_ci_source_count": len(pending_sources),
            "totals": {category: (None if category == "worktrees" and not count_bytes else
                                  sum(item["bytes"] for item in entries if item["category"] == category))
                       for category in categories},
            "reclaim_bytes": sum(item.get("reclaim_bytes", 0) for item in entries)}


def cleanup(root: Path, *, manifest: dict, _coordinator_owned=False) -> dict:
    """Apply only an unchanged, explicit manifest under the shared budget lock."""
    root = root.resolve()
    if not _coordinator_owned:
        try:
            from scripts.disk_coordinator import configured
        except ModuleNotFoundError:
            from disk_coordinator import configured
        coordinator = configured(root)
        if coordinator is not None:
            coordinator.enqueue_maintenance(root, "managed")
            return {"queued": True, "removed": [], "reclaimed_estimate_bytes": 0}
    if manifest.get("dry_run") is not True or manifest.get("root") != str(root):
        raise ValueError("Expected exact dry-run disk manifest")
    with _locked(root):
        current = inventory(root, count_bytes=False)
        allowed = {"remove_result_payload", "remove_candidate_patch"}
        approved = {entry["path"]: entry for entry in manifest.get("entries", [])
                    if entry.get("action") in allowed}
        fresh = {entry["path"]: entry for entry in current["entries"]
                 if entry.get("action") in allowed}
        removed = []
        for path, item in approved.items():
            if (path not in fresh or item.get("payload_paths") != fresh[path].get("payload_paths")
                    or item.get("action") != fresh[path].get("action")
                    or item.get("payload_info") != fresh[path].get("payload_info")
                    or item.get("payload_snapshot") != fresh[path].get("payload_snapshot")
                    or item.get("reclaim_bytes") != fresh[path].get("reclaim_bytes")):
                continue
            for name in item["payload_paths"]:
                target = Path(name)
                if (not target.resolve().is_relative_to(Path(path).resolve())
                        or target.is_symlink()):
                    raise RuntimeError("Unsafe result payload path")
                if target.is_file():
                    target.unlink()
                else:
                    raise RuntimeError("Changed result payload type")
            removed.append(path)
        return {"removed": removed, "reclaimed_estimate_bytes": sum(approved[path]["reclaim_bytes"] for path in removed)}


def enable_auto(root: Path, *, manifest: dict) -> None:
    """Opt in only after reviewing a fresh matching dry-run manifest."""
    root = root.resolve()
    if manifest.get("dry_run") is not True or manifest.get("root") != str(root):
        raise ValueError("Expected exact dry-run disk manifest")
    with _locked(root) as directory:
        current = inventory(root, count_bytes=False)
        reviewed = [(item["path"], item.get("action"), item.get("payload_snapshot"))
                    for item in manifest.get("entries", [])]
        fresh = [(item["path"], item.get("action"), item.get("payload_snapshot"))
                 for item in current["entries"]]
        if reviewed != fresh:
            raise RuntimeError("Disk inventory changed since review; generate a new manifest")
        (directory / "cleanup-enabled.json").write_text(json.dumps({
            "enabled_at": time.time(), "reviewed_reclaim_bytes": manifest.get("reclaim_bytes", 0),
        }))


def _auto_enabled(root: Path) -> bool:
    try:
        record = json.loads((_control(root) / "cleanup-enabled.json").read_text())
        return type(record.get("enabled_at")) in {int, float}
    except (OSError, ValueError, AttributeError):
        return False


def disable_auto(root: Path) -> None:
    with _locked(root.resolve()) as directory:
        (directory / "cleanup-enabled.json").unlink(missing_ok=True)
