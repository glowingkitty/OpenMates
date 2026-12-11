# backend/apps/ai/llm_providers/openmates_cloud_client.py
# Chat-completions client for the OpenMates cloud (self-hosted instance with an OpenMates API key).
#
# Route form: `openmates/<provider>/<model>` where `<provider>/<model>` is the logical catalog id.
# One call = one stateless model step through POST /v1/inference/chat/completions; the cloud
# executes no tools and keeps no chat. Errors surface as the admin-facing text of
# OpenMatesCloudError.user_message.

from __future__ import annotations

import json
import logging
from typing import Any, AsyncIterator, Dict, List, Optional, Union

import httpx
from pydantic import Field

from backend.shared.providers.openmates_cloud.client import (
    CHAT_COMPLETIONS_PATH,
    OpenMatesCloudError,
    OpenMatesCloudSettings,
    classify_error,
    cloud_enabled,
    load_cloud_settings,
    record_cloud_result,
)
from backend.shared.python_utils import gemini_signature_wire

from .openai_shared import (
    OpenAIUsageMetadata,
    ParsedOpenAIToolCall,
    RawOpenAIChatCompletionResponse,
    UnifiedOpenAIResponse,
    _map_tools_to_openai_format,
    calculate_token_breakdown,
    openai_usage_details,
)

logger = logging.getLogger(__name__)

SERVER_ID = "openmates"
DEFAULT_TIMEOUT = httpx.Timeout(180.0, connect=10.0)

# Tests inject an httpx transport here (httpx.MockTransport).
_transport_for_tests: Optional[httpx.AsyncBaseTransport] = None


def set_transport_for_tests(transport: Optional[httpx.AsyncBaseTransport]) -> None:
    global _transport_for_tests
    _transport_for_tests = transport


def _new_client() -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=DEFAULT_TIMEOUT, transport=_transport_for_tests)


class ParsedCloudToolCall(ParsedOpenAIToolCall):
    """A cloud tool call; a Gemini answer also carries its thought signature for the next turn."""

    thought_signature: Optional[str] = None
    # Same shape as the Google client's state, so MainProcessor keeps it in the tool history.
    provider_transport_state: Optional[Any] = Field(default=None, repr=False, exclude=True)


def _parse_tool_call(raw: Dict[str, Any]) -> ParsedCloudToolCall:
    function = raw.get("function") or {}
    arguments_raw = str(function.get("arguments") or "")
    parsed: Dict[str, Any] = {}
    parsing_error: Optional[str] = None
    if arguments_raw:
        try:
            loaded = json.loads(arguments_raw)
            parsed = loaded if isinstance(loaded, dict) else {}
            if not isinstance(loaded, dict):
                parsing_error = "Tool arguments are not a JSON object"
        except ValueError as exc:
            parsing_error = f"Failed to parse tool args: {exc}"
    return ParsedCloudToolCall(
        **gemini_signature_wire.internal_fields(raw),
        tool_call_id=str(raw.get("id") or ""),
        function_name=str(function.get("name") or ""),
        function_arguments_raw=arguments_raw,
        function_arguments_parsed=parsed,
        parsing_error=parsing_error,
    )


def _usage(usage: Any, token_breakdown: Dict[str, Any], request_id: Optional[str]) -> OpenAIUsageMetadata:
    usage = usage if isinstance(usage, dict) else {}
    prompt = int(usage.get("prompt_tokens") or 0)
    completion = int(usage.get("completion_tokens") or 0)
    return OpenAIUsageMetadata(
        **openai_usage_details(usage, inference_host=SERVER_ID, provider_request_id=request_id),
        input_tokens=prompt,
        output_tokens=completion,
        total_tokens=int(usage.get("total_tokens") or prompt + completion),
        user_input_tokens=token_breakdown.get("user_input_tokens"),
        system_prompt_tokens=token_breakdown.get("system_prompt_tokens"),
    )


def _error_text(exc: Union[OpenMatesCloudError, httpx.HTTPError]) -> str:
    if isinstance(exc, OpenMatesCloudError):
        return exc.user_message
    return f"The OpenMates cloud could not be reached ({type(exc).__name__})."


def _payload(model_id: str, messages: List[Dict[str, Any]], tools: Any, tool_choice: Any,
             stream: bool, temperature: float, max_tokens: Optional[int]) -> Dict[str, Any]:
    payload: Dict[str, Any] = {"model": model_id, "messages": gemini_signature_wire.messages_to_wire(messages),
                               "temperature": temperature, "stream": stream}
    if max_tokens is not None:
        payload["max_tokens"] = max_tokens
    mapped = _map_tools_to_openai_format(tools) if tools else None
    if mapped:
        payload["tools"] = mapped
        if tool_choice:
            payload["tool_choice"] = tool_choice
    return payload


async def _resolve_settings(secrets_manager: Any) -> OpenMatesCloudSettings:
    if not cloud_enabled():
        raise OpenMatesCloudError("unavailable", None, "The official cloud does not route through itself")
    settings = await load_cloud_settings(secrets_manager)
    if settings is None:
        raise OpenMatesCloudError("invalid_key", None, "No OpenMates API key is configured")
    return settings


