#!/usr/bin/env python3
"""One global TestFlight queue on the dev server for the shared Mac (OpenMates and the
operator's other Apple projects).

Owner decision (Nov 2026): the Mac is TestFlight only. No Apple tests run on it (they
run on GitHub CI later); exactly one build/upload runs at a time across all projects.
Chats push code and enqueue a request; they register a waiter (claude_chat_waiters) and
end their turn instead of holding a slot.

  enqueue --app A --commit SHA [--branch B] [--chat ID] [--whats-new-file F]
                                                          queue a request, print position
  enqueue-maintenance [--reason R]                        queue the Mac disk maintenance (deduplicated)
  status                                                  list the queue
  work                                                    worker loop (started detached by enqueue)

Rules: for several waiting requests of one app only the newest is built, older ones are
marked superseded and their requesters are told which commit replaced them. Before each
build the Mac checkout is reset clean (fetch, exact commit, clean). The disk-space
pre-flight stays in the build tools (each project's release pre-flight); for OpenMates the
release helper first clears allowlisted Apple/Xcode dev caches when under 20 GB are free
(scripts/_apple_dev_cache_cleanup.py).

Disk space never blocks a release (owner, 5 Dec 2026, TASK-6543): a systemd user timer
(scripts/mac-maintenance-setup.sh) queues a maintenance entry every few hours. It runs
before waiting builds and cleans toward MAINTENANCE_TARGET_GIB free: OpenMates' allowlisted
cleanup through the fixed release helper (`apple_remote.py mac-maintenance`), then each
other app's own `maintenance` script from the operator config. A build that fails for disk
space is marked `disk_blocked`, a maintenance is queued at once, and after it the build is
requeued automatically (at most MAX_DISK_REQUEUES times) and its chat told so. Only when
the maintenance cannot reach the target does Marco get one Discord alert per spell, naming
what uses the space. State lives in one shared directory (MAC_TESTFLIGHT_QUEUE_DIR).
Test verbs are refused by `refuse_mac_test`, used by scripts/apple_remote.py.
"""
from __future__ import annotations

import argparse
import fcntl
import json
import os
import re
import subprocess
import sys
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Callable, Iterator, Sequence

import testflight_notes
from _apple_physical_device import ACTIONS as PHYSICAL_ACTIONS, validate_request as validate_physical_request

def _deployed_scripts() -> Path:
    """The canonical checkout's scripts folder, whichever worktree started this queue.

    6 Dec 2026: a worker started from an older agent worktree ran that worktree's stale
    Mac cleanup (no device-build rule, simulator pruning the owner had removed) and freed
    nothing. The shared queue always runs what is deployed to dev.
    """
    here = Path(__file__).resolve().parent
    try:
        common = subprocess.run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], cwd=here,
                                capture_output=True, text=True, check=True, timeout=30).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return here
    canonical = Path(common).parent / "scripts"
    return canonical if (canonical / Path(__file__).name).is_file() else here


SCRIPTS = _deployed_scripts()
DEVHOST = os.environ.get("DEVHOST_BINARY", "/home/superdev/.local/bin/devhost")
WORKER_ENV = "MAC_TESTFLIGHT_QUEUE_WORKER"
TEST_VERBS = {"test-ios", "test-macos", "test-watch", "verify-ios-startup", "verify-macos-startup",
              "verify-watch-startup", "simctl", "build-ios", "build-watch", "build-macos", "doctor"}
UPLOAD_VERBS = {"upload-testflight-ios", "upload-testflight-macos", "upload-testflight-watch",
                "deploy-latest-testflight"}
PHYSICAL_APP = "openmates-physical-device"
TEST_COMMAND = re.compile(r"\bxcodebuild\b[^\n;&|]*\b(test|test-without-building|build-for-testing)\b|"
                          r"\b(xctest|simctl|Simulator)\b|--tests-only|--with-tests|\bmac-check\b", re.I)
REFUSAL = ("Build Mac simulator, macOS app and unscoped test jobs are refused. Run "
           "python3 ~/projects/openmates-dev-mcp/apple_ci_queue.py request openmates, or use "
           "enqueue-device for an explicitly needed connected physical-device check.")
ENQUEUE_REFUSAL = ("TestFlight uploads go through the global queue: run `python3 scripts/"
                   "mac_testflight_queue.py enqueue --app openmates --commit <sha>` and wait via the waiter it registers.")


LISTED_STATE_FILE = "testflight-listed-openmates.json"
MIN_WHATS_NEW_LINES = 2  # matches apple_remote.MIN_TESTFLIGHT_WHATS_NEW_LINES
MAINTENANCE_APP = "mac-maintenance"
MAINTENANCE_IDENTITY = "openmates-mac-maintenance"
MAINTENANCE_TARGET_GIB = 40
MAX_DISK_REQUEUES = 2
# Log lines that mean a build stopped for disk space (both projects' release pre-flights,
# Xcode and the toolchain).
DISK_FAILURE = re.compile(r"No space left on device|free after automatic cleanup|free on this Mac after the "
                          r"safe cleanup|not enough (?:disk )?space|disk (?:is )?full|ENOSPC", re.I)
