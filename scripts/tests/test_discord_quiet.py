#!/usr/bin/env python3
# contract-test-file: tooling
"""Quiet hours hold Discord pushes; the 10:30 briefing and weekday 19:30 summary send one message per project."""

import json
import sys
import urllib.request
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))

import discord_quiet  # noqa: E402
import notification_log  # noqa: E402

BERLIN = ZoneInfo("Europe/Berlin")
REAL_CONNECTOR_DIR = discord_quiet.DEVMCP_DIR
URL = "https://discord.com/api/webhooks/1/token"


def at(day: str, hhmm: str) -> float:
    return datetime.fromisoformat(f"{day}T{hhmm}:00").replace(tzinfo=BERLIN).timestamp()


TUE_2100, TUE_1100, TUE_1930 = at("2026-12-22", "21:00"), at("2026-12-22", "11:00"), at("2026-12-22", "19:30")
SAT_1930 = at("2026-12-26", "19:30")


def discord_request(text: str) -> urllib.request.Request:
    return urllib.request.Request(URL, data=json.dumps({"content": text}).encode(),
                                  headers={"Content-Type": "application/json"}, method="POST")


POLICY_COPY = """
from datetime import datetime, time as wall_time
from time import time
from zoneinfo import ZoneInfo
BERLIN = ZoneInfo("Europe/Berlin")
START, END = wall_time(20, 0), wall_time(10, 30)
EVENING_SUMMARY_AT, EVENING_SUMMARY_WEEKDAYS = wall_time(19, 30), (0, 1, 2, 3, 4)
def active(now=None):
    local = datetime.fromtimestamp(time() if now is None else now, BERLIN).time()
    return local >= START or local < END
def evening_summary_day(now=None):
    return datetime.fromtimestamp(time() if now is None else now, BERLIN).weekday() in EVENING_SUMMARY_WEEKDAYS
"""


@pytest.fixture(autouse=True)
def store(tmp_path, monkeypatch):
    """A private notification store and a copy of the connector's policy (the connector checkout is not in CI)."""
    monkeypatch.setenv("OPENMATES_NOTIFICATION_DIR", str(tmp_path / "store"))
    policy_dir = tmp_path / "connector"
    policy_dir.mkdir()
    (policy_dir / "quiet_hours.py").write_text(POLICY_COPY)
    monkeypatch.setattr(discord_quiet, "DEVMCP_DIR", policy_dir)
    monkeypatch.setattr(discord_quiet, "_policy", None)
    return tmp_path


@pytest.mark.skipif(not (REAL_CONNECTOR_DIR / "quiet_hours.py").is_file(), reason="connector checkout not present")
def test_real_connector_policy_agrees_with_the_copy_used_here(monkeypatch):
    monkeypatch.setattr(discord_quiet, "DEVMCP_DIR", REAL_CONNECTOR_DIR)
    monkeypatch.setattr(discord_quiet, "_policy", None)
    assert discord_quiet.is_quiet(TUE_2100) and not discord_quiet.is_quiet(TUE_1100)
    assert discord_quiet.policy().evening_summary_day(TUE_1930) and not discord_quiet.policy().evening_summary_day(SAT_1930)


def held_entries():
    return [e for e in notification_log.entries() if e.get("held")]



def test_notification_at_21_is_queued_not_sent():
    response = discord_quiet.hold_request(discord_request("[OpenMates] Chat — ✅ done"), "test", now=TUE_2100)
    assert response is not None
    body = json.loads(response.read())
    assert body["id"].startswith(discord_quiet.HELD_PREFIX) and body["held"]
    (entry,) = held_entries()
    assert entry["text"] == "[OpenMates] Chat — ✅ done" and entry["delivered"] is False


def test_notification_at_11_goes_out_immediately():
    assert discord_quiet.hold_request(discord_request("hello"), "test", now=TUE_1100) is None
    assert notification_log.entries() == []


