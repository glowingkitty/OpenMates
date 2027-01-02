# contract-test-file: infrastructure
# backend/tests/test_main_processor_invalid_tool_calls.py
# Regression tests for invalid AI tool-call handling in main processing.
# Invalid LLM-emitted tools must not execute or surface as embeds, but their
# streamed tool_use blocks still need matched tool_result entries for provider
# protocol integrity across Gemini, Bedrock, OpenAI, Anthropic, and Mistral.

import asyncio
import copy
import importlib
import importlib.util
import ast
import inspect
import json
import logging
import sys
import types
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
import yaml

# Context integration uses real immutable guide/source models. Load the main
# module before the legacy dependency fallbacks so this file also runs alone.
from backend.apps.ai.processing import main_processor as _context_main_processor


@pytest.fixture(autouse=True)
def _repository_google_provider_catalogue(monkeypatch):
    """Exercise real route admission without the container's /app config mount."""
    config = _context_main_processor.config_manager
    google = Path(__file__).resolve().parents[1] / "providers" / "google.yml"
    monkeypatch.setattr(config, "_provider_configs", {
        **(getattr(config, "_provider_configs", None) or {}),
        "google": yaml.safe_load(google.read_text()),
    })


_INSTALLED_STUB_MODULES: dict[str, types.ModuleType] = {}


def _install_stub(module_name: str, module: types.ModuleType) -> None:
    if module_name not in sys.modules:
        sys.modules[module_name] = module
        _INSTALLED_STUB_MODULES[module_name] = module


def teardown_module() -> None:
    if sys.modules.get("backend.apps.ai.processing.main_processor") is main_processor:
        del sys.modules["backend.apps.ai.processing.main_processor"]
    processing_package = sys.modules.get("backend.apps.ai.processing")
    if getattr(processing_package, "main_processor", None) is main_processor:
        delattr(processing_package, "main_processor")
    for module_name, module in _INSTALLED_STUB_MODULES.items():
        if sys.modules.get(module_name) is module:
            del sys.modules[module_name]


toon_format_stub = types.ModuleType("toon_format")
toon_format_stub.encode = lambda value: str(value)
toon_format_stub.decode = lambda value: value
_install_stub("toon_format", toon_format_stub)

ask_skill_stub = types.ModuleType("backend.apps.ai.skills.ask_skill")
ask_skill_stub.AskSkillRequest = object
_install_stub("backend.apps.ai.skills.ask_skill", ask_skill_stub)

preprocessor_stub = types.ModuleType("backend.apps.ai.processing.preprocessor")
preprocessor_stub.PreprocessingResult = object
_install_stub("backend.apps.ai.processing.preprocessor", preprocessor_stub)

mate_utils_stub = types.ModuleType("backend.apps.ai.utils.mate_utils")
mate_utils_stub.MateConfig = object
_install_stub("backend.apps.ai.utils.mate_utils", mate_utils_stub)

llm_utils_stub = types.ModuleType("backend.apps.ai.utils.llm_utils")
llm_utils_stub.call_main_llm_stream = object
llm_utils_stub.truncate_message_history_to_token_budget = object
llm_utils_stub._transform_message_history_for_llm = lambda history: history
llm_utils_stub.AllServersFailedError = Exception
llm_utils_stub.STANDARDIZED_USER_ERROR_MESSAGE = "Model unavailable."
_install_stub("backend.apps.ai.utils.llm_utils", llm_utils_stub)

stream_utils_stub = types.ModuleType("backend.apps.ai.utils.stream_utils")
stream_utils_stub.aggregate_paragraphs = object
_install_stub("backend.apps.ai.utils.stream_utils", stream_utils_stub)

override_parser_stub = types.ModuleType("backend.core.api.app.utils.override_parser")
override_parser_stub.UserOverrides = object
_install_stub("backend.core.api.app.utils.override_parser", override_parser_stub)

for module_name, symbols in {
    "backend.apps.ai.llm_providers.mistral_client": ["ParsedMistralToolCall", "MistralUsage"],
    "backend.apps.ai.llm_providers.google_client": ["GoogleUsageMetadata", "ParsedGoogleToolCall"],
    "backend.apps.ai.llm_providers.anthropic_client": ["ParsedAnthropicToolCall", "AnthropicUsageMetadata"],
    "backend.apps.ai.llm_providers.bedrock_shared": ["ParsedBedrockToolCall", "BedrockUsageMetadata"],
    "backend.apps.ai.llm_providers.openai_shared": ["ParsedOpenAIToolCall", "OpenAIUsageMetadata"],
}.items():
    module = types.ModuleType(module_name)
    for symbol in symbols:
        setattr(module, symbol, object)
    if module_name == "backend.apps.ai.llm_providers.openai_shared":
        def _sanitize_schema_for_llm_providers(schema):
            sanitized = copy.deepcopy(schema)

            def strip_additional_properties(value):
                if isinstance(value, dict):
                    value.pop("additionalProperties", None)
                    for child in value.values():
                        strip_additional_properties(child)
                elif isinstance(value, list):
                    for child in value:
                        strip_additional_properties(child)

            strip_additional_properties(sanitized)
            return sanitized

        module._sanitize_schema_for_llm_providers = _sanitize_schema_for_llm_providers
    _install_stub(module_name, module)

provider_types_stub = types.ModuleType("backend.apps.ai.llm_providers.types")
provider_types_stub.UnifiedStreamChunk = object
provider_types_stub.StreamChunkType = object
_install_stub("backend.apps.ai.llm_providers.types", provider_types_stub)

app_metadata_stub = types.ModuleType("backend.shared.python_schemas.app_metadata_schemas")
app_metadata_stub.AppYAML = object
app_metadata_stub.AppSkillDefinition = object
_install_stub("backend.shared.python_schemas.app_metadata_schemas", app_metadata_stub)

wikipedia_stub = types.ModuleType("backend.shared.providers.wikipedia.wikipedia_api")
wikipedia_stub.normalize_wikipedia_language = lambda language: language
_install_stub("backend.shared.providers.wikipedia.wikipedia_api", wikipedia_stub)

wikipedia_context_stub = types.ModuleType("backend.apps.ai.processing.wikipedia_context")
wikipedia_context_stub.WIKIPEDIA_CONTEXT_UNAVAILABLE_MARKER = "__wikipedia_context_unavailable__"
wikipedia_context_stub.WIKIPEDIA_CONTEXT_UNAVAILABLE_MESSAGE = "Wikipedia unavailable."
wikipedia_context_stub.WIKIPEDIA_CONTEXT_UNAVAILABLE_REJECTION_REASON = "wikipedia_context_unavailable"
wikipedia_context_stub.WikipediaSafetyUnavailableError = RuntimeError
wikipedia_context_stub.format_wikipedia_reference_context = lambda references: ""

async def _resolve_wikipedia_reference_context(*_args, **_kwargs):
    return []

wikipedia_context_stub.resolve_wikipedia_reference_context = _resolve_wikipedia_reference_context
_install_stub("backend.apps.ai.processing.wikipedia_context", wikipedia_context_stub)

tracing_stub = types.ModuleType("backend.shared.python_utils.tracing.ai_observability")

class _SpanStub:
    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return None

tracing_stub.ai_phase_span = lambda *_args, **_kwargs: _SpanStub()
tracing_stub.observe_ai_stream = lambda *_args, **_kwargs: _SpanStub()
_install_stub("backend.shared.python_utils.tracing.ai_observability", tracing_stub)

secrets_stub = types.ModuleType("backend.core.api.app.utils.secrets_manager")
secrets_stub.SecretsManager = object
_install_stub("backend.core.api.app.utils.secrets_manager", secrets_stub)

config_stub = types.ModuleType("backend.core.api.app.utils.config_manager")
config_stub.ConfigManager = object
config_stub.config_manager = SimpleNamespace(get_model_pricing=lambda *_args, **_kwargs: None)
_install_stub("backend.core.api.app.utils.config_manager", config_stub)

directus_stub = types.ModuleType("backend.core.api.app.services.directus.directus")
directus_stub.DirectusService = object
_install_stub("backend.core.api.app.services.directus.directus", directus_stub)

cache_stub = types.ModuleType("backend.core.api.app.services.cache")
cache_stub.CacheService = object
_install_stub("backend.core.api.app.services.cache", cache_stub)

encryption_stub = types.ModuleType("backend.core.api.app.utils.encryption")
encryption_stub.EncryptionService = object
_install_stub("backend.core.api.app.utils.encryption", encryption_stub)

translations_stub = types.ModuleType("backend.core.api.app.services.translations")
translations_stub.TranslationService = object
_install_stub("backend.core.api.app.services.translations", translations_stub)

tool_generator_stub = types.ModuleType("backend.apps.ai.processing.tool_generator")
tool_generator_stub.generate_tools_from_apps = object
_install_stub("backend.apps.ai.processing.tool_generator", tool_generator_stub)

audio_guard_stub = types.ModuleType("backend.apps.ai.processing.audio_recording_guard")
audio_guard_stub.AUDIO_TRANSCRIBE_SKILL_ID = "audio-transcribe"
audio_guard_stub.has_transcribed_web_audio_recording = lambda *_args, **_kwargs: False
audio_guard_stub.should_block_local_audio_transcription = lambda *_args, **_kwargs: False
_install_stub("backend.apps.ai.processing.audio_recording_guard", audio_guard_stub)

sub_chat_stub = types.ModuleType("backend.apps.ai.sub_chat_orchestration")
for symbol in [
    "count_direct_sub_chats",
    "create_orchestration_root",
    "create_sub_chat_records",
    "dispatch_sub_chat_task",
    "ensure_orchestration_envelope",
    "expand_sub_chat_requests",
    "get_sub_chat_context_policy",
    "get_sub_chat_execution_mode",
    "is_sub_chat_continuation",
    "resolve_sub_chat_depth",
    "store_pending_sub_chat_confirmation",
    "store_sub_chat_wait",
    "sub_chat_pending_key",
    "validate_sub_chat_capacity",
]:
    setattr(sub_chat_stub, symbol, object)
sub_chat_stub.MAX_AUTO_SUB_CHATS_PER_TURN = 3
sub_chat_stub.MAX_AUTO_SUB_CHAT_CREDITS = 2000
sub_chat_stub.MAX_DIRECT_SUB_CHATS_PER_PARENT = 3
_install_stub("backend.apps.ai.sub_chat_orchestration", sub_chat_stub)

skill_executor_stub = types.ModuleType("backend.apps.ai.processing.skill_executor")
skill_executor_stub.execute_skill = object
skill_executor_stub.execute_skill_with_multiple_requests = object
skill_executor_stub.SkillCancelledException = Exception
skill_executor_stub.generate_skill_task_id = lambda: "skill-task-id"
skill_executor_stub.DEFAULT_SKILL_TIMEOUT = 30
_install_stub("backend.apps.ai.processing.skill_executor", skill_executor_stub)

billing_stub = types.ModuleType("backend.shared.python_utils.billing_utils")
billing_stub.calculate_total_credits = lambda *_args, **_kwargs: 0
billing_stub.calculate_credits_from_tokens = lambda *_args, **_kwargs: 0
billing_stub.MINIMUM_CREDITS_CHARGED = 1
billing_stub.BillingError = type("BillingError", (Exception,), {})
async def _noop_credit_headroom(**_kwargs):
    return None
billing_stub.ensure_credit_headroom = _noop_credit_headroom
_install_stub("backend.shared.python_utils.billing_utils", billing_stub)

main_processor = _context_main_processor
for module_name, stub in list(_INSTALLED_STUB_MODULES.items()):
    if sys.modules.get(module_name) is stub:
        del sys.modules[module_name]
INVALID_TOOL_FALLBACK_MESSAGE = main_processor.INVALID_TOOL_FALLBACK_MESSAGE
INVALID_TOOL_RESULT_REASON = main_processor.INVALID_TOOL_RESULT_REASON
_append_tool_call_turn_to_history = main_processor._append_tool_call_turn_to_history
_get_skill_execution_args = main_processor._get_skill_execution_args
_limit_request_batch_to_budget = main_processor._limit_request_batch_to_budget
_has_diffable_embeds_for_prompt = main_processor._has_diffable_embeds_for_prompt
from backend.apps.ai.processing.memory_permission_request import (  # noqa: E402 - follows the guarded main_processor import
    build_pending_app_settings_memories_context as _build_pending_app_settings_memories_context,
)
_apply_benchmark_usage_details = main_processor._apply_benchmark_usage_details
_is_async_skill_blocked_in_orchestration = main_processor._is_async_skill_blocked_in_orchestration
_get_result_declared_charge_items = main_processor._get_result_declared_charge_items
_get_result_declared_usage_details = main_processor._get_result_declared_usage_details
_get_variable_preflight_reserved_credits = main_processor._get_variable_preflight_reserved_credits
_is_empty_post_tool_turn = main_processor._is_empty_post_tool_turn
_has_visible_text = main_processor._has_visible_text
_should_cache_skill_call_for_dedup = main_processor._should_cache_skill_call_for_dedup
_resolve_skill_usage_provider_id = main_processor.resolve_skill_usage_provider_id

# Pytest imports every selected test module during collection, before this
# module's teardown runs. Remove the stub-bound module immediately so tests
# collected later import the real implementation rather than this local copy.
if sys.modules.get("backend.apps.ai.processing.main_processor") is main_processor:
    del sys.modules["backend.apps.ai.processing.main_processor"]
processing_package = sys.modules.get("backend.apps.ai.processing")
if getattr(processing_package, "main_processor", None) is main_processor:
    delattr(processing_package, "main_processor")

# main_processor imports ToolProtocolGuard while stream_utils is stubbed above.
# Drop that cached module too: later test modules must bind the real paragraph
# aggregator when they import ToolProtocolGuard during collection.
guard_module_name = "backend.apps.ai.utils.tool_protocol_guard"
guard_module = sys.modules.get(guard_module_name)
if getattr(guard_module, "aggregate_paragraphs", None) is object:
    del sys.modules[guard_module_name]
    utils_package = sys.modules.get("backend.apps.ai.utils")
    if getattr(utils_package, "tool_protocol_guard", None) is guard_module:
        delattr(utils_package, "tool_protocol_guard")


def _load_same_turn_barrier_without_worker_bootstrap(monkeypatch):
    """Load the real pure helper without task-package autodiscovery side effects."""
    name = "backend.apps.ai.tasks.same_turn_skill_barrier"
    existing = sys.modules.get(name)
    if existing is not None:
        return existing
    source = Path(__file__).resolve().parents[1] / "apps/ai/tasks/same_turn_skill_barrier.py"
    spec = importlib.util.spec_from_file_location(name, source)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    monkeypatch.setitem(sys.modules, name, module)
    spec.loader.exec_module(module)
    return module


async def _run_mocked_protocol_guard_main_processor(
    monkeypatch,
    streams,
    *,
    truncate_history=None,
    generated_tools=None,
    ai_model_topics=None,
    request_overrides=None,
    preprocessing_overrides=None,
    cache_service=None,
    directus_service=None,
    discovered_apps_metadata=None,
    history_budget=100_000,
    base_instructions=None,
    reservation_hook=None,
    admit_on_stream=False,
    on_provider_call=None,
    user_vault_key_id=None,
    all_mates_configs=None,
    user_overrides_for_main=None,
    exact_base_instructions=False,
    resolved_chat_depth=0,
    always_include_skills=None,
    on_tool_generation=None,
    encryption_service=None,
    processor_overrides=None,
):
    """Run the real main processor loop with only external integrations mocked."""
    for name in (
        "MistralUsage",
        "GoogleUsageMetadata",
        "AnthropicUsageMetadata",
        "BedrockUsageMetadata",
        "OpenAIUsageMetadata",
        "ParsedMistralToolCall",
        "ParsedGoogleToolCall",
        "ParsedAnthropicToolCall",
        "ParsedBedrockToolCall",
        "ParsedOpenAIToolCall",
        "UnifiedStreamChunk",
    ):
        monkeypatch.setattr(main_processor, name, type(name, (), {}))
    monkeypatch.setattr(
        main_processor,
        "StreamChunkType",
        SimpleNamespace(THINKING="thinking", THINKING_REDACTED="redacted", THINKING_SIGNATURE="signature", TEXT="text"),
    )

    # Every provider boundary is local in this loop fixture, including the
    # post-tool direction assessment. A new hook must not reach the network.
    import httpx

    async def blocked_network(*_args, **_kwargs):
        raise AssertionError("External network is forbidden in processor unit tests")

    monkeypatch.setattr(httpx.AsyncClient, "send", blocked_network)
    monkeypatch.setattr(main_processor, "assess_chat_direction", AsyncMock(
        return_value=SimpleNamespace(outcome="on_track"),
    ))
    calls = []

    def call_main_llm_stream(**kwargs):
        if on_provider_call is not None:
            on_provider_call(kwargs)
        calls.append(kwargs)
        chunks = streams[len(calls) - 1]

        async def provider_stream():
            if admit_on_stream and kwargs["pre_dispatch_admission"] is not None:
                kwargs["admitted_max_tokens"] = await kwargs["pre_dispatch_admission"](
                    kwargs["model_id"], kwargs["max_tokens"],
                )
            for chunk in chunks:
                if isinstance(chunk, BaseException):
                    raise chunk
                if isinstance(chunk, dict) and "fake_google_usage" in chunk:
                    counts = chunk["fake_google_usage"]
                    usage = main_processor.GoogleUsageMetadata()
                    usage.prompt_token_count = counts[0]
                    usage.candidates_token_count = counts[1]
                    usage.user_input_tokens = None
                    usage.system_prompt_tokens = None
                    yield usage
                    continue
                if isinstance(chunk, dict) and "fake_google_tool_call" in chunk:
                    tool_call = main_processor.ParsedGoogleToolCall()
                    tool_call.function_name = chunk["fake_google_tool_call"]
                    tool_call.function_arguments_raw = json.dumps(chunk.get("arguments", {}))
                    tool_call.tool_call_id = chunk.get("tool_call_id", "fake-tool-call")
                    yield tool_call
                    continue
                yield chunk

        return provider_stream()

    async def no_task_queue_retry(*_args, **_kwargs):
        return None

    from backend.apps.ai.utils import tool_protocol_guard

    stream_utils_path = Path(__file__).parents[1] / "apps/ai/utils/stream_utils.py"
    stream_utils_spec = importlib.util.spec_from_file_location(
        "_main_processor_protocol_stream_utils", stream_utils_path
    )
    stream_utils = importlib.util.module_from_spec(stream_utils_spec)
    stream_utils_spec.loader.exec_module(stream_utils)
    monkeypatch.setattr(tool_protocol_guard, "aggregate_paragraphs", stream_utils.aggregate_paragraphs)
    monkeypatch.setattr(tool_protocol_guard, "UnifiedStreamChunk", type("ProtocolStreamChunk", (), {}))
    monkeypatch.setattr(tool_protocol_guard, "StreamChunkType", SimpleNamespace(TEXT="text"))
    monkeypatch.setattr(main_processor, "ToolProtocolGuard", tool_protocol_guard.ToolProtocolGuard)
    monkeypatch.setattr(main_processor, "call_main_llm_stream", call_main_llm_stream)
    async def reserved_for_protocol_test(**kwargs):
        return kwargs.get("requested_output_token_limit") or 1024

    monkeypatch.setattr(
        main_processor, "_reserve_authenticated_ai_turn",
        reservation_hook or reserved_for_protocol_test,
    )
    monkeypatch.setattr(main_processor, "observe_ai_stream", lambda stream, *_args, **_kwargs: stream)
    monkeypatch.setattr(
        main_processor,
        "truncate_message_history_to_token_budget",
        truncate_history or (lambda history, **_kwargs: history),
    )
    monkeypatch.setattr(main_processor, "model_history_token_budget",
                        history_budget if callable(history_budget) else lambda *_args, **_kwargs: history_budget)
    def generate_tools(**kwargs):
        if on_tool_generation is not None:
            return on_tool_generation(kwargs)
        return generated_tools or []

    monkeypatch.setattr(main_processor, "generate_tools_from_apps", generate_tools)
    # This loop fixture owns fake integration boundaries; never make real IPC
    # requests while exercising tool parsing, fallback and prompt behavior.
    monkeypatch.setattr(main_processor, "fetch_related_chat_summaries", AsyncMock(return_value=[]))
    # Spawned-chat lookups read Redis sets the fake caches do not model; chat
    # orchestration has its own tests (test_chat_orchestration_skills.py).
    monkeypatch.setattr(main_processor, "orchestration_skill_additions", AsyncMock(return_value=(set(), None)))
    monkeypatch.setattr(main_processor, "orchestration_blocked_skills", AsyncMock(return_value=(set(), None)))
    from backend.apps.workflows.skills import saved_workflow_context
    monkeypatch.setattr(saved_workflow_context, "saved_workflow_metadata", lambda *_args, **_kwargs: [])
    from backend.core.api.app.services.cache import CacheService
    monkeypatch.setattr(
        CacheService, "get_discovered_apps_metadata",
        AsyncMock(return_value=discovered_apps_metadata or {}),
    )
    from backend.shared.python_utils.recent_work_summary_client import RecentWorkSummaryClient
    monkeypatch.setattr(RecentWorkSummaryClient, "_post", AsyncMock(return_value=None))
    monkeypatch.setattr(main_processor, "evaluate_task_queue_post_turn", no_task_queue_retry)
    monkeypatch.setattr(main_processor, "resolve_sub_chat_depth", lambda _request: resolved_chat_depth)
    monkeypatch.setattr(main_processor, "has_transcribed_web_audio_recording", lambda _history: False)
    monkeypatch.setattr(
        main_processor,
        "should_include_embeds_results_view_instruction",
        lambda *_args, **_kwargs: False,
    )
    monkeypatch.setattr(main_processor, "normalize_wikipedia_language", lambda _language: "en")
    monkeypatch.setattr(
        main_processor,
        "TranslationService",
        lambda: SimpleNamespace(get_nested_translation=lambda *_args, **_kwargs: None),
    )

    request_data = SimpleNamespace(
        project_fence_bases=None,
        chat_id="chat-1",
        message_id="message-1",
        user_id="user-1",
        user_id_hash="user-hash-1",
        user_preferences={},
        mentioned_settings_memories_cleartext=None,
        historical_artifact_context=None,
        current_user_content="Compare the options.",
        active_focus_id=None,
        is_incognito=False,
        message_history=[{"role": "user", "content": "Compare the options."}],
        orchestration_id=None,
        is_sub_chat=False,
        is_sub_chat_continuation=False,
        is_async_skill_continuation=False,
        awaiting_async_skill_continuation=False,
        auto_speak_response=False,
        same_turn_batch_id=None,
        same_turn_slots=[],
        same_turn_checkpoint=None,
        is_external=False,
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
        legacy_cutover_task_id=None,
        root_legacy_cutover_task_id=None,
        root_user_message_id=None,
        is_focus_mode_continuation=False,
        recovery_preflight_id=None,
        recovery_turn_id=None,
        recovery_public_key=None,
        learning_mode=None,
        client_capabilities=[],
        is_anonymous=False,
        has_image_upload_embed=False,
        embed_file_path_index=None,
    )
    request_data.resolved_recovery_inference_task_id = lambda: None
    request_data.__dict__.update(request_overrides or {})
    def dump_request(*, include=None, **_kwargs):
        return {
            key: value for key, value in vars(request_data).items()
            if include is None or key in include
        }

    request_data.model_dump = dump_request
    preprocessing_results = SimpleNamespace(
        can_proceed=True,
        complexity="medium",
        load_app_settings_and_memories=[],
        rejection_reason=None,
        relevant_app_skills=[],
        selected_main_llm_model_id="google/test-model",
        selected_main_llm_model_name="Test model",
        selected_secondary_model_id=None,
        selected_fallback_model_id=None,
        selected_mate_id="mate-1",
        category="general",
        output_language="en",
        relevant_embedded_previews=[],
        relevant_focus_modes=[],
        enable_subchats=False,
        ai_model_topics=ai_model_topics or [],
        llm_response_temp=0.1,
        user_requested_skills_only=False,
        user_requested_focus_only=False,
    )
    preprocessing_results.__dict__.update(preprocessing_overrides or {})

    from backend.apps.ai.utils.instruction_loader import load_base_instructions
    production_instructions = load_base_instructions()
    if exact_base_instructions:
        production_instructions = base_instructions
    else:
        production_instructions.update(base_instructions or {})

    output = [
        chunk
        async for chunk in main_processor.handle_main_processing(
            "task-1",
            request_data,
            preprocessing_results,
            production_instructions,
            directus_service,
            encryption_service,
            user_vault_key_id,
            all_mates_configs or [],
            discovered_apps_metadata=discovered_apps_metadata or {},
            always_include_skills=always_include_skills,
            cache_service=cache_service,
            user_overrides=(user_overrides_for_main if user_overrides_for_main is not None
                            else SimpleNamespace(skills=None, wikipedia_references=[])),
            **(processor_overrides or {}),
        )
    ]
    return output, calls


