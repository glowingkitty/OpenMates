"""
Local OpenAI-compatible LLM provider adapters.

Supports self-hosted Ollama, llama.cpp (llama-server), vLLM, LM Studio and custom
OpenAI-compatible servers configured through provider overlay YAML files. The model creator remains the
normal provider namespace (for example alibaba/qwen3-8b-local), while the
server entry routes the request to a local runtime such as ollama or lm_studio.
"""

from typing import Any, AsyncIterator, Dict, List, Optional, Union
import logging

from backend.core.api.app.utils.config_manager import config_manager
from backend.core.api.app.utils.secrets_manager import SecretsManager

from .openai_shared import (
    openai_usage_details, merge_openai_usage,
    OpenAIUsageMetadata,
    ParsedOpenAIToolCall,
    RawOpenAIChatCompletionResponse,
    UnifiedOpenAIResponse,
    _map_tools_to_openai_format,
    calculate_token_breakdown,
)

try:
    from openai import AsyncOpenAI  # type: ignore
except Exception:  # pragma: no cover
    AsyncOpenAI = None  # type: ignore


logger = logging.getLogger(__name__)

LOCAL_SERVER_DEFAULTS = {
    "ollama": {
        "name": "Ollama",
        "base_url": "http://host.docker.internal:11434/v1",
        "api_key": "ollama",
    },
    "lm_studio": {
        "name": "LM Studio",
        "base_url": "http://host.docker.internal:1234/v1",
        "api_key": "lm-studio",
    },
    "llama_cpp": {
        "name": "llama.cpp server",
        "base_url": "http://host.docker.internal:8080/v1",
        "api_key": "llama-cpp",
    },
    "vllm": {
        "name": "vLLM",
        "base_url": "http://host.docker.internal:8100/v1",
        "api_key": "vllm",
    },
    "custom_openai_compatible": {
        "name": "Custom OpenAI-compatible API",
        "base_url": "",
        "api_key": "local",
    },
}


# Slow CPU inference can take minutes before the first token; callers may raise or
# lower this per server with `timeout_seconds` in the local model overlay.
DEFAULT_LOCAL_TIMEOUT_SECONDS = 600.0


def _friendly_error(exc: Exception, server_name: str, base_url: str) -> str:
    """Explain unreachable endpoints and missing capabilities in user-readable terms."""
    if AsyncOpenAI is not None:
        import openai  # type: ignore

        if isinstance(exc, openai.APIConnectionError):
            return (
                f"Cannot reach {server_name} at {base_url}. Check that the server is running, "
                "listens on an address reachable from the Docker containers (not only 127.0.0.1), "
                "and that the base URL is correct. From Docker use host.docker.internal for the host machine."
            )
        if isinstance(exc, openai.AuthenticationError):
            return f"{server_name} rejected the API key. Set the matching api_key for this local model."
        if isinstance(exc, openai.NotFoundError):
            return f"{server_name} does not know this model id (404). List valid ids at {base_url}/models."
        if isinstance(exc, openai.BadRequestError):
            return (
                f"{server_name} rejected the request: {exc}. If it mentions tools, images or a chat template, "
                "the model or server does not support that capability."
            )
    return str(exc)


def _find_server_config(server_id: str, model_id: str) -> Dict[str, Any]:
    """Find the local server config for a server/model pair."""
    for provider_config in config_manager.get_provider_configs().values():
        for model in provider_config.get("models", []):
            if not isinstance(model, dict):
                continue
            for server in model.get("servers", []):
                if not isinstance(server, dict):
                    continue
                if server.get("id") == server_id and server.get("model_id") == model_id:
                    return server
    return {}


def _resolve_server_settings(server_id: str, model_id: str) -> Dict[str, Any]:
    defaults = LOCAL_SERVER_DEFAULTS.get(server_id, {})
    server = _find_server_config(server_id, model_id)
    base_url = str(server.get("base_url") or defaults.get("base_url") or "").rstrip("/")
    if not base_url:
        raise ValueError(f"Local server '{server_id}' for model '{model_id}' has no base_url configured.")

    api_key = server.get("api_key") or defaults.get("api_key") or "local"
    timeout_seconds = DEFAULT_LOCAL_TIMEOUT_SECONDS
    raw_timeout = server.get("timeout_seconds")
    if isinstance(raw_timeout, (int, float)) and not isinstance(raw_timeout, bool) and raw_timeout > 0:
        timeout_seconds = float(raw_timeout)
    return {
        "base_url": base_url,
        "api_key": str(api_key),
        "timeout_seconds": timeout_seconds,
        "supports_tools": bool(server.get("supports_tools", False)),
        "server_name": server.get("name") or defaults.get("name") or server_id,
    }


