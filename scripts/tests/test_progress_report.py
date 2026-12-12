# contract-test-file: tooling
"""Tests for scripts/progress_report.py: live run, splitting, last-report bookkeeping, loud failures."""

from __future__ import annotations

import datetime as dt
import json
import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import progress_report as report  # noqa: E402  (script module, loaded after the path insert above)

GOOD = "**1. Garden**\nNone.\n\n**2. Kitchen**\nNone.\n\n**3. Library**\nX."


@pytest.fixture()
def data_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(report.focus, "DATA_DIR", tmp_path)
    monkeypatch.setattr(report, "ROOT", tmp_path)
    monkeypatch.setattr(report.focus.agent_question, "record_push", lambda *a, **k: tmp_path / "log")
    monkeypatch.setenv("DISCORD_WEBHOOK_DAILY_FOCUS", "https://discord.example.org/api/webhooks/1/x")
    (tmp_path / "report-rules.md").write_text("Garden, Kitchen, Library.\n")
    (tmp_path / "priorities.md").write_text("Garden first.\n")
    return tmp_path


def fake_claude(answer: str, code: int = 0, prompts: list | None = None):
    def run(command, **kwargs):
        if prompts is not None:
            prompts.append(kwargs["input"])
        return subprocess.CompletedProcess(command, code, stdout=answer, stderr="")
    return run


def test_run_posts_and_records_last_report(data_dir):
    sent: list = []
    prompts: list = []
    log = data_dir / "logs" / "agent-questions" / "pushes.jsonl"
    log.parent.mkdir(parents=True)
    now = dt.datetime.now().timestamp()
    log.write_text(json.dumps({"ts": now, "at": "2026-11-30T10:00Z", "kind": "done", "text": "Video published"}) + "\n"
                   + json.dumps({"ts": now, "source": "daily_focus", "text": "focus msg"}) + "\n")
    result = report.run_report(run=fake_claude(GOOD, prompts=prompts),
                               poster=lambda **kw: sent.append(kw["payload"]["content"]) or {"message_id": "1"})
    assert result == "sent progress report"
    assert "Video published" in prompts[0] and "focus msg" not in prompts[0]
    assert sent[0].startswith("📊 Progress report") and "Kitchen" in sent[0] and "Garden first" in prompts[0]
    assert (data_dir / "progress-report-last").is_file()


def test_failed_model_run_sends_nothing(data_dir):
    sent: list = []
    with pytest.raises(report.ReportError):
        report.run_report(run=fake_claude("", code=1), poster=lambda **kw: sent.append(kw) or {"message_id": "1"})
    assert sent == [] and not (data_dir / "progress-report-last").exists()


def test_split_keeps_parts_under_limit():
    text = "\n\n".join(["a" * 900] * 5)
    parts = report.split(text)
    assert len(parts) == 3 and all(len(part) <= report.PART_CHARS for part in parts)


def test_missing_private_rules_fail_loudly(data_dir):
    (data_dir / "report-rules.md").unlink()
    with pytest.raises(report.ReportError):
        report.run_report(run=fake_claude(GOOD), poster=lambda **kw: {"message_id": "1"})
