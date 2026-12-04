#!/usr/bin/env python3
"""One global TestFlight queue on the dev server for the shared Mac (OpenMates and the
operator's other Apple projects).

Owner decision (Nov 2026): the Mac is TestFlight only. No Apple tests run on it (they
run on GitHub CI later); exactly one build/upload runs at a time across all projects.
Chats push code and enqueue a request; they register a waiter (claude_chat_waiters) and
end their turn instead of holding a slot.

  enqueue --app A --commit SHA [--branch B] [--chat ID] [--whats-new-file F]
                                                          queue a request, print position
  status                                                  list the queue
  work                                                    worker loop (started detached by enqueue)

Rules: for several waiting requests of one app only the newest is built, older ones are
marked superseded and their requesters are told which commit replaced them. Before each
build the Mac checkout is reset clean (fetch, exact commit, clean). The disk-space
pre-flight stays in the build tools (each project's release pre-flight); for OpenMates the
release helper first clears allowlisted Apple/Xcode dev caches when under 20 GB are free
(scripts/_apple_dev_cache_cleanup.py). State lives in one shared directory (MAC_TESTFLIGHT_QUEUE_DIR).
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

from _apple_physical_device import ACTIONS as PHYSICAL_ACTIONS, validate_request as validate_physical_request

SCRIPTS = Path(__file__).resolve().parent
WORKER_ENV = "MAC_TESTFLIGHT_QUEUE_WORKER"
TEST_VERBS = {"test-ios", "test-macos", "test-watch", "verify-ios-startup", "verify-macos-startup",
              "verify-watch-startup"}
UPLOAD_VERBS = {"upload-testflight-ios", "upload-testflight-macos", "upload-testflight-watch",
                "deploy-latest-testflight"}
PHYSICAL_APP = "openmates-physical-device"
TEST_COMMAND = re.compile(r"\bxcodebuild\b[^\n;&|]*\b(test|test-without-building|build-for-testing)\b|"
                          r"\bxctest\b|--tests-only|\bmac-check\b", re.I)
REFUSAL = ("Mac simulator and unscoped Apple tests are refused. Use GitHub CI for simulators or "
           "enqueue-device for a cable-connected iPhone or iPad.")
ENQUEUE_REFUSAL = ("TestFlight uploads go through the global queue: run `python3 scripts/"
                   "mac_testflight_queue.py enqueue --app openmates --commit <sha>` and wait via the waiter it registers.")


MIN_WHATS_NEW_LINES = 5  # matches apple_remote.MIN_TESTFLIGHT_WHATS_NEW_LINES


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


def build_steps(app: str, commit: str, branch: str, whats_new_file: str = "") -> list[list[str]]:
    """Clean checkout step, then the build/upload step, per app (argv lists)."""
    py = sys.executable
    if app == "openmates":
        # The OpenMates upload refuses to run without TestFlight "What to Test" text.
        if not whats_new_file:
            raise QueueError("openmates needs --whats-new-file (TestFlight What to Test text, at least "
                             f"{MIN_WHATS_NEW_LINES} non-empty lines)")
        return [[py, str(SCRIPTS / "apple_remote.py"), "deploy-latest-testflight", "--branch", branch,
                 "--commit", commit, "--whats-new-file", whats_new_file]]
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


def enqueue(app: str, commit: str, branch: str, chat: str, whats_new: str = "") -> dict:
    if not re.fullmatch(r"[0-9a-fA-F]{7,40}", commit):
        raise QueueError("commit must be a hex sha")
    entry = {"id": uuid.uuid4().hex[:8], "app": app, "commit": commit, "branch": branch, "chat": chat,
             "status": "waiting", "enqueued_at": time.time()}
    entry["key"] = f"mac-testflight-{entry['id']}"
    if whats_new.strip():
        if len([line for line in whats_new.splitlines() if line.strip()]) < MIN_WHATS_NEW_LINES:
            raise QueueError(f"What to Test text needs at least {MIN_WHATS_NEW_LINES} non-empty lines")
        # Copied into the queue state so the request survives the caller's scratch files.
        notes = state_dir() / f"{entry['id']}-whats-new.txt"
        notes.write_text(whats_new.strip() + "\n", encoding="utf-8")
        entry["whats_new_file"] = str(notes)
    build_steps(app, commit, branch, entry.get("whats_new_file", ""))  # validates inputs early
    with _locked("queue.lock"):
        entries = _load()
        entries.append(entry)
        _save(entries)
        entry["position"] = position(entries, entry["id"])
    register_waiter(chat, entry["key"], entry["id"], app, commit)
    return entry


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


def position(entries: list[dict], request_id: str) -> int:
    live = [e for e in entries if e["status"] in ("running", "waiting")]
    return next((i + 1 for i, e in enumerate(live) if e["id"] == request_id), 0)


def pick_next(notify: Notify = notify_chat) -> dict | None:
    """Dedupe: of the waiting requests, the app of the oldest waiter builds its newest commit;
    older requests of that app are superseded. Returns the entry marked running, else None."""
    with _locked("queue.lock"):
        entries = _load()
        if any(e["status"] == "running" for e in entries):
            return None
        waiting = [e for e in entries if e["status"] == "waiting"]
        if not waiting:
            return None
        app = waiting[0]["app"]
        same = waiting[:1] if app == PHYSICAL_APP else [e for e in waiting if e["app"] == app]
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


def finish(entry_id: str, code: int, notify: Notify = notify_chat) -> None:
    with _locked("queue.lock"):
        entries = _load()
        for e in entries:
            if e["id"] == entry_id:
                e["status"] = "done" if code == 0 else "failed"
                e["exit_code"] = code
                e["finished_at"] = time.time()
                log = state_dir() / f"{entry_id}.log"
                notify(e["chat"], e["key"], f"Mac TestFlight request {entry_id} ({e['app']} {e['commit'][:10]}) "
                       f"{e['status']} (exit {code}); log {log}.")
        _save(entries[-200:])


def run_entry(entry: dict, runner: Callable[..., int] | None = None) -> int:
    """Clean checkout first, then build and upload; stops at the first failing step."""
    # A stop must land on the chat that asked for this build, never on whoever spawned the worker.
    env = {k: v for k, v in os.environ.items() if k not in ("CODEX_THREAD_ID", "CODEX_SESSION_ID")}
    env.update({WORKER_ENV: "1", "CLAUDE_SESSION_ID": entry["chat"], "CLAUDE_CODE_SESSION_ID": entry["chat"]})
    log = state_dir() / f"{entry['id']}.log"
    if entry["app"] == PHYSICAL_APP:
        steps = [[sys.executable, str(SCRIPTS / "apple_remote.py"), "physical-device-op",
                  "--job", entry["id"], "--commit", entry["commit"], "--action", entry["action"],
                  "--device", entry["device"], "--selector", entry["selector"]]]
    else:
        steps = build_steps(entry["app"], entry["commit"], entry["branch"], entry.get("whats_new_file", ""))
    with os.fdopen(os.open(log, os.O_CREAT | os.O_APPEND | os.O_WRONLY, 0o600), "ab") as out:
        for argv in steps:
            code = (runner or (lambda a, e, o: subprocess.run(a, env=e, stdout=o, stderr=subprocess.STDOUT,
                                                              check=False).returncode))(argv, env, out)
            if code:
                return code
    return 0


def work(runner: Callable[..., int] | None = None, notify: Notify = notify_chat) -> int:
    """Process the queue until it is empty; only one worker runs at a time."""
    with _locked("worker.lock", blocking=False) as acquired:
        if not acquired:
            return 0
        done = 0
        while (entry := pick_next(notify)) is not None:
            finish(entry["id"], run_entry(entry, runner), notify)
            done += 1
        return done


def start_worker_detached() -> None:
    subprocess.Popen([sys.executable, str(Path(__file__).resolve()), "work"], start_new_session=True,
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
    device = sub.add_parser("enqueue-device")
    device.add_argument("--commit", required=True)
    device.add_argument("--chat", default=os.environ.get("CLAUDE_CODE_SESSION_ID", ""))
    device.add_argument("--action", required=True, choices=sorted(PHYSICAL_ACTIONS))
    device.add_argument("--device", required=True, choices=["ipad", "iphone"])
    device.add_argument("--selector", default="")
    device.add_argument("--evidence-job", default="")
    sub.add_parser("status")
    sub.add_parser("work")
    args = parser.parse_args(argv)
    try:
        if args.cmd == "enqueue":
            notes = Path(args.whats_new_file).read_text(encoding="utf-8") if args.whats_new_file else ""
            entry = enqueue(args.app, args.commit, args.branch, args.chat, notes)
            start_worker_detached()
            print(f"queued {entry['id']} position {entry['position']}; a waiter is registered, end your turn "
                  f"(the chat is woken when it is built, superseded or failed)")
        elif args.cmd == "enqueue-device":
            if bool(args.evidence_job) != (args.action == "build-report") or (args.evidence_job and args.selector):
                raise QueueError("--evidence-job is required only for build-report")
            entry = enqueue_device(args.commit, args.chat, args.action, args.device, args.evidence_job or args.selector)
            start_worker_detached()
            print(f"queued real-device job {entry['id']} at position {entry['position']}")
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
