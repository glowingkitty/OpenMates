# contract-test-file: infrastructure
"""The Anthropic cache-layout log names changed prefix blocks without leaking prompt text."""
import asyncio
from unittest.mock import MagicMock

import pytest

from backend.apps.ai.llm_providers import anthropic_client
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


@pytest.mark.parametrize("single_attempt", [False, True])
def test_only_a_single_attempt_call_gives_up_the_clients_own_retries(monkeypatch, caplog, single_attempt) -> None:
    """Normal chats keep the client with its retries; a booked timeline card sends one request."""

    class RefusedError(Exception):
        status_code = 400

    def client() -> MagicMock:
        mock = MagicMock()
        mock.messages.create.side_effect = RefusedError("prompt with private words is too long")
        return mock

    normal, without_retries = client(), client()
    normal.with_options.return_value = without_retries
    monkeypatch.setattr(anthropic_client, "_anthropic_client_initialized", True)
    monkeypatch.setattr(anthropic_client, "_anthropic_direct_client", normal)
    monkeypatch.setattr(anthropic_client, "spend_managed", lambda provider: False)
    options = {"single_attempt": True} if single_attempt else {}
    response = asyncio.run(anthropic_client.invoke_anthropic_chat_completions(
        task_id="test-attempts", model_id="claude-sonnet-5-5", messages=[{"role": "user", "content": "hello"}], **options))

    assert response.success is False
    if single_attempt:
        normal.with_options.assert_called_once_with(max_retries=0, timeout=60.0)
        normal.messages.create.assert_not_called()
        without_retries.messages.create.assert_called_once()
        assert response.error_message == "RefusedError status=400 (details redacted)"
        assert "private words" not in caplog.text
        without_retries.messages.create.side_effect = RefusedError("Your credit balance is too low to access the API")
        response = asyncio.run(anthropic_client.invoke_anthropic_chat_completions(
            task_id="test-credit", model_id="claude-sonnet-5-5", messages=[{"role": "user", "content": "hello"}], **options))
        assert response.error_message == "RefusedError status=400 (details redacted) no_credit"
    else:
        normal.with_options.assert_not_called()
        normal.messages.create.assert_called_once()
        assert "private words" in response.error_message
