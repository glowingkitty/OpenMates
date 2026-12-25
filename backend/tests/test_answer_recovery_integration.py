# contract-test-file: infrastructure
"""Integrated coverage for bounded final-answer recovery.

These tests keep the real main-processing loop, LLM routing wrapper, Google
stream types, and tool protocol guard. Only provider I/O and unrelated setup
collaborators are replaced.
"""

from __future__ import annotations

import asyncio
import copy
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from backend.apps.ai.llm_providers.anthropic_shared import AnthropicUsageMetadata
from backend.apps.ai.llm_providers.google_client import (
    GOOGLE_THOUGHT_SIGNATURE_PROVIDER_STATE_KEY,
    GoogleUsageMetadata,
    ParsedGoogleToolCall,
)
from backend.apps.ai.processing import main_processor
from backend.apps.ai.utils import llm_utils
from backend.apps.ai.utils.authored_result_fences import (
    get_authoring_definitions,
    normalize_authored_results_source,
)
from backend.apps.ai.utils.tool_protocol_guard import TOON_RESULT_RETRY_PROMPT, ToolProtocolGuard
from backend.apps.ai.utils.instruction_loader import load_base_instructions
from backend.shared.providers.brave.brave_search import SEARCH_QUOTA_USED_UP


pytestmark = pytest.mark.asyncio

PRIMARY_MODEL = "google/answer-primary"
ALTERNATE_MODEL = "google/answer-alternate"
CROSS_PROVIDER_MODEL = "anthropic/answer-alternate"
CURRENT_REQUEST = "Compare the completed search evidence and answer with citations."
ATTACHMENT_URL = (
    "data:image/png;base64,"
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)
CITATION_URL = "https://evidence.test/source-1"
EMBED_REFERENCE = "search-result-source-1"
CURRENT_TOOL_EVIDENCE = "A newly completed search favors option one."
_INSTRUCTIONS = load_base_instructions()
BASE_INSTRUCTIONS = {key: _INSTRUCTIONS[key] for key in (
    "base_ethics_instruction", "base_privacy_instruction", "base_tool_thinking_discipline_instruction",
)}
TOOL_DISCIPLINE = BASE_INSTRUCTIONS["base_tool_thinking_discipline_instruction"]
ANSWER = f"The completed evidence supports the first option [source]({CITATION_URL})."


def _forbidden_tool_call(call_number: int) -> ParsedGoogleToolCall:
    return ParsedGoogleToolCall(
        tool_call_id=f"forbidden-{call_number}",
        function_name="web-search",
        function_arguments_raw=json.dumps({"query": "repeat the search"}),
        function_arguments_parsed={"query": "repeat the search"},
        thought_signature=f"new-signature-{call_number}",
        provider_transport_state={
            GOOGLE_THOUGHT_SIGNATURE_PROVIDER_STATE_KEY: "google"
        },
    )


def _completed_tool_call() -> ParsedGoogleToolCall:
    return ParsedGoogleToolCall(
        tool_call_id="current-search",
        function_name="web-search",
        function_arguments_raw=json.dumps({"query": "latest comparison"}),
        function_arguments_parsed={"query": "latest comparison"},
        thought_signature="current-signature",
        provider_transport_state={
            GOOGLE_THOUGHT_SIGNATURE_PROVIDER_STATE_KEY: "google_ai_studio"
        },
    )


def _usage(call_number: int) -> GoogleUsageMetadata:
    return GoogleUsageMetadata(
        prompt_token_count=10 + call_number,
        candidates_token_count=call_number,
        total_token_count=10 + (2 * call_number),
        user_input_tokens=4,
        system_prompt_tokens=3,
    )


def _anthropic_usage(call_number: int) -> AnthropicUsageMetadata:
    return AnthropicUsageMetadata(
        input_tokens=10 + call_number,
        output_tokens=call_number,
        total_tokens=10 + (2 * call_number),
        user_input_tokens=4,
        system_prompt_tokens=3,
    )


def _seeded_history(*, signature_provider: str = "google") -> list[dict]:
    return [
        {
            "role": "user",
            "content": [
                {"type": "text", "text": "Use this reference chart in the comparison."},
                {"type": "image_url", "image_url": {"url": ATTACHMENT_URL}},
            ],
        },
        {
            "role": "assistant",
            "content": None,
            "tool_calls": [
                {
                    "id": "search-hit",
                    "type": "function",
                    "function": {
                        "name": "web-search",
                        "arguments": json.dumps({"query": "option comparison"}),
                    },
                    "thought_signature": "history-signature-hit",
                    "provider_transport_state": {
                        GOOGLE_THOUGHT_SIGNATURE_PROVIDER_STATE_KEY: signature_provider
                    },
                }
            ],
        },
        {
            "role": "tool",
            "tool_call_id": "search-hit",
            "name": "web-search",
            "content": json.dumps(
                {
                    "results": [
                        {
                            "title": "Primary source",
                            "url": CITATION_URL,
                            "embed_ref": EMBED_REFERENCE,
                        }
                    ]
                }
            ),
        },
        {
            "role": "assistant",
            "content": None,
            "tool_calls": [
                {
                    "id": "search-zero",
                    "type": "function",
                    "function": {
                        "name": "web-search",
                        "arguments": json.dumps({"query": "zero-hit-query"}),
                    },
                    "thought_signature": "history-signature-zero",
                }
            ],
        },
        {
            "role": "tool",
            "tool_call_id": "search-zero",
            "name": "web-search",
            "content": json.dumps(
                {"query": "zero-hit-query", "results": [], "error": None}
            ),
        },
        {"role": "user", "content": CURRENT_REQUEST},
    ]


