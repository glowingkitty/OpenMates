"""e2b-run: one command that runs a build or test of any checkout in E2B (scripts/e2b_run.py)."""

# contract-test-file: tooling

from __future__ import annotations

import os
import subprocess
import sys
import tarfile
import io
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import e2b_run  # noqa: E402 - path set up above


def _repo(tmp_path: Path) -> Path:
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    (tmp_path / "package.json").write_text("{}")
    (tmp_path / "pnpm-lock.yaml").write_text("")
    (tmp_path / "web").mkdir()
    (tmp_path / "web" / "package.json").write_text("{}")
    (tmp_path / "notes.txt").write_text("uncommitted work is included")
    (tmp_path / ".gitignore").write_text("node_modules/\n")
    (tmp_path / "node_modules").mkdir()
    (tmp_path / "node_modules" / "x.js").write_text("")
    return tmp_path


def test_source_files_include_uncommitted_and_skip_ignored(tmp_path):
    root = _repo(tmp_path)
    files, skipped = e2b_run.source_files(root)
    assert "notes.txt" in files
    assert "web/package.json" in files
    assert not any(name.startswith("node_modules/") for name in files)
    assert skipped == []


def test_pack_holds_the_listed_files(tmp_path):
    root = _repo(tmp_path)
    data = e2b_run.pack(root, ["notes.txt"])
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        assert archive.getnames() == ["notes.txt"]


def test_shell_command_keeps_one_string_and_quotes_words():
    assert e2b_run.shell_command(["npm test && echo ok"]) == "npm test && echo ok"
    assert e2b_run.shell_command(["pytest", "-k", "a b"]) == "pytest -k 'a b'"


def test_js_install_runs_at_the_lockfile_root_for_node_commands(tmp_path):
    root = _repo(tmp_path)
    dirs = e2b_run.install_dirs(root, Path("web"), "pnpm test")
    assert dirs and dirs[0][0] == "." and "pnpm" in dirs[0][1]
    assert e2b_run.install_dirs(root, Path("web"), "make lint") == []
    assert e2b_run.install_dirs(root, Path("."), "pnpm install") == []


def test_openmates_plain_commands_hand_over_to_heavy_slot(tmp_path):
    (tmp_path / "scripts").mkdir()
    for name in ("heavy_slot.py", "heavy_remote.py"):
        (tmp_path / "scripts" / name).write_text("")
    assert e2b_run.heavy_slot_words(tmp_path, ["cargo test -p x"]) == ["cargo", "test", "-p", "x"]
    assert e2b_run.heavy_slot_words(tmp_path, ["pytest", "-q"]) == ["pytest", "-q"]
    assert e2b_run.heavy_slot_words(tmp_path, ["make lint && make test"]) == []


def test_other_repositories_take_the_generic_path(tmp_path):
    assert e2b_run.heavy_slot_words(tmp_path, ["npm test"]) == []


# contract-test: tooling
def test_upload_is_cached_head_archive_plus_changed_files(tmp_path, monkeypatch):
    """Base + overlay - deletions rebuilds the checkout exactly; the base is packed once per commit (TASK-790)."""
    monkeypatch.setattr(e2b_run, "BASE_CACHE", tmp_path / "cache")
    root = tmp_path / "repo"
    root.mkdir()
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    for name, text in {"keep.txt": "same", "edit.txt": "old", "gone.txt": "x", "skip.txt": "s"}.items():
        (root / name).write_text(text)
    (root / ".gitattributes").write_text("skip.txt export-ignore\n")
    subprocess.run(["git", "-C", str(root), "add", "-A"], check=True)
    subprocess.run(["git", "-C", str(root), "-c", "user.name=t", "-c", "user.email=t@example.org",
                    "commit", "-qm", "base"], check=True)
    (root / "edit.txt").write_text("new")
    (root / "gone.txt").unlink()
    (root / "fresh.txt").write_text("untracked")
    files, _ = e2b_run.source_files(root)
    base, overlay, remove = e2b_run.split_upload(root, files)
    assert sorted(overlay) == ["edit.txt", "fresh.txt", "skip.txt"]
    assert remove == ["gone.txt"]
    rebuilt = tmp_path / "sandbox"
    rebuilt.mkdir()
    with tarfile.open(base) as archive:
        archive.extractall(rebuilt)  # test-owned archive
    with tarfile.open(fileobj=io.BytesIO(e2b_run.pack(root, overlay))) as archive:
        archive.extractall(rebuilt)  # test-owned archive
    for rel in remove:
        (rebuilt / rel).unlink(missing_ok=True)
    assert {p.relative_to(rebuilt).as_posix(): p.read_text() for p in rebuilt.rglob("*") if p.is_file()} == {
        rel: (root / rel).read_text() for rel in files}
    stamp = base.stat().st_mtime_ns
    assert e2b_run.split_upload(root, files)[0] == base and base.stat().st_mtime_ns >= stamp
    assert len(list((tmp_path / "cache").glob("*.tar.gz"))) == 1


# contract-test: tooling
def test_worktrees_of_a_repository_share_one_packed_copy_and_the_newest_stay(tmp_path, monkeypatch):
    cache = tmp_path / "cache"
    monkeypatch.setattr(e2b_run, "BASE_CACHE", cache)
    root = tmp_path / "repo"
    root.mkdir()
    git = ["git", "-C", str(root), "-c", "user.name=t", "-c", "user.email=t@example.org"]
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    (root / "a.txt").write_text("0")
    subprocess.run([*git, "add", "-A"], check=True)
    subprocess.run([*git, "commit", "-qm", "base"], check=True)
    lane = tmp_path / "agent-1a2b"
    subprocess.run([*git, "worktree", "add", "-q", "--detach", str(lane)], check=True)
    base = e2b_run.split_upload(root, ["a.txt"])[0]
    assert e2b_run.split_upload(lane, ["a.txt"])[0] == base
    assert [path.name for path in cache.iterdir()] == [base.name]
    other = cache / f"repo-other-{'a' * 40}.tar.gz"
    other.write_bytes(b"another repository")
    os.utime(other, (1, 1))
    for number in range(1, e2b_run.BASE_CACHE_KEEP + 2):
        os.utime(base, (number, number))
        (root / "a.txt").write_text(str(number))
        subprocess.run([*git, "commit", "-qam", str(number)], check=True)
        base = e2b_run.split_upload(root, ["a.txt"])[0]
    assert base.exists() and other.exists()
    assert len(list(cache.iterdir())) == e2b_run.BASE_CACHE_KEEP + 1