# contract-test: supporting surface=gui.web assertions=app-skills.execution.registered-validated
async def test_argument_normalization_failure_returns_tool_error_without_dispatch(monkeypatch) -> None:
    """An early validation error must reach the model without starting a skill."""
    from toon_format import decode

    dispatched = AsyncMock()
    monkeypatch.setattr(main_processor, "execute_skill_with_multiple_requests", dispatched)
    monkeypatch.setattr(
        main_processor, "_normalize_skill_arguments",
        lambda **_kwargs: (_ for _ in ()).throw(ValueError("Malformed skill arguments")),
    )
    tool = {"type": "function", "function": {"name": "web-search", "description": "Search web."}}
    output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch,
        [
            [{"fake_google_tool_call": "web-search", "arguments": {"query": "test"}, "tool_call_id": "call-1"}],
            ["I could not search because the arguments were invalid."],
        ],
        generated_tools=[tool],
        discovered_apps_metadata={
            "web": SimpleNamespace(skills=[SimpleNamespace(
                id="search", parallel_safe=False, exclude_fields_for_llm=None, pricing=None,
                tool_schema={"type": "object", "properties": {"query": {"type": "string"}}},
            )], instructions=[], focuses=[]),
        },
        preprocessing_overrides={"selected_app_ids": ["web"], "relevant_app_skills": ["web-search"]},
    )

    dispatched.assert_not_awaited()
    assert len(calls) == 2
    tool_results = [message for message in calls[1]["message_history"]
                    if message.get("role") == "tool" and message.get("tool_call_id") == "call-1"]
    assert len(tool_results) == 1
    assert decode(tool_results[0]["content"])["status"] == "error"
    assert "Malformed skill arguments" in tool_results[0]["content"]
    assert "I could not search" in "".join(chunk for chunk in output if isinstance(chunk, str))


# contract-test: supporting surface=gui.web assertions=video-call.audio.localized-waiting
async def test_reasoning_restarts_after_visible_text_in_the_same_provider_stream(monkeypatch):
    phases = []

    async def announce():
        phases.append("thinking")

    class ProviderChunks:
        def __iter__(self):
            for phase, text in [
                ("thinking", "First thought"), ("redacted", ""), ("thinking", "Same thought"),
                ("text", "The first point. "), ("thinking", "Another thought"),
                ("thinking", "Same new thought"), ("text", "The conclusion."),
            ]:
                if phase == "thinking" and text in {"First thought", "Another thought"}:
                    assert len(phases) == (0 if text == "First thought" else 1)
                chunk = main_processor.UnifiedStreamChunk()
                chunk.type, chunk.content = phase, text
                yield chunk

    output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, [ProviderChunks()],
        processor_overrides={"on_reasoning_dispatch": announce},
    )

    assert len(calls) == 1
    assert phases == ["thinking", "thinking"]
    assert "The conclusion." in "".join(chunk for chunk in output if isinstance(chunk, str))


# contract-test: supporting surface=gui.web assertions=app-skills.execution.registered-validated
@pytest.mark.parametrize("first_turn_prefix", ["", "Let me check the current return policy. "])
async def test_answer_after_tool_turn_streams_without_ai_error(monkeypatch, first_turn_prefix) -> None:
    """DBWDT: text streamed after a tool turn must not crash the answer.

    The published-chunk list was once overwritten with a bool after each turn,
    so the next turn's text raised AttributeError and the user got a cut-off
    answer with the generic AI error.
    """
    dispatched = AsyncMock(return_value=[{"status": "finished", "results": []}])
    monkeypatch.setattr(main_processor, "execute_skill_with_multiple_requests", dispatched)
    tool = {"type": "function", "function": {"name": "web-search", "description": "Search web."}}
    first_turn = ([first_turn_prefix] if first_turn_prefix else []) + [
        {"fake_google_tool_call": "web-search", "arguments": {"query": "return policy"}, "tool_call_id": "call-1"},
    ]
    answer = "You can return the item within 30 days. Keep the receipt."
    output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch,
        [first_turn, [answer]],
        generated_tools=[tool],
        discovered_apps_metadata={
            "web": SimpleNamespace(skills=[SimpleNamespace(
                id="search", parallel_safe=False, exclude_fields_for_llm=None, pricing=None,
                tool_schema={"type": "object", "properties": {"query": {"type": "string"}}},
            )], instructions=[], focuses=[]),
        },
        preprocessing_overrides={"selected_app_ids": ["web"], "relevant_app_skills": ["web-search"]},
    )

    assert len(calls) == 2
    assert not any(
        isinstance(chunk, dict) and chunk.get("__main_processing_failure__") for chunk in output
    )
    published_text = "".join(chunk for chunk in output if isinstance(chunk, str))
    assert published_text.endswith(answer)
    assert published_text.startswith(first_turn_prefix)


# contract-test: supporting surface=rest_api assertions=chat-queued-followups.steering.safe-boundary
async def test_queued_steer_joins_only_after_complete_tool_batch_and_is_not_replayed(monkeypatch) -> None:
    """The real loop must preserve every completed result before a queued steer."""
    from backend.apps.ai.processing import queued_steering
    from backend.core.api.app.schemas.chat import AIHistoryMessage

    provider_histories = []
    boundary_calls = []
    executed_queries = []

    def capture_provider_call(kwargs):
        provider_histories.append(copy.deepcopy(kwargs["message_history"]))

    async def execute_search(**kwargs):
        query = kwargs["arguments"]["query"]
        executed_queries.append(query)
        return [{"results": [{"title": f"Finished {query}"}]}]

    async def claim_queued_steer(**kwargs):
        boundary_calls.append(set(kwargs["excluded_ids"]))
        if "queued-steer-1" in kwargs["excluded_ids"]:
            return None
        kwargs["excluded_ids"].add("queued-steer-1")
        return AIHistoryMessage(
            role="user", message_id="queued-steer-1",
            content="Use both finished results before continuing.",
            created_at=1, sender_name="user",
        )

    monkeypatch.setattr(main_processor, "execute_skill_with_multiple_requests", execute_search)
    monkeypatch.setattr(queued_steering, "consume_safe_queued_steer", claim_queued_steer)
    tool = {"type": "function", "function": {"name": "web-search", "description": "Search web."}}
    output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch,
        [
            [
                {"fake_google_tool_call": "web-search", "arguments": {"query": "first"}, "tool_call_id": "call-first"},
                {"fake_google_tool_call": "web-search", "arguments": {"query": "second"}, "tool_call_id": "call-second"},
            ],
            [{"fake_google_tool_call": "web-search", "arguments": {"query": "third"}, "tool_call_id": "call-third"}],
            ["Done."],
        ],
        generated_tools=[tool],
        discovered_apps_metadata={
            "web": SimpleNamespace(skills=[SimpleNamespace(
                id="search", parallel_safe=False, exclude_fields_for_llm=None,
                tool_schema={"type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"]},
            )], instructions=[], focuses=[]),
        },
        preprocessing_overrides={"selected_app_ids": ["web"], "relevant_app_skills": ["web-search"]},
        on_provider_call=capture_provider_call,
    )

    assert len(calls) == 3
    assert executed_queries == ["first", "second", "third"]
    assert boundary_calls == [set(), {"queued-steer-1"}]
    assert not any(message.get("message_id") == "queued-steer-1" for message in provider_histories[0])
    second_history = provider_histories[1]
    first_results = [
        (index, message) for index, message in enumerate(second_history)
        if message.get("role") == "tool" and message.get("tool_call_id") in {"call-first", "call-second"}
    ]
    assert [message["tool_call_id"] for _, message in first_results] == ["call-first", "call-second"]
    assert "Finished first" in first_results[0][1]["content"]
    assert "Finished second" in first_results[1][1]["content"]
    steer_positions = [
        index for index, message in enumerate(second_history)
        if message.get("message_id") == "queued-steer-1"
    ]
    assert len(steer_positions) == 1
    assert first_results[-1][0] < steer_positions[0]
    third_history = provider_histories[2]
    assert sum(message.get("message_id") == "queued-steer-1" for message in third_history) == 1
    assert [message["tool_call_id"] for message in third_history if message.get("role") == "tool"] == [
        "call-first", "call-second", "call-third",
    ]
    assert "Done." in "".join(chunk for chunk in output if isinstance(chunk, str))


# contract-test: supporting surface=rest_api assertions=chat-queued-followups.steering.active-artifact
async def test_recipe_corrections_stage_in_order_after_a_provider_cycle_without_tools(monkeypatch) -> None:
    from backend.apps.ai.processing import queued_steering
    from backend.apps.ai.processing.active_artifact_steering import ArtifactFile, ArtifactSnapshot
    from backend.core.api.app.schemas.chat import AIHistoryMessage

    recipe = ArtifactSnapshot(
        "existing-card", "task-1", "code", 1,
        (ArtifactFile("recipe.html", "html", "<header style='background: blue'>Recipe</header>"),), {},
    )
    red = "Make the existing app header red."
    font = "Use Lexend Deca in the same recipe app."
    messages = iter([
        AIHistoryMessage(role="user", message_id="red", content=red, created_at=2),
        AIHistoryMessage(role="user", message_id="font", content=font, created_at=3),
    ])

    async def claim(**kwargs):
        assert kwargs["active_input_target"] == ("task-1", None)
        return next(messages, None)

    monkeypatch.setattr(queued_steering, "consume_safe_queued_steer", claim)
    working = "The current recipe app is ready."
    replacement = "<header style='background:red;font-family:Lexend Deca'>Recipe</header>"
    proposed = json.dumps({"files": [{"path": "recipe.html", "content": replacement}]})
    read = AsyncMock(return_value=recipe)
    publish = AsyncMock(return_value=True)
    histories = []
    cache_connection = asyncio.get_running_loop().create_future()
    cache_connection.set_result(None)
    output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, [[working], [proposed[:20], proposed[20:]]],
        cache_service=SimpleNamespace(
            client=cache_connection,
            get_pending_app_settings_memories_request=AsyncMock(return_value=None),
            peek_steer_queued_message=AsyncMock(return_value={"raw": "queue"}),
        ),
        request_overrides={"current_user_content": "Build a recipe app"},
        processor_overrides={"read_steerable_artifact": read, "publish_artifact_revision": publish},
        on_provider_call=lambda kwargs: histories.append(copy.deepcopy(kwargs["message_history"])),
    )
    assert len(calls) == 2
    assert calls[1]["tool_choice"] == "none"
    assert red not in [message["content"] for message in histories[0]]
    assert [message["content"] for message in histories[1] if message.get("message_id") in {"red", "font"}] == [red, font]
    assert "".join(chunk for chunk in output if isinstance(chunk, str)).strip() == working
    publish.assert_awaited_once()
    old, draft = publish.await_args.args
    assert old.embed_id == "existing-card"
    assert old.replacement_files(draft)[0].content == replacement


@pytest.fixture
def private_focus_activation_context(monkeypatch):
    """Mock authority/provider boundaries, retaining real phase parsing and prompts."""
    from backend.apps.ai.processing import focus_phases
    from backend.core.api.app.services.embed_service import EmbedService
    from backend.core.api.app.services.project_write_authorization_service import ProjectWriteAuthorizationService
    # Queue dispatch is an external boundary. Importing the worker's actual
    # celery_config executes task autodiscovery (email/PDF/all app workers),
    # which this processor test neither needs nor exercises.
    countdown = Mock()
    celery_config = types.ModuleType("backend.core.api.app.tasks.celery_config")
    celery_config.app = SimpleNamespace(send_task=countdown)
    monkeypatch.setitem(sys.modules, celery_config.__name__, celery_config)
    # Public Focus scheduling reads this task's delay, while private Focus
    # must not schedule it. Isolate both leaves used by those real branches;
    # importing the task module would bootstrap the entire AI worker package.
    focus_task = types.ModuleType("backend.apps.ai.tasks.focus_mode_auto_confirm_task")
    focus_task.FOCUS_MODE_AUTO_CONFIRM_COUNTDOWN = 5
    monkeypatch.setitem(sys.modules, focus_task.__name__, focus_task)

    active_id = "project-focus:project-1:old-specialist"
    other_id = "project-focus:project-1:other-specialist"
    instruction = """---
phases_version: 1
phases:
  - id: intake
    title: Intake
    instructions: Earlier phase instruction sentinel.
    requirements:
      - id: intake_done
        text: Goal established.
  - id: current
    title: Current phase
    instructions: Current phase instruction sentinel.
    requirements:
      - id: confirmed
        type: user_confirmation
        text: User confirms the proposed direction.
---
## System prompt
Full accepted specialist instruction sentinel.
"""
    definition = focus_phases.parse_project_phase_focus(instruction, active_id)
    state = focus_phases.restore_state(definition, focus_id=active_id, chat_id="chat-1")
    state.phase_id = "current"
    private_document = AsyncMock(return_value={"instruction": instruction, "item_revision": "revision-1"})
    monkeypatch.setattr(main_processor.agentic_context, "private_focus_document", private_document)
    monkeypatch.setattr(main_processor.agentic_context, "private_focus_candidates", AsyncMock(return_value=[
        {"id": active_id, "title": "Old specialist", "summary": "Existing saved specialist"},
        {"id": other_id, "title": "Other specialist", "summary": "A valid switch candidate"},
    ]))
    monkeypatch.setattr(main_processor.agentic_context, "fresh_project", AsyncMock(return_value=None))
    monkeypatch.setattr(ProjectWriteAuthorizationService, "get_active_focus", AsyncMock(return_value=None))
    monkeypatch.setattr(main_processor, "_load_main_agentic_context", AsyncMock(return_value=("", [])))
    # Decision inference is external; retaining the saved current phase is the
    # deterministic behavior under test, rather than making a paid Jev call.
    monkeypatch.setattr(focus_phases.FocusPhaseRuntime, "evaluate", AsyncMock(return_value=False))
    invalidate = AsyncMock()
    monkeypatch.setattr(focus_phases, "invalidate_phase_runtime", invalidate)
    embed = AsyncMock(return_value={"embed_id": "unexpected-activation", "embed_reference": "unexpected-embed"})
    monkeypatch.setattr(EmbedService, "create_focus_mode_activation_embed", embed)
    class Cache:
        get_pending_app_settings_memories_request = AsyncMock(return_value=None)
        store_pending_focus_activation = AsyncMock(return_value=True)

        @property
        def client(self):
            async def no_redis():
                return None
            return no_redis()

    return SimpleNamespace(active_id=active_id, other_id=other_id, state=state,
        private_document=private_document, cache=Cache(), embed=embed,
        countdown=countdown, confirmation_delay=focus_task.FOCUS_MODE_AUTO_CONFIRM_COUNTDOWN,
        invalidate=invalidate)


def _private_focus_request_overrides(context, *, active=True):
    return {
        "active_focus_id": context.active_id if active else None,
        "is_focus_mode_continuation": active,
        "focus_phase_state": {context.active_id: context.state.model_dump()} if active else {},
    }


# contract-test: supporting surface=rest_api assertions=focus-modes.full-instruction,focus-modes.project-specialist-composition
@pytest.mark.parametrize("active", [True, False])
async def test_private_focus_activation_offer_excludes_only_accepted_specialist(
    monkeypatch, private_focus_activation_context, active
) -> None:
    context = private_focus_activation_context
    answer = "The accepted specialist continues with the current phase."
    output, calls = await _run_mocked_protocol_guard_main_processor(monkeypatch, [[answer]],
        request_overrides=_private_focus_request_overrides(context, active=active),
        preprocessing_overrides={"relevant_focus_modes": [context.active_id, context.other_id]},
        cache_service=context.cache)
    activation = next(tool["function"] for tool in calls[0]["tools"]
        if tool["function"]["name"] == "activate_focus_mode")
    for description in (activation["description"], activation["parameters"]["properties"]["focus_id"]["description"]):
        assert context.other_id in description
        assert (context.active_id in description) is (not active)
    if active:
        assert "Full accepted specialist instruction sentinel." in calls[0]["system_prompt"]
        assert "Current phase: current: Current phase" in calls[0]["system_prompt"]
        assert "Current phase instruction sentinel." in calls[0]["system_prompt"]
        assert "[user_confirmation] User confirms the proposed direction." in calls[0]["system_prompt"]
        assert "Earlier phase instruction sentinel." not in calls[0]["system_prompt"]
        assert any(call.kwargs.get("require_accepted", True) for call in context.private_document.await_args_list)
        phases = [chunk["states"] for chunk in output if isinstance(chunk, dict) and chunk.get("__focus_phases_updated__")]
        assert phases
        assert all(states[context.active_id]["phase_id"] == "current" for states in phases)
    assert "".join(chunk for chunk in output if isinstance(chunk, str)) == answer
    context.embed.assert_not_awaited()
    context.cache.store_pending_focus_activation.assert_not_awaited()
    context.countdown.assert_not_called()
    context.invalidate.assert_not_awaited()


# contract-test: supporting surface=rest_api assertions=focus-modes.project-specialist-composition,focus-modes.full-instruction
@pytest.mark.parametrize("target", ["same-active", "malformed"])
async def test_private_focus_repeated_or_malformed_activation_cannot_restart_countdown(
    monkeypatch, private_focus_activation_context, target
) -> None:
    context = private_focus_activation_context
    focus_id = context.active_id if target == "same-active" else "project-focus:malformed"
    answer = "Continuing the already accepted specialist without another activation."
    output, calls = await _run_mocked_protocol_guard_main_processor(monkeypatch,
        [[{"fake_google_tool_call": "activate_focus_mode", "arguments": {"focus_id": focus_id}}], [answer]],
        request_overrides=_private_focus_request_overrides(context),
        preprocessing_overrides={"relevant_focus_modes": [context.active_id, context.other_id]},
        cache_service=context.cache)
    assert len(calls) == 2
    assert "".join(chunk for chunk in output if isinstance(chunk, str)) == answer
    assert "Full accepted specialist instruction sentinel." in calls[1]["system_prompt"]
    assert "Current phase: current: Current phase" in calls[1]["system_prompt"]
    assert not any(isinstance(chunk, dict) and chunk.get("__awaiting_focus_mode_confirmation__") for chunk in output)
    context.embed.assert_not_awaited()
    context.cache.store_pending_focus_activation.assert_not_awaited()
    context.countdown.assert_not_called()
    context.invalidate.assert_not_awaited()


async def test_model_topic_adds_catalogue_context_to_main_prompt(monkeypatch) -> None:
    monkeypatch.setattr(main_processor.config_manager, "get_provider_configs", lambda: {}, raising=False)
    monkeypatch.setattr(
        main_processor,
        "build_ai_model_catalogue_context",
        lambda _providers, topics, **_kwargs: "RECENT_MODEL_FACTS" if topics == ["llm"] else "",
    )
    _output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch,
        [["Recent models are available."]],
        ai_model_topics=["llm"],
    )
    assert "RECENT_MODEL_FACTS" in calls[0]["system_prompt"]
    assert "Do not center older models" in calls[0]["system_prompt"]


# contract-test: supporting surface=gui.web assertions=app-skills.execution.registered-validated
@pytest.mark.parametrize("recovery_succeeds", [True, False])
async def test_final_no_tools_turn_recovers_from_provider_tool_call_without_executing_it(
    monkeypatch, recovery_succeeds: bool
) -> None:
    monkeypatch.setattr(main_processor, "MAX_TOOL_CALL_ITERATIONS", 1)
    answer = "Here is the answer from the results already gathered."
    recovery_chunk = answer if recovery_succeeds else {"fake_google_tool_call": "web-search"}
    output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch,
        [[{"fake_google_tool_call": "web-search"}], [recovery_chunk]],
        generated_tools=[{"type": "function", "function": {"name": "web-search", "description": "Search the web."}}],
    )

    assert len(calls) == 2
    assert all(call["tool_choice"] == "none" and call["tools"] is None for call in calls)
    assert main_processor.ANSWER_RECOVERY_INSTRUCTION in calls[1]["system_prompt"]
    if recovery_succeeds:
        assert "".join(chunk for chunk in output if isinstance(chunk, str)) == answer
        assert not any(isinstance(chunk, dict) and chunk.get("__main_processing_failure__") for chunk in output)
    else:
        assert {"__main_processing_failure__": True, "reason": "empty_post_tool_response"} in output
    assert not any(isinstance(chunk, dict) and "embed_id" in chunk for chunk in output)
    assert not any(isinstance(chunk, dict) and "__tool_calls_info__" in chunk for chunk in output)


