"""Remove root-owned leftovers that the disk policy already chose, through a throwaway container.

Containers of the dev stack and CI write files as root (``__pycache__``, test results, proof
media) into folders the host user owns. The host cleanup chooses those folders by its age and
budget rules, then fails on the root-owned files inside and skips them, so every run inspected
the same candidates again and freed nothing (TASK-790: 95 permission skips per run, ~0 bytes
reclaimed, every 5 minutes under pressure).

The host user is in the docker group, so this module hands exactly those already-chosen paths
to one short-lived container: no network, no privileges beyond root inside, only the parent
folder of each path bound. It is limited to paths under the allowed roots (the repository and
the worktree recovery root), which are absolute, contain no symlink and are not the root itself.
Owner rule (22 Dec 2026): rebuildable and test data goes automatically and is never a question.
"""
from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

# Small images that are already on the dev host (the dev database uses them); the first present wins.
IMAGES = ("postgres:16-alpine", "postgres:15-alpine", "alpine:3")
TIMEOUT = 600


def allowed(path: Path, roots: list[Path]) -> bool:
    """True when `path` is a plain absolute path strictly inside one of `roots` (no symlinks on the way)."""
    if not path.is_absolute() or ".." in path.parts:
        return False
    try:
        real = Path(os.path.realpath(path))
    except OSError:
        return False
    if real != path or path.is_symlink():
        return False
    return any(path != root and root in path.parents for root in roots)


def _image() -> str | None:
    docker = shutil.which("docker")
    if docker is None:
        return None
    for image in IMAGES:
        found = subprocess.run([docker, "image", "inspect", "--format", "{{.Id}}", image],
                               capture_output=True, text=True, timeout=30, check=False)
        if found.returncode == 0:
            return image
    return None


def remove(paths: list[Path], roots: list[Path], *, apply: bool) -> dict:
    """Remove `paths` (each a file or folder) as root; returns what was done and why not."""
    report = {"removed": [], "refused": [], "failed": [], "image": None}
    eligible = []
    for path in paths:
        (eligible if allowed(path, roots) else report["refused"]).append(path)
    report["refused"] = [str(path) for path in report["refused"]]
    if not eligible:
        return report
    image = _image()
    report["image"] = image
    if image is None:
        report["failed"] = [{"path": str(path), "error": "no local helper image"} for path in eligible]
        return report
    for path in eligible:
        if not apply:
            report["removed"].append(str(path))
            continue
        command = ["docker", "run", "--rm", "--network", "none", "--cap-drop", "ALL",
                   "--cap-add", "DAC_OVERRIDE", "--cap-add", "FOWNER",
                   "-v", f"{path.parent}:/target", "--entrypoint", "/bin/rm", image,
                   "-rf", "--", f"/target/{path.name}"]
        try:
            done = subprocess.run(command, capture_output=True, text=True, timeout=TIMEOUT, check=False)
        except subprocess.TimeoutExpired:
            report["failed"].append({"path": str(path), "error": "timeout"})
            continue
        if done.returncode or path.exists():
            report["failed"].append({"path": str(path), "error": (done.stderr or "still present").strip()[-200:]})
        else:
            report["removed"].append(str(path))
    return report
