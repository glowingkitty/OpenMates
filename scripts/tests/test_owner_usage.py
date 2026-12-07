"""The owner's usage override lifts the hard stop; his own floor still wins."""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import owner_usage  # noqa: E402 - sibling script, found through the path line above

CHAT = "1b6c7f1e-1111-4222-8333-944455556667"


# contract-test: tooling
def test_override_lifts_the_hard_stop(tmp_path, monkeypatch):
    monkeypatch.setenv("OPENMATES_USAGE_GUARD_DIR", str(tmp_path))
    reading = {"weekly": {"used_percent": 96}}
    assert owner_usage.hard_reason("codex", owner_usage.hard_floor(CHAT), reading)
    owner_usage.record(CHAT, "incident", None)
    assert owner_usage.hard_floor(CHAT) == 0
    assert not owner_usage.hard_reason("codex", owner_usage.hard_floor(CHAT), reading)
    owner_usage.record(CHAT, "", 7)
    assert owner_usage.hard_floor(CHAT) == 7
    owner_usage.record(CHAT, "again", None)
    assert owner_usage.hard_floor(CHAT) == 7
    assert owner_usage.start_floor("incident", None) == 0
    assert owner_usage.start_floor("", None) is None
