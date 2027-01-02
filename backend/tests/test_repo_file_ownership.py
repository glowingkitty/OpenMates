# contract-test-file: tooling
"""Root-written repository files are handed back to the host owner.

Regression for 22 Dec: a newsletter script run as root in the api container left
backend/newsletters/issues root-owned on the host, so every dev deploy failed at
its checkout fast-forward with "Permission denied".
"""

from __future__ import annotations

from pathlib import Path

import pytest

from backend.shared.python_utils import repo_file_ownership as rfo

HOST_UID, HOST_GID = 1001, 1001


@pytest.fixture
def fake_fs(tmp_path, monkeypatch):
    """A host checkout at tmp_path/repo; paths in ``root_owned`` count as root's."""
    repo = tmp_path / "repo"
    repo.mkdir()
    owners: dict[Path, tuple[int, int]] = {}
    root_owned: set[Path] = set()
    chowned: list[Path] = []

    def ids(path: Path) -> tuple[int, int]:
        path = Path(path)
        if path in owners:
            return owners[path]
        if path in root_owned:
            return 0, 0
        if path == repo or repo in path.parents:
            return HOST_UID, HOST_GID
        return 0, 0  # container folders above the mount, like /app

    def lchown(path, uid, gid):
        owners[Path(path)] = (uid, gid)
        chowned.append(Path(path))

    monkeypatch.setattr(rfo, "_ids", ids)
    monkeypatch.setattr(rfo.os, "lchown", lchown)
    monkeypatch.setattr(rfo.os, "geteuid", lambda: 0)
    return repo, root_owned, chowned


def test_root_created_folder_and_files_go_back_to_the_host_owner(fake_fs):
    repo, root_owned, chowned = fake_fs
    issues = repo / "backend" / "newsletters" / "issues"
    issues.mkdir(parents=True)
    issue = issues / "apple-beta.yml"
    issue.write_text("subject: test\n")
    root_owned.update({repo / "backend" / "newsletters", issues, issue})

    changed = rfo.hand_back_to_repo_owner([issues])

    assert changed == 3
    assert set(chowned) == {repo / "backend" / "newsletters", issues, issue}
    assert repo / "backend" not in chowned  # host-owned already


def test_host_owned_entries_are_left_alone(fake_fs):
    repo, _root_owned, chowned = fake_fs
    issues = repo / "backend" / "newsletters" / "issues"
    issues.mkdir(parents=True)
    (issues / "old.yml").write_text("subject: old\n")

    assert rfo.hand_back_to_repo_owner([issues]) == 0
    assert chowned == []


def test_nothing_happens_when_not_running_as_root(fake_fs, monkeypatch):
    repo, root_owned, chowned = fake_fs
    issues = repo / "issues"
    issues.mkdir()
    root_owned.add(issues)
    monkeypatch.setattr(rfo.os, "geteuid", lambda: 1001)

    assert rfo.hand_back_to_repo_owner([issues]) == 0
    assert chowned == []


def test_missing_paths_and_container_only_folders_are_skipped(fake_fs, tmp_path):
    repo, root_owned, chowned = fake_fs
    outside = tmp_path / "container-only"
    outside.mkdir()
    (outside / "x.txt").write_text("x")
    root_owned.update({outside, outside / "x.txt"})

    assert rfo.hand_back_to_repo_owner([repo / "does-not-exist", outside]) == 0
    assert chowned == []
