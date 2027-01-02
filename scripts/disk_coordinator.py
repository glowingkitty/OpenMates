#!/usr/bin/env python3
"""Single elected host disk service and bounded owned-command execution.

The ledger and admission API are in disk_coordinator_state. This module is also
its stable public entry point for existing scripts and the foreground adapter.
"""

from __future__ import annotations

import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import signal
import shutil
import sqlite3
import subprocess
import sys
import threading
import time
import uuid

try:
    from scripts import resource_budget as budget
    from scripts.disk_coordinator_state import (
        CoordinatorState,
        DiskWait,
        canonical_repository,
        configured,
        default_state,
        filesystem,
        group_alive,
        marker,
        _atomic,
        GRANT_SECONDS,
        CLEANUP_BACKOFF,
        RECOVERY_MARGIN,
        MIN_INODES,
        KINDS,
        PROACTIVE_INTERVAL,
        PROACTIVE_PRESSURE_INTERVAL,
        PROACTIVE_PERCENT,
        PROACTIVE_EMERGENCY_INTERVAL,
        PROACTIVE_EMERGENCY_GROWTH,
        STATE_RESERVE_BYTES,
        STATE_RESERVE_NAME,
        PARKED_READY_REASON,
        PARKED_WAIT_EXPIRY,
    )
except ModuleNotFoundError:
    import resource_budget as budget
    from disk_coordinator_state import (
        CoordinatorState,
        DiskWait,
        canonical_repository,
        configured,
        default_state,
        filesystem,
        group_alive,
        marker,
        _atomic,
        GRANT_SECONDS,
        CLEANUP_BACKOFF,
        RECOVERY_MARGIN,
        MIN_INODES,
        KINDS,
        PROACTIVE_INTERVAL,
        PROACTIVE_PRESSURE_INTERVAL,
        PROACTIVE_PERCENT,
        PROACTIVE_EMERGENCY_INTERVAL,
        PROACTIVE_EMERGENCY_GROWTH,
        STATE_RESERVE_BYTES,
        STATE_RESERVE_NAME,
        PARKED_READY_REASON,
        PARKED_WAIT_EXPIRY,
    )


__all__ = [
    "Coordinator",
    "DiskWait",
    "canonical_repository",
    "configured",
    "default_state",
    "filesystem",
    "group_alive",
    "marker",
    "GRANT_SECONDS",
    "CLEANUP_BACKOFF",
    "RECOVERY_MARGIN",
    "MIN_INODES",
    "KINDS",
    "owner_check",
    "run_command",
]


# Inactivity window applied to queued worktree expiry (24 hours, as documented
# in CLAUDE.md and sessions.WORKTREE_INACTIVE_EXPIRY_HOURS).
WORKTREE_EXPIRY_HOURS = 24
PRESERVE_UNFINISHED_FLAG = Path.home() / ".local/state/openmates/expiry-preserve-unfinished"
# Structured cleanup reports are parsed for counts only. The worktree reconcile
# report lists every worktree and exceeded the earlier 2 MiB bound on a host
# with ~80 worktrees, so every pass was recorded as an error.
REPORT_LIMIT_BYTES = 32 * 1024 * 1024
SERVICE_UNIT = "openmates-disk-coordinator.service"
# Proactive (unrequested) cleanup runs in these Berlin hours; by day only below DAY_CLEANUP_FREE.
# 23 Dec 16:30-16:50 UTC a daytime host cleanup (`git log -p --binary`, 2-3 GB) ran during an overload
# because 31 GB free counted as "emergency" against the 45 GB cleanup target.
MAINTENANCE_HOURS_BERLIN = range(0, 7)
DAY_CLEANUP_FREE = budget.MIN_FREE + budget.CI_SOURCE_PEAK


def maintenance_hours(now: float) -> bool:
    """Whether `now` lies in the nightly maintenance window (Europe/Berlin)."""
    from datetime import datetime
    from zoneinfo import ZoneInfo

    return datetime.fromtimestamp(now, ZoneInfo("Europe/Berlin")).hour in MAINTENANCE_HOURS_BERLIN


FOREGROUND_ENV = "OPENMATES_DISK_COORDINATOR_FOREGROUND"
LEADER_WAIT_LOG_SECONDS = 600