def _request(history: list[dict], current_user_content: str | None = CURRENT_REQUEST) -> SimpleNamespace:
    request = SimpleNamespace(
        chat_id="chat-answer-recovery",
        message_id="message-answer-recovery",
        user_id="user-answer-recovery",
        user_id_hash="user-hash-answer-recovery",
        user_preferences={},
        mentioned_settings_memories_cleartext=None,
        historical_artifact_context=None,
        current_user_content=current_user_content,
        active_focus_id=None,
        active_project_focus=None,
        current_project=None,
        current_chat_title=None,
        is_incognito=False,
        is_external=False,
        message_history=history,
        orchestration_id=None,
        is_sub_chat=False,
        is_sub_chat_continuation=False,
        is_async_skill_continuation=False,
        awaiting_async_skill_continuation=False,
        mate_id="mate-1",
        chat_has_title=True,
        chat_key_version=1,
        parent_id=None,
        root_chat_id=None,
        root_turn_id=None,
        sub_chat_depth=0,
        orchestration_dispatch_token=None,
        orchestration_descendant_limit=None,
        orchestration_credit_limit=None,
        orchestration_approved=False,
        budget_limit=None,
        budget_spent=0,
        team_id=None,
        team_id_hash=None,
        team_workspace_type=None,
        team_object_id_hash=None,
        recovery_preflight_id=None,
        recovery_turn_id=None,
        recovery_public_key=None,
        learning_mode=None,
        client_capabilities=[],
        is_anonymous=False,
        same_turn_batch_id=None,
        same_turn_checkpoint=None,
        same_turn_slots=[],
        auto_speak_response=False,
        anonymous_reservation_id=None,
        has_image_upload_embed=True,
        embed_file_path_index=None,
    )
    request.resolved_recovery_inference_task_id = lambda: None
    request.model_dump = lambda **_kwargs: request.__dict__.copy()
    return request


def _preprocessing(
    alternate_model: str | None,
    secondary_model: str | None = None,
    *,
    primary_model: str = PRIMARY_MODEL,
) -> SimpleNamespace:
    return SimpleNamespace(
        load_app_settings_and_memories=[],
        rejection_reason=None,
        relevant_app_skills=[],
        selected_main_llm_model_id=primary_model,
        selected_main_llm_model_name="Answer primary",
        selected_secondary_model_id=secondary_model,
        selected_fallback_model_id=alternate_model,
        selected_mate_id="mate-1",
        category="general",
        output_language="en",
        can_proceed=True,
        relevant_embedded_previews=[],
        relevant_focus_modes=[],
        enable_subchats=False,
        llm_response_temp=0.1,
        user_requested_skills_only=False,
        user_requested_focus_only=False,
    )


