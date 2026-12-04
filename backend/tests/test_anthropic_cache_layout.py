# contract-test-file: infrastructure
"""The Anthropic cache-layout log names changed prefix blocks without leaking prompt text."""
from backend.apps.ai.llm_providers.anthropic_direct_api import _cache_layout


def _request(system_suffix: str) -> dict:
    return {
        "tools": [{"name": "project_update_file", "input_schema": {"type": "object"}}],
        "system": [
            {"type": "text", "text": "stable rules", "cache_control": {"type": "ephemeral"}},
            {"type": "text", "text": f"clock {system_suffix}"},
        ],
        "messages": [{"role": "user", "content": [
            {"type": "text", "text": "secret edit", "cache_control": {"type": "ephemeral"}},
        ]}],
    }


def test_layout_shows_hashes_and_breakpoints_but_no_text() -> None:
    layout = _cache_layout(_request("12:00"), native=False)
    assert "stable rules" not in layout and "secret edit" not in layout and "clock" not in layout
    assert "native=False" in layout and "marked_messages=1" in layout
    assert layout.count("*") == 1


def test_only_the_changed_block_changes_its_hash() -> None:
    first = _cache_layout(_request("12:00"), native=False).split("system=[")[1].split()
    second = _cache_layout(_request("12:01"), native=False).split("system=[")[1].split()
    assert first[0] == second[0]
    assert first[1] != second[1]


def test_message_sections_are_hashed_without_text() -> None:
    request = _request("12:00")
    request["messages"].append({"role": "user", "content": "# Rules\nkeep\n# Clock\n12:00"})
    layout = _cache_layout(request, native=True)
    assert "keep" not in layout and "Rules" not in layout and "12:00" not in layout
    assert "u:" in layout.split("messages=[")[1]