ALERT_STATE = "maintenance-alert.json"
# No build data on the Mac's internal disk (owner, 19 Dec 2026, TASK-8594): every job first asks the
# Mac (read-only) whether the Xcode data SSD is mounted. Without it a build stops at once with
# SSD_MISSING_EXIT, is held as `ssd_blocked`, Marco gets one question per spell, and `ssd-check`
# (systemd timer, every 10 min) requeues the held builds once the SSD is back.
SSD_ALERT_STATE = "ssd-alert.json"
SSD_MISSING_EXIT = 75
SSD_WATCH_IDENTITY = "openmates-mac-ssd-watch"
SIMULATED_MISSING_UUID = "00000000-0000-0000-0000-000000000000"
GUARD_STALE_SECONDS = 3 * 600 + 300
# macOS privacy protection keeps the launchd guard from writing to the external volume, so the
# moves it cannot make run over ssh as a maintenance pass, at most once per this interval.
GUARD_HANDOFF_SECONDS = 30 * 60
SETTLING = "changed in the last minutes"
SSD_QUESTION = ('❓ Build Mac: the Xcode data SSD "Photos & More" is not mounted (or still locked), so Mac '
                "builds are stopped; they never fall back to the internal disk. Can you plug it in and unlock it? "
                "Recommendation: connect it now; stopped builds restart on their own within 10 minutes.")


class QueueError(RuntimeError):
    pass


def refuse_mac_test(command: str, remote_text: str = "") -> None:
    """Raise for any Mac test entry point; raw `run`/`repo` text is checked too."""
    if command in TEST_VERBS or (remote_text and TEST_COMMAND.search(remote_text)):
        raise QueueError(REFUSAL)


def require_queue_worker(command: str) -> None:
    """Upload verbs only run from the queue worker, so builds stay one at a time."""
    if command in UPLOAD_VERBS | {"physical-device-op"} and os.environ.get(WORKER_ENV) != "1":
        raise QueueError(ENQUEUE_REFUSAL)


def require_physical_entry(job: str, action: str, device: str, commit: str, selector: str) -> None:
    """Bind the physical transport to the exact running queue entry."""
    require_queue_worker("physical-device-op")
    with _locked("queue.lock"):
        if any(e["id"] == job and e["app"] == PHYSICAL_APP and e["status"] == "running"
               and e["chat"] == os.environ.get("CLAUDE_CODE_SESSION_ID")
               and (e["action"], e["device"], e["commit"], e["selector"]) == (action, device, commit, selector)
               for e in _load()):
            return
    raise QueueError("No matching running Mac physical-device queue entry")


def state_dir() -> Path:
    path = Path(os.environ.get("MAC_TESTFLIGHT_QUEUE_DIR", str(Path.home() / ".local/state/mac-testflight-queue")))
    path.mkdir(parents=True, exist_ok=True)
    return path


@contextmanager
def _locked(name: str, blocking: bool = True) -> Iterator[bool]:
    with open(state_dir() / name, "a+") as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | (0 if blocking else fcntl.LOCK_NB))
        except BlockingIOError:
            yield False
            return
        yield True


def _load() -> list[dict]:
    path = state_dir() / "queue.json"
    return json.loads(path.read_text()) if path.exists() else []


def _save(entries: list[dict]) -> None:
    path = state_dir() / "queue.json"
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(entries, indent=1))
    tmp.replace(path)


def build_steps(app: str, commit: str, branch: str, whats_new_file: str = "",
                *, external_capable: bool = False) -> list[list[str]]:
    """Clean checkout step, then the build/upload step, per app (argv lists)."""
    py = sys.executable
    if app == "openmates":
        # The OpenMates upload refuses to run without TestFlight "What to Test" text.
        if not whats_new_file:
            raise QueueError("openmates needs --whats-new-file (TestFlight What to Test text, at least "
                             f"{MIN_WHATS_NEW_LINES} non-empty lines)")
        command = [py, str(SCRIPTS / "apple_remote.py"), "deploy-latest-testflight", "--branch", branch,
                   "--commit", commit, "--whats-new-file", whats_new_file]
        if external_capable:
            command.append("--external-capable")
        return [command]
    if external_capable:
        raise QueueError("--external-capable is supported only for OpenMates")
    if app in (extra := other_apps()):
        # Another project on this host, configured by the operator outside this repository
        # (other_apps). Its release script ships its own checkout's HEAD and moves the Mac
        # checkout to it cleanly; a temporary detached worktree at the requested commit makes
        # it ship exactly that commit without touching that project's chats' checkout.
        root, release = extra[app]["repo"], extra[app]["release"]
        script = ('set -euo pipefail; root="$1"; sha="$2"; tree="$3"; '
                  'git -C "$root" fetch --quiet origin; '
                  'git -C "$root" worktree remove --force "$tree" 2>/dev/null || true; '
                  'git -C "$root" worktree add --detach --force "$tree" "$sha"; '
                  'trap \'git -C "$root" worktree remove --force "$tree"\' EXIT; '
                  '"$tree/$4"')
        tree = str(state_dir() / f"{app}-{commit[:12]}")
        return [["bash", "-c", script, f"{app}-release", root, commit, tree, release]]
    raise QueueError(f"unknown app {app!r}; use one of {', '.join(['openmates', *extra])}")


