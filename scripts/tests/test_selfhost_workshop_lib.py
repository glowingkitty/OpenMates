# contract-test-file: tooling
"""Unit tests for the pure helpers of scripts/selfhost_workshop_lib.py (no sandbox needed)."""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import selfhost_workshop_lib as lib  # noqa: E402


def test_docs_commands_parse_in_order():
    commands = lib.workshop_commands()
    assert commands[0] == "npm install -g openmates"
    assert any("server start" in c for c in commands) and any("server stop" in c for c in commands)


def test_docs_drift_is_detected():
    with pytest.raises(ValueError):
        lib.workshop_commands("## Before the workshop\n- [ ] `docker info`\n\n## Next\n")


def test_memory_parsing_and_peak():
    assert lib.parse_mib("1.5GiB") == 1536
    samples = lib.parse_samples('{"t":1,"mib":{"a":100,"b":50}}\nnoise\n{"t":3,"mib":{"a":80,"b":90}}')
    total, per = lib.peak(samples)
    assert total == 170 and per == {"a": 100, "b": 90}


def test_timings():
    assert lib.timings("x\nTIMING start_s=42\n") == {"start_s": 42}
