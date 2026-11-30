# contract-test-file: tooling
"""Tests for scripts/daily_focus_message.py: weekday-only sends, once per day, pause, validation."""

from __future__ import annotations

import datetime as dt
import json
import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import daily_focus_message as focus  # noqa: E402  (script module, loaded after the path insert above)

MESSAGES = [f"Day {i} focus.\nWhy it matters.\nOne action: email person {i}." for i in range(5)]


@pytest.fixture()
def data_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(focus, "DATA_DIR", tmp_path)
    monkeypatch.setattr(focus, "ROOT", tmp_path)
    monkeypatch.setattr(focus.agent_question, "record_push", lambda *a, **k: tmp_path / "log")
    monkeypatch.setenv("DISCORD_WEBHOOK_DAILY_FOCUS", "https://discord.example.org/api/webhooks/1/x")
    (tmp_path / "priorities.md").write_text("1. Income first.\n")
    return tmp_path


def fake_claude(answer: str, calls: list | None = None):
    def run(command, **kwargs):
        if calls is not None:
            calls.append(kwargs["input"])
        return subprocess.CompletedProcess(command, 0, stdout=answer, stderr="")
    return run


def poster_into(sent: list):
    def post(*, webhook_url, payload):
        sent.append(payload["content"])
        return {"message_id": str(len(sent))}
    return post


MONDAY = dt.date(2026, 11, 30)


def test_weekend_sends_nothing(data_dir):
    sent: list = []
    for day in (dt.date(2026, 11, 28), dt.date(2026, 11, 29)):
        assert "weekend" in focus.send(day, run=fake_claude("{}"), poster=poster_into(sent))
    assert sent == []


def test_send_generates_missing_week_and_sends_once(data_dir):
    calls: list = []
    sent: list = []
    run = fake_claude(json.dumps({"messages": MESSAGES}), calls)
    assert focus.send(MONDAY + dt.timedelta(days=2), run=run, poster=poster_into(sent)) == "sent Wednesday message"
    assert sent == [MESSAGES[2]]
    assert "Income first" in calls[0] and "Monday 30 Nov 2026" in calls[0]
    assert focus.send(MONDAY + dt.timedelta(days=2), run=run, poster=poster_into(sent)) == "Wednesday already sent"
    assert len(sent) == 1


def test_pause_skips_until_date_inclusive(data_dir):
    sent: list = []
    focus.week_file(MONDAY).write_text(json.dumps({"messages": dict(zip(focus.WEEKDAYS, MESSAGES)), "sent": {}}))
    (data_dir / "paused-until").write_text("2026-12-01\n")
    assert "paused" in focus.send(dt.date(2026, 12, 1), poster=poster_into(sent))
    assert focus.send(dt.date(2026, 12, 2), poster=poster_into(sent)) == "sent Wednesday message"


def test_refresh_keeps_sent_record(data_dir):
    path = focus.week_file(MONDAY)
    path.write_text(json.dumps({"messages": {}, "sent": {"Monday": {"id": "1"}}}))
    focus.refresh(MONDAY, fake_claude("ok " + json.dumps({"messages": MESSAGES})))
    data = json.loads(path.read_text())
    assert data["sent"] == {"Monday": {"id": "1"}} and data["messages"]["Friday"] == MESSAGES[4]


@pytest.mark.parametrize("bad", [MESSAGES[:4], ["one line"] * 5, ["\n".join(["x"] * 7)] * 5])
def test_invalid_answers_fail_loudly(data_dir, bad):
    with pytest.raises(focus.FocusError):
        focus.refresh(MONDAY, fake_claude(json.dumps({"messages": bad})))


def test_missing_webhook_fails(data_dir, monkeypatch):
    for key in focus.WEBHOOK_KEYS:
        monkeypatch.delenv(key, raising=False)
    with pytest.raises(focus.FocusError):
        focus.post("hello", root=data_dir, poster=poster_into([]))
