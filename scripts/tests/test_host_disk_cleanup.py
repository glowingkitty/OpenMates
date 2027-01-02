# contract-test-file: tooling
"""Host scratch cleanup removes only stale, unused, user-owned entries."""

import os
import subprocess
from pathlib import Path
import time

from scripts import host_disk_cleanup as cleanup

DAY = 86400


def _make(path: Path, age_days: float, *, nested_recent: bool = False) -> Path:
    path.mkdir(parents=True)
    (path / "data.bin").write_bytes(b"x" * 4096)
    old = time.time() - age_days * DAY
    for entry in (path / "data.bin", path):
        os.utime(entry, (old, old))
    if nested_recent:
        (path / "fresh.log").write_text("still being written")
        os.utime(path, (old, old))
    return path


def test_removes_only_stale_unused_unprotected_tmp_entries(tmp_path):
    tmp, recovery = tmp_path / "tmp", tmp_path / "recovery"
    stale = _make(tmp / "old-build", 10)
    recent = _make(tmp / "today-build", 0)
    deep_recent = _make(tmp / "old-top-new-inside", 10, nested_recent=True)
    protected = _make(tmp / "claude-1001", 10)
    in_use = _make(tmp / "used-by-process", 10)

    dry = cleanup.run(tmp, recovery, apply=False, in_use=[str(in_use / "data.bin")])
    assert [item["path"] for item in dry["deleted"]] == [str(stale)]
    assert stale.exists()  # dry run reports only

    report = cleanup.run(tmp, recovery, apply=True, in_use=[str(in_use / "data.bin")])
    assert [item["path"] for item in report["deleted"]] == [str(stale)]
    assert report["reclaimed_bytes"] > 0
    assert report["skipped"] == {"recent": 2, "in_use": 1, "permission": 0}
    assert not stale.exists()
    for kept in (recent, deep_recent, protected, in_use):
        assert kept.exists()


def test_recovery_archives_expire_after_their_own_longer_window(tmp_path):
    tmp, recovery = tmp_path / "tmp", tmp_path / "recovery"
    tmp.mkdir()
    archives = recovery / "expired-worktrees"
    archives.mkdir(parents=True)
    old_archive = archives / "agent-old.tar.gz"
    young_archive = archives / "agent-young.tar.gz"
    for archive, age in ((old_archive, cleanup.RECOVERY_MAX_AGE_DAYS + 1), (young_archive, 5)):
        archive.write_bytes(b"archive")
        stamp = time.time() - age * DAY
        os.utime(archive, (stamp, stamp))
    old_copy = _make(recovery / "agent-1234-20260903T105409Z", cleanup.RECOVERY_MAX_AGE_DAYS + 1)

    report = cleanup.run(tmp, recovery, apply=True, in_use=[])
    assert sorted(item["path"] for item in report["deleted"]) == sorted([str(old_archive), str(old_copy)])
    assert young_archive.exists()
    assert archives.is_dir()  # the archive directory itself is never a candidate


def test_sockets_and_symlinks_in_tmp_are_left_alone(tmp_path):
    tmp, recovery = tmp_path / "tmp", tmp_path / "recovery"
    tmp.mkdir()
    target = _make(tmp_path / "elsewhere", 10)
    link = tmp / "link"
    link.symlink_to(target)
    report = cleanup.run(tmp, recovery, apply=True, in_use=[])
    assert report["deleted"] == []
    assert link.is_symlink() and target.exists()


def test_permission_denied_entries_are_skipped_not_failures(tmp_path, monkeypatch):
    tmp, recovery = tmp_path / "tmp", tmp_path / "recovery"
    stale = _make(tmp / "container-owned", 10)

    def denied(_path):
        raise PermissionError("root-owned child")

    monkeypatch.setattr(cleanup.shutil, "rmtree", denied)
    report = cleanup.run(tmp, recovery, apply=True, in_use=[])
    assert report["failures"] == []
    assert report["deleted"] == []
    assert report["skipped"]["permission"] == 1
    assert stale.exists()


def _queue(repository: Path, rows: list[tuple[str, str, str]]) -> None:
    import sqlite3

    path = repository / "logs/ci-coordinator/queue.sqlite3"
    path.parent.mkdir(parents=True)
    with sqlite3.connect(path) as db:
        db.execute("CREATE TABLE jobs (id TEXT, source TEXT, state TEXT, run_id TEXT,"
                   " prepared_run_id TEXT, preparation_id TEXT, preparation_key TEXT,"
                   " candidate_tree TEXT, candidate_base TEXT)")
        db.executemany("INSERT INTO jobs (id,source,state) VALUES (?,?,?)", rows)