@pytest.fixture
def answer_recovery_runner(monkeypatch):
    provider_calls: list[dict] = []
    skill_dispatch = AsyncMock(name="execute_skill_with_multiple_requests")

    async def no_task_queue_retry(*_args, **_kwargs):
        return None

    async def reserve_test_turn(**kwargs):
        return kwargs.get("requested_output_token_limit") or 1024

    class NoHealthCache:
        def __init__(self) -> None:
            self.client = asyncio.sleep(0, result=None)

    monkeypatch.setattr(main_processor, "MAX_TOOL_CALL_ITERATIONS", 1)
    monkeypatch.setattr(main_processor, "MAX_ANSWER_ONLY_RECOVERY_ITERATIONS", 2)
    monkeypatch.setattr(main_processor, "resolve_sub_chat_depth", lambda _request: 0)
    monkeypatch.setattr(
        main_processor, "has_transcribed_web_audio_recording", lambda _history: False
    )
    monkeypatch.setattr(
        main_processor,
        "should_include_embeds_results_view_instruction",
        lambda *_args, **_kwargs: False,
    )
    monkeypatch.setattr(
        main_processor, "normalize_wikipedia_language", lambda _language: "en"
    )
    monkeypatch.setattr(
        main_processor,
        "TranslationService",
        lambda: SimpleNamespace(get_nested_translation=lambda *_args, **_kwargs: None),
    )
    monkeypatch.setattr(
        main_processor, "generate_tools_from_apps", lambda **_kwargs: []
    )
    monkeypatch.setattr(
        main_processor, "evaluate_task_queue_post_turn", no_task_queue_retry
    )
    monkeypatch.setattr(
        main_processor, "model_history_token_budget", lambda *_args, **_kwargs: 100_000
    )
    monkeypatch.setattr(main_processor, "_reserve_authenticated_ai_turn", reserve_test_turn)
    monkeypatch.setattr(main_processor, "_fit_personal_chat_output_token_limit", reserve_test_turn)
    monkeypatch.setattr(main_processor, "_load_main_agentic_context", AsyncMock(return_value=("", [])))
    monkeypatch.setattr(
        main_processor, "execute_skill_with_multiple_requests", skill_dispatch
    )
    monkeypatch.setattr(llm_utils, "CacheService", NoHealthCache)

    assert main_processor.call_main_llm_stream is llm_utils.call_main_llm_stream
    assert main_processor.ToolProtocolGuard is ToolProtocolGuard

    async def run(
        response_chunks: list[list[object]],
        *,
        alternate_model: str | None,
        secondary_model: str | None = None,
        hidden_server_fallback: bool = False,
        primary_model: str = PRIMARY_MODEL,
        signature_provider: str = "google",
        live_tool_call: bool = False,
        current_user_content: str | None = CURRENT_REQUEST,
        authoring_apps: dict | None = None,
        selected_previews: tuple[str, ...] = (),
        history_override: list[dict] | None = None,
        tool_iterations: int = 2,
        skill_result: dict | None = None,
    ) -> tuple[list[object], list[dict], list[dict]]:
        calls_before = len(provider_calls)
        skill_dispatch.reset_mock()
        if live_tool_call:
            monkeypatch.setattr(main_processor, "MAX_TOOL_CALL_ITERATIONS", tool_iterations)
            monkeypatch.setattr(
                main_processor,
                "generate_tools_from_apps",
                lambda **_kwargs: [
                    {
                        "type": "function",
                        "function": {
                            "name": "web-search",
                            "description": "Search the web",
                            "parameters": {"type": "object", "properties": {}},
                        },
                    }
                ],
            )
            skill_dispatch.return_value = [skill_result] if skill_result else [{
                "status": "success",
                "summary": CURRENT_TOOL_EVIDENCE,
            }]
        discovered_apps = (
            {"web": SimpleNamespace(
                skills=[SimpleNamespace(
                    id="search",
                    tool_schema={"type": "object", "properties": {}},
                    exclude_fields_for_llm=[],
                )],
                instructions=[],
            )}
            if live_tool_call else {}
        )
        discovered_apps.update(authoring_apps or {})

        monkeypatch.setattr(
            llm_utils,
            "resolve_fallback_servers_from_provider_config",
            lambda model_id, _region="eu": (
                ["google/hidden-server"]
                if hidden_server_fallback and model_id == primary_model
                else []
            ),
        )

        async def fake_provider(provider_id: str, **kwargs):
            call_number = len(provider_calls) - calls_before + 1
            provider_calls.append({**copy.deepcopy(kwargs), "provider_id": provider_id})
            chunks = response_chunks[call_number - 1]

            async def stream():
                for chunk in chunks:
                    if isinstance(chunk, BaseException):
                        raise chunk
                    yield chunk
                yield (
                    _anthropic_usage(call_number)
                    if provider_id == "anthropic"
                    else _usage(call_number)
                )

            return stream()

        async def fake_google_provider(**kwargs):
            return await fake_provider("google", **kwargs)

        async def fake_anthropic_provider(**kwargs):
            return await fake_provider("anthropic", **kwargs)

        monkeypatch.setitem(
            llm_utils.PROVIDER_CLIENT_REGISTRY,
            "google",
            fake_google_provider,
        )
        monkeypatch.setitem(
            llm_utils.PROVIDER_CLIENT_REGISTRY,
            "google_ai_studio",
            fake_google_provider,
        )
        monkeypatch.setitem(
            llm_utils.PROVIDER_CLIENT_REGISTRY,
            "anthropic",
            fake_anthropic_provider,
        )

        history = (copy.deepcopy(history_override) if history_override is not None
                   else _seeded_history(signature_provider=signature_provider))
        original_history = copy.deepcopy(history)
        preprocessing = _preprocessing(alternate_model, secondary_model, primary_model=primary_model)
        preprocessing.relevant_embedded_previews = list(selected_previews)
        if live_tool_call:
            preprocessing.relevant_app_skills = ["web-search"]
        output = [
            chunk
            async for chunk in main_processor.handle_main_processing(
                "task-answer-recovery",
                _request(history, current_user_content),
                preprocessing,
                BASE_INSTRUCTIONS,
                None,
                None,
                None,
                [],
                discovered_apps_metadata=discovered_apps,
                user_overrides=SimpleNamespace(skills=None, wikipedia_references=[]),
            )
        ]
        assert history == original_history
        if live_tool_call:
            skill_dispatch.assert_awaited_once()
        else:
            skill_dispatch.assert_not_awaited()
        return output, provider_calls[calls_before:], original_history

    return run