# contract-test: supporting surface=gui.web assertions=app-skills.execution.registered-validated
async def test_final_no_tools_turn_keeps_answer_without_executing_provider_tool_call(monkeypatch) -> None:
    monkeypatch.setattr(main_processor, "MAX_TOOL_CALL_ITERATIONS", 1)
    answer = "Here is the answer from the results already gathered."
    output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch,
        [[{"fake_google_tool_call": "web-search"}, answer]],
        generated_tools=[{"type": "function", "function": {"name": "web-search", "description": "Search the web."}}],
    )

    assert len(calls) == 1
    assert "".join(chunk for chunk in output if isinstance(chunk, str)) == answer
    assert not any(isinstance(chunk, dict) and chunk.get("__main_processing_failure__") for chunk in output)


async def _run_project_dispatch_batch(monkeypatch, tool_batch):
    from backend.core.api.app.services import project_file_operation_service as service_module
    from backend.core.api.app.services.project_write_authorization_service import (
        ProjectWriteAuthorizationService,
    )

    focus = {
        "project_id": "project-1", "focus_id": "focus-1",
        "focus_id_hash": "focus-hash", "instruction": "", "team_id": None,
    }
    monkeypatch.setattr(
        ProjectWriteAuthorizationService, "get_active_focus",
        AsyncMock(return_value=focus),
    )
    operation_calls = []

    class FakeOperationService:
        def __init__(self, _cache):
            pass

        async def create_operation(self, **kwargs):
            operation_calls.append(kwargs)
            return {"operation_id": kwargs["operation_id"], "operation": kwargs["operation"]}

        async def get_job(self, **_kwargs):
            return {"episode_id": "episode-1"}

        async def publish_available(self, _record):
            return True

    monkeypatch.setattr(service_module, "ProjectFileOperationService", FakeOperationService)
    tasks_package = types.ModuleType("backend.apps.ai.tasks")
    tasks_package.__path__ = []
    continuation_module = types.ModuleType("backend.apps.ai.tasks.async_skill_continuation")
    cached_context = AsyncMock()
    continuation_module.cache_async_skill_continuation_context = cached_context
    continuation_module.async_skill_continuation_key = lambda operation_id: f"continuation:{operation_id}"
    continuation_module.release_unoffered_async_recovery_handoff = AsyncMock()
    operation_tasks = types.ModuleType("backend.core.api.app.tasks.project_file_operation_tasks")
    operation_tasks.schedule_project_file_operation_deadlines = Mock()
    monkeypatch.setitem(sys.modules, tasks_package.__name__, tasks_package)
    monkeypatch.setitem(sys.modules, continuation_module.__name__, continuation_module)
    monkeypatch.setitem(sys.modules, operation_tasks.__name__, operation_tasks)

    loop = asyncio.get_running_loop()
    client = loop.create_future()
    client.set_result(None)
    cache = SimpleNamespace(
        client=client, get=AsyncMock(return_value=None),
        set=AsyncMock(return_value=True), delete=AsyncMock(return_value=True),
    )
    # No E2B consent on record: Project file tools keep the device path (projects.sandbox.device-fallback).
    directus = SimpleNamespace(project=SimpleNamespace(list_sources=AsyncMock(return_value=[])),
                               get_user_fields_direct=AsyncMock(return_value={}))
    web_execution = AsyncMock(side_effect=AssertionError("Web skill must wait for the file continuation"))
    monkeypatch.setattr(main_processor, "execute_skill_with_multiple_requests", web_execution)
    user_intent = "Read README and search the web after the Project file result arrives."
    web_tool = {"type": "function", "function": {"name": "web-search", "description": "Search web."}}
    output, model_calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch,
        [[{"fake_google_tool_call": name, "arguments": arguments, "tool_call_id": f"call-{index}"}
          for index, (name, arguments) in enumerate(tool_batch)],
         ["The model should wait for actual client results."]],
        cache_service=cache,
        directus_service=directus,
        generated_tools=[web_tool] if any(name == "web-search" for name, _ in tool_batch) else None,
        discovered_apps_metadata={
            "web": SimpleNamespace(skills=[SimpleNamespace(id="search")], instructions=[], focuses=[]),
        } if any(name == "web-search" for name, _ in tool_batch) else None,
        request_overrides={
            "client_capabilities": ["project_file_jobs"],
            "current_user_content": user_intent,
            "message_history": [{"role": "user", "content": user_intent}],
        },
        preprocessing_overrides={
            "selected_app_ids": ["projects", "web"],
            "relevant_app_skills": ["web-search"],
        },
    )
    return output, model_calls, operation_calls, cached_context, web_execution, user_intent


# contract-test: supporting surface=gui.web assertions=projects.files.executor-wait,projects.files.search-scoped
@pytest.mark.parametrize(
    ("tool_name", "expected_target"),
    [("project_search_files", "files"), ("project_search_text", "content")],
)
async def test_project_file_dispatch_yields_without_waiting_only_model_call(
    monkeypatch, tool_name: str, expected_target: str,
) -> None:
    output, model_calls, operation_calls, cached_context, web_execution, _ = (
        await _run_project_dispatch_batch(
            monkeypatch, [(tool_name, {"query": "README", "target": "wrong"})],
        )
    )
    assert len(model_calls) == 1
    assert operation_calls[0]["operation"] == "search"
    assert operation_calls[0]["arguments"]["target"] == expected_target
    assert cached_context.await_args.kwargs["defer_until_initial_response_complete"] is True
    assert cached_context.await_args.kwargs["requires_current_turn"] is True
    web_execution.assert_not_awaited()
    assert not any(isinstance(chunk, str) and "should wait" in chunk for chunk in output)


# contract-test: supporting surface=gui.web assertions=projects.files.executor-wait,projects.files.search-scoped
async def test_mixed_project_and_web_batch_defers_web_until_file_result(monkeypatch) -> None:
    output, model_calls, operation_calls, cached_context, web_execution, user_intent = (
        await _run_project_dispatch_batch(
            monkeypatch,
            [("web-search", {"requests": [{"query": "public docs"}]}),
             ("project_read_text", {"path": "README.md"})],
        )
    )
    assert len(model_calls) == 1
    assert len(operation_calls) == 1
    assert operation_calls[0]["operation"] == "read_text"
    web_execution.assert_not_awaited()
    cached_context.assert_awaited_once()
    assert cached_context.await_args.kwargs["request_data"].message_history[0]["content"] == user_intent
    assert not any(isinstance(chunk, str) and "should wait" in chunk for chunk in output)


# contract-test: supporting surface=gui.web assertions=projects.files.executor-wait
async def test_multiple_project_jobs_dispatch_only_first(monkeypatch) -> None:
    _output, model_calls, operation_calls, cached_context, web_execution, _ = (
        await _run_project_dispatch_batch(
            monkeypatch,
            [("project_list_files", {"path": "docs"}),
             ("project_read_text", {"path": "README.md"})],
        )
    )
    assert len(model_calls) == 1
    assert [call["operation"] for call in operation_calls] == ["list"]
    cached_context.assert_awaited_once()
    web_execution.assert_not_awaited()


# contract-test: supporting surface=gui.web assertions=projects.files.exact-patch,projects.files.hosted-ciphertext-commit
@pytest.mark.parametrize("committed", [True, False])
@pytest.mark.parametrize("edit_format", ["exact", "diff"])
@pytest.mark.parametrize("switch_activation", [False, True])
async def test_named_project_replacement_needs_only_one_model_call_after_commit(
    monkeypatch, committed, edit_format, switch_activation,
):
    from backend.apps.ai.processing import project_edit_prefetch, project_read_fanout
    from backend.core.api.app.services.project_write_authorization_service import ProjectWriteAuthorizationService

    focus = {
        "project_id": "project-1", "focus_id": "focus-1", "focus_id_hash": "focus-hash",
        "activation_id": "activation-1", "team_id": None,
        "instruction": "Help with work in Kitchen renovation. Follow the user's instructions and the Project's connected source guidance.",
    }
    related_started = asyncio.Event()
    target_started = asyncio.Event()
    target_finished = asyncio.Event()

    async def active_focus(*_args, **_kwargs):
        if switch_activation and target_finished.is_set():
            return {**focus, "activation_id": "activation-2"}
        return focus

    monkeypatch.setattr(ProjectWriteAuthorizationService, "get_active_focus", active_focus)
    read = project_edit_prefetch.NamedProjectRead("index.html", "a" * 64, "<h1>draft</h1>\n")
    async def read_target(**kwargs):
        target_started.set()
        await asyncio.wait_for(related_started.wait(), 1)
        kwargs["history"][-1] = {**kwargs["history"][-1], "content": read.content}
        target_finished.set()
        return read

    async def read_related(*_args):
        related_started.set()
        await asyncio.wait_for(target_started.wait(), 1)
        return []

    monkeypatch.setattr(project_edit_prefetch, "prefetch_named_edit", read_target)
    related = AsyncMock(side_effect=read_related)
    monkeypatch.setattr(main_processor, "_load_related_candidates", related)
    sandbox = AsyncMock(return_value={
        "status": "completed" if committed else "rejected", "path": read.path,
        "write_back": {"committed": [read.path] if committed else []},
    })
    monkeypatch.setattr(project_read_fanout, "run_read_text_in_sandbox", sandbox)
    # A consenting hosted Project writes edits as diff fences (covered by the warm-edit
    # tests); this test exercises the named-file tool-call path, so fence mode is off.
    from backend.apps.ai.processing import project_code_fence_commit
    monkeypatch.setattr(project_code_fence_commit, "project_code_fence_mode", AsyncMock(return_value=False))
    client = asyncio.get_running_loop().create_future()
    client.set_result(None)
    cache = SimpleNamespace(client=client, get=AsyncMock(return_value=None), set=AsyncMock(return_value=True))
    directus = SimpleNamespace(
        project=SimpleNamespace(list_sources=AsyncMock(return_value=[])),
        get_user_fields_direct=AsyncMock(return_value={}),
    )
    prompt = 'Change the heading in index.html to "meal plan".'
    replacement = {"old_text": "<h1>draft</h1>", "new_text": "<h1>meal plan</h1>"}
    arguments = {"path": read.path, "expected_base": read.expected_base, **replacement}
    if edit_format == "diff":
        arguments = {
            "path": read.path, "expected_base": read.expected_base,
            "patch": project_edit_prefetch.replacement_patch(read, arguments),
        }
    output, provider_calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch,
        [[{
            "fake_google_tool_call": "project_update_file", "tool_call_id": "edit-1",
            "arguments": arguments,
        }], ["The file still needs a retry."]],
        cache_service=cache, directus_service=directus,
        base_instructions={
            "base_code_block_instruction": "FORMATTING_GUIDE_RENDER_CODE",
            "base_document_generation_instruction": "FORMATTING_GUIDE_RENDER_DOCUMENT",
            "base_ethics_instruction": "PRESERVE_ETHICS_REQUIREMENTS",
        },
        request_overrides={
            "client_capabilities": ["project_file_jobs"], "active_project_focus": None,
            "recovery_task_id": "task-1", "recovery_preflight_id": "admission-1",
            "preprocessing_resume_ref": "server-snapshot-ref",
            "current_user_content": prompt, "message_history": [{"role": "user", "content": prompt}],
            "project_focus_documents": [], "project_context_documents": [],
            "user_preferences": {"disabled_ai_servers": {"claude-haiku-5-5": ["openrouter"]}},
        },
        preprocessing_overrides={
            "selected_app_ids": ["code"], "selected_main_llm_model_id": "anthropic/claude-haiku-5-5",
        },
    )
    related.assert_awaited_once()
    if switch_activation:
        assert not provider_calls
        sandbox.assert_not_awaited()
        assert "Project Focus changed" in "".join(chunk for chunk in output if isinstance(chunk, str))
        return
    assert sandbox.await_args.kwargs["operation_arguments"]["expected_base"] == read.expected_base
    assert "+<h1>meal plan</h1>" in sandbox.await_args.kwargs["operation_arguments"]["patch"]
    assert len(provider_calls) == (1 if committed else 2)
    assert provider_calls[0]["blocked_server_ids"] == {"openrouter"}
    assert "PRESERVE_ETHICS_REQUIREMENTS" in provider_calls[0]["system_prompt"]
    assert [tool["function"]["name"] for tool in provider_calls[0]["tools"]] == ["project_update_file"]
    assert "FORMATTING_GUIDE_" not in provider_calls[0]["system_prompt"]
    if not committed:
        assert "FORMATTING_GUIDE_RENDER_CODE" in provider_calls[1]["system_prompt"]
        assert "FORMATTING_GUIDE_RENDER_DOCUMENT" in provider_calls[1]["system_prompt"]
    text = "".join(chunk for chunk in output if isinstance(chunk, str))
    assert ("Updated `index.html`." if committed else "The file still needs a retry.") in text


# contract-test: supporting surface=gui.web assertions=app-skills.execution.registered-validated
async def test_stage_one_app_shortlist_limits_ordinary_main_prompt_instructions(monkeypatch) -> None:
    def metadata(instruction: str):
        return SimpleNamespace(
            instructions=[SimpleNamespace(
                instruction=instruction, for_embed_types=[], categories=[],
            )],
            skills=[], focuses=[],
        )

    _output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, [["Answer."]],
        discovered_apps_metadata={
            "selected": metadata("SELECTED_APP_INSTRUCTION"),
            "unrelated": metadata("UNRELATED_APP_INSTRUCTION"),
        },
        preprocessing_overrides={"selected_app_ids": ["selected"]},
    )
    assert len(calls) == 1
    prompt = calls[0]["system_prompt"]
    assert "SELECTED_APP_INSTRUCTION" in prompt
    assert "UNRELATED_APP_INSTRUCTION" not in prompt



# contract-test: supporting surface=rest_api assertions=web-browse.form-with-user,web-browse.dispatch-and-routing
@pytest.mark.parametrize("selected", [["web-browse"], ["web-search"]])
async def test_browse_form_guidance_loads_only_when_browse_is_selected(monkeypatch, selected) -> None:
    import yaml
    from backend.shared.python_schemas.app_metadata_schemas import AppInstructionDefinition

    definitions = yaml.safe_load((Path(__file__).resolve().parents[1] / "apps/web/app.yml").read_text())
    instructions = [AppInstructionDefinition.model_validate(value) for value in definitions["instructions"]]
    _output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, [["Answer."]],
        discovered_apps_metadata={"web": SimpleNamespace(
            skills=[SimpleNamespace(id="search"), SimpleNamespace(id="browse")],
            instructions=instructions, focuses=[],
        )},
        preprocessing_overrides={"selected_app_ids": ["web"], "relevant_app_skills": selected},
    )
    prompt = calls[0]["system_prompt"]
    assert ("Filling a web form together with the user" in prompt) is (selected == ["web-browse"])
    assert "wait for the user's explicit confirmation" in prompt or selected != ["web-browse"]
    # The session cap covers the whole form and cannot be raised later; a reached
    # cap is reported, never hidden behind claimed fills.
    assert ("`max_credits: 1000`" in prompt and "`budget_exceeded`" in prompt) is (selected == ["web-browse"])
    assert ("no `start_url` or `max_credits`" in prompt) is (selected == ["web-browse"])

def _baseline_search_test_catalog():
    def metadata(app_id, skill_ids):
        return SimpleNamespace(
            instructions=[SimpleNamespace(
                instruction=f"{app_id.upper()}_APP_GUIDANCE", for_embed_types=[], categories=[],
            )],
            skills=[SimpleNamespace(
                id=skill_id, description_translation_key=None,
                tool_schema={"type": "object", "properties": {"query": {"type": "string"}}},
            ) for skill_id in skill_ids],
            focuses=[],
        )
    return {"web": metadata("web", ["search", "read"]),
            "images": metadata("images", ["search", "view"]),
            "unrelated": metadata("unrelated", ["search"])}


def _configured_baseline_search_skills():
    import yaml
    config = yaml.safe_load((Path(__file__).parents[1] / "apps/ai/app.yml").read_text())
    return next(skill for skill in config["skills"] if skill["id"] == "ask")["skill_config"]["always_include_skills"]


# contract-test: supporting surface=gui.web assertions=app-skills.execution.registered-validated,app-skills.images.reference-handoff,web-search.surface-parity
@pytest.mark.parametrize("selected_apps", [None, [], ["unrelated"]])
async def test_baseline_searches_reach_provider_without_preprocessing_selection(monkeypatch, selected_apps):
    from backend.apps.ai.processing.tool_generator import generate_tools_from_apps
    baseline = _configured_baseline_search_skills()
    assert set(baseline) == {"web-search", "images-search", "videos-search"}
    _output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, [["Answer without needing a search."]],
        discovered_apps_metadata=_baseline_search_test_catalog(),
        preprocessing_overrides={"selected_app_ids": selected_apps, "relevant_app_skills": []},
        always_include_skills=baseline + ["images-view"],
        on_tool_generation=lambda kwargs: generate_tools_from_apps(**kwargs),
    )
    assert len(calls) == 1
    # The test catalogue has no videos app, so its baseline skill is not offered.
    assert {tool["function"]["name"] for tool in calls[0]["tools"]} == set(baseline) - {"videos-search"}
    assert "WEB_APP_GUIDANCE" in calls[0]["system_prompt"]
    assert "IMAGES_APP_GUIDANCE" in calls[0]["system_prompt"]
    assert "UNRELATED_APP_GUIDANCE" not in calls[0]["system_prompt"]


# contract-test: supporting surface=gui.web assertions=app-skills.execution.registered-validated
@pytest.mark.parametrize("restriction,expected", [
    ("exact", {"web-read"}), ("disabled", set()), ("mate-none", set()),
    ("mate-web", {"web-search"}), ("unregistered", {"web-search"}),
])
async def test_baseline_searches_preserve_tool_permissions(monkeypatch, restriction, expected):
    from backend.apps.ai.processing.tool_generator import generate_tools_from_apps
    metadata = _baseline_search_test_catalog()
    if restriction == "unregistered":
        del metadata["images"]
    _output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, [["Answer."]], discovered_apps_metadata=metadata,
        preprocessing_overrides={"selected_app_ids": [],
            "relevant_app_skills": ["web-read"] if restriction == "exact" else [],
            "user_requested_skills_only": restriction == "exact"},
        request_overrides={"user_preferences": {"apps_enabled": False}} if restriction == "disabled" else {},
        all_mates_configs=[SimpleNamespace(id="mate-1", default_system_prompt="Mate guidance.", learning_mode_system_prompt="Learning.", voice_system_prompt="Voice.", voice_learning_mode_system_prompt="Voice learning.", collaborative_build_system_prompt=None,
            tools=[] if restriction == "mate-none" else ["web"])] if restriction.startswith("mate-") else [],
        always_include_skills=_configured_baseline_search_skills(),
        on_tool_generation=lambda kwargs: generate_tools_from_apps(**kwargs),
    )
    assert {tool["function"]["name"] for tool in calls[0]["tools"] or []} == expected


# contract-test: supporting surface=rest_api assertions=ai-model-routing.defaults.google-tier-profiles
async def test_no_tool_dispatch_prunes_only_unavailable_tool_guidance(monkeypatch) -> None:
    """Compare the actual prompts sent to the provider for identical chat context."""
    ethics = "Always answer safely and accurately."
    temporal = "Use the current date for time-sensitive answers."
    discipline = "TOOL_THINKING_ONLY: Wait for tool output before reasoning about it."
    proactive = "PROACTIVE_SKILLS_ONLY: Call a useful available skill."
    base_instructions = {
        "base_ethics_instruction": ethics,
        "base_temporal_awareness_instruction": temporal,
        "base_tool_thinking_discipline_instruction": discipline,
        "base_proactive_skill_usage_instruction": proactive,
    }
    app_metadata = {"web": SimpleNamespace(skills=[], instructions=[], focuses=[])}
    kwargs = {
        "streams": [["Berlin."]],
        "base_instructions": base_instructions,
        "discovered_apps_metadata": app_metadata,
        "preprocessing_overrides": {
            "relevant_app_skills": ["web-search"],
            "selected_app_ids": ["web"],
            "selected_main_llm_model_id": "google/gemini-3.8-flash",
            "selected_main_llm_thinking_level": "LOW",
            "output_language": "de",
        },
    }
    _output, no_tool_calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, generated_tools=[], **kwargs,
    )
    web_tool = {"type": "function", "function": {"name": "web-search", "description": "Search."}}
    _output, tool_calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, generated_tools=[web_tool], **kwargs,
    )

    no_tool = no_tool_calls[0]
    with_tool = tool_calls[0]
    assert no_tool["tools"] == []
    assert with_tool["tools"] == [web_tool]
    assert no_tool["thinking_level"] == with_tool["thinking_level"] == "LOW"
    for rule in (ethics, temporal, main_processor.INTERACTIVE_QUESTIONS_INSTRUCTION,
                 "You MUST respond entirely in German"):
        assert rule in no_tool["system_prompt"]
        assert rule in with_tool["system_prompt"]
    assert discipline not in no_tool["system_prompt"]
    assert proactive not in no_tool["system_prompt"]
    assert discipline in with_tool["system_prompt"]
    assert proactive in with_tool["system_prompt"]
    assert len(with_tool["system_prompt"].encode()) - len(no_tool["system_prompt"].encode()) == (
        len(discipline.encode()) + len(proactive.encode()) + 4
    )


# contract-test: supporting surface=rest_api assertions=ai-model-routing.preprocessing.conditional-context
async def test_proven_first_turn_fact_omits_interactive_protocol_in_provider_prompt(monkeypatch) -> None:
    """Capture the actual main provider prompt after the complete fact gate."""
    question = "What’s the capital of Spain?"
    safety = "SAFETY_RULE: Answer safely and protect privacy."
    composer = "COMPOSER_RULE: Offer a contextual next message when useful."
    persona = "PERSONA_RULE: Answer as the selected general knowledge Mate."
    identity = "MODEL_RULE: {MODEL_NAME} ({MODEL_ID})"
    _output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch,
        [["Madrid."]],
        generated_tools=[],
        request_overrides={
            "current_user_content": question,
            "message_history": [{"role": "user", "content": question}],
            "admission_context": {
                "scope_complete": True,
                "context_revision": "server-admission-v1",
                "explicit_related_task_ids": [],
            },
            "related_task_candidates": [],
        },
        preprocessing_overrides={
            "context_fast_path": True,
            "plain_prose_response": True,
            "complexity": "low",
            "early_task_area": "general",
            "selected_app_ids": [],
            "selected_main_llm_model_id": "google/gemini-3.8-flash",
            "selected_main_llm_model_name": "Gemini 3.8 Flash",
            "selected_main_llm_thinking_level": "LOW",
        },
        base_instructions={
            "base_ethics_instruction": safety,
            "follow_up_instruction": composer,
            "creator_and_used_model_instruction": identity,
        },
        all_mates_configs=[SimpleNamespace(
            id="mate-1", default_system_prompt=persona, tools=None, learning_mode_system_prompt="Learning.", voice_system_prompt="Voice.", voice_learning_mode_system_prompt="Voice learning.", collaborative_build_system_prompt=None,
        )],
        user_overrides_for_main=SimpleNamespace(
            skills=None, wikipedia_references=[], has_overrides=False,
        ),
    )
    assert len(calls) == 1
    call = calls[0]
    assert call["tools"] == []
    assert call["model_id"] == "google/gemini-3.8-flash"
    assert call["thinking_level"] == "LOW"
    prompt = call["system_prompt"]
    assert main_processor.INTERACTIVE_QUESTIONS_INSTRUCTION not in prompt
    for instruction in (safety, persona, composer,
                        "MODEL_RULE: Gemini 3.8 Flash (google/gemini-3.8-flash)"):
        assert instruction in prompt


