# contract-test-file: infrastructure
"""Warm Project-edit turns must share a byte-identical cached prefix.

Regression: the edit-prompt trim removed optional sections from inside the
stable prefix, the prefix then no longer matched, was dropped to "", and the
per-minute clock ended up before every message-level cache breakpoint, so the
Anthropic prompt cache was written every turn and never read.
"""

import json

from backend.apps.ai.llm_providers.anthropic_shared import (
    _map_tools_to_anthropic_format,
    _prepare_messages_for_anthropic,
)
from backend.apps.ai.processing.main_processor import (
    _project_edit_cache_prefix,
    _without_optional_project_edit_formatting,
)

OPTIONAL_KEY = "base_code_block_instruction"


def _instructions() -> dict[str, str]:
    return {
        "base_ethics_instruction": "Ethics rules. " * 200,
        "base_privacy_instruction": "Privacy rules. " * 200,
        OPTIONAL_KEY: "Code block formatting. " * 100,
        "base_url_sourcing_instruction": "URL sourcing rules. " * 100,
    }


def _build_turn(clock: str, user_text: str) -> tuple[object, list, list]:
    base = _instructions()
    stable = [
        base["base_ethics_instruction"],
        base["base_privacy_instruction"],
        base[OPTIONAL_KEY],
        base["base_url_sourcing_instruction"],
    ]
    prompt_parts = [*stable, clock]
    system_prompt = "\n\n".join(prompt_parts)
    trimmed = _without_optional_project_edit_formatting(system_prompt, prompt_parts, base)
    assert len(trimmed) < len(system_prompt)
    prefix = _project_edit_cache_prefix(trimmed, stable, base)
    tools = _map_tools_to_anthropic_format([{
        "type": "function",
        "function": {"name": "project_update_file", "description": "Update a file",
                     "parameters": {"type": "object", "properties": {"path": {"type": "string"}}}},
    }])
    messages = [
        {"role": "system", "content": trimmed},
        {"role": "user", "content": user_text},
    ]
    system, converted = _prepare_messages_for_anthropic(messages, prefix or None)
    return system, converted, tools or []


def test_trimmed_edit_prefix_is_identical_across_turns() -> None:
    sys1, _, tools1 = _build_turn("Current date and time: 2026-12-04 10:00 UTC", "Edit A")
    sys2, _, tools2 = _build_turn("Current date and time: 2026-12-04 10:07 UTC", "Edit B")
    assert isinstance(sys1, list) and isinstance(sys2, list)
    assert sys1[0]["cache_control"] == {"type": "ephemeral"}

    def cached_prefix(system: list) -> str:
        out = []
        for block in system:
            out.append(block)
            if "cache_control" in block:
                break
        return json.dumps({"tools": tools1, "system": out}, sort_keys=True)

    assert cached_prefix(sys1) == cached_prefix(sys2)
    assert json.dumps(tools1) == json.dumps(tools2)


def test_volatile_clock_lands_after_cache_marker() -> None:
    system, _, _ = _build_turn("Current date and time: 2026-12-04 10:00 UTC", "Edit A")
    assert "cache_control" in system[0]
    assert "Current date and time" not in system[0]["text"]
    assert "Current date and time" in system[1]["text"]
    assert "cache_control" not in system[1]
    # The trimmed optional section is gone from the cached prefix too.
    assert "Code block formatting." not in system[0]["text"]


def test_repeated_project_instructions_before_the_clock_are_cached() -> None:
    base = _instructions()
    stable = [base["base_ethics_instruction"], base["base_privacy_instruction"], base[OPTIONAL_KEY]]
    project_rules = "Project and app instructions repeated every edit. " * 300

    def prefix_for(clock: str) -> str:
        parts = [*stable, project_rules, clock, "Output reminder."]
        trimmed = _without_optional_project_edit_formatting("\n\n".join(parts), parts, base)
        prefix = _project_edit_cache_prefix(trimmed, stable, base, clock)
        assert trimmed.startswith(prefix)
        assert trimmed[len(prefix):].startswith(f"\n\n{clock}")
        return prefix

    first = prefix_for("Current date and time: 2026-12-04 10:00 UTC")
    assert project_rules.strip() in first
    assert first == prefix_for("Current date and time: 2026-12-04 10:07 UTC")


def test_prefix_without_a_unique_clock_keeps_the_stable_parts() -> None:
    base = _instructions()
    stable = [base["base_ethics_instruction"], base["base_privacy_instruction"]]
    prompt = "\n\n".join([*stable, "Per-turn text."])
    assert _project_edit_cache_prefix(prompt, stable, base, "Clock missing") == "\n\n".join(stable)