def other_apps() -> dict[str, dict]:
    """Other projects sharing the Mac, from the operator's local config (not in this repo):
    {"<app>": {"repo": "/path/to/checkout", "release": "relative/release-script.sh"}}."""
    path = Path(os.environ.get("MAC_TESTFLIGHT_APPS", str(Path.home() / ".config/openmates/mac-testflight-apps.json")))
    if not path.exists():
        return {}
    apps = json.loads(path.read_text())
    for name, app in apps.items():
        if not re.fullmatch(r"[a-z0-9-]+", name) or not {"repo", "release"} <= set(app) or ".." in app["release"]:
            raise QueueError(f"{path}: app {name!r} needs a lowercase name, repo and a relative release script")
        if ".." in app.get("maintenance", "") or app.get("maintenance", "").startswith("/"):
            raise QueueError(f"{path}: app {name!r} maintenance must be a relative script path")
    return apps


Notify = Callable[[str, str, str], None]


def notify_chat(chat: str, key: str, message: str) -> None:
    if not chat:
        return
    subprocess.run([sys.executable, str(SCRIPTS / "claude_chat_waiters.py"), "fire", "--chat", chat,
                    "--key", key, "--message", message], check=False, capture_output=True)


def register_waiter(chat: str, key: str, request_id: str, app: str, commit: str) -> None:
    if chat:
        subprocess.run([sys.executable, str(SCRIPTS / "claude_chat_waiters.py"), "add", "--chat", chat,
                        "--kind", "background", "--key", key, "--timeout-minutes", "720",
                        "--on", f"Mac TestFlight queue request {request_id} ({app} {commit[:10]})"],
                       check=False, capture_output=True)


REFUSED_BY_APP_START = 78  # run_entry: the real app start check refused the commit; nothing was built


def require_real_app_start(app: str, commit: str) -> None:
    """Owner rule (22 Dec): no TestFlight build without the real app started in the simulator on that commit.

    The orchestration service decides (``devhost done apple``); this queue only asks and refuses on its no.
    """
    if app != "openmates":
        return
    try:
        answer = subprocess.run([DEVHOST, "done", "apple", "--commit", commit, "--for", "testflight",
                                 "--repo", str(SCRIPTS.parent)], capture_output=True, text=True, timeout=60, check=False)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise QueueError(f"the real app start check could not run ({error}); nothing was queued") from error
    if answer.returncode != 0:
        raise QueueError((answer.stdout or answer.stderr).strip() or "the real app start check refused this commit")


def enqueue(app: str, commit: str, branch: str, chat: str, whats_new: str = "",
            *, external_capable: bool = False) -> dict:
    if not re.fullmatch(r"[0-9a-fA-F]{7,40}", commit):
        raise QueueError("commit must be a hex sha")
    require_real_app_start(app, commit)
    entry = {"id": uuid.uuid4().hex[:8], "app": app, "commit": commit, "branch": branch, "chat": chat,
             "status": "waiting", "enqueued_at": time.time(), "external_capable": external_capable}
    entry["key"] = f"mac-testflight-{entry['id']}"
    if app == "openmates" and not whats_new.strip():
        # No hand-written text: New in this build (since the last uploaded build) + Worth testing.
        whats_new, keys = testflight_notes.render_for_build(
            SCRIPTS.parent, commit, state_dir() / LISTED_STATE_FILE)
        (state_dir() / f"{entry['id']}-listed.json").write_text(json.dumps(keys), encoding="utf-8")
    if whats_new.strip():
        if len([line for line in whats_new.splitlines() if line.strip()]) < MIN_WHATS_NEW_LINES:
            raise QueueError(f"What to Test text needs at least {MIN_WHATS_NEW_LINES} non-empty lines")
        # Copied into the queue state so the request survives the caller's scratch files.
        notes = state_dir() / f"{entry['id']}-whats-new.txt"
        notes.write_text(whats_new.strip() + "\n", encoding="utf-8")
        entry["whats_new_file"] = str(notes)
    build_steps(app, commit, branch, entry.get("whats_new_file", ""), external_capable=external_capable)
    with _locked("queue.lock"):
        entries = _load()
        entries.append(entry)
        _save(entries)
        entry["position"] = position(entries, entry["id"])
    register_waiter(chat, entry["key"], entry["id"], app, commit)
    return entry


def enqueue_maintenance(reason: str = "scheduled", chat: str = "") -> dict:
    """Queue one Mac disk maintenance; an already waiting one is reused."""
    with _locked("queue.lock"):
        entries = _load()
        entry = _add_maintenance(entries, reason, chat)
        _save(entries)
        entry["position"] = position(entries, entry["id"])
    return entry