# contract-test: supporting surface=rest_api assertions=app-skills.execution.registered-validated
@pytest.mark.parametrize("forwarded_kind", ["task_create", "app_skill", "start_sub_chats"])
async def test_tool_guidance_matches_final_forwarded_capability(monkeypatch, forwarded_kind: str) -> None:
    """Capture the primary prompt after the final tool boundary."""
    from backend.apps.ai.processing.task_tool_context import TaskToolContext

    expose_subchats = forwarded_kind == "start_sub_chats"
    monkeypatch.setattr(main_processor, "should_expose_subchat_tool", lambda **_kwargs: expose_subchats)
    monkeypatch.setattr(main_processor, "create_orchestration_root", AsyncMock())
    directus_service = None
    request_overrides = {}
    if forwarded_kind == "task_create":
        task_context = TaskToolContext(
        user_id="user-1", chat_id="chat-1",
        attached_tasks=[{"task_id": "task-1", "status": "open", "primary_chat_id": "chat-1", "version": 1}],
    )
        monkeypatch.setattr(main_processor, "resolve_task_tool_context", AsyncMock(return_value=task_context))
        directus_service = SimpleNamespace(user_task=object())
        request_overrides["client_capabilities"] = ["task_update_jobs"]
    app_tool = {"type": "function", "function": {"name": "web-search", "description": "Search."}}
    generated_tools = [app_tool] if forwarded_kind == "app_skill" else []
    safety = "SAFETY_AND_PII_RULE: Protect personal information and answer safely."
    discipline = "TOOL_DISCIPLINE_RULE: Wait for actual tool results."
    proactive = "APP_SKILL_RULE: Use a useful available app skill."
    run_kwargs = dict(
        generated_tools=generated_tools,
        discovered_apps_metadata={"web": SimpleNamespace(
            skills=[SimpleNamespace(id="search")], instructions=[], focuses=[],
        )},
        preprocessing_overrides={
            "selected_app_ids": ["web"],
            "relevant_app_skills": [] if expose_subchats else ["web-search"],
            "enable_subchats": forwarded_kind != "app_skill",
        },
        base_instructions={
            "base_ethics_instruction": safety,
            "base_tool_thinking_discipline_instruction": discipline,
            "base_proactive_skill_usage_instruction": proactive,
        },
        request_overrides=request_overrides,
        directus_service=directus_service,
    )
    output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, streams=[["A safe answer."]], **run_kwargs,
    )

    assert len(calls) == 1
    primary = calls[0]["system_prompt"]
    # Task creation is the inline task block; an attached open Task gets the runtime edit tools.
    assert [tool["function"]["name"] for tool in calls[0]["tools"]] == {
        "task_create": ["task_update", "task_complete", "task_move", "task_block"],
        "app_skill": ["web-search"], "start_sub_chats": ["start_sub_chats"],
    }[forwarded_kind]
    assert safety in primary
    assert main_processor.INTERACTIVE_QUESTIONS_INSTRUCTION in primary
    assert (discipline in primary) is not expose_subchats
    assert (proactive in primary) is (forwarded_kind == "app_skill")
    assert ("### Sub-Chats (Sub-Agents) Orchestration Instruction:" in primary) is expose_subchats
    if expose_subchats:
        # Delegation is a general rule for splittable work, not a Deep research special case.
        assert "two or more independent, substantial parts" in primary
        assert "Do not delegate simple, short or single-answer requests" in primary
        assert "For Deep research, explicitly require web-read" not in primary
    assert "A safe answer." in "".join(chunk for chunk in output if isinstance(chunk, str))

    if forwarded_kind == "task_create":
        monkeypatch.setattr(main_processor, "MAX_TOOL_CALL_ITERATIONS", 1)
        _output, recovery_calls = await _run_mocked_protocol_guard_main_processor(
            monkeypatch,
            streams=[[{"fake_google_tool_call": "unavailable-tool"}], ["A safe answer."]],
            **run_kwargs,
        )
        assert len(recovery_calls) == 2
        for call in recovery_calls:
            prompt = call["system_prompt"]
            assert call["tools"] is None
            assert safety in prompt
            assert main_processor.INTERACTIVE_QUESTIONS_INSTRUCTION in prompt
            assert proactive not in prompt
            assert "### Sub-Chats (Sub-Agents) Orchestration Instruction:" not in prompt
        assert main_processor.ANSWER_RECOVERY_INSTRUCTION in recovery_calls[1]["system_prompt"]


# contract-test: supporting surface=rest_api assertions=tasks.lifecycle.visible,ai-model-routing.defaults.google-tier-profiles
@pytest.mark.parametrize("question, expects_task_tool", [
    ("What's the capital of Spain?", False),
    ("What task should I create?", True),
])
async def test_simple_personal_turn_forwards_task_tool_only_for_task_intent(
    monkeypatch, question: str, expects_task_tool: bool,
) -> None:
    """Exercise the real main loop's Task boundary with a mocked provider."""
    from backend.apps.ai.processing.task_tool_context import TaskToolContext

    task_lookup = AsyncMock(return_value=TaskToolContext(
        user_id="user-1", chat_id="chat-1",
        attached_tasks=[{"task_id": "task-1", "status": "open", "primary_chat_id": "chat-1", "version": 1}],
    ))
    monkeypatch.setattr(main_processor, "resolve_task_tool_context", task_lookup)
    output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, [["Madrid."]],
        directus_service=SimpleNamespace(user_task=object()),
        request_overrides={
            "current_user_content": question,
            "message_history": [{"role": "user", "content": question}],
            "client_capabilities": ["task_update_jobs"],
            "admission_context": {
                "scope_complete": True,
                "context_revision": "server-admission-v1",
                "explicit_related_task_ids": [],
            },
            "related_task_candidates": [],
        },
        preprocessing_overrides={
            "context_fast_path": True,
            "complexity": "low",
            "early_task_area": "general",
            "selected_app_ids": [],
        },
    )

    assert len(calls) == 1
    assert [tool["function"]["name"] for tool in calls[0]["tools"]] == (
        ["task_update", "task_complete", "task_move", "task_block"] if expects_task_tool else []
    )
    assert task_lookup.await_count == int(expects_task_tool)
    assert "Madrid." in "".join(chunk for chunk in output if isinstance(chunk, str))


# contract-test: supporting surface=rest_api assertions=app-memories.transparency.loaded-set,app-memories.privacy.client-encrypted
@pytest.mark.parametrize("diagram_selected", [True, False])
async def test_no_tool_diagram_guidance_survives_primary_and_recovery_prompts(
    monkeypatch, diagram_selected: bool,
) -> None:
    """Capture both real provider prompts when Diagram Design can render without a tool."""
    from backend.apps.diagrams import diagram_guidance
    from backend.shared.python_utils.memory_loader import MemoryDefinition

    monkeypatch.setattr(main_processor, "MAX_TOOL_CALL_ITERATIONS", 1)
    # Keep the real pinned drawing references and receipt builder; provide the
    # app Memory metadata normally discovered from the installed app package.
    flowchart_memory = MemoryDefinition(
        id="app:diagrams:type-flowchart", title="Flowchart",
        description="Complete flowchart diagram layout and visual grammar.",
        when_to_use="Decision logic with branches", body="Flowchart guide metadata.",
        revision="a" * 64, source="app", app_id="diagrams",
    )
    monkeypatch.setattr(diagram_guidance, "load_app_memories", lambda _apps: [flowchart_memory])
    safety = "SAFETY_RULE: Answer safely."
    pii = "PII_RULE: Protect personal information."
    tool_discipline = "TOOL_ONLY_RULE: Wait for tool results."
    app_metadata = {"diagrams": SimpleNamespace(skills=[], instructions=[], focuses=[])}
    output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch,
        streams=[[{"fake_google_tool_call": "unavailable-tool"}], ["A safe answer."]],
        generated_tools=[],
        discovered_apps_metadata=app_metadata,
        preprocessing_overrides={
            "selected_app_ids": ["diagrams"] if diagram_selected else [],
            "relevant_diagram_types": ["type-flowchart"],
        },
        base_instructions={
            "base_ethics_instruction": safety + "\n" + pii,
            "base_tool_thinking_discipline_instruction": tool_discipline,
        },
    )

    assert len(calls) == 2
    assert all(call["tools"] is None and call["tool_choice"] == "none" for call in calls)
    for call in calls:
        prompt = call["system_prompt"]
        for stable_rule in (safety, pii, main_processor.INTERACTIVE_QUESTIONS_INSTRUCTION):
            assert stable_rule in prompt
        assert tool_discipline not in prompt
        assert ("Diagram Design drawing context" in prompt) is diagram_selected
        assert ("--- Diagram Design selected visual type: type-flowchart ---" in prompt) is diagram_selected
    assert main_processor.ANSWER_RECOVERY_INSTRUCTION in calls[1]["system_prompt"]

    receipts = [chunk["receipt"] for chunk in output
                if isinstance(chunk, dict) and chunk.get("__chat_context_applied__")]
    applied_diagram_memories = [memory for receipt in receipts
                                for memory in receipt.get("memories", [])
                                if memory.get("source") == "app"
                                and memory.get("id") == "app:diagrams:type-flowchart"]
    assert bool(applied_diagram_memories) is diagram_selected


# contract-test: supporting surface=gui.web assertions=app-skills.execution.registered-validated
async def test_main_processor_continues_safe_text_after_fabricated_protocol(monkeypatch) -> None:
    safe_prefix = "## Practical comparison\n\nThe first option is easier to operate.\n\n"
    continuation = "The second option offers finer control."
    output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch,
        [
            [
                safe_prefix
                + "```toon\napp_id: news\nskill_id: search\nstatus: finished\n```\n"
                + "Invented result prose."
            ],
            [continuation],
        ],
    )

    published_text = "".join(chunk for chunk in output if isinstance(chunk, str))
    assert published_text == safe_prefix + continuation
    assert "app_id:" not in published_text
    assert "Invented result prose" not in published_text
    assert len(calls) == 2
    assert calls[0]["tool_choice"] == "auto"
    assert calls[1]["tool_choice"] == "none"
    assert calls[1]["tools"] is None
    assert main_processor.ANSWER_RECOVERY_INSTRUCTION in calls[1]["system_prompt"]
    assert safe_prefix in calls[1]["message_history"][-2]["content"]
    assert "Do not repeat" in calls[1]["message_history"][-1]["content"]
    assert "do not invent" in calls[1]["system_prompt"]
    assert not any(
        isinstance(chunk, dict) and chunk.get("__main_processing_failure__") is True
        for chunk in output
    )


# contract-test: supporting surface=gui.web assertions=app-skills.execution.registered-validated
async def test_native_preparation_uses_normal_first_turn_and_skips_protocol_recovery(monkeypatch) -> None:
    """The real processor prepares native replay without failing before dispatch."""
    protocol = "```toon\napp_id: news\nskill_id: search\nstatus: finished\n```"
    answer = "I cannot verify a result from the available conversation."
    preparation_events = []

    def route(model):
        preparation_events.append(("route", model))
        return "openai", "gpt-6.1-sol"

    def prepare(state, **_kwargs):
        preparation_events.append(("prepared", len(state["messages"])))
        return state

    monkeypatch.setattr(main_processor, "native_cache_route", route)
    monkeypatch.setattr(main_processor, "prepare_native_cache_context", prepare)
    monkeypatch.setattr(main_processor, "native_replay_fits_budget", lambda *_args, **_kwargs: True)
    def identity_sanitize(text):
        preparation_events.append(("sanitize", len(text)))
        return text

    monkeypatch.setattr(main_processor, "sanitize_text_simple", identity_sanitize)

    output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, [[protocol], [answer]],
        preprocessing_overrides={"selected_main_llm_model_id": "openai/gpt-6.1-sol"},
        base_instructions={"base_ethics_instruction": "Stable provider instruction."},
        request_overrides={"message_history": [{
            "role": "user", "message_id": "message-1", "content": "Compare the options.",
        }]},
    )

    assert len(calls) == 2
    assert calls[0]["native_cache_context"] is not None, preparation_events
    assert calls[0]["native_cache_context"]["messages"][-1]["role"] == "user"
    assert calls[1]["tool_choice"] == "none"
    assert calls[1]["native_cache_context"] is None
    assert "".join(chunk for chunk in output if isinstance(chunk, str)) == answer
    assert not any(
        isinstance(chunk, dict) and chunk.get("__main_processing_failure__") is True
        for chunk in output
    )


# contract-test: supporting surface=cli assertions=ai-model-routing.catalog.capability-recommendation-variants
async def test_native_preparation_keeps_ordinary_forced_answer_turn_tool_free(monkeypatch) -> None:
    monkeypatch.setattr(main_processor, "MAX_TOOL_CALL_ITERATIONS", 1)
    monkeypatch.setattr(main_processor, "native_cache_route", lambda _model: ("openai", "gpt-6.1-sol"))
    monkeypatch.setattr(main_processor, "prepare_native_cache_context", lambda state, **_kwargs: state)
    monkeypatch.setattr(main_processor, "native_replay_fits_budget", lambda *_args, **_kwargs: True)
    monkeypatch.setattr(main_processor, "sanitize_text_simple", lambda text: text)

    output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, [["Final answer."]],
        preprocessing_overrides={"selected_main_llm_model_id": "openai/gpt-6.1-sol"},
        base_instructions={"base_ethics_instruction": "Stable provider instruction."},
        request_overrides={"message_history": [{
            "role": "user", "message_id": "message-1", "content": "Compare the options.",
        }]},
    )
    assert len(calls) == 1
    assert calls[0]["tool_choice"] == "none"
    assert calls[0]["tools"] is None
    assert calls[0]["native_cache_context"] is not None
    assert calls[0]["native_cache_context"]["baseline_tools"] == []
    assert "".join(item for item in output if isinstance(item, str)) == "Final answer."


# contract-test: supporting surface=gui.web assertions=billing.usage.receipt-token-breakdown
def test_personal_main_usage_has_no_hold_and_other_scopes_keep_reservation(monkeypatch) -> None:
    import asyncio

    monkeypatch.setattr(main_processor.config_manager, "get_model_pricing", lambda *_args: {
        "features": {"max_output_tokens": 321},
    })
    holds = []

    async def reserve(**kwargs):
        holds.append(kwargs)
        kwargs["reservation_state"].update(active=True, charge_id="team-hold")
        return kwargs.get("requested_output_token_limit") or 321

    async def run(request_overrides):
        return await _run_mocked_protocol_guard_main_processor(
            monkeypatch, [["Answer.", {"fake_google_usage": (17, 5)}]],
            request_overrides=request_overrides,
            reservation_hook=reserve,
        )

    personal_output, personal_calls = asyncio.run(run({"team_id": None}))
    personal_usage = next(item for item in personal_output if isinstance(item, dict)
                          and item.get("__cumulative_llm_usage__"))
    assert holds == []
    assert personal_calls[0]["pre_dispatch_admission"] is not None
    assert personal_calls[0]["max_tokens"] == 321
    assert personal_usage["total_input_tokens"] == 17
    assert personal_usage["total_output_tokens"] == 5
    assert personal_usage["usage_by_model"][0]["model_id"] == "google/test-model"
    assert "billing_reservation_required" not in personal_usage

    incognito_output, incognito_calls = asyncio.run(run({"team_id": None, "is_incognito": True}))
    assert holds == []
    assert incognito_calls[0]["pre_dispatch_admission"] is not None
    assert any(isinstance(item, dict) and item.get("__cumulative_llm_usage__")
               for item in incognito_output)

    for protected_scope in (
        {"team_id": "team-1"},
        {"team_id": None, "is_external": True},
        {"team_id": None, "user_preferences": {"workflow_ai": True}},
    ):
        holds.clear()
        scope_output, scope_calls = asyncio.run(run(protected_scope))
        scope_usage = next(item for item in scope_output if isinstance(item, dict)
                           and item.get("__cumulative_llm_usage__"))
        assert len(holds) == 1
        assert scope_calls[0]["pre_dispatch_admission"] is not None
        assert scope_usage["billing_reservation_required"] is True
        assert scope_usage["billing_reservation_charge_id"] == "team-hold"


# contract-test: supporting surface=gui.web assertions=billing.usage.receipt-token-breakdown
def test_personal_main_dispatch_applies_read_only_wallet_fit_before_provider(monkeypatch) -> None:
    import asyncio

    monkeypatch.setattr(main_processor.config_manager, "get_model_pricing", lambda *_args, **_kwargs: {
        "features": {"max_output_tokens": 1_000},
        "pricing": {"tokens": {
            "input": {"per_credit_unit": 100_000},
            "output": {"per_credit_unit": 1},
        }},
    })

    class BalanceCache:
        def __init__(self, credits):
            self.credits = credits

        @property
        def client(self):
            async def unavailable_redis():
                return None
            return unavailable_redis()

        async def get_pending_app_settings_memories_request(self, _chat_id):
            return None

        async def get_user_by_id(self, _user_id):
            return {"credits": self.credits}

    async def no_hold(**_kwargs):
        raise AssertionError("Personal inference must not reserve credits")

    output, calls = asyncio.run(_run_mocked_protocol_guard_main_processor(
        monkeypatch, [["Within budget.", {"fake_google_usage": (10, 5)}]],
        reservation_hook=no_hold, cache_service=BalanceCache(1), admit_on_stream=True,
    ))
    assert len(calls) == 1
    assert 0 < calls[0]["admitted_max_tokens"] < calls[0]["max_tokens"] == 1_000
    assert "".join(item for item in output if isinstance(item, str)) == "Within budget."

    exhausted_output, exhausted_calls = asyncio.run(_run_mocked_protocol_guard_main_processor(
        monkeypatch, [["Must not reach provider."]],
        reservation_hook=no_hold, cache_service=BalanceCache(-500), admit_on_stream=True,
    ))
    assert "admitted_max_tokens" not in exhausted_calls[0]
    assert "Must not reach provider." not in exhausted_output
    assert exhausted_output[-1] == {"__main_processing_failure__": True, "reason": "insufficient_credits"}


# contract-test: supporting surface=gui.web assertions=billing.usage.receipt-token-breakdown
def test_failed_personal_provider_reports_supplier_usage_without_hold(monkeypatch) -> None:
    import asyncio

    async def unexpected_hold(**_kwargs):
        raise AssertionError("Personal provider failure must not create a credit hold")

    failure = main_processor.AllServersFailedError(
        "google/test-model", ["google/test-model"], "synthetic failure",
    )
    output, calls = asyncio.run(_run_mocked_protocol_guard_main_processor(
        monkeypatch, [[{"fake_google_usage": (19, 3)}, failure]],
        request_overrides={"team_id": None}, reservation_hook=unexpected_hold,
    ))
    supplier_usage = next(item for item in output if isinstance(item, dict)
                          and item.get("__cumulative_llm_usage__"))
    assert calls[0]["pre_dispatch_admission"] is not None
    assert supplier_usage["total_input_tokens"] == 19
    assert supplier_usage["total_output_tokens"] == 3
    assert supplier_usage["successful_model_id"] is None
    assert "billing_reservation_required" not in supplier_usage
    assert output[-1] == {"__main_processing_failure__": True, "reason": "provider_exhausted"}


# contract-test: supporting surface=gui.web assertions=billing.usage.receipt-token-breakdown
def test_personal_fallback_aggregates_both_provider_attempts_without_hold(monkeypatch) -> None:
    import asyncio

    async def unexpected_hold(**_kwargs):
        raise AssertionError("Personal fallback must not create a credit hold")

    failure = main_processor.AllServersFailedError(
        "google/test-model", ["google/test-model"], "synthetic failure",
    )
    output, calls = asyncio.run(_run_mocked_protocol_guard_main_processor(
        monkeypatch,
        [[{"fake_google_usage": (19, 3)}, failure],
         ["Recovered.", {"fake_google_usage": (11, 5)}]],
        preprocessing_overrides={"selected_secondary_model_id": "google/fallback-model"},
        request_overrides={"team_id": None}, reservation_hook=unexpected_hold,
    ))
    aggregate = next(item for item in output if isinstance(item, dict)
                     and item.get("__cumulative_llm_usage__"))
    assert len(calls) == 2
    assert all(call["pre_dispatch_admission"] is not None for call in calls)
    assert aggregate["total_input_tokens"] == 30
    assert aggregate["total_output_tokens"] == 8
    assert aggregate["successful_model_id"] == "google/fallback-model"
    assert {item["model_id"] for item in aggregate["usage_by_model"]} == {
        "google/test-model", "google/fallback-model",
    }
    assert "billing_reservation_required" not in aggregate


# contract-test: supporting surface=gui.web assertions=app-skills.execution.registered-validated
async def test_main_processor_recovers_when_protocol_was_the_first_output(monkeypatch) -> None:
    protocol = "```toon\napp_id: news\nskill_id: search\nstatus: finished\n```"
    answer = "I cannot verify current results from the available conversation."
    output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch,
        [[protocol[i:i + 7] for i in range(0, len(protocol), 7)] + ["\nInvented result prose."], [answer]],
    )

    assert "".join(chunk for chunk in output if isinstance(chunk, str)) == answer
    assert len(calls) == 2
    assert calls[0]["tool_choice"] == "auto"
    assert calls[1]["tool_choice"] == "none"
    assert calls[1]["tools"] is None
    assert calls[1]["message_history"][-1]["role"] == "user"
    assert calls[1]["message_history"][-1]["content"] == "Compare the options."
    assert main_processor.ANSWER_RECOVERY_INSTRUCTION in calls[1]["system_prompt"]
    assert "app_id:" not in json.dumps(calls[1]["message_history"])
    assert not any(
        isinstance(chunk, dict) and chunk.get("__main_processing_failure__") is True
        for chunk in output
    )


