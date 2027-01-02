#!/usr/bin/env python3
# contract-test-file: tooling
"""Connector escalations carry the full question (--details) and its digest goes out as a notice (owner, 29 Nov)."""

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import agent_question as aq  # noqa: E402
from test_agent_question import args, no_model  # noqa: E402,F401


@pytest.fixture(autouse=True)
def _gate_off(monkeypatch):
    monkeypatch.setattr(aq, "_gate", lambda payload: {"action": "send", "message": ""})
    monkeypatch.setattr(aq, "_gate_open", lambda: 0.0)


@pytest.fixture
def root(tmp_path, monkeypatch):
    for key in aq.WEBHOOK_KEYS:
        monkeypatch.delenv(key, raising=False)
    monkeypatch.delenv("CLAUDE_CHAT_TITLE", raising=False)
    monkeypatch.setattr(aq, "shorten_with_model", no_model)
    (tmp_path / ".claude").mkdir()
    (tmp_path / ".claude/sessions.json").write_text(json.dumps({"sessions": {}}))
    return tmp_path


def test_details_go_below_the_short_line_and_do_not_count_toward_the_limit(root):
    details = "Options:\n1. Yes, create them (recommended)\n2. No\nBlocked: the smoke test. " + "more words " * 40
    text = aq.send(args(dry_run=True, question="Create 2 smoke accounts on staging?", recommendation="yes",
                        details=details), root, "chat-1", 1000.0, post=lambda **_: pytest.fail("posted"))
    first, _, rest = text.partition("\n")
    assert first.startswith("[Unknown project] unnamed chat — ❓") and "smoke accounts" in first and "Options" not in first
    assert rest.startswith("Options:\n1. Yes, create them (recommended)")


def test_notice_posts_plain_info_and_sets_no_chat_marker(root, monkeypatch):
    monkeypatch.setattr(aq, "webhook", lambda _root: "https://example.org/hook")
    sent = []
    message = aq.send_notice(root, "Auto-answered 1 low-risk question: smoke accounts -> Yes.", 5.0,
                             post=lambda **kw: sent.append(kw) or {"id": "1"}, sleep=lambda _: None)
    assert message.startswith(aq.NOTICE) and sent[0]["payload"]["content"] == message
    assert message.endswith("Nothing to do.")
    logged = [json.loads(line) for line in (root / aq.PUSH_LOG).read_text().splitlines()]
    assert logged[-1]["kind"] == "notice" and logged[-1]["chat_id"] == ""


@pytest.mark.parametrize("text", ["", "✅ Finished the build.", "❓ Deploy now?"])
def test_notice_refuses_empty_done_or_question_text(root, monkeypatch, text):
    monkeypatch.setattr(aq, "webhook", lambda _root: pytest.fail("posted"))
    with pytest.raises(aq.QuestionError):
        aq.send_notice(root, text, 5.0)


def test_chat_cannot_bypass_the_push_policy_with_an_automated_notice(root, monkeypatch, capsys):
    monkeypatch.setenv("CLAUDE_CODE_SESSION_ID", "chat-1")
    monkeypatch.setattr(aq, "send_notice", lambda *_: pytest.fail("posted"))
    assert aq.main(["notice", "--text", "Step two is complete."]) == 1
    assert "Use the Task or chat for progress" in capsys.readouterr().err


def test_a_dropped_notice_posts_and_logs_nothing(root, monkeypatch):
    monkeypatch.setattr(aq, "webhook", lambda _root: "https://example.org/hook")
    monkeypatch.setattr(aq, "_gate", lambda payload: {"action": "drop", "reason": "quiet hours"})
    message = aq.send_notice(root, "Auto-answered 1 question.", 5.0, post=lambda **_: pytest.fail("posted"),
                             sleep=lambda _: None)
    assert message.startswith(aq.NOTICE) and not (root / aq.PUSH_LOG).exists()
