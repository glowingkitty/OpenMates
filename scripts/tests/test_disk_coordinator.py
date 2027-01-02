# contract-test-file: tooling
"""Disk coordination contracts, using isolated ledgers and actual child owners."""

import os
import subprocess
import sys
import threading
import uuid
from collections import namedtuple

import pytest

from scripts import disk_coordinator as disk
from scripts import resource_budget as budget

Usage = namedtuple("Usage", "total used free")


def fixture(tmp_path, *, free=200, used=800, kinds=()):
    now = [1000.0]
    usage = [Usage(1000, used, free)]
    root = tmp_path / "repo"
    root.mkdir()
    c = disk.Coordinator(
        tmp_path / "host",
        usage=lambda _: usage[0],
        inodes=lambda _: 100000,
        clock=lambda: now[0],
    )
    c.register(root, maintenance=kinds)
    return c, root, now, usage


def request(c, root, *, operation="build", thread=None, amount=70):
    return c.request(
        root,
        amount,
        operation=operation,
        thread=thread or str(uuid.uuid4()),
        min_free=50,
        max_used_percent=99,
        min_inodes=10,
    )


def test_shared_filesystem_admission_cannot_overcommit_across_repositories(tmp_path):
    c, root, _, _ = fixture(tmp_path)
    other = tmp_path / "other"
    other.mkdir()
    c.register(other, maintenance=())
    requests = []
    errors = []

    def enqueue(i):
        try:
            requests.append(request(c, other if i % 2 else root, operation=str(i)))
        except BaseException as error:
            errors.append(error)

    threads = [threading.Thread(target=enqueue, args=(i,)) for i in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=10)
    assert not errors and len(requests) == 8
    with c.leadership():
        c.tick(recovery_margin=0)
        rows = c.requests(root) + c.requests(other)
        assert sum(r["amount"] for r in rows if r["state"] == "granted") == 140
        assert sum(r["state"] == "waiting" for r in rows) == 6
        with pytest.raises(BlockingIOError):
            with disk.Coordinator(c.root).leadership():
                pytest.fail("second cleanup owner")


def test_chat_wait_survives_tool_exit_and_retries_reuse_only_current_cycle(tmp_path):
    c, root, _, _ = fixture(tmp_path)
    thread = str(uuid.uuid4())
    code = """from scripts.disk_coordinator import Coordinator
import sys
c=Coordinator(sys.argv[1]); print(c.request(sys.argv[2],70,operation='build',thread=sys.argv[3],min_free=50,max_used_percent=99,min_inodes=10)['id'])"""
    child = subprocess.run(
        [sys.executable, "-c", code, str(c.root), str(root), thread],
        capture_output=True,
        text=True,
        check=True,
    )
    first = child.stdout.strip()
    with c.leadership():
        # The exited tool's ticket stays waiting; it is never granted to a dead pid.
        c.tick(recovery_margin=0)
        assert c.get(first)["state"] == "waiting"
        retried = request(c, root, thread=thread)
        assert retried["id"] == first
        c.tick(recovery_margin=0)
        assert c.get(first)["state"] == "granted"
        retried = c.get(first)
        claim = c.claim(first, retried["grant_id"])
        assert claim["state"] == "claimed"
        c.release(first)
        assert request(c, root, thread=thread)["id"] != first


def test_zero_progress_cleanup_is_coalesced_and_backs_off(tmp_path):
    c, root, now, _ = fixture(tmp_path, free=100, used=900, kinds=("managed",))
    for i in range(5):
        request(c, root, operation=str(i))
    calls = []
    with c.leadership():
        for _ in range(5):
            c.tick(
                cleaner=lambda *args: (
                    calls.append(args) or {"reclaimed_estimate_bytes": 0}
                ),
                recovery_margin=0,
            )
        assert calls == [(str(root), "managed")]
        assert all(
            r["state"] == "waiting" and "additional bytes" in r["reason"]
            for r in c.requests(root)
        )
        c.enqueue_maintenance(root, "managed")
        c.tick(cleaner=lambda *args: calls.append(args))
        assert len(calls) == 1
        now[0] += disk.CLEANUP_BACKOFF + 1
        c.tick(cleaner=lambda *args: calls.append(args), recovery_margin=0)
        assert len(calls) == 2  # pressure and cron request share one pass


