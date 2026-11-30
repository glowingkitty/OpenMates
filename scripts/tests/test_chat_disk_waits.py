# contract-test-file: tooling
"""Chats held by the disk coordinator: full cleanup after 15 min, one alert only if cleanup can't free enough.

Synthetic reduction of 30 Nov 2026: the Apple performance chat's CI source and result requests
waited 5+ hours in the disk ledger (task_id empty) and nothing reacted."""

import sqlite3
import sys
from contextlib import contextmanager
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import chat_disk_waits as disk_waits
import disk_coordinator_state

CHAT = "c9007d72-27f0-47c2-a395-63eda599e2b3"
OTHER = "194db4b7-9323-4fe2-98b1-28e57dfe8085"
T0 = 1_796_000_000.0
REASON = ("Waiting for disk capacity: 601710592 additional bytes needed; free=10240565248, committed=0, "
          "protected=0, ceiling=100.0%, inodes=14205023")


class Ledger:
    def __init__(self, path: Path):
        self.path, self.dead = path, set()
        with sqlite3.connect(path) as db:
            db.executescript(disk_coordinator_state.SCHEMA)

    @contextmanager
    def db(self):
        connection = sqlite3.connect(self.path)
        connection.row_factory = sqlite3.Row
        try:
            yield connection
            connection.commit()
        finally:
            connection.close()

    def owner_dead(self, row):
        return row["id"] in self.dead

    def wait(self, identity, thread, created, reason=REASON, state="waiting"):
        with self.db() as db:
            db.execute("INSERT INTO requests(id,repository,filesystem,thread,task_id,operation,amount,outstanding,"
                       "min_free,max_percent,min_inodes,pid,start,state,created_at,updated_at,reason) "
                       "VALUES (?,'/repo','fs',?,'','ci-source:9795',1,1,1,100,1,1,'1',?,?,?,?)",
                       (identity, thread, state, created, created, reason))

    def grant(self, identity):
        with self.db() as db:
            db.execute("UPDATE requests SET state='granted' WHERE id=?", (identity,))


def run(tmp_path, ledger, now, cleanups, sent, notify=True):
    return disk_waits.check(tmp_path, now, coordinator=ledger, notify=notify,
                            queue_cleanup=lambda: cleanups.append(now) or True,
                            send=lambda text, chats: sent.append((text, chats)) or True)


def test_wait_over_15_minutes_triggers_full_cleanup_and_alerts_only_if_it_fails(tmp_path):
    ledger, cleanups, sent = Ledger(tmp_path / "ledger.sqlite3"), [], []
    ledger.wait("source", CHAT, T0)  # no Task id, as in the real ledger
    ledger.wait("done", OTHER, T0, reason="", state="complete")
    run(tmp_path, ledger, T0 + 14 * 60, cleanups, sent)
    assert cleanups == [] and sent == []  # a short wait is ordinary admission
    state = run(tmp_path, ledger, T0 + 15 * 60, cleanups, sent)
    assert cleanups == [T0 + 15 * 60] and sent == [] and state["chats"] == [CHAT]
    run(tmp_path, ledger, T0 + 20 * 60, cleanups, sent)
    assert len(cleanups) == 1  # at most one full cleanup per 15 minutes
    run(tmp_path, ledger, T0 + 30 * 60, cleanups, sent)
    assert len(cleanups) == 2 and len(sent) == 1  # still waiting after cleanup: it could not free enough
    text, chats = sent[0]
    assert text.startswith("1 chat waited 30 min for disk space; full cleanup ran but did not free enough")
    assert "0.6 GB more needed, 10.2 GB free" in text and chats == [CHAT] and len(text) < 160
    for minute in (45, 60, 300):
        run(tmp_path, ledger, T0 + minute * 60, cleanups, sent)
    assert len(sent) == 1  # one alert per wait spell
    ledger.grant("source")
    assert run(tmp_path, ledger, T0 + 301 * 60, cleanups, sent) == {}
    assert not (tmp_path / disk_waits.STATE_NAME).exists()  # the spell is over


def test_cleanup_that_frees_enough_never_alerts_and_dead_owners_are_ignored(tmp_path):
    ledger, cleanups, sent = Ledger(tmp_path / "ledger.sqlite3"), [], []
    ledger.wait("stale", OTHER, T0 - 86400)
    ledger.dead.add("stale")  # its chat process is gone: not a held chat
    ledger.wait("source", CHAT, T0)
    run(tmp_path, ledger, T0 + 16 * 60, cleanups, sent)
    assert len(cleanups) == 1
    ledger.grant("source")  # the cleanup freed enough
    run(tmp_path, ledger, T0 + 40 * 60, cleanups, sent)
    assert sent == [] and len(cleanups) == 1


def test_no_alert_without_notify_or_when_cleanup_could_not_be_queued(tmp_path):
    ledger, sent = Ledger(tmp_path / "ledger.sqlite3"), []
    ledger.wait("source", CHAT, T0)
    for minute in (20, 60):
        disk_waits.check(tmp_path, T0 + minute * 60, coordinator=ledger, queue_cleanup=lambda: False,
                         send=lambda text, chats: sent.append(text) or True)
    assert sent == []  # never claim "cleanup ran" when it was not queued
    run(tmp_path, ledger, T0 + 61 * 60, [], sent, notify=False)
    run(tmp_path, ledger, T0 + 90 * 60, [], sent, notify=False)
    assert sent == []