def _retention(repository: Path, tmp_path: Path, **kwargs) -> dict:
    return cleanup.run(tmp_path / "tmp", tmp_path / "recovery", apply=True, in_use=[],
                       repository=repository, cache_root=tmp_path / "cache",
                       **{"cargo_paths": [], **kwargs})


def test_translation_retention_protects_runtime_commit_mounts_and_unknown_data(tmp_path, monkeypatch):
    repo = tmp_path / "repo"
    store = tmp_path / ".openmates-runtime/translations"

    def artifact(letter, age):
        path = store / (letter * 40 + "-v3")
        (path / "locales").mkdir(parents=True)
        stamp = time.time() - age * DAY
        for name in ("manifest.json", "docker-compose.translations.json"):
            (path / name).touch()
        for entry in [*path.iterdir(), path]:
            os.utime(entry, (stamp, stamp))
        return path

    expired, current, mounted, recent = [artifact(letter, age) for letter, age in
                                        (("a", 3), ("b", 3), ("c", 3), ("d", 0))]
    unexpected = _make(store / ("e" * 40 + "-v3"), 3)
    monkeypatch.setattr(cleanup, "_translation_references", lambda _runtime: None)
    assert _retention(repo, tmp_path)["deleted"] == []
    monkeypatch.setattr(cleanup, "_translation_references",
                        lambda _runtime: ("b" * 40, [str(mounted / "locales")]))
    report = _retention(repo, tmp_path)
    assert [item["path"] for item in report["deleted"]] == [str(expired)]
    assert all(path.exists() for path in (current, mounted, recent, unexpected))


def test_ci_artifacts_use_three_day_threshold_and_active_job_protection(tmp_path):
    repo = tmp_path / "repo"
    runs, cands = repo / "test-results/ci-runs", repo / "logs/ci-candidates"
    old = _make(runs / "old-run", 4)
    fresh = _make(runs / "fresh-run", 2)
    queued = _make(runs / "queued-run", 30)
    preparing = _make(cands / ("a" * 40), 30)
    done = _make(cands / ("b" * 40), 30)
    _queue(repo, [("queued-run", "x", "queued"), ("job1", "a" * 40, "preparing"),
                  ("job2", "b" * 40, "success"), ("old-run", "y", "success")])

    report = _retention(repo, tmp_path)
    assert {Path(item["path"]) for item in report["deleted"]} == {old, done}
    assert not old.exists() and not done.exists()
    for kept in (fresh, queued, preparing):
        assert kept.exists()


def test_ci_artifacts_kept_when_queue_unreadable_and_dry_run_reports_only(tmp_path):
    repo = tmp_path / "repo"
    old = _make(repo / "test-results/ci-runs/old-run", 10)
    (repo / "logs/ci-coordinator").mkdir(parents=True)
    (repo / "logs/ci-coordinator/queue.sqlite3").write_text("not a database")
    report = _retention(repo, tmp_path)
    assert report["deleted"] == [] and old.exists()

    (repo / "logs/ci-coordinator/queue.sqlite3").unlink()
    dry = cleanup.run(tmp_path / "tmp", tmp_path / "recovery", apply=False, in_use=[],
                      repository=repo, cache_root=tmp_path / "cache", cargo_paths=[])
    assert [item["category"] for item in dry["deleted"]] == ["ci_run"]
    assert dry["reclaimed_bytes"] > 0 and old.exists()


def test_rust_dirs_need_24h_idle_and_no_running_cargo(tmp_path):
    repo, cache = tmp_path / "repo", tmp_path / "cache"
    idle = _make(repo / ".openmates-agent-worktrees/agent-1111/target", 2)
    recent = _make(repo / ".openmates-agent-worktrees/agent-2222/target", 0.5)
    busy_cwd = _make(repo / ".openmates-agent-worktrees/agent-3333/target", 2)
    busy_env = _make(cache / "openmates-rust-bench", 2)
    idle_cache = _make(cache / "openmates-rust-old", 2)

    report = _retention(repo, tmp_path, cargo_paths=[
        str(busy_cwd.parent / "crates/core"), str(busy_env / "debug")])
    assert {Path(item["path"]) for item in report["deleted"]} == {idle, idle_cache}
    for kept in (recent, busy_cwd, busy_env):
        assert kept.exists()