def _add_maintenance(entries: list[dict], reason: str, chat: str = "") -> dict:
    waiting = next((e for e in entries if e["app"] == MAINTENANCE_APP and e["status"] == "waiting"), None)
    if waiting:
        return waiting
    identifier = uuid.uuid4().hex[:8]
    entry = {"id": identifier, "app": MAINTENANCE_APP, "commit": "-", "branch": "-", "chat": chat,
             "status": "waiting", "enqueued_at": time.time(), "key": f"mac-maintenance-{identifier}",
             "reason": reason}
    entries.append(entry)
    return entry


def maintenance_steps() -> list[list[str]]:
    """OpenMates' allowlisted cleanup first, then each other app's own maintenance script."""
    steps = [[sys.executable, str(SCRIPTS / "apple_remote.py"), "mac-maintenance",
              "--target-gib", str(MAINTENANCE_TARGET_GIB)]]
    for name, app in sorted(other_apps().items()):
        if app.get("maintenance"):
            steps.append([str(Path(app["repo"]) / app["maintenance"]), "--target-gb", str(MAINTENANCE_TARGET_GIB)])
    return steps


def disk_failure(log: Path) -> bool:
    """True when the end of a build log says it stopped for disk space."""
    try:
        with log.open("rb") as handle:
            handle.seek(0, os.SEEK_END)
            handle.seek(max(0, handle.tell() - 200_000))
            tail = handle.read().decode("utf-8", "replace")
    except OSError:
        return False
    return bool(DISK_FAILURE.search(tail))


def maintenance_result(log: Path) -> dict:
    """The last maintenance summary JSON line in the log ({} when none)."""
    try:
        lines = log.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return {}
    for line in reversed(lines):
        if line.startswith("{") and '"mode": "maintenance"' in line:
            try:
                return json.loads(line)
            except ValueError:
                return {}
    return {}


def alert_owner(text: str) -> bool:
    sys.path.insert(0, str(SCRIPTS))
    import chat_usage_watch  # noqa: E402  (sibling script, imported only when an alert is due)
    return chat_usage_watch.send(text)


def _gib(value) -> str:
    return f"{int(value or 0) / 1024 ** 3:.0f} GiB"


def alert_text(result: dict, code: int) -> str:
    """One alert: free space, target, and the largest users of the disk."""
    if not result:
        return (f"Mac disk maintenance failed (exit {code}) before it could report; builds that need "
                "space wait and are retried automatically.")
    usage = {k: v for k, v in (result.get("usage") or {}).items() if isinstance(v, int)}
    usage.update({f"~/{k}": v for k, v in ((result.get("usage") or {}).get("home_top") or {}).items()})
    largest = ", ".join(f"{name} {_gib(size)}" for name, size in sorted(usage.items(), key=lambda i: -i[1])[:5])
    return (f"Mac cleanup reached only {_gib(result.get('free_after'))} free of the {_gib(result.get('target'))} "
            f"target; largest: {largest}.")


REMOVED_LINE = re.compile(r"dev_cache_cleanup_removed rule=(\S+) bytes=(\d+) path=(.+)$", re.MULTILINE)


def record_maintenance(maintenance: dict, result: dict) -> None:
    """One line per Mac maintenance in logs/disk-policy/build-mac.jsonl (policy run log)."""
    import disk_policy  # noqa: E402 - sibling module (scripts/ is on sys.path)

    log = state_dir() / f"{maintenance['id']}.log"
    text = log.read_text(errors="replace") if log.exists() else ""
    deleted = [{"rule": rule, "bytes": int(size), "path": path.strip(), "why": "build-mac policy rule"}
               for rule, size, path in REMOVED_LINE.findall(text)]
    disk_policy.record_run("build-mac", disk_policy.load("build-mac"), mode="apply",
                           reason=maintenance.get("reason", "maintenance"),
                           free_before=int(result.get("free_before") or 0), free_after=int(result.get("free_after") or 0),
                           deleted=deleted, extra={"status": result.get("status", "unknown"),
                                                   "queue_entry": maintenance["id"]})


def _after_maintenance(entries: list[dict], maintenance: dict, code: int, notify: Notify, alert) -> None:
    """Requeue disk-blocked builds when space is back; alert once when the target is missed."""
    result = maintenance_result(state_dir() / f"{maintenance['id']}.log")
    maintenance["result"] = {k: result.get(k) for k in ("status", "free_before", "free_after", "target")}
    record_maintenance(maintenance, result)
    state_path = state_dir() / ALERT_STATE
    if result.get("status") == "ok":
        state_path.unlink(missing_ok=True)
    elif not state_path.exists():
        if alert(alert_text(result, code)):
            state_path.write_text(json.dumps({"at": time.time(), "maintenance": maintenance["id"]}))
    if code or result.get("status") == "below_minimum":
        return
    for blocked in [e for e in entries if e["status"] == "disk_blocked"]:
        retry = _requeue(entries, blocked, notify, f"Mac disk space is fixed ({_gib(result.get('free_after'))} free)")
        retry["disk_requeues"] += 1