def test_old_workspace_ceiling_does_not_freeze_ci_and_keeps_its_peak(tmp_path):
    c, root, now, usage = fixture(tmp_path)
    oldest = c.request(root, 70, operation="workspace", thread=str(uuid.uuid4()),
                       min_free=50, max_used_percent=85, min_inodes=10)
    now[0] += 61
    ci = request(c, root, operation="ci-source", amount=10)
    large = request(c, root, operation="large", amount=140)
    with c.leadership():
        c.tick(recovery_margin=0)
        assert c.get(oldest["id"])["state"] == "waiting"
        assert "ceiling=85" in c.get(oldest["id"])["reason"]
        assert "21 additional bytes" in c.get(oldest["id"])["reason"]
        assert c.get(ci["id"])["state"] == "granted"
        assert c.get(large["id"])["state"] == "waiting"
        # The older workspace gets first use of capacity recovered by cleanup.
        usage[0] = Usage(1000, 750, 250)
        c.tick(recovery_margin=0)
        assert c.get(oldest["id"])["state"] == "granted"


def test_paused_grant_does_not_reclaim_capacity_until_retry_or_backoff(tmp_path):
    c, root, now, _ = fixture(tmp_path)
    first = request(c, root)
    with c.leadership():
        c.tick(recovery_margin=0)
        c.defer(first["id"])
        next_row = request(c, root, operation="other", amount=140)
        c.tick(recovery_margin=0)
        assert c.get(first["id"])["state"] == "waiting"
        assert c.get(next_row["id"])["state"] == "granted"
        granted = c.get(next_row["id"])
        c.claim(next_row["id"], granted["grant_id"])
        c.release(next_row["id"])
        # A real owner retry reactivates its durable ticket immediately.
        assert request(c, root, thread=first["thread"])["id"] == first["id"]
        c.tick(recovery_margin=0)
        assert c.get(first["id"])["state"] == "granted"
        c.defer(first["id"])
        now[0] += disk.GRANT_SECONDS + 1
        c.tick(recovery_margin=0)
        assert c.get(first["id"])["state"] == "granted"


def test_paused_waiter_does_not_earmark_capacity_for_other_work(tmp_path):
    c, root, now, _ = fixture(tmp_path)
    first = request(c, root, amount=140)
    now[0] += 61
    c.defer(first["id"])
    other = request(c, root, operation="ready", amount=70)
    with c.leadership():
        c.tick(recovery_margin=0)
        assert c.get(first["id"])["state"] == "waiting"
        assert c.get(other["id"])["state"] == "granted"


def test_cleanup_remeasures_before_resuming_and_keeps_recovery_margin(tmp_path):
    c, root, now, usage = fixture(tmp_path, free=100, used=900, kinds=("managed",))
    row = request(c, root)

    def clean(*_):
        usage[0] = Usage(1000, 790, 210)
        return {"reclaimed_estimate_bytes": 110}

    with c.leadership():
        c.tick(cleaner=clean, recovery_margin=80)
        assert c.get(row["id"])["state"] == "waiting"
        c.tick(cleaner=clean, recovery_margin=100)
        assert c.get(row["id"])["state"] == "waiting"  # 210-70 < 50+100
        usage[0] = Usage(1000, 750, 250)
        c.tick(cleaner=clean, recovery_margin=100)
        assert c.get(row["id"])["state"] == "granted"


