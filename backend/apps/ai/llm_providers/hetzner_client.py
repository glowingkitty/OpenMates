"""Hetzner Inference API chat completions (EU-hosted, OpenAI-compatible).

Direct HTTPS calls only: models served here have no OpenRouter or other host
fallback, so a user who picks them keeps inference on Hetzner. Reasoning text
arrives in ``reasoning`` (not ``reasoning_content``) and usage is present on
every stream chunk. Docs: https://docs.hetzner.com/ai/inference-api/
"""

import json
import logging
import os
from typing import Any, AsyncIterator, Dict, List, Optional

import httpx

from backend.core.api.app.utils.secrets_manager import SecretsManager

from .openai_shared import (
    OpenAIUsageMetadata,
    ParsedOpenAIToolCall,
    RawOpenAIChatCompletionResponse,
    UnifiedOpenAIResponse,
    _map_tools_to_openai_format,
    calculate_token_breakdown,
    merge_openai_usage,
    openai_usage_details,
)
from .types import StreamChunkType, UnifiedStreamChunk

logger = logging.getLogger(__name__)

HETZNER_API_URL = "https://inference.hetzner.com/v1/chat/completions"
HETZNER_SECRET_PATH = "kv/data/providers/hetzner"
HETZNER_SECRET_KEY = "api_key"
HETZNER_ENV_KEY = "SECRET__HETZNER__API_KEY"
# The API silently treats unknown levels as "max", so reject them here.
REASONING_EFFORTS = {"low", "high", "max"}
DEFAULT_REASONING_EFFORT = "high"
# Hetzner ends any request after 300 seconds, streaming included.
REQUEST_TIMEOUT_SECONDS = 300.0


class HetznerError(ValueError):
    """A Hetzner request failed; ``status_code`` is set for HTTP errors."""

    def __init__(self, message: str, status_code: Optional[int] = None):
        super().__init__(message)
        self.status_code = status_code


async def _api_key(secrets_manager: Optional[SecretsManager]) -> str:
    key = None
    if secrets_manager is not None:
        key = await secrets_manager.get_secret(secret_path=HETZNER_SECRET_PATH, secret_key=HETZNER_SECRET_KEY)
    key = (key or os.getenv(HETZNER_ENV_KEY) or "").strip()
    if not key or key == "IMPORTED_TO_VAULT":
        raise HetznerError("Hetzner API key is not configured")
    return key


async def resolve_api_key(secrets_manager: Optional[SecretsManager]) -> str:
    """The configured Hetzner inference key; raises ``HetznerError`` when absent."""
    return await _api_key(secrets_manager)


def _http_error(status_code: int) -> HetznerError:
    # Error bodies may be plain text and may echo request content: report the status only.
    detail = " (rate limit or monthly token spend cap reached)" if status_code == 429 else ""
    return HetznerError(f"Hetzner API HTTP {status_code}{detail}", status_code)


def _tool_call(call: Dict[str, Any]) -> ParsedOpenAIToolCall:
    function = call.get("function") or {}
    raw = function.get("arguments") or "{}"
    error = None
    try:
        arguments = json.loads(raw)
        if not isinstance(arguments, dict):
            raise ValueError("not a JSON object")
    except ValueError as exc:
        arguments, error = {}, f"Failed to parse function arguments: {exc}"
    return ParsedOpenAIToolCall(
        tool_call_id=call.get("id") or "", function_name=function.get("name") or "",
        function_arguments_raw=raw, function_arguments_parsed=arguments, parsing_error=error,
    )


def _usage(reported: Dict[str, Any], request_id: Optional[str], payload: Dict[str, Any]) -> OpenAIUsageMetadata:
    breakdown = calculate_token_breakdown(payload["messages"], payload["model"], tools=payload.get("tools"))
    return OpenAIUsageMetadata(
        **openai_usage_details(reported, inference_host="hetzner", provider_request_id=request_id),
        input_tokens=reported.get("prompt_tokens", 0),
        output_tokens=reported.get("completion_tokens", 0),
        total_tokens=reported.get("total_tokens", 0),
        user_input_tokens=breakdown.get("user_input_tokens"),
        system_prompt_tokens=breakdown.get("system_prompt_tokens"),
    )