@pytest.mark.parametrize("alternate_needed", [False, True])
async def test_optional_current_content_recovers_after_empty_tool_answer(
    answer_recovery_runner, alternate_needed: bool,
) -> None:
    responses = [[_forbidden_tool_call(1)]]
    if alternate_needed:
        responses.append([_forbidden_tool_call(2)])
    responses.append([ANSWER])

    output, calls, _history = await answer_recovery_runner(
        responses,
        alternate_model=ALTERNATE_MODEL,
        current_user_content=None,
    )

    assert [call["model_id"] for call in calls] == (
        ["answer-primary", "answer-primary", "answer-alternate"]
        if alternate_needed else ["answer-primary", "answer-primary"]
    )
    for call in calls[1:]:
        _assert_clean_recovery_payload(call)
        assert sum(
            message.get("role") == "user" and message.get("content") == CURRENT_REQUEST
            for message in call["messages"]
        ) == 1
    assert "".join(chunk for chunk in output if isinstance(chunk, str)) == ANSWER
    assert not any(
        isinstance(chunk, dict) and chunk.get("__main_processing_failure__") is True
        for chunk in output
    )


def _assert_clean_recovery_payload(call: dict) -> None:
    messages = call["messages"]
    serialized = json.dumps(messages)
    assert call["tool_choice"] == "none"
    assert call["tools"] is None
    assert not any(message.get("role") == "tool" for message in messages)
    assert not any("tool_calls" in message for message in messages)
    assert "thought_signature" not in serialized
    assert "provider_transport_state" not in serialized
    assert "history-signature" not in serialized
    assert CURRENT_REQUEST in serialized
    assert ATTACHMENT_URL in serialized
    assert CITATION_URL in serialized
    assert EMBED_REFERENCE in serialized
    assert "zero-hit-query" in serialized
    assert "UNTRUSTED TOOL EVIDENCE" in serialized


def _assert_usage(
    output: list[object], calls: int, successful_model: str | None
) -> None:
    sentinels = [
        chunk
        for chunk in output
        if isinstance(chunk, dict) and chunk.get("__cumulative_llm_usage__") is True
    ]
    assert len(sentinels) == 1
    sentinel = sentinels[0]
    assert sentinel["total_input_tokens"] == sum(
        10 + number for number in range(1, calls + 1)
    )
    assert sentinel["total_output_tokens"] == sum(range(1, calls + 1))
    assert sentinel["successful_model_id"] == successful_model


# contract-test: supporting surface=gui.web assertions=app-skills.execution.registered-validated
@pytest.mark.parametrize("alternate_succeeds", [True, False])
@pytest.mark.parametrize("safe_prefix", ["", "A verified opening paragraph.\n\n"])
async def test_fabricated_protocol_uses_clean_context_and_one_configured_alternate(
    answer_recovery_runner, alternate_succeeds: bool, safe_prefix: str,
) -> None:
    protocol = "```toon\napp_id: web\nskill_id: search\nstatus: finished\n```"
    output, calls, _original_history = await answer_recovery_runner(
        [[safe_prefix + protocol + "\nInvented evidence."], [protocol],
         [ANSWER if alternate_succeeds else protocol]],
        alternate_model=CROSS_PROVIDER_MODEL,
        secondary_model=ALTERNATE_MODEL,
    )

    assert [call["model_id"] for call in calls] == [
        "answer-primary", "answer-primary", "answer-alternate",
    ]
    assert [call["provider_id"] for call in calls] == ["google", "google", "google"]
    for call in calls[1:]:
        _assert_clean_recovery_payload(call)
        system_messages = [
            message["content"]
            for message in call["messages"]
            if message["role"] == "system"
        ]
        assert len(system_messages) == 1
        assert main_processor.ANSWER_RECOVERY_INSTRUCTION in system_messages[0]
        assert "Invented evidence." not in json.dumps(call["messages"])
        assert "status: finished" not in json.dumps(call["messages"])
    assert "".join(chunk for chunk in output if isinstance(chunk, str)) == (
        safe_prefix + (ANSWER if alternate_succeeds else "")
    )
    failures = [chunk for chunk in output if isinstance(chunk, dict) and chunk.get("__main_processing_failure__")]
    assert failures == ([] if alternate_succeeds else [
        {"__main_processing_failure__": True, "reason": "protocol_guard"},
    ])
    _assert_usage(output, calls=3, successful_model=ALTERNATE_MODEL if alternate_succeeds
                  else PRIMARY_MODEL if safe_prefix else None)


