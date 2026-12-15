# backend/tests/test_anthropic_streamed_tool_arguments.py
#
# Anthropic streams a tool call without arguments as empty input_json_delta
# chunks. The direct client must read that as {} instead of failing the turn
# (dev 2026-12-04: project_list_files ended a Project edit with
# "emitted invalid JSON arguments"). Malformed non-empty JSON still fails.

import asyncio
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from backend.apps.ai.llm_providers.anthropic_direct_api import invoke_direct_api


def _tool_events(partial_json: str) -> list[SimpleNamespace]:
    return [
        SimpleNamespace(
            type="content_block_start", index=0,
            content_block=SimpleNamespace(type="tool_use", id="tool-list", name="project_list_files", input={}),
        ),
        SimpleNamespace(
            type="content_block_delta", index=0,
            delta=SimpleNamespace(type="input_json_delta", partial_json=partial_json),
        ),
        SimpleNamespace(type="content_block_stop", index=0),
    ]


def _run(events: list[SimpleNamespace]) -> list:
    async def run():
        client = MagicMock()
        client.messages.create.return_value = events
        stream = await invoke_direct_api(
            task_id="test-streamed-tool-arguments", model_id="claude-sonnet-5",
            messages=[{"role": "user", "content": "List the Project files"}],
            anthropic_client=client, stream=True,
        )
        return [item async for item in stream]
    return asyncio.run(run())


# contract-test: tooling
def test_streamed_tool_without_arguments_uses_empty_input():
    tool_calls = [item for item in _run(_tool_events("")) if hasattr(item, "tool_call_id")]

    assert [call.function_arguments_parsed for call in tool_calls] == [{}]
    assert [call.function_arguments_raw for call in tool_calls] == ["{}"]


# contract-test: tooling
def test_streamed_tool_with_malformed_arguments_still_fails():
    with pytest.raises(IOError, match="emitted invalid JSON arguments"):
        _run(_tool_events('{"path":'))
