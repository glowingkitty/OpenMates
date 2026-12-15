#!/usr/bin/env python3
"""Install the status hook into the private dev connector on this host."""

import argparse
import os
import tempfile
from pathlib import Path

import claude_idle_chats

FINISH = '''    if verb == "send_message" and (issued := receipts.take_last()):
        reply["receipt"] = issued  # the connector server stores it so verify survives a broker restart
    return reply
'''
HOOK = '''    issued = receipts.take_last() if verb == "send_message" else None
    if issued:
        reply["receipt"] = issued  # the connector server stores it so verify survives a broker restart
    if verb in GATED_VERBS:
        _record_chat_coordinator_request(verb, clean, text, started, issued)
    return reply
'''
FUNCTION = '''def _record_chat_coordinator_request(verb, args, text, started, receipt=None, **kwargs):
    from broker.coordinator_link import record
    record(verb, args, text, started, receipt, **kwargs)


'''
LINK = '''"""Record owner requests without changing connector delivery or queue policy."""

from . import repo


def record(*args, **kwargs):
    repo.import_scripts()
    try:
        from chat_coordinator_state import record_best_effort
    except ImportError as error:
        print(f"chat coordinator status: {type(error).__name__}", flush=True)
        return
    record_best_effort(*args, **kwargs)
'''
GATE = '''        build_gate.enqueue(verb, result["args"], result["reason"], mode)
        result["reply"] = build_gate.message(result, verb)
'''
GATE_HOOK = '''        entry = build_gate.enqueue(verb, result["args"], result["reason"], mode)
        result["reply"] = build_gate.message(result, verb)
        result["reply"] += f" Queue id {entry['id']}."
'''
QUEUED_AT = '''    entry = {"verb": verb, "args": args, "mode": mode, "reason": reason, "queued": now,
'''
QUEUED_ID = '''    entry = {"id": secrets.token_hex(4), "verb": verb, "args": args, "mode": mode, "reason": reason, "queued": now,
'''
RELEASE = '''    retrying = entry["verb"] == "send_message" and reply.endswith("The connector will retry automatically.")
'''
RELEASE_HOOK = '''    from .coordinator_link import record
    record(entry["verb"], args, reply, now, queue_id=entry.get("id", ""))
''' + RELEASE
GATE_RELEASE = '''        log({"verb": entry["verb"], "target": (args.get("title") or args.get("chat", ""))[:80], "outcome": "released",
'''
GATE_RELEASE_HOOK = '''        from .coordinator_link import record
        record(entry["verb"], args, str(reply), now, queue_id=entry.get("id", ""))
''' + GATE_RELEASE
CODEX_STATUS = '''    """Running Codex chats as live entries (Codex has no status file: recent session writes mean working)."""'''
CODEX_STATUS_NEW = '''    """Running Codex chats with status from the last real turn boundary."""'''
MTIME = '''        source = codex_chats.rollout_path(str(record.get("thread_id") or ""))
        written = source.stat().st_mtime if source else 0.0
'''
TURN = '''        written, turn = codex_chats.turn_activity(cid)
'''
SLOT_STATE = '''                e.update(fields)
        done = [e for e in entries if e["state"] in ("started", "failed")]
'''
SLOT_HOOK = '''                e.update(fields)
                if fields.get("state") in ("started", "failed"):
                    from .coordinator_link import record
                    result = e.get("result", "")
                    reply = f"Started queued chat: {result}" if e["state"] == "started" else f"Not started: {result}"
                    record("start_chat", e, reply, time.time(), queue_id=entry_id)
        done = [e for e in entries if e["state"] in ("started", "failed")]
'''


def replace_once(text: str, before: str, after: str) -> str:
    if after in text:
        return text
    if text.count(before) != 1:
        raise ValueError(f"Connector source moved near {before.splitlines()[0]!r}")
    return text.replace(before, after, 1)


def broker_source(source: str) -> str:
    for before, after in ((FINISH, HOOK), (GATE, GATE_HOOK), ("class Handler(socketserver.StreamRequestHandler):",
                                                           FUNCTION + "class Handler(socketserver.StreamRequestHandler):")):
        source = replace_once(source, before, after)
    return source


def gate_source(source: str) -> str:
    # Older build-gate requests have no id. New requests share an id with the status file.
    source = replace_once(source, QUEUED_AT, QUEUED_ID)
    source = replace_once(source, "import subprocess\n", "import secrets\nimport subprocess\n")
    return replace_once(source, GATE_RELEASE, GATE_RELEASE_HOOK)


def schedule_source(source: str) -> str:
    return replace_once(source, RELEASE, RELEASE_HOOK)


def chats_source(source: str) -> str:
    source = replace_once(source, CODEX_STATUS, CODEX_STATUS_NEW)
    source = replace_once(source, MTIME, TURN)
    source = replace_once(source, 'status": "busy" if time.time() - written < CODEX_BUSY_SECONDS else "idle"',
                          'status": "busy" if turn == "working" else "idle"')
    return replace_once(source, "CODEX_BUSY_SECONDS = 90  # a Codex chat whose session file moved this recently is working\n",
                        "# Codex turn states come from the native rollout, including completion and interruption.\n")


def install(root: Path, *, check: bool) -> bool:
    targets = {"broker_server.py": broker_source, "broker/build_gate.py": gate_source,
               "broker/schedule.py": schedule_source, "broker/chats.py": chats_source,
               "broker/chat_queue.py": lambda text: replace_once(text, SLOT_STATE, SLOT_HOOK)}
    changes = {}
    for name, transform in targets.items():
        path = root / name
        original = path.read_text()
        updated = transform(original)
        compile(updated, str(path), "exec")
        if updated != original:
            changes[path] = updated
    link = root / "broker" / "coordinator_link.py"
    if not link.exists() or link.read_text() != LINK:
        changes[link] = LINK
    if not check:
        for path, updated in changes.items():
            with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as copy:
                current = Path(copy.name)
                copy.write(updated)
            os.chmod(current, path.stat().st_mode & 0o777 if path.exists() else 0o644)
            current.replace(path)
    return bool(changes)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--connector", type=Path, default=claude_idle_chats.canonical_root().parent / "openmates-dev-mcp")
    args = parser.parse_args()
    changed = install(args.connector, check=args.check)
    if args.check:
        print("Connector hook needs installation" if changed else "Connector hook installed")
    else:
        print("Connector hook installed. Restart the dev broker to load it." if changed else "Connector hook already installed")
    return int(args.check and changed)


if __name__ == "__main__":
    raise SystemExit(main())
