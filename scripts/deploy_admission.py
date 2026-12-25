"""Serialize integration preparation and push among cooperating deployments.

While a landing waits, `Precheck` runs its slow type checks on the code it expects to land
(stopgap until the Rust replacement of the landing queue).
"""
from contextlib import contextmanager
import fcntl
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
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
    the ones the owner put first, then as they came.

    A landing that waits never times out (owner, 25 Dec 2026: giving up lost its place and the work of
    the wait). `timeout` counts only while the lock is held by something that is no living landing."""
    if timeout <= 0 or poll <= 0:
        raise ValueError("Admission timeout and poll must be positive")
    path.parent.mkdir(parents=True, exist_ok=True)
    marker = running_marker(path)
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
                deadline = time.monotonic() + timeout
                time.sleep(TURN_POLL)
                continue
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if session and running(path)[1]:
                    deadline = time.monotonic() + timeout  # a living landing holds it: wait for it
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    if session:
                        _land("done", pid)
                    raise RuntimeError("Deployment admission timed out; another deployment is preparing or pushing")
                time.sleep(min(TURN_POLL if session else poll, remaining))
        if session:
            _land("done", pid)
            marker.write_text(f"{pid} {session}\n")
        try:
            yield
        finally:
            if session:
                marker.unlink(missing_ok=True)
            fcntl.flock(handle, fcntl.LOCK_UN)


def others_wait(lock_path):
    """Whether a landing runs or waits, so that a new one would have to wait."""
    answer = _land("ahead", str(os.getpid()))
    return bool(running(lock_path)[1] or (answer is not None and answer.stdout.split()))


def running_marker(lock_path):
    return Path(lock_path).with_name("openmates-landing-running")


def running(lock_path):
    """(session, alive) of the landing that holds the lock, ("", False) when none says so."""
    try:
        pid, session = running_marker(lock_path).read_text().split()
        os.kill(int(pid), 0)
    except (OSError, ValueError):
        return "", False
    return session, True


# --- The slow type checks, done while the landing waits (owner, 25 Dec 2026) ---------------------
# Measured that day: a web landing held the queue 4 to 5 minutes, 2.5 of them for the type check of
# the whole web package. The next landings in line now build the code they expect to land: what is on
# dev, plus the landing that runs, plus the one ahead, plus their own change. The check's result is
# kept under the exact content of that code (scripts/lint_changed.sh). The landing itself runs the
# same check as before; it finds the result only when its real code is the same, byte for byte.
# A wrong guess costs nothing but the machine: the check then runs inside the queue as it always did.
RUNNING_REF = "refs/openmates/landing/running/"
PRE_REF = "refs/openmates/landing/pre/"
PRECHECK_POLL = 3.0
PRECHECK_PLACES = 2  # only the next landings in line check in advance, so the machines stay free
PRECHECK_ERRORS = (OSError, RuntimeError, ValueError, subprocess.SubprocessError)


def _git(root, *argv, env=None):
    try:
        done = subprocess.run(["git", *argv], cwd=str(root), capture_output=True, text=True, timeout=120,
                              check=False, env=env)
    except (OSError, subprocess.SubprocessError):
        return ""
    return done.stdout.strip() if done.returncode == 0 else ""


def publish(root, ref, checkout, parent):
    """Keep the code of `checkout` (what is staged plus changed tracked files) as a commit under `ref`,
    for the landings behind. The checkout's own index stays as it is."""
    index = _git(checkout, "rev-parse", "--absolute-git-dir")
    if not index or not parent:
        return False
    with tempfile.TemporaryDirectory() as folder:
        copy = Path(folder) / "index"
        shutil.copyfile(Path(index) / "index", copy)
        env = {**os.environ, "GIT_INDEX_FILE": str(copy)}
        _git(checkout, "add", "-u", env=env)
        tree = _git(checkout, "write-tree", env=env)
    # A local note of what is expected, never pushed: it needs no person's name.
    names = {f"GIT_{role}_{part}": value for role in ("AUTHOR", "COMMITTER")
             for part, value in (("NAME", "landing queue"), ("EMAIL", "landing-queue@localhost"))}
    commit = _git(root, "commit-tree", tree, "-p", parent, "-m", "expected landing",
                  env={**os.environ, **names}) if tree else ""
    if not commit:
        return False
    _git(root, "update-ref", ref, commit)
    return _git(root, "rev-parse", "--verify", ref) == commit