def test_expiry_and_actual_materialization_do_not_double_book(tmp_path):
    c, root, now, usage = fixture(tmp_path)
    row = request(c, root)
    with c.leadership():
        c.tick(recovery_margin=0)
        grant = c.get(row["id"])["grant_id"]
        c.acknowledge(row["id"], grant)
        assert c.get(row["id"])["outstanding"] == 70
        now[0] += disk.GRANT_SECONDS + 1
        assert not c.valid_grant(row["id"], grant)
        c.tick(recovery_margin=0)
        row = c.get(row["id"])
        assert row["grant_id"] != grant
        c.claim(row["id"], row["grant_id"])
        usage[0] = Usage(1000, 850, 150)
        c.materialized(row["id"], 50)
        assert c.get(row["id"])["outstanding"] == 20
        second = request(c, root, operation="second")
        c.tick(recovery_margin=0)
        assert c.get(second["id"])["state"] == "granted"  # 150-20-70 >= 50
        with pytest.raises(RuntimeError, match="peak"):
            c.materialized(row["id"], 71)


def test_capacity_loss_before_claim_returns_to_waiting(tmp_path):
    c, root, _, usage = fixture(tmp_path)
    row = request(c, root)
    with c.leadership():
        c.tick(recovery_margin=0)
        granted = c.get(row["id"])
        usage[0] = Usage(1000, 980, 20)
        assert c.claim(row["id"], granted["grant_id"]) is None
        assert c.get(row["id"])["state"] == "waiting"


def test_once_inferred_task_is_bound_and_cannot_transfer_to_another_task(tmp_path):
    c, root, _, _ = fixture(tmp_path)
    thread = str(uuid.uuid4())
    row = request(c, root, thread=thread)
    assert c.bind_task(row["id"], thread, "original-task")
    assert not c.bind_task(row["id"], thread, "replacement-task")
    assert not c.bind_task(row["id"], str(uuid.uuid4()), "original-task")
    retried = request(c, root, thread=thread)
    assert retried["id"] == row["id"] and retried["task_id"] == "original-task"
    with pytest.raises(ValueError, match="different capacity"):
        c.request(
            root,
            70,
            operation="build",
            thread=thread,
            task_id="replacement-task",
            min_free=50,
            max_used_percent=99,
            min_inodes=10,
        )


def test_zombie_allocation_owner_releases_only_after_its_group_is_inert(
    tmp_path, monkeypatch
):
    c, root, _, _ = fixture(tmp_path)
    row = request(c, root)
    with c.leadership():
        c.tick(recovery_margin=0)
        row = c.get(row["id"])
        c.claim(row["id"], row["grant_id"])
        from scripts import disk_coordinator_state as state

        monkeypatch.setattr(state, "allocation_exited", lambda _: True)
        with c.db(write=True) as db:
            c._reconcile(db)
        assert c.get(row["id"])["state"] == "complete"


def test_failed_git_identity_resolution_cannot_create_an_independent_budget(
    tmp_path, monkeypatch
):
    root = tmp_path / "linked"
    root.mkdir()
    (root / ".git").write_text("gitdir: unavailable")
    from scripts import disk_coordinator_state as state

    monkeypatch.setattr(
        state.subprocess, "run", lambda *a, **k: type("Result", (), {"returncode": 1})()
    )
    with pytest.raises(RuntimeError, match="identity"):
        state.configured(root)


def test_dead_anonymous_group_leader_does_not_release_live_descendants(
    tmp_path, monkeypatch
):
    c, root, _, _ = fixture(tmp_path)
    row = c.request(
        root,
        70,
        operation="anonymous-owned-group",
        min_free=50,
        max_used_percent=99,
        min_inodes=10,
    )
    with c.leadership():
        c.tick(recovery_margin=0)
        row = c.get(row["id"])
        c.claim(row["id"], row["grant_id"])
        with c.db(write=True) as db:
            db.execute("UPDATE requests SET owner_group=123 WHERE id=?", (row["id"],))
        from scripts import disk_coordinator_state as state

        monkeypatch.setattr(state, "group_alive", lambda _: True)
        monkeypatch.setattr(budget, "_owner_is_dead", lambda _: True)
        with c.db(write=True) as db:
            c._reconcile(db)
        assert c.get(row["id"])["state"] == "claimed"
        assert c.get(row["id"])["outstanding"] == 70