def test_cache_session_scratch_and_cargo_targets_are_reclaimed_when_idle(tmp_path):
    repo, cache = tmp_path / "repo", tmp_path / "cache"
    old_scratch = _make(cache / "3e82-pkgs", 4)
    fresh_scratch = _make(cache / "a248-demo", 1)
    in_use_scratch = _make(cache / "fe65-cand", 4)
    old_target = _make(cache / "business-pkg-target", 2)
    building_target = _make(cache / "tools-pkg-target", 2)
    shared_tool_cache = _make(cache / "ms-playwright", 30)
    not_session_named = _make(cache / "openmates-caddy", 30)

    report = cleanup.run(tmp_path / "tmp", tmp_path / "recovery", apply=True,
                         in_use=[str(in_use_scratch / "out.log")], repository=repo,
                         cache_root=cache, cargo_paths=[str(building_target / "debug")])
    assert {Path(item["path"]) for item in report["deleted"]} == {old_scratch, old_target}
    assert {item["category"] for item in report["deleted"]} == {"cache_scratch", "rust_cache"}
    for kept in (fresh_scratch, in_use_scratch, building_target, shared_tool_cache,
                 not_session_named):
        assert kept.exists()


def test_packed_checkout_copies_of_e2b_run_go_after_two_hours(tmp_path):
    repo, uploads = tmp_path / "repo", tmp_path / "cache" / "openmates-e2b-run"
    uploads.mkdir(parents=True)
    old = uploads / "agent-1111-aaaa.tar.gz"
    fresh = uploads / "agent-2222-bbbb.tar.gz"
    for path, hours in ((old, 3), (fresh, 1)):
        path.write_bytes(b"x" * 4096)
        stamp = time.time() - hours * 3600
        os.utime(path, (stamp, stamp))

    report = cleanup.run(tmp_path / "tmp", tmp_path / "recovery", apply=True,
                         repository=repo, cache_root=tmp_path / "cache")
    assert [(Path(item["path"]), item["category"]) for item in report["deleted"]] == [
        (old, "e2b_upload")]
    assert fresh.exists() and uploads.is_dir()


def test_old_recordings_of_ai_test_users_go_and_reports_stay(tmp_path):
    runs = tmp_path / ".openmates/ai-test-users"
    old = _make(runs / "20261120-143143/prod/traveller", cleanup.AI_TEST_USER_MEDIA_MAX_AGE_DAYS + 1)
    video = old / "video.webm"
    (old / "data.bin").rename(video)
    report_file = old / "result.json"
    report_file.write_text("{}")
    os.utime(report_file, (1, 1))
    recent = _make(runs / "20261224-143143", 1) / "video.webm"
    (recent.parent / "data.bin").rename(recent)
    outside = _make(runs / "secrets", 90) / "code.png"
    (outside.parent / "data.bin").rename(outside)

    report = cleanup.run(tmp_path / "tmp", tmp_path / "recovery", apply=True,
                         repository=tmp_path / "repo", cache_root=tmp_path / ".cache")
    assert [(Path(item["path"]), item["category"]) for item in report["deleted"]] == [
        (video, "ai_test_user_media")]
    assert report_file.exists() and recent.exists() and outside.exists()


def test_sibling_recovery_archive_folder_follows_recovery_retention(tmp_path):
    recovery = tmp_path / ".openmates-worktree-recovery"
    recovery.mkdir()
    archives = tmp_path / "OpenMates-worktree-recovery-archives"
    old = _make(archives / "orphans-old.tar.zst", 20)
    recent = _make(archives / "orphans-recent.tar.zst", 2)
    report = cleanup.run(tmp_path / "tmp", recovery, apply=True, in_use=[])
    assert [Path(item["path"]) for item in report["deleted"]] == [old]
    assert recent.exists()



def test_ci_cleanup_retains_recent_proof_inside_an_old_run(tmp_path):
    repo = tmp_path / "repo"
    run = _make(repo / "test-results/ci-runs/old-run", 5, nested_recent=True)
    assert _retention(repo, tmp_path)["deleted"] == []
    assert (run / "fresh.log").is_file()



def test_old_runtime_media_expires_but_recent_proof_and_receipts_stay(tmp_path):
    repo = tmp_path / "repo"
    runtime = tmp_path / ".openmates-runtime/product-stack/test-results"
    old = _make(runtime / "old-run", cleanup.PROOF_MEDIA_MAX_AGE_DAYS + 1)
    media = old / "recording.webm"
    (old / "data.bin").rename(media)
    receipt = old / "receipt.json"
    receipt.write_text("{}")
    recent = old / "fresh.png"
    recent.write_bytes(b"recent")
    active = _make(runtime / "active-run", cleanup.PROOF_MEDIA_MAX_AGE_DAYS + 1)
    protected = active / "recording.webm"
    (active / "data.bin").rename(protected)
    _queue(repo, [("active-run", "source", "queued")])

    report = _retention(repo, tmp_path)
    assert [Path(item["path"]) for item in report["deleted"]] == [media]
    assert not media.exists()
    assert all(path.is_file() for path in (receipt, recent, protected))