def _supervised_by_service():
    """True when this process runs inside the installed systemd user unit."""
    try:
        cgroup = Path("/proc/self/cgroup").read_text()
    except OSError:
        return False
    return SERVICE_UNIT in cgroup


class Coordinator(CoordinatorState):
    @contextmanager
    def leadership(self, wait_until=None):
        """Hold the elected-owner lock.

        Without ``wait_until`` a held lock raises BlockingIOError at once. With
        it, the caller waits (polling, so SIGTERM still stops it) until the lock
        is free or ``wait_until()`` returns True; the service uses this instead
        of crash-looping while a leftover holder exits.
        """
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        with (self.root / "leader.lock").open("a+") as leader:
            logged = None
            while True:
                try:
                    fcntl.flock(leader, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except BlockingIOError:
                    if wait_until is None:
                        raise
                    if wait_until():
                        yield False
                        return
                    if logged is None or time.monotonic() - logged >= LEADER_WAIT_LOG_SECONDS:
                        logged = time.monotonic()
                        try:
                            holder = (self.root / "leader.json").read_text().strip()
                        except OSError:
                            holder = "unknown holder"
                        print(f"Disk coordinator lock is held ({holder}); waiting",
                              file=sys.stderr, flush=True)
                    time.sleep(2)
            start = budget._start_time(os.getpid())
            if not start:
                raise RuntimeError("Cannot establish disk coordinator identity")
            self._leader = leader
            with self.db(write=True) as db:
                db.execute(
                    "UPDATE maintenance SET state='waiting' WHERE state='running'"
                )
            _atomic(self.root / "leader.json", {"pid": os.getpid(), "start": start})
            try:
                yield True
            finally:
                (self.root / "leader.json").unlink(missing_ok=True)
                self._leader = None

    def _assert_leader(self):
        if self._leader is None or not self.available():
            raise RuntimeError("Only the elected disk coordinator may grant or clean")

    def enqueue_maintenance(self, repository, kind):
        if kind not in KINDS:
            raise ValueError("Unknown cleanup kind")
        repository = str(canonical_repository(repository))
        with self.db(write=True) as db:
            row = db.execute(
                "SELECT * FROM repositories WHERE path=? AND enabled=1", (repository,)
            ).fetchone()
            if not row or kind not in json.loads(row["maintenance"]):
                raise RuntimeError("Cleanup kind is not enabled for this repository")
            db.execute(
                "INSERT INTO maintenance VALUES (?,?,'waiting',?,'') ON CONFLICT(repository,kind) DO UPDATE SET state='waiting'",
                (repository, kind, self.clock()),
            )

    def _event(self, db, kind, detail):
        db.execute(
            "INSERT INTO events(created_at,kind,detail) VALUES (?,?,?)",
            (self.clock(), kind, json.dumps(detail, sort_keys=True)),
        )
        db.execute(
            "DELETE FROM events WHERE id <= (SELECT COALESCE(MAX(id),0)-500 FROM events)"
        )

    def _cleanup(self, repository, kind):
        self._assert_leader()
        if kind == "managed":
            if not budget._auto_enabled(Path(repository)):
                return {"retained": "managed cleanup has no reviewed opt-in"}
            manifest = budget.inventory(Path(repository), count_bytes=False)
            result = budget.cleanup(
                Path(repository), manifest=manifest, _coordinator_owned=True
            )
            result["protected_categories"] = dict(
                Counter(
                    entry["reason"]
                    for entry in manifest["entries"]
                    if entry["action"] == "retain"
                )
            )
            return result
        script = {
            "docker": "docker-cleanup.sh",
            "proof": "cleanup-proof-videos.sh",
        }.get(kind)
        command = (
            ["bash", str(Path(repository) / "scripts" / script)]
            if script
            else [sys.executable, str(Path(repository) / "scripts/host_disk_cleanup.py"), "--apply"]
            if kind == "host"
            else [
                sys.executable,
                str(Path(repository) / "scripts/sessions.py"),
                "worktree",
                "expire",
                # The approved inactivity window (sessions.WORKTREE_INACTIVE_EXPIRY_HOURS).
                # Callers that queue expiry (the hourly reconciliation unit) cannot
                # pass their window through the queue, so the owner applies it here;
                # the 7-day default alone let inactive worktrees fill the disk.
                "--max-age-hours",
                # No --preserve-unfinished: inactive worktrees are archived (and
                # snapshotted to their WIP ref) before removal. Keeping them
                # retained ~40 GiB and refilled the dev disk (TASK-7612).
                str(WORKTREE_EXPIRY_HOURS),
                "--format",
                "json",
                # Owner hold (25 Dec 2026, "never delete unmerged work"): while this file
                # exists, worktrees with unmerged or unsaved work stay in place and only
                # those with nothing to lose are removed. Remove the file to return to
                # archive-then-remove for inactive worktrees.
                *(["--preserve-unfinished"] if PRESERVE_UNFINISHED_FLAG.exists() else []),
            ]
        )
        environment = {
            **os.environ,
            "OPENMATES_DISK_STATE": str(self.root),
            "OPENMATES_DISK_OWNER_FD": str(self._leader.fileno()),
            "OPENMATES_DISK_OWNER_PID": str(os.getpid()),
        }
        if self.usage(repository).free < budget.CLEANUP_TARGET_FREE or self.unsatisfied_waiters(repository):
            environment[budget.EMERGENCY_ENV] = "1"
        # The child holds the same elected-owner lock even if its parent exits.
        result = subprocess.run(
            command,
            cwd=repository,
            env=environment,
            pass_fds=(self._leader.fileno(),),
            stdout=subprocess.PIPE if not script else subprocess.DEVNULL,
            stderr=subprocess.PIPE if not script else subprocess.DEVNULL,
            text=True,
            timeout=1200,
        )
        report = {"kind": kind, "returncode": result.returncode}
        if kind == "host":
            try:
                detail = json.loads(result.stdout)
                report.update(deleted=len(detail["deleted"]), reclaimed_bytes=detail["reclaimed_bytes"],
                              skipped=detail["skipped"], failures=detail["failures"],
                              free_after=detail.get("free_after"),
                              floor_breached=bool(detail.get("floor_breached")))
            except (ValueError, TypeError, KeyError):
                report["error"] = "Host cleanup did not return a valid structured report"
        elif not script:
            try:
                if len(result.stdout) > REPORT_LIMIT_BYTES:
                    raise ValueError("Worktree cleanup report exceeds diagnostic limit")
                detail = json.loads(result.stdout)
                report.update(
                    inspected=detail["inspected"],
                    deleted=detail["deleted"],
                    protected_live=len(detail.get("protected_live", [])),
                    protected_unresolved=len(detail.get("protected_unresolved", [])),
                    failures=detail.get("failures", []),
                )
            except (ValueError, TypeError, KeyError):
                report["error"] = "Worktree cleanup did not return a valid structured report"
            if result.returncode == 0 and "error" not in report:
                report.update(self._reconcile_integrated_worktrees(repository, environment))
        return report

    def _reconcile_integrated_worktrees(self, repository, environment):
        """Reclaim integrated, clean, idle worktrees after hard expiry.

        Runs as the elected owner (inherited lock fd), so sessions.py executes
        the reconcile in-process instead of queueing this job again. Only the
        integrated and disposable-integration classes are eligible; worktrees
        with unintegrated changes or recent activity are always retained.
        """
        result = subprocess.run(
            [
                sys.executable,
                str(Path(repository) / "scripts/sessions.py"),
                "worktree",
                "reconcile",
                "--apply-safe",
                "--only-class",
                "integrated",
                "--only-class",
                "disposable_integration",
                "--format",
                "json",
            ],
            cwd=repository,
            env=environment,
            pass_fds=(self._leader.fileno(),),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=1200,
        )
        if result.returncode != 0:
            return {"reconcile_returncode": result.returncode,
                    "reconcile_error": (result.stderr or "")[-300:]}
        try:
            if len(result.stdout) > REPORT_LIMIT_BYTES:
                raise ValueError("Worktree reconcile report exceeds diagnostic limit")
            detail = json.loads(result.stdout)
            return {"reconcile_returncode": 0, "reconciled_deleted": len(detail["deleted"]),
                    "reconcile_queued": bool(detail.get("queued"))}
        except (ValueError, TypeError, KeyError):
            return {"reconcile_returncode": 0,
                    "reconcile_error": "Worktree reconcile did not return a valid structured report"}

    def _execute_cleanup(self, repository, kind, cleaner):
        """Record maintenance only after the elected worker actually finishes."""
        self._assert_leader()
        try:
            result = cleaner(repository, kind)
        except Exception as error:
            result = {"error": str(error)[:300]}
        failed = bool(isinstance(result, dict) and (
            result.get("error") or result.get("returncode", 0) or result.get("failures")
        ))
        with self.db(write=True) as db:
            self._assert_leader()
            self._event(db, "cleanup", {"repository": repository, "kind": kind, **(result or {})})
            db.execute(
                "UPDATE maintenance SET state=?,reason=? WHERE repository=? AND kind=?",
                ("waiting" if failed else "complete", json.dumps(result), repository, kind),
            )
            if failed:
                db.execute(
                    "INSERT INTO pressure(filesystem,next_cleanup) VALUES (?,?) ON CONFLICT(filesystem) DO UPDATE SET next_cleanup=MAX(next_cleanup,excluded.next_cleanup)",
                    (filesystem(repository), self.clock() + CLEANUP_BACKOFF),
                )
        return {"repository": repository, "kind": kind, "result": result}

    @contextmanager
    def background_cleanup(self):
        """Serialize file cleanup and let Docker reclaim space independently."""
        self._assert_leader()
        inflight = set()
        lock = threading.Lock()
        with (
            ThreadPoolExecutor(max_workers=1, thread_name_prefix="disk-files") as files,
            ThreadPoolExecutor(max_workers=1, thread_name_prefix="disk-docker") as docker,
        ):
            def dispatch(repository, kind, cleaner):
                self._assert_leader()
                key = (repository, kind)
                with lock:
                    if key in inflight:
                        return
                    inflight.add(key)
                def execute():
                    try:
                        return self._execute_cleanup(repository, kind, cleaner)
                    finally:
                        with lock:
                            inflight.discard(key)
                def observe(future):
                    error = future.exception()
                    if error is not None:
                        print(f"Disk cleanup worker failed: {type(error).__name__}", file=sys.stderr)
                try:
                    worker = docker if kind == "docker" else files
                    worker.submit(execute).add_done_callback(observe)
                except BaseException:
                    with lock:
                        inflight.discard(key)
                    raise
            yield dispatch

    def _proactive_jobs(self, enabled, now):
        """Schedule cleanup immediately on entering emergency, then on its shorter cadence."""
        last = self.__dict__.setdefault("_proactive_at", {})
        jobs = []
        for repository, kinds in enabled.items():
            usage = self.usage(repository)
            percent = 100 * usage.used / usage.total if usage.total else 100
            emergency = usage.free < budget.CLEANUP_TARGET_FREE
            last_run, was_emergency, free_at_run = last.get(repository, (float("-inf"), False, None))
            # The short emergency cadence only pays while the disk is still filling.
            filling = free_at_run is None or usage.free <= free_at_run - PROACTIVE_EMERGENCY_GROWTH
            interval = (PROACTIVE_EMERGENCY_INTERVAL if emergency and filling
                        else PROACTIVE_PRESSURE_INTERVAL if emergency or percent >= PROACTIVE_PERCENT
                        else PROACTIVE_INTERVAL)
            # Owner, 23 Dec: heavy cleanup runs at night. By day only a real shortage (below the
            # floor plus one CI source) starts it; waiting disk requests still trigger it at once.
            if not maintenance_hours(now) and usage.free >= DAY_CLEANUP_FREE:
                last[repository] = (last_run, emergency, free_at_run)
                continue
            if (emergency and not was_emergency) or now - last_run >= interval:
                last_run, free_at_run = now, usage.free
                # Reclaim host caches before the more expensive Git inventory.
                jobs.extend((repository, kind) for kind in sorted(kinds, key=lambda kind: kind != "host"))
            last[repository] = (last_run, emergency, free_at_run)
        return jobs

    def unsatisfied_waiters(self, repository):
        """Live disk requests on repository's filesystem that the free space cannot admit."""
        fs = filesystem(repository)
        with self.db() as db:
            return db.execute(
                "SELECT COUNT(*) FROM requests WHERE filesystem=? AND state='waiting' AND reason LIKE ?",
                (fs, "Waiting for disk capacity%"),
            ).fetchone()[0]

    @property
    def state_reserve(self):
        return self.root / STATE_RESERVE_NAME

    def keep_state_reserve(self):
        """Hold STATE_RESERVE_BYTES for the ledger while free space is above the floor."""
        reserve = self.state_reserve
        if reserve.exists():
            return False
        if shutil.disk_usage(self.root).free < budget.MIN_FREE + STATE_RESERVE_BYTES:
            return False
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        descriptor = os.open(reserve, os.O_CREAT | os.O_WRONLY, 0o600)
        try:
            os.posix_fallocate(descriptor, 0, STATE_RESERVE_BYTES)
        except OSError:
            os.close(descriptor)
            reserve.unlink(missing_ok=True)
            return False
        os.close(descriptor)
        return True

    def release_state_reserve(self):
        """Free the ledger reserve so the next write and the cleanup it starts can run."""
        try:
            self.state_reserve.unlink()
        except FileNotFoundError:
            return False
        return True

    def survive_full_disk(self, run, cleanup_dispatch=None):
        """Run one ledger step; on a full disk release the reserve and queue every cleanup kind.

        Only SQLITE_FULL is absorbed: any other database error still stops the service.
        """
        try:
            return run()
        except sqlite3.OperationalError as error:
            if "full" not in str(error).lower():
                raise
            released = self.release_state_reserve()
            print(f"Disk full during a ledger write; reserve released={released}; cleaning up",
                  file=sys.stderr)
            with self.db() as db:
                enabled = {r["path"]: json.loads(r["maintenance"])
                           for r in db.execute("SELECT * FROM repositories WHERE enabled=1")}
            for repository, kinds in enabled.items():
                for kind in kinds:
                    if cleanup_dispatch is not None:
                        cleanup_dispatch(repository, kind, self._cleanup)
            return None

    def tick(self, *, cleaner=None, recovery_margin=RECOVERY_MARGIN, cleanup_dispatch=None,
             proactive=False):
        self._assert_leader()
        cleaner = cleaner or self._cleanup
        now = self.clock()
        cleanup_jobs = []
        with self.db(write=True) as db:
            self._reconcile(db)
            db.execute(
                "DELETE FROM requests WHERE state IN ('complete','cancelled') AND updated_at<?",
                (now - 30 * 86400,),
            )
            enabled = {
                r["path"]: json.loads(r["maintenance"])
                for r in db.execute("SELECT * FROM repositories WHERE enabled=1")
            }
            if proactive:
                for repository, kind in self._proactive_jobs(enabled, now):
                    cleanup_jobs.append((repository, kind))
                    db.execute(
                        "INSERT INTO maintenance VALUES (?,?,'running',?,'') ON CONFLICT(repository,kind) DO UPDATE SET state='running'",
                        (repository, kind, now),
                    )
            for row in db.execute(
                "SELECT * FROM maintenance WHERE state='waiting'"
            ).fetchall():
                fs = filesystem(row["repository"])
                status = db.execute(
                    "SELECT next_cleanup FROM pressure WHERE filesystem=?", (fs,)
                ).fetchone()
                if (
                    status
                    and status[0] > now
                    and not any(filesystem(repo) == fs for repo, _ in cleanup_jobs)
                ):
                    continue
                if (
                    row["repository"] in enabled
                    and row["kind"] in enabled[row["repository"]]
                ):
                    cleanup_jobs.append((row["repository"], row["kind"]))
                    db.execute(
                        "UPDATE maintenance SET state='running' WHERE repository=? AND kind=?",
                        (row["repository"], row["kind"]),
                    )
                    db.execute(
                        "INSERT INTO pressure(filesystem,next_cleanup) VALUES (?,?) ON CONFLICT(filesystem) DO UPDATE SET next_cleanup=excluded.next_cleanup",
                        (fs, now + CLEANUP_BACKOFF),
                    )
            waiting = db.execute(
                "SELECT * FROM requests WHERE state='waiting' AND expires_at<=? ORDER BY created_at,id",
                (now,),
            ).fetchall()
            by_fs = {}
            parked = set()
            for row in waiting:
                if row["repository"] not in enabled:
                    continue
                if self.owner_dead(row):
                    # Only threaded rows survive _reconcile with a dead owner.
                    if now - row["created_at"] > PARKED_WAIT_EXPIRY:
                        db.execute(
                            "UPDATE requests SET state='cancelled',outstanding=0,updated_at=?,reason=? WHERE id=?",
                            (now, "Stalled: the owning chat never retried within 24 hours", row["id"]),
                        )
                        self._event(db, "parked_expired", {"request_id": row["id"], "thread": row["thread"]})
                        continue
                    parked.add(row["id"])
                by_fs.setdefault(row["filesystem"], []).append(row)
            for fs, rows in by_fs.items():
                db.execute(
                    "INSERT OR IGNORE INTO pressure(filesystem) VALUES (?)", (fs,)
                )
                status = db.execute(
                    "SELECT * FROM pressure WHERE filesystem=?", (fs,)
                ).fetchone()
                committed = db.execute(
                    "SELECT COALESCE(SUM(outstanding),0) FROM requests WHERE filesystem=? AND state IN ('granted','claimed')",
                    (fs,),
                ).fetchone()[0]
                usage = self.usage(rows[0]["repository"])
                pressure = bool(status["active"])
                protected = 0
                triggered = False
                for row in rows:
                    decision = budget.admission(
                        Path(row["repository"]),
                        row["amount"],
                        min_free=row["min_free"] + (recovery_margin if pressure else 0),
                        max_used_percent=row["max_percent"],
                        usage=usage,
                        reserved=committed + protected,
                    )
                    admitted = (
                        decision["allowed"]
                        and self.inodes(row["repository"]) >= row["min_inodes"]
                    )
                    if admitted and row["id"] in parked:
                        # Nobody would claim a grant now: mark it ready for its chat.
                        if row["reason"] != PARKED_READY_REASON:
                            db.execute(
                                "UPDATE requests SET reason=? WHERE id=?",
                                (PARKED_READY_REASON, row["id"]),
                            )
                            self._event(db, "parked_ready", {"request_id": row["id"], "thread": row["thread"]})
                    elif admitted:
                        db.execute(
                            "UPDATE requests SET state='granted',grant_id=?,expires_at=?,updated_at=?,reason='',attempts=0 WHERE id=?",
                            (uuid.uuid4().hex, now + GRANT_SECONDS, now, row["id"]),
                        )
                        committed += row["outstanding"]
                        self._event(db, "grant", {"request_id": row["id"]})
                    else:
                        pressure = True
                        shortfall = max(
                            0,
                            row["min_free"]
                            + recovery_margin
                            + row["amount"]
                            + committed + protected
                            - usage.free,
                        )
                        # Percentage admission can be stricter than the byte
                        # floor (notably workspace creation). Report both.
                        percent_shortfall = max(0, int(usage.used + committed + protected + row['amount'] - usage.total * row['max_percent'] / 100) + 1)
                        shortfall = max(shortfall, percent_shortfall)
                        reason = f"Waiting for disk capacity: {shortfall} additional bytes needed; free={usage.free}, committed={committed}, protected={protected}, ceiling={row['max_percent']}%, inodes={self.inodes(row['repository'])}"
                        db.execute(
                            "UPDATE requests SET reason=?,attempts=attempts+1 WHERE id=?",
                            (reason, row["id"]),
                        )
                        # A waiter that cannot be satisfied starts cleanup at once; the
                        # backoff only spaces out repeats for requests already seen.
                        if status["next_cleanup"] <= now or (row["attempts"] == 0 and not triggered):
                            triggered = True
                            for repo, kinds in enabled.items():
                                if filesystem(repo) == fs:
                                    cleanup_jobs.extend((repo, k) for k in kinds)
                        # Protect the oldest waiting peak, not its policy floor.
                        # A stricter workspace ceiling must not freeze every CI
                        # operation on this filesystem. Later grants still pass
                        # their own guards and leave this peak uncommitted.
                        if not protected and now - row["created_at"] >= 60 and row["id"] not in parked:
                            protected = row["outstanding"]
                db.execute(
                    "UPDATE pressure SET active=?,last_free=?,next_cleanup=? WHERE filesystem=?",
                    (
                        int(pressure),
                        usage.free,
                        now + CLEANUP_BACKOFF
                        if (status["next_cleanup"] <= now or triggered) and pressure
                        else status["next_cleanup"],
                        fs,
                    ),
                )
            # Reset hysteresis after the queue has recovered.
            for row in db.execute(
                "SELECT filesystem FROM pressure WHERE active=1"
            ).fetchall():
                if not db.execute(
                    "SELECT 1 FROM requests WHERE filesystem=? AND state='waiting'",
                    (row[0],),
                ).fetchone():
                    db.execute(
                        "UPDATE pressure SET active=0 WHERE filesystem=?", (row[0],)
                    )
        results = []
        for repository, kind in dict.fromkeys(cleanup_jobs):
            if cleanup_dispatch is not None:
                cleanup_dispatch(repository, kind, cleaner)
            else:
                results.append(self._execute_cleanup(repository, kind, cleaner))
        return results



def run_command(repository, amount, operation, command, *, write_paths=()):
    """Monitor a newly owned subprocess; never suspend unrelated host work."""
    paths = [Path(p).resolve() for p in write_paths]
    initial = sum(budget._bytes(p)[0] for p in paths if p.exists())
    with budget.reserve(repository, amount, operation=operation) as lease:
        process = None
        coordinator = lease.get("coordinator")
        if coordinator is None:
            raise RuntimeError(
                "Owned command execution requires enabled coordinated admission"
            )
        reader, writer = os.pipe()
        try:
            with coordinator.db(write=True) as db:
                current = db.execute(
                    "SELECT * FROM requests WHERE id=? AND state='claimed'",
                    (lease["id"],),
                ).fetchone()
                if (
                    not current
                    or current["pid"] != os.getpid()
                    or current["start"] != budget._start_time(os.getpid())
                ):
                    raise RuntimeError(
                        "Cannot transfer another allocation owner's command"
                    )
                process = subprocess.Popen(
                    [
                        sys.executable,
                        str(Path(__file__).resolve()),
                        "child",
                        "--gate-fd",
                        str(reader),
                        "--",
                        *command,
                    ],
                    cwd=repository,
                    start_new_session=True,
                    pass_fds=(reader,),
                )
                start = budget._start_time(process.pid)
                if not start:
                    raise RuntimeError("Cannot establish child allocation identity")
                db.execute(
                    "UPDATE requests SET pid=?,start=?,owner_group=? WHERE id=?",
                    (process.pid, start, process.pid, lease["id"]),
                )
            # Only a committed child-owner record authorizes execution. A parent
            # crash before this byte closes the gate and the child exits unwritten.
            os.write(writer, b"1")
        except BaseException:
            if process is not None and process.poll() is None:
                process.kill()
                process.wait()
            raise
        finally:
            os.close(reader)
            os.close(writer)
        try:
            while process.poll() is None:
                usage = shutil.disk_usage(repository)
                allocated = max(
                    0, sum(budget._bytes(p)[0] for p in paths if p.exists()) - initial
                )
                if (
                    usage.free < budget.MIN_FREE
                    or os.statvfs(repository).f_favail < MIN_INODES
                    or allocated > amount
                ):
                    raise RuntimeError(
                        "Owned command stopped at its disk allocation limit; checkpoint before retry"
                    )
                # Keep the conservative peak while a separate process owns
                # writes; only that live owner may attest materialization.
                try:
                    return process.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    pass
            return process.returncode
        finally:
            if process.poll() is None:
                os.killpg(process.pid, signal.SIGTERM)
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    os.killpg(process.pid, signal.SIGKILL)
                    process.wait()


SOURCE_CHECK_SECONDS = 60
# Non-zero so a `Restart=on-failure` unit starts the new code.
STALE_SOURCE_EXIT = 75


def _source_fingerprint():
    """Identify the coordinator code loaded in this process (mtime and size)."""
    here = Path(__file__).resolve().parent
    marks = []
    for name in ("disk_coordinator.py", "disk_coordinator_state.py", "resource_budget.py"):
        try:
            stat = (here / name).stat()
        except OSError:
            marks.append((name, None, None))
        else:
            marks.append((name, stat.st_mtime_ns, stat.st_size))
    return tuple(marks)


def owner_check(coordinator):
    try:
        fd = int(os.environ["OPENMATES_DISK_OWNER_FD"])
        pid = int(os.environ["OPENMATES_DISK_OWNER_PID"])
        info = os.fstat(fd)
        lock = (coordinator.root / "leader.lock").stat()
        record = json.loads((coordinator.root / "leader.json").read_text())
        if (
            (info.st_dev, info.st_ino) != (lock.st_dev, lock.st_ino)
            or record["pid"] != pid
            or not coordinator.available()
        ):
            return False
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return True
    except (OSError, ValueError, KeyError):
        return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "action",
        choices=(
            "enable",
            "disable",
            "serve",
            "status",
            "maintenance",
            "owner-check",
            "configured-check",
            "cancel",
            "run",
            "child",
        ),
    )
    parser.add_argument(
        "--repository", type=Path, default=Path(__file__).resolve().parents[1]
    )
    parser.add_argument("--state-root", type=Path)
    parser.add_argument("--kind", choices=KINDS)
    parser.add_argument("--cleanup", action="append", choices=KINDS)
    parser.add_argument("--request")
    parser.add_argument("--bytes", type=int)
    parser.add_argument("--operation")
    parser.add_argument("--gate-fd", type=int)
    parser.add_argument("--write-path", action="append", default=[])
    # Parse the child's command only beyond an explicit --, so action-first CLI
    # options are not swallowed by argparse.REMAINDER.
    argv = sys.argv[1:]
    separator = argv.index("--") if "--" in argv else len(argv)
    command = argv[separator + 1 :] if separator < len(argv) else []
    args = parser.parse_args(argv[:separator])
    coordinator = Coordinator(args.state_root)
    repository = args.repository.resolve()
    if args.action == "enable":
        coordinator.register(
            repository, maintenance=args.cleanup or ("managed", "worktrees")
        )
        print(
            "Coordinated disk admission enabled; run the elected service before allocating"
        )
    elif args.action == "disable":
        coordinator.disable(repository)
        print("Coordinated admission disabled; retained ledger and pending requests")
    elif args.action == "serve":
        if not _supervised_by_service() and os.environ.get(FOREGROUND_ENV) != "1":
            # Chats once ran `serve` in their own shell: it took the lock from
            # the systemd unit (which then crash-looped for days) and cleanup
            # stopped whenever that chat ended.
            print(
                f"Refusing to serve outside {SERVICE_UNIT}. Check it with "
                f"`systemctl --user status {SERVICE_UNIT}`; start or restart it with "
                f"`systemctl --user restart {SERVICE_UNIT}`. Debugging only: set "
                f"{FOREGROUND_ENV}=1 with a separate --state-root.",
                file=sys.stderr,
            )
            return 2
        stop = False

        def shutdown(*_):
            nonlocal stop
            stop = True

        signal.signal(signal.SIGTERM, shutdown)
        signal.signal(signal.SIGINT, shutdown)
        loaded = _source_fingerprint()
        checked = time.monotonic()
        with coordinator.leadership(wait_until=lambda: stop) as elected:
            if not elected:
                return 0
            with coordinator.background_cleanup() as dispatch:
                reserve_checked = 0.0
                while not stop:
                    coordinator.survive_full_disk(
                        lambda: coordinator.tick(cleanup_dispatch=dispatch, proactive=True),
                        cleanup_dispatch=dispatch,
                    )
                    if time.monotonic() - reserve_checked >= 60:
                        reserve_checked = time.monotonic()
                        coordinator.keep_state_reserve()
                    time.sleep(1)
                    if time.monotonic() - checked >= SOURCE_CHECK_SECONDS:
                        checked = time.monotonic()
                        if _source_fingerprint() != loaded:
                            # A long-lived owner once kept three-day-old cleanup
                            # rules alive; hand over so the supervisor restarts
                            # this service on the deployed code.
                            return STALE_SOURCE_EXIT
    elif args.action == "owner-check":
        return 0 if owner_check(coordinator) else 1
    elif args.action == "configured-check":
        # A disabled repository is distinct from malformed state/import errors.
        # Shell cleanup clients may use their legacy owner only on this code.
        return 0 if configured(repository) is not None else 3
    elif args.action == "child":
        if args.gate_fd is None or not command:
            parser.error("Internal child requires a committed allocation gate")
        if os.read(args.gate_fd, 1) != b"1":
            return 75
        os.close(args.gate_fd)
        os.execvp(command[0], command)
    elif args.action == "maintenance":
        active = configured(repository)
        if not active:
            parser.error("Repository is not enabled for coordinated cleanup")
        active.enqueue_maintenance(repository, args.kind)
        print("Cleanup request queued; the elected coordinator owns execution")
    elif args.action == "cancel":
        coordinator.cancel(args.request)
    elif args.action == "run":
        if args.bytes is None or not args.operation or not command:
            parser.error("run requires --bytes, --operation and -- command")
        return run_command(
            repository, args.bytes, args.operation, command, write_paths=args.write_path
        )
    else:
        rows = coordinator.requests(repository)
        print(
            json.dumps(
                {"available": coordinator.available(), "requests": rows}, indent=2
            )
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
