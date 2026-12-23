"""Rule A (owner, 23 Dec): while a weekly reset is left, no usage restriction; otherwise rule C."""
from __future__ import annotations

import json
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import claude_weekly_model  # noqa: E402
import owner_usage  # noqa: E402


def _iso(hours: float) -> str:
    return (datetime.now(timezone.utc) + timedelta(hours=hours)).isoformat()


def _write(tmp_path, monkeypatch, state) -> None:
    monkeypatch.setenv("OPENMATES_USAGE_GUARD_DIR", str(tmp_path))
    if state is not None:
        (tmp_path / "reset-state.json").write_text(state if isinstance(state, str) else json.dumps(state))


def _entry(**changes) -> dict:
    return {"available": True, "source": "owner-confirmed", "count": None, "valid_until": _iso(24),
            "applied_at": None, **changes}


# contract-test: tooling
@pytest.mark.parametrize("engine", ["claude", "codex"])
def test_reset_available_at_nine_percent_left_lifts_everything(tmp_path, monkeypatch, engine):
    _write(tmp_path, monkeypatch, {engine: _entry(count=1)})
    assert owner_usage.reset_unrestricted(engine)
    assert owner_usage.hard_reason(engine, 9.0, {"used": 91.0, "weekly": {"used_percent": 91},
                                                 "five_hour": {"used_percent": 91}}) == ""


# contract-test: tooling
@pytest.mark.parametrize("engine", ["claude", "codex"])
def test_one_percent_left_with_a_reset_is_still_unrestricted_until_applied(tmp_path, monkeypatch, engine):
    _write(tmp_path, monkeypatch, {engine: _entry(count=1)})
    assert owner_usage.reset_unrestricted(engine)
    _write(tmp_path, monkeypatch, {engine: _entry(count=0, applied_at=_iso(0))})
    assert not owner_usage.reset_unrestricted(engine)


# contract-test: tooling
@pytest.mark.parametrize("engine", ["claude", "codex"])
def test_one_percent_left_without_a_reset_is_rule_c(tmp_path, monkeypatch, engine):
    _write(tmp_path, monkeypatch, {engine: _entry(available=False, count=0)})
    reading = {"used": 99.0, "weekly": {"used_percent": 99}, "five_hour": {"used_percent": 99}}
    assert not owner_usage.reset_unrestricted(engine)
    assert owner_usage.hard_reason(engine, 5.0, reading)


# contract-test: tooling
def test_two_resets_stay_available_after_one_is_used(tmp_path, monkeypatch):
    _write(tmp_path, monkeypatch, {"claude": _entry(count=2)})
    assert owner_usage.reset_unrestricted("claude")
    _write(tmp_path, monkeypatch, {"claude": _entry(count=1)})
    assert owner_usage.reset_unrestricted("claude")


# contract-test: tooling
@pytest.mark.parametrize("state", [None, "not json", "[]", {"claude": "x"}, {"claude": _entry(valid_until="soon")},
                                   {"claude": _entry(valid_until=_iso(-1))},
                                   {"claude": _entry(source="scraped")}])
def test_unreadable_stale_or_unknown_source_falls_back_to_rule_c(tmp_path, monkeypatch, state):
    _write(tmp_path, monkeypatch, state)
    assert not owner_usage.reset_unrestricted("claude")
    assert owner_usage.claude_floor("") == owner_usage.DEFAULT_FLOOR
    assert owner_usage.hard_reason("claude", 5.0, {"used": 97.0})


# contract-test: tooling
def test_claude_floor_and_reserve_lift_while_a_reset_is_left(tmp_path, monkeypatch):
    _write(tmp_path, monkeypatch, {"claude": _entry()})
    assert owner_usage.claude_floor("") == 0.0
    assert not claude_weekly_model.reserve_active(
        record={"used": 99.0, "resets_at": _iso(30)})


# contract-test: tooling
def test_codex_exhausted_routes_to_opus_not_sonnet_with_a_claude_reset(tmp_path, monkeypatch):
    _write(tmp_path, monkeypatch, {"claude": _entry()})
    codex = {"known": True, "weekly": {"used_percent": 100}, "five_hour": {"used_percent": 100}}
    engine, model = claude_weekly_model.route("gpt-6.2-sol", codex_reading=codex)
    assert (engine, model) == ("claude", claude_weekly_model.OPUS_MODEL)
    _write(tmp_path, monkeypatch, {"claude": _entry(available=False)})
    assert claude_weekly_model.route("gpt-6.2-sol", codex_reading=codex) == ("claude", claude_weekly_model.SONNET_MODEL)


# contract-test: tooling
def test_time_is_checked_per_call(tmp_path, monkeypatch):
    _write(tmp_path, monkeypatch, {"claude": _entry(valid_until=_iso(1))})
    assert owner_usage.reset_unrestricted("claude")
    assert not owner_usage.reset_unrestricted("claude", now=time.time() + 2 * 3600)