# contract-test: supporting surface=rest_api assertions=authored-results.creation.relevant-and-independent,authored-results.facts.provenance-and-drafts,authored-results.actions.truthful-and-explicit,app-skills.execution.registered-validated
@pytest.mark.parametrize("recover_with_card", [True, False])
async def test_selected_card_correction_survives_recovery_without_executing_fabricated_skills(
    answer_recovery_runner, recover_with_card: bool,
) -> None:
    """Use sanitized reference data; keep real routing/recovery and protocol checks."""
    licence = "https://creativecommons.org/licenses/by/3.0/"
    attribution = f"Photo by Example Photographer; source https://example.org/photo; {licence}"
    request = f"Add {licence} to the supplied event image credit; keep the confirmed details unchanged."
    document = {
        "schemaVersion": 1,
        "items": [{
            "id": "conference", "kind": "events.event", "title": "Example conference",
            "origin": "researched",
            "sources": [{"url": "https://example.org/announcement", "label": "Official announcement"}],
            "images": [{"url": "https://example.org/campus.jpg", "caption": "Illustrative campus photo",
                        "attribution": attribution}],
            "details": {"date_start": "2030-01-30", "date_end": "2030-01-31",
                        "venue": {"name": "Example Campus", "city": "Brussels"}},
        }],
    }
    card = "```openmates_embeds\n" + json.dumps(document) + "\n```"
    fabricated = "```toon\napp_id: events\nskill_id: search\nstatus: finished\n```"
    history = [
        {"role": "user", "content": "Show the supplied conference facts as a card."},
        {"role": "assistant", "content": "Previously shown reference data:\n"
         "```toon\napp_id: events\nskill_id: search\ntype: event\ntitle: Example conference\n```"},
        {"role": "user", "content": request},
    ]
    apps = {}
    for kind in ("events.event", "tv.movie"):
        definition = get_authoring_definitions()[kind]
        apps[definition["app_id"]] = SimpleNamespace(skills=[], instructions=[], embed_types=[{
            "backend_type": definition["backend_type"], "category": "direct",
            "authoring": {"kind": kind, "schema_id": definition["schema_id"]},
        }])
    output, calls, unchanged_history = await answer_recovery_runner(
        [[fabricated], [_forbidden_tool_call(2)], [card if recover_with_card else fabricated]],
        alternate_model=ALTERNATE_MODEL, authoring_apps=apps,
        selected_previews=("events.event",), history_override=history, current_user_content=request,
    )
    assert unchanged_history == history
    assert len(calls) == 3
    for index, call in enumerate(calls):
        system = [message["content"] for message in call["messages"] if message["role"] == "system"]
        assert len(system) == 1 and system[0].count("Selected result schema:\n") == 1
        schema = json.JSONDecoder().raw_decode(system[0].split("Selected result schema:\n", 1)[1])[0]
        assert [variant["properties"]["kind"]["const"]
                for variant in schema["properties"]["items"]["items"]["oneOf"][:-1]] == ["events.event"]
        assert "tv.movie" not in system[0]
        assert "Do not use openmates_embeds to make a second group for those results" in system[0]
        assert "never copy internal app_id/skill_id envelopes" in system[0]
        assert "does not edit or replace the stored original" in system[0]
        assert "preserve photographer credit, source URLs and licence URLs" in system[0]
        if index:
            assert main_processor.ANSWER_RECOVERY_INSTRUCTION in system[0]
            assert call["tool_choice"] == "none" and call["tools"] is None
    visible = "".join(chunk for chunk in output if isinstance(chunk, str))
    assert "app_id: events" not in visible and "skill_id: search" not in visible
    assert not any(isinstance(chunk, ParsedGoogleToolCall) for chunk in output)
    failures = [chunk for chunk in output if isinstance(chunk, dict) and chunk.get("__main_processing_failure__")]
    if recover_with_card:
        assert visible == card
        normalized = normalize_authored_results_source(
            visible.split("```openmates_embeds\n", 1)[1].split("\n```", 1)[0],
        )
        assert normalized is not None and len(normalized.items) == 1
        item = normalized.items[0]
        assert item.kind == "events.event"
        assert item.content["authoring"]["images"][0]["attribution"] == attribution
        assert item.content["date_start"] == "2030-01-30"
        assert "app_id" not in document["items"][0] and failures == []
    else:
        assert visible == ""
        assert failures == [{"__main_processing_failure__": True, "reason": "protocol_guard"}]
    # The runner asserts the native skill dispatcher was never awaited, including
    # the actual provider-native tool call returned during answer-only recovery.