def test_a_pass_that_leaves_less_than_the_floor_is_reported_as_a_breach(tmp_path):
    """Floor check (TASK-5181): cleanup that cannot get back above 10 GiB must fail, not pass quietly."""
    from scripts import resource_budget

    repository = tmp_path / "repo"
    repository.mkdir()
    breached = cleanup.run(tmp_path / "tmp", tmp_path / "recovery", apply=True, in_use=[],
                           repository=repository, cargo_paths=[], free_bytes=resource_budget.MIN_FREE - 1)
    assert breached["floor_breached"] is True and breached["below_cleanup_target"] is True
    healthy = cleanup.run(tmp_path / "tmp", tmp_path / "recovery", apply=True, in_use=[],
                          repository=repository, cargo_paths=[],
                          free_bytes=resource_budget.CLEANUP_TARGET_FREE)
    assert healthy["floor_breached"] is False and healthy["below_cleanup_target"] is False


def test_applied_pass_below_the_floor_exits_nonzero(tmp_path, monkeypatch):
    from scripts import resource_budget

    monkeypatch.setattr(cleanup, "_coordinated", lambda repository: True)
    monkeypatch.setattr(cleanup, "run", lambda *a, **k: {"floor_breached": True})
    assert cleanup.main(["--apply", "--repository", str(Path(__file__).resolve().parents[2]),
                         "--tmp-root", str(tmp_path)]) == cleanup.FLOOR_BREACH_EXIT
    monkeypatch.setattr(cleanup, "run", lambda *a, **k: {"floor_breached": False,
                                                         "free_after": resource_budget.CLEANUP_TARGET_FREE})
    assert cleanup.main(["--apply", "--repository", str(Path(__file__).resolve().parents[2]),
                         "--tmp-root", str(tmp_path)]) == 0


# contract-test: tooling
def test_root_owned_leftovers_go_through_the_container_helper(tmp_path, monkeypatch):
    """Chosen candidates under the recovery root that this user cannot remove are removed as root (TASK-790)."""
    from scripts import host_disk_root_leftovers as leftovers

    tmp, recovery = tmp_path / "tmp", tmp_path / "recovery"
    tmp.mkdir()
    stale = _make(recovery / "old-worktree", 30)
    calls = []

    def denied(_path):
        raise PermissionError("root-owned child")

    def fake_run(command, **_kwargs):
        calls.append(command)
        if command[:3] == ["docker", "image", "inspect"] or command[1:3] == ["image", "inspect"]:
            return subprocess.CompletedProcess(command, 0, "sha256:x", "")
        target = Path(command[command.index("-v") + 1].split(":")[0]) / command[-1].split("/target/")[1]
        real_rmtree(target)
        return subprocess.CompletedProcess(command, 0, "", "")

    real_rmtree = cleanup.shutil.rmtree
    monkeypatch.setattr(cleanup.shutil, "rmtree", denied)
    monkeypatch.setattr(leftovers.subprocess, "run", fake_run)
    monkeypatch.setattr(leftovers.shutil, "which", lambda _name: "/usr/bin/docker")
    report = cleanup.run(tmp, recovery, apply=True, in_use=[])
    assert not stale.exists()
    assert report["skipped"]["permission"] == 0
    assert [entry["as"] for entry in report["deleted"]] == ["root"]
    removal = calls[-1]
    assert "--network" in removal and "none" in removal and f"{recovery}:/target" in removal


# contract-test: tooling
def test_root_helper_refuses_paths_outside_its_roots_or_through_symlinks(tmp_path):
    from scripts import host_disk_root_leftovers as leftovers

    root = tmp_path / "root"
    (root / "inside").mkdir(parents=True)
    (tmp_path / "elsewhere").mkdir()
    (root / "link").symlink_to(tmp_path / "elsewhere")
    assert leftovers.allowed(root / "inside", [root])
    assert not leftovers.allowed(root, [root])
    assert not leftovers.allowed(tmp_path / "elsewhere", [root])
    assert not leftovers.allowed(root / "link", [root])
    assert not leftovers.allowed(root / "inside" / ".." / ".." / "elsewhere", [root])
    assert not leftovers.allowed(Path("relative/inside"), [root])