# contract-test: supporting surface=gui.web assertions=app-skills.execution.registered-validated
async def test_main_processor_bounds_repeated_protocol_and_marks_failure(monkeypatch) -> None:
    safe_prefix = "A safe paragraph was already published.\n\n"
    protocol = "```toon\napp_id: news\nskill_id: search\nstatus: finished\n```"
    output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch,
        [[safe_prefix + protocol], [protocol]],
    )

    assert "".join(chunk for chunk in output if isinstance(chunk, str)) == safe_prefix
    assert len(calls) == 2
    assert calls[1]["tool_choice"] == "none"
    assert output[-1] == {
        "__main_processing_failure__": True,
        "reason": "protocol_guard",
    }


# contract-test: supporting surface=gui.web assertions=app-skills.execution.registered-validated
async def test_main_processor_uses_configured_alternate_after_repeated_protocol(monkeypatch) -> None:
    safe_prefix = "A safe paragraph was already published.\n\n"
    protocol = "```toon\napp_id: news\nskill_id: search\nstatus: finished\n```"
    continuation = "The verified comparison is complete."
    output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch,
        [[safe_prefix + protocol], [protocol], [continuation]],
        preprocessing_overrides={
            "selected_secondary_model_id": "google/secondary",
            "selected_fallback_model_id": "anthropic/recovery-model",
        },
    )

    assert [call["model_id"] for call in calls] == [
        "google/test-model", "google/test-model", "google/secondary",
    ]
    assert "".join(chunk for chunk in output if isinstance(chunk, str)) == safe_prefix + continuation
    for call in calls[1:]:
        assert call["tool_choice"] == "none"
        assert call["tools"] is None
        assert main_processor.ANSWER_RECOVERY_INSTRUCTION in call["system_prompt"]
        assert "app_id:" not in json.dumps(call["message_history"])
    assert not any(isinstance(chunk, dict) and chunk.get("__main_processing_failure__") for chunk in output)


# contract-test: supporting surface=gui.web assertions=app-skills.execution.registered-validated
async def test_main_processor_rejects_orphaned_protocol_recovery_context(monkeypatch) -> None:
    safe_prefix = "A safe paragraph was already published. " * 20 + "\n\n"
    protocol = "```toon\napp_id: news\nskill_id: search\nstatus: finished\n```"
    output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch,
        [[safe_prefix + protocol]],
        history_budget=25,
    )

    assert "".join(chunk for chunk in output if isinstance(chunk, str)) == safe_prefix
    assert len(calls) == 1
    assert output[-1] == {"__main_processing_failure__": True, "reason": "protocol_guard"}


def test_chat_skill_dispatch_threads_secrets_manager_context() -> None:
    source = inspect.getsource(main_processor.handle_main_processing)
    dispatch_calls = [
        node
        for node in ast.walk(ast.parse(source))
        if isinstance(node, ast.Call)
        and isinstance(node.func, ast.Name)
        and node.func.id == "execute_skill_with_multiple_requests"
    ]

    assert dispatch_calls
    assert all(
        any(
            keyword.arg == "secrets_manager"
            and isinstance(keyword.value, ast.Name)
            and keyword.value.id == "secrets_manager"
            for keyword in call.keywords
        )
        for call in dispatch_calls
    )


def test_orchestrated_async_skills_are_blocked_before_dispatch() -> None:
    request = SimpleNamespace(orchestration_id="orchestration-1")

    assert _is_async_skill_blocked_in_orchestration(request, "code", "run") is True
    assert _is_async_skill_blocked_in_orchestration(request, "images", "generate") is True
    assert _is_async_skill_blocked_in_orchestration(request, "videos", "generate") is True
    assert _is_async_skill_blocked_in_orchestration(request, "social_media", "search") is True
    assert _is_async_skill_blocked_in_orchestration(request, "web", "search") is False


def test_root_async_skills_remain_available_without_orchestration() -> None:
    request = SimpleNamespace(orchestration_id=None)

    assert _is_async_skill_blocked_in_orchestration(request, "code", "run") is False
    assert _is_async_skill_blocked_in_orchestration(request, "images", "generate") is False
    assert _is_async_skill_blocked_in_orchestration(request, "videos", "generate") is False


def test_empty_post_tool_turn_requires_answer_recovery() -> None:
    assert _has_visible_text("answer") is True
    assert _has_visible_text(" \n\t") is False
    assert _is_empty_post_tool_turn(1, False) is True
    assert _is_empty_post_tool_turn(1, True) is False
    assert _is_empty_post_tool_turn(0, False) is False

    # The composed recovery behavior is exercised with the real provider wrapper
    # in test_answer_recovery_integration.py, rather than asserting source strings.


def test_skill_dedup_does_not_cache_explicit_error_wrappers() -> None:
    assert _should_cache_skill_call_for_dedup(
        [{"id": "weather-1", "results": [], "error": "location is required"}]
    ) is False
    assert _should_cache_skill_call_for_dedup(
        [{"results": [{"id": "weather-1", "results": [], "error": "provider failed"}]}]
    ) is False
    assert _should_cache_skill_call_for_dedup(
        [{"status": "error", "message": "provider unavailable"}]
    ) is False


def test_skill_dedup_caches_valid_zero_hit_wrapper() -> None:
    assert _should_cache_skill_call_for_dedup(
        [{"id": "weather-1", "results": [], "error": None}]
    ) is True


def test_weather_usage_attribution_uses_executed_declared_provider() -> None:
    skill = SimpleNamespace(
        full_model_reference=None,
        providers=[
            SimpleNamespace(name="deutscher_wetterdienst"),
            SimpleNamespace(name="open_meteo"),
        ],
    )

    assert _resolve_skill_usage_provider_id(
        "weather", "forecast", skill, [{"provider_id": "open_meteo", "results": [{}, {}, {}]}]
    ) == "open_meteo"
    assert _resolve_skill_usage_provider_id(
        "weather", "forecast", skill, [{"provider_id": "deutscher_wetterdienst", "results": [{}]}]
    ) == "deutscher_wetterdienst"
    assert _resolve_skill_usage_provider_id(
        "weather",
        "forecast",
        skill,
        [{"provider_id": "open_meteo", "results": [{}]}, {"provider_id": "open_meteo", "results": [{}]}],
    ) == "open_meteo"


def test_weather_usage_attribution_fails_safe_for_unknown_or_mixed_provider() -> None:
    skill = SimpleNamespace(
        full_model_reference=None,
        providers=[
            SimpleNamespace(name="deutscher_wetterdienst"),
            SimpleNamespace(name="open_meteo"),
        ],
    )

    assert _resolve_skill_usage_provider_id(
        "weather", "forecast", skill, [{"provider_id": "unknown_weather"}]
    ) is None
    assert _resolve_skill_usage_provider_id(
        "weather",
        "forecast",
        skill,
        [{"provider_id": "open_meteo"}, {"provider_id": "deutscher_wetterdienst"}],
    ) is None
    assert _resolve_skill_usage_provider_id("weather", "forecast", skill, [{"results": [{}]}]) is None


def test_chat_billing_preserves_provider_wrapper_before_result_flattening() -> None:
    source = inspect.getsource(main_processor.handle_main_processing)
    tree = ast.parse(source)
    charge_calls = [
        node
        for node in ast.walk(tree)
        if isinstance(node, ast.Call)
        and isinstance(node.func, ast.Name)
        and node.func.id == "_charge_skill_credits"
    ]

    assert len(charge_calls) == 1
    provider_keyword = next(
        keyword for keyword in charge_calls[0].keywords if keyword.arg == "provider_result_data"
    )
    assert isinstance(provider_keyword.value, ast.Name)
    assert provider_keyword.value.id == "provider_result_data"
    assert "provider_result_data = results  # Preserve trusted response wrappers" in source


# contract-test: supporting surface=rest_api assertions=chats.completion.recovery-takeover
def test_pending_app_settings_memories_context_preserves_model_preferences() -> None:
    request_data = SimpleNamespace(
        chat_id="chat-1",
        message_id="message-1",
        user_id="user-1",
        user_id_hash="hash-1",
        mate_id="mate-1",
        active_focus_id="focus-1",
        chat_has_title=True,
        current_chat_title="Coding help",
        is_incognito=False,
        user_preferences={"default_ai_model_simple": "mistral/mistral-small-latest"},
        embed_file_path_index={"snippet.py": "embed-1"},
        has_image_upload_embed=True,
        recovery_task_id="original-task-1",
        recovery_inference_task_id=None,
        recovery_preflight_id="preflight-1",
        recovery_turn_id="turn-1",
        recovery_public_key="public-key-1",
        chat_key_version=1,
    )

    context = _build_pending_app_settings_memories_context(
        request_data=request_data,
        request_id="request-1",
        missing_keys=["code:preferred_technologies"],
        task_id="task-1",
    )

    assert context["user_preferences"] == {"default_ai_model_simple": "mistral/mistral-small-latest"}
    assert context["current_chat_title"] == "Coding help"
    assert context["embed_file_path_index"] == {"snippet.py": "embed-1"}
    assert context["has_image_upload_embed"] is True
    assert "message_history" not in context


    assert context["recovery_inference_task_id"] == "original-task-1"
    assert context["recovery_preflight_id"] == "preflight-1"
    assert context["recovery_turn_id"] == "turn-1"
    assert context["recovery_public_key"] == "public-key-1"
    assert context["chat_key_version"] == 1


def test_benchmark_metadata_tags_tool_skill_usage_details() -> None:
    request_data = SimpleNamespace(
        benchmark_metadata={
            "source": "benchmark",
            "benchmark_run_id": "run-1",
            "benchmark_suite": "quick",
            "benchmark_case": "image-brandenburg-gate",
            "benchmark_target_model": "google/gemini-3.5-flash",
            "benchmark_judge_model": "google/gemini-3-flash-preview",
            "ignored_non_string": 123,
        }
    )
    usage_details = {"chat_id": "chat-1", "units_processed": 1}

    _apply_benchmark_usage_details(request_data, usage_details)

    assert usage_details["source"] == "benchmark"
    assert usage_details["benchmark_run_id"] == "run-1"
    assert usage_details["benchmark_suite"] == "quick"
    assert usage_details["benchmark_case"] == "image-brandenburg-gate"
    assert usage_details["benchmark_target_model"] == "google/gemini-3.5-flash"
    assert usage_details["benchmark_judge_model"] == "google/gemini-3-flash-preview"
    assert "ignored_non_string" not in usage_details


# contract-test: direct surface=rest_api assertions=billing.credits.idempotent-charge,audio-generate.billing.success-only,audio-speak.billing.success-only
def test_chat_skill_billing_uses_audio_result_declared_credits() -> None:
    generate_results = [
        {"status": "finished", "model": "eleven_text_to_sound_v2", "duration_seconds": 0.679, "credits_charged": 14},
        {"status": "error", "credits_charged": None},
    ]
    speak_results = [
        {"status": "finished", "model": "eleven_flash_v2_5", "duration_seconds": 4.968, "credits_charged": 10},
    ]

    assert _get_result_declared_charge_items("audio", "generate", generate_results) == [
        (0, 14, generate_results[0]),
    ]
    assert _get_result_declared_charge_items("audio", "speak", speak_results) == [
        (0, 10, speak_results[0]),
    ]
    assert _get_result_declared_charge_items("audio", "transcribe", generate_results) is None
    assert _get_result_declared_usage_details("audio", "speak", speak_results[0]) == {
        "model_used": "elevenlabs/eleven_flash_v2_5",
        "duration_second": 4.968,
    }
    assert _get_variable_preflight_reserved_credits(
        "audio",
        "generate",
        {"requests": [{"prompt": "ready"}, {"prompt": "done"}]},
    ) == [15, 15]
    assert _get_variable_preflight_reserved_credits(
        "audio",
        "speak",
        {"requests": [{"text": "  Hi  "}, {"text": "  Ok  ", "model": "eleven_multilingual_v2"}]},
    ) == [1, 1]


def test_invalid_tool_calls_are_hidden_protocol_bookkeeping() -> None:
    history = []
    valid_tool = SimpleNamespace(
        tool_call_id="valid-call",
        function_name="web-search",
        function_arguments_raw='{"query":"gamescom dates"}',
        thought_signature="valid-signature",
    )
    invalid_tool = SimpleNamespace(
        tool_call_id="invalid-call",
        function_name="travel-search_flights",
        function_arguments_raw='{"from":"BER"}',
        thought_signature="invalid-signature",
    )
    rejection_message = {
        "tool_call_id": invalid_tool.tool_call_id,
        "role": "tool",
        "name": invalid_tool.function_name,
        "content": json.dumps({"status": "rejected", "reason": INVALID_TOOL_RESULT_REASON}),
    }

    _append_tool_call_turn_to_history(
        history,
        tool_calls=[valid_tool],
        rejected_tool_calls=[(invalid_tool, rejection_message)],
        assistant_content="",
    )

    assert len(history) == 2
    assistant_message = history[0]
    assert assistant_message["role"] == "assistant"
    assert assistant_message["content"] is None
    assert [call["id"] for call in assistant_message["tool_calls"]] == ["valid-call", "invalid-call"]
    assert assistant_message["tool_calls"][0]["thought_signature"] == "valid-signature"
    assert assistant_message["tool_calls"][1]["thought_signature"] == "invalid-signature"

    tool_result = history[1]
    result_payload = json.loads(tool_result["content"])
    assert tool_result["tool_call_id"] == "invalid-call"
    assert result_payload["status"] == "rejected"
    assert "travel-search_flights" not in result_payload["reason"]
    assert "unavailable internal tools" in result_payload["reason"]


def test_invalid_tool_fallback_message_does_not_name_internal_tools() -> None:
    assert "travel-search_flights" not in INVALID_TOOL_FALLBACK_MESSAGE
    assert "tool" not in INVALID_TOOL_FALLBACK_MESSAGE.lower()


def test_skill_execution_uses_placeholder_normalized_args() -> None:
    parsed_args = {
        "requests": [
            {"id": "search_aethos", "query": "aethos"},
            {"id": "search_foresight", "query": "foresight"},
        ]
    }
    placeholder_args = {
        "requests": [
            {"id": 1, "query": "aethos"},
            {"id": 2, "query": "foresight"},
        ]
    }

    assert _get_skill_execution_args(
        parsed_args,
        {"multiple": True, "parsed_args": placeholder_args},
    ) is placeholder_args


def test_fitness_json_request_array_is_normalized_before_placeholder_dispatch() -> None:
    import yaml

    app = yaml.safe_load((Path(__file__).resolve().parents[1] / "apps/fitness/app.yml").read_text())
    skill = next(item for item in app["skills"] if item["id"] == "search_classes")
    metadata = {"fitness": SimpleNamespace(skills=[SimpleNamespace(id="search_classes", tool_schema=skill["tool_schema"])])}
    requests = [{"id": "dance", "category": "Dance"}, {"id": "yoga", "query": "Yoga"}]
    normalized = main_processor._normalize_skill_arguments(
        {"requests": json.dumps(requests), "_placeholder_embed_ids": ["first", "second"]},
        "fitness", "search_classes", metadata, "fitness-regression",
    )
    assert normalized["requests"] == requests
    assert normalized["_placeholder_embed_ids"] == ["first", "second"]


def test_skill_execution_falls_back_to_fresh_args_without_placeholder_args() -> None:
    parsed_args = {"requests": [{"id": "search_aethos", "query": "aethos"}]}

    assert _get_skill_execution_args(parsed_args, {"multiple": True}) is parsed_args


def test_request_batch_uses_remaining_budget_without_mutating_original_args() -> None:
    args = {"requests": [{"query": f"topic {index}"} for index in range(6)], "other": "kept"}

    limited, omitted = _limit_request_batch_to_budget(args, 5)

    assert [request["query"] for request in limited["requests"]] == [f"topic {index}" for index in range(5)]
    assert [request["query"] for request in omitted] == ["topic 5"]
    assert limited["other"] == "kept"
    assert len(args["requests"]) == 6
    assert _limit_request_batch_to_budget(args, 0) == (args, [])


def test_diff_prompt_uses_resolved_embed_file_path_index() -> None:
    request = SimpleNamespace(
        message_history=[SimpleNamespace(role="user", content="Please edit the previous artifact.")],
        embed_file_path_index={"average.py-AbC": "embed-1"},
    )

    assert asyncio.run(_has_diffable_embeds_for_prompt(request)) is True


def test_diff_prompt_accepts_compact_toon_type_marker() -> None:
    request = SimpleNamespace(
        message_history=[SimpleNamespace(role="assistant", content="```toon\ntype:code\nembed_ref: average.py-AbC\n```")],
        embed_file_path_index=None,
    )

    assert asyncio.run(_has_diffable_embeds_for_prompt(request)) is True


def test_diff_prompt_accepts_pcb_schematic_type_marker() -> None:
    request = SimpleNamespace(
        message_history=[
            SimpleNamespace(
                role="assistant",
                content="```toon\ntype:pcb_schematic\nembed_ref: regulator.ato-AbC\n```",
            )
        ],
        embed_file_path_index=None,
    )

    assert asyncio.run(_has_diffable_embeds_for_prompt(request)) is True


def test_diff_prompt_uses_cached_chat_embed_metadata() -> None:
    class CacheServiceStub:
        async def get_chat_embed_ids(self, chat_id: str) -> list[str]:
            assert chat_id == "chat-1"
            return ["embed-1"]

        async def get_embed_from_cache(self, embed_id: str) -> dict[str, str]:
            assert embed_id == "embed-1"
            return {"type": "code"}

    request = SimpleNamespace(
        chat_id="chat-1",
        message_history=[SimpleNamespace(role="user", content="Please edit the previous artifact.")],
        embed_file_path_index=None,
    )

    assert asyncio.run(_has_diffable_embeds_for_prompt(request, cache_service=CacheServiceStub())) is True


@pytest.mark.parametrize("diagram_type", ["diagram_html", "diagrams-html"])
def test_diff_prompt_keeps_diagram_html_when_app_catalogue_is_unavailable(diagram_type: str) -> None:
    class CacheServiceStub:
        async def get_chat_embed_ids(self, chat_id: str) -> list[str]:
            return ["diagram-1"]

        async def get_embed_from_cache(self, embed_id: str) -> dict[str, str]:
            return {"type": diagram_type}

    request = SimpleNamespace(
        chat_id="chat-1",
        message_history=[SimpleNamespace(role="user", content="Edit the previous diagram.")],
        embed_file_path_index=None,
    )

    assert asyncio.run(_has_diffable_embeds_for_prompt(request, cache_service=CacheServiceStub())) is True


def test_diff_prompt_uses_content_catalog_diff_editable_metadata() -> None:
    class CacheServiceStub:
        async def get_chat_embed_ids(self, chat_id: str) -> list[str]:
            assert chat_id == "chat-1"
            return ["embed-1"]

        async def get_embed_from_cache(self, embed_id: str) -> dict[str, str]:
            assert embed_id == "embed-1"
            return {"type": "future_source_embed"}

        async def get_discovered_apps_metadata(self) -> dict[str, SimpleNamespace]:
            return {
                "future_app": SimpleNamespace(
                    embed_types=[
                        SimpleNamespace(
                            id="source",
                            backend_type="future_source_embed",
                            frontend_type="future-source-embed",
                            content_catalog={
                                "enabled": True,
                                "content_type_id": "future_source",
                                "diff_editable": True,
                            },
                        )
                    ]
                )
            }

    request = SimpleNamespace(
        chat_id="chat-1",
        message_history=[SimpleNamespace(role="user", content="Please edit the previous artifact.")],
        embed_file_path_index=None,
    )

    assert asyncio.run(_has_diffable_embeds_for_prompt(request, cache_service=CacheServiceStub())) is True


def test_diff_prompt_uses_directus_file_path_metadata_when_cache_misses() -> None:
    class CacheServiceStub:
        async def get_chat_embed_ids(self, chat_id: str) -> list[str]:
            assert chat_id == "chat-1"
            return []

    class EmbedMethodsStub:
        async def get_embeds_by_hashed_chat_id(self, hashed_chat_id: str) -> list[dict[str, str]]:
            assert hashed_chat_id
            return [{"file_path": "average.py"}]

    request = SimpleNamespace(
        chat_id="chat-1",
        message_history=[SimpleNamespace(role="user", content="Please edit the previous artifact.")],
        embed_file_path_index=None,
    )
    directus_service = SimpleNamespace(embed=EmbedMethodsStub())

    assert asyncio.run(
        _has_diffable_embeds_for_prompt(
            request,
            cache_service=CacheServiceStub(),
            directus_service=directus_service,
        )
    ) is True


def test_first_turn_queries_both_embed_indexes_concurrently(monkeypatch) -> None:
    async def check() -> bool:
        cache_entered = asyncio.Event()
        directus_entered = asyncio.Event()

        async def cache_lookup(*args) -> bool:
            cache_entered.set()
            await directus_entered.wait()
            return False

        async def directus_lookup(*args) -> bool:
            directus_entered.set()
            await cache_entered.wait()
            return True

        from backend.apps.ai.processing import diffable_embed_prompt

        monkeypatch.setattr(diffable_embed_prompt, "_has_diffable_embeds_in_cache", cache_lookup)
        monkeypatch.setattr(diffable_embed_prompt, "_has_diffable_embeds_in_directus", directus_lookup)
        request = SimpleNamespace(
            chat_id="chat-1", recovery_task_id="task-1", chat_has_title=False, team_id=None,
            is_incognito=False, is_anonymous=False, is_external=False, voice_mode=False,
            message_history=[SimpleNamespace(role="user", content="Write a helper function.")],
        )
        return await asyncio.wait_for(_has_diffable_embeds_for_prompt(request), timeout=1)

    assert asyncio.run(check()) is True


def test_diff_prompt_skips_when_no_prior_embed_reference_exists() -> None:
    request = SimpleNamespace(
        message_history=[SimpleNamespace(role="user", content="Write a brand new helper function.")],
        embed_file_path_index=None,
    )

    assert asyncio.run(_has_diffable_embeds_for_prompt(request)) is False


# contract-test: supporting surface=rest_api assertions=ai-model-routing.defaults.google-tier-profiles
@pytest.mark.parametrize("model_id,level,expected", [
    ("google/gemini-3.8-flash", "LOW", "LOW"),
    ("google/gemini-3.8-flash", None, None),
])
async def test_main_model_call_forwards_only_saved_profile_choice(monkeypatch, model_id, level, expected) -> None:
    _output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, streams=[["Answer."]], preprocessing_overrides={
            "selected_main_llm_model_id": model_id,
            "selected_main_llm_thinking_level": level,
        },
    )
    assert len(calls) == 1
    assert calls[0]["thinking_level"] == expected