def _requeue(entries: list[dict], blocked: dict, notify: Notify, reason: str) -> dict:
    """A fresh waiting copy of a held build; the held entry is marked requeued."""
    blocked["status"] = "requeued"
    retry = {k: blocked[k] for k in ("app", "commit", "branch", "chat") if k in blocked}
    retry.update(id=uuid.uuid4().hex[:8], status="waiting", enqueued_at=time.time(),
                 disk_requeues=blocked.get("disk_requeues", 0), requeue_of=blocked["id"])
    retry["key"] = f"mac-testflight-{retry['id']}"
    register_waiter(retry["chat"], retry["key"], retry["id"], retry["app"], retry["commit"])
    for optional in ("whats_new_file", "external_capable", "action", "device", "selector"):
        if optional in blocked:
            retry[optional] = blocked[optional]
    entries.append(retry)
    notify(blocked["chat"], blocked["key"], f"{reason}: request {blocked['id']} ({blocked['app']} "
           f"{blocked['commit'][:10]}) was requeued automatically as {retry['id']}; continue where you stopped "
           "and check your state first.")
    return retry


def build_data_status(volume_uuid: str = "") -> dict:
    """The Mac's read-only build-data status (apple_remote.py build-data-status), or {"error": ...}."""
    argv = [sys.executable, str(SCRIPTS / "apple_remote.py"), "build-data-status"]
    if volume_uuid:
        argv += ["--volume-uuid", volume_uuid]
    env = dict(os.environ)
    if not any(env.get(k) for k in ("CLAUDE_SESSION_ID", "CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID",
                                    "CODEX_SESSION_ID")):
        # The systemd timer has no chat: like the scheduled maintenance it gets one fixed identity.
        env.update(CLAUDE_SESSION_ID=SSD_WATCH_IDENTITY, CLAUDE_CODE_SESSION_ID=SSD_WATCH_IDENTITY)
    try:
        result = subprocess.run(argv, capture_output=True, text=True, timeout=240, check=False, env=env)
    except subprocess.TimeoutExpired:
        return {"error": "the Mac did not answer the build-data status check"}
    for line in reversed(result.stdout.splitlines()):
        if line.startswith("{"):
            try:
                return json.loads(line)
            except ValueError:
                break
    return {"error": f"no build-data status from the Mac (exit {result.returncode})"}


def ssd_problem(status: dict) -> tuple[str, str]:
    """(kind, message) of what Marco must hear about, or ("", "")."""
    if status.get("error"):
        return "", ""  # Mac unreachable: the build itself reports that
    if not status.get("ssd_mounted"):
        return "ssd_missing", SSD_QUESTION
    guard = status.get("guard") or {}
    threshold = int(guard.get("alert_free_bytes") or 20 * 1024 ** 3)
    free = int(status.get("internal_free") or 0)
    if free < threshold:
        left = ", ".join(guard.get("internal") or []) or "no build folders"
        return "low_free_space", (f"Build Mac internal disk: only {_gib(free)} free (alert below {_gib(threshold)}). "
                                  f"Build data still internal: {left}. The guard keeps moving build data to the SSD.")
    return "", ""


def preflight(entry: dict, log: Path, reader=None, alert=None, volume_uuid: str = "") -> int:
    """Stop a build before it starts when the SSD is missing; 0 lets it run."""
    if entry["app"] == MAINTENANCE_APP:
        return 0
    reader = reader or build_data_status
    status = reader(volume_uuid) if volume_uuid else reader()
    if status.get("error") or status.get("ssd_mounted"):
        return 0
    with log.open("a", encoding="utf-8") as out:
        out.write("[mac-queue] FAILED: the Xcode data SSD (\"Photos & More\") is not mounted or still locked; "
                  "the build stopped before it started (no fallback to the internal disk). It restarts on its own "
                  "when the SSD is back.\n")
    _alert_once("ssd_missing", SSD_QUESTION, alert or alert_owner)
    return SSD_MISSING_EXIT


def _alert_once(kind: str, text: str, alert) -> bool:
    path = state_dir() / SSD_ALERT_STATE
    try:
        sent = json.loads(path.read_text()).get("kind")
    except (OSError, ValueError):
        sent = None
    if sent == kind:
        return False
    if alert(text):
        path.write_text(json.dumps({"kind": kind, "at": time.time()}))
        return True
    return False


def _guard_needs_handoff(guard: dict, entries: list[dict], now: float) -> bool:
    """True when the Mac guard left build data on the internal disk for a reason other than an
    active build, and no maintenance is queued, running or finished within the handoff interval."""
    # "all": the guard skipped its whole pass because a build was active.
    stuck = [path for path, why in (guard.get("skipped") or {}).items() if path != "all" and SETTLING not in str(why)]
    if not stuck and not guard.get("errors"):
        return False
    return not any(e["app"] == MAINTENANCE_APP and (
        e["status"] in ("waiting", "running")
        or now - float(e.get("finished_at") or e.get("enqueued_at") or 0) < GUARD_HANDOFF_SECONDS)
        for e in entries)


