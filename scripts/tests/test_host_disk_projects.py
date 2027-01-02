"""Tests for scripts/host_disk_projects.py using synthetic repositories in tmp dirs."""

# contract-test-file: tooling

import os
import subprocess
import sys
import tarfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import host_disk_projects as hdp  # noqa: E402

OLD = time.time() - 72 * 3600
ENV = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.org",
       "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.org"}


def git(cwd, *args):
    return subprocess.run(["git", "-C", str(cwd), *args], check=True, capture_output=True, text=True, env=ENV).stdout


def age(path, when=OLD):
    for root, dirs, files in os.walk(path):
        if ".git" in Path(root).parts:
            continue
        for name in dirs + files:
            if name != ".git":
                os.utime(os.path.join(root, name), (when, when), follow_symlinks=False)
    os.utime(path, (when, when))


def make_repo(tmp_path):
    projects = tmp_path / "projects"
    remote = tmp_path / "remote.git"
    subprocess.run(["git", "init", "-q", "--bare", str(remote)], check=True)
    repo = projects / "sibling"
    repo.mkdir(parents=True)
    git(repo, "init", "-q", "-b", "main")
    (repo / ".gitignore").write_text("dist/\nnode_modules/\n")
    (repo / "tracked" / "dist").mkdir(parents=True)
    (repo / "tracked" / "dist" / "keep.js").write_text("x")
    (repo / "a.txt").write_text("a")
    git(repo, "add", "-A", "-f")
    git(repo, "commit", "-q", "-m", "init")
    git(repo, "remote", "add", "origin", str(remote))
    git(repo, "push", "-q", "origin", "main")
    git(repo, "fetch", "-q")
    return projects, repo


def add_wt(repo, name):
    path = repo.parent / f"sibling-{name}"
    git(repo, "worktree", "add", "-q", "-b", name, str(path))
    return path


def run(projects, tmp_path, **kw):
    kw.setdefault("in_use", [])
    kw.setdefault("processes", [])
    return hdp.run(projects=projects, recovery=tmp_path / "recovery", emergency=False, **kw)


def test_saved_worktree_removed_dirty_snapshotted_active_kept(tmp_path):
    projects, repo = make_repo(tmp_path)
    saved, dirty, active = add_wt(repo, "saved"), add_wt(repo, "dirty"), add_wt(repo, "active")
    git(repo, "push", "-q", "origin", "saved")
    git(repo, "fetch", "-q")
    (dirty / "new.txt").write_text("unsaved work")
    for p in (saved, dirty):
        age(p)
    report = run(projects, tmp_path, apply=True)
    assert not saved.exists() and not dirty.exists() and active.exists() and repo.exists()
    actions = {Path(e["path"]).name: e for e in report["projects"]["sibling"]["tier2"]}
    assert actions["sibling-saved"]["action"] == "remove"
    entry = actions["sibling-dirty"]
    assert entry["action"] == "snapshot_remove"
    assert git(repo, "show", f"{entry['ref']}:new.txt") == "unsaved work"
    with tarfile.open(entry["archive"]) as tar:
        assert {"snapshot.tar", "changes.patch"} <= set(tar.getnames())
    assert report["counts"]["worktrees_removed"] == 1 and report["counts"]["worktrees_snapshotted"] == 1


def test_dry_run_changes_nothing(tmp_path):
    projects, repo = make_repo(tmp_path)
    wt = add_wt(repo, "idle")
    age(wt)
    report = run(projects, tmp_path, apply=False)
    assert wt.exists()
    assert len(report["projects"]["sibling"]["tier2"]) == 1


def test_in_use_worktree_kept(tmp_path):
    projects, repo = make_repo(tmp_path)
    wt = add_wt(repo, "busy")
    age(wt)
    run(projects, tmp_path, apply=True, in_use=[(4242, str(wt / "sub"))])
    assert wt.exists()


def test_ignored_dist_removed_tracked_dist_kept(tmp_path):
    projects, repo = make_repo(tmp_path)
    (repo / "dist").mkdir()
    (repo / "dist" / "out.js").write_text("y" * 100)
    (repo / "node_modules").mkdir()
    (repo / "node_modules" / "m.js").write_text("z" * 100)
    age(repo)
    report = run(projects, tmp_path, apply=True, budgets={"sibling": 0})
    assert not (repo / "dist").exists() and not (repo / "node_modules").exists()
    assert (repo / "tracked" / "dist" / "keep.js").exists()
    assert report["projects"]["sibling"]["tier1_bytes"] > 0


def test_budget_lru_order_stops_when_met(tmp_path):
    projects, repo = make_repo(tmp_path)
    for name, when in (("old", OLD - 1000), ("new", OLD)):
        d = repo / name / "node_modules"
        d.mkdir(parents=True)
        (d / "f").write_text("q" * 50000)
    age(repo, OLD)  # the whole checkout is idle; only the node_modules ages differ
    for name, when in (("old", OLD - 1000), ("new", OLD)):
        os.utime(repo / name / "node_modules", (when, when))
    total = hdp.dir_size(repo)
    report = run(projects, tmp_path, apply=False, budgets={"sibling": total - 40000})
    deleted = [Path(e["path"]) for e in report["projects"]["sibling"]["tier1"]]
    assert deleted == [repo / "old" / "node_modules"]


