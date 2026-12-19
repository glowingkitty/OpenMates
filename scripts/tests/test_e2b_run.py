"""e2b-run: one command that runs a build or test of any checkout in E2B (scripts/e2b_run.py)."""

# contract-test-file: tooling

from __future__ import annotations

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