def test_unknown_live_owner_keeps_claim_but_dead_owner_releases_only_commitment(
    tmp_path, monkeypatch
):
    c, root, _, _ = fixture(tmp_path)
    row = request(c, root)
    protected = root / "recovery.patch"
    protected.write_text("unfinished source")
    with c.leadership():
        c.tick(recovery_margin=0)
        row = c.get(row["id"])
        c.claim(row["id"], row["grant_id"])
        actual = budget._start_time
        monkeypatch.setattr(
            budget, "_start_time", lambda pid: "" if pid == os.getpid() else actual(pid)
        )
        # Direct reconciliation isolates unknown owner handling from leadership identity.
        with c.db(write=True) as db:
            c._reconcile(db)
        assert c.get(row["id"])["state"] == "claimed"
        monkeypatch.setattr(budget, "_owner_is_dead", lambda _: True)
        with c.db(write=True) as db:
            c._reconcile(db)
        assert c.get(row["id"])["state"] == "complete"
        assert protected.read_text() == "unfinished source"


def test_unavailable_service_fails_closed_and_preserves_wait(tmp_path, monkeypatch):
    c, root, _, _ = fixture(tmp_path)
    ticks = iter([0, 10])
    monkeypatch.setattr(budget.time, "monotonic", lambda: next(ticks))
    with pytest.raises(disk.DiskWait):
        with budget.reserve(
            root,
            70,
            operation="build",
            thread=str(uuid.uuid4()),
            min_free=50,
            max_used_percent=99,
        ):
            pytest.fail("unavailable service admitted work")
    assert c.requests(root)[0]["state"] == "waiting"


def test_manual_cleanup_queues_instead_of_deleting_after_cutover(tmp_path):
    c, root, _, _ = fixture(tmp_path, kinds=("managed",))
    report = budget.cleanup(root, manifest={"dry_run": True, "root": str(root)})
    assert report["queued"] and report["removed"] == []
    with c.db() as db:
        assert db.execute("SELECT state FROM maintenance").fetchone()[0] == "waiting"


def test_owner_fence_cannot_be_forged_with_an_unrelated_descriptor(
    tmp_path, monkeypatch
):
    c, _, _, _ = fixture(tmp_path)
    with c.leadership():
        unrelated = tmp_path / "unrelated"
        unrelated.write_text("")
        with unrelated.open() as f:
            monkeypatch.setenv("OPENMATES_DISK_OWNER_PID", str(os.getpid()))
            monkeypatch.setenv("OPENMATES_DISK_OWNER_FD", str(f.fileno()))
            assert not disk.owner_check(c)
        monkeypatch.setenv("OPENMATES_DISK_OWNER_FD", str(c._leader.fileno()))
        assert disk.owner_check(c)


def test_disable_preserves_waits_and_refuses_live_grants(tmp_path):
    c, root, _, _ = fixture(tmp_path)
    row = request(c, root)
    with c.leadership():
        c.tick(recovery_margin=0)
        with pytest.raises(RuntimeError, match="outstanding"):
            c.disable(root)
        c.defer(row["id"])
        c.disable(root)
        assert disk.configured(root) is None
        assert c.get(row["id"])["state"] == "waiting"


def test_background_cleanup_does_not_block_admission_and_coalesces_inflight(tmp_path):
    c, root, now, usage = fixture(tmp_path, free=20, used=980, kinds=('managed',))
    started = threading.Event()
    finish = threading.Event()
    calls = []
    def cleaner(repository, kind):
        calls.append((repository, kind))
        started.set()
        assert finish.wait(5)
        return {'deleted': []}
    with c.leadership(), c.background_cleanup() as dispatch:
        c.enqueue_maintenance(root, 'managed')
        c.tick(cleaner=cleaner, cleanup_dispatch=dispatch, recovery_margin=0)
        assert started.wait(2)
        try:
            c.enqueue_maintenance(root, 'managed')
            now[0] += disk.CLEANUP_BACKOFF + 1
            allocation = request(c, root)
            usage[0] = Usage(1000, 500, 500)
            c.tick(cleaner=cleaner, cleanup_dispatch=dispatch, recovery_margin=0)
            with c.db() as db:
                assert db.execute("SELECT state FROM requests WHERE id=?", (allocation['id'],)).fetchone()[0] == 'granted'
            assert len(calls) == 1
            with c.db() as db:
                assert db.execute("SELECT COUNT(*) FROM events WHERE kind='cleanup'").fetchone()[0] == 0
        finally:
            finish.set()
    with c.db() as db:
        assert db.execute("SELECT state FROM maintenance").fetchone()[0] == 'complete'
        assert db.execute("SELECT COUNT(*) FROM events WHERE kind='cleanup'").fetchone()[0] == 1