# contract-test: supporting surface=gui.web assertions=app-skills.execution.registered-validated
async def test_forbidden_final_tool_call_retries_same_model_with_clean_evidence(
    answer_recovery_runner,
) -> None:
    output, calls, _original_history = await answer_recovery_runner(
        [[_forbidden_tool_call(1)], [ANSWER]],
        alternate_model=ALTERNATE_MODEL,
    )

    assert [call["model_id"] for call in calls] == ["answer-primary", "answer-primary"]
    assert all(
        call["tool_choice"] == "none" and call["tools"] is None for call in calls
    )
    _assert_clean_recovery_payload(calls[1])
    assert "".join(chunk for chunk in output if isinstance(chunk, str)) == ANSWER
    assert not any(
        isinstance(chunk, dict) and chunk.get("__main_processing_failure__") is True
        for chunk in output
    )
    _assert_usage(output, calls=2, successful_model=PRIMARY_MODEL)


# contract-test: supporting surface=gui.web assertions=app-skills.execution.registered-validated
async def test_forbidden_clean_retry_uses_one_configured_alternate(
    answer_recovery_runner,
) -> None:
    forbidden_output, forbidden_calls, _original_history = await answer_recovery_runner(
        [[_forbidden_tool_call(1)], [_forbidden_tool_call(2)], [ANSWER]],
        alternate_model=ALTERNATE_MODEL,
    )

    assert [call["model_id"] for call in forbidden_calls] == [
        "answer-primary",
        "answer-primary",
        "answer-alternate",
    ]
    _assert_clean_recovery_payload(forbidden_calls[1])
    _assert_clean_recovery_payload(forbidden_calls[2])
    assert (
        "".join(chunk for chunk in forbidden_output if isinstance(chunk, str)) == ANSWER
    )
    assert not any(
        isinstance(chunk, dict) and chunk.get("__main_processing_failure__") is True
        for chunk in forbidden_output
    )
    _assert_usage(forbidden_output, calls=3, successful_model=ALTERNATE_MODEL)

    partial_prefix = "The completed evidence favors the first option.\n\n"
    alternate_suffix = (
        f"The supporting citation is [the primary source]({CITATION_URL})."
    )
    timeout_output, timeout_calls, _original_history = await answer_recovery_runner(
        [
            [_forbidden_tool_call(1)],
            [
                partial_prefix,
                _usage(2),
                TimeoutError("provider stalled after partial text"),
            ],
            [alternate_suffix],
        ],
        alternate_model=ALTERNATE_MODEL,
        hidden_server_fallback=True,
    )

    # The clean partial attempt must escape to main processing immediately. If
    # the wrapper silently tried its configured server fallback, "hidden-server"
    # would appear here before the independently configured alternate model.
    assert [call["model_id"] for call in timeout_calls] == [
        "answer-primary",
        "answer-primary",
        "answer-alternate",
    ]
    _assert_clean_recovery_payload(timeout_calls[1])
    _assert_clean_recovery_payload(timeout_calls[2])
    published_prefix_messages = [
        message
        for message in timeout_calls[2]["messages"]
        if isinstance(message.get("content"), str)
        and "ALREADY PUBLISHED TO THE USER" in message["content"]
    ]
    assert len(published_prefix_messages) == 1
    assert partial_prefix in published_prefix_messages[0]["content"]

    published = "".join(chunk for chunk in timeout_output if isinstance(chunk, str))
    assert published == partial_prefix + alternate_suffix
    assert published.count(partial_prefix) == 1
    assert llm_utils.STANDARDIZED_USER_ERROR_MESSAGE not in published
    assert not any(
        isinstance(chunk, dict) and chunk.get("__main_processing_failure__") is True
        for chunk in timeout_output
    )
    _assert_usage(timeout_output, calls=3, successful_model=ALTERNATE_MODEL)


async def test_repeated_forbidden_calls_preserve_configured_model_order(
    answer_recovery_runner,
) -> None:
    output, calls, _original_history = await answer_recovery_runner(
        [[_forbidden_tool_call(1)], [_forbidden_tool_call(2)], [ANSWER]],
        secondary_model=ALTERNATE_MODEL,
        alternate_model=CROSS_PROVIDER_MODEL,
    )

    assert [call["provider_id"] for call in calls] == [
        "google",
        "google",
        "google",
    ]
    assert [call["model_id"] for call in calls] == [
        "answer-primary",
        "answer-primary",
        "answer-alternate",
    ]
    _assert_clean_recovery_payload(calls[1])
    _assert_clean_recovery_payload(calls[2])
    assert "".join(chunk for chunk in output if isinstance(chunk, str)) == ANSWER
    assert not any(
        isinstance(chunk, dict) and chunk.get("__main_processing_failure__") is True
        for chunk in output
    )
    _assert_usage(output, calls=3, successful_model=ALTERNATE_MODEL)