def unpublish(root, ref):
    _git(root, "update-ref", "-d", ref)


def precheck_on(root):
    return os.environ.get("OPENMATES_LANDING_PRECHECK") != "0" and not (
        Path(root) / ".git" / "openmates-landing-precheck-off").exists()


def _expected(root, session):
    """The code `session` is expected to put on dev: what it published while running, else its guess."""
    return (_git(root, "rev-parse", "--verify", RUNNING_REF + session)
            or _git(root, "rev-parse", "--verify", PRE_REF + session))


def expected_base(root, lock_path, session, pid):
    """The commit this landing expects to land on, or "" while that is not known or it is too far back."""
    answer = _land("ahead", pid)
    if answer is None or answer.returncode != 0:
        return ""
    ahead = [name for name in answer.stdout.split() if name != session]
    holder, _alive = running(lock_path)
    if holder == session:
        return ""
    line = ([holder] if holder and holder not in ahead else []) + ahead
    if len(line) > PRECHECK_PLACES:
        return ""
    if not line:
        return _git(root, "rev-parse", "--verify", "refs/remotes/origin/dev")
    return _expected(root, line[-1])


class Precheck(threading.Thread):
    """Runs the type checks of a waiting landing. `build(base)` gives a prepared checkout (a dict with
    `path`) of this landing's change on `base`, `check(checkout)` starts the checks as a process and
    `remove(checkout)` deletes the checkout. `has_turn.set()` ends the guessing once the landing has its
    turn; a check that already runs goes on, because the landing can use its result. `finish()` ends all."""

    def __init__(self, root, lock_path, session, build, check, remove):
        super().__init__(name="landing-precheck", daemon=True)
        self.root, self.lock_path, self.session, self.pid = Path(root), lock_path, session, str(os.getpid())
        self.build, self.check, self.remove = build, check, remove
        self.has_turn, self.ended = threading.Event(), threading.Event()
        self.checked = ""

    def _tree(self):
        base = expected_base(self.root, self.lock_path, self.session, self.pid)
        return base, (_git(self.root, "rev-parse", f"{base}^{{tree}}") if base else "")

    def run(self):
        while not self.has_turn.is_set() and not self.ended.is_set():
            base, tree = self._tree()
            if tree and tree != self.checked:
                self.checked = tree  # one try per expected code, also when it fails
                try:
                    self._one(base, tree)
                except PRECHECK_ERRORS as error:
                    print(f"Type check in advance skipped: {str(error)[:200]}", flush=True)
            self.ended.wait(PRECHECK_POLL)

    def _one(self, base, tree):
        checkout = process = None
        try:
            checkout = self.build(base)
            if self.has_turn.is_set() or self.ended.is_set():
                return
            if not publish(self.root, PRE_REF + self.session, checkout["path"], base):
                return
            print(f"Waiting to land; the type check runs in advance on {base[:9]}.", flush=True)
            process = self.check(checkout)
            while process.poll() is None and not self.ended.wait(PRECHECK_POLL):
                if not self.has_turn.is_set():
                    now = self._tree()[1]
                    if now and now != tree:
                        return  # what is ahead changed: this guess is of no use
        finally:
            if process is not None and process.poll() is None:
                try:  # the checks run as their own process group
                    os.killpg(process.pid, signal.SIGTERM)
                except OSError:
                    process.terminate()
                try:
                    process.wait(20)
                except subprocess.TimeoutExpired:
                    process.kill()
            if checkout is not None:
                self.remove(checkout)

    def finish(self):
        self.has_turn.set()
        self.ended.set()
        if self.is_alive():
            self.join(90)
        unpublish(self.root, PRE_REF + self.session)