def test_background_cleanup_worker_failure_is_recorded_and_retried_after_backoff(tmp_path):
    c, root, now, _ = fixture(tmp_path, kinds=('managed',))
    def broken(*_):
        raise ValueError('bounded worker failure')
    with c.leadership():
        c.enqueue_maintenance(root, 'managed')
        with c.background_cleanup() as dispatch:
            c.tick(cleaner=broken, cleanup_dispatch=dispatch)
        with c.db() as db:
            row = db.execute("SELECT state,reason FROM maintenance").fetchone()
            assert row['state'] == 'waiting' and 'bounded worker failure' in row['reason']
        calls = []
        c.tick(cleaner=lambda *args: calls.append(args))
        assert calls == []
        now[0] += disk.CLEANUP_BACKOFF + 1
        c.tick(cleaner=lambda *args: calls.append(args))
        assert len(calls) == 1


def test_docker_recovers_space_while_worktree_inventory_is_busy(tmp_path):
    c, root, _, _ = fixture(tmp_path, kinds=("worktrees", "docker"))
    worktrees_started = threading.Event()
    release_worktrees = threading.Event()
    docker_started = threading.Event()

    def cleaner(_repository, kind):
        if kind == "worktrees":
            worktrees_started.set()
            assert release_worktrees.wait(5)
        else:
            docker_started.set()
        return {}

    with c.leadership(), c.background_cleanup() as dispatch:
        dispatch(str(root), "worktrees", cleaner)
        try:
            assert worktrees_started.wait(2)
            dispatch(str(root), "docker", cleaner)
            assert docker_started.wait(2)
        finally:
            release_worktrees.set()


def test_proactive_cleanup_runs_all_kinds_on_cadence_without_waiting_requests(tmp_path, monkeypatch):
    monkeypatch.setattr(budget, "CLEANUP_TARGET_FREE", 100)  # fixture bytes stay above the emergency target
    c, root, now, usage = fixture(tmp_path, free=500, used=500, kinds=('managed', 'host'))
    calls = []
    def cleaner(repository, kind):
        calls.append(kind)
        return {'deleted': []}
    with c.leadership():
        c.tick(cleaner=cleaner, recovery_margin=0)
        assert calls == []  # non-proactive ticks still only react to waiting work
        c.tick(cleaner=cleaner, recovery_margin=0, proactive=True)
        assert sorted(calls) == ['host', 'managed']
        now[0] += disk.PROACTIVE_PRESSURE_INTERVAL + 1
        c.tick(cleaner=cleaner, recovery_margin=0, proactive=True)
        assert len(calls) == 2  # below the pressure threshold the long cadence applies
        usage[0] = Usage(1000, 850, 150)
        c.tick(cleaner=cleaner, recovery_margin=0, proactive=True)
        assert len(calls) == 4  # high usage shortens the cadence
        c.tick(cleaner=cleaner, recovery_margin=0, proactive=True)
        assert len(calls) == 4
    with c.db() as db:
        assert {row[0] for row in db.execute("SELECT state FROM maintenance")} == {'complete'}


def test_host_cleanup_kind_is_registered():
    assert 'host' in disk.KINDS


def _committed(c):
    with c.db() as db:
        return db.execute(
            "SELECT COALESCE(SUM(outstanding),0) FROM requests WHERE state IN ('granted','claimed')"
        ).fetchone()[0]


