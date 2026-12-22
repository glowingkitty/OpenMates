# contract-test-file: infrastructure

import copy

import pytest

from backend.apps.ai.llm_providers.anthropic_shared import (
    _prepare_messages_for_anthropic,
    _prepare_messages_with_caching,
)


@pytest.mark.parametrize("native_events", [None, {4: [{"system_suffix": "Use the selected Project tools."}]}])
def test_sonnet_call_keeps_user_and_assistant_history_in_provider_order(native_events) -> None:
    """Client call notices in a saved Project chat are display metadata."""
    notice = '{"schema_version":1,"type":"voice_call","action":"started","call_id":"public-test"}'
    history = [
        {"role": "system", "content": "Project instructions."},
        {"role": "user", "content": "Create a Project menu."},
        {"role": "assistant", "content": "The Project is ready."},
        {"role": "system", "content": notice},
        {"role": "user", "content": "Create menu.html with the dinner title."},
    ]
    original = copy.deepcopy(history)
    system, converted = _prepare_messages_for_anthropic(history, native_events=native_events)

    assert history == original
    assert system == "Project instructions."
    previous_reply = history[2]
    if native_events is None:
        previous_reply = {
            "role": "assistant",
            "content": [{
                "type": "text",
                "text": history[2]["content"],
                "cache_control": {"type": "ephemeral"},
            }],
        }
    assert converted[:3] == [history[1], previous_reply, history[4]]
    if native_events:
        assert converted[3:] == [
            {"role": "system", "content": [{"type": "text", "text": "Use the selected Project tools."}]},
        ]
    else:
        assert len(converted) == 3


def test_anthropic_tool_continuation_preserves_calls_and_groups_parallel_results() -> None:
    history = [
        {"role": "user", "content": "Compare Berlin and Paris weather."},
        {
            "role": "assistant",
            "content": "I will check both cities.",
            "tool_calls": [
                {
                    "id": "weather-berlin",
                    "type": "function",
                    "function": {
                        "name": "weather-forecast",
                        "arguments": '{"location":"Berlin","days":2}',
                    },
                },
                {
                    "id": "weather-paris",
                    "type": "function",
                    "function": {
                        "name": "weather-forecast",
                        "arguments": '{"location":"Paris","days":2}',
                    },
                },
            ],
        },
        {
            "role": "tool",
            "tool_call_id": "weather-berlin",
            "name": "weather-forecast",
            "content": '{"temperature_c":18}',
        },
        {
            "role": "tool",
            "tool_call_id": "weather-paris",
            "name": "weather-forecast",
            "content": '{"temperature_c":21}',
        },
    ]
    original_history = copy.deepcopy(history)

    converted = _prepare_messages_with_caching(history)

    assert history == original_history
    assert converted == [
        {"role": "user", "content": "Compare Berlin and Paris weather."},
        {
            "role": "assistant",
            "content": [
                {"type": "text", "text": "I will check both cities."},
                {
                    "type": "tool_use",
                    "id": "weather-berlin",
                    "name": "weather-forecast",
                    "input": {"location": "Berlin", "days": 2},
                },
                {
                    "type": "tool_use",
                    "id": "weather-paris",
                    "name": "weather-forecast",
                    "input": {"location": "Paris", "days": 2},
                },
            ],
        },
        {
            "role": "user",
            "content": [
                {
                    "type": "tool_result",
                    "tool_use_id": "weather-berlin",
                    "content": [{"type": "text", "text": '{"temperature_c":18}'}],
                },
                {
                    "type": "tool_result",
                    "tool_use_id": "weather-paris",
                    "content": [{"type": "text", "text": '{"temperature_c":21}'}],
                },
            ],
        },
    ]


def test_anthropic_tool_result_keeps_multimodal_content_and_call_id() -> None:
    converted = _prepare_messages_with_caching([
        {
            "role": "assistant",
            "content": None,
            "tool_calls": [
                {
                    "id": "view-1",
                    "type": "function",
                    "function": {"name": "images-view", "arguments": '{"image_id":"one"}'},
                }
            ],
        },
        {
            "role": "tool",
            "tool_call_id": "view-1",
            "name": "images-view",
            "content": [
                {"type": "text", "text": "Rendered image"},
                {"type": "image_url", "image_url": {"url": "data:image/png;base64,YQ=="}},
            ],
        },
    ])

    assert converted[0]["content"][0] == {
        "type": "tool_use",
        "id": "view-1",
        "name": "images-view",
        "input": {"image_id": "one"},
    }
    assert converted[1]["content"][0] == {
        "type": "tool_result",
        "tool_use_id": "view-1",
        "content": [
            {"type": "text", "text": "Rendered image"},
            {
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": "image/png",
                    "data": "YQ==",
                },
            },
        ],
    }


def test_anthropic_tool_history_rejects_malformed_arguments_instead_of_rewriting_them() -> None:
    with pytest.raises(ValueError, match="tool-bad.*invalid JSON arguments"):
        _prepare_messages_with_caching([
            {
                "role": "assistant",
                "content": None,
                "tool_calls": [
                    {
                        "id": "tool-bad",
                        "type": "function",
                        "function": {"name": "weather-forecast", "arguments": "{not-json"},
                    }
                ],
            }
        ])


def test_stored_chat_events_go_as_user_turns_claude_accepts() -> None:
    """Consent rows stored after the reply cannot be role system (Anthropic 400 in both places)."""
    request = '{"type":"e2b_upload_consent_request","request_id":"req-1"}'
    answer = '{"type":"e2b_upload_consent_response","request_id":"req-1","choice":"allow"}'
    history = [
        {"role": "system", "content": "Assistant instructions."},
        {"role": "user", "content": "Run print(sum(range(1, 101)))."},
        {"role": "assistant", "content": "The output is 5050."},
        {"role": "system", "content": request},
        {"role": "user", "content": "Allow."},
        {"role": "system", "content": answer},
        {"role": "user", "content": "Now run it for 1 to 1000."},
    ]
    original = copy.deepcopy(history)
    system, converted = _prepare_messages_for_anthropic(history)

    assert history == original
    assert system == "Assistant instructions."
    # After an assistant turn and between two user turns: no role system is left mid-history.
    assert [message["role"] for message in converted] == ["user", "assistant", "user", "user", "user", "user"]

    def text(message: dict) -> str:
        content = message["content"]
        return content if isinstance(content, str) else content[0]["text"]

    assert text(converted[2]) == f"<system_event>\n{request}\n</system_event>"
    assert text(converted[4]) == f"<system_event>\n{answer}\n</system_event>"