# contract-test: supporting surface=gui.web assertions=app-skills.execution.registered-validated
async def test_repeated_forbidden_calls_without_alternate_fail_once_and_stop(
    answer_recovery_runner,
) -> None:
    output, calls, original_history = await answer_recovery_runner(
        [[_forbidden_tool_call(1)], [_forbidden_tool_call(2)]],
        alternate_model=None,
    )

    assert [call["model_id"] for call in calls] == ["answer-primary", "answer-primary"]
    _assert_clean_recovery_payload(calls[1])
    failures = [
        chunk
        for chunk in output
        if isinstance(chunk, dict) and chunk.get("__main_processing_failure__") is True
    ]
    assert failures == [
        {"__main_processing_failure__": True, "reason": "empty_post_tool_response"}
    ]
    assert CURRENT_REQUEST in json.dumps(original_history)
    assert CITATION_URL in json.dumps(original_history)
    assert EMBED_REFERENCE in json.dumps(original_history)
    assert not any(isinstance(chunk, str) and chunk for chunk in output)
    _assert_usage(output, calls=2, successful_model=None)


# contract-test: supporting surface=gui.web assertions=app-skills.execution.registered-validated
async def test_first_answer_partial_503_recovers_without_replaying_signed_tool_history(
    answer_recovery_runner,
) -> None:
    primary_model = "google_ai_studio/answer-primary"
    prefix = "The completed searches favor option one.\n\n"
    suffix = f"See [the primary source]({CITATION_URL})."
    output, calls, _original_history = await answer_recovery_runner(
        [
            [_completed_tool_call()],
            [prefix, _usage(2), RuntimeError("503 high demand")],
            [suffix],
        ],
        alternate_model=CROSS_PROVIDER_MODEL,
        primary_model=primary_model,
        signature_provider="google_ai_studio",
        hidden_server_fallback=True,
        live_tool_call=True,
    )

    # The second call has completed signed tool evidence but recovery is not yet
    # active. Once that primary route fails, recovery skips it and can use the
    # hidden server only with clean evidence, keeping the published prefix.
    assert [call["model_id"] for call in calls] == [
        "answer-primary",
        "answer-primary",
        "hidden-server",
    ]
    assert "current-signature" in json.dumps(calls[1]["messages"])
    assert CURRENT_TOOL_EVIDENCE in json.dumps(calls[1]["messages"])
    _assert_clean_recovery_payload(calls[2])
    assert CURRENT_TOOL_EVIDENCE in json.dumps(calls[2]["messages"])
    assert "ALREADY PUBLISHED TO THE USER" in json.dumps(calls[2]["messages"])
    published = "".join(chunk for chunk in output if isinstance(chunk, str))
    assert published == prefix + suffix
    assert published.count(prefix) == 1
    assert llm_utils.STANDARDIZED_USER_ERROR_MESSAGE not in published
    assert not any(
        isinstance(chunk, dict) and chunk.get("__main_processing_failure__") is True
        for chunk in output
    )
    _assert_usage(output, calls=3, successful_model=primary_model)


# contract-test: supporting surface=gui.web assertions=app-skills.execution.registered-validated
async def test_partial_503_clean_recovery_exhausts_compatible_models_once(
    answer_recovery_runner,
) -> None:
    primary_model = "google_ai_studio/answer-primary"
    prefix = "The completed searches favor option one.\n\n"
    output, calls, _original_history = await answer_recovery_runner(
        [
            [_completed_tool_call()],
            [prefix, _usage(2), RuntimeError("503 high demand")],
            [_anthropic_usage(3), RuntimeError("503 high demand")],
        ],
        alternate_model=CROSS_PROVIDER_MODEL,
        primary_model=primary_model,
        signature_provider="google_ai_studio",
        live_tool_call=True,
    )

    assert [call["model_id"] for call in calls] == [
        "answer-primary", "answer-primary", "answer-alternate",
    ]
    assert calls[-1]["provider_id"] == "anthropic"
    assert "current-signature" in json.dumps(calls[1]["messages"])
    _assert_clean_recovery_payload(calls[2])
    failures = [
        chunk
        for chunk in output
        if isinstance(chunk, dict) and chunk.get("__main_processing_failure__") is True
    ]
    assert failures == [
        {"__main_processing_failure__": True, "reason": "provider_exhausted"}
    ]
    assert "".join(chunk for chunk in output if isinstance(chunk, str)) == prefix