# contract-test: supporting surface=rest_api assertions=ai-model-routing.defaults.google-tier-profiles
@pytest.mark.parametrize("tier,model_id,thinking_level", [
    ("low", "google/gemini-3.8-flash", "LOW"),
    ("medium", "google/gemini-3.8-flash", "MEDIUM"),
    ("high", "google/gemini-3.8-flash", "HIGH"),
    ("max", "google/gemini-4-argon", "HIGH"),
])
async def test_uploaded_image_auto_profile_reaches_main_dispatch(
    monkeypatch, tier, model_id, thinking_level,
) -> None:
    from backend.apps.ai.processing.preprocessor import _select_main_model

    # Ranking retrieval is external. Loading its worker package just to mock
    # the lookup would bootstrap unrelated email/PDF/app task services.
    leaderboard_tasks = types.ModuleType("backend.core.api.app.tasks.leaderboard_tasks")
    leaderboard_tasks.get_leaderboard_data = AsyncMock(return_value={
        "rankings": [{"rank": 1, "provider_id": "alibaba", "model_id": "qwen3-235b-a22b-2507"}],
    })
    monkeypatch.setitem(sys.modules, leaderboard_tasks.__name__, leaderboard_tasks)
    selection = await _select_main_model(
        {"complexity": tier, "china_model_sensitive": False},
        SimpleNamespace(user_preferences={}, has_image_upload_embed=False, message_history=[
            SimpleNamespace(role="user", content="app_id: images\nskill_id: upload\nembed_ref: photo.jpg"),
        ]),
        SimpleNamespace(enable_auto_model_selection=True), None, "test",
    )
    assert selection["selected_llm_for_main_id"] == model_id
    assert selection["selected_llm_thinking_level"] == thinking_level
    assert selection["model_override_applied"] is False
    _output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, streams=[["Answer."]], preprocessing_overrides={
            "complexity": tier,
            "selected_main_llm_model_id": selection["selected_llm_for_main_id"],
            "selected_main_llm_thinking_level": selection["selected_llm_thinking_level"],
            "relevant_app_skills": ["images-view"],
        },
    )
    assert len(calls) == 1
    assert calls[0]["model_id"] == model_id
    assert calls[0]["thinking_level"] == thinking_level


# contract-test: supporting surface=rest_api assertions=ai-model-routing.precedence.chat-over-tier-over-auto,ai-model-routing.defaults.google-tier-profiles
@pytest.mark.parametrize("override_form", ["full", "provider", "bare"])
@pytest.mark.parametrize("model_id", ["gemini-3.8-flash", "gemini-4-argon"])
@pytest.mark.parametrize("thinking_level", [None, "LOW"])
async def test_explicit_gemini_image_selection_preserves_model_and_thinking(
    monkeypatch, override_form, model_id, thinking_level,
) -> None:
    overrides = SimpleNamespace(
        model_id=f"google/{model_id}" if override_form == "full" else model_id,
        model_provider="google" if override_form == "provider" else None,
        skills=None, wikipedia_references=[],
    )
    _output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, streams=[["Answer."]], preprocessing_overrides={
            "selected_main_llm_model_id": f"google/{model_id}",
            "selected_main_llm_thinking_level": thinking_level,
            "relevant_app_skills": ["images-view"],
        }, user_overrides_for_main=overrides,
    )
    assert len(calls) == 1
    assert calls[0]["model_id"] == f"google/{model_id}"
    assert calls[0]["thinking_level"] == thinking_level


# contract-test: supporting surface=rest_api assertions=ai-model-routing.precedence.chat-over-tier-over-auto
@pytest.mark.parametrize("model_id", [
    "google/gemini-3.8-flash", "google/gemini-4-argon", "anthropic/claude-haiku-5-5",
])
async def test_saved_image_model_selection_reaches_main_unchanged(monkeypatch, model_id) -> None:
    _output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, streams=[["Answer."]], preprocessing_overrides={
            "selected_main_llm_model_id": model_id,
            "selected_main_llm_thinking_level": None,
            "relevant_app_skills": ["images-view"],
        },
    )
    assert len(calls) == 1
    assert calls[0]["model_id"] == model_id
    assert calls[0]["thinking_level"] is None


def test_native_admission_diagnostic_is_fixed_and_signed_fixture_only(monkeypatch) -> None:
    from backend.shared.testing import mock_context

    monkeypatch.setenv("CI", "true")
    monkeypatch.setenv("OPENMATES_CI_ISOLATED", "1")
    monkeypatch.setattr(mock_context, "get_mock_group", lambda: "native_cache_tools_v1")
    # Capture this logger directly: production JSON logging may disable propagation.
    records = []
    handler = logging.Handler()
    handler.emit = records.append
    prior_level = main_processor.logger.level
    main_processor.logger.setLevel(logging.INFO)
    main_processor.logger.addHandler(handler)
    try:
        main_processor._log_native_fixture_admission(
            "budget_rejected", "retained", history_count=7, visible_count=7,
        )
        main_processor._log_native_fixture_admission(
            "PRIVATE_CONTENT", "retained", history_count=7, visible_count=7,
        )
        monkeypatch.setattr(mock_context, "get_mock_group", lambda: "other_group")
        main_processor._log_native_fixture_admission(
            "prepare_rejected", "retained", history_count=7, visible_count=7,
        )
        monkeypatch.setattr(mock_context, "get_mock_group", lambda: "native_cache_tools_v1")
        monkeypatch.delenv("OPENMATES_CI_ISOLATED")
        main_processor._log_native_fixture_admission(
            "accepted", "retained", history_count=7, visible_count=7,
        )
    finally:
        main_processor.logger.removeHandler(handler)
        main_processor.logger.setLevel(prior_level)
    diagnostic_logs = [record.getMessage() for record in records
                       if "Native fixture admission:" in record.getMessage()]
    assert diagnostic_logs == [
        "Native fixture admission: admission=budget_rejected prior=retained "
        "history_count=7 visible_count=7"
    ]


# contract-test: supporting surface=rest_api assertions=app-memories.transparency.loaded-set,app-memories.privacy.client-encrypted
@pytest.mark.parametrize("source", ["app", "project"])
async def test_memory_receipt_describes_only_guides_in_actual_dispatched_prompt(monkeypatch, source) -> None:
    from backend.shared.python_utils.memory_loader import MemoryDefinition, memories_prompt
    from unittest.mock import AsyncMock
    binding = {"app_id": "code"} if source == "app" else {"project_id": "project-1"}
    guide = MemoryDefinition(id="app:code:guide" if source == "app" else "project:project-1:guide",
        title="API practice", description="Review API changes", when_to_use="Changing an API",
        body="Synthetic selected guide sentinel", revision="a" * 64, source=source, **binding)
    section = memories_prompt([guide])
    loader = AsyncMock(return_value=(section, [guide]))
    monkeypatch.setattr(main_processor, "_load_main_agentic_context", loader)
    output, calls = await _run_mocked_protocol_guard_main_processor(monkeypatch,
        streams=[["A clear answer."]],
        request_overrides={"current_project": {"project_id": "project-1", "team_id": None}} if source == "project" else {})
    assert len(calls) == 1 and section in calls[0]["system_prompt"]
    receipts = [chunk["receipt"] for chunk in output if isinstance(chunk, dict) and chunk.get("__chat_context_applied__")]
    assert len(receipts) == 1 and receipts[0]["type"] == "memories_loaded"
    assert receipts[0]["count"] == 1
    assert receipts[0]["memories"][0]["source"] == source
    assert receipts[0]["memories"][0]["revision"] == guide.revision
    assert receipts[0]["memories"][0]["body"] == guide.body
    debug = [chunk for chunk in output if isinstance(chunk, dict) and chunk.get("__debug_metadata__")]
    assert all(guide.body not in str(chunk) for chunk in debug)
    assert loader.await_count == 1


# contract-test: supporting surface=cli assertions=focus-modes.natural-request,focus-modes.activation
@pytest.mark.parametrize("rejected_continuation", [False, True])
async def test_natural_public_focus_reuses_countdown_without_extra_answer_inference(
    monkeypatch, private_focus_activation_context, rejected_continuation,
) -> None:
    context = private_focus_activation_context
    focus = SimpleNamespace(
        id="research", name_translation_key="research.name",
        description_translation_key="research.description",
        auto_activate_when_relevant=True,
    )
    output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, [["The ordinary answer continues after rejection."]],
        cache_service=context.cache, directus_service=Mock(),
        user_vault_key_id="test-vault-key",
        discovered_apps_metadata={"web": SimpleNamespace(
            skills=[], instructions=[], focuses=[focus],
        )},
        request_overrides={"is_focus_mode_continuation": rejected_continuation},
        preprocessing_overrides={"relevant_focus_modes": ["web-research"]},
    )
    if rejected_continuation:
        assert len(calls) == 1
        context.cache.store_pending_focus_activation.assert_not_awaited()
        context.countdown.assert_not_called()
        assert not any(isinstance(chunk, dict) and chunk.get("__awaiting_focus_mode_confirmation__")
                       for chunk in output)
    else:
        assert calls == []
        context.embed.assert_awaited_once()
        context.cache.store_pending_focus_activation.assert_awaited_once()
        pending = context.cache.store_pending_focus_activation.await_args.kwargs["context"]
        assert pending["focus_id"] == "web-research"
        assert pending["embed_id"] == "unexpected-activation"
        assert pending["task_id"] == "task-1"
        context.countdown.assert_called_once()
        assert context.countdown.call_args.args[0] == "apps.ai.tasks.focus_mode_auto_confirm"
        assert context.countdown.call_args.kwargs["countdown"] > 0
        assert context.countdown.call_args.kwargs["countdown"] == context.confirmation_delay
        assert any(isinstance(chunk, dict) and chunk.get("__awaiting_focus_mode_confirmation__")
                   and chunk["focus_id"] == "web-research" for chunk in output)
        assert "unexpected-embed" in "".join(chunk for chunk in output if isinstance(chunk, str))


# contract-test: supporting surface=rest_api assertions=app-skills.assistant.complete-result-barrier,app-skills.assistant.idempotent-resume
def test_async_task_id_collection_collapses_audio_batch_alias() -> None:
    # audio.generate reports its one registered batch in both compatibility fields.
    result = {"status": "processing", "task_id": "audio-batch", "task_ids": ["audio-batch"]}
    assert main_processor._ordered_async_task_ids(result) == ["audio-batch"]


# contract-test: supporting surface=rest_api assertions=app-skills.assistant.complete-result-barrier,app-skills.assistant.idempotent-resume
def test_async_task_id_collection_keeps_distinct_jobs_in_order() -> None:
    result = {"status": "processing", "task_id": "first", "task_ids": ["first", "second", "third", "second"]}
    assert main_processor._ordered_async_task_ids(result) == ["first", "second", "third"]


# contract-test: supporting surface=rest_api assertions=app-skills.assistant.complete-result-barrier,app-skills.execution.registered-validated
def test_only_processing_counts_as_async_dispatch() -> None:
    rendering = {"status": "rendering", "task_id": "render-job"}
    assert not main_processor._is_async_skill_dispatch_result("videos", "generate", rendering)
    assert main_processor._is_async_skill_dispatch_result(
        "videos", "generate", {"status": "processing", "task_id": "job"},
    )


# contract-test: supporting surface=rest_api assertions=ai-model-routing.instructions.required-safety,ai-model-routing.preprocessing.contextual-compact-assembly
@pytest.mark.parametrize("question,previous", [
    ("capital of france?", []),
    ("Quelle est la capitale de la France ?", []),
    ("Hauptstadt von Frankreich?", []),
    ("And France?", [{"role": "user", "content": "What is the capital of Spain?"},
                     {"role": "assistant", "content": "Madrid."}]),
    ("And Germany?", [{"role": "user", "content": "What is the capital of Spain?"},
                      {"role": "assistant", "content": "Madrid."},
                      {"role": "user", "content": "And France?"},
                      {"role": "assistant", "content": "Paris."}]),
])
async def test_actual_fixture_compact_provider_prompt_preserves_safety_and_full_history(monkeypatch, question, previous):
    from backend.apps.ai.utils.instruction_loader import load_base_instructions
    actual = load_base_instructions()
    history = previous + [{"role": "user", "content": question}]
    _output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, [["A mocked authored answer."]], generated_tools=[],
        request_overrides={"current_user_content": question, "message_history": history,
            "admission_context": {"scope_complete": True, "context_revision": "server-admission-v1",
                                  "explicit_related_task_ids": []}, "related_task_candidates": []},
        preprocessing_overrides={"context_fast_path": True, "plain_prose_response": True, "complexity": "low", "early_task_area": "general",
            "selected_app_ids": [], "relevant_rules": [], "relevant_workflows": [],
            "relevant_related_work": [], "output_language": (
                "fr" if question.startswith("Quelle") else "de" if question.startswith("Hauptstadt") else "en")},
        user_overrides_for_main=SimpleNamespace(skills=None, wikipedia_references=[], has_overrides=False),
    )
    assert len(calls) == 1
    call = calls[0]
    for key in ("base_ethics_instruction", "base_privacy_instruction", "follow_up_instruction"):
        assert actual[key] in call["system_prompt"]
    for key in main_processor._FACT_QUESTION_OPTIONAL_FORMAT_KEYS:
        assert actual[key] not in call["system_prompt"]
    assert main_processor.INTERACTIVE_QUESTIONS_INSTRUCTION not in call["system_prompt"]
    assert call["message_history"] == history
    assert call["tools"] == []


# contract-test: supporting surface=rest_api assertions=ai-model-routing.instructions.required-safety
@pytest.mark.parametrize("key", ["base_ethics_instruction", "base_privacy_instruction"])
async def test_missing_required_fixture_section_stops_before_provider(monkeypatch, key):
    from backend.apps.ai.utils.instruction_loader import load_base_instructions
    missing = load_base_instructions()
    missing.pop(key)
    dispatched = Mock()
    with pytest.raises(RuntimeError, match=key):
        await _run_mocked_protocol_guard_main_processor(
            monkeypatch, [["must never be generated"]], base_instructions=missing,
            exact_base_instructions=True, on_provider_call=dispatched,
        )
    dispatched.assert_not_called()


# contract-test: supporting surface=rest_api assertions=ai-model-routing.instructions.required-safety
async def test_actual_safety_fixture_survives_every_answer_recovery_provider_request(monkeypatch):
    from backend.apps.ai.utils.instruction_loader import load_base_instructions
    actual = load_base_instructions()
    protocol = "```toon\napp_id: news\nskill_id: search\nstatus: finished\n```"
    _output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, [[protocol], [protocol], ["An authored recovery answer."]],
        preprocessing_overrides={"selected_secondary_model_id": "google/secondary",
                                 "selected_fallback_model_id": "anthropic/recovery-model"},
    )
    assert len(calls) == 3
    for call in calls:
        for key in ("base_ethics_instruction", "base_privacy_instruction"):
            assert actual[key] in call["system_prompt"]
    assert main_processor.ANSWER_RECOVERY_INSTRUCTION in calls[-1]["system_prompt"]


@pytest.mark.parametrize("container_present", [True, False])
def test_diff_prompt_shared_config_prefers_container_with_repository_fallback(monkeypatch, tmp_path, container_present):
    from backend.apps.ai.processing import diffable_embed_prompt

    container_config = tmp_path / "embed_types.yml"
    if container_present:
        container_config.write_text(
            "embed_types:\n  - id: container-artifact\n    content_catalog:\n"
            "      enabled: true\n      diff_editable: true\n", encoding="utf-8")

    def lookup(value):
        return container_config if value == "/shared/config/embed_types.yml" else Path(value)

    monkeypatch.setattr(diffable_embed_prompt, "Path", lookup)
    diffable_embed_prompt._diffable_embed_types_from_shared_config.cache_clear()
    try:
        result = diffable_embed_prompt._diffable_embed_types_from_shared_config()
        if container_present:
            assert result == {"container-artifact"}
        else:
            # The repository file no longer lists diff-editable types: the app
            # metadata and the processor's fallback set own them.
            assert result == set()
            assert "sheet" in diffable_embed_prompt._FALLBACK_DIFF_EDITABLE_EMBED_TYPES
    finally:
        diffable_embed_prompt._diffable_embed_types_from_shared_config.cache_clear()


def test_diff_prompt_shared_config_reports_container_read_failure(monkeypatch, tmp_path, caplog):
    from backend.apps.ai.processing import diffable_embed_prompt

    container_config = tmp_path / "embed_types.yml"
    container_config.write_text("embed_types: [invalid", encoding="utf-8")
    monkeypatch.setattr(diffable_embed_prompt, "Path", lambda _value: container_config)
    monkeypatch.setattr(diffable_embed_prompt.logger, "handlers", [caplog.handler])
    monkeypatch.setattr(diffable_embed_prompt.logger, "propagate", False)
    diffable_embed_prompt._diffable_embed_types_from_shared_config.cache_clear()
    try:
        assert diffable_embed_prompt._diffable_embed_types_from_shared_config() == set()
        assert "Could not read shared embed type metadata" in caplog.text
    finally:
        diffable_embed_prompt._diffable_embed_types_from_shared_config.cache_clear()


# contract-test: supporting surface=rest_api assertions=app-skills.execution.registered-validated
@pytest.mark.parametrize("category", ["general", "software_development"])
async def test_answer_recovery_excludes_dispatch_guidance_but_keeps_result_and_safety_rules(
    monkeypatch, category,
) -> None:
    import yaml
    from backend.shared.python_schemas.app_metadata_schemas import AppInstructionDefinition
    from backend.apps.ai.utils.instruction_loader import load_base_instructions

    monkeypatch.setattr(main_processor, "MAX_TOOL_CALL_ITERATIONS", 2)
    definitions = yaml.safe_load((Path(__file__).resolve().parents[1] / "apps/web/app.yml").read_text())
    instructions = [AppInstructionDefinition.model_validate(value) for value in definitions["instructions"]]
    presentation = "PRESENTATION_RULE: Quote only actual returned evidence and retain exact citations."
    # Untagged instructions can govern answer accuracy and must survive, even
    # without for_embed_types. Never infer dispatch-only from missing embed IDs.
    instructions.append(AppInstructionDefinition(instruction=presentation))
    guarded = "```toon\napp_id: web\nskill_id: search\nstatus: finished\n```"
    answer = "A safe answer using the available evidence."
    output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, [[guarded], [answer]],
        generated_tools=[{"type": "function", "function": {"name": "web-search", "description": "Search."}}],
        discovered_apps_metadata={"web": SimpleNamespace(
            skills=[SimpleNamespace(id="search")], instructions=instructions, focuses=[],
        )},
        preprocessing_overrides={"selected_app_ids": ["web"], "relevant_app_skills": ["web-search"],
                                 "category": category},
    )
    assert len(calls) == 2
    primary, recovery = calls
    assert recovery["tools"] is None and recovery["tool_choice"] == "none"
    assert "MUST make a SINGLE skill call" in primary["system_prompt"]
    assert "MUST make a SINGLE skill call" not in recovery["system_prompt"]
    browse_guidance = [i for i in instructions if i.for_skills == ["browse"]]
    assert browse_guidance, "web-browse operating guidance is skill-gated"
    for instruction in instructions:
        # Skill-gated guidance loads only with its skill; web-browse is not selected here.
        included = (not instruction.categories or category in instruction.categories) and not instruction.for_skills
        assert (instruction.instruction in primary["system_prompt"]) is included
        assert (instruction.instruction in recovery["system_prompt"]) is (included and not instruction.tool_phase_only)
    actual = load_base_instructions()
    assert actual["base_ethics_instruction"] in recovery["system_prompt"]
    assert actual["base_privacy_instruction"] in recovery["system_prompt"]
    assert actual["base_capabilities_instruction"] in recovery["system_prompt"]
    assert main_processor.ANSWER_RECOVERY_INSTRUCTION in recovery["system_prompt"]
    assert "".join(chunk for chunk in output if isinstance(chunk, str)) == answer
    assert not any(isinstance(chunk, dict) and chunk.get("__tool_calls_info__") for chunk in output)


# contract-test: supporting surface=rest_api assertions=app-memories.selection.source-scoped,app-memories.privacy.client-encrypted
async def test_revoked_on_demand_memory_is_removed_from_actual_native_provider_payload(monkeypatch):
    from backend.apps.ai.processing.memory_tools import MemoryToolRuntime
    from backend.shared.python_utils.memory_loader import MemoryDefinition
    private_body = "Synthetic private Project conventions that must disappear after revocation."
    document = MemoryDefinition(id="project:p:guide", title="Conventions", description="Project conventions",
        when_to_use="Project work", body=private_body, revision="a" * 64, source="project", project_id="p")
    documents = [document]
    async def catalog():
        return list(documents)
    runtime = MemoryToolRuntime(catalog=catalog)
    runtime.selected = {document.id: document.revision}
    runtime._restored = True  # An authorized selection restored at an internal turn boundary.
    monkeypatch.setattr(main_processor, "MemoryToolRuntime", lambda **_kwargs: runtime)
    monkeypatch.setattr(main_processor, "native_cache_route", lambda _model: ("openai", "fixture"))
    monkeypatch.setattr(main_processor, "prepare_native_cache_context", lambda state, **_kwargs: state)
    monkeypatch.setattr(main_processor, "native_replay_fits_budget", lambda *_args, **_kwargs: True)
    monkeypatch.setattr(main_processor, "sanitize_text_simple", lambda text: text)
    seen = []
    def provider_call(kwargs):
        seen.append(copy.deepcopy(kwargs))
        if len(seen) == 1:
            documents.clear()
    native_output = main_processor.NativeCacheProviderOutput(provider_prefix="openai", model_id="fixture",
        output=[{"type": "function_call", "call_id": "fake-tool-call", "name": "find_memories",
                 "arguments": '{"query":"conventions"}'}])
    await _run_mocked_protocol_guard_main_processor(
        monkeypatch,
        streams=[[{"fake_google_tool_call": "find_memories", "arguments": {"query": "conventions"}}, native_output],
                 ["A public answer after access changed."]],
        discovered_apps_metadata={"code": SimpleNamespace(skills=[], instructions=[], focuses=[])},
        request_overrides={"current_user_content": "Find guidance.", "message_history": [
            {"role": "user", "message_id": "message-1", "content": "Find guidance."}]},
        base_instructions={"base_ethics_instruction": "Stable safe instruction."}, on_provider_call=provider_call,
    )
    assert len(seen) == 2
    assert private_body in json.dumps(seen[0]["native_cache_context"])
    assert private_body not in seen[1]["system_prompt"]
    assert private_body not in json.dumps(seen[1]["native_cache_context"])


