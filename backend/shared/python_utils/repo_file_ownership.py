"""Hand files a root process wrote into the repository back to the repository owner.

The api container runs as root and bind-mounts the host checkout (for example
``../../backend:/app/backend``). A script started with ``docker exec api python
/app/backend/scripts/...`` therefore creates files and folders owned by root on
the host. Git, running as the host user, can then no longer add files to those
folders, and every dev deploy fails at its checkout fast-forward with
"Permission denied" (seen on 22 Dec with ``backend/newsletters/issues``).

Scripts that write into the checkout call :func:`hand_back_on_exit` with the
paths they write to. When the script runs as root, each path's owner is taken
from its nearest ancestor not owned by root (the bind-mounted host folder), and
every root-owned entry from that ancestor down to and inside the path is given
to that owner when the script exits. Paths with no such ancestor (container-only
folders) are left alone, and run as any other user the helper does nothing.
"""

from __future__ import annotations

import atexit
import logging
import os
from pathlib import Path
from typing import Iterable, Optional

logger = logging.getLogger(__name__)


def _ids(path: Path) -> tuple[int, int]:
    """Return (uid, gid) of ``path`` itself, without following a symlink."""
    st = path.lstat()
    return st.st_uid, st.st_gid


def _host_owner(path: Path) -> Optional[tuple[Path, int, int]]:
    """Return the nearest existing ancestor of ``path`` not owned by root, with its uid/gid."""
    for candidate in (path, *path.parents):
        if not candidate.exists():
            continue
        uid, gid = _ids(candidate)
        if uid != 0:
            return candidate, uid, gid
    return None


def _chown_if_root(path: Path, uid: int, gid: int) -> int:
    """Give ``path`` to uid:gid when root owns it. Returns 1 when changed, else 0."""
    if _ids(path)[0] != 0:
        return 0
    os.lchown(path, uid, gid)
    return 1


def hand_back_to_repo_owner(paths: Iterable[Path]) -> int:
    """Give root-owned entries at and under ``paths`` to their host folder's owner.

    Returns the number of changed entries. Does nothing unless running as root.
    """
    if os.geteuid() != 0:
        return 0
    changed = 0
    for raw in paths:
        path = Path(raw).absolute()
        if not path.exists():
            continue
        owner = _host_owner(path.parent)
        if owner is None:
            continue
        anchor, uid, gid = owner
        # Folders created between the host folder and the path (mkdir(parents=True)).
        for parent in reversed(path.parents):
            if anchor in parent.parents:
                changed += _chown_if_root(parent, uid, gid)
        changed += _chown_if_root(path, uid, gid)
        if path.is_dir():
            for dirpath, dirnames, filenames in os.walk(path):
                for name in (*dirnames, *filenames):
                    changed += _chown_if_root(Path(dirpath) / name, uid, gid)
    if changed:
        logger.info("Gave %d root-owned repository entries back to their host owner", changed)
    return changed


def hand_back_on_exit(paths: Iterable[Path]) -> None:
    """Run :func:`hand_back_to_repo_owner` for ``paths`` when the process exits."""
    atexit.register(hand_back_to_repo_owner, [Path(p) for p in paths])