def test_dead_owner_with_thread_releases_commitment_and_is_not_regranted(tmp_path):
    c, root, now, _ = fixture(tmp_path)
    row = request(c, root)
    with c.leadership():
        c.tick(recovery_margin=0)
        assert c.get(row["id"])["state"] == "granted"
        assert _committed(c) == 70
        with c.db(write=True) as db:
            db.execute("UPDATE requests SET pid=2147483000 WHERE id=?", (row["id"],))
        c.tick(recovery_margin=0)
        after = c.get(row["id"])
        assert after["state"] == "waiting" and after["grant_id"] == ""
        assert _committed(c) == 0
        now[0] += 10000
        c.tick(recovery_margin=0)
        assert c.get(row["id"])["state"] == "waiting"
        assert _committed(c) == 0


def test_reattached_live_owner_of_released_request_is_granted_again(tmp_path):
    c, root, now, _ = fixture(tmp_path)
    thread = str(uuid.uuid4())
    row = request(c, root, thread=thread)
    with c.leadership():
        c.tick(recovery_margin=0)
        with c.db(write=True) as db:
            db.execute("UPDATE requests SET pid=2147483000 WHERE id=?", (row["id"],))
        c.tick(recovery_margin=0)
        assert c.get(row["id"])["state"] == "waiting"
        again = request(c, root, thread=thread)
        assert again["id"] == row["id"]
        c.tick(recovery_margin=0)
        assert c.get(row["id"])["state"] == "granted"
        assert _committed(c) == 70


def test_dead_owner_without_thread_is_still_cancelled(tmp_path):
    c, root, _, _ = fixture(tmp_path)
    row = c.request(root, 70, operation="build", min_free=50, max_used_percent=99, min_inodes=10)
    with c.leadership():
        c.tick(recovery_margin=0)
        with c.db(write=True) as db:
            db.execute("UPDATE requests SET pid=2147483000 WHERE id=?", (row["id"],))
        c.tick(recovery_margin=0)
        assert c.get(row["id"])["state"] == "cancelled"
        assert _committed(c) == 0


def test_serve_refuses_outside_the_service_unit(tmp_path):
    # Chats ran `serve` in their own shell; that stole the lock from the
    # systemd unit (crash loop for days) and cleanup stopped with the chat.
    env = {k: v for k, v in os.environ.items() if k != disk.FOREGROUND_ENV}
    result = subprocess.run(
        [sys.executable, str(disk.Path(disk.__file__)), "serve",
         "--state-root", str(tmp_path / "host")],
        capture_output=True, text=True, env=env, timeout=30,
    )
    assert result.returncode == 2
    assert disk.SERVICE_UNIT in result.stderr
    assert not (tmp_path / "host" / "leader.json").exists()


def test_leadership_waits_for_a_held_lock_instead_of_failing(tmp_path):
    c, _root, _now, _usage = fixture(tmp_path)
    other = disk.Coordinator(tmp_path / "host")
    stop = threading.Event()
    with c.leadership() as elected:
        assert elected is True
        with pytest.raises(BlockingIOError):
            with other.leadership():
                pass
        outcome = []
        waiter = threading.Thread(target=lambda: outcome.append(
            _enter(other, stop)))
        waiter.start()
        waiter.join(0.5)
        assert waiter.is_alive()  # waits while the lock is held
    waiter.join(10)
    assert outcome == [True]  # takes over once the holder releases
    stop.set()
    other.__dict__.pop("_leader", None)
    # A stop request while waiting returns without leadership.
    with c.leadership():
        with other.leadership(wait_until=lambda: True) as elected:
            assert elected is False


def _enter(coordinator, stop):
    with coordinator.leadership(wait_until=stop.is_set) as elected:
        return elected