def ssd_check(reader=None, alert=None, notify: Notify = notify_chat, simulate: bool = False) -> dict:
    """Timer pass: alert once per spell, requeue ssd_blocked builds when the SSD is back,
    queue a maintenance when the Mac guard is missing or stale. `simulate` checks an unknown
    volume UUID on the real Mac and only prints what would be sent."""
    reader = reader or build_data_status
    status = reader(SIMULATED_MISSING_UUID) if simulate else reader()
    kind, text = ssd_problem(status)
    report = {"status": {k: status.get(k) for k in ("ssd_mounted", "internal_free", "guard_loaded", "simulated",
                                                      "error")}, "alert_kind": kind, "alert_text": text}
    if simulate:
        report["would_stop_builds_with_exit"] = SSD_MISSING_EXIT if kind == "ssd_missing" else 0
        return report
    if status.get("error"):
        return report
    if kind:
        report["alert_sent"] = _alert_once(kind, text, alert or alert_owner)
    else:
        (state_dir() / SSD_ALERT_STATE).unlink(missing_ok=True)
    requeued = []
    with _locked("queue.lock"):
        entries = _load()
        if status.get("ssd_mounted"):
            for blocked in [e for e in entries if e["status"] == "ssd_blocked"]:
                requeued.append(_requeue(entries, blocked, notify, "The Mac's Xcode data SSD is back")["id"])
        guard = status.get("guard") or {}
        if status.get("ssd_mounted") and (not status.get("guard_loaded")
                                          or time.time() - int(guard.get("checked_at") or 0) > GUARD_STALE_SECONDS):
            report["maintenance"] = _add_maintenance(entries, "build-data guard missing or stale")["id"]
        elif status.get("ssd_mounted") and _guard_needs_handoff(guard, entries, time.time()):
            report["maintenance"] = _add_maintenance(entries, "build data the Mac guard could not move")["id"]
        _save(entries)
    report["requeued"] = requeued
    if requeued or report.get("maintenance"):
        start_worker_detached()
    return report


def enqueue_device(commit: str, chat: str, action: str, device: str, selector: str = "") -> dict:
    identifier = uuid.uuid4().hex[:8]
    validate_physical_request({"repo": "OpenMates", "commit": commit, "job": identifier,
                               "action": action, "device": device, "selector": selector})
    entry = {"id": identifier, "app": PHYSICAL_APP, "commit": commit, "branch": "dev", "chat": chat,
             "status": "waiting", "enqueued_at": time.time(), "key": f"mac-physical-device-{identifier}",
             "action": action, "device": device, "selector": selector}
    with _locked("queue.lock"):
        entries = _load()
        if action == "build-report" and not any(
            e["id"] == selector and e["app"] == PHYSICAL_APP and e["chat"] == chat and e["commit"] == commit
            and e["device"] == device and e["status"] in {"done", "failed"}
            and e["action"] in {"install", "test", "test-without-building"}
            for e in entries
        ):
            raise QueueError("Report requires a completed build from this chat, device family and commit")
        entries.append(entry)
        _save(entries)
        entry["position"] = position(entries, identifier)
    register_waiter(chat, entry["key"], identifier, PHYSICAL_APP, commit)
    return entry


def waiting_priority(entry: dict) -> int:
    """Keep disk maintenance first, then external TestFlight before routine work."""
    if entry["app"] == MAINTENANCE_APP:
        return 0
    return 1 if entry.get("external_capable") else 2


def position(entries: list[dict], request_id: str) -> int:
    running = [entry for entry in entries if entry["status"] == "running"]
    waiting = sorted((entry for entry in entries if entry["status"] == "waiting"), key=waiting_priority)
    return next((index + 1 for index, entry in enumerate(running + waiting) if entry["id"] == request_id), 0)


def pick_next(notify: Notify = notify_chat) -> dict | None:
    """Pick the oldest request in the highest priority and deduplicate matching uploads."""
    with _locked("queue.lock"):
        entries = _load()
        if any(e["status"] == "running" for e in entries):
            return None
        waiting = [e for e in entries if e["status"] == "waiting"]
        if not waiting:
            return None
        waiting.sort(key=waiting_priority)
        oldest = waiting[0]
        app = oldest["app"]
        same = waiting[:1] if app in (PHYSICAL_APP, MAINTENANCE_APP) else [
            e for e in waiting
            if e["app"] == app and e.get("external_capable", False) == oldest.get("external_capable", False)
        ]
        chosen = same[-1]
        for old in same[:-1]:
            old["status"] = "superseded"
            old["superseded_by"] = chosen["commit"]
            notify(old["chat"], old["key"], f"Mac TestFlight request {old['id']} ({old['commit'][:10]}) was "
                   f"superseded by commit {chosen['commit'][:10]} (request {chosen['id']}); that build covers it.")
        chosen["status"] = "running"
        chosen["started_at"] = time.time()
        _save(entries)
        return chosen


