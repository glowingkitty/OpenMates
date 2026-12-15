"""Private request and observation state shared by the dev connector and watchdog."""

from __future__ import annotations

import contextlib
import fcntl
import json
import os
import re
import tempfile
import uuid
from pathlib import Path

CHAT_ID = re.compile(r"\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b")
START_ID = re.compile(r"\b(?:chat id |codex chat )(" + CHAT_ID.pattern + r")")
QUEUE_ID = re.compile(r"\bqueue (?:entry |id )([a-zA-Z0-9.]+)", re.I)
KEEP_SECONDS = 7 * 86400


def directory() -> Path:
    state = Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local" / "state")
    return state / "openmates" / "chat-coordinator"


def read(path: Path, default=None):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {} if default is None else default


def write(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, name = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.")
    temporary = Path(name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(data, stream, ensure_ascii=False, separators=(",", ":"))
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


@contextlib.contextmanager
def update(path: Path):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with path.with_suffix(".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        state = read(path)
        yield state
        write(path, state)


def short(value: str, limit: int = 280) -> str:
    return " ".join(value.split())[:limit]


def record_request(verb: str, args: dict, reply: str, started: float, receipt: dict | None = None,
                   *, queue_id: str = "", path: Path | None = None) -> None:
    """Record the connector's result without changing its delivery or admission path."""
    receipt = receipt or {}
    match = START_ID.search(reply) if verb == "start_chat" else None
    cid = match[1] if match else receipt.get("chat") or str(args.get("chat") or "")
    queued = QUEUE_ID.search(reply)
    task = re.search(r"\bTask: (TASK-\d+|[0-9a-f-]{36})\b", reply)
    outcome = "failed"
    expected = "connector retry or owner review"
    status_line = reply.splitlines()[0] if reply else ""
    if status_line.startswith(("Started ", "Delivered")):
        outcome, expected = "accepted", "next chat step"
    elif status_line.lower().startswith("queued") or "is QUEUED" in status_line or receipt:
        outcome, expected = "queued", "queue release or message receipt"
    key = receipt.get("id") or queue_id or (queued[1].rstrip(".") if queued else uuid.uuid4().hex)
    row = {
        "chat_id": cid, "continuation_chain": [cid] if cid else [], "task": task[1] if task else args.get("task", ""),
        "title": short(str(args.get("title") or ""), 100), "asked": short(str(args.get("message") or args.get("prompt") or "")),
        "requested_at": started, "state": outcome, "last_step_at": None, "expected_next_signal": expected,
        "last_push": None, "verb": verb,
    }
    with update(path or directory() / "status.json") as state:
        requests = state.setdefault("requests", {})
        previous = requests.get(key, {})
        if outcome == "queued" and previous.get("state") in {"accepted", "failed"}:
            row = {**previous}
        row["requested_at"] = min(previous.get("requested_at", started), started)
        if previous:
            row["asked"] = previous["asked"]
            row["task"] = row["task"] or previous["task"]
        requests[key] = row
        cutoff = started - KEEP_SECONDS
        state["requests"] = {rid: item for rid, item in requests.items() if item["requested_at"] >= cutoff}


def record_best_effort(*args, **kwargs) -> None:
    """A full disk or unreadable status must never turn a delivery into a failure."""
    try:
        record_request(*args, **kwargs)
    except (OSError, ValueError, KeyError, TypeError) as error:
        print(f"chat coordinator status: {type(error).__name__}", flush=True)