async def _stream(payload: Dict[str, Any], headers: Dict[str, str]) -> AsyncIterator[Any]:
    reported: Dict[str, Any] = {}
    request_id: Optional[str] = None
    calls: Dict[int, Dict[str, Any]] = {}
    finish_reason: Optional[str] = None
    try:
        async with httpx.AsyncClient(timeout=REQUEST_TIMEOUT_SECONDS) as client:
            async with client.stream("POST", HETZNER_API_URL, json=payload, headers=headers) as response:
                if response.status_code >= 400:
                    raise _http_error(response.status_code)
                async for line in response.aiter_lines():
                    if not line.startswith("data:"):
                        continue
                    data = line[5:].strip()
                    if data == "[DONE]":
                        break
                    chunk = json.loads(data)
                    if chunk.get("error"):
                        raise HetznerError("Hetzner API reported an error inside the stream")
                    request_id = chunk.get("id") or request_id
                    merge_openai_usage(reported, chunk.get("usage"))
                    for choice in chunk.get("choices") or []:
                        delta = choice.get("delta") or {}
                        if delta.get("reasoning"):
                            yield UnifiedStreamChunk(type=StreamChunkType.THINKING, content=delta["reasoning"])
                        if delta.get("content"):
                            yield delta["content"]
                        for fragment in delta.get("tool_calls") or []:
                            call = calls.setdefault(
                                fragment.get("index", 0), {"id": "", "function": {"name": "", "arguments": ""}},
                            )
                            call["id"] = fragment.get("id") or call["id"]
                            function = fragment.get("function") or {}
                            call["function"]["name"] = function.get("name") or call["function"]["name"]
                            call["function"]["arguments"] += function.get("arguments") or ""
                        finish_reason = choice.get("finish_reason") or finish_reason
    except httpx.HTTPError as exc:
        raise HetznerError(f"Hetzner connection error ({type(exc).__name__})") from exc
    if finish_reason is None:
        raise HetznerError("Hetzner stream ended without a finish reason")
    if calls and finish_reason == "length":
        raise HetznerError("Hetzner tool call exceeded its output limit")
    # Tool calls are detected from the deltas; the finish reason is not reliable for this.
    for index in sorted(calls):
        yield _tool_call(calls[index])
    if reported:
        yield _usage(reported, request_id, payload)


async def invoke_hetzner_chat_completions(
    task_id: str,
    model_id: str,
    messages: List[Dict[str, Any]],
    secrets_manager: Optional[SecretsManager] = None,
    temperature: float = 0.7,
    max_tokens: Optional[int] = None,
    tools: Optional[List[Dict[str, Any]]] = None,
    tool_choice: Any = None,
    stream: bool = False,
    reasoning_effort: Optional[str] = None,
) -> Any:
    """Call a Hetzner-hosted model; same contract as the other provider clients."""
    effort = reasoning_effort or DEFAULT_REASONING_EFFORT
    try:
        if effort not in REASONING_EFFORTS:
            raise HetznerError(f"Invalid Hetzner reasoning effort: {effort!r}")
        headers = {"Authorization": f"Bearer {await _api_key(secrets_manager)}", "User-Agent": "OpenMates/1.0"}
        payload: Dict[str, Any] = {
            "model": model_id, "messages": messages, "temperature": temperature,
            "reasoning_effort": effort, "stream": stream,
        }
        if max_tokens is not None:
            payload["max_tokens"] = max_tokens
        if tools:
            payload["tools"] = _map_tools_to_openai_format(tools)
            if tool_choice:
                payload["tool_choice"] = tool_choice
        logger.info("[%s] Calling Hetzner model %s", task_id, model_id)
        if stream:
            return _stream(payload, headers)

        async with httpx.AsyncClient(timeout=REQUEST_TIMEOUT_SECONDS) as client:
            response = await client.post(HETZNER_API_URL, json=payload, headers=headers)
        if response.status_code >= 400:
            raise _http_error(response.status_code)
        body = response.json()
        if not body.get("choices"):
            raise HetznerError("Hetzner returned no completion choice")
        message = body["choices"][0].get("message") or {}
        calls = message.get("tool_calls") or []
        usage = _usage(body.get("usage") or {}, body.get("id"), payload)
        return UnifiedOpenAIResponse(
            task_id=task_id, model_id=model_id, success=True,
            direct_message_content=message.get("content"),
            tool_calls_made=[_tool_call(call) for call in calls] or None, usage=usage,
            raw_response=RawOpenAIChatCompletionResponse(
                text=message.get("content"), tool_calls=calls or None, usage_metadata=usage,
            ),
        )
    except (HetznerError, httpx.HTTPError, json.JSONDecodeError) as exc:
        error = str(exc) if isinstance(exc, HetznerError) else f"Hetzner request failed ({type(exc).__name__})"
        logger.error("[%s] %s", task_id, error)
        if stream:
            raise HetznerError(error, getattr(exc, "status_code", None)) from exc
        return UnifiedOpenAIResponse(task_id=task_id, model_id=model_id, success=False, error_message=error)