# contract-test: supporting surface=rest_api assertions=app-skills.images.reference-handoff,shopping-search.relevance.truthful-fallback
@pytest.mark.parametrize("flow", ["initial-answer", "tool-synthesis", "answer-recovery"])
async def test_real_shopping_answer_policy_survives_every_model_dispatch(monkeypatch, flow):
    import yaml
    from backend.shared.python_schemas.app_metadata_schemas import AppInstructionDefinition

    app = yaml.safe_load((Path(__file__).resolve().parents[1] / "apps/shopping/app.yml").read_text())
    instructions = [AppInstructionDefinition.model_validate(row) for row in app["instructions"]]
    [policy] = [row for row in instructions if row.instruction.startswith("**Shopping answer grounding**")]
    assert policy.tool_phase_only is False
    assert policy.categories is None and policy.for_embed_types is None
    answer = "The catalogue names a striped beige fabric; its similarity score is 3.1/4."
    tool = {"type": "function", "function": {"name": "shopping-search_products", "description": "Search."}}
    schema = {"type": "object", "properties": {"query": {"type": "string"}}}
    if flow == "tool-synthesis":
        monkeypatch.setattr(main_processor, "execute_skill_with_multiple_requests", AsyncMock(
            return_value=[{"id": 1, "results": [{"title": "Striped beige fabric"}]}]))
        streams = [[{"fake_google_tool_call": "shopping-search_products", "arguments": {"query": "fabric"}}], [answer]]
    elif flow == "answer-recovery":
        streams = [["```toon\napp_id: shopping\nskill_id: search_products\nstatus: finished\n```"], [answer]]
    else:
        streams = [[answer]]
    _, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, streams, generated_tools=[tool] if flow == "tool-synthesis" else [],
        discovered_apps_metadata={"shopping": SimpleNamespace(
            skills=[SimpleNamespace(id="search_products", parallel_safe=False, pricing=None,
                                    exclude_fields_for_llm=None, tool_schema=schema)],
            instructions=instructions, focuses=[],
        )},
        preprocessing_overrides={"selected_app_ids": ["shopping"], "relevant_app_skills": ["shopping-search_products"]},
        request_overrides={"has_image_upload_embed": True,
                           "embed_file_path_index": {"fabric.jpg": "private-image-id"},
                           "current_user_content": "Find fabric using fabric.jpg without inspecting it."},
    )
    assert len(calls) == (1 if flow == "initial-answer" else 2)
    for call in calls:
        assert policy.instruction in call["system_prompt"]
        assert "data:image/" not in json.dumps(call["message_history"])
    if flow == "tool-synthesis":
        assert any(message.get("role") == "tool" for message in calls[-1]["message_history"])
    elif flow == "answer-recovery":
        assert main_processor.ANSWER_RECOVERY_INSTRUCTION in calls[-1]["system_prompt"]
        assert calls[-1]["tools"] is None


# contract-test: direct surface=rest_api assertions=app-skills.images.reference-handoff
@pytest.mark.parametrize("skill,field", [
    ("shopping-search_products", "reference_images"),
    ("images-generate", "reference_images"),
    ("images-search", "file_path"),
])
@pytest.mark.parametrize("explicit", [False, True])
async def test_image_reference_handoff_reaches_first_dispatch_without_viewer(monkeypatch, skill, field, explicit):
    app_id, skill_id = skill.split("-", 1)
    captured_scopes = []
    original_ref = ["fabric.jpg"] if field == "reference_images" else "fabric.jpg"
    arguments = {"requests": [{field: original_ref}]}
    asynchronous = skill == "images-generate"
    result = ([{"status": "processing", "task_id": "image-gen-job",
                "embed_id": "22222222-2222-4222-8222-222222222222"}]
              if asynchronous else [{"results": [{"title": "Reference result"}]}])
    dispatched = AsyncMock(return_value=result)
    cache = None
    if asynchronous:
        barrier = _load_same_turn_barrier_without_worker_bootstrap(monkeypatch)
        monkeypatch.setattr(barrier, "preflight_private_checkpoint_capacity", Mock())
        monkeypatch.setattr(main_processor, "_publish_skill_status", AsyncMock())
        continuation = types.ModuleType("backend.apps.ai.tasks.async_skill_continuation")
        continuation.cache_async_skill_continuation_context = AsyncMock()
        continuation.wait_for_async_skill_completion = AsyncMock(return_value=None)
        monkeypatch.setitem(sys.modules, continuation.__name__, continuation)
        client = asyncio.get_running_loop().create_future()
        client.set_result(None)
        cache = SimpleNamespace(client=client, get=AsyncMock(return_value=None),
                                set=AsyncMock(return_value=True), delete=AsyncMock(return_value=True))
    monkeypatch.setattr(main_processor, "execute_skill_with_multiple_requests", dispatched)

    def generate_tools(kwargs):
        captured_scopes.append(set(kwargs["preselected_skills"]))
        return [{"type": "function", "function": {"name": name, "description": "Selected skill."}}
                for name in kwargs["preselected_skills"]]

    output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, [[{"fake_google_tool_call": skill, "arguments": arguments}], ["Reference result."]],
        cache_service=cache,
        discovered_apps_metadata={app_id: SimpleNamespace(
            skills=[SimpleNamespace(id=skill_id, parallel_safe=False, exclude_fields_for_llm=None, pricing=None,
                tool_schema={"type": "object", "properties": {"requests": {"type": "array", "items": {
                    "type": "object", "properties": {field: {"type": "array", "items": {"type": "string"}}
                                                          if field == "reference_images" else {"type": "string"}},
                }}}})], instructions=[], focuses=[],
        )},
        preprocessing_overrides={"selected_app_ids": [app_id], "relevant_app_skills": [skill],
                                 "user_requested_skills_only": explicit},
        request_overrides={"current_user_content": ("Describe the pattern in this photo and find similar fabric"
                                                    if explicit else "Find similar using fabric.jpg"),
                           "has_image_upload_embed": True,
                           "embed_file_path_index": {"fabric.jpg": "private-image-id"},
                           "message_history": [{"role": "user", "content": "Use fabric.jpg as the reference."}]},
        always_include_skills=["images-view"], on_tool_generation=generate_tools,
        base_instructions={"base_image_content_safety_instruction": "IMAGE_INSPECTION_SAFETY",
                           "base_image_reference_handoff_instruction": "DIRECT_REFERENCE_HANDOFF"},
    )
    assert captured_scopes[0] == {skill}
    assert len(calls) == (1 if asynchronous else 2)
    if asynchronous:
        pause = next(item for item in output if isinstance(item, dict) and item.get("__same_turn_skill_pause__"))
        assert pause["task_ids"] == ["image-gen-job"]
        assert not any(isinstance(item, str) and item.strip() for item in output)
    dispatched.assert_awaited_once()
    assert dispatched.await_args.kwargs["app_id"] == app_id
    assert dispatched.await_args.kwargs["skill_id"] == skill_id
    normalized = dispatched.await_args.kwargs["arguments"]
    assert normalized.get("requests", [normalized])[0][field] == original_ref
    assert "DIRECT_REFERENCE_HANDOFF" in calls[0]["system_prompt"]
    assert "IMAGE_INSPECTION_SAFETY" not in calls[0]["system_prompt"]
    assert "data:image/" not in json.dumps(calls[0]["message_history"])
    assert {tool["function"]["name"] for tool in calls[0]["tools"]} == {skill}


# contract-test: direct surface=rest_api assertions=app-skills.images.reference-handoff
async def test_unrelated_historical_image_does_not_readd_viewer_or_image_safety(monkeypatch):
    scopes = []

    def generate_tools(kwargs):
        scopes.append(set(kwargs["preselected_skills"]))
        return []

    _, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, [["Rome."]],
        preprocessing_overrides={"selected_app_ids": [], "relevant_app_skills": []},
        request_overrides={"current_user_content": "What is the capital of Italy?",
                           "embed_file_path_index": {"old.jpg": "private-image-id"},
                           "message_history": [{"role": "user", "content": "app_id: images\nskill_id: upload\nembed_ref: old.jpg"},
                                               {"role": "user", "content": "What is the capital of Italy?"}]},
        always_include_skills=["images-view"], on_tool_generation=generate_tools,
        base_instructions={"base_image_content_safety_instruction": "IMAGE_INSPECTION_SAFETY"},
    )
    assert scopes == [] or scopes[0] == set()
    assert "IMAGE_INSPECTION_SAFETY" not in calls[0]["system_prompt"]
    assert not calls[0]["tools"]


# contract-test: supporting surface=rest_api assertions=images-view.response.post-tool-inference
@pytest.mark.parametrize("loaded_pixels", [False, True])
async def test_inspection_safety_follows_selected_viewer_or_actual_pixels(monkeypatch, loaded_pixels):
    content = [{"type": "image_url", "image_url": {"url": "data:image/png;base64,aW1hZ2U="}}] if loaded_pixels else "Describe photo.jpg"
    _, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, [["Observed image answer."]],
        preprocessing_overrides={"relevant_app_skills": [] if loaded_pixels else ["images-view"]},
        request_overrides={"message_history": [{"role": "user", "content": content}]},
        base_instructions={"base_image_content_safety_instruction": "IMAGE_INSPECTION_SAFETY"},
    )
    assert "IMAGE_INSPECTION_SAFETY" in calls[0]["system_prompt"]


# contract-test: supporting surface=rest_api assertions=images-view.response.post-tool-inference
async def test_multimodal_tool_result_adds_image_safety_before_next_dispatch(monkeypatch):
    blocks = [{"type": "text", "text": "PDF page 1"},
              {"type": "image_url", "image_url": {"url": "data:image/png;base64,aW1hZ2U="}}]
    monkeypatch.setattr(main_processor, "execute_skill_with_multiple_requests", AsyncMock(return_value=[blocks]))
    tool = {"type": "function", "function": {"name": "pdf-view", "description": "View page."}}
    _, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, [[{"fake_google_tool_call": "pdf-view", "arguments": {"file_path": "chart.pdf"}}], ["Read page."]],
        generated_tools=[tool],
        discovered_apps_metadata={"pdf": SimpleNamespace(skills=[SimpleNamespace(
            id="view", parallel_safe=False, exclude_fields_for_llm=None, pricing=None,
            tool_schema={"type": "object", "properties": {"file_path": {"type": "string"}}},
        )], instructions=[], focuses=[])},
        preprocessing_overrides={"selected_app_ids": ["pdf"], "relevant_app_skills": ["pdf-view"]},
        base_instructions={"base_image_content_safety_instruction": "IMAGE_INSPECTION_SAFETY"},
    )
    assert len(calls) == 2
    assert "IMAGE_INSPECTION_SAFETY" not in calls[0]["system_prompt"]
    assert "IMAGE_INSPECTION_SAFETY" in calls[1]["system_prompt"]
    assert any(message.get("content") == blocks for message in calls[1]["message_history"])


# contract-test: supporting surface=rest_api assertions=chats.followups.main-generated-composer
@pytest.mark.parametrize("flow", ["first-answer", "tool-synthesis", "answer-recovery"])
async def test_composer_output_contract_ends_actual_provider_prompt(monkeypatch, flow):
    budget_prompts = []
    original_fit = main_processor._fit_orchestrated_output_token_limit

    async def capture_budget(**kwargs):
        budget_prompts.append(kwargs["system_prompt"])
        return await original_fit(**kwargs)

    monkeypatch.setattr(main_processor, "_fit_orchestrated_output_token_limit", capture_budget)
    from backend.apps.ai.utils.instruction_loader import load_base_instructions
    actual = load_base_instructions()
    answer = "A complete answer."
    tool = {"type": "function", "function": {"name": "web-search", "description": "Search web."}}
    if flow == "tool-synthesis":
        monkeypatch.setattr(main_processor, "execute_skill_with_multiple_requests", AsyncMock(
            return_value=[{"results": [{"title": "Grounded result"}]}]))
        streams = [[{"fake_google_tool_call": "web-search", "arguments": {"query": "options"}}], [answer]]
    elif flow == "answer-recovery":
        streams = [["```toon\napp_id: news\nskill_id: search\nstatus: finished\n```"], [answer]]
    else:
        streams = [[answer]]
    _output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, streams, generated_tools=[tool] if flow == "tool-synthesis" else [],
        preprocessing_overrides={"complexity": "low"},
    )
    assert len(calls) == (1 if flow == "first-answer" else 2)
    assert budget_prompts == [call["system_prompt"] for call in calls]
    for call in calls:
        prompt = call["system_prompt"]
        assert actual["follow_up_instruction"] in prompt
        assert prompt.endswith(main_processor.COMPOSER_FOLLOWUP_OUTPUT_REMINDER)
        assert prompt.count(main_processor.COMPOSER_FOLLOWUP_OUTPUT_REMINDER) == 1
    if flow == "answer-recovery":
        assert main_processor.ANSWER_RECOVERY_INSTRUCTION in calls[-1]["system_prompt"]
    if flow == "tool-synthesis":
        assert any(message.get("role") == "tool" for message in calls[-1]["message_history"])


# contract-test: supporting surface=rest_api assertions=chats.followups.main-generated-composer
@pytest.mark.parametrize("overrides", [
    {"user_preferences": {"follow_up_suggestions_enabled": False}},
    {"is_incognito": True},
    {"is_sub_chat": True},
    {"is_external": True},
])
async def test_ineligible_provider_prompt_omits_composer_output_reminder(monkeypatch, overrides):
    from backend.apps.ai.utils.instruction_loader import load_base_instructions
    actual = load_base_instructions()
    _output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, [["A complete answer."]], request_overrides=overrides,
        preprocessing_overrides={"complexity": "low"},
    )
    assert len(calls) == 1
    assert main_processor.COMPOSER_FOLLOWUP_OUTPUT_REMINDER not in calls[0]["system_prompt"]
    assert actual["follow_up_instruction"] not in calls[0]["system_prompt"]


# contract-test: supporting surface=gui.web assertions=app-skills.execution.registered-validated,chats.rendering.assistant-document-convergence
@pytest.mark.parametrize("outcome,request_count,expected_errors,expected_successes", [
    (TimeoutError(), 1, 1, 0),
    (TimeoutError(), 2, 2, 0),
    ([{"error": "Provider unavailable"}], 1, 1, 0),
    ([{"results": [{"id": 1, "error": "Provider unavailable"}]}], 1, 1, 0),
    ([{"results": [{"id": 1, "error": "Provider unavailable"}, {"id": 2, "results": []}]}], 2, 1, 1),
    ([{"results": [{"id": 1, "results": []}]}], 1, 0, 1),
    ([{"results": [{"id": "resource-1", "title": "Preserved flat result"}]}], 1, 0, 1),
    ([{"results": [{"id": 1, "results": [], "status": "error"}, {"id": 2, "error": "Provider unavailable"}]}], 2, 2, 0),
])
async def test_skill_failure_finalization_preserves_all_placeholders_and_zero_hit_success(
    monkeypatch, outcome, request_count, expected_errors, expected_successes,
) -> None:
    from backend.core.api.app.services import embed_service as embed_module

    created = []
    async def create_placeholder(**kwargs):
        embed_id = f"execution-{len(created) + 1}"
        result = {"embed_id": embed_id, "embed_reference": json.dumps({
            "type": "app_skill_use", "embed_id": embed_id, "app_id": "web", "skill_id": "search",
        })}
        created.append(result)
        return result

    async def finalize_error(**kwargs):
        return {"embed_id": kwargs["embed_id"], "status": "error", "child_embed_ids": [], "from_placeholder": True}
    async def finalize_success(**kwargs):
        return {"embed_id": kwargs["embed_id"], "status": "finished", "child_embed_ids": [], "from_placeholder": True}

    errors = AsyncMock(side_effect=finalize_error)
    successes = AsyncMock(side_effect=finalize_success)
    fake_service = SimpleNamespace(create_processing_embed_placeholder=create_placeholder,
                                   update_embed_status_to_error=errors, update_embed_with_results=successes)
    monkeypatch.setattr(embed_module, "EmbedService", lambda **_kwargs: fake_service)
    dispatched = AsyncMock(side_effect=outcome) if isinstance(outcome, Exception) else AsyncMock(return_value=outcome)
    monkeypatch.setattr(main_processor, "execute_skill_with_multiple_requests", dispatched)
    monkeypatch.setattr(main_processor, "_resolve_skill_preview_metadata", AsyncMock(return_value={}))
    monkeypatch.setattr(main_processor, "_reserve_skill_credits", AsyncMock(return_value=[]))
    monkeypatch.setattr(main_processor, "_charge_skill_credits", AsyncMock())
    published = AsyncMock()
    monkeypatch.setattr(main_processor, "_publish_skill_status", published)
    loop = asyncio.get_running_loop()
    client = loop.create_future()
    client.set_result(None)
    cache = SimpleNamespace(client=client, get=AsyncMock(return_value=None), set=AsyncMock(return_value=True), delete=AsyncMock(return_value=True))
    tool = {"type": "function", "function": {"name": "web-search", "description": "Search web."}}
    requests = [{"query": f"query {index + 1}"} for index in range(request_count)]
    output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch,
        [[{"fake_google_tool_call": "web-search", "arguments": {"requests": requests}, "tool_call_id": "search-call"}], ["Search complete."]],
        cache_service=cache, directus_service=Mock(), user_vault_key_id="vault-key",
        generated_tools=[tool], discovered_apps_metadata={"web": SimpleNamespace(skills=[SimpleNamespace(
            id="search", parallel_safe=False, exclude_fields_for_llm=None, pricing=None, providers=[],
            tool_schema={"type": "object", "properties": {"requests": {"type": "array", "items": {"type": "object"}}}, "required": ["requests"]},
        )], instructions=[], focuses=[])},
        preprocessing_overrides={"selected_app_ids": ["web"], "relevant_app_skills": ["web-search"], "complexity": "simple"},
    )
    assert len(calls) == 2
    assert len(created) == request_count
    assert errors.await_count == expected_errors
    assert successes.await_count == expected_successes
    for call in errors.await_args_list:
        assert call.kwargs["error_message"].strip()
    for call in successes.await_args_list:
        if isinstance(outcome, list) and outcome[0].get("results", [{}])[0].get("id") == "resource-1":
            assert call.kwargs["results"][0]["id"] == "resource-1"
            assert call.kwargs["results"][0]["title"] == "Preserved flat result"
        else:
            assert call.kwargs["results"] == []
    terminal = [call.kwargs["status"] for call in published.await_args_list if call.kwargs["status"] != "processing"]
    assert terminal == ["error" if expected_errors and not expected_successes else "finished"]
    markdown = "".join(chunk for chunk in output if isinstance(chunk, str))
    assert markdown.count('"type": "app_skill_use"') == request_count


# contract-test: supporting surface=rest_api assertions=ai-model-routing.recovery.affordable-current-models
async def test_mercury_rechecks_media_restored_in_answer_recovery(monkeypatch):
    protocol = '```toon\napp_id: web\nskill_id: search\nstatus: finished\n```'
    def catalog(provider):
        model = 'mercury-3' if provider == 'inception' else 'gemini-3.8-flash'
        host = 'inception' if provider == 'inception' else 'google_ai_studio'
        return {'models': [{'id': model, 'servers': [{'id': host}]}]}
    monkeypatch.setattr(main_processor.config_manager, 'get_provider_config', catalog)
    original_build = main_processor.build_answer_recovery_history
    restored = []
    def restore_media(history, current, **kwargs):
        result = original_build(history, current, **kwargs)
        # Model-dependent fitting can restore older evidence for Mercury's
        # larger budget after a Gemini retry omitted it.
        if kwargs['max_tokens'] == 200000:
            restored.append(True)
            result.insert(0, {'role': 'user', 'content': [
                {'type': 'image_url', 'image_url': {'url': 'https://example.test/evidence.png'}},
            ]})
        return result
    monkeypatch.setattr(main_processor, 'build_answer_recovery_history', restore_media)
    observed = []
    def budget(model, *_args, **_kwargs):
        return 200000 if model == 'inception/mercury-3' else 100000
    def record(call):
        observed.append(call['model_id'])
        assert call['model_id'] != 'inception/mercury-3'
    _output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, [[protocol], [protocol]],
        history_budget=budget,
        preprocessing_overrides={'complexity': 'medium',
            'selected_main_llm_model_id': 'google/gemini-3.8-flash',
            'selected_main_llm_thinking_level': 'MEDIUM',
            'selected_secondary_model_id': None, 'selected_fallback_model_id': 'inception/mercury-3'},
        on_provider_call=record,
    )
    assert observed == ['google/gemini-3.8-flash', 'google/gemini-3.8-flash']
    assert len(calls) == 2
    assert restored == [True]
    assert any(isinstance(chunk, dict) and chunk.get('__main_processing_failure__') for chunk in _output)


# contract-test: supporting surface=rest_api assertions=ai-model-routing.reasoning.preprocessor-recommendation
@pytest.mark.parametrize('effort,deadline,cap', [
    (None, 15, 16_384), ('LOW', 5, 8_192), ('MEDIUM', 15, 16_384),
    ('HIGH', 60, 32_768), ('EXTRA_HIGH', 60, 32_768),
])
async def test_jev_mercury_effort_caps_real_loop_before_reservation(monkeypatch, effort, deadline, cap):
    inception = yaml.safe_load((Path(__file__).resolve().parents[1] / 'providers/inception.yml').read_text())
    monkeypatch.setattr(main_processor.config_manager, '_provider_configs', {
        **main_processor.config_manager._provider_configs, 'inception': inception,
    })
    events = []

    async def reserve(**kwargs):
        events.append(('reserve', kwargs['output_token_limit']))
        assert kwargs['output_token_limit'] == cap
        return None

    def dispatch(kwargs):
        events.append(('dispatch', kwargs['max_tokens']))
        assert kwargs['first_substantive_timeout_seconds'] == deadline
        assert kwargs['requested_reasoning_level'] == effort
        assert kwargs['thinking_level'] == 'MEDIUM'

    monkeypatch.setattr(main_processor, '_reserve_ai_iteration', reserve)
    _output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, [['Answer.']], on_provider_call=dispatch,
        preprocessing_overrides={'complexity': 'low',
            'selected_main_llm_model_id': 'inception/mercury-3',
            'selected_main_llm_thinking_level': 'LOW', 'requested_reasoning_level': effort},
    )
    assert len(calls) == 1
    assert events == [('reserve', cap), ('dispatch', cap)]


# contract-test: supporting surface=gui.web assertions=ai-model-routing.reasoning.preprocessor-recommendation,video-call.audio.localized-waiting
async def test_verified_low_voice_main_applies_instant_only_before_model_fallback(monkeypatch):
    providers = Path(__file__).resolve().parents[1] / "providers"
    catalog = {provider: yaml.safe_load((providers / f"{provider}.yml").read_text())
               for provider in ("inception", "google")}
    monkeypatch.setattr(main_processor.config_manager, "_provider_configs", {
        **main_processor.config_manager._provider_configs, **catalog,
    })
    mercury = "inception/mercury-3"
    gemini = "google/gemini-3.8-flash"
    failure = main_processor.AllServersFailedError(mercury, [mercury], "synthetic failure")
    output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, [[failure], ["Fallback answer."]],
        request_overrides={"voice_mode": True, "_verified_live_voice_dispatch": True},
        preprocessing_overrides={
            "complexity": "low", "selected_main_llm_model_id": mercury,
            "selected_secondary_model_id": gemini, "requested_reasoning_level": "LOW",
            "voice_instant_route_proof": True,
        },
    )
    assert [(call["model_id"], call["prefer_instant_voice"]) for call in calls] == [(mercury, True), (gemini, False)]
    assert all(call["pre_dispatch_admission"] is not None for call in calls)
    assert calls[1]["thinking_level"] == "LOW"
    assert "Fallback answer." in "".join(chunk for chunk in output if isinstance(chunk, str))


