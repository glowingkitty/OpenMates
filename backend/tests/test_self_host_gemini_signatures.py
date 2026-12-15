# contract-test-file: infrastructure
# backend/tests/test_self_host_gemini_signatures.py
#
# Purpose: a Gemini tool turn through the OpenMates cloud keeps its thought
# signature. The cloud returns it as tool_calls[].extra_content.google, the
# self-hosted server keeps it with the tool call and sends it back, and the
# cloud hands it to the Google client again. Without it Gemini refuses the
# answer that follows an app skill ("Function call is missing a thought_signature").
# Architecture: docs/architecture/ai/self-host-openmates-cloud-key.md

import asyncio
import json

import httpx
import pytest

try:
    from backend.apps.ai.llm_providers import openmates_cloud_client as client_module
    from backend.apps.ai.llm_providers.google_client import GOOGLE_THOUGHT_SIGNATURE_PROVIDER_STATE_KEY
    from backend.apps.ai.llm_providers.openai_shared import ParsedOpenAIToolCall
    from backend.apps.ai.utils import llm_utils
    from backend.core.api.app.routes.openai_compat import _tool_call_to_openai
    from backend.shared.providers.openmates_cloud import client as cloud
    from backend.shared.python_utils import gemini_signature_wire as wire
except ImportError as exc:
    pytest.skip(f"Backend AI dependencies not installed: {exc}", allow_module_level=True)

SIGNATURE = "c2lnbmF0dXJlLWJ5dGVz"
STATE = {"google_thought_signature_provider": "google_ai_studio"}
WIRE_CALL = {"id": "c1", "type": "function", "function": {"name": "math-calculate", "arguments": "{}"},
             "extra_content": {"google": {"thought_signature": SIGNATURE, "signature_provider": "google_ai_studio"}}}


class _GeminiCall:
    tool_call_id = "c1"
    function_name = "math-calculate"
    function_arguments_raw = "{}"
    thought_signature = SIGNATURE
    provider_transport_state = STATE


def _history(tool_call: dict) -> list:
    return [{"role": "user", "content": "What is 17 times 23?"},
            {"role": "assistant", "content": None, "tool_calls": [tool_call]},
            {"role": "tool", "tool_call_id": "c1", "content": "{\"result\": 391}"}]


# contract-test: direct surface=rest_api assertions=self-host-cloud-key.routing.tool-turn-signatures
def test_cloud_answer_carries_the_signature_in_googles_wire_form() -> None:
    assert _tool_call_to_openai(_GeminiCall())["extra_content"] == WIRE_CALL["extra_content"]
    plain = ParsedOpenAIToolCall(tool_call_id="c2", function_name="t", function_arguments_raw="{}",
                                 function_arguments_parsed={})
    assert "extra_content" not in _tool_call_to_openai(plain)


# contract-test: direct surface=rest_api assertions=self-host-cloud-key.routing.tool-turn-signatures
def test_cloud_request_turns_the_wire_signature_back_into_google_client_fields() -> None:
    request = _history(WIRE_CALL)
    call = wire.messages_from_wire(request)[1]["tool_calls"][0]
    assert call["thought_signature"] == SIGNATURE
    assert call["provider_transport_state"] == {GOOGLE_THOUGHT_SIGNATURE_PROVIDER_STATE_KEY: "google_ai_studio"}
    assert "extra_content" not in call
    assert "extra_content" in request[1]["tool_calls"][0], "the caller's request is not changed"


# contract-test: direct surface=rest_api assertions=self-host-cloud-key.routing.tool-turn-signatures
@pytest.mark.parametrize("google", [
    {"thought_signature": "x" * (wire.MAX_SIGNATURE_CHARS + 1)},
    {"thought_signature": 42},
    {"thought_signature": ""},
])
def test_unusable_signatures_are_dropped(google: dict) -> None:
    call = dict(WIRE_CALL, extra_content={"google": google})
    assert "thought_signature" not in wire.messages_from_wire(_history(call))[1]["tool_calls"][0]


# contract-test: direct surface=rest_api assertions=self-host-cloud-key.routing.tool-turn-signatures
def test_an_unknown_signature_provider_sets_no_routing_state() -> None:
    call = dict(WIRE_CALL, extra_content={"google": {"thought_signature": SIGNATURE, "signature_provider": "vertex_ai_x"}})
    converted = wire.messages_from_wire(_history(call))[1]["tool_calls"][0]
    assert converted["thought_signature"] == SIGNATURE and "provider_transport_state" not in converted