def test_worktree_expiry_runs_with_the_24_hour_inactivity_window(tmp_path, monkeypatch):
    c, root, _now, _usage = fixture(tmp_path, kinds=("worktrees",))
    seen = []

    def fake_run(command, **_kwargs):
        seen.append(command)
        payload = ('{"inspected": 0, "deleted": []}' if "expire" in command
                   else '{"deleted": []}')
        return subprocess.CompletedProcess(command, 0, payload, "")

    monkeypatch.setattr(disk.subprocess, "run", fake_run)
    hold = tmp_path / "expiry-preserve-unfinished"
    monkeypatch.setattr(disk, "PRESERVE_UNFINISHED_FLAG", hold)
    with c.leadership():
        report = c._cleanup(str(root), "worktrees")
    expire = next(cmd for cmd in seen if "expire" in cmd)
    assert expire[expire.index("--max-age-hours") + 1] == "24"
    assert "--preserve-unfinished" not in expire
    assert "error" not in report and "reconcile_error" not in report
    # The owner hold: worktrees with unmerged or unsaved work stay in place.
    hold.touch()
    seen.clear()
    with c.leadership():
        c._cleanup(str(root), "worktrees")
    assert "--preserve-unfinished" in next(cmd for cmd in seen if "expire" in cmd)


def test_below_the_cleanup_target_every_kind_runs_on_the_emergency_cadence(tmp_path, monkeypatch):
    """Cleanup acts long before the 10 GiB floor once free space drops under the target (TASK-5181)."""
    monkeypatch.setattr(budget, "CLEANUP_TARGET_FREE", 300)
    monkeypatch.setattr(disk, "PROACTIVE_EMERGENCY_GROWTH", 50)
    c, root, now, usage = fixture(tmp_path, free=500, used=500, kinds=('host', 'docker'))
    calls = []
    def cleaner(repository, kind):
        calls.append(kind)
        return {'deleted': []}
    with c.leadership():
        c.tick(cleaner=cleaner, recovery_margin=0, proactive=True)
        assert len(calls) == 2
        usage[0] = Usage(1000, 500, 200)  # 50 % used, but below the free-space target
        now[0] += 1
        c.tick(cleaner=cleaner, recovery_margin=0, proactive=True)
        assert len(calls) == 4
        now[0] += 1
        c.tick(cleaner=cleaner, recovery_margin=0, proactive=True)
        assert len(calls) == 4
        usage[0] = Usage(1000, 600, 100)  # still filling: free space dropped since the last run
        now[0] += disk.PROACTIVE_EMERGENCY_INTERVAL
        c.tick(cleaner=cleaner, recovery_margin=0, proactive=True)
        assert len(calls) == 6


def test_emergency_cleanup_backs_off_while_the_disk_is_not_filling(tmp_path, monkeypatch):
    """Rescanning every 5 min frees nothing when space is steady; the pressure cadence applies."""
    monkeypatch.setattr(budget, "CLEANUP_TARGET_FREE", 300)
    monkeypatch.setattr(disk, "PROACTIVE_EMERGENCY_GROWTH", 50)
    c, root, now, usage = fixture(tmp_path, free=200, used=800, kinds=('host',))
    calls = []
    def cleaner(repository, kind):
        calls.append(kind)
        return {'deleted': []}
    with c.leadership():
        c.tick(cleaner=cleaner, recovery_margin=0, proactive=True)
        assert len(calls) == 1  # entering emergency runs at once
        now[0] += disk.PROACTIVE_EMERGENCY_INTERVAL
        c.tick(cleaner=cleaner, recovery_margin=0, proactive=True)
        assert len(calls) == 1  # steady free space: no futile rescan
        now[0] += disk.PROACTIVE_PRESSURE_INTERVAL
        c.tick(cleaner=cleaner, recovery_margin=0, proactive=True)
        assert len(calls) == 2  # the pressure cadence still runs it
        usage[0] = Usage(1000, 860, 140)
        now[0] += disk.PROACTIVE_EMERGENCY_INTERVAL
        c.tick(cleaner=cleaner, recovery_margin=0, proactive=True)
        assert len(calls) == 3  # filling again: back on the emergency cadence


def test_a_full_disk_during_a_ledger_write_releases_the_reserve_and_queues_cleanup(tmp_path):
    import sqlite3

    c, root, _now, _usage = fixture(tmp_path, kinds=('host', 'docker'))
    c.state_reserve.parent.mkdir(parents=True, exist_ok=True)
    c.state_reserve.write_bytes(b"\0" * 1024)
    queued = []

    def full():
        raise sqlite3.OperationalError("database or disk is full")

    assert c.survive_full_disk(full, cleanup_dispatch=lambda repo, kind, _fn: queued.append(kind)) is None
    assert not c.state_reserve.exists()
    assert sorted(queued) == ['docker', 'host']

    def corrupt():
        raise sqlite3.OperationalError("no such table: requests")

    with pytest.raises(sqlite3.OperationalError):
        c.survive_full_disk(corrupt)


