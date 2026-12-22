#!/usr/bin/env python3
# contract-test-file: tooling
"""Quiet hours hold Discord pushes; the 10:30 briefing and weekday 19:30 summary send one message per project."""

import io
import json
import sys
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))

import discord_digest as digest  # noqa: E402
import discord_digest_ai as ai  # noqa: E402
import discord_quiet  # noqa: E402
import notification_log  # noqa: E402

BERLIN = ZoneInfo("Europe/Berlin")
REAL_CONNECTOR_DIR = discord_quiet.DEVMCP_DIR
URL = "https://discord.com/api/webhooks/1/token"


def at(day: str, hhmm: str) -> float:
    return datetime.fromisoformat(f"{day}T{hhmm}:00").replace(tzinfo=BERLIN).timestamp()


TUE_2100, TUE_1100, TUE_1930 = at("2026-12-22", "21:00"), at("2026-12-22", "11:00"), at("2026-12-22", "19:30")
WED_1030 = at("2026-12-23", "10:30")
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


def ok_post(**kwargs):
    return {"message_id": "1"}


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


def hold_overnight():
    for text in ("[OpenMates] Fix — ❓ Which plan?", "[OpenMates] Fix — ✅ done", "[Example Shop] App — ✅ built",
                 "✅ **OpenDates** · site live", "disk alert, no project"):
        discord_quiet.hold_message(text, None, "t", now=at("2026-12-22", "22:00"))


def fake_complete(system, prompt, log=print):
    return "summary of " + prompt.splitlines()[0], "claude"


def run(mode, now, **kwargs):
    return digest.run(mode, now, complete=fake_complete, post=ok_post, webhook=lambda root: URL, **kwargs)


def test_morning_briefing_groups_one_message_per_project():
    hold_overnight()
    sent = []
    result = digest.run("morning", WED_1030, complete=fake_complete, webhook=lambda root: URL,
                        post=lambda **k: sent.append(k["payload"]["content"]) or {"message_id": "1"})
    assert sorted(result["sent"]) == ["Dev server", "Example Shop", "OpenDates", "OpenMates"]
    assert len(sent) == 4 and sum("**OpenMates**" in m for m in sent) == 1
    assert all("Morning briefing" in m for m in sent)


def test_morning_briefing_tells_each_entry_once():
    hold_overnight()
    assert len(run("morning", WED_1030)["sent"]) == 4
    assert run("morning", WED_1030 + 60, force=True)["sent"] == {}


def test_briefing_never_runs_inside_quiet_hours():
    hold_overnight()
    assert "quiet" in digest.run("morning", TUE_2100, complete=fake_complete)["skipped"]


def test_evening_summary_runs_monday_to_friday_only():
    notification_log.record("t", "[OpenMates] Fix — ✅ done", destination="discord", delivered=True, now=TUE_1930 - 3600)
    notification_log.record("t", "[OpenMates] Fix — ✅ done", destination="discord", delivered=True, now=SAT_1930 - 3600)
    assert list(run("evening", TUE_1930)["sent"]) == ["OpenMates"]
    assert "Monday to Friday" in run("evening", SAT_1930)["skipped"]
    assert "Monday to Friday" in run("evening", at("2026-12-27", "19:30"))["skipped"]


def test_evening_summary_skips_projects_without_activity_and_runs_once_a_day():
    assert run("evening", at("2026-12-21", "19:30"))["sent"] == {}  # Monday: nothing happened, no message
    notification_log.record("t", "[Example Shop] a — ✅", destination="discord", delivered=True, now=TUE_1930 - 60)
    assert list(run("evening", TUE_1930)["sent"]) == ["Example Shop"]
    assert "already ran" in run("evening", TUE_1930)["skipped"]


def test_failed_post_leaves_entries_for_the_next_run():
    hold_overnight()
    failed = digest.run("morning", WED_1030, complete=fake_complete, post=lambda **k: None, webhook=lambda r: URL)
    assert len(failed["failed"]) == 4
    assert len(run("morning", WED_1030 + 60)["sent"]) == 4


class Reply(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False


def test_claude_failure_falls_back_to_gemini(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "a" * 20)
    monkeypatch.setenv("GEMINI_API_KEY", "g" * 20)
    seen = []

    def opener(request, timeout=0):
        seen.append(request.full_url)
        if "anthropic" in request.full_url:
            raise urllib.error.HTTPError(request.full_url, 400, "credit balance too low", {}, None)
        return Reply(json.dumps({"candidates": [{"content": {"parts": [{"text": "from gemini"}]}}]}).encode())

    text, provider = ai.complete("s", "p", claude=lambda s, p: ai.ask_claude(s, p, opener=opener),
                                 gemini=lambda s, p: ai.ask_gemini(s, p, opener=opener), log=lambda m: None)
    assert (text, provider) == ("from gemini", "gemini")
    assert "anthropic" in seen[0] and "generativelanguage" in seen[1]


def test_claude_answer_is_used_when_it_works(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "a" * 20)

    def opener(request, timeout=0):
        return Reply(json.dumps({"content": [{"type": "text", "text": "from claude"}]}).encode())

    text, provider = ai.complete("s", "p", claude=lambda s, p: ai.ask_claude(s, p, opener=opener),
                                 gemini=lambda s, p: pytest.fail("no fallback expected"))
    assert (text, provider) == ("from claude", "claude")


def test_both_providers_failing_gives_a_plain_list_not_silence():
    hold_overnight()

    def broken(system, prompt, log=print):
        raise ai.SummaryUnavailable("both failed")

    result = digest.run("morning", WED_1030, complete=broken, dry_run=True)
    assert "Automatic summary unavailable" in result["dry_run"]["OpenMates"]


def test_evening_summary_adds_the_dev_server_load_line_when_available(monkeypatch):
    notification_log.record("t", "[OpenMates] a — ✅", destination="discord", delivered=True, now=TUE_1930 - 60)
    monkeypatch.setattr(digest, "load_line", lambda: "Dev server load (24 h): calm.")
    sent = run("evening", TUE_1930)["sent"]
    assert sorted(sent) == ["Dev server", "OpenMates"] and sent["Dev server"].endswith("Dev server load (24 h): calm.")


def test_missing_devhost_binary_leaves_the_line_out(monkeypatch, tmp_path):
    monkeypatch.setattr(digest, "DEVHOST", str(tmp_path / "missing"))
    assert digest.load_line() == ""
