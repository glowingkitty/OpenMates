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


CHAT_CONTEXT = "mate, skills and focus context for this chat. " * 200


def _build_with_chat_context(clock: str) -> tuple:
    prompt = f"{STABLE}\n\n{CHAT_CONTEXT}\n\nCurrent date and time (in user's timezone): {clock}\nUser's timezone: Europe/Berlin"
    return _prepare_messages_for_anthropic([{"role": "system", "content": prompt}, {"role": "user", "content": "hi"}], STABLE)


def test_chat_context_before_the_clock_gets_its_own_cached_block() -> None:
    first, _ = _build_with_chat_context("2026-12-19 05:13 CET")
    second, _ = _build_with_chat_context("2026-12-19 05:14 CET")
    assert [("cache_control" in block) for block in first] == [True, True, False]
    assert first[1]["text"] == second[1]["text"]
    assert first[2]["text"].startswith("\n\nCurrent date and time") and first[2]["text"] != second[2]["text"]
    assert "".join(block["text"] for block in first) == f"{STABLE}\n\n{CHAT_CONTEXT}\n\nCurrent date and time (in user's timezone): 2026-12-19 05:13 CET\nUser's timezone: Europe/Berlin"


def test_both_system_breakpoints_survive_the_four_marker_limit() -> None:
    long_turn = "a long earlier message that is cached. " * 200
    history = [{"role": "user" if i % 2 == 0 else "assistant", "content": long_turn} for i in range(6)]
    prompt = f"{STABLE}\n\n{CHAT_CONTEXT}\n\nCurrent date and time: 2026-12-19 05:13 UTC (user timezone unknown)"
    system, messages = _prepare_messages_for_anthropic([{"role": "system", "content": prompt}, *history, {"role": "user", "content": "now"}], STABLE)
    assert [("cache_control" in block) for block in system] == [True, True, False]
    history_markers = sum(
        1 for message in messages if isinstance(message["content"], list)
        for block in message["content"] if "cache_control" in block
    )
    assert history_markers == 2