def test_dev_server_orphan_detection(tmp_path):
    projects, repo = make_repo(tmp_path)
    wt = add_wt(repo, "srv")
    age(wt)
    base = {"comm": "node", "cwd": str(wt), "age": 3 * 3600, "ppid": 1}
    procs = [
        {**base, "pid": 100, "pgid": 100, "cmdline": "node /x/node_modules/.bin/vite"},
        {**base, "pid": 200, "pgid": 200, "ppid": 150, "cmdline": "node vite"},
        {**base, "pid": 150, "pgid": 150, "comm": "claude", "cmdline": "claude"},
        {**base, "pid": 300, "pgid": 300, "age": 60, "cmdline": "node vite"},
        {**base, "pid": 400, "pgid": 400, "cwd": str(repo), "cmdline": "node vite"},
    ]
    killed = []
    report = run(projects, tmp_path, apply=True, processes=procs, kill=lambda pg, sig: killed.append(pg),
                 in_use=[(100, str(wt))])
    assert killed == [100]
    assert [s["pid"] for s in report["dev_servers"]] == [100]
    # the stopped server no longer keeps its worktree busy
    assert not wt.exists()


def test_tool_owned_and_outside_worktrees_are_never_touched(tmp_path):
    """sessions.py and Codex workspaces, and checkouts outside ~/projects, belong to their tools."""
    projects, repo = make_repo(tmp_path)
    owned = []
    for path in (projects / ".openmates-agent-worktrees" / "agent-1", projects / ".codex-worktrees" / "c-1",
                 tmp_path / "state" / "staging" / "s-1"):
        path.parent.mkdir(parents=True, exist_ok=True)
        git(repo, "worktree", "add", "-q", "-b", path.name, str(path))
        age(path)
        owned.append(path)
    side = add_wt(repo, "side")
    age(side)
    report = run(projects, tmp_path, apply=True)
    assert all(path.exists() for path in owned)
    assert not side.exists()
    # The side checkout has a .git file: it is listed once, through its main repository.
    assert list(report["projects"]) == ["sibling"]


def test_project_policy_keeps_newest_state_worktrees_and_honors_never_touch(tmp_path):
    """<repo>/.disk-policy.json: keep-newest worktrees outside ~/projects, aged state files, never_touch."""
    import json

    projects, repo = make_repo(tmp_path)
    state = tmp_path / "state" / "tool"
    state.mkdir(parents=True)
    releases = []
    for index in range(4):
        path = state / f"release-{index}"
        git(repo, "worktree", "add", "-q", "--detach", str(path), "HEAD")
        age(path, OLD + index * 3600)  # release-3 is the newest
        releases.append(path)
    (state / "build-old.log").write_text("x")
    os.utime(state / "build-old.log", (OLD, OLD))
    (state / "backup-before-1.sql.gz").write_text("keep")
    os.utime(state / "backup-before-1.sql.gz", (OLD, OLD))
    (repo / ".disk-policy.json").write_text(json.dumps({
        "state_worktrees": [{"glob": str(state / "release-*"), "keep_newest": 2}],
        "state_files": [{"glob": str(state / "*"), "max_age_days": 1}],
        "never_touch": ["backup-before-*"]}))
    run(projects, tmp_path, apply=True)
    assert [path.exists() for path in releases] == [False, False, True, True]
    assert not (state / "build-old.log").exists()
    assert (state / "backup-before-1.sql.gz").exists()


def test_within_accepts_path_objects():
    # worktree_expiry_policy.waiting_checkouts returns Path objects; mixing them with
    # /proc cwd strings crashed every host cleanup run (TASK-3137).
    root = Path("/srv/projects/sibling")
    assert hdp._within(Path("/srv/projects/sibling/sub"), root)
    assert hdp._within("/srv/projects/sibling", root)
    assert not hdp._within(Path("/srv/projects/siblingx"), root)


def test_run_survives_waiting_checkouts_as_paths(tmp_path, monkeypatch):
    projects = tmp_path / "projects"
    (projects / "OpenMates").mkdir(parents=True)
    monkeypatch.setattr(hdp.worktree_expiry_policy, "waiting_checkouts",
                        lambda root: {projects / "OpenMates" / "waiting"})
    report = hdp.run(apply=False, projects=projects, in_use=[], processes=[], free_bytes=10**12)
    assert report["apply"] is False


def test_aged_state_folder_holding_a_never_touch_entry_stays_whole(tmp_path):
    """An old scratch folder that contains a rollback copy is kept (TASK-790)."""
    import json

    projects, repo = make_repo(tmp_path)
    scratch = tmp_path / "scratch"
    keep = scratch / "one-prompt" / "previous-release-202612041356"
    keep.mkdir(parents=True)
    (keep / "app.bin").write_text("rollback")
    gone = scratch / "old-proof"
    gone.mkdir()
    (gone / "frame.png").write_text("x")
    for path in (keep / "app.bin", keep, scratch / "one-prompt", gone / "frame.png", gone):
        os.utime(path, (OLD, OLD))
    (repo / ".disk-policy.json").write_text(json.dumps({
        "state_files": [{"glob": str(scratch / "*"), "max_age_days": 1}],
        "never_touch": ["previous-release-*"]}))
    run(projects, tmp_path, apply=True)
    assert (keep / "app.bin").exists()
    assert not gone.exists()
