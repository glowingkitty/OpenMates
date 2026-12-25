"""Serialize integration preparation and push among cooperating deployments."""
from contextlib import contextmanager
import fcntl
import os
from pathlib import Path
import subprocess
import sys
import time

DEVHOST = Path.home() / ".local/share/devhost/current/devhost"
NOT_YET = 3
TURN_POLL = 1.0


def _land(*args):
    """`devhost land …`: whose turn it is (Rust). Without an answer the file lock alone decides."""
    try:
        return subprocess.run([str(DEVHOST), "land", *args], capture_output=True, text=True, timeout=10, check=False)
    except (OSError, subprocess.SubprocessError) as error:
        print(f"landing order did not answer: {error}", file=sys.stderr)
        return None


@contextmanager
def admission_lock(path, *, timeout=900, poll=0.25, session=""):
    """The one landing at a time. With `session`, waiting landings go in the order `devhost land` gives:
    the ones the owner put first, then as they came."""
    if timeout <= 0 or poll <= 0:
        raise ValueError("Admission timeout and poll must be positive")
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a") as handle:
        deadline = time.monotonic() + timeout
        pid, told = str(os.getpid()), ""
        while True:
            turn = _land("turn", pid, session) if session else None
            if turn is not None and turn.returncode == NOT_YET:
                ahead = turn.stdout.strip()
                if ahead != told:
                    print(f"Waiting to land; next is session {ahead}.", flush=True)
                    told = ahead
                if time.monotonic() >= deadline:
                    _land("done", pid)
                    raise RuntimeError("Deployment admission timed out; other deployments are ahead")
                time.sleep(TURN_POLL)
                continue
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    if session:
                        _land("done", pid)
                    raise RuntimeError("Deployment admission timed out; another deployment is preparing or pushing")
                time.sleep(min(TURN_POLL if session else poll, remaining))
        if session:
            _land("done", pid)
        try:
            yield
        finally:
            fcntl.flock(handle, fcntl.LOCK_UN)