# contract-test: supporting surface=gui.web assertions=ai-model-routing.reasoning.preprocessor-recommendation
async def test_verified_low_voice_main_returns_to_configured_effort_in_answer_recovery(monkeypatch):
    provider = Path(__file__).resolve().parents[1] / "providers/inception.yml"
    monkeypatch.setattr(main_processor.config_manager, "_provider_configs", {
        **main_processor.config_manager._provider_configs, "inception": yaml.safe_load(provider.read_text()),
    })
    monkeypatch.setattr(main_processor, "MAX_TOOL_CALL_ITERATIONS", 1)
    _output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, [[{"fake_google_tool_call": "unavailable-tool"}], ["Recovered answer."]],
        request_overrides={"voice_mode": True, "_verified_live_voice_dispatch": True},
        preprocessing_overrides={
            "complexity": "low", "selected_main_llm_model_id": "inception/mercury-3",
            "voice_instant_route_proof": True,
        },
    )
    assert [call["prefer_instant_voice"] for call in calls] == [True, False]


# contract-test: supporting surface=rest_api assertions=ai-model-routing.reasoning.preprocessor-recommendation
@pytest.mark.parametrize('scope,expected', [('anonymous', 4096), ('orchestration', 2048)])
async def test_jev_mercury_high_effort_preserves_smaller_scope_limits(monkeypatch, scope, expected):
    inception = yaml.safe_load((Path(__file__).resolve().parents[1] / 'providers/inception.yml').read_text())
    if scope == 'orchestration':
        next(model for model in inception['models'] if model['id'] == 'mercury-3')['features']['max_output_tokens'] = 2048
    monkeypatch.setattr(main_processor.config_manager, '_provider_configs', {
        **main_processor.config_manager._provider_configs, 'inception': inception,
    })
    reserve = AsyncMock(return_value=None)
    monkeypatch.setattr(main_processor, '_reserve_ai_iteration', reserve)
    # Budget storage is external; leave the real initial scope/model cap in place.
    async def fit(**kwargs):
        return kwargs['requested_output_token_limit']
    monkeypatch.setattr(main_processor, '_fit_anonymous_output_token_limit', fit)
    monkeypatch.setattr(main_processor, '_fit_orchestrated_output_token_limit', fit)
    _output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, [['Answer.']],
        request_overrides={'is_anonymous': scope == 'anonymous',
                           'orchestration_id': 'scope-budget' if scope == 'orchestration' else None},
        preprocessing_overrides={'complexity': 'low',
            'selected_main_llm_model_id': 'inception/mercury-3',
            'selected_main_llm_thinking_level': 'LOW', 'requested_reasoning_level': 'HIGH'},
    )
    assert len(calls) == 1
    assert calls[0]['max_tokens'] == expected
    assert calls[0]['first_substantive_timeout_seconds'] == 60
    assert reserve.await_args.kwargs['output_token_limit'] == expected


# contract-test: supporting surface=rest_api assertions=ai-model-routing.reasoning.preprocessor-recommendation
@pytest.mark.parametrize('profile,effort', [('MEDIUM', None), ('HIGH', 'LOW'), (None, 'EXTRA_HIGH')])
async def test_jev_gemini_effort_stays_independent_of_profile_provenance(monkeypatch, profile, effort):
    model = 'google/gemini-3.8-flash'
    _output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, [['Answer.']],
        preprocessing_overrides={'complexity': 'medium', 'selected_main_llm_model_id': model,
            'selected_main_llm_thinking_level': profile, 'requested_reasoning_level': effort},
        user_overrides_for_main=SimpleNamespace(model_id=model, model_provider='google',
            skills=None, wikipedia_references=[]),
    )
    assert len(calls) == 1
    assert calls[0]['model_id'] == model
    assert calls[0]['thinking_level'] == profile
    assert calls[0]['requested_reasoning_level'] == effort
    assert calls[0]['first_substantive_timeout_seconds'] is None
    if profile is None:
        assert calls[0]['allowed_server_ids'] is None


# contract-test: supporting surface=rest_api assertions=ai-model-routing.reasoning.preprocessor-recommendation
async def test_jev_mercury_effort_survives_protocol_answer_recovery(monkeypatch):
    inception = yaml.safe_load((Path(__file__).resolve().parents[1] / 'providers/inception.yml').read_text())
    monkeypatch.setattr(main_processor.config_manager, '_provider_configs', {
        **main_processor.config_manager._provider_configs, 'inception': inception,
    })
    monkeypatch.setattr(main_processor, 'MAX_TOOL_CALL_ITERATIONS', 1)
    reserve = AsyncMock(return_value=None)
    monkeypatch.setattr(main_processor, '_reserve_ai_iteration', reserve)
    output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, [[{'fake_google_tool_call': 'unavailable-tool'}], ['Recovered answer.']],
        preprocessing_overrides={'complexity': 'low',
            'selected_main_llm_model_id': 'inception/mercury-3',
            'selected_main_llm_thinking_level': 'MEDIUM', 'requested_reasoning_level': 'HIGH'},
    )
    assert len(calls) == 2
    for call in calls:
        assert call['requested_reasoning_level'] == 'HIGH'
        assert call['thinking_level'] == 'MEDIUM'
        assert call['first_substantive_timeout_seconds'] == 60
        assert call['max_tokens'] == 32_768
    assert calls[1]['tools'] is None
    assert main_processor.ANSWER_RECOVERY_INSTRUCTION in calls[1]['system_prompt']
    assert all(call.kwargs['output_token_limit'] == 32_768 for call in reserve.await_args_list)
    assert 'Recovered answer.' in ''.join(chunk for chunk in output if isinstance(chunk, str))


# contract-test: supporting surface=gui.web assertions=app-skills.execution.registered-validated,chats.rendering.assistant-document-convergence
@pytest.mark.parametrize("app_id,mode", [
    (app, mode) for app in ("web", "events") for mode in ("duplicate", "mixed", "refined", "failed")
] + [("events", mode) for mode in ("expanded", "more", "query")])
async def test_completed_search_member_is_reused_across_batches(monkeypatch, app_id, mode):
    from backend.apps.ai.processing.search_skill_reliability import search_request_key
    requests = [{"query": f"synthetic option {index}", "count": 8} for index in range(3)]
    if app_id == "events":
        requests = [{**item, "location": "Berlin", "start_date": "2027-10-24", "end_date": "2027-10-31"}
                    for item in requests]
    outcomes = []
    def execute(**kwargs):
        outcomes.append(kwargs)
        return [{"results": [
            {"id": item.get("id", index+1), **({"error": "Synthetic provider unavailable"}
                if mode == "failed" and len(outcomes) == 1 else {"results": []})}
            for index, item in enumerate(kwargs["arguments"]["requests"])
        ]}]
    dispatched = AsyncMock(side_effect=execute)
    monkeypatch.setattr(main_processor, "execute_skill_with_multiple_requests", dispatched)
    monkeypatch.setattr(main_processor, "_reserve_skill_credits", AsyncMock(return_value=[]))
    repeated = [{**requests[0], "id": "different-correlation"}]
    if mode == "mixed":
        repeated.append({"query": "synthetic new option", "count": 8})
    elif mode == "refined":
        repeated[0].update({"start_date": "2027-10-28", "count": 5})
    elif mode == "expanded":
        repeated[0].update({"start_date": "2027-10-20", "end_date": "2027-11-10"})
    elif mode == "more":
        repeated[0]["count"] = 15
    elif mode == "query":
        repeated[0]["query"] = "synthetic refined preference"
    tool_name = f"{app_id}-search"
    output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch,
        [[{"fake_google_tool_call": tool_name, "arguments": {"requests": requests}, "tool_call_id": "initial-search"}],
         ["The available evidence supports option one.\n\n", {"fake_google_tool_call": tool_name, "arguments": {"requests": repeated}, "tool_call_id": "repeat-search"}],
         ["The remaining limitation is availability."]],
        generated_tools=[{"type": "function", "function": {"name": tool_name, "description": "Search."}}],
        discovered_apps_metadata={app_id: SimpleNamespace(skills=[SimpleNamespace(
            id="search", parallel_safe=False, exclude_fields_for_llm=None, pricing=None, providers=[],
            tool_schema={"type": "object", "properties": {"requests": {"type": "array", "items": {"type": "object"}}}, "required": ["requests"]},
        )], instructions=[], focuses=[])},
        preprocessing_overrides={"selected_app_ids": [app_id], "relevant_app_skills": [tool_name], "complexity": "simple"},
    )
    assert dispatched.await_count == (1 if mode == "duplicate" else 2)
    if mode == "mixed":
        assert [r['query'] for r in dispatched.await_args_list[1].kwargs['arguments']['requests']] == ['synthetic new option']
    elif mode == "duplicate":
        assert calls[-1]['tools'] is None and calls[-1]['tool_choice'] == 'none'
        assert 'ALREADY PUBLISHED TO THE USER' in str(calls[-1]['message_history'])
    else:
        assert dispatched.await_args_list[1].kwargs['arguments']['requests'] == repeated
    assert ''.join(c for c in output if isinstance(c, str)).count('The available evidence supports option one.') == 1
    original = {"requests": requests}
    first_key = search_request_key(app_id, original, requests[0])
    assert first_key == search_request_key(app_id, original, {**requests[0], 'id': 'new-id'})
    options = ({'count': 9}, {'provider': 'other'}, {'relevance_criteria': 'specific preference'}, {'future_option': True})
    if app_id == "events":
        options += ({'start_date': '2027-10-28'}, {'end_date': '2027-10-30'}, {'location': 'Hamburg'},
                    {'event_type': 'ONLINE'}, {'past_events': True}, {'concert_tags': ['Jazz']})
    for option in options:
        assert first_key != search_request_key(app_id, original, {**requests[0], **option})

# contract-test: supporting surface=gui.web assertions=app-skills.execution.registered-validated
async def test_event_search_reuse_does_not_cross_explicit_user_turns(monkeypatch):
    dispatched = AsyncMock(return_value=[{"results": [{"id": 1, "results": []}]}])
    monkeypatch.setattr(main_processor, "execute_skill_with_multiple_requests", dispatched)
    monkeypatch.setattr(main_processor, "_reserve_skill_credits", AsyncMock(return_value=[]))
    arguments = {"requests": [{"query": "synthetic conference", "location": "Berlin", "count": 10}]}
    tool = {"type": "function", "function": {"name": "events-search", "description": "Search events."}}
    metadata = {"events": SimpleNamespace(skills=[SimpleNamespace(
        id="search", parallel_safe=False, exclude_fields_for_llm=None, pricing=None, providers=[],
        tool_schema={"type": "object", "properties": {"requests": {"type": "array", "items": {"type": "object"}}}, "required": ["requests"]},
    )], instructions=[], focuses=[])}
    first_history = [{"role": "user", "content": "Find conference events."}]
    followup_history = [*first_history, {"role": "assistant", "content": "Previous conference events."},
                        {"role": "user", "content": "Search again for more results."}]
    for message_id, history in (("first-turn", first_history), ("followup-turn", followup_history)):
        await _run_mocked_protocol_guard_main_processor(
            monkeypatch,
            [[{"fake_google_tool_call": "events-search", "arguments": arguments}], ["Conference events found."]],
            generated_tools=[tool], discovered_apps_metadata=metadata,
            request_overrides={"message_id": message_id, "message_history": history,
                               "current_user_content": history[-1]["content"]},
            preprocessing_overrides={"selected_app_ids": ["events"], "relevant_app_skills": ["events-search"], "complexity": "simple"},
        )
    assert dispatched.await_count == 2
    assert all(call.kwargs["arguments"]["requests"] == arguments["requests"]
               for call in dispatched.await_args_list)


# contract-test: supporting surface=gui.web assertions=app-skills.execution.registered-validated
async def test_guard_log_diagnostics_do_not_include_suppressed_content(monkeypatch, caplog):
    private_fixture = 'synthetic-private-client-detail-and-search-query'
    await _run_mocked_protocol_guard_main_processor(monkeypatch, [
        ['```tool_code:private-file-name\n' + private_fixture + '\n```'],
        ['A safe authored answer.'],
    ])
    diagnostics = [record.getMessage() for record in caplog.records if '[TOOL_PROTOCOL_GUARD]' in record.getMessage()]
    assert diagnostics
    assert any('tool_code_fence' in message and 'body_chars' in message for message in diagnostics)
    assert all(private_fixture not in message and 'private-file-name' not in message for message in diagnostics)


# contract-test: supporting surface=rest_api assertions=answer-composition.delivery.consistent-and-cost-aware
@pytest.mark.parametrize("selected,history,expect_embed", [
    (["images-search"], [], True),
    ([], [{"role": "tool", "content": "embed_ref: image-result-1\napp_id: images\nskill_id: search"}], True),
    ([], [], False),
])
async def test_composition_and_image_only_guidance_reaches_real_dispatch(
    monkeypatch, selected, history, expect_embed,
):
    from backend.apps.ai.utils.instruction_loader import load_base_instructions

    actual = load_base_instructions()
    _, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch, [["A concise answer."]],
        preprocessing_overrides={"relevant_app_skills": selected},
        request_overrides={"current_user_content": "Explain these architectural styles.",
                           "message_history": history},
    )
    prompt = calls[0]["system_prompt"]
    assert actual["base_answer_composition_instruction"] in prompt
    assert (actual["base_embed_referencing_instruction"] in prompt) is expect_embed


# contract-test: supporting surface=rest_api assertions=answer-composition.search.bounded-enrichment
def test_search_budget_counts_primary_calls_and_both_media_share_one_query():
    args = {"requests": [{"query": f"image {i}"} for i in range(5)]}
    admitted, omitted, used = main_processor._bound_answer_search_queries(
        "images-search", args, {}, expanded=False,
    )
    assert len(admitted["requests"]) == 1 and len(omitted) == 4
    assert args["requests"] and len(args["requests"]) == 5
    videos, omitted_video, later = main_processor._bound_answer_search_queries(
        "videos-search", {"requests": [{"query": "demonstration"}]}, used, expanded=False,
    )
    assert videos["requests"] == [] and len(omitted_video) == 1
    assert later == used
    # One primary call keeps its whole batch (the hard skill limit trims later, 4VXWM).
    batch = {"requests": [{"query": f"facts {i}"} for i in range(4)]}
    primary, omitted_primary, used = main_processor._bound_answer_search_queries(
        "web-search", batch, used, expanded=False,
    )
    assert len(primary["requests"]) == 4 and omitted_primary == []
    assert used == {"media": 1, "primary": 1}
    # A checkpoint round-trip retains the same budget for a continuation/retry.
    resumed = json.loads(json.dumps(used))
    retry, omitted_retry, _ = main_processor._bound_answer_search_queries(
        "news-search", {"requests": [{"query": "facts"}]}, resumed, expanded=False,
    )
    assert retry["requests"] == [] and len(omitted_retry) == 1


# contract-test: supporting surface=rest_api assertions=answer-composition.search.bounded-enrichment
def test_search_budget_expanded_and_essential_fact_exceptions_stay_bounded():
    args = {"requests": [{"query": str(i)} for i in range(8)]}
    used = {}
    for _ in range(main_processor.HARD_LIMIT_SKILL_CALLS):
        admitted, omitted, used = main_processor._bound_answer_search_queries(
            "web-search", args, used, expanded=True,
        )
        assert len(admitted["requests"]) == 8 and omitted == []
    blocked, omitted, _ = main_processor._bound_answer_search_queries(
        "web-search", args, used, expanded=True,
    )
    assert blocked["requests"] == [] and len(omitted) == 8
    essential_args = {**args, "essential_fact_reason": "Need the actual contraindication."}
    used = {"primary": 1}
    for _ in range(2):
        essential, omitted, used = main_processor._bound_answer_search_queries(
            "web-search", essential_args, used, expanded=False,
        )
        assert len(essential["requests"]) == 8 and omitted == []
        assert "essential_fact_reason" not in essential
    capped, omitted, _ = main_processor._bound_answer_search_queries(
        "web-search", essential_args, used, expanded=False,
    )
    assert capped["requests"] == [] and len(omitted) == 8
    # Essential-fact reasons never unlock extra media.
    media, omitted_media, _ = main_processor._bound_answer_search_queries(
        "images-search", {"requests": [{"query": "a"}, {"query": "b"}], "essential_fact_reason": "x"},
        {}, expanded=False,
    )
    assert len(media["requests"]) == 1 and len(omitted_media) == 1


# contract-test: supporting surface=rest_api assertions=answer-composition.search.bounded-enrichment
async def test_actual_image_batch_is_clamped_and_video_retry_is_reported_without_dispatch(monkeypatch):
    dispatched = AsyncMock(return_value=[{"results": [{"id": 1, "results": []}]}])
    monkeypatch.setattr(main_processor, "execute_skill_with_multiple_requests", dispatched)
    monkeypatch.setattr(main_processor, "_reserve_skill_credits", AsyncMock(return_value=[]))
    metadata = {app: SimpleNamespace(skills=[SimpleNamespace(
        id="search", parallel_safe=True, exclude_fields_for_llm=None, pricing=None, providers=[],
        tool_schema={"type": "object", "properties": {"requests": {"type": "array", "items": {"type": "object"}}}, "required": ["requests"]},
    )], instructions=[], focuses=[]) for app in ("images", "videos")}
    _, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch,
        [[{"fake_google_tool_call": "images-search", "arguments": {"requests": [{"query": f"style {i}"} for i in range(5)]}, "tool_call_id": "pictures"}],
         [{"fake_google_tool_call": "videos-search", "arguments": {"requests": [{"query": "tutorial"}]}, "tool_call_id": "video"}],
         ["Here is the available visual evidence."]],
        generated_tools=[{"type": "function", "function": {"name": f"{app}-search", "description": "Search."}} for app in metadata],
        discovered_apps_metadata=metadata,
        preprocessing_overrides={"selected_app_ids": list(metadata), "relevant_app_skills": ["images-search", "videos-search"]},
        request_overrides={"current_user_content": "Show me Gothic architecture."},
    )
    assert dispatched.await_count == 1
    assert dispatched.await_args.kwargs["app_id"] == "images"
    assert len(dispatched.await_args.kwargs["arguments"]["requests"]) == 1
    final_history = str(calls[-1]["message_history"])
    assert "omitted_requests" in final_history and "style 4" in final_history
    assert "retrieval/enrichment query budget is used" in final_history


# contract-test: supporting surface=rest_api assertions=answer-composition.search.bounded-enrichment
async def test_refused_search_round_makes_next_provider_call_answer_only(monkeypatch):
    """A call refused by the search budget must not start another tool round.

    Each extra round would stream one more lead-in sentence before being refused
    again, so the user saw the same sentence repeated.
    """
    dispatched = AsyncMock(return_value=[{"results": [{"id": 1, "results": []}]}])
    monkeypatch.setattr(main_processor, "execute_skill_with_multiple_requests", dispatched)
    monkeypatch.setattr(main_processor, "_reserve_skill_credits", AsyncMock(return_value=[]))
    metadata = {app: SimpleNamespace(skills=[SimpleNamespace(
        id="search", parallel_safe=True, exclude_fields_for_llm=None, pricing=None, providers=[],
        tool_schema={"type": "object", "properties": {"requests": {"type": "array", "items": {"type": "object"}}}, "required": ["requests"]},
    )], instructions=[], focuses=[]) for app in ("images", "videos")}
    _, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch,
        [[{"fake_google_tool_call": "images-search", "arguments": {"requests": [{"query": "a"}]}, "tool_call_id": "one"}],
         [{"fake_google_tool_call": "videos-search", "arguments": {"requests": [{"query": "b"}]}, "tool_call_id": "two"}],
         ["Here is the answer."]],
        generated_tools=[{"type": "function", "function": {"name": f"{app}-search", "description": "Search."}} for app in metadata],
        discovered_apps_metadata=metadata,
        preprocessing_overrides={"selected_app_ids": list(metadata), "relevant_app_skills": ["images-search", "videos-search"]},
        request_overrides={"current_user_content": "Show me Gothic architecture."},
    )
    assert len(calls) == 3
    assert calls[2]["tool_choice"] == "none"
    assert "No further searches are possible" in str(calls[2]["message_history"])


# contract-test: supporting surface=rest_api assertions=app-memories.selection.source-scoped,app-memories.transparency.loaded-set
async def test_on_demand_memory_reaches_next_provider_call_and_answer_recovery(monkeypatch):
    from backend.apps.diagrams.diagram_guidance import diagram_guidance_prompt
    monkeypatch.setattr(main_processor, "MAX_TOOL_CALL_ITERATIONS", 4)
    guide = diagram_guidance_prompt(["type-architecture"], variant="minimal_dark")
    output, calls = await _run_mocked_protocol_guard_main_processor(
        monkeypatch,
        streams=[
            [{"fake_google_tool_call": "find_memories", "arguments": {"query": "architecture"}}],
            [{"fake_google_tool_call": "load_memories", "arguments": {
                "memory_ids": ["app:diagrams:type-architecture"], "diagram_variant": "minimal_dark"}}],
            [{"fake_google_tool_call": "nonexistent_tool"}],
            ["A prepared diagram answer."],
        ],
        discovered_apps_metadata={"diagrams": SimpleNamespace(skills=[], instructions=[], focuses=[])},
        preprocessing_overrides={"selected_app_ids": [], "relevant_diagram_types": []},
    )
    assert len(calls) == 4
    assert guide not in calls[0]["system_prompt"]
    assert guide not in calls[1]["system_prompt"]
    assert all(guide in call["system_prompt"] for call in calls[2:])
    assert calls[-1]["tools"] is None
    assert any(message.get("role") == "tool" and '"status": "loaded"' in str(message.get("content"))
               for message in calls[2]["message_history"])
    receipts = [chunk["receipt"] for chunk in output if isinstance(chunk, dict) and chunk.get("__chat_context_applied__")]
    assert any(m["id"] == "app:diagrams:type-architecture" for r in receipts for m in r.get("memories", []))
    assert not any(isinstance(chunk, dict) and chunk.get("__tool_calls_info__") for chunk in output)
