# contract-test-file: infrastructure
"""Hetzner EU models: direct-only routing and the client's wire behaviour."""
import asyncio
import json
from pathlib import Path

import httpx
import pytest
import yaml

from backend.apps.ai.llm_providers import hetzner_client
from backend.apps.ai.llm_providers.openai_shared import OpenAIUsageMetadata, ParsedOpenAIToolCall
from backend.apps.ai.llm_providers.types import StreamChunkType, UnifiedStreamChunk
from backend.apps.ai.utils.model_reasoning import resolve_reasoning_parameters

MODELS = {"zai-glm-5.3-hetzner": "zai-org/GLM-5.3", "zai-glm-5.3-flash-hetzner": "zai-org/GLM-5.3-Flash"}
TOOL = {"type": "function", "function": {"name": "web-search", "description": "Search",
                                         "parameters": {"type": "object", "properties": {}}}}


def catalog(model_id):
    provider = yaml.safe_load((Path(__file__).parents[1] / "providers/zai.yml").read_text())
    return next(model for model in provider["models"] if model["id"] == model_id)


@pytest.mark.parametrize("model_id,wire_id", MODELS.items())
def test_hetzner_is_the_only_route(model_id, wire_id):
    model = catalog(model_id)
    assert [(s["id"], s["model_id"], s["region"]) for s in model["servers"]] == [("hetzner", wire_id, "EU")]
    # An OpenRouter external id would add an implicit non-EU fallback.
    assert "openrouter" not in (model.get("external_ids") or {})
    assert model["allow_auto_select"] is False


@pytest.mark.parametrize("level,native", [("LOW", "low"), ("MEDIUM", "high"), ("HIGH", "high"), ("EXTRA_HIGH", "max")])
def test_reasoning_levels_use_documented_values(level, native):
    resolved = resolve_reasoning_parameters(catalog("zai-glm-5.3-hetzner"), "hetzner", level)
    assert resolved["reasoning_effort"] == native


def serve(monkeypatch, handler):
    original = httpx.AsyncClient
    monkeypatch.setattr(hetzner_client.httpx, "AsyncClient",
                        lambda **kw: original(**kw, transport=httpx.MockTransport(handler)))
    monkeypatch.setenv("SECRET__HETZNER__API_KEY", "test-only")


async def collect(**kwargs):
    stream = await hetzner_client.invoke_hetzner_chat_completions(
        "test", "zai-org/GLM-5.3-Flash", [{"role": "user", "content": "hello"}], stream=True, **kwargs)
    return [chunk async for chunk in stream]


def test_stream_yields_reasoning_text_tool_call_and_usage(monkeypatch):
    requests = []
    usage = {"prompt_tokens": 100, "completion_tokens": 7, "total_tokens": 107,
             "prompt_tokens_details": {"cached_tokens": 40}}
    deltas = [
        {"reasoning": "think"}, {"content": "Hi"},
        {"tool_calls": [{"index": 0, "id": "call-1", "function": {"name": "web-search", "arguments": '{"q":'}}]},
        {"tool_calls": [{"index": 0, "function": {"arguments": '"eu"}'}}]},
    ]

    def handle(request):
        requests.append(request)
        chunks = [{"id": "r1", "choices": [{"delta": delta}], "usage": usage} for delta in deltas]
        # The finish reason is "stop" on purpose: calls must come from the deltas.
        chunks.append({"id": "r1", "choices": [{"delta": {}, "finish_reason": "stop"}], "usage": usage})
        body = "".join(f"data: {json.dumps(chunk)}\n\n" for chunk in chunks) + "data: [DONE]\n\n"
        return httpx.Response(200, text=body)

    serve(monkeypatch, handle)
    chunks = asyncio.run(collect(tools=[TOOL], tool_choice="auto"))
    assert str(requests[0].url) == "https://inference.hetzner.com/v1/chat/completions"
    assert requests[0].headers["authorization"] == "Bearer test-only"
    assert json.loads(requests[0].content)["reasoning_effort"] == "high"
    assert isinstance(chunks[0], UnifiedStreamChunk) and chunks[0].type == StreamChunkType.THINKING
    assert chunks[1] == "Hi"
    assert isinstance(chunks[2], ParsedOpenAIToolCall)
    assert chunks[2].function_arguments_parsed == {"q": "eu"}
    assert isinstance(chunks[3], OpenAIUsageMetadata)
    assert (chunks[3].input_tokens, chunks[3].cache_read_input_tokens, chunks[3].inference_host) == (100, 40, "hetzner")


def test_spend_cap_is_reported_without_response_body(monkeypatch):
    serve(monkeypatch, lambda request: httpx.Response(429, text="echoed private text"))
    with pytest.raises(hetzner_client.HetznerError, match="HTTP 429") as caught:
        asyncio.run(collect())
    assert caught.value.status_code == 429
    assert "private" not in str(caught.value)


def test_unknown_effort_is_rejected_before_network():
    result = asyncio.run(hetzner_client.invoke_hetzner_chat_completions(
        "test", "zai-org/GLM-5.3", [], reasoning_effort="medium"))
    assert not result.success and "reasoning effort" in result.error_message