async def _stream(settings: OpenMatesCloudSettings, payload: Dict[str, Any], task_id: str,
                  token_breakdown: Dict[str, Any]) -> AsyncIterator[Union[str, ParsedOpenAIToolCall, OpenAIUsageMetadata]]:
    request_id: Optional[str] = None
    usage_seen = False
    try:
        async with _new_client() as client:
            async with client.stream("POST", settings.url(CHAT_COMPLETIONS_PATH),
                                     headers=settings.headers(), json=payload) as response:
                if response.status_code >= 400:
                    raise classify_error(response.status_code, await response.aread())
                async for line in response.aiter_lines():
                    if not line.startswith("data:"):
                        continue
                    data = line[5:].strip()
                    if data == "[DONE]":
                        break
                    try:
                        chunk = json.loads(data)
                    except ValueError:
                        logger.warning("[%s] OpenMates cloud sent an unparsable stream chunk", task_id)
                        continue
                    request_id = chunk.get("id") or request_id
                    for choice in chunk.get("choices") or []:
                        delta = choice.get("delta") or {}
                        if delta.get("content"):
                            yield str(delta["content"])
                        for tool_call in delta.get("tool_calls") or []:
                            yield _parse_tool_call(tool_call)
                    if chunk.get("usage"):
                        usage_seen = True
                        yield _usage(chunk["usage"], token_breakdown, request_id)
    except (OpenMatesCloudError, httpx.HTTPError) as exc:
        logger.error("[%s] OpenMates cloud streaming error: %s kind=%s", task_id, type(exc).__name__,
                     getattr(exc, "kind", None))
        if isinstance(exc, OpenMatesCloudError):
            await record_cloud_result(exc)
        yield f"[ERROR: {_error_text(exc)}]"
        return
    await record_cloud_result(None)
    if not usage_seen:
        yield _usage({}, token_breakdown, request_id)


async def invoke_openmates_chat_completions(
    task_id: str,
    model_id: str,
    messages: List[Dict[str, Any]],
    secrets_manager: Any = None,
    tools: Optional[List[Dict[str, Any]]] = None,
    tool_choice: Optional[str] = None,
    stream: bool = False,
    temperature: float = 0.7,
    max_tokens: Optional[int] = None,
    **kwargs: Any,
) -> Union[UnifiedOpenAIResponse, AsyncIterator[Union[str, ParsedOpenAIToolCall, OpenAIUsageMetadata]]]:
    """One model step through the OpenMates cloud; `model_id` is the logical `provider/model`."""
    del kwargs  # provider-specific knobs of other hosts (cache keys, reasoning) do not apply
    log_prefix = f"[{task_id}] OpenMatesCloudClient:"
    token_breakdown = calculate_token_breakdown(messages, model_id, tools=_map_tools_to_openai_format(tools) if tools else None)
    payload = _payload(model_id, messages, tools, tool_choice, stream, temperature, max_tokens)
    try:
        settings = await _resolve_settings(secrets_manager)
    except OpenMatesCloudError as exc:
        await record_cloud_result(exc)
        # Python clears `exc` when the except block ends; the stream generator runs later.
        user_message = exc.user_message
        if stream:
            async def _failed() -> AsyncIterator[Union[str, ParsedOpenAIToolCall, OpenAIUsageMetadata]]:
                yield f"[ERROR: {user_message}]"
            return _failed()
        return UnifiedOpenAIResponse(task_id=task_id, model_id=model_id, success=False,
                                     error_message=user_message)
    tool_count = len(payload.get("tools") or [])
    logger.info("%s model=%s stream=%s tool_count=%d", log_prefix, model_id, stream, tool_count)
    if stream:
        return _stream(settings, payload, task_id, token_breakdown)
    try:
        async with _new_client() as client:
            response = await client.post(settings.url(CHAT_COMPLETIONS_PATH),
                                         headers=settings.headers(), json=payload)
        if response.status_code >= 400:
            raise classify_error(response.status_code, response.content)
        body = response.json()
    except (OpenMatesCloudError, httpx.HTTPError, ValueError) as exc:
        # Log only the error class and cloud kind; exception text may echo request details.
        logger.error("%s request failed: %s kind=%s", log_prefix, type(exc).__name__,
                     getattr(exc, "kind", None))
        if isinstance(exc, OpenMatesCloudError):
            await record_cloud_result(exc)
        message = _error_text(exc) if isinstance(exc, (OpenMatesCloudError, httpx.HTTPError)) \
            else "The OpenMates cloud returned an unreadable answer."
        return UnifiedOpenAIResponse(task_id=task_id, model_id=model_id, success=False, error_message=message)
    await record_cloud_result(None)
    choices = body.get("choices") or []
    message_obj = (choices[0].get("message") if choices else None) or {}
    content = message_obj.get("content")
    tool_calls = [_parse_tool_call(raw) for raw in message_obj.get("tool_calls") or []] or None
    usage = _usage(body.get("usage"), token_breakdown, body.get("id"))
    return UnifiedOpenAIResponse(
        task_id=task_id, model_id=model_id, success=True,
        direct_message_content=content, tool_calls_made=tool_calls,
        raw_response=RawOpenAIChatCompletionResponse(text=content, usage_metadata=usage),
        usage=usage,
    )