# contract-test: direct surface=rest_api assertions=self-host-cloud-key.routing.tool-turn-signatures
@pytest.mark.asyncio
async def test_instance_keeps_the_signature_and_sends_it_back(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OPENMATES_DEPLOYMENT_MODE", "self_host")
    monkeypatch.setenv(cloud.INSTANCE_SEED_ENV, "test-install-seed")
    cloud.reset_instance_identity_cache_for_tests()
    monkeypatch.setattr(cloud, "_cache", lambda: _NoCache())
    sent = {}

    def handler(request: httpx.Request) -> httpx.Response:
        sent["body"] = json.loads(request.content)
        return httpx.Response(200, json={"id": "r1", "choices": [{"message": {"content": None, "tool_calls": [WIRE_CALL]}}]})

    client_module.set_transport_for_tests(httpx.MockTransport(handler))
    try:
        vault = type("V", (), {"get_secret": staticmethod(lambda *a, **k: _async("om-key"))})()
        history = _history({"id": "c0", "type": "function", "function": {"name": "t", "arguments": "{}"},
                            "thought_signature": SIGNATURE, "provider_transport_state": STATE})
        result = await client_module.invoke_openmates_chat_completions(
            "t", "google/gemini-3.8-flash", history, secrets_manager=vault)
    finally:
        client_module.set_transport_for_tests(None)
        cloud.reset_instance_identity_cache_for_tests()

    returned = result.tool_calls_made[0]
    assert returned.thought_signature == SIGNATURE and returned.provider_transport_state == STATE
    sent_call = sent["body"]["messages"][1]["tool_calls"][0]
    assert sent_call["extra_content"] == WIRE_CALL["extra_content"]
    assert "thought_signature" not in sent_call and "provider_transport_state" not in sent_call
    assert history[1]["tool_calls"][0]["thought_signature"] == SIGNATURE, "the stored history is not changed"


async def _async(value):
    return value


class _NoCache:
    async def get(self, key):
        return None

    async def set(self, key, value, ttl=None):
        return True

    async def delete(self, key):
        return False


# contract-test: direct surface=rest_api assertions=self-host-cloud-key.routing.tool-turn-signatures
def test_the_instance_does_not_strip_signatures_on_its_cloud_route(monkeypatch: pytest.MonkeyPatch) -> None:
    captured = {}

    async def cloud_route(**kwargs):
        captured["messages"] = kwargs["messages"]

        async def stream():
            yield "17 times 23 is 391."
        return stream()

    def provider(prefix):
        assert prefix == "openmates"
        return cloud_route

    monkeypatch.setattr(llm_utils, "_get_provider_client", provider)
    monkeypatch.setattr(llm_utils.config_manager, "get_model_pricing", lambda *a, **k: {
        "pricing": {"tokens": {"input": {"per_credit_unit": 1000}, "output": {"per_credit_unit": 100}}}})
    monkeypatch.setattr(llm_utils, "resolve_default_server_from_provider_config",
                        lambda model_id, _region="eu": ("openmates", "openmates/google/gemini-3-flash-preview"))
    monkeypatch.setattr(llm_utils, "resolve_fallback_servers_from_provider_config", lambda *a, **k: [])
    monkeypatch.setattr(llm_utils, "_transform_message_history_for_llm", lambda history: history)
    monkeypatch.setattr(llm_utils, "_is_reasoning_model", lambda _model_id: True)

    async def admit(server_model_id, current_limit, *, tariff_snapshot, region):
        return current_limit

    async def run():
        stream = llm_utils.call_main_llm_stream(
            task_id="tool-turn", model_id="google/gemini-3-flash-preview", system_prompt="system",
            message_history=_history({"id": "c1", "type": "function", "function": {"name": "math-calculate", "arguments": "{}"},
                                      "thought_signature": SIGNATURE, "provider_transport_state": STATE}),
            temperature=0.2, tools=[{"type": "function", "function": {"name": "math-calculate", "parameters": {"type": "object"}}}],
            tool_choice="auto", max_tokens=10, pre_dispatch_admission=admit)
        return [chunk async for chunk in stream]

    assert asyncio.run(run()) == ["17 times 23 is 391."]
    replayed = [m for m in captured["messages"] if m.get("tool_calls")]
    assert replayed and replayed[0]["tool_calls"][0]["thought_signature"] == SIGNATURE