def finish(entry_id: str, code: int, notify: Notify = notify_chat, alert=None) -> None:
    with _locked("queue.lock"):
        entries = _load()
        for e in list(entries):
            if e["id"] != entry_id:
                continue
            e["status"] = "done" if code == 0 else "failed"
            e["exit_code"] = code
            e["finished_at"] = time.time()
            listed = state_dir() / f"{entry_id}-listed.json"
            if code == 0 and e["app"] == "openmates" and listed.is_file():
                testflight_notes.record_listed(state_dir() / LISTED_STATE_FILE,
                                               json.loads(listed.read_text(encoding="utf-8")))
            log = state_dir() / f"{entry_id}.log"
            if e["app"] == MAINTENANCE_APP:
                _after_maintenance(entries, e, code, notify, alert or alert_owner)
                continue
            if code == SSD_MISSING_EXIT:
                e["status"] = "ssd_blocked"
                notify(e["chat"], e["key"], f"Mac TestFlight request {entry_id} ({e['app']} {e['commit'][:10]}) "
                       "stopped before it started: the Mac's Xcode data SSD is not mounted. Marco was asked to plug "
                       "it in; the build restarts on its own when it is back. Do not ask anyone again.")
                continue
            if code and e.get("disk_requeues", 0) < MAX_DISK_REQUEUES and disk_failure(log):
                # Not the chat's problem: clean the Mac and build again (owner, 5 Dec 2026).
                e["status"] = "disk_blocked"
                _add_maintenance(entries, f"request {entry_id} stopped for disk space")
                notify(e["chat"], e["key"], f"Mac TestFlight request {entry_id} ({e['app']} {e['commit'][:10]}) "
                       "stopped for Mac disk space; the Mac cleanup runs now and the build is requeued "
                       "automatically, so do not ask anyone to free space.")
                continue
            notify(e["chat"], e["key"], f"Mac TestFlight request {entry_id} ({e['app']} {e['commit'][:10]}) "
                   f"{e['status']} (exit {code}); log {log}.")
        _save(entries[-200:])


def run_entry(entry: dict, runner: Callable[..., int] | None = None) -> int:
    """Clean checkout first, then build and upload; stops at the first failing step."""
    # A stop must land on the chat that asked for this build, never on whoever spawned the worker.
    env = {k: v for k, v in os.environ.items() if k not in ("CODEX_THREAD_ID", "CODEX_SESSION_ID")}
    # Scheduled maintenance has no chat: it gets one fixed identity of its own, so a guard stop
    # latches every later maintenance run (until a person clears it) and never a chat's builds.
    identity = entry["chat"] or (MAINTENANCE_IDENTITY if entry["app"] == MAINTENANCE_APP else "")
    env.update({WORKER_ENV: "1", "CLAUDE_SESSION_ID": identity, "CLAUDE_CODE_SESSION_ID": identity})
    log = state_dir() / f"{entry['id']}.log"
    if entry["app"] == "openmates":
        # Asked again here: an entry queued before the rule, or written into the queue file, builds nothing either.
        try:
            require_real_app_start(entry["app"], entry["commit"])
        except QueueError as refusal:
            with os.fdopen(os.open(log, os.O_CREAT | os.O_APPEND | os.O_WRONLY, 0o600), "a", encoding="utf-8") as out:
                out.write(f"not built: {refusal}\n")
            return REFUSED_BY_APP_START
    operation = {
        "openmates": "release", PHYSICAL_APP: "device", MAINTENANCE_APP: "maintenance",
    }.get(entry["app"])
    connector = Path.home() / "projects/openmates-dev-mcp/apple_mac_gate.py"
    if operation and connector.is_file():
        with os.fdopen(os.open(log, os.O_CREAT | os.O_APPEND | os.O_WRONLY, 0o600), "ab") as out:
            result = subprocess.run(
                [sys.executable, str(connector), "openmates", operation],
                env=env, stdout=out, stderr=subprocess.STDOUT, check=False,
            )
        if result.returncode:
            return result.returncode
    if (stopped := preflight(entry, log)):
        return stopped
    if entry["app"] == MAINTENANCE_APP:
        steps = maintenance_steps()
        # Every step runs: one project's cleanup failing must not skip the other's.
        codes = []
        with os.fdopen(os.open(log, os.O_CREAT | os.O_APPEND | os.O_WRONLY, 0o600), "ab") as out:
            for argv in steps:
                codes.append((runner or (lambda a, e, o: subprocess.run(
                    a, env=e, stdout=o, stderr=subprocess.STDOUT, check=False).returncode))(argv, env, out))
        return codes[0] or next((c for c in codes if c), 0)
    if entry["app"] == PHYSICAL_APP:
        steps = [[sys.executable, str(SCRIPTS / "apple_remote.py"), "physical-device-op",
                  "--job", entry["id"], "--commit", entry["commit"], "--action", entry["action"],
                  "--device", entry["device"], "--selector", entry["selector"]]]
    else:
        steps = build_steps(entry["app"], entry["commit"], entry["branch"], entry.get("whats_new_file", ""),
                            external_capable=entry.get("external_capable", False))
    with os.fdopen(os.open(log, os.O_CREAT | os.O_APPEND | os.O_WRONLY, 0o600), "ab") as out:
        for argv in steps:
            code = (runner or (lambda a, e, o: subprocess.run(a, env=e, stdout=o, stderr=subprocess.STDOUT,
                                                              check=False).returncode))(argv, env, out)
            if code:
                return code
    return 0