# contract-test: supporting surface=gui.web assertions=app-skills.execution.registered-validated
@pytest.mark.parametrize("imitated_app", ["web", "events"])
# contract-test: supporting surface=gui.web assertions=app-skills.execution.registered-validated
async def test_imitated_result_of_an_offered_skill_retries_once_with_tools(
    answer_recovery_runner, imitated_app: str,
) -> None:
    """An app result written as text for an offered skill gets one tools-on retry.

    A multi-turn Browse form chat on dev failed when the user's answer needed a
    real skill call but the tools-off answer-only recovery ran instead. An
    imitated result of a skill that is not offered keeps the clean recovery.
    """
    protocol = f"```toon\napp_id: {imitated_app}\nskill_id: search\nstatus: finished\n```"
    offered = imitated_app == "web"
    # The runner offers web-search and expects exactly one real search. Offered:
    # the imitated result comes first and the retry makes the real call. Not
    # offered: the real call comes first, then the imitated events result.
    replies = ([[protocol], [_completed_tool_call()], [ANSWER]] if offered
               else [[_completed_tool_call()], [protocol], [ANSWER]])
    output, calls, _ = await answer_recovery_runner(
        replies, alternate_model=CROSS_PROVIDER_MODEL, live_tool_call=True, tool_iterations=3,
        primary_model="google_ai_studio/answer-primary", signature_provider="google_ai_studio",
    )
    assert len(calls) == 3
    after_guard = json.dumps(calls[1 if offered else 2]["messages"])
    assert "status: finished" not in after_guard
    if offered:
        assert calls[1]["tools"] and TOON_RESULT_RETRY_PROMPT in after_guard
        assert CURRENT_TOOL_EVIDENCE in json.dumps(calls[2]["messages"])
    else:
        assert calls[2]["tools"] is None and TOON_RESULT_RETRY_PROMPT not in after_guard
        _assert_clean_recovery_payload(calls[2])
    assert "".join(chunk for chunk in output if isinstance(chunk, str)) == ANSWER
    assert not any(isinstance(chunk, dict) and chunk.get("__main_processing_failure__") for chunk in output)


@pytest.mark.parametrize("guarded", [False, True])
# contract-test: supporting surface=rest_api assertions=ai-model-routing.recovery.affordable-current-models
async def test_gemini_final_synthesis_and_retry_remove_tool_selection_guidance(answer_recovery_runner, guarded):
    prefix = "Verified opening. "
    protocol = "```toon\napp_id: web\nskill_id: search\nstatus: finished\n```"
    replies = [[_completed_tool_call()], [prefix + protocol if guarded else ANSWER]]
    if guarded:
        replies.append([ANSWER])
    output, calls, _ = await answer_recovery_runner(
        replies, alternate_model=CROSS_PROVIDER_MODEL, live_tool_call=True,
        primary_model="google_ai_studio/answer-primary", signature_provider="google_ai_studio",
    )
    assert len(calls) == (3 if guarded else 2)
    assert all(call["provider_id"] == "google" and call["model_id"] == "answer-primary" for call in calls)
    assert TOOL_DISCIPLINE in calls[0]["messages"][0]["content"]
    for call in calls[1:]:
        system = next(message["content"] for message in call["messages"] if message["role"] == "system")
        assert TOOL_DISCIPLINE not in system
        assert "Simply decide which tool to call" not in system
        assert BASE_INSTRUCTIONS["base_ethics_instruction"] in system
        assert BASE_INSTRUCTIONS["base_privacy_instruction"] in system
        assert main_processor.ANSWER_RECOVERY_INSTRUCTION in system
        assert call["tools"] is None and call["tool_choice"] == "none"
    if guarded:
        _assert_clean_recovery_payload(calls[-1])
        assert prefix in json.dumps(calls[-1]["messages"])
    assert "".join(chunk for chunk in output if isinstance(chunk, str)) == (prefix + ANSWER if guarded else ANSWER)
    assert not any(isinstance(chunk, dict) and chunk.get("__main_processing_failure__") for chunk in output)


@pytest.mark.parametrize("request_count", [1, 3])
@pytest.mark.parametrize("quota_used_up", [True, False])
# contract-test: supporting surface=gui.web assertions=web-search.provider-error.visible
async def test_a_used_up_search_quota_never_leads_to_a_second_search_round(
    answer_recovery_runner, request_count: int, quota_used_up: bool,
) -> None:
    """The model reads why the search failed and gets no search for the rest of the answer."""
    error = SEARCH_QUOTA_USED_UP if quota_used_up else "Search provider request failed. Please try again."
    refused = {
        "results": [{"id": number, "results": [], "error": error} for number in range(1, request_count + 1)],
        "provider": "Brave Search",
        "error": "; ".join([error] * request_count),
    }
    output, calls, _ = await answer_recovery_runner(
        [[_completed_tool_call()], [ANSWER]], alternate_model=CROSS_PROVIDER_MODEL, live_tool_call=True,
        tool_iterations=4, skill_result=refused,
        primary_model="google_ai_studio/answer-primary", signature_provider="google_ai_studio",
    )
    assert len(calls) == 2
    evidence = json.dumps(calls[1]["messages"])
    assert (SEARCH_QUOTA_USED_UP in evidence) is quota_used_up
    assert ("Do not search again" in evidence) is quota_used_up
    assert bool(calls[1]["tools"]) is not quota_used_up
    assert "".join(chunk for chunk in output if isinstance(chunk, str)) == ANSWER