def test_wrapped_urlopen_holds_and_does_not_call_the_network(monkeypatch):
    calls = []
    monkeypatch.setattr(urllib.request, "urlopen", lambda *a, **k: calls.append(a))
    discord_quiet.install()
    monkeypatch.setattr(discord_quiet, "is_quiet", lambda now=None: True)
    with urllib.request.urlopen(discord_request("[OpenMates] x — hi"), timeout=5) as held:
        assert json.loads(held.read())["held"]
    assert calls == []
    monkeypatch.setattr(discord_quiet, "is_quiet", lambda now=None: False)
    urllib.request.urlopen("https://example.org/")
    assert len(calls) == 1


def test_held_request_is_not_logged_as_delivered_again():
    request = discord_request("[OpenMates] x — hi")
    assert discord_quiet.hold_request(request, "test", now=TUE_2100) is not None
    assert notification_log.record_request(request, "test") == ""
    assert len(notification_log.entries()) == 1


def test_held_pushes_are_listed_by_kind_held():
    discord_quiet.hold_message("[OpenMates] a — ❓ question", None, "t", now=TUE_2100)
    notification_log.record("t", "sent", destination="discord", delivered=True)
    assert [e["preview"] for e in notification_log.list_notifications(kind="held")] == ["[OpenMates] a — ❓ question"]


def test_policy_unavailable_sends_instead_of_losing(monkeypatch, tmp_path):
    monkeypatch.setattr(discord_quiet, "DEVMCP_DIR", tmp_path / "missing")
    monkeypatch.setattr(discord_quiet, "_policy", None)
    assert discord_quiet.hold_message("x", None, "t", now=TUE_2100) == ""


def service(tmp_path, monkeypatch, code: int):
    """A stand-in for the owner-message service that answers with `code` and records what it was asked."""
    asked = tmp_path / "asked.json"
    binary = tmp_path / "devhost"
    binary.write_text(f"#!/bin/sh\ncat > {asked}\nexit {code}\n")
    binary.chmod(0o755)
    monkeypatch.setattr(discord_quiet, "DEVHOST", binary)
    monkeypatch.delenv("DEVHOST_NOTIFY_SERVICE", raising=False)
    return asked


def test_a_notice_the_service_keeps_back_is_not_sent(tmp_path, monkeypatch):
    asked = service(tmp_path, monkeypatch, 1)
    calls = []
    monkeypatch.setattr(urllib.request, "urlopen", lambda *a, **k: calls.append(a))
    discord_quiet.install()
    monkeypatch.setattr(discord_quiet, "is_quiet", lambda now=None: False)
    request = discord_request("[OpenMates] chat (b4b9829b) is waiting at a dialog")
    with urllib.request.urlopen(request, timeout=5) as kept:
        assert json.loads(kept.read())["held"]
    assert calls == []
    assert json.loads(asked.read_text())["text"].startswith("[OpenMates] chat")
    assert notification_log.record_request(request, "test") == ""


def test_a_notice_the_service_lets_pass_is_sent(tmp_path, monkeypatch):
    service(tmp_path, monkeypatch, 0)
    assert discord_quiet.kept_back(discord_request("Production email is failing"), "prod_email_health") is None


def test_without_the_service_the_notice_is_sent(tmp_path, monkeypatch):
    monkeypatch.setattr(discord_quiet, "DEVHOST", tmp_path / "missing")
    assert discord_quiet.kept_back(discord_request("hello"), "test") is None


def test_the_service_own_sending_is_not_asked_again(tmp_path, monkeypatch):
    asked = service(tmp_path, monkeypatch, 1)
    monkeypatch.setenv("DEVHOST_NOTIFY_SERVICE", "1")
    assert discord_quiet.kept_back(discord_request("✅ done"), "notify-marco") is None
    assert not asked.exists()


def test_other_requests_never_reach_the_service(tmp_path, monkeypatch):
    asked = service(tmp_path, monkeypatch, 1)
    assert discord_quiet.kept_back(urllib.request.Request("https://example.org/"), "test") is None
    assert not asked.exists()
