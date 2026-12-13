# contract-test-file: infrastructure
"""Warm turns reuse a byte-identical cached system prefix and cached history."""
from backend.apps.ai.llm_providers.anthropic_direct_api import _cache_layout
from backend.apps.ai.llm_providers.anthropic_shared import _prepare_messages_for_anthropic

STABLE = "stable rules and project instructions. " * 200


def _build(clock: str, history: list[dict]) -> tuple:
    messages = [{"role": "system", "content": f"{STABLE}\n\nClock: {clock}"}, *history]
    return _prepare_messages_for_anthropic(messages, STABLE)


def _first_hash(system: list) -> str:
    layout = _cache_layout({"system": system, "messages": []}, False)
    return layout.split("system=[")[1].split("]")[0].split()[0]


def test_clock_change_keeps_cached_system_prefix_identical() -> None:
    first, _ = _build("12:00", [{"role": "user", "content": "edit a"}])
    second, _ = _build("12:01", [{"role": "user", "content": "edit b"}])
    assert first[0] == second[0] and "cache_control" in first[0]
    assert first[1] != second[1] and "cache_control" not in first[1]
    assert _first_hash(first) == _first_hash(second)


def test_history_before_newest_message_gets_one_breakpoint() -> None:
    history = [
        {"role": "user", "content": "short"},
        {"role": "assistant", "content": "ok"},
        {"role": "user", "content": "next"},
    ]
    system, messages = _build("12:00", history)
    marked = [i for i, m in enumerate(messages)
              if isinstance(m["content"], list) and any("cache_control" in b for b in m["content"])]
    assert marked == [1]
    total = sum("cache_control" in b for b in system) + len(marked)
    assert total <= 4


def test_single_message_gets_no_history_breakpoint() -> None:
    _, messages = _build("12:00", [{"role": "user", "content": "hi"}])
    assert messages[0]["content"] == "hi"