def _parse_tool_calls_from_choice(choice: Any) -> Optional[List[ParsedOpenAIToolCall]]:
    message = getattr(choice, "message", None)
    tool_calls = getattr(message, "tool_calls", None) if message is not None else None
    if not tool_calls:
        return None

    parsed: List[ParsedOpenAIToolCall] = []
    for tc in tool_calls:
        function = getattr(tc, "function", None)
        function_name = getattr(function, "name", "") if function is not None else ""
        arguments_raw = getattr(function, "arguments", "") if function is not None else ""
        arguments_parsed: Dict[str, Any] = {}
        parsing_error: Optional[str] = None
        if isinstance(arguments_raw, str) and arguments_raw:
            try:
                import json

                arguments_parsed = json.loads(arguments_raw)
            except Exception as exc:
                parsing_error = f"Failed to parse tool args as JSON: {exc}"

        parsed.append(
            ParsedOpenAIToolCall(
                tool_call_id=str(getattr(tc, "id", "")),
                function_name=function_name,
                function_arguments_raw=str(arguments_raw or ""),
                function_arguments_parsed=arguments_parsed,
                parsing_error=parsing_error,
            )
        )
    return parsed or None


def _estimate_output_tokens(text: str, model_id: str) -> int:
    if not text:
        return 0
    try:
        import tiktoken  # type: ignore

        try:
            encoding = tiktoken.encoding_for_model(model_id)
        except Exception:
            encoding = tiktoken.get_encoding("o200k_base")
        return len(encoding.encode(text))
    except Exception:
        return max(1, len(text) // 4)


async def _invoke_local_openai_compatible_chat_completions(
    *,
    server_id: str,
    task_id: str,
    model_id: str,
    messages: List[Dict[str, Any]],
    secrets_manager: Optional[SecretsManager] = None,
    temperature: float = 0.7,
    max_tokens: Optional[int] = None,
    tools: Optional[List[Dict[str, Any]]] = None,
    tool_choice: Optional[str] = None,
    stream: bool = False,
) -> Union[UnifiedOpenAIResponse, AsyncIterator[Union[str, ParsedOpenAIToolCall, OpenAIUsageMetadata]]]:
    del secrets_manager
    if AsyncOpenAI is None:
        error_msg = "OpenAI SDK missing; install 'openai'."
        if stream:
            raise ValueError(error_msg)
        return UnifiedOpenAIResponse(task_id=task_id, model_id=model_id, success=False, error_message=error_msg)

    settings = _resolve_server_settings(server_id, model_id)
    client = AsyncOpenAI(
        api_key=settings["api_key"],
        base_url=settings["base_url"],
        timeout=settings["timeout_seconds"],
        max_retries=0,
    )
    if tools and not settings["supports_tools"]:
        logger.warning(
            "[%s] %s model %s is not marked supports_tools; sending the request without tools.",
            task_id, settings["server_name"], model_id,
        )
    mapped_tools = _map_tools_to_openai_format(tools) if tools and settings["supports_tools"] else None
    token_breakdown = calculate_token_breakdown(messages, model_id, tools=mapped_tools)

    payload: Dict[str, Any] = {
        "model": model_id,
        "messages": messages,
        "temperature": temperature,
    }
    if max_tokens is not None:
        payload["max_tokens"] = max_tokens
    if mapped_tools:
        payload["tools"] = mapped_tools
        if tool_choice:
            payload["tool_choice"] = tool_choice

    logger.info(
        "[%s] Local OpenAI-compatible client: server=%s base_url=%s model=%s stream=%s tools=%s",
        task_id,
        server_id,
        settings["base_url"],
        model_id,
        stream,
        bool(mapped_tools),
    )

    async def _iterate_stream() -> AsyncIterator[Union[str, ParsedOpenAIToolCall, OpenAIUsageMetadata]]:
        reported_usage: Dict[str, Any] = {}
        provider_request_id = None
        collected_text: List[str] = []
        tool_calls_buffer: Dict[str, Dict[str, Any]] = {}
        usage_tokens = {"input": 0, "output": 0, "total": 0}
        try:
            stream_resp = await client.chat.completions.create(**payload, stream=True, stream_options={"include_usage": True})  # type: ignore[arg-type]
            async for chunk in stream_resp:  # type: ignore[union-attr]
                provider_request_id = getattr(chunk, "id", None) or provider_request_id
                merge_openai_usage(reported_usage, getattr(chunk, "usage", None))
                usage_tokens.update({
                    "input": reported_usage.get("prompt_tokens", usage_tokens["input"]),
                    "output": reported_usage.get("completion_tokens", usage_tokens["output"]),
                    "total": reported_usage.get("total_tokens", usage_tokens["total"]),
                })
                choices = getattr(chunk, "choices", None) or []
                if not choices:
                    continue

                choice = choices[0]
                delta = getattr(choice, "delta", None)
                if delta is not None and getattr(delta, "content", None):
                    text_piece = str(delta.content)
                    collected_text.append(text_piece)
                    yield text_piece

                if delta is not None and getattr(delta, "tool_calls", None):
                    for tc_delta in delta.tool_calls:
                        # vLLM and llama.cpp send the id only in the first delta of a call;
                        # later argument deltas carry just the index, so key by index.
                        tc_id = str(getattr(tc_delta, "index", None) if getattr(tc_delta, "index", None) is not None else getattr(tc_delta, "id", "0"))
                        if tc_id not in tool_calls_buffer:
                            tool_calls_buffer[tc_id] = {"id": getattr(tc_delta, "id", None) or tc_id, "function": {"name": "", "arguments": ""}}
                        elif getattr(tc_delta, "id", None):
                            tool_calls_buffer[tc_id]["id"] = tc_delta.id
                        function_obj = getattr(tc_delta, "function", None)
                        if function_obj is not None:
                            fn_name = getattr(function_obj, "name", None)
                            if fn_name:
                                tool_calls_buffer[tc_id]["function"]["name"] = fn_name
                            fn_args_part = getattr(function_obj, "arguments", None)
                            if fn_args_part:
                                current = tool_calls_buffer[tc_id]["function"].get("arguments", "")
                                tool_calls_buffer[tc_id]["function"]["arguments"] = current + str(fn_args_part)

                if getattr(choice, "finish_reason", None) == "tool_calls":
                    for finished_id, finished_tc in list(tool_calls_buffer.items()):
                        args_raw = finished_tc["function"].get("arguments", "")
                        parsed_args: Dict[str, Any] = {}
                        parsing_error: Optional[str] = None
                        try:
                            import json

                            parsed_args = json.loads(args_raw) if args_raw else {}
                        except Exception as exc:
                            parsing_error = f"Failed to parse tool args: {exc}"
                        yield ParsedOpenAIToolCall(
                            tool_call_id=str(finished_tc["id"]),
                            function_name=finished_tc["function"].get("name", ""),
                            function_arguments_raw=str(args_raw or ""),
                            function_arguments_parsed=parsed_args,
                            parsing_error=parsing_error,
                        )
                    tool_calls_buffer.clear()

                usage_obj = getattr(chunk, "usage", None)
                if usage_obj is not None:
                    usage_tokens["input"] = int(getattr(usage_obj, "prompt_tokens", 0) or 0)
                    usage_tokens["output"] = int(getattr(usage_obj, "completion_tokens", 0) or 0)
                    usage_tokens["total"] = int(getattr(usage_obj, "total_tokens", 0) or 0)

            if not reported_usage:
                output_tokens = _estimate_output_tokens("".join(collected_text), model_id)
                input_tokens = int(token_breakdown.get("user_input_tokens", 0) or 0) + int(
                    token_breakdown.get("system_prompt_tokens", 0) or 0
                )
                usage_tokens.update({"input": input_tokens, "output": output_tokens, "total": input_tokens + output_tokens})

            yield OpenAIUsageMetadata(
                **openai_usage_details(reported_usage, inference_host=server_id, provider_request_id=provider_request_id),
                input_tokens=usage_tokens["input"],
                output_tokens=usage_tokens["output"],
                total_tokens=usage_tokens["total"],
                user_input_tokens=token_breakdown.get("user_input_tokens"),
                system_prompt_tokens=token_breakdown.get("system_prompt_tokens"),
            )
        except Exception as exc:
            logger.error("[%s] Local OpenAI-compatible streaming error: %s", task_id, exc, exc_info=True)
            yield f"[ERROR: {_friendly_error(exc, settings['server_name'], settings['base_url'])}]"

    if stream:
        return _iterate_stream()

    try:
        response = await client.chat.completions.create(**payload)  # type: ignore[arg-type]
        choices = getattr(response, "choices", None) or []
        choice = choices[0] if choices else None
        message = getattr(choice, "message", None) if choice is not None else None
        content = getattr(message, "content", None) if message is not None else None
        usage_obj = getattr(response, "usage", None)
        output_tokens = int(getattr(usage_obj, "completion_tokens", 0) or 0) if usage_obj is not None else _estimate_output_tokens(str(content or ""), model_id)
        input_tokens = int(getattr(usage_obj, "prompt_tokens", 0) or 0) if usage_obj is not None else int(token_breakdown.get("user_input_tokens", 0) or 0) + int(token_breakdown.get("system_prompt_tokens", 0) or 0)
        usage = OpenAIUsageMetadata(
            **openai_usage_details(usage_obj, inference_host=server_id, provider_request_id=getattr(response, "id", None)),
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            total_tokens=int(getattr(usage_obj, "total_tokens", input_tokens + output_tokens) or input_tokens + output_tokens) if usage_obj is not None else input_tokens + output_tokens,
            user_input_tokens=token_breakdown.get("user_input_tokens"),
            system_prompt_tokens=token_breakdown.get("system_prompt_tokens"),
        )
        return UnifiedOpenAIResponse(
            task_id=task_id,
            model_id=model_id,
            success=True,
            direct_message_content=content,
            tool_calls_made=_parse_tool_calls_from_choice(choice) if choice is not None else None,
            raw_response=RawOpenAIChatCompletionResponse(text=content, usage_metadata=usage),
            usage=usage,
        )
    except Exception as exc:
        logger.error("[%s] Local OpenAI-compatible API error: %s", task_id, exc, exc_info=True)
        return UnifiedOpenAIResponse(task_id=task_id, model_id=model_id, success=False, error_message=_friendly_error(exc, settings["server_name"], settings["base_url"]))


async def invoke_ollama_chat_completions(**kwargs: Any) -> Union[UnifiedOpenAIResponse, AsyncIterator[Union[str, ParsedOpenAIToolCall, OpenAIUsageMetadata]]]:
    return await _invoke_local_openai_compatible_chat_completions(server_id="ollama", **kwargs)


async def invoke_lm_studio_chat_completions(**kwargs: Any) -> Union[UnifiedOpenAIResponse, AsyncIterator[Union[str, ParsedOpenAIToolCall, OpenAIUsageMetadata]]]:
    return await _invoke_local_openai_compatible_chat_completions(server_id="lm_studio", **kwargs)


async def invoke_custom_openai_compatible_chat_completions(**kwargs: Any) -> Union[UnifiedOpenAIResponse, AsyncIterator[Union[str, ParsedOpenAIToolCall, OpenAIUsageMetadata]]]:
    return await _invoke_local_openai_compatible_chat_completions(server_id="custom_openai_compatible", **kwargs)


async def invoke_llama_cpp_chat_completions(**kwargs: Any) -> Union[UnifiedOpenAIResponse, AsyncIterator[Union[str, ParsedOpenAIToolCall, OpenAIUsageMetadata]]]:
    return await _invoke_local_openai_compatible_chat_completions(server_id="llama_cpp", **kwargs)


async def invoke_vllm_chat_completions(**kwargs: Any) -> Union[UnifiedOpenAIResponse, AsyncIterator[Union[str, ParsedOpenAIToolCall, OpenAIUsageMetadata]]]:
    return await _invoke_local_openai_compatible_chat_completions(server_id="vllm", **kwargs)