def recover_orphans(notify: Notify = notify_chat) -> list[str]:
    """Entries left "running" by a worker that died; called only while holding worker.lock.

    5 Dec 2026: maintenance a55e2113 stayed "running" after its worker vanished (no log, no
    process), and pick_next then held every waiting build behind it indefinitely. A maintenance is
    requeued; a build or device job is marked failed and its chat told, never rerun on its own."""
    recovered = []
    with _locked("queue.lock"):
        entries = _load()
        for e in entries:
            if e["status"] != "running":
                continue
            if e["app"] == MAINTENANCE_APP:
                e["status"] = "waiting"
            else:
                e["status"] = "failed"
                e["error"] = "the queue worker stopped while this ran"
                notify(e["chat"], e["key"], f"Mac TestFlight request {e['id']} ({e['app']} {e['commit'][:10]}) "
                       "was interrupted: the queue worker stopped while it ran. Check its log and enqueue it again.")
            recovered.append(e["id"])
        if recovered:
            _save(entries)
    return recovered


def work(runner: Callable[..., int] | None = None, notify: Notify = notify_chat) -> int:
    """Process the queue until it is empty; only one worker runs at a time."""
    with _locked("worker.lock", blocking=False) as acquired:
        if not acquired:
            return 0
        recover_orphans(notify)  # holding worker.lock: any "running" entry lost its worker
        done = 0
        while (entry := pick_next(notify)) is not None:
            finish(entry["id"], run_entry(entry, runner), notify)
            done += 1
        return done


def start_worker_detached() -> None:
    subprocess.Popen([sys.executable, str(SCRIPTS / Path(__file__).name), "work"], start_new_session=True,
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = parser.add_subparsers(dest="cmd", required=True)
    enq = sub.add_parser("enqueue")
    enq.add_argument("--app", required=True, help="openmates, or an app from other_apps()")
    enq.add_argument("--commit", required=True)
    enq.add_argument("--branch", default="dev")
    enq.add_argument("--chat", default=os.environ.get("CLAUDE_CODE_SESSION_ID", ""))
    enq.add_argument("--whats-new-file", default="", help="TestFlight What to Test text (required for openmates)")
    enq.add_argument("--external-capable", action="store_true",
                     help="Upload OpenMates for possible external testing, without submitting for review")
    device = sub.add_parser("enqueue-device")
    device.add_argument("--commit", required=True)
    device.add_argument("--chat", default=os.environ.get("CLAUDE_CODE_SESSION_ID", ""))
    device.add_argument("--action", required=True, choices=sorted(PHYSICAL_ACTIONS))
    device.add_argument("--device", required=True, choices=["ipad", "iphone"])
    device.add_argument("--selector", default="")
    device.add_argument("--evidence-job", default="")
    maint = sub.add_parser("enqueue-maintenance")
    maint.add_argument("--reason", default="scheduled")
    maint.add_argument("--chat", default="")
    check = sub.add_parser("ssd-check", help="Is the Mac's Xcode data SSD mounted and the internal disk free? "
                                             "Alerts once, requeues held builds (systemd timer)")
    check.add_argument("--simulate-unmounted", action="store_true",
                       help="Check an unknown volume UUID on the real Mac; print, never alert or requeue")
    sub.add_parser("status")
    sub.add_parser("work")
    args = parser.parse_args(argv)
    try:
        if args.cmd == "enqueue":
            notes = Path(args.whats_new_file).read_text(encoding="utf-8") if args.whats_new_file else ""
            entry = enqueue(args.app, args.commit, args.branch, args.chat, notes,
                            external_capable=args.external_capable)
            start_worker_detached()
            print(f"queued {entry['id']} position {entry['position']}; a waiter is registered, end your turn "
                  f"(the chat is woken when it is built, superseded or failed)")
        elif args.cmd == "enqueue-device":
            if bool(args.evidence_job) != (args.action == "build-report") or (args.evidence_job and args.selector):
                raise QueueError("--evidence-job is required only for build-report")
            entry = enqueue_device(args.commit, args.chat, args.action, args.device, args.evidence_job or args.selector)
            start_worker_detached()
            print(f"queued real-device job {entry['id']} at position {entry['position']}")
        elif args.cmd == "enqueue-maintenance":
            entry = enqueue_maintenance(args.reason, args.chat)
            start_worker_detached()
            print(f"queued Mac maintenance {entry['id']} at position {entry['position']}")
        elif args.cmd == "ssd-check":
            print(json.dumps(ssd_check(simulate=args.simulate_unmounted), sort_keys=True))
        elif args.cmd == "status":
            for e in _load():
                print(e["id"], e["app"], e["commit"][:10], e["status"], e.get("superseded_by", ""))
        else:
            work()
    except (QueueError, ValueError) as exc:
        print(str(exc), file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