def test_a_disk_waiter_that_cannot_be_satisfied_triggers_a_cleanup_at_once(tmp_path):
    """Owner, 30 Nov: CI waited behind the 5-minute cleanup backoff while the disk sat at the floor."""
    c, root, now, usage = fixture(tmp_path, free=100, used=900, kinds=('host', 'docker'))
    calls, envs = [], []
    def cleaner(repository, kind):
        calls.append(kind)
        envs.append(c.unsatisfied_waiters(repository))
        return {'deleted': []}
    with c.leadership():
        first = request(c, root, operation="ci-source:one")
        c.tick(cleaner=cleaner, recovery_margin=0)
        assert sorted(calls) == ['docker', 'host']  # first sight of the waiter: cleanup now
        assert all(envs)  # the cleanup children run in emergency mode
        c.tick(cleaner=cleaner, recovery_margin=0)
        assert len(calls) == 2  # the same waiter again: backoff spaces out repeats
        now[0] += 10
        request(c, root, operation="ci-source:two")
        c.tick(cleaner=cleaner, recovery_margin=0)
        assert len(calls) == 4  # a new unsatisfiable waiter does not wait out the backoff
        usage[0] = Usage(1000, 500, 500)
        c.tick(cleaner=cleaner, recovery_margin=0)
        assert c.get(first["id"])["state"] == "granted"
        assert c.unsatisfied_waiters(root) == 0


def test_cleanup_target_keeps_room_for_two_concurrent_ci_sources():
    assert budget.CLEANUP_TARGET_FREE >= budget.MIN_FREE + 2 * budget.CI_SOURCE_PEAK
    assert budget.CI_SOURCE_PEAK >= int(12.1 * 1024**3)


def test_the_service_imports_when_run_as_a_script():
    """The unit runs scripts/disk_coordinator.py directly (fallback imports); 43dfd4e crash-looped it."""
    import subprocess
    import sys
    from pathlib import Path as _Path
    scripts_dir = _Path(disk.__file__).resolve().parent
    result = subprocess.run(
        [sys.executable, "-I", "-c",
         f"import sys; sys.path.insert(0, {str(scripts_dir)!r}); import disk_coordinator as d; "
         "d.PROACTIVE_EMERGENCY_GROWTH"],
        capture_output=True, text=True, cwd=str(scripts_dir),
    )
    assert result.returncode == 0, result.stderr


def test_proactive_cleanup_waits_for_the_night_unless_space_is_really_short(tmp_path, monkeypatch):
    """Owner, 23 Dec: heavy cleanup only at night; by day only below the floor plus one CI source."""
    monkeypatch.setattr(budget, "CLEANUP_TARGET_FREE", 10**12)  # every fixture disk counts as "emergency"
    c, root, now, usage = fixture(tmp_path, free=500, used=500, kinds=('managed', 'host'))
    now[0] = 1_798_045_200.0  # 23 Dec 2026 18:40 Berlin
    assert not disk.maintenance_hours(now[0])
    calls = []
    cleaner = lambda repository, kind: calls.append(kind) or {'deleted': []}  # noqa: E731
    monkeypatch.setattr(disk, "DAY_CLEANUP_FREE", 100)
    with c.leadership():
        c.tick(cleaner=cleaner, recovery_margin=0, proactive=True)
        assert calls == [], "31 GB free by day is no reason for a full cleanup"
        usage[0] = Usage(1000, 950, 50)
        c.tick(cleaner=cleaner, recovery_margin=0, proactive=True)
        assert sorted(calls) == ['host', 'managed'], "a real shortage still cleans by day"
    assert disk.maintenance_hours(1_798_074_000.0)  # 24 Dec 02:40 Berlin
