# backend/apps/ai/utils/llm_utils.py
# Utilities for interacting with Language Models (LLMs).
# ruff: noqa: E402

import logging
import math
from typing import Awaitable, Callable, Dict, Any, List, Optional, AsyncIterator, Union
import copy
from pydantic import BaseModel
import json
import os
import importlib
import inspect
import asyncio
import re
import uuid
from pathlib import Path
from dotenv import load_dotenv

load_dotenv()

# Import response types (these are shared types, not provider-specific)
from backend.apps.ai.processing.chat_orchestration_hooks import orchestration_event_text
from backend.apps.ai.llm_providers.mistral_client import (
    MISTRAL_THINKING_STATE_KEY,
    UnifiedMistralResponse as UnifiedMistralResponse,
)
from backend.apps.ai.llm_providers.google_client import (
    GOOGLE_THOUGHT_SIGNATURE_PROVIDER_STATE_KEY,
    UnifiedGoogleResponse,
    ParsedGoogleToolCall as ParsedGoogleToolCall,
)
from backend.apps.ai.llm_providers.anthropic_client import UnifiedAnthropicResponse
from backend.apps.ai.llm_providers.bedrock_shared import UnifiedBedrockResponse  # noqa: F401
from backend.apps.ai.llm_providers.openai_shared import (
    UnifiedOpenAIResponse,
    _sanitize_schema_for_llm_providers,
)
from backend.apps.ai.processing.model_routing import DEFAULT_TIER_MODEL_PROFILES, LOW_FALLBACK_MODEL, MERCURY_MODEL
from backend.apps.ai.utils.model_reasoning import normalize_reasoning_level, resolve_reasoning_parameters
from backend.apps.ai.llm_providers.native_cache_context import (
    NativeCacheProviderOutput,
    NativeCacheSchemaChanged,
    reject_openai_schema_changes,
    validate_native_cache_context,
)
from backend.apps.ai.utils.timeout_utils import (
    stream_with_first_chunk_timeout,
    PREPROCESSING_TIMEOUT_SECONDS,
    PREPROCESSING_TOTAL_TIMEOUT_SECONDS,
    get_first_chunk_timeout_seconds,
    SOLE_ROUTE_FIRST_CHUNK_TIMEOUT_SECONDS,
    get_inter_chunk_timeout_seconds,
)
from backend.apps.ai.utils.preprocessing_history import (
    STANDARDIZED_USER_ERROR_MESSAGE,
    normalize_preprocessing_message_history,
)
from backend.core.api.app.utils.secrets_manager import SecretsManager
from backend.apps.ai.utils import self_host_routes
from backend.shared.testing import real_inference_models
from backend.core.api.app.utils.text_sanitization import (
    sanitize_text_payload_for_ascii_smuggling,
    sanitize_text_simple,
)
from backend.core.api.app.services.team_chat_ai_service import format_sender_attributed_content
from backend.apps.ai.utils.provider_credit_routing import reserve_supplier_attempt
from backend.core.api.app.services.provider_spend import ProviderSpendError, spend_managed
from backend.core.api.app.utils.config_manager import config_manager
from backend.core.api.app.services.cache import CacheService
from backend.shared.python_schemas.llm_usage import normalize_provider_usage
from backend.shared.python_utils.server_policy import effective_default_server_id, order_servers
from backend.shared.python_utils.billing_utils import (
    BillingError,
    calculate_cache_aware_supplier_cost,
    is_cache_tariff_admissible,
    snapshot_model_tariff,
)
from backend.shared.python_utils.tracing.ai_observability import ai_provider_span
from toon_format import decode, encode

logger = logging.getLogger(__name__)

NATIVE_GOOGLE_THOUGHT_SIGNATURE_PROVIDERS = {"google", "google_ai_studio"}
# Routes that pass Gemini thought signatures on to a host that replays them to Google.
SIGNATURE_FORWARDING_PROVIDERS = {"openmates"}


def _google_profile_thinking_level(
    logical_model_id: str, server_model_id: str, requested_level: str | None,
) -> str | None:
    """Forward approved profiles or Gemini 4 levels to the same native Google model."""

    is_gemini_4_level = (
        logical_model_id in {"google/gemini-4-argon", "google/gemini-4-carbon"}
        and requested_level in {"LOW", "MEDIUM", "HIGH"}
    )
    is_low_fallback = logical_model_id == LOW_FALLBACK_MODEL and requested_level == "LOW"
    if not is_gemini_4_level and not is_low_fallback and not any(
        profile["model"] == logical_model_id and profile["thinking_level"] == requested_level
        for profile in DEFAULT_TIER_MODEL_PROFILES.values()
    ):
        return None
    server_provider, separator, actual_model_id = server_model_id.partition("/")
    if (separator and server_provider in NATIVE_GOOGLE_THOUGHT_SIGNATURE_PROVIDERS
            and logical_model_id.split("/", 1)[-1] == actual_model_id):
        return requested_level
    return None
FRONTEND_RENDER_ONLY_JSON_TYPES = {"sub_chat_batch"}
FRONTEND_RENDER_ONLY_JSON_FENCE_RE = re.compile(r"```json\s*\n(?P<body>\s*\{.*?\}\s*)\n```", re.DOTALL)
PROVIDER_STREAM_ERROR_PREFIX = "[ERROR"
NATIVE_CACHE_OPENAI_MODELS = {"gpt-6-astra", "gpt-6.1-sol", "gpt-6-luna", "gpt-5.6-terra"}
NATIVE_CACHE_ANTHROPIC_MODELS = {
    "claude-sonnet-5-6", "claude-opus-5-6",
    "claude-sonnet-5-5", "claude-haiku-5-5", "claude-opus-5-5",
}

class AllServersFailedError(Exception):
    """Raised when all configured servers for a model fail during an LLM call.

    This exception is used instead of yielding an error string so that the
    caller (main_processor) can catch it and attempt model-level fallback
    before showing an error to the user.

    Attributes:
        model_id: The model ID that failed across all its servers.
        attempted_servers: List of server model IDs that were tried.
        last_error: The last error message from the final server attempt.
    """

    def __init__(self, model_id: str, attempted_servers: List[str], last_error: Optional[str] = None):
        self.model_id = model_id
        self.attempted_servers = attempted_servers
        self.last_error = last_error
        super().__init__(
            f"All {len(attempted_servers)} server(s) failed for model '{model_id}'. "
            f"Attempted: {', '.join(attempted_servers)}. Last error: {last_error}"
        )


def _is_reasoning_model(model_id: str) -> bool:
    if not model_id or "/" not in model_id:
        return False
    provider_id, model_suffix = model_id.split("/", 1)
    provider_config = config_manager.get_provider_config(provider_id)
    if not provider_config:
        return False
    for model in provider_config.get("models", []):
        if isinstance(model, dict) and model.get("id") == model_suffix:
            return bool(model.get("reasoning"))
    return False


def _is_usage_chunk(chunk: Any) -> bool:
    """Return True when a streamed chunk is usage metadata, not user-visible output."""
    return chunk.__class__.__name__ in {
        "MistralUsage",
        "GoogleUsageMetadata",
        "AnthropicUsageMetadata",
        "OpenAIUsageMetadata",
        "BedrockUsageMetadata",
    }


def _tag_main_usage(chunk: Any, *, model_id: str, server_id: str,
                    attempt_id: str, tariff_snapshot: Optional[Dict[str, Any]],
                    region: Optional[str] = None) -> Any:
    """Keep route and price with a native usage event without changing its type."""
    provider_kind = {
        "google_ai_studio": "google", "google": "google",
        "aws_bedrock": "bedrock", "anthropic": "anthropic",
        "mistral": "mistral", "openai": "openai",
    }.get(server_id)
    normalized = normalize_provider_usage(
        chunk, model_id=model_id, provider_kind=provider_kind,
        attempt_id=attempt_id, inference_host=server_id,
        provider_request_id=getattr(chunk, "provider_request_id", None),
        tariff_snapshot=tariff_snapshot,
        region=region,
    )
    # Native Pydantic usage types are consumed by the existing streaming contract.
    # A private attribute travels with the same object and is omitted from JSON.
    object.__setattr__(chunk, "_normalized_llm_usage", normalized)
    return chunk


def _cache_checkpoint_allowed(tariff_snapshot: Optional[Dict[str, Any]], server_id: str) -> bool:
    """Only request a new cache checkpoint when this route can bill its writes."""
    policy = (tariff_snapshot or {}).get("cache_pricing") or {}
    return is_cache_tariff_admissible(policy, server_id)


def native_cache_route(logical_model_id: str) -> Optional[tuple[str, str]]:
    """Return the configured direct host and concrete model for native replay."""
    if not isinstance(logical_model_id, str) or "/" not in logical_model_id:
        return None
    provider_prefix, model_suffix = logical_model_id.split("/", 1)
    supported = (
        NATIVE_CACHE_OPENAI_MODELS if provider_prefix == "openai" else
        NATIVE_CACHE_ANTHROPIC_MODELS if provider_prefix == "anthropic" else set()
    )
    if model_suffix not in supported:
        return None
    pricing = config_manager.get_model_pricing(provider_prefix, model_suffix) or {}
    if pricing.get("default_server") != provider_prefix:
        return None
    for server in pricing.get("servers") or []:
        if not isinstance(server, dict) or server.get("id") != provider_prefix:
            continue
        server_model_id = server.get("model_id")
        if isinstance(server_model_id, str) and server_model_id:
            return provider_prefix, server_model_id
    return None


def _sanitize_native_tool(tool: Dict[str, Any]) -> Dict[str, Any]:
    """Apply the same provider schema sanitizer used for ordinary tool calls."""
    sanitized = copy.deepcopy(tool)
    function = sanitized.get("function")
    if isinstance(function, dict) and isinstance(function.get("parameters"), dict):
        function["parameters"] = _sanitize_schema_for_llm_providers(function["parameters"])
    return sanitized


def prepare_native_cache_context(
    context: Optional[Dict[str, Any]], *, logical_model_id: str,
    server_model_id: Optional[str] = None, provider_prefix: Optional[str] = None,
    customer_cache_pricing_enabled: bool = False,
    tariff_snapshot: Optional[Dict[str, Any]] = None,
) -> Optional[Dict[str, Any]]:
    """Freeze a validated provider replay context for quote and dispatch.

    The frozen canonical messages are never transformed again: doing so would
    change earlier provider input and invalidate deep-history cache reuse.
    """
    if not isinstance(context, dict) or not customer_cache_pricing_enabled:
        return None
    route = native_cache_route(logical_model_id)
    if route is None:
        return None
    configured_prefix, configured_model_id = route
    if ((provider_prefix is not None and provider_prefix != configured_prefix)
            or (server_model_id is not None and server_model_id != configured_model_id)):
        return None
    if (context.get("model_id") != logical_model_id
            or context.get("provider_prefix") != configured_prefix
            or context.get("server_model_id") != configured_model_id):
        return None
    if tariff_snapshot is None:
        pricing = config_manager.get_model_pricing(
            *logical_model_id.split("/", 1), inference_host=configured_prefix,
            region=_configured_server_region(logical_model_id, configured_prefix, configured_model_id),
        )
        if not pricing:
            return None
        tariff_snapshot = _snapshot_for_customer_scope(
            pricing, cache_pricing_enabled=customer_cache_pricing_enabled,
        )
    if not _cache_checkpoint_allowed(tariff_snapshot, configured_prefix):
        return None
    messages = context.get("messages")
    if (not isinstance(messages, list) or len(messages) < 2
            or not all(isinstance(message, dict) for message in messages)
            or messages[0].get("role") != "system"):
        return None
    if not isinstance(context.get("baseline_tools"), list) or not isinstance(context.get("events"), list):
        return None
    prepared = copy.deepcopy(context)
    try:
        prepared["baseline_tools"] = [
            _sanitize_native_tool(tool) for tool in prepared["baseline_tools"]
        ]
        for event in prepared["events"]:
            if isinstance(event, dict) and isinstance(event.get("add_tools", []), list):
                event["add_tools"] = [
                    _sanitize_native_tool(tool) for tool in event.get("add_tools", [])
                ]
        baseline, events, _active = validate_native_cache_context(prepared, messages)
        if configured_prefix == "openai":
            reject_openai_schema_changes(baseline, events)
    except NativeCacheSchemaChanged:
        raise
    except (AttributeError, TypeError, ValueError):
        return None
    return prepared


def native_cache_quote_payload(
    prepared_context: Dict[str, Any], provider_prefix: str,
) -> tuple[str, List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Return the full selected provider input for a conservative reservation.

    The billing quote serializes all three fields, so this includes every
    replayed output, mid-conversation suffix, and selected tool definition.
    """
    if prepared_context.get("provider_prefix") != provider_prefix:
        raise ValueError("Native quote provider does not match the prepared context")
    messages = prepared_context["messages"]
    baseline, events, _active = validate_native_cache_context(prepared_context, messages)
    if provider_prefix == "openai":
        from backend.apps.ai.llm_providers.openai_responses import native_responses_input
        from backend.apps.ai.llm_providers.native_cache_context import openai_function_tool
        reject_openai_schema_changes(baseline, events)
        return "", native_responses_input(messages, events), [
            openai_function_tool(tool) for tool in baseline
        ]
    if provider_prefix == "anthropic":
        from backend.apps.ai.llm_providers.anthropic_shared import (
            _map_tools_to_anthropic_format, _prepare_messages_for_anthropic,
        )
        system, converted = _prepare_messages_for_anthropic(messages, native_events=events)
        return (
            json.dumps(system, separators=(",", ":")) if isinstance(system, list) else system or "",
            converted, _map_tools_to_anthropic_format(baseline) or [],
        )
    raise ValueError("Unsupported native quote provider")


def _snapshot_for_customer_scope(pricing: Dict[str, Any], *, cache_pricing_enabled: bool) -> Dict[str, Any]:
    """Freeze a legacy customer tariff for scopes outside the cache rollout."""
    if cache_pricing_enabled or not (pricing.get("cache_pricing") or {}).get("enabled"):
        return snapshot_model_tariff(pricing)
    legacy_pricing = copy.deepcopy(pricing)
    legacy_pricing["cache_pricing"]["enabled"] = False
    return snapshot_model_tariff(legacy_pricing)


def _configured_server_region(model_id: str, server_id: str, server_model_id: str) -> Optional[str]:
    """Find the actual route's region in the canonical model configuration."""
    if "/" not in model_id:
        return None
    provider_id, model_suffix = model_id.split("/", 1)
    provider_config = config_manager.get_provider_config(provider_id) or {}
    for model in provider_config.get("models", []):
        if not isinstance(model, dict) or model.get("id") != model_suffix:
            continue
        for server in model.get("servers", []):
            if (isinstance(server, dict) and server.get("id") == server_id
                    and server.get("model_id") == server_model_id):
                region = server.get("region")
                return region if isinstance(region, str) and len(region) <= 32 else None
    return None


def _chunk_has_substantive_output(chunk: Any) -> bool:
    """Return True when a chunk contains real assistant progress we should keep."""
    if isinstance(chunk, str):
        return bool(chunk)

    if hasattr(chunk, "tool_call_id") and hasattr(chunk, "function_name"):
        return True

    chunk_type = getattr(chunk, "type", None)
    chunk_type_value = getattr(chunk_type, "value", chunk_type)
    if chunk_type_value == "text":
        return bool(getattr(chunk, "content", None))
    if chunk_type_value == "tool_call":
        return getattr(chunk, "tool_call", None) is not None

    return False


def _is_provider_error_marker(chunk: Any) -> bool:
    """Return True when a provider encoded a stream failure as text."""
    return isinstance(chunk, str) and chunk.strip().startswith(PROVIDER_STREAM_ERROR_PREFIX)


async def _dispatch_with_substantive_deadline(provider_client, arguments, timeout_seconds):
    """Bound credential/dispatch work and metadata-only streams until real output."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout_seconds
    stream = None
    substantive = False
    try:
        stream = await asyncio.wait_for(provider_client(**arguments), timeout_seconds)
        if not hasattr(stream, "__aiter__"):
            raise ValueError("Provider did not return a stream")
        iterator = stream.__aiter__()
        while True:
            try:
                if substantive:
                    chunk = await anext(iterator)
                else:
                    remaining = deadline - loop.time()
                    if remaining <= 0:
                        raise TimeoutError("Provider did not produce substantive output before deadline")
                    chunk = await asyncio.wait_for(anext(iterator), remaining)
            except StopAsyncIteration:
                return
            substantive = substantive or _chunk_has_substantive_output(chunk)
            yield chunk
    finally:
        if stream is not None and hasattr(stream, "aclose"):
            await stream.aclose()


def _discover_server_providers_from_modules() -> Dict[str, Any]:
    """
    Dynamically discover all server provider client functions by scanning the llm_providers directory.
    
    Scans all Python modules in backend/apps/ai/llm_providers/ and looks for functions
    matching the pattern: invoke_{server_id}_chat_completions
    
    Returns:
        Dictionary mapping server_id -> client_function
    """
    registry: Dict[str, Any] = {}
    
    # Get the path to llm_providers directory
    current_file = Path(__file__)
    llm_providers_dir = current_file.parent.parent / "llm_providers"
    
    if not llm_providers_dir.exists():
        logger.error(f"llm_providers directory not found: {llm_providers_dir}")
        return registry
    
    # Scan all Python files in the directory
    for module_file in llm_providers_dir.glob("*.py"):
        # Skip __init__.py and shared modules
        if module_file.name.startswith("__") or module_file.name == "openai_shared.py":
            continue
        
        module_name = module_file.stem  # filename without .py extension
        module_path = f"backend.apps.ai.llm_providers.{module_name}"
        
        try:
            # Import the module
            module = importlib.import_module(module_path)
            
            # Look for functions matching the pattern: invoke_{server_id}_chat_completions
            for name, obj in inspect.getmembers(module, inspect.isfunction):
                if name.startswith("invoke_") and name.endswith("_chat_completions"):
                    # Extract server_id from function name: invoke_{server_id}_chat_completions
                    server_id = name[len("invoke_"):-len("_chat_completions")]
                    
                    # Verify it's an async function (all our client functions are async)
                    if inspect.iscoroutinefunction(obj):
                        registry[server_id] = obj
                        logger.debug(f"Discovered server provider '{server_id}' from function {module_path}.{name}")
        
        except ImportError as e:
            logger.warning(f"Could not import module {module_path}: {e}")
        except Exception as e:
            logger.error(f"Error scanning module {module_path}: {e}", exc_info=True)
    
    logger.info(f"Discovered {len(registry)} server provider client functions from modules: {sorted(registry.keys())}")
    return registry


def _discover_server_ids_from_yaml() -> set:
    """
    Discover all server IDs from provider YAML configuration files.
    
    Scans all provider configs to find unique server IDs in the 'servers' arrays.
    
    Returns:
        Set of server IDs found in YAML configs
    """
    discovered_server_ids: set = set()
    # Access config_manager to ensure it's initialized (singleton pattern)
    # This triggers initialization on first access if not already done
    _ = config_manager.get_provider_configs()  # Ensure initialization
    all_provider_configs = config_manager._provider_configs or {}
    
    # Scan all provider configs to discover server IDs
    for provider_id, provider_config in all_provider_configs.items():
        models = provider_config.get("models", [])
        for model in models:
            if not isinstance(model, dict):
                continue
            servers = model.get("servers", [])
            for server in servers:
                if isinstance(server, dict):
                    server_id = server.get("id")
                    if server_id:
                        discovered_server_ids.add(server_id)
    
    logger.debug(f"Discovered server IDs from YAML configs: {sorted(discovered_server_ids)}")
    return discovered_server_ids


def _build_provider_registry() -> Dict[str, Any]:
    """
    Build provider client registry by discovering server IDs from YAML and matching them to client functions.
    
    This ensures we only register providers that are actually configured in YAML files,
    and provides validation that all configured servers have corresponding client functions.
    
    Returns:
        Dictionary mapping server_id -> client_function (only for servers found in YAML)
    """
    # First, discover all available client functions from modules
    all_available_clients = _discover_server_providers_from_modules()
    
    # Then, discover which server IDs are actually used in YAML configs
    discovered_server_ids = _discover_server_ids_from_yaml()
    
    # Build registry only for servers that are both:
    # 1. Configured in YAML files
    # 2. Have corresponding client functions
    registry: Dict[str, Any] = {}
    # Route-only hosts are never listed in a catalog YAML (the self-host route
    # rewrite creates them), so they register whenever their client exists.
    for server_id in self_host_routes.SELF_HOST_ROUTE_ONLY_SERVERS:
        if server_id in all_available_clients:
            registry[server_id] = all_available_clients[server_id]
    for server_id in discovered_server_ids:
        if server_id in all_available_clients:
            registry[server_id] = all_available_clients[server_id]
        else:
            # Non-LLM server IDs (e.g. 'recraft', 'fal', 'aws_bedrock') appear in provider
            # YAML files for image/video apps but have no chat-completions client function —
            # this is expected. Log at DEBUG to avoid misleading startup noise.
            logger.debug(
                f"Server '{server_id}' is configured in a provider YAML but has no LLM chat-completions "
                f"client function (invoke_{server_id}_chat_completions). "
                f"This is expected for non-LLM servers (image generation, video, etc.). "
                f"Available LLM clients: {sorted(all_available_clients.keys())}"
            )
    
    logger.info(f"Provider registry built with {len(registry)} server providers from YAML configs: {sorted(registry.keys())}")

    # Live mock system: wrap each provider with caching when MOCK_EXTERNAL_APIS=true.
    # The wrapper checks mock_mode_var per-request — if "off", calls real provider directly
    # with zero overhead. Only activates for requests with TEST_LIVE_MOCK/RECORD markers.
    if os.getenv("MOCK_EXTERNAL_APIS") == "true" and os.getenv("SERVER_ENVIRONMENT", "production") != "production":
        try:
            from backend.apps.ai.testing.caching_llm_wrapper import wrap_provider_with_cache
            from backend.shared.testing.api_response_cache import get_shared_cache

            cache = get_shared_cache()
            wrapped_count = 0
            for server_id in list(registry.keys()):
                registry[server_id] = wrap_provider_with_cache(registry[server_id], cache)
                wrapped_count += 1
            logger.info(
                f"[LiveMock] Wrapped {wrapped_count} LLM provider(s) with caching "
                f"(activated per-request via TEST_LIVE_MOCK/RECORD markers)"
            )
        except ImportError as e:
            logger.warning(f"[LiveMock] Could not import caching wrapper: {e}")

    return registry


# Build registry dynamically at module load time (ONCE at server startup) - NO HARDCODED NAMES!
# This discovers all server providers from YAML files and matches them to client functions.
# The registry is built once when this module is first imported and reused for all LLM requests.
# No performance overhead on individual requests - just a simple dictionary lookup.
PROVIDER_CLIENT_REGISTRY: Dict[str, Any] = _build_provider_registry()
_LIVE_MOCK_REGISTRY_WRAP_CHECKED = False


def _ensure_live_mock_provider_registry_wrapped() -> None:
    """Wrap providers lazily if MOCK_EXTERNAL_APIS becomes available after import."""
    global _LIVE_MOCK_REGISTRY_WRAP_CHECKED
    if _LIVE_MOCK_REGISTRY_WRAP_CHECKED:
        return
    if os.getenv("MOCK_EXTERNAL_APIS") != "true" or os.getenv("SERVER_ENVIRONMENT", "production") == "production":
        return

    try:
        from backend.apps.ai.testing.caching_llm_wrapper import wrap_provider_with_cache
        from backend.shared.testing.api_response_cache import get_shared_cache
    except ImportError as e:
        logger.warning(f"[LiveMock] Could not import caching wrapper: {e}")
        _LIVE_MOCK_REGISTRY_WRAP_CHECKED = True
        return

    cache = get_shared_cache()
    wrapped_count = 0
    for server_id, provider_client in list(PROVIDER_CLIENT_REGISTRY.items()):
        if getattr(provider_client, "_live_mock_cache_wrapped", False):
            continue
        PROVIDER_CLIENT_REGISTRY[server_id] = wrap_provider_with_cache(provider_client, cache)
        wrapped_count += 1

    if wrapped_count:
        logger.info(
            f"[LiveMock] Lazily wrapped {wrapped_count} LLM provider(s) with caching "
            f"(activated per-request via TEST_LIVE_MOCK/RECORD markers)"
        )
    _LIVE_MOCK_REGISTRY_WRAP_CHECKED = True


def _get_provider_client(provider_prefix: str) -> Optional[Any]:
    """
    Get the provider client function for a given provider prefix.
    
    Args:
        provider_prefix: The provider prefix (e.g., "groq", "openrouter", "openai")
    
    Returns:
        The client function if found, None otherwise
    """
    _ensure_live_mock_provider_registry_wrapped()
    return PROVIDER_CLIENT_REGISTRY.get(provider_prefix)


def _extract_text_from_tiptap(tiptap_content: Any) -> str:
    if isinstance(tiptap_content, str):
        return tiptap_content
    if not isinstance(tiptap_content, dict) or "type" not in tiptap_content:
        if not isinstance(tiptap_content, (str, dict, list)):
            try:
                return str(tiptap_content)
            except Exception:
                return ""
        return ""

    text_parts = []
    content_type = tiptap_content.get("type")
    
    # Handle text nodes
    if content_type == "text" and "text" in tiptap_content:
        text_parts.append(tiptap_content["text"])
    
    # Handle code embed nodes - convert to markdown code blocks
    elif content_type == "codeEmbed" and "attrs" in tiptap_content:
        attrs = tiptap_content.get("attrs", {})
        language = attrs.get("language", "")
        content = attrs.get("content", "")
        # Format as markdown code block
        text_parts.append(f"```{language}\n{content}\n```")
    
    # Handle web embed nodes
    elif content_type == "webEmbed" and "attrs" in tiptap_content:
        attrs = tiptap_content.get("attrs", {})
        url = attrs.get("url", "")
        text_parts.append(f"[Web Link]({url})")
    
    # Handle video embed nodes
    elif content_type == "videoEmbed" and "attrs" in tiptap_content:
        attrs = tiptap_content.get("attrs", {})
        url = attrs.get("url", "")
        text_parts.append(f"[Video]({url})")
    
    # Handle hard breaks
    elif content_type == "hardBreak":
        text_parts.append("\n")

    # Recursively process content arrays
    if "content" in tiptap_content and isinstance(tiptap_content["content"], list):
        for sub_content in tiptap_content["content"]:
            text_parts.append(_extract_text_from_tiptap(sub_content))
    
    return "".join(text_parts)


def _strip_frontend_render_only_markers(content: str) -> str:
    """Remove assistant-content markers that only anchor frontend UI components."""
    if not content or "sub_chat_batch" not in content:
        return content

    def replace_marker(match: re.Match[str]) -> str:
        try:
            payload = json.loads(match.group("body"))
        except json.JSONDecodeError:
            return match.group(0)
        marker_type = payload.get("type") if isinstance(payload, dict) else None
        if marker_type in FRONTEND_RENDER_ONLY_JSON_TYPES:
            return ""
        return match.group(0)

    stripped = FRONTEND_RENDER_ONLY_JSON_FENCE_RE.sub(replace_marker, content)
    return re.sub(r"\n{3,}", "\n\n", stripped).strip()


def _sanitize_assistant_history_content(content: str, log_prefix: str) -> str:
    return sanitize_text_simple(
        _strip_frontend_render_only_markers(content),
        log_prefix=log_prefix,
    )

def _pinned_test_route(model_id: str) -> Optional[str]:
    """The one route a real-inference CI stack must use for a test-tier model, or None.

    Test models (``backend/shared/testing/real_inference_models.json``) run only on
    their pinned host there: no other host and no fallback. A pinned host the
    model does not offer raises, so the test fails instead of rerouting.
    """
    host = real_inference_models.pinned_real_inference_host(model_id)
    if host is None:
        return None
    provider_id, model_suffix = model_id.split("/", 1)
    provider_config = config_manager.get_provider_config(provider_id) or {}
    for model in provider_config.get("models", []):
        if isinstance(model, dict) and model.get("id") == model_suffix:
            for server in model.get("servers", []):
                if isinstance(server, dict) and server.get("id") == host and server.get("model_id"):
                    logger.info(f"Real-inference test model '{model_id}' pinned to host '{host}'.")
                    return f"{host}/{server['model_id']}"
    raise real_inference_models.RealInferenceModelConfigError(
        f"Test model '{model_id}' has no host '{host}' in backend/providers/{provider_id}.yml."
    )


def resolve_default_server_from_provider_config(model_id: str, server_region_preference: str = "eu") -> tuple:
    """
    Resolves the default server and transformed model ID from provider configuration.
    
    This function looks up a model in its provider config and returns the default_server
    and the transformed model_id that should be used for routing to that server.
    
    Args:
        model_id: Full model ID in format "provider/model-id" (e.g., "alibaba/qwen3-235b-a22b-2507")
    
    Returns:
        Tuple of (default_server_id, transformed_model_id) where:
        - default_server_id: The ID of the default server (e.g., "cerebras", "openrouter")
        - transformed_model_id: The model ID formatted for the default server (e.g., "cerebras/qwen3-235b-a22b-2507")
        Returns (None, None) if model not found or no default_server configured.
    """
    pinned = _pinned_test_route(model_id) if "/" in model_id else None
    if pinned:
        return (pinned.split("/", 1)[0], pinned)
    try:
        # Parse provider and model ID
        if "/" not in model_id:
            logger.debug(f"Model ID '{model_id}' does not contain provider prefix. Cannot resolve default server.")
            return (None, None)
        
        provider_id, model_suffix = model_id.split("/", 1)
        
        # Get provider config
        provider_config = config_manager.get_provider_config(provider_id)
        if not provider_config:
            logger.debug(f"Provider config not found for '{provider_id}'. Cannot resolve default server for '{model_id}'.")
            return (None, None)
        
        # Find the model in the provider config
        models = provider_config.get("models", [])
        model_config = None
        for model in models:
            if isinstance(model, dict) and model.get("id") == model_suffix:
                model_config = model
                break
        
        if not model_config:
            logger.debug(f"Model '{model_suffix}' not found in provider '{provider_id}' config. Cannot resolve default server.")
            return (None, None)
        
        # Hosting policy (hard-coded): never a CN/HK/MO server, EU before non-EU.
        # The YAML default_server is only honoured when it is the best allowed one.
        servers = model_config.get("servers", [])
        
        if not servers:
            logger.debug(f"Model '{model_id}' has no servers configured.")
            return (None, None)

        default_server_id = effective_default_server_id(model_config, server_region_preference)
        if not default_server_id:
            logger.warning(f"Model '{model_id}' has no server allowed by the hosting-region policy.")
            return (None, None)
        if server_region_preference == "eu" and default_server_id != model_config.get("default_server"):
            logger.warning(
                f"Model '{model_id}': default_server '{model_config.get('default_server')}' overridden "
                f"by hosting-region policy -> '{default_server_id}'."
            )
        
        # Find the default server in the servers list
        default_server_config = None
        for server in servers:
            if not isinstance(server, dict):
                continue
            if server.get("id") == default_server_id:
                default_server_config = server
                break
        
        if not default_server_config:
            logger.warning(f"Default server '{default_server_id}' not found in servers list for model '{model_id}'.")
            return (None, None)
        
        # Get the server's model_id
        server_model_id = default_server_config.get("model_id")
        if not server_model_id:
            logger.warning(f"Default server '{default_server_id}' has no model_id configured for model '{model_id}'.")
            return (None, None)
        
        # Build transformed model ID - all servers use the same format: "server_id/server_model_id"
        # The server_model_id from YAML config is already in the correct format for that server
        transformed_model_id = f"{default_server_id}/{server_model_id}"
        
        logger.debug(f"Resolved default server '{default_server_id}' for model '{model_id}': '{transformed_model_id}'")
        return (default_server_id, transformed_model_id)
        
    except Exception as e:
        logger.error(f"Error resolving default server for model '{model_id}': {e}", exc_info=True)
        return (None, None)


def _implicit_openrouter_fallback(
    model_id: str,
    model_config: Dict[str, Any],
    servers: List[Dict[str, Any]],
    default_server_id: Optional[str],
) -> Optional[str]:
    """Return the implicit last-resort OpenRouter route for a model, or None.

    Any model that declares ``external_ids.openrouter`` falls back to OpenRouter
    when its direct provider times out, returns 429 or fails. Skipped when the
    model lists an explicit openrouter server (it is ordered by the catalog),
    when OpenRouter is itself the default server, or when this instance is known
    to have no OpenRouter credential.
    """
    openrouter_model_id = (model_config.get("external_ids") or {}).get("openrouter")
    if not openrouter_model_id:
        return None
    if default_server_id == "openrouter" or any(
        isinstance(server, dict) and server.get("id") == "openrouter" for server in servers
    ):
        logger.debug(f"Model '{model_id}' already routes through an explicit openrouter server; no implicit fallback.")
        return None
    if self_host_routes.openrouter_credential_known_missing():
        logger.info(f"Skipping implicit OpenRouter fallback for '{model_id}': no OpenRouter API key configured.")
        return None
    logger.info(f"Adding implicit OpenRouter fallback for '{model_id}': 'openrouter/{openrouter_model_id}'")
    return f"openrouter/{openrouter_model_id}"


def resolve_fallback_servers_from_provider_config(model_id: str, server_region_preference: str = "eu") -> List[str]:
    """
    Resolves fallback server model IDs from provider configuration.
    
    This function looks up a model in its provider config and returns a list of
    fallback server model IDs (excluding the default_server). This allows fallback
    servers to be configured in provider YAML files instead of hardcoded in app.yml.
    
    Args:
        model_id: Full model ID in format "provider/model-id" (e.g., "google/gemini-3.5-flash-lite")
    
    Returns:
        List of fallback model IDs in format "server/model-id" or "server/provider/model-id"
        (e.g., ["google_ai_studio/gemini-3.5-flash-lite"])
        Returns empty list if no fallbacks are configured or model not found.
    """
    if "/" in model_id and _pinned_test_route(model_id):
        logger.info(f"Real-inference test model '{model_id}' is pinned: no fallback servers.")
        return []
    try:
        # Parse provider and model ID
        if "/" not in model_id:
            logger.warning(f"Model ID '{model_id}' does not contain provider prefix. Cannot resolve fallbacks.")
            return []
        
        provider_id, model_suffix = model_id.split("/", 1)
        
        # Get provider config
        provider_config = config_manager.get_provider_config(provider_id)
        if not provider_config:
            logger.debug(f"Provider config not found for '{provider_id}'. Cannot resolve fallbacks for '{model_id}'.")
            return []
        
        # Find the model in the provider config
        models = provider_config.get("models", [])
        model_config = None
        for model in models:
            if isinstance(model, dict) and model.get("id") == model_suffix:
                model_config = model
                break
        
        if not model_config:
            logger.debug(f"Model '{model_suffix}' not found in provider '{provider_id}' config. Cannot resolve fallbacks.")
            return []
        
        # Same hosting-region policy as the default: blocked servers are dropped
        # and the remaining fallbacks are tried EU first.
        servers = model_config.get("servers", [])
        
        if not servers:
            logger.debug(f"Model '{model_id}' has no servers configured. No fallbacks available.")
            return []

        default_server_id = effective_default_server_id(model_config, server_region_preference)
        
        # Build fallback list (all allowed servers except the default)
        fallback_models = []
        for server in order_servers(servers, server_region_preference, model_config.get("fastest_server")):
            
            server_id = server.get("id")
            server_model_id = server.get("model_id")
            
            if not server_id or not server_model_id:
                continue
            
            # Skip the default server (it's the primary, not a fallback)
            if server_id == default_server_id:
                continue
            
            # Build fallback model ID - all servers use the same format: "server_id/server_model_id"
            # The server_model_id from YAML config is already in the correct format for that server
            fallback_model_id = f"{server_id}/{server_model_id}"
            
            fallback_models.append(fallback_model_id)
            logger.debug(f"Resolved fallback server '{server_id}' for model '{model_id}': '{fallback_model_id}'")
        
        implicit_openrouter = _implicit_openrouter_fallback(model_id, model_config, servers, default_server_id)
        if implicit_openrouter and implicit_openrouter not in fallback_models:
            fallback_models.append(implicit_openrouter)

        if fallback_models:
            logger.info(f"Resolved {len(fallback_models)} fallback server(s) for model '{model_id}': {fallback_models}")
        else:
            logger.debug(f"No fallback servers found for model '{model_id}' (default_server: '{default_server_id}')")
        
        return fallback_models
        
    except Exception as e:
        logger.error(f"Error resolving fallback servers for model '{model_id}': {e}", exc_info=True)
        return []


def truncate_message_history_to_token_budget(
    message_history: List[Dict[str, Any]],
    max_tokens: int,
    avg_chars_per_token: float = 4.0,
) -> List[Dict[str, Any]]:
    """
    Truncates message history to fit within a token budget, keeping the most recent messages.
    
    Uses a fast character-based token estimation (chars / avg_chars_per_token) to avoid
    expensive tiktoken encoding on every message. The estimate is conservative - 
    4 chars/token is the standard average for English text across GPT/Mistral tokenizers.
    
    The function iterates backwards from the most recent message (end of list) and
    accumulates messages until the token budget would be exceeded. This ensures:
    - The latest user message is always included
    - Recent context is preserved for accurate summarization
    - Older messages are dropped first when history exceeds the budget
    
    Args:
        message_history: List of message dicts (internal format with 'role', 'content', etc.)
        max_tokens: Maximum token budget for the returned history
        avg_chars_per_token: Average characters per token for estimation (default 4.0)
        
    Returns:
        Truncated list of messages (most recent) fitting within the token budget.
        Returns the original list if it already fits.
    """
    if not message_history:
        return message_history
    
    # Estimate total tokens using character count
    total_estimated_tokens = 0
    for msg in message_history:
        content = msg.get("content", "")
        if isinstance(content, str):
            total_estimated_tokens += len(content) / avg_chars_per_token
        elif isinstance(content, list):
            # Multimodal content (list of content parts)
            for part in content:
                if isinstance(part, dict):
                    text = part.get("text", "")
                    if text:
                        total_estimated_tokens += len(text) / avg_chars_per_token
        # Add overhead per message (role, metadata, formatting ~4 tokens)
        total_estimated_tokens += 4
    
    # If already within budget, return as-is
    if total_estimated_tokens <= max_tokens:
        logger.debug(
            f"Message history ({len(message_history)} messages, ~{int(total_estimated_tokens)} tokens) "
            f"fits within {max_tokens} token budget. No truncation needed."
        )
        return message_history
    
    # Iterate backwards (most recent first) and accumulate until budget is exceeded
    accumulated_tokens = 0
    cutoff_index = len(message_history)  # Start from end
    
    for i in range(len(message_history) - 1, -1, -1):
        msg = message_history[i]
        content = msg.get("content", "")
        msg_tokens = 4  # Base overhead per message
        
        if isinstance(content, str):
            msg_tokens += len(content) / avg_chars_per_token
        elif isinstance(content, list):
            for part in content:
                if isinstance(part, dict):
                    text = part.get("text", "")
                    if text:
                        msg_tokens += len(text) / avg_chars_per_token
        
        if accumulated_tokens + msg_tokens > max_tokens:
            cutoff_index = i + 1  # This message doesn't fit, start from next one
            break
        
        accumulated_tokens += msg_tokens
        cutoff_index = i
    
    truncated = message_history[cutoff_index:]
    dropped_count = len(message_history) - len(truncated)
    
    logger.info(
        f"Truncated message history from {len(message_history)} to {len(truncated)} messages "
        f"(dropped {dropped_count} oldest messages). "
        f"Estimated tokens: ~{int(accumulated_tokens)}/{max_tokens} budget."
    )
    
    return truncated


def _transform_message_history_for_llm(message_history: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """
    Transforms message history from internal format to LLM API format.
    
    This function converts messages from the internal format (which may include
    sender_name, created_at, category, etc.) to the standard OpenAI-compatible
    format (role, content, tool_calls, tool_call_id, etc.).
    
    Args:
        message_history: List of message dictionaries in internal format
        
    Returns:
        List of message dictionaries in LLM API format
        - For user/assistant: {"role": str, "content": str, "tool_calls": [...] (optional)}
        - For tool: {"role": "tool", "tool_call_id": str, "content": str}
    """
    transformed_messages = []

    def _sanitize_llm_content(content: Any, log_prefix: str) -> Any:
        if isinstance(content, list):
            sanitized, _ = sanitize_text_payload_for_ascii_smuggling(content, log_prefix=log_prefix)
            return sanitized
        if not isinstance(content, str):
            return sanitize_text_simple(str(content), log_prefix=log_prefix)
        try:
            decoded_content = decode(content)
            sanitized, _ = sanitize_text_payload_for_ascii_smuggling(decoded_content, log_prefix=log_prefix)
            return encode(sanitized)
        except Exception:
            try:
                decoded_content = json.loads(content)
                sanitized, _ = sanitize_text_payload_for_ascii_smuggling(decoded_content, log_prefix=log_prefix)
                return json.dumps(sanitized, ensure_ascii=False)
            except Exception:
                return sanitize_text_simple(content, log_prefix=log_prefix)

    for idx, msg in enumerate(message_history):
        role = "assistant"
        if msg.get("sender_name") == "user":
            role = "user"
        if "role" in msg:
            role = msg["role"]
        event_text = orchestration_event_text(msg.get("content"))
        if event_text is not None:
            transformed_messages.append({"role": "system", "content": event_text})
            continue

        # Handle tool role messages (tool results from skill execution)
        # OpenAI-compatible APIs require: {"role": "tool", "tool_call_id": str, "content": str}
        if role == "tool":
            tool_call_id = msg.get("tool_call_id")
            if not tool_call_id:
                logger.warning(f"Tool message at index {idx} missing tool_call_id, skipping")
                continue
            shopping_tool = msg.get("name") in {"shopping-search_products", "shopping-search-products", "shopping.search_products"}
            
            content_input = msg.get("content", "")
            # Tool content is either plain text (TOON/JSON) or a list of content blocks
            # (multimodal tool results from skills like images.view / pdf.view that return
            # image_url blocks directly). Pass lists through unchanged so downstream
            # provider adapters (Anthropic, Google) can handle the image blocks properly.
            plain_text_content: Any = (
                content_input
                if isinstance(content_input, (str, list))
                else str(content_input)
            )
            
            # Check if this tool result has ignore_fields_for_inference metadata
            # If so, filter the results before sending to LLM (to reduce token usage)
            # This ensures follow-up requests also respect the filtering
            # For example, fields like "type", "hash", "meta_url.favicon", "thumbnail.original" 
            # will be removed from tool results in follow-up requests
            # NOTE: Skip filtering for multimodal list content (image blocks from view skills)
            ignore_fields_for_inference = msg.get("ignore_fields_for_inference")
            if ignore_fields_for_inference and plain_text_content and isinstance(plain_text_content, str):
                try:
                    # Import filtering function (lazy import to avoid circular dependency)
                    from backend.apps.ai.processing.main_processor import _filter_skill_results_for_llm
                    
                    # Try to decode TOON content
                    try:
                        if shopping_tool:
                            # The TOON decoder can accept JSON as a malformed key
                            # without raising. Honor Shopping's JSON fallback first.
                            try:
                                decoded_content = json.loads(plain_text_content)
                            except (ValueError, TypeError):
                                decoded_content = decode(plain_text_content)
                        else:
                            decoded_content = decode(plain_text_content)
                        original_length = len(plain_text_content)
                        
                        # Filter the decoded content
                        if isinstance(decoded_content, dict):
                            # Single result or wrapper dict
                            if "results" in decoded_content:
                                # Multiple results wrapped in dict (format: {"results": [...], "count": N})
                                filtered_results = _filter_skill_results_for_llm(
                                    decoded_content.get("results", []),
                                    ignore_fields_for_inference
                                )
                                filtered_content = {"results": filtered_results, "count": len(filtered_results)}
                                if shopping_tool:
                                    from backend.apps.ai.utils.app_skill_result_groups import shopping_inference_metadata
                                    filtered_content.update(shopping_inference_metadata(decoded_content))
                                logger.debug(
                                    f"Filtered {len(filtered_results)} tool result(s) from history. "
                                    f"Removed fields: {ignore_fields_for_inference}"
                                )
                            else:
                                # Single result dict (e.g., SearchResponse with "previews" array)
                                filtered_results = _filter_skill_results_for_llm(
                                    [decoded_content],
                                    ignore_fields_for_inference
                                )
                                filtered_content = filtered_results[0] if filtered_results else decoded_content
                                if shopping_tool:
                                    from backend.apps.ai.utils.app_skill_result_groups import shopping_inference_metadata
                                    filtered_content = {"results": filtered_results, "count": len(filtered_results),
                                                        **shopping_inference_metadata(decoded_content)}
                                logger.debug(
                                    f"Filtered single tool result from history. "
                                    f"Removed fields: {ignore_fields_for_inference}"
                                )
                        elif isinstance(decoded_content, list):
                            # List of results
                            filtered_results = _filter_skill_results_for_llm(
                                decoded_content,
                                ignore_fields_for_inference
                            )
                            filtered_content = filtered_results
                            if shopping_tool:
                                from backend.apps.ai.utils.app_skill_result_groups import shopping_inference_metadata
                                filtered_content = {"results": filtered_results, "count": len(filtered_results),
                                                    **shopping_inference_metadata({})}
                            logger.debug(
                                f"Filtered {len(filtered_results)} tool result(s) from history (list format). "
                                f"Removed fields: {ignore_fields_for_inference}"
                            )
                        else:
                            # Unknown structure, use as-is
                            filtered_content = decoded_content
                            logger.warning(
                                f"Tool result from history has unknown structure (type: {type(decoded_content)}). "
                                f"Cannot filter. Using as-is."
                            )
                        
                        # Re-encode as TOON for LLM
                        plain_text_content = encode(filtered_content)
                        filtered_length = len(plain_text_content)
                        logger.debug(
                            f"Filtered tool result from history: {original_length} -> {filtered_length} chars "
                            f"(saved {original_length - filtered_length} chars, ~{(original_length - filtered_length)/4:.0f} tokens). "
                            f"Removed fields: {ignore_fields_for_inference}"
                        )
                    except Exception as decode_error:
                        # If TOON decode fails, try JSON
                        logger.debug(f"TOON decode failed, trying JSON: {decode_error}")
                        try:
                            decoded_content = json.loads(plain_text_content)
                            original_length = len(plain_text_content)
                            
                            if isinstance(decoded_content, dict):
                                if "results" in decoded_content:
                                    # Multiple results wrapped in dict
                                    filtered_results = _filter_skill_results_for_llm(
                                        decoded_content.get("results", []),
                                        ignore_fields_for_inference
                                    )
                                    filtered_content = {"results": filtered_results, "count": len(filtered_results)}
                                    if shopping_tool:
                                        from backend.apps.ai.utils.app_skill_result_groups import shopping_inference_metadata
                                        filtered_content.update(shopping_inference_metadata(decoded_content))
                                    logger.debug(
                                        f"Filtered {len(filtered_results)} tool result(s) from history (JSON format, multiple). "
                                        f"Removed fields: {ignore_fields_for_inference}"
                                    )
                                else:
                                    # Single result dict
                                    filtered_results = _filter_skill_results_for_llm(
                                        [decoded_content],
                                        ignore_fields_for_inference
                                    )
                                    filtered_content = filtered_results[0] if filtered_results else decoded_content
                                    if shopping_tool:
                                        from backend.apps.ai.utils.app_skill_result_groups import shopping_inference_metadata
                                        filtered_content = {"results": filtered_results, "count": len(filtered_results),
                                                            **shopping_inference_metadata(decoded_content)}
                                    logger.debug(
                                        f"Filtered single tool result from history (JSON format). "
                                        f"Removed fields: {ignore_fields_for_inference}"
                                    )
                            elif isinstance(decoded_content, list):
                                # List of results
                                filtered_results = _filter_skill_results_for_llm(
                                    decoded_content,
                                    ignore_fields_for_inference
                                )
                                filtered_content = filtered_results
                                if shopping_tool:
                                    from backend.apps.ai.utils.app_skill_result_groups import shopping_inference_metadata
                                    filtered_content = {"results": filtered_results, "count": len(filtered_results),
                                                        **shopping_inference_metadata({})}
                                logger.debug(
                                    f"Filtered {len(filtered_results)} tool result(s) from history (JSON format, list). "
                                    f"Removed fields: {ignore_fields_for_inference}"
                                )
                            else:
                                filtered_content = decoded_content
                                logger.warning(
                                    f"Tool result from history has unknown structure (type: {type(decoded_content)}). "
                                    f"Cannot filter. Using as-is."
                                )
                            
                            # Re-encode as TOON (preferred) or JSON (fallback)
                            try:
                                plain_text_content = encode(filtered_content)
                                filtered_length = len(plain_text_content)
                                logger.debug(
                                    f"Filtered tool result from history (JSON->TOON): {original_length} -> {filtered_length} chars "
                                    f"(saved {original_length - filtered_length} chars). "
                                    f"Removed fields: {ignore_fields_for_inference}"
                                )
                            except Exception:
                                plain_text_content = json.dumps(filtered_content)
                                logger.debug(
                                    f"TOON encoding failed, using JSON. Removed fields: {ignore_fields_for_inference}"
                                )
                        except Exception:
                            # If both TOON and JSON decode fail, use content as-is
                            logger.warning(
                                "Failed to decode tool result content for filtering (TOON and JSON decode failed). "
                                "Using content as-is. This may result in higher token usage."
                            )
                except ImportError:
                    # If import fails (circular dependency), use content as-is
                    logger.warning(
                        "Could not import _filter_skill_results_for_llm for filtering tool results. "
                        "Using content as-is. This may result in higher token usage."
                    )
                except Exception as e:
                    # If filtering fails for any reason, use content as-is
                    logger.warning(
                        f"Failed to filter tool result using ignore_fields_for_inference: {e}. "
                        f"Using content as-is. This may result in higher token usage."
                    )
            
            plain_text_content = _sanitize_llm_content(
                plain_text_content,
                log_prefix=f"[LLM transform tool msg {idx}] ",
            )

            transformed_tool_message = {
                "role": "tool",
                "tool_call_id": tool_call_id,
                "content": plain_text_content
            }
            if msg.get("name"):
                transformed_tool_message["name"] = sanitize_text_simple(str(msg["name"]))
            transformed_messages.append(transformed_tool_message)
            continue
        
        # Handle assistant messages with tool_calls
        if role == "assistant" and "tool_calls" in msg:
            content_input = msg.get("content", "")
            plain_text_content = _extract_text_from_tiptap(content_input) if content_input else None
            
            assistant_msg = {
                "role": "assistant",
                "tool_calls": msg["tool_calls"]  # Preserve tool_calls structure
            }
            if plain_text_content:
                assistant_msg["content"] = _sanitize_assistant_history_content(
                    plain_text_content,
                    log_prefix=f"[LLM transform assistant tool msg {idx}] ",
                )
            transformed_messages.append(assistant_msg)
            continue
        
        # Handle regular user/assistant messages
        content_input = msg.get("content", "")
        # Clean answer recovery re-labels completed multimodal tool results as
        # evidence in user messages. Preserve canonical content blocks instead
        # of sending them through the TipTap text extractor (which drops lists).
        if isinstance(content_input, list) and all(
            isinstance(block, dict) and block.get("type") in {
                "text", "image_url", "input_image", "image", "file", "input_file", "document",
            }
            for block in content_input
        ):
            clean_blocks = _sanitize_llm_content(content_input, f"[LLM transform {role} msg {idx}] ")
            for block in clean_blocks:
                if block.get("type") == "text" and role == "assistant":
                    block["text"] = _sanitize_assistant_history_content(
                        block.get("text", ""), f"[LLM transform assistant msg {idx}] ",
                    )
            if role == "user" and msg.get("sender_name"):
                sender = sanitize_text_simple(str(msg["sender_name"]))
                clean_blocks.insert(0, {"type": "text", "text": format_sender_attributed_content("", sender)})
            transformed_messages.append({"role": role, "content": clean_blocks})
            continue
        plain_text_content = _extract_text_from_tiptap(content_input)
        if role == "assistant":
            plain_text_content = _sanitize_assistant_history_content(
                plain_text_content,
                log_prefix=f"[LLM transform {role} msg {idx}] ",
            )
        else:
            plain_text_content = sanitize_text_simple(
                plain_text_content,
                log_prefix=f"[LLM transform {role} msg {idx}] ",
            )
        sender_name = msg.get("sender_name")
        if role == "user" and sender_name:
            safe_sender_name = sanitize_text_simple(str(sender_name), log_prefix=f"[LLM transform sender {idx}] ")
            plain_text_content = format_sender_attributed_content(plain_text_content, safe_sender_name)
        
        # Always append the message, even if content is empty, to preserve message count
        # Empty messages might be important for maintaining conversation context
        transformed_messages.append({"role": role, "content": plain_text_content})
    
    return transformed_messages

class LLMPreprocessingCallResult(BaseModel):
    arguments: Optional[Dict[str, Any]] = None
    error_message: Optional[str] = None
    raw_provider_response_summary: Optional[Dict[str, Any]] = None
    usage_telemetry: Optional[Dict[str, Any]] = None


def _auxiliary_usage_telemetry(
    usage: Any, *, logical_model_id: str, route_id: str, server_model_id: str,
    tariff_snapshot: Optional[Dict[str, Any]], region: Optional[str],
) -> Dict[str, Any]:
    """Private, numeric supplier estimate for one auxiliary provider attempt."""
    fields: Dict[str, Any] = {
        "inference_host": route_id,
        "region": region,
        "tariff_snapshot": tariff_snapshot,
        "input_tokens": None, "uncached_input_tokens": None,
        "cache_read_input_tokens": None, "cache_creation_input_tokens": None,
        "output_tokens": None, "output_reasoning_tokens": None,
        "supplier_cost_usd": None, "supplier_cost_upper_bound_usd": None,
        "supplier_cost_complete": False, "supplier_upper_bound_complete": False,
    }
    if usage is None:
        return fields
    try:
        provider_kind = {
            "google_ai_studio": "google", "google": "google", "aws_bedrock": "bedrock",
            "groq": "openai", "openrouter": "openai", "cerebras": "openai", "hetzner": "openai",
            "openmates": "openai",
        }.get(route_id, route_id)
        frozen = tariff_snapshot
        normalized = normalize_provider_usage(
            usage, model_id=logical_model_id, provider_kind=provider_kind,
            inference_host=route_id, region=region,
            tariff_snapshot=frozen,
        )
        bucket = normalized.to_bucket()
        fields.update({
            "input_tokens": bucket["input_tokens"],
            "uncached_input_tokens": bucket["uncached_input_tokens"],
            "cache_read_input_tokens": bucket["cache_read_input_tokens"],
            "cache_creation_input_tokens": bucket["cache_creation_input_tokens"],
            "output_tokens": bucket["output_tokens"],
            "output_reasoning_tokens": bucket["output_reasoning_tokens"],
        })
        if frozen:
            estimate = calculate_cache_aware_supplier_cost(
                usage=bucket, model_pricing_details=frozen,
                inference_host=route_id, region=bucket.get("region"),
            )
            fields.update({
                "supplier_cost_usd": float(estimate["cost_usd"]),
                "supplier_cost_upper_bound_usd": (
                    float(estimate["cost_upper_bound_usd"])
                    if estimate["cost_upper_bound_usd"] is not None else None
                ),
                "supplier_cost_complete": estimate["complete"],
                "supplier_upper_bound_complete": estimate["upper_bound_complete"],
            })
    except Exception as exc:
        # Supplier telemetry must never turn a successful auxiliary response into a failure.
        logger.warning("Auxiliary usage accounting unavailable: %s", type(exc).__name__)
    return fields

async def call_preprocessing_llm(
    task_id: str,
    model_id: str,
    message_history: List[Dict[str, str]],
    tool_definition: Dict[str, Any],
    secrets_manager: Optional[SecretsManager] = None,
    user_app_settings_and_memories_metadata: Optional[Dict[str, List[str]]] = None,
    dynamic_context: Optional[Dict[str, Any]] = None,
    fallback_models: Optional[List[str]] = None,  # List of fallback model IDs to try if primary fails
    allow_retries: bool = True,
    reasoning_effort: Optional[str] = None,
    temperature: Optional[float] = None,
    observability_purpose: str = "preprocess",
    usage_callback: Optional[Callable[[Dict[str, Any]], None]] = None,
    max_output_tokens: Optional[int] = None,
    resolve_logical_fallbacks: bool = False,
    single_attempt_timeout_seconds: Optional[float] = None,
) -> LLMPreprocessingCallResult:
    # Background callers may own their retry schedule and need a longer single
    # request. Ordinary preprocessing retains its existing request/chain limits.
    if single_attempt_timeout_seconds is not None and (
        allow_retries is not False
        or isinstance(single_attempt_timeout_seconds, bool)
        or not isinstance(single_attempt_timeout_seconds, (int, float))
        or not 0 < single_attempt_timeout_seconds <= 30
        or not math.isfinite(single_attempt_timeout_seconds)
    ):
        raise ValueError(
            "single_attempt_timeout_seconds requires allow_retries=False "
            "and a finite positive number no greater than 30"
        )
    request_timeout_seconds = (
        single_attempt_timeout_seconds
        if single_attempt_timeout_seconds is not None else PREPROCESSING_TIMEOUT_SECONDS
    )
    total_timeout_seconds = (
        single_attempt_timeout_seconds
        if single_attempt_timeout_seconds is not None else PREPROCESSING_TOTAL_TIMEOUT_SECONDS
    )
    if reasoning_effort not in {None, "low", "medium", "high"}:
        raise ValueError("reasoning_effort must be one of: low, medium, high")
    if temperature is not None and (
        isinstance(temperature, bool)
        or not isinstance(temperature, (int, float))
        or not 0.0 <= temperature <= 2.0
    ):
        raise ValueError("temperature must be a number between 0.0 and 2.0")
    if max_output_tokens is not None and (
        isinstance(max_output_tokens, bool) or not isinstance(max_output_tokens, int)
        or max_output_tokens < 1
    ):
        raise ValueError("max_output_tokens must be a positive integer")

    logger.info(f"[{task_id}] LLM Utils: Calling preprocessing LLM {model_id}.")

    current_tool_definition = copy.deepcopy(tool_definition)
    if "function" in current_tool_definition and "description" in current_tool_definition["function"]:
        tool_desc = current_tool_definition["function"]["description"]
        
        app_data_placeholder = "{AVAILABLE_APP_SETTINGS_AND_MEMORIES}"
        if user_app_settings_and_memories_metadata:
            app_data_str = "; ".join([f"{app_id}: {', '.join(keys)}" for app_id, keys in user_app_settings_and_memories_metadata.items()])
            tool_desc = tool_desc.replace(app_data_placeholder, app_data_str if app_data_str else "No app settings or memories currently have data for this user.")
        else:
            tool_desc = tool_desc.replace(app_data_placeholder, "No app settings or memories currently have data for this user.")

        # Build the full set of placeholder→value substitutions so we can apply them
        # consistently to ALL string fields in the tool definition, not just function.description.
        all_substitutions: Dict[str, str] = {}
        if dynamic_context:
            for key, value in dynamic_context.items():
                if isinstance(value, list):
                    # Use newline separation for skill/focus lists that include descriptive hints,
                    # comma separation for simple identifier-only lists (categories, etc.)
                    has_hints = any(": " in str(item) for item in value)
                    separator = "\n" if has_hints else ", "
                    all_substitutions[key] = separator.join(map(str, value))
                else:
                    all_substitutions[key] = str(value)

        for key, value_str in all_substitutions.items():
            tool_desc = tool_desc.replace(f"{{{key}}}", value_str)
                
        current_tool_definition["function"]["description"] = tool_desc
        logger.debug(f"[{task_id}] LLM Utils: Preprocessing tool description updated: {tool_desc[:300]}...")

        # Also substitute placeholders in all parameter property descriptions.
        # Previously only function.description was substituted, meaning placeholders like
        # {USER_SYSTEM_LANGUAGE} in parameters.properties.title.description were sent to the
        # LLM as literal strings — giving it contradictory signals and causing it to ignore the
        # language instruction and default to the conversation language instead of the UI language.
        if all_substitutions:
            props = (
                current_tool_definition
                .get("function", {})
                .get("parameters", {})
                .get("properties", {})
            )
            for _prop_name, prop_def in props.items():
                if isinstance(prop_def.get("description"), str):
                    desc = prop_def["description"]
                    for key, value_str in all_substitutions.items():
                        desc = desc.replace(f"{{{key}}}", value_str)
                    prop_def["description"] = desc
    else:
        logger.warning(f"[{task_id}] LLM Utils: Preprocessing tool definition issue. Cannot inject dynamic context. Def: {current_tool_definition}")

    normalized_message_history = normalize_preprocessing_message_history(message_history)
    if len(normalized_message_history) != len(message_history):
        logger.warning(
            f"[{task_id}] LLM Utils: Dropped {len(message_history) - len(normalized_message_history)} "
            "trailing standardized error message(s) before preprocessing."
        )
    transformed_messages_for_llm = _transform_message_history_for_llm(normalized_message_history)

    # CRITICAL: Strip tool_calls from assistant messages and remove tool-role messages entirely.
    # The preprocessing LLM must only see plain user/assistant text conversation.
    # If previous assistant messages contained tool_calls (e.g., images-generate, web-search),
    # the preprocessing LLM may mimic those tool calls instead of calling the expected
    # 'analyze_request_properties' tool. This was observed in production where the LLM
    # called 'images-generate' instead of the preprocessing tool because the message history
    # contained a previous images-generate tool call.
    filtered_messages_for_llm = []
    tool_messages_stripped = 0
    tool_calls_stripped = 0
    for msg in transformed_messages_for_llm:
        if msg.get("role") == "tool":
            # Skip tool result messages entirely - preprocessing doesn't need them
            tool_messages_stripped += 1
            continue
        if msg.get("role") == "assistant" and "tool_calls" in msg:
            # Strip tool_calls from assistant messages, keep only the text content
            tool_calls_stripped += 1
            cleaned_msg = {"role": "assistant"}
            if msg.get("content"):
                cleaned_msg["content"] = msg["content"]
            else:
                # If assistant message had only tool_calls and no text content, skip it
                # to avoid sending an empty assistant message
                continue
            filtered_messages_for_llm.append(cleaned_msg)
            continue
        filtered_messages_for_llm.append(msg)
    
    if tool_messages_stripped > 0 or tool_calls_stripped > 0:
        logger.info(
            f"[{task_id}] LLM Utils: Stripped {tool_messages_stripped} tool-role message(s) and "
            f"{tool_calls_stripped} tool_calls from assistant message(s) for preprocessing. "
            f"Messages: {len(transformed_messages_for_llm)} -> {len(filtered_messages_for_llm)}"
        )
    transformed_messages_for_llm = filtered_messages_for_llm

    # Privacy-safe, constant-time request telemetry. Do not invoke a tokenizer on
    # the foreground path: loading its vocabulary added several seconds to cold
    # workers. Provider-reported exact usage is logged after a successful response.
    schema_characters = len(
        json.dumps(current_tool_definition, ensure_ascii=False, separators=(",", ":"))
    )
    history_characters = sum(
        len(str(message.get("content", ""))) for message in transformed_messages_for_llm
    )
    estimated_system_tokens = (schema_characters + 3) // 4
    estimated_user_tokens = (history_characters + 3) // 4
    logger.info(
        "[%s] LLM Utils: Preprocessing request footprint: "
        "estimated_input_tokens=%d, schema_tokens=%d, history_tokens=%d, history_messages=%d",
        task_id,
        estimated_system_tokens + estimated_user_tokens,
        estimated_system_tokens,
        estimated_user_tokens,
        len(transformed_messages_for_llm),
    )

    def handle_response(response: Union[UnifiedMistralResponse, UnifiedGoogleResponse, UnifiedAnthropicResponse, UnifiedOpenAIResponse], expected_tool_name: str) -> LLMPreprocessingCallResult:
        current_raw_provider_response_summary = response.model_dump(
            exclude_none=True,
            exclude={"raw_response", "tool_calls_made", "direct_message_content"},
        )
        
        # Sanitize tool_calls_made to remove sensitive content (title, chat_summary, chat_tags)
        # Note: In production, detailed logs are skipped entirely (see SERVER_ENVIRONMENT check below).
        # This sanitization is for development logs to avoid logging user-generated content.
        sanitized_tool_calls = []
        if response.tool_calls_made:
            for tc in response.tool_calls_made:
                tc_dict = tc.model_dump()
                # Sanitize function_arguments_parsed if it contains sensitive fields
                if "function_arguments_parsed" in tc_dict and isinstance(tc_dict["function_arguments_parsed"], dict):
                    sanitized_args = tc_dict["function_arguments_parsed"].copy()
                    # Redact title (user-generated content)
                    if "title" in sanitized_args and isinstance(sanitized_args["title"], str):
                        sanitized_args["title"] = {"length": len(sanitized_args["title"]), "content": "[REDACTED_CONTENT]"}
                    # Redact chat_summary (user-generated content)
                    if "chat_summary" in sanitized_args and isinstance(sanitized_args["chat_summary"], str):
                        sanitized_args["chat_summary"] = {"length": len(sanitized_args["chat_summary"]), "content": "[REDACTED_CONTENT]"}
                    if (
                        observability_purpose == "early_chat_metadata"
                        and isinstance(sanitized_args.get("summary"), str)
                    ):
                        sanitized_args["summary"] = {
                            "length": len(sanitized_args["summary"]),
                            "content": "[REDACTED_CONTENT]",
                        }
                    # Redact chat_tags (user-generated content)
                    if "chat_tags" in sanitized_args and isinstance(sanitized_args["chat_tags"], list):
                        sanitized_args["chat_tags"] = {"count": len(sanitized_args["chat_tags"]), "content": "[REDACTED_CONTENT]"}
                    if "category" in sanitized_args and isinstance(sanitized_args["category"], str):
                        sanitized_args["category"] = "[REDACTED_CONTENT]"
                    if "icon" in sanitized_args and isinstance(sanitized_args["icon"], str):
                        sanitized_args["icon"] = "[REDACTED_CONTENT]"
                    if "icon_names" in sanitized_args and isinstance(sanitized_args["icon_names"], list):
                        sanitized_args["icon_names"] = {
                            "count": len(sanitized_args["icon_names"]),
                            "content": "[REDACTED_CONTENT]",
                        }
                    if "injection_strings" in sanitized_args and isinstance(sanitized_args["injection_strings"], list):
                        sanitized_args["injection_strings"] = {
                            "count": len(sanitized_args["injection_strings"]),
                            "content": "[REDACTED_CONTENT]",
                        }
                    if "decisions" in sanitized_args and isinstance(sanitized_args["decisions"], list):
                        # Span evidence can quote private mail/documents. Retain
                        # diagnostics without copying that source text into logs.
                        sanitized_args["decisions"] = {
                            "count": len(sanitized_args["decisions"]),
                            "content": "[REDACTED_CONTENT]",
                        }
                    if (
                        observability_purpose == "chat_direction_review"
                        and isinstance(sanitized_args.get("instruction"), str)
                    ):
                        # A correction can repeat private goal or Task context. This
                        # copy is for dev logging only; delivery uses the original.
                        sanitized_args["instruction"] = {
                            "length": len(sanitized_args["instruction"]),
                            "content": "[REDACTED_CONTENT]",
                        }
                    tc_dict["function_arguments_parsed"] = sanitized_args
                # Also sanitize function_arguments_raw if it's a string that might contain sensitive data
                if "function_arguments_raw" in tc_dict and isinstance(tc_dict["function_arguments_raw"], str):
                    # For raw JSON strings, we can't easily parse and sanitize, so just mark it
                    tc_dict["function_arguments_raw"] = "[REDACTED_RAW_ARGS]"
                sanitized_tool_calls.append(tc_dict)
        
        log_output_extra = {
            "task_id": task_id, "success": response.success, "error_message": response.error_message,
            "tool_calls_made": sanitized_tool_calls if sanitized_tool_calls else None,
            "raw_provider_response_summary": current_raw_provider_response_summary, "event_type": "llm_preprocessing_output"
        }
        if os.getenv("SERVER_ENVIRONMENT") == "development":
            logger.info(f"[{task_id}] Preprocessing LLM call output", extra=log_output_extra)
        else:
            logger.info(f"[{task_id}] Preprocessing LLM call completed. Success: {response.success}. Detailed logging skipped.")

        if response.success and response.tool_calls_made:
            for tool_call in response.tool_calls_made:
                # Some LLM providers (e.g., Groq) may prefix function names with namespaces like "functions."
                # We match both exact names and names with common prefixes to handle this
                function_name = tool_call.function_name
                name_matches = (
                    function_name == expected_tool_name or 
                    function_name == f"functions.{expected_tool_name}" or
                    function_name.endswith(f".{expected_tool_name}")
                )
                
                if name_matches:
                    if function_name != expected_tool_name:
                        logger.debug(
                            f"[{task_id}] Tool call used prefixed name '{function_name}' "
                            f"instead of expected '{expected_tool_name}'. Accepting as match."
                        )
                    if tool_call.parsing_error:
                        err_msg = f"Failed to parse arguments for tool '{expected_tool_name}': {tool_call.parsing_error}"
                        return LLMPreprocessingCallResult(error_message=err_msg, raw_provider_response_summary=current_raw_provider_response_summary)
                    return LLMPreprocessingCallResult(arguments=tool_call.function_arguments_parsed, raw_provider_response_summary=current_raw_provider_response_summary)
            
            # Log detailed information about what tools were actually called
            actual_tool_names = [tc.function_name for tc in response.tool_calls_made if hasattr(tc, "function_name")]
            err_msg_tool_not_found = (
                f"Expected tool '{expected_tool_name}' not found in tool calls. "
                f"Actual tool calls made: {actual_tool_names}. "
                f"This indicates the LLM called a different tool than expected, possibly due to previous tool calls in message history."
            )
            logger.error(
                f"[{task_id}] Preprocessing LLM called wrong tool. "
                f"Expected: '{expected_tool_name}'. "
                f"Actual: {actual_tool_names}. "
                f"This may be caused by previous tool calls in message history confusing the LLM."
            )
            return LLMPreprocessingCallResult(error_message=err_msg_tool_not_found, raw_provider_response_summary=current_raw_provider_response_summary)

        elif not response.success:
            err_msg_client_fail = f"Client call failed for preprocessing: {response.error_message}"
            return LLMPreprocessingCallResult(error_message=err_msg_client_fail, raw_provider_response_summary=current_raw_provider_response_summary)
        else:
            err_msg_no_tool_call = f"Preprocessing LLM ({model_id}) did not make the expected tool call."
            return LLMPreprocessingCallResult(error_message=err_msg_no_tool_call, raw_provider_response_summary=current_raw_provider_response_summary)

    expected_tool_name = current_tool_definition.get("function", {}).get("name")
    if not expected_tool_name:
        error_msg = "Preprocessing tool definition is missing function name."
        return LLMPreprocessingCallResult(error_message=error_msg)

    # Helper function to check provider health from cache
    async def _is_provider_unhealthy_preprocessing(provider_id: str) -> bool:
        """Check if provider is marked as unhealthy in cache."""
        try:
            cache_service = CacheService()
            cache_key = f"health_check:provider:{provider_id}"
            client = await cache_service.client
            if client:
                health_data_json = await client.get(cache_key)
                if health_data_json:
                    if isinstance(health_data_json, bytes):
                        health_data_json = health_data_json.decode('utf-8')
                    health_data = json.loads(health_data_json)
                    status = health_data.get("status", "unknown")
                    return status in {"unhealthy", "not_configured"}
        except Exception as e:
            logger.debug(f"[{task_id}] LLM Utils: Could not check health status for '{provider_id}': {e}. Proceeding with attempt.")
        return False  # If cache miss or error, proceed (don't block on missing health data)
    
    def _format_timeout_seconds(timeout_seconds: float) -> str:
        return f"{timeout_seconds:g}"

    preprocessing_started_at = asyncio.get_running_loop().time()

    def _remaining_preprocessing_budget_seconds() -> Optional[float]:
        if total_timeout_seconds <= 0:
            return None
        elapsed = asyncio.get_running_loop().time() - preprocessing_started_at
        return total_timeout_seconds - elapsed

    def _preprocessing_budget_exhausted_error() -> str:
        return (
            "Preprocessing retry budget exhausted after "
            f"{_format_timeout_seconds(total_timeout_seconds)}s"
        )

    # Helper function to call a single provider
    async def _call_single_provider(
        provider_model_id: str,
        is_last_provider: bool = False,
        timeout_seconds: Optional[float] = None,
        is_primary_model: bool = False,
    ) -> LLMPreprocessingCallResult:
        """Calls a single provider with the given model_id. Returns result with error if provider fails."""
        requested_model_id = provider_model_id
        provider_prefix = ""
        actual_model_id = provider_model_id
        
        # Check if model_id needs server resolution (e.g., alibaba provider)
        # If the provider has a default_server configured, resolve it and transform the model_id
        if "/" in provider_model_id:
            parts = provider_model_id.split("/", 1)
            temp_provider_prefix = parts[0]
            temp_actual_model_id = parts[1]
            
            # Resolve the logical primary model to its configured default server.
            # Fallback entries produced from provider YAML are already concrete
            # server/model pairs and must not be resolved back to the default
            # (notably google/* means Vertex when it is a Gemini server fallback).
            # Cross-provider logical fallbacks such as deepseek/* still need
            # resolution because they have no direct registered client.
            should_resolve_default = (
                is_primary_model or resolve_logical_fallbacks
                or temp_provider_prefix not in PROVIDER_CLIENT_REGISTRY
            )
            default_server_id, transformed_model_id = (
                resolve_default_server_from_provider_config(provider_model_id)
                if should_resolve_default
                else (None, None)
            )
            if default_server_id and transformed_model_id:
                logger.debug(f"[{task_id}] LLM Utils: Resolved default server '{default_server_id}' for preprocessing model '{provider_model_id}'. Using transformed model_id: '{transformed_model_id}'")
                # Update provider_model_id to use the transformed version with server prefix
                provider_model_id = transformed_model_id
                # Re-parse the transformed model_id
                if "/" in provider_model_id:
                    parts = provider_model_id.split("/", 1)
                    provider_prefix = parts[0]
                    actual_model_id = parts[1]
                else:
                    logger.warning(f"[{task_id}] LLM Utils: Transformed model_id '{provider_model_id}' does not contain a provider prefix.")
                    return LLMPreprocessingCallResult(error_message=f"Invalid transformed model_id format: '{provider_model_id}'")
            else:
                # No server resolution - use original provider
                provider_prefix = temp_provider_prefix
                actual_model_id = temp_actual_model_id
        else:
            logger.warning(f"[{task_id}] LLM Utils: model_id '{provider_model_id}' does not contain a provider prefix.")
            return LLMPreprocessingCallResult(error_message=f"Invalid model_id format: '{provider_model_id}'")
        
        # Check health status from cache before attempting.
        # Skip unhealthy providers unless this is the last available fallback —
        # the cache may be stale (e.g. provider recovered after transient blip) and
        # blocking user requests unconditionally causes worse outages than wasted
        # attempts. Main LLM path follows the same policy (see line ~1556).
        is_unhealthy = await _is_provider_unhealthy_preprocessing(provider_prefix)
        if is_unhealthy and not is_last_provider:
            return LLMPreprocessingCallResult(error_message=f"Provider '{provider_prefix}' is marked as unhealthy in cache")
        if is_unhealthy and is_last_provider:
            logger.warning(
                f"[{task_id}] LLM Utils: Provider '{provider_prefix}' is marked unhealthy but it's the "
                f"last available fallback — attempting anyway."
            )

        try:
            # Sanitize tool definition for provider-agnostic compatibility (remove min/max from integer schemas)
            # This ensures all providers receive sanitized tools regardless of their mapping function
            sanitized_tool_definition = current_tool_definition.copy()
            if "function" in sanitized_tool_definition and "parameters" in sanitized_tool_definition["function"]:
                sanitized_tool_definition["function"] = sanitized_tool_definition["function"].copy()
                sanitized_tool_definition["function"]["parameters"] = _sanitize_schema_for_llm_providers(
                    sanitized_tool_definition["function"]["parameters"]
                )
            
            # Use dynamic registry - no hardcoded provider names!
            provider_client = _get_provider_client(provider_prefix)
            
            if provider_client:
                # Call the provider client dynamically - all have same signature
                # Pass sanitized tool definition to ensure provider-agnostic behavior
                # Wrap with a bounded preprocessing timeout so overloaded providers fall through to fallback.
                try:
                    provider_request_kwargs = {
                        "task_id": task_id,
                        "model_id": actual_model_id,
                        "messages": transformed_messages_for_llm,
                        "secrets_manager": secrets_manager,
                        "tools": [sanitized_tool_definition],
                        "tool_choice": "required",
                        "stream": False,
                    }
                    # The outer preprocessing chain owns retries and its shared
                    # deadline. Disable nested SDK retries so one logical attempt
                    # cannot multiply RPM or silently consume the fallback budget.
                    if provider_prefix == "groq":
                        provider_request_kwargs["max_retries"] = 0
                    if provider_prefix in {"groq", "inception"} and reasoning_effort:
                        provider_request_kwargs["reasoning_effort"] = reasoning_effort
                    if provider_prefix == "mistral":
                        provider_request_kwargs["catalog_model_id"] = requested_model_id
                    if temperature is not None:
                        provider_request_kwargs["temperature"] = temperature
                    if max_output_tokens is not None:
                        provider_request_kwargs["max_tokens"] = max_output_tokens
                    effective_timeout = request_timeout_seconds
                    if timeout_seconds is not None:
                        effective_timeout = min(request_timeout_seconds, max(0.0, timeout_seconds))
                    if effective_timeout <= 0:
                        return LLMPreprocessingCallResult(error_message=_preprocessing_budget_exhausted_error())

                    # A concrete host fallback still belongs to the original logical
                    # model; a cross-model fallback owns its own catalog tariff.
                    configured_routes = resolve_fallback_servers_from_provider_config(model_id)
                    attempt_model_id = (
                        model_id if is_primary_model or requested_model_id in configured_routes
                        else requested_model_id
                    )
                    attempt_region = _configured_server_region(
                        attempt_model_id, provider_prefix, actual_model_id,
                    )
                    attempt_pricing = config_manager.get_model_pricing(
                        *attempt_model_id.split("/", 1),
                        inference_host=provider_prefix, region=attempt_region,
                    )
                    attempt_tariff = (
                        _snapshot_for_customer_scope(attempt_pricing, cache_pricing_enabled=False)
                        if attempt_pricing else None
                    )
                    if provider_prefix == "openrouter":
                        provider_request_kwargs["catalog_model_id"] = attempt_model_id
                    try:
                        supplier_hold = await reserve_supplier_attempt(
                            attempt_id=uuid.uuid4().hex, host=provider_prefix,
                            pricing=attempt_pricing, region=attempt_region, credit_only=False,
                            max_tokens=provider_request_kwargs.get("max_tokens"),
                        )
                    except (BillingError, ProviderSpendError):
                        return LLMPreprocessingCallResult(
                            error_message="Provider credit or budget admission unavailable",
                        )
                    if supplier_hold and provider_prefix == "google_ai_studio":
                        provider_request_kwargs["request_attempts"] = 1
                    provider_started_at = asyncio.get_running_loop().time()
                    response = await asyncio.wait_for(
                        provider_client(**provider_request_kwargs),
                        timeout=effective_timeout
                    )
                    provider_elapsed_seconds = asyncio.get_running_loop().time() - provider_started_at
                    usage = getattr(response, "usage", None)
                    if supplier_hold and usage is not None:
                        normalized_supplier_usage = normalize_provider_usage(
                            usage, model_id=attempt_model_id, inference_host=provider_prefix,
                            region=attempt_region, tariff_snapshot=attempt_tariff,
                        )
                        await supplier_hold.settle(normalized_supplier_usage.to_bucket())
                    usage_data = usage.model_dump(exclude_none=True) if hasattr(usage, "model_dump") else usage if isinstance(usage, dict) else {}
                    provider_input_tokens = (
                        usage_data.get("prompt_token_count")
                        or usage_data.get("prompt_tokens")
                        or usage_data.get("input_tokens")
                        or 0
                    )
                    provider_output_tokens = (
                        usage_data.get("candidates_token_count")
                        or usage_data.get("completion_tokens")
                        or usage_data.get("output_tokens")
                        or 0
                    )
                    logger.info(
                        "[%s] LLM Utils: Preprocessing provider completed: "
                        "provider=%s, elapsed_seconds=%.3f, input_tokens=%d, output_tokens=%d, success=%s",
                        task_id,
                        provider_model_id,
                        provider_elapsed_seconds,
                        provider_input_tokens,
                        provider_output_tokens,
                        bool(getattr(response, "success", False)),
                    )
                    result = handle_response(response, expected_tool_name)
                    result.usage_telemetry = _auxiliary_usage_telemetry(
                        usage, logical_model_id=attempt_model_id, route_id=provider_prefix,
                        server_model_id=actual_model_id, tariff_snapshot=attempt_tariff,
                        region=attempt_region,
                    )
                    result.usage_telemetry["model_id"] = requested_model_id
                    if usage is not None and usage_callback is not None:
                        try:
                            usage_callback(dict(result.usage_telemetry))
                        except Exception as usage_error:
                            logger.warning("Auxiliary usage callback failed: %s", type(usage_error).__name__)
                    return result
                except asyncio.TimeoutError:
                    remaining_budget = _remaining_preprocessing_budget_seconds()
                    if remaining_budget is not None and remaining_budget <= 0:
                        return LLMPreprocessingCallResult(error_message=_preprocessing_budget_exhausted_error())
                    return LLMPreprocessingCallResult(
                        error_message=(
                            "Request timeout after "
                            f"{_format_timeout_seconds(effective_timeout)}s"
                        )
                    )
            
            # No provider found
            err_msg_no_provider = (
                f"No provider client found for preprocessing model_id: '{provider_model_id}'. "
                f"Provider prefix: '{provider_prefix}'. "
                f"Available providers: {sorted(PROVIDER_CLIENT_REGISTRY.keys())}"
            )
            return LLMPreprocessingCallResult(error_message=err_msg_no_provider)
        except Exception as e:
            # Catch any unexpected exceptions from provider calls
            logger.error(f"[{task_id}] LLM Utils: Exception calling provider {provider_model_id}: {e}", exc_info=True)
            return LLMPreprocessingCallResult(error_message=f"Exception calling provider {provider_model_id}: {str(e)}")

    # Determine if an error is retryable (should try fallback)
    def is_retryable_error(error_message: Optional[str]) -> bool:
        """Check if error is retryable (e.g., 429, 503, timeout, service unavailable).

        Wrong-tool errors (LLM called a skill tool instead of analyze_request_properties)
        are also retryable — this is a provider-specific model hallucination and a different
        provider may handle the prompt correctly. See docs/architecture/ai-preprocessing.md.
        """
        if not error_message:
            return False
        error_lower = error_message.lower()
        # Billing/payment errors ALWAYS trigger fallback — a different provider won't have the
        # same billing issue. Check these BEFORE non-retryable indicators because some billing
        # responses include "unauthorized" or "bad request" in the body which would otherwise
        # short-circuit the check.
        billing_indicators = [
            "402", "payment required", "insufficient", "quota exceeded",
            "billing", "credits", "subscription",
        ]
        if any(indicator in error_lower for indicator in billing_indicators):
            return True
        # Auth errors (401/unauthorized): the API key for THIS provider is invalid, expired,
        # or suspended. A different fallback provider has its own key and may work fine.
        # Always retry with fallback — same logic as billing errors.
        auth_indicators = ["401", "unauthorized"]
        if any(indicator in error_lower for indicator in auth_indicators):
            return True
        # Mistral rejects malformed histories whose final message is not a user turn.
        # Preprocessing can recover by trying normalized history/fallback providers.
        if "expected last role user" in error_lower:
            return True
        # Non-retryable errors: 400 (bad request) — the request itself is malformed,
        # sending the same request to another provider won't help.
        non_retryable_indicators = ["bad request", "400"]
        if any(indicator in error_lower for indicator in non_retryable_indicators):
            return False
        # Retryable errors: 429 (rate limit - try another provider!), 503, 502, 504, 500,
        # 404, timeout, service unavailable, unhealthy, missing API key
        retryable_indicators = [
            "429", "rate limit", "resource exhausted", "too many requests",  # Rate limiting - definitely retry with fallback
            "503", "502", "504", "500", "404", "timeout", "service unavailable", "unreachable_backend",
            "connection", "unhealthy", "http error", "api key", "failed to retrieve",
            "not found", "timeouterror",
            # Wrong-tool: model called a different tool than expected (e.g., hallucinated a skill
            # tool call instead of analyze_request_properties). This is a provider-specific model
            # failure — a different provider may succeed. Always retry with fallback.
            "not found in tool calls. actual tool calls made:",
            # Successful transport with no required output is also a provider failure.
            # Try the next configured provider within the existing deadline; callers
            # that disable retries (such as output-safety scans) still return above.
            "did not make the expected tool call",
        ]
        return any(indicator in error_lower for indicator in retryable_indicators)

    # Try primary provider once, then configured fallbacks. The bounded chain owns
    # recovery; repeating the same provider would spend extra RPM and delay a known
    # independent fallback.
    # Self-hosted instances route hosts without a credential through OpenRouter
    # when that is the key they have (backend/apps/ai/utils/self_host_routes.py).
    await self_host_routes.refresh_configured_servers(secrets_manager)
    primary_route, fallback_models = self_host_routes.adapt_primary_and_fallbacks(
        model_id, fallback_models, log_prefix=f"[{task_id}] LLM Utils:",
    )
    providers_to_try = [primary_route]
    if fallback_models:
        providers_to_try.extend(fallback_models)

    attempted_providers = []
    last_error = None
    budget_exhausted_error: Optional[str] = None

    for provider_idx, provider_model_id in enumerate(providers_to_try):
        attempts_for_this_provider = 1
        is_last_provider = (provider_idx == len(providers_to_try) - 1)

        attempt = 0
        while attempt < attempts_for_this_provider:
            remaining_budget_seconds = _remaining_preprocessing_budget_seconds()
            if remaining_budget_seconds is not None and remaining_budget_seconds <= 0:
                budget_exhausted_error = _preprocessing_budget_exhausted_error()
                last_error = budget_exhausted_error
                logger.warning(
                    f"[{task_id}] LLM Utils: {budget_exhausted_error}; "
                    "skipping remaining preprocessing providers."
                )
                break

            attempt += 1
            attempted_providers.append(provider_model_id)
            logger.info(
                f"[{task_id}] LLM Utils: Attempting preprocessing with provider: {provider_model_id} "
                f"(attempt {len(attempted_providers)}/{len(providers_to_try)})"
            )

            # Reserve a share of the existing deadline for each configured fallback.
            # Otherwise two slow providers can consume the entire chain's budget.
            # Retry-disabled callers retain their original single-attempt allowance.
            attempt_budget_seconds = remaining_budget_seconds
            if allow_retries and attempt_budget_seconds is not None:
                remaining_providers = len(providers_to_try) - provider_idx
                attempt_budget_seconds /= remaining_providers

            with ai_provider_span(observability_purpose) as provider_span:
                provider_call = _call_single_provider(
                    provider_model_id,
                    is_last_provider=is_last_provider,
                    timeout_seconds=attempt_budget_seconds,
                    is_primary_model=provider_idx == 0,
                )
                if single_attempt_timeout_seconds is not None:
                    # Bound provider setup/health checks as well as the request;
                    # this independent deadline also survives a slow adapter.
                    try:
                        result = await asyncio.wait_for(
                            provider_call, timeout=remaining_budget_seconds,
                        )
                    except asyncio.TimeoutError:
                        result = LLMPreprocessingCallResult(
                            error_message=_preprocessing_budget_exhausted_error(),
                        )
                else:
                    result = await provider_call
                telemetry = result.usage_telemetry or {}
                provider_span.set_attribute("ai.aux_input_tokens", telemetry.get("input_tokens") or 0)
                provider_span.set_attribute("ai.aux_output_tokens", telemetry.get("output_tokens") or 0)
                provider_span.set_attribute("ai.aux_supplier_cost_complete", bool(telemetry.get("supplier_cost_complete")))
                provider_span.set_attribute("ai.aux_supplier_upper_bound_complete", bool(telemetry.get("supplier_upper_bound_complete")))
                if telemetry.get("supplier_cost_usd") is not None:
                    provider_span.set_attribute("ai.aux_supplier_cost_usd", telemetry["supplier_cost_usd"])
                if telemetry.get("supplier_cost_upper_bound_usd") is not None:
                    provider_span.set_attribute("ai.aux_supplier_cost_upper_bound_usd", telemetry["supplier_cost_upper_bound_usd"])
            logger.info("LLM_AUX_COST %s", json.dumps({
                "task_id": task_id, "purpose": observability_purpose,
                "model_id": model_id,
                "route": (result.usage_telemetry or {}).get("inference_host") or provider_model_id.split("/", 1)[0],
                "success": result.arguments is not None and not result.error_message,
                **(result.usage_telemetry or {}),
            }, sort_keys=True))

            # Success — return immediately.
            # Note: result.arguments can be an empty dict {} which is falsy, so check None explicitly.
            if result.arguments is not None and not result.error_message:
                logger.info(f"[{task_id}] LLM Utils: Preprocessing succeeded with provider: {provider_model_id}")
                return result

            if result.error_message and result.error_message.startswith("Preprocessing retry budget exhausted"):
                budget_exhausted_error = result.error_message
                last_error = result.error_message
                logger.warning(
                    f"[{task_id}] LLM Utils: {budget_exhausted_error}; "
                    "stopping preprocessing fallback attempts."
                )
                break

            if not allow_retries:
                return result

            # Non-retryable error (e.g. 401, 400) — stop all retries immediately.
            if result.error_message and not is_retryable_error(result.error_message):
                logger.warning(
                    f"[{task_id}] LLM Utils: Provider {provider_model_id} failed with non-retryable error: "
                    f"{result.error_message}. Not trying fallbacks."
                )
                return result

            # Any retryable error moves directly to the next independent provider.
            last_error = result.error_message
            logger.warning(
                f"[{task_id}] LLM Utils: Provider {provider_model_id} failed "
                f"(attempt {attempt}): {result.error_message}. Trying next provider..."
            )
            break  # exit inner while, advance to next provider

        if budget_exhausted_error:
            break

    # All providers (and same-provider retries) exhausted.
    attempted_summary = ", ".join(attempted_providers) if attempted_providers else "none"
    if budget_exhausted_error:
        error_summary = (
            f"{budget_exhausted_error}. "
            f"Attempted providers: {attempted_summary}. Last error: {last_error}"
        )
    else:
        error_summary = (
            f"All {len(providers_to_try)} provider(s) failed. "
            f"Attempted providers: {attempted_summary}. Last error: {last_error}"
        )
    logger.error(f"[{task_id}] LLM Utils: {error_summary}")
    return LLMPreprocessingCallResult(error_message=error_summary)


async def call_main_llm_stream(
    task_id: str,
    model_id: str,
    system_prompt: str,
    message_history: List[Dict[str, str]],
    temperature: float,
    secrets_manager: Optional[SecretsManager] = None,
    tools: Optional[List[Dict[str, Any]]] = None,
    tool_choice: Optional[str] = None,
    max_tokens: Optional[int] = None,
    recoverable_attempt: bool = False,
    stop_after_provider_failure: bool = False,
    cacheable_system_prefix: Optional[str] = None,
    prompt_cache_key: Optional[str] = None,
    pre_dispatch_admission: Optional[Callable[..., Awaitable[int]]] = None,
    customer_cache_pricing_enabled: bool = False,
    thinking_level: Optional[str] = None,
    requested_reasoning_level: Optional[str] = None,
    native_cache_context: Optional[Dict[str, Any]] = None,
    failed_servers_in_turn: Optional[set[str]] = None,
    private_logging: bool = False,
    first_substantive_timeout_seconds: Optional[float] = None,
    allowed_server_ids: Optional[set[str]] = None,
    blocked_server_ids: frozenset[str] = frozenset(),
    server_region_preference: str = "eu",
    on_reasoning_dispatch: Optional[Callable[[], Awaitable[None]]] = None,
    prefer_instant_voice: bool = False,
    final_model: bool = False,
    credit_direct_host: str | None = None,
    credit_customer_model: str | None = None,
) -> AsyncIterator[str]:
    # Anonymous accounting reserves one dispatched attempt at a time. Returning
    # failures to its caller preserves ambiguous holds and makes any retry earn
    # a separate reservation; a hidden server retry cannot look like clean EOF.
    if stop_after_provider_failure:
        recoverable_attempt = True
    log_prefix = f"[{task_id}] LLM Utils (Main Stream - {model_id}):"
    logger.info(f"{log_prefix} Preparing to call. Temp: {temperature}. Tools: {len(tools) if tools else 0}. Choice: {tool_choice}")

    transformed_user_assistant_messages = _transform_message_history_for_llm(message_history)
    sanitized_system_prompt = sanitize_text_simple(
        system_prompt,
        log_prefix=f"[{task_id}] LLM system prompt ",
    )
    sanitized_cacheable_prefix = None
    if cacheable_system_prefix:
        candidate = sanitize_text_simple(cacheable_system_prefix, log_prefix=f"[{task_id}] LLM cache prefix ")
        if sanitized_system_prompt.startswith(candidate):
            sanitized_cacheable_prefix = candidate
    llm_api_messages = [{"role": "system", "content": sanitized_system_prompt}] if sanitized_system_prompt else []
    llm_api_messages.extend(transformed_user_assistant_messages)

    # Sanitize tools for all providers (remove min/max from integer schemas)
    # This ensures provider-agnostic behavior - all providers get sanitized tools
    # Tools are sanitized here before being passed to any provider-specific mapping function
    sanitized_tools = None
    if tools:
        sanitized_tools = []
        for tool in tools:
            if not isinstance(tool, dict) or "function" not in tool:
                sanitized_tools.append(tool)
                continue
            
            # Create a copy of the tool
            sanitized_tool = tool.copy()
            sanitized_function = tool["function"].copy()
            
            # Sanitize the parameters schema (remove min/max for all providers)
            if "parameters" in sanitized_function:
                sanitized_function["parameters"] = _sanitize_schema_for_llm_providers(
                    sanitized_function["parameters"]
                )
            
            sanitized_tool["function"] = sanitized_function
            sanitized_tools.append(sanitized_tool)
        
        logger.debug(f"{log_prefix} Sanitized {len(sanitized_tools)} tool(s) for provider-agnostic compatibility (removed min/max from integer schemas)")

    # Log the exact input being sent to the LLM
    logger.info(f"{log_prefix} Message history transformation: {len(message_history)} input messages -> {len(transformed_user_assistant_messages)} transformed messages")
    if native_cache_context is not None or private_logging:
        logger.debug(
            "%s Provider payload prepared with native replay context; ordinary_history_messages=%d",
            log_prefix, len(llm_api_messages),
        )
    else:
        logger.debug(f"{log_prefix} Final payload being sent to LLM provider:\n"
                     f"System Prompt: {sanitized_system_prompt}\n"
                     f"Messages: {json.dumps(llm_api_messages, indent=2)}")

    # Validate that model_id is not None before processing
    if model_id is None:
        error_msg = f"{log_prefix} model_id is None. Cannot proceed with LLM call. This usually indicates preprocessing failed."
        logger.error(error_msg)
        raise ValueError(error_msg)

    # Store original model_id for fallback resolution and provider override resolution (needed for openrouter)
    original_model_id = model_id
    is_reasoning_model = _is_reasoning_model(original_model_id)
    reasoning_model_config = None
    if "/" in original_model_id:
        reasoning_provider_id, reasoning_model_suffix = original_model_id.split("/", 1)
        reasoning_provider = config_manager.get_provider_config(reasoning_provider_id) or {}
        reasoning_model_config = next((entry for entry in reasoning_provider.get("models", [])
                                       if isinstance(entry, dict) and entry.get("id") == reasoning_model_suffix), None)
    # Effort is independent of automatic-route provenance and resolved again for
    # each hosting server. Mercury's main-answer default never affects auxiliary
    # uses of its adapter (which retain their existing defaults).
    effective_requested_reasoning = normalize_reasoning_level(requested_reasoning_level)
    instant_mercury = (prefer_instant_voice and original_model_id == MERCURY_MODEL
                       and requested_reasoning_level in (None, "LOW"))
    if effective_requested_reasoning is None and original_model_id == MERCURY_MODEL:
        effective_requested_reasoning = "MEDIUM"

    def server_reasoning_parameters(provider: str, model: str) -> dict[str, str]:
        return resolve_reasoning_parameters(
            reasoning_model_config, provider, effective_requested_reasoning,
            prefer_instant_voice=instant_mercury and (provider, model) == ("inception", "mercury-3"),
        )
    
    # Resolve fallback servers from provider config (if any).
    # This enables per-model fallbacks (e.g., Google AI Studio -> OpenRouter) configured in provider YAML.
    fallback_servers = []
    if "/" in model_id:
        fallback_servers = resolve_fallback_servers_from_provider_config(model_id, server_region_preference)
        if fallback_servers:
            logger.info(f"{log_prefix} Resolved {len(fallback_servers)} fallback server(s) for model '{model_id}': {fallback_servers}")

    # Check if model_id needs server resolution (e.g., alibaba provider)
    # If the provider has a default_server configured, resolve it and transform the model_id
    if "/" in model_id:
        parts = model_id.split("/", 1)
        
        # Resolve default_server for any provider that defines it in provider YAML.
        # This allows routing "provider/model" to a concrete server like "openrouter/*" or "google_ai_studio/*".
        default_server_id, transformed_model_id = resolve_default_server_from_provider_config(model_id, server_region_preference)
        if default_server_id and transformed_model_id:
            logger.info(f"{log_prefix} Resolved default server '{default_server_id}' for model '{model_id}'. Using transformed model_id: '{transformed_model_id}'")
            model_id = transformed_model_id
            if "/" in model_id:
                parts = model_id.split("/", 1)
            else:
                logger.warning(f"{log_prefix} Transformed model_id '{model_id}' does not contain a provider prefix.")
        else:
            logger.debug(f"{log_prefix} No default_server resolution for '{model_id}'. Using provider routing.")
    else:
        logger.warning(f"{log_prefix} model_id '{model_id}' does not contain a provider prefix.")

    # Build list of servers to try: primary server + fallback servers
    servers_to_try = [model_id]
    if fallback_servers:
        servers_to_try.extend(fallback_servers)
        logger.info(f"{log_prefix} Will try {len(servers_to_try)} server(s): primary='{servers_to_try[0]}', fallbacks={servers_to_try[1:]}")
    # Permitted hosts filter the catalog routes first; a self-hosted instance then
    # carries the permitted ones over to OpenRouter (self_host_routes.py).
    if credit_direct_host:
        # A credited attempt may only use the catalogued provider endpoint.
        # Neither the self-host rewrite nor implicit OpenRouter applies.
        servers_to_try = [
            route for route in servers_to_try
            if route.split("/", 1)[0] == credit_direct_host
            and (allowed_server_ids is None or credit_direct_host in allowed_server_ids)
        ]
    else:
        await self_host_routes.refresh_configured_servers(secrets_manager)
        servers_to_try = self_host_routes.permit_then_adapt(
            original_model_id, servers_to_try, allowed_server_ids, log_prefix,
        )
    if blocked_server_ids:
        # Check the final hosting routes, including implicit fallbacks and
        # routes adapted for a self-hosted deployment.
        servers_to_try = [
            route for route in servers_to_try if route.split("/", 1)[0] not in blocked_server_ids
        ]
    if not servers_to_try:
        raise AllServersFailedError(original_model_id, [], "No permitted hosting route is available")
    if failed_servers_in_turn:
        skipped = [server for server in servers_to_try if server in failed_servers_in_turn]
        servers_to_try = [server for server in servers_to_try if server not in failed_servers_in_turn]
        if skipped:
            logger.info("%s Skipping server route(s) that already failed in this turn: %s", log_prefix, skipped)
    if not servers_to_try:
        raise AllServersFailedError(original_model_id, [], "All configured routes already failed in this turn")

    credit_tariff_metadata = {}
    if credit_direct_host and credit_customer_model:
        customer_host, customer_route = resolve_default_server_from_provider_config(
            credit_customer_model, server_region_preference,
        )
        customer_region = (
            _configured_server_region(credit_customer_model, customer_host, customer_route.split("/", 1)[1])
            if customer_host and customer_route else None
        )
        customer_pricing = config_manager.get_model_pricing(
            *credit_customer_model.split("/", 1), inference_host=customer_host, region=customer_region,
        )
        if not customer_pricing:
            raise AllServersFailedError(original_model_id, [], "Normal default customer tariff is unavailable")
        credit_tariff_metadata = {
            "credit_customer_model": credit_customer_model,
            "credit_customer_host": customer_host,
            "credit_customer_tariff": _snapshot_for_customer_scope(
                customer_pricing, cache_pricing_enabled=customer_cache_pricing_enabled,
            ),
        }

    def _mark_failed_server(server_model_id: str) -> None:
        if failed_servers_in_turn is not None:
            failed_servers_in_turn.add(server_model_id)

    # Determine if an error is retryable (should try fallback)
    def is_retryable_error(error_message: Optional[str]) -> bool:
        """Check if error is retryable (e.g., 429, 503, timeout, service unavailable, missing API key, 404)."""
        if not error_message:
            return False
        error_lower = error_message.lower()
        # Billing/payment errors ALWAYS trigger fallback — a different provider won't have the
        # same billing issue. Check these BEFORE non-retryable indicators because some billing
        # responses include "unauthorized" or "bad request" in the body which would otherwise
        # short-circuit the check.
        billing_indicators = [
            "402", "payment required", "insufficient", "quota exceeded",
            "billing", "credits", "subscription",
        ]
        if any(indicator in error_lower for indicator in billing_indicators):
            return True
        # Auth errors (401/unauthorized): the API key for THIS provider is invalid, expired,
        # or suspended. A different fallback provider has its own key and may work fine.
        # Always retry with fallback — same logic as billing errors.
        auth_indicators = ["401", "unauthorized"]
        if any(indicator in error_lower for indicator in auth_indicators):
            return True
        # Bedrock can reject multimodal requests with a 400 ValidationException for
        # provider-specific image handling. The same OpenAI-format message may still
        # succeed on the configured direct Anthropic fallback server.
        if "validationexception" in error_lower and "could not process image" in error_lower:
            return True
        # Gemini can finish a thinking stream with MALFORMED_FUNCTION_CALL when it
        # fails to emit valid tool-call JSON. This is provider/model-specific, so a
        # fallback server or model can still recover the request.
        if "malformed_function_call" in error_lower:
            return True

        # Non-retryable errors: 400 (bad request) - the request itself is malformed,
        # sending the same request to another provider won't help.
        # EXCEPTION: "thought signature is not valid" is a special 400 that CAN be fixed by stripping
        # stale thought signatures and retrying (handled separately via _is_thought_signature_error).
        non_retryable_indicators = ["bad request", "400"]
        if any(indicator in error_lower for indicator in non_retryable_indicators):
            return False
        # Retryable errors: 429 (rate limit - try another provider!), 503, 502, 504, 500, 404 (not found),
        # timeout, service unavailable, unreachable backend, missing API key, resource exhausted
        retryable_indicators = [
            "429", "rate limit", "resource exhausted", "too many requests",  # Rate limiting - definitely retry with fallback
            "503", "502", "504", "500", "404", "timeout", "service unavailable", "unreachable_backend",
            "connection", "api key", "failed to retrieve", "not found", "http error", "timeouterror"
        ]
        return any(indicator in error_lower for indicator in retryable_indicators)

    def _is_thought_signature_error(error_message: Optional[str]) -> bool:
        """Check whether Gemini rejected replayed thought-signature state.

        Signatures can be invalid because they were replayed through a different
        Google API surface or because the original provider no longer accepts
        them. The 400 can still recover through a configured non-Google server,
        which receives history with the Google-only signatures removed.
        """
        if not error_message:
            return False
        return "thought signature" in error_message.lower()

    def _strip_thought_signatures_from_messages(messages: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        """Return a copy of messages with all thought_signature fields removed.

        Gemini 3 thinking models attach a thought_signature to function call
        parts so native Google APIs can validate multi-turn sessions. Other
        providers must receive ordinary tool history without this Google-only
        signature or its API-surface affinity metadata.
        """
        stripped = []
        for msg in messages:
            msg_copy = dict(msg)
            if "tool_calls" in msg_copy and isinstance(msg_copy["tool_calls"], list):
                cleaned_tool_calls = []
                for tc in msg_copy["tool_calls"]:
                    tc_copy = dict(tc)
                    tc_copy.pop("thought_signature", None)
                    provider_state = tc_copy.get("provider_transport_state")
                    if (
                        isinstance(provider_state, dict)
                        and GOOGLE_THOUGHT_SIGNATURE_PROVIDER_STATE_KEY in provider_state
                    ):
                        tc_copy.pop("provider_transport_state", None)
                    cleaned_tool_calls.append(tc_copy)
                msg_copy["tool_calls"] = cleaned_tool_calls
            stripped.append(msg_copy)
        return stripped

    def _provider_prefix_from_server_model_id(server_model_id: str) -> str:
        return server_model_id.split("/", 1)[0] if "/" in server_model_id else ""

    def _accepts_stripped_thought_signatures(server_model_id: str) -> bool:
        provider_prefix = _provider_prefix_from_server_model_id(server_model_id)
        return provider_prefix not in NATIVE_GOOGLE_THOUGHT_SIGNATURE_PROVIDERS

    def _google_thought_signature_providers(messages: List[Dict[str, Any]]) -> set[str]:
        providers: set[str] = set()
        for message in messages:
            tool_calls = message.get("tool_calls")
            if not isinstance(tool_calls, list):
                continue
            for tool_call in tool_calls:
                if not isinstance(tool_call, dict) or not tool_call.get("thought_signature"):
                    continue
                provider_state = tool_call.get("provider_transport_state")
                if not isinstance(provider_state, dict):
                    continue
                provider_id = provider_state.get(GOOGLE_THOUGHT_SIGNATURE_PROVIDER_STATE_KEY)
                if provider_id in NATIVE_GOOGLE_THOUGHT_SIGNATURE_PROVIDERS:
                    providers.add(provider_id)
        return providers

    signature_providers = _google_thought_signature_providers(llm_api_messages)

    def _server_matches_google_thought_signatures(server_model_id: str) -> bool:
        provider_prefix = _provider_prefix_from_server_model_id(server_model_id)
        if provider_prefix not in NATIVE_GOOGLE_THOUGHT_SIGNATURE_PROVIDERS:
            return True
        # Untagged signatures predate affinity metadata. Preserve their legacy
        # behavior; newly emitted signatures always identify their API surface.
        if not signature_providers:
            return True
        return signature_providers == {provider_prefix}

    # A tool-loop follow-up whose history carries Gemini thought signatures can only
    # run on the API surface that minted them: when exactly one route remains, a
    # first-chunk timeout has no failover target and just ends the turn answer-only,
    # so that sole route gets the longer sole-route first-chunk timeout.
    sole_signature_route = bool(signature_providers) and sum(
        1 for server in servers_to_try if _server_matches_google_thought_signatures(server)
    ) == 1

    def _messages_for_server(server_model_id: str) -> List[Dict[str, Any]]:
        # A self-hosted server's OpenMates cloud route forwards Gemini thought signatures
        # to the cloud, which replays them to Google; stripping them there breaks the turn.
        messages = (
            _strip_thought_signatures_from_messages(llm_api_messages)
            if _accepts_stripped_thought_signatures(server_model_id)
            and _provider_prefix_from_server_model_id(server_model_id) not in SIGNATURE_FORWARDING_PROVIDERS
            else llm_api_messages
        )
        if _provider_prefix_from_server_model_id(server_model_id) == "mistral":
            return messages
        # Mistral reasoning is native replay state, never another provider's input.
        prepared = copy.deepcopy(messages)
        for message in prepared:
            for call in message.get("tool_calls") or []:
                state = call.get("provider_transport_state")
                if isinstance(state, dict) and MISTRAL_THINKING_STATE_KEY in state:
                    call.pop("provider_transport_state")
        return prepared

    # Flag: have we already stripped thought signatures and retried for this call?
    # We only do this once to avoid an infinite retry loop.
    thought_signatures_stripped = False

    async def _retry_with_stripped_thought_signatures(
        stripped_messages: List[Dict[str, Any]],
        retry_servers: List[str],
    ):
        """
        Shared helper for ThoughtSigRetry path.

        Called after a Gemini "Thought signature is not valid" error.
        Iterates over retry_servers (ordered so that OpenRouter comes first,
        because Google AI Studio and Vertex AI both reject stripped signatures
        with a *different* error, while OpenRouter handles them correctly).

        Yields paragraphs from the first server that succeeds; logs and
        continues to the next server on failure.

        Architecture note: thought_signature errors are specific to native
        Gemini tool history. Stripping the signature turns the call into an
        ordinary history entry which OpenRouter accepts. Trying AI Studio or
        Vertex is not valid once the signature has been stripped.
        """
        # Re-order so OpenRouter entries come before other compatible servers.
        # Native Google servers reject stripped signatures, so do not retry them
        # after we have stripped Gemini-specific thought_signature metadata.
        retry_servers = [s for s in retry_servers if _accepts_stripped_thought_signatures(s)]
        if not retry_servers:
            logger.warning(
                f"{log_prefix} [ThoughtSigRetry] No compatible servers accept stripped "
                "thought signatures; deferring to model fallback."
            )
            raise AllServersFailedError(
                original_model_id,
                [],
                "No compatible servers accept stripped thought signatures",
            )

        # Re-order so OpenRouter entries come before other compatible servers.
        openrouter_servers = [s for s in retry_servers if s.split("/", 1)[0] == "openrouter"]
        other_servers = [s for s in retry_servers if s.split("/", 1)[0] != "openrouter"]
        ordered_servers = openrouter_servers + other_servers

        if openrouter_servers:
            logger.info(
                f"{log_prefix} [ThoughtSigRetry] Re-ordered server list to try OpenRouter first "
                f"(OpenRouter handles stripped signatures; Google servers reject them). "
                f"Order: {[s.split('/')[0] for s in ordered_servers]}"
            )

        for _retry_server_model_id in ordered_servers:
            _retry_provider_prefix = (
                _retry_server_model_id.split("/", 1)[0] if "/" in _retry_server_model_id else ""
            )
            _retry_actual_model_id = (
                _retry_server_model_id.split("/", 1)[1] if "/" in _retry_server_model_id else _retry_server_model_id
            )
            _retry_client = _get_provider_client(_retry_provider_prefix)
            if not _retry_client:
                logger.warning(
                    f"{log_prefix} [ThoughtSigRetry] No client for '{_retry_server_model_id}'; skipping."
                )
                continue
            _retry_input = {
                "task_id": task_id,
                "model_id": _retry_actual_model_id,
                "messages": stripped_messages,
                "temperature": temperature,
                "tools": sanitized_tools,
                "tool_choice": tool_choice,
                "max_tokens": max_tokens,
                "stream": True,
            }
            _retry_thinking_level = _google_profile_thinking_level(
                original_model_id, _retry_server_model_id, thinking_level,
            )
            if _retry_thinking_level:
                _retry_input["thinking_level"] = _retry_thinking_level
            _retry_input.update(server_reasoning_parameters(_retry_provider_prefix, _retry_actual_model_id))
            _retry_attempt_id = uuid.uuid4().hex
            _retry_region = _configured_server_region(
                original_model_id, _retry_provider_prefix, _retry_actual_model_id,
            )
            _retry_pricing = config_manager.get_model_pricing(
                *original_model_id.split("/", 1),
                inference_host=_retry_provider_prefix, region=_retry_region,
            ) if "/" in original_model_id else None
            _retry_tariff = (
                _snapshot_for_customer_scope(_retry_pricing, cache_pricing_enabled=customer_cache_pricing_enabled)
                if _retry_pricing else None
            )
            if (_retry_provider_prefix in {"anthropic", "aws_bedrock"}
                    and sanitized_cacheable_prefix
                    and _cache_checkpoint_allowed(_retry_tariff, _retry_provider_prefix)):
                _retry_input["cacheable_system_prefix"] = sanitized_cacheable_prefix
            if (_retry_provider_prefix == "openai" and sanitized_cacheable_prefix
                    and _cache_checkpoint_allowed(_retry_tariff, "openai")):
                _retry_input["cacheable_system_prefix"] = sanitized_cacheable_prefix
            if _retry_provider_prefix == "google_ai_studio" and sanitized_cacheable_prefix:
                _retry_input["cacheable_system_prefix"] = sanitized_cacheable_prefix
            if _retry_provider_prefix in {"mistral", "baseten", "openrouter", "together", "cerebras"} and prompt_cache_key:
                _retry_input["prompt_cache_key"] = prompt_cache_key
            if _retry_provider_prefix == "openrouter":
                _retry_input["catalog_model_id"] = original_model_id
            if _retry_provider_prefix == "mistral":
                _retry_input["catalog_model_id"] = original_model_id
            if pre_dispatch_admission is not None:
                admitted_limit = await pre_dispatch_admission(
                    _retry_server_model_id, _retry_input["max_tokens"],
                    tariff_snapshot=_retry_tariff, region=_retry_region,
                )
                if (isinstance(admitted_limit, bool) or not isinstance(admitted_limit, int)
                        or admitted_limit <= 0 or (_retry_input["max_tokens"] is not None
                                                 and admitted_limit > _retry_input["max_tokens"])):
                    raise RuntimeError("Provider admission returned an invalid output limit")
                _retry_input["max_tokens"] = admitted_limit
            # The normal attempt loop owns debits for managed routes. The
            # stripped-signature recovery path cannot make an unmanaged retry.
            if spend_managed(_retry_provider_prefix):
                continue
            try:
                logger.info(
                    f"{log_prefix} [ThoughtSigRetry] Retrying '{_retry_server_model_id}' "
                    f"without thought signatures."
                )
                _retry_stream = await _retry_client(secrets_manager=secrets_manager, **_retry_input)
                if hasattr(_retry_stream, '__aiter__'):
                    _first_chunk_to = get_first_chunk_timeout_seconds(is_reasoning=is_reasoning_model)
                    _inter_chunk_to = get_inter_chunk_timeout_seconds(is_reasoning=is_reasoning_model)
                    _retry_timeout_stream = stream_with_first_chunk_timeout(
                        _retry_stream, _first_chunk_to, _inter_chunk_to
                    )
                    # IMPORTANT: Stream chunks exactly as they arrive from provider.
                    # Paragraph aggregation is handled in main_processor so non-text
                    # chunks and incurred usage stay visible to the caller.
                    async for _retry_chunk in _retry_timeout_stream:
                        if _is_usage_chunk(_retry_chunk):
                            _retry_chunk = _tag_main_usage(
                                _retry_chunk, model_id=original_model_id,
                                server_id=_retry_provider_prefix, attempt_id=_retry_attempt_id,
                                tariff_snapshot=_retry_tariff,
                                region=_retry_region,
                            )
                        yield _retry_chunk
                    logger.info(
                        f"{log_prefix} [ThoughtSigRetry] Retry succeeded on '{_retry_server_model_id}'."
                    )
                    return
                else:
                    logger.warning(
                        f"{log_prefix} [ThoughtSigRetry] Expected stream but got "
                        f"{type(_retry_stream)} from '{_retry_server_model_id}'."
                    )
                    continue
            except Exception as _retry_err:
                logger.error(
                    f"{log_prefix} [ThoughtSigRetry] Retry on '{_retry_server_model_id}' "
                    f"failed: {_retry_err}",
                    exc_info=True,
                )
                continue
        # All retry servers failed
        logger.error(
            f"{log_prefix} [ThoughtSigRetry] All servers failed after stripping thought signatures."
        )
        raise AllServersFailedError(
            original_model_id,
            [s for s in servers_to_try],
            "All servers failed after stripping thought signatures"
        )

    # Helper function to check provider health from cache
    async def _is_provider_unhealthy(provider_id: str) -> bool:
        """Check if provider is marked as unhealthy in cache."""
        try:
            cache_service = CacheService()
            cache_key = f"health_check:provider:{provider_id}"
            client = await cache_service.client
            if client:
                health_data_json = await client.get(cache_key)
                if health_data_json:
                    if isinstance(health_data_json, bytes):
                        health_data_json = health_data_json.decode('utf-8')
                    health_data = json.loads(health_data_json)
                    status = health_data.get("status", "unknown")
                    return status in {"unhealthy", "not_configured"}
        except Exception as e:
            logger.debug(f"{log_prefix} Could not check health status for '{provider_id}': {e}. Proceeding with attempt.")
        return False  # If cache miss or error, proceed (don't block on missing health data)
    
    # Try each server in order until one succeeds
    attempted_servers = []
    last_error = None
    # Track whether any content has been yielded to the consumer.
    # If no content was yielded, we raise AllServersFailedError so the caller
    # (main_processor) can attempt model-level fallback.
    # If content was already partially yielded, we can't un-yield it, so we
    # yield a sentinel error marker instead.
    _any_content_yielded = False
    
    for server_model_id in servers_to_try:
        if failed_servers_in_turn is not None and server_model_id in failed_servers_in_turn:
            logger.info("%s Skipping route that failed earlier in this turn: %s", log_prefix, server_model_id)
            continue
        attempted_servers.append(server_model_id)
        attempt_log_prefix = f"{log_prefix} [Attempt {len(attempted_servers)}/{len(servers_to_try)}: {server_model_id}]"
        
        # Parse the server model_id to get provider prefix and actual model_id
        server_provider_prefix = ""
        server_actual_model_id = server_model_id
        
        if "/" in server_model_id:
            parts = server_model_id.split("/", 1)
            server_provider_prefix = parts[0]
            server_actual_model_id = parts[1]

        if not _server_matches_google_thought_signatures(server_model_id):
            last_error = (
                "Gemini thought signature provider mismatch: history requires "
                f"{sorted(signature_providers)}, server is '{server_provider_prefix}'"
            )
            logger.warning(
                f"{attempt_log_prefix} Skipping incompatible Google server because "
                f"the in-flight tool history is bound to {sorted(signature_providers)}."
            )
            continue
        
        # Check health status from cache before attempting
        is_unhealthy = await _is_provider_unhealthy(server_provider_prefix)
        if is_unhealthy and original_model_id == MERCURY_MODEL and first_substantive_timeout_seconds is not None:
            _mark_failed_server(server_model_id)
            raise AllServersFailedError(original_model_id, attempted_servers, "Automatic Mercury route is unhealthy")
        if is_unhealthy:
            # Skip unhealthy providers unless all servers are unhealthy
            if len(attempted_servers) < len(servers_to_try):
                logger.warning(f"{attempt_log_prefix} Provider '{server_provider_prefix}' is marked as unhealthy in cache. Skipping to next server.")
                continue
            else:
                # Last server - try anyway (might have recovered)
                logger.warning(f"{attempt_log_prefix} Provider '{server_provider_prefix}' is marked as unhealthy, but it's the last server. Attempting anyway.")
        
        # Default input payload assumes provider-native clients that want only the model suffix
        # For openrouter, we may need to pass the original model_id for provider override resolution
        # Use sanitized_tools (with min/max removed) for all providers to ensure provider-agnostic behavior
        server_llm_input_details = {
            "task_id": task_id, 
            "model_id": server_actual_model_id, 
            "messages": _messages_for_server(server_model_id),
            "temperature": temperature, 
            "tools": sanitized_tools,  # Use sanitized tools (min/max removed) for all providers
            "tool_choice": tool_choice, 
            "max_tokens": max_tokens,
            "stream": True
        }
        server_thinking_level = _google_profile_thinking_level(
            original_model_id, server_model_id, thinking_level,
        )
        if server_thinking_level:
            server_llm_input_details["thinking_level"] = server_thinking_level
        server_llm_input_details.update(server_reasoning_parameters(server_provider_prefix, server_actual_model_id))
        
        # For openrouter, if the original model has provider_overrides configured, 
        # we need to pass the original model_id (e.g., "alibaba/qwen3-235b-a22b-2507") 
        # instead of the transformed one (e.g., "openrouter/qwen/qwen3-235b-a22b-2507")
        # so that OpenRouter can resolve provider overrides correctly.
        # Check if this is the primary server (not a fallback) and if provider_overrides exist
        if server_provider_prefix == "openrouter" and "/" in original_model_id:
            provider_id, model_suffix = original_model_id.split("/", 1)
            provider_config = config_manager.get_provider_config(provider_id)
            if provider_config:
                for model in provider_config.get("models", []):
                    if isinstance(model, dict) and model.get("id") == model_suffix:
                        # Check if this model has provider_overrides configured
                        if model.get("provider_overrides"):
                            # Check if this is the primary server (first in servers_to_try)
                            # For primary server, use original model_id for provider override resolution
                            # For fallback servers, use the server's model_id directly
                            if len(attempted_servers) == 1:  # Primary server
                                server_llm_input_details["model_id"] = original_model_id
                                logger.debug(f"{attempt_log_prefix} Using original model_id '{original_model_id}' for openrouter to enable provider override resolution")
                            else:  # Fallback server
                                server_llm_input_details["model_id"] = server_actual_model_id
                                logger.debug(f"{attempt_log_prefix} Using fallback server model_id '{server_actual_model_id}' for openrouter")
                            break

        if server_provider_prefix == "openrouter":
            # Preserve logical-model host restrictions on secondary routes too.
            server_llm_input_details["catalog_model_id"] = original_model_id

        if server_provider_prefix == "openai" and original_model_id.startswith("openai/"):
            server_llm_input_details["catalog_model_id"] = original_model_id.split("/", 1)[1]
        if server_provider_prefix == "mistral":
            server_llm_input_details["catalog_model_id"] = original_model_id

        # Select provider client using dynamic registry - no hardcoded provider names!
        provider_client = _get_provider_client(server_provider_prefix)
        
        if not provider_client:
            # Check if this is a provider that should have been resolved to a server
            # (e.g., alibaba should have been resolved to openrouter or cerebras)
            # This shouldn't happen if server resolution is working correctly
            err_msg = (
                f"No provider client found for main stream model_id: '{server_model_id}'. "
                f"Provider prefix: '{server_provider_prefix}'. "
                f"Available providers: {sorted(PROVIDER_CLIENT_REGISTRY.keys())}"
            )
            logger.error(f"{attempt_log_prefix} {err_msg}")
            last_error = err_msg
            # If this is the last server to try, signal failure
            if len(attempted_servers) >= len(servers_to_try):
                logger.error(f"{log_prefix} Technical error (not shown to user): Model provider for '{server_model_id}' not supported. Available: {', '.join(sorted(PROVIDER_CLIENT_REGISTRY.keys()))}")
                if _any_content_yielded and not recoverable_attempt:
                    yield STANDARDIZED_USER_ERROR_MESSAGE
                else:
                    raise AllServersFailedError(original_model_id, attempted_servers, last_error)
            continue

        attempt_id = uuid.uuid4().hex
        attempt_region = _configured_server_region(
            original_model_id, server_provider_prefix, server_actual_model_id,
        )
        pricing = config_manager.get_model_pricing(
            *original_model_id.split("/", 1),
            inference_host=server_provider_prefix, region=attempt_region,
        ) if "/" in original_model_id else None
        tariff_snapshot = (
            _snapshot_for_customer_scope(pricing, cache_pricing_enabled=customer_cache_pricing_enabled)
            if pricing else None
        )
        if tariff_snapshot and credit_tariff_metadata:
            tariff_snapshot.update(credit_tariff_metadata)
        require_anthropic_cache_totals = (
            server_provider_prefix == "anthropic"
            and customer_cache_pricing_enabled
            and _cache_checkpoint_allowed(tariff_snapshot, "anthropic")
        )
        prepared_native_context = prepare_native_cache_context(
            native_cache_context,
            logical_model_id=original_model_id,
            server_model_id=server_actual_model_id,
            provider_prefix=server_provider_prefix,
            customer_cache_pricing_enabled=customer_cache_pricing_enabled,
            tariff_snapshot=tariff_snapshot,
        )
        if prepared_native_context is not None:
            server_llm_input_details["messages"] = prepared_native_context["messages"]
            server_llm_input_details["tools"] = prepared_native_context["baseline_tools"]
            server_llm_input_details["native_cache_context"] = prepared_native_context
        if (prepared_native_context is None and server_provider_prefix in {"anthropic", "aws_bedrock"}
                and sanitized_cacheable_prefix
                and _cache_checkpoint_allowed(tariff_snapshot, server_provider_prefix)):
            server_llm_input_details["cacheable_system_prefix"] = sanitized_cacheable_prefix
        elif (prepared_native_context is None and server_provider_prefix == "anthropic"
                and sanitized_cacheable_prefix):
            # Without a verified cache tariff the direct provider still marks the
            # system prompt as one cached block, and the per-turn clock inside it
            # changes that block's hash every minute (cache_read 0 on warm turns).
            # Splitting at the stable prefix adds no checkpoint, it only moves the
            # existing one in front of the volatile tail.
            server_llm_input_details["cacheable_system_prefix"] = sanitized_cacheable_prefix
        if (prepared_native_context is None and server_provider_prefix == "openai" and sanitized_cacheable_prefix
                and _cache_checkpoint_allowed(tariff_snapshot, "openai")):
            server_llm_input_details["cacheable_system_prefix"] = sanitized_cacheable_prefix
        # Explicit Gemini cache creation is platform cost; reads bill via cache_read tokens.
        if server_provider_prefix == "google_ai_studio" and sanitized_cacheable_prefix:
            server_llm_input_details["cacheable_system_prefix"] = sanitized_cacheable_prefix
        if server_provider_prefix in {"mistral", "baseten", "openrouter", "together", "cerebras"} and prompt_cache_key:
            server_llm_input_details["prompt_cache_key"] = prompt_cache_key

        # The previous host may have incurred usage without producing visible
        # output. Admit every paid dispatch against the updated turn ledger.
        # Keep this outside the provider try: wallet failures must never become
        # a supplier fallback or trigger an unreserved retry.
        if pre_dispatch_admission is not None:
            admitted_limit = await pre_dispatch_admission(
                customer_route if credit_tariff_metadata and customer_route else server_model_id,
                server_llm_input_details["max_tokens"],
                tariff_snapshot=credit_tariff_metadata.get("credit_customer_tariff", tariff_snapshot),
                region=customer_region if credit_tariff_metadata else attempt_region,
            )
            if (isinstance(admitted_limit, bool) or not isinstance(admitted_limit, int)
                    or admitted_limit <= 0 or (server_llm_input_details["max_tokens"] is not None
                                             and admitted_limit > server_llm_input_details["max_tokens"])):
                raise RuntimeError("Provider admission returned an invalid output limit")
            server_llm_input_details["max_tokens"] = admitted_limit

        try:
            supplier_hold = await reserve_supplier_attempt(
                attempt_id=attempt_id, host=server_provider_prefix, pricing=pricing,
                region=attempt_region, credit_only=bool(credit_direct_host),
                max_tokens=server_llm_input_details["max_tokens"],
            )
        except (BillingError, ProviderSpendError):
            last_error = "Provider credit or budget admission declined"
            _mark_failed_server(server_model_id)
            logger.warning("%s %s", attempt_log_prefix, last_error)
            if len(attempted_servers) >= len(servers_to_try):
                raise AllServersFailedError(original_model_id, attempted_servers, last_error) from None
            continue
        if supplier_hold and server_provider_prefix == "google_ai_studio":
            server_llm_input_details.pop("cacheable_system_prefix", None)
            server_llm_input_details["request_attempts"] = 1

        try:
            logger.info(f"{attempt_log_prefix} Attempting to call provider client")
            if on_reasoning_dispatch is not None:
                effort = server_llm_input_details.get(
                    "reasoning_effort", (reasoning_model_config or {}).get("reasoning_effort"),
                )
                if effort != "instant" and (server_llm_input_details.get("thinking_level") or (
                    effort not in {"none", "off"} and (effort or is_reasoning_model)
                )):
                    await on_reasoning_dispatch()
            if (original_model_id == MERCURY_MODEL and server_provider_prefix == "inception"
                    and first_substantive_timeout_seconds is not None):
                raw_chunk_stream = _dispatch_with_substantive_deadline(
                    provider_client, {"secrets_manager": secrets_manager, **server_llm_input_details},
                    first_substantive_timeout_seconds,
                )
            else:
                raw_chunk_stream = await provider_client(secrets_manager=secrets_manager, **server_llm_input_details)
            
            if hasattr(raw_chunk_stream, '__aiter__'):
                # Success! Wrap stream with timeout for first chunk AND inter-chunk timeout
                first_chunk_timeout_seconds = get_first_chunk_timeout_seconds(is_reasoning=is_reasoning_model)
                inter_chunk_timeout_seconds = get_inter_chunk_timeout_seconds(is_reasoning=is_reasoning_model)
                # The last server of the last model has no failover target either: a
                # first-chunk timeout there only ends the turn, so wait like a sole route
                # (seen when the primary route is out of quota and every call falls back).
                last_route = final_model and len(attempted_servers) >= len(servers_to_try)
                if sole_signature_route or last_route:
                    first_chunk_timeout_seconds = max(first_chunk_timeout_seconds, SOLE_ROUTE_FIRST_CHUNK_TIMEOUT_SECONDS)
                if original_model_id == MERCURY_MODEL and first_substantive_timeout_seconds is not None:
                    # The generic idle watchdog must not cut a healthy HIGH
                    # reasoning attempt short before its substantive deadline.
                    first_chunk_timeout_seconds = max(first_chunk_timeout_seconds, first_substantive_timeout_seconds)
                    inter_chunk_timeout_seconds = max(inter_chunk_timeout_seconds, first_substantive_timeout_seconds)
                logger.info(
                    f"{attempt_log_prefix} Provider returned a lazy stream iterator. "
                    f"Streaming response with {first_chunk_timeout_seconds}s first-chunk timeout, "
                    f"{inter_chunk_timeout_seconds}s inter-chunk timeout..."
                )
                try:
                    provider_produced_substantive_output = False
                    pending_native_output: Optional[NativeCacheProviderOutput] = None
                    complete_anthropic_cache_usage_seen = False
                    latest_supplier_usage = None
                    latest_credit_usage = None
                    # Wrap stream with first chunk AND inter-chunk timeout protection
                    # This prevents both dead streams (never starts) and hung streams (stops mid-stream)
                    timeout_stream = stream_with_first_chunk_timeout(
                        raw_chunk_stream, 
                        first_chunk_timeout_seconds,
                        inter_chunk_timeout_seconds
                    )
                    # IMPORTANT: Stream chunks exactly as they arrive from provider.
                    # Paragraph aggregation is handled in main_processor so non-text
                    # chunks and incurred usage stay visible to the caller.
                    async for chunk in timeout_stream:
                        if isinstance(chunk, NativeCacheProviderOutput):
                            if (prepared_native_context is None
                                    or chunk.provider_prefix != server_provider_prefix
                                    or chunk.model_id != server_actual_model_id):
                                raise ValueError("Native provider output does not match its dispatched route")
                            # Complete private provider output is handled by
                            # main_processor for exact replay. It is never
                            # rendered or treated as substantive text here.
                            # Hold it until the attempt is known to have
                            # succeeded, so an empty-stream fallback cannot
                            # accidentally persist the failed provider frame.
                            pending_native_output = chunk
                            continue
                        if _is_usage_chunk(chunk):
                            if require_anthropic_cache_totals:
                                # Direct Anthropic's input_tokens excludes both
                                # cache categories. An absent category cannot be
                                # priced as a reported zero or assigned a context
                                # band from the incomplete input total.
                                if (chunk.__class__.__name__ != "AnthropicUsageMetadata"
                                        or getattr(chunk, "usage_source", None) != "provider_reported"
                                        or any(
                                            isinstance(value := getattr(chunk, field, None), bool)
                                            or not isinstance(value, int) or value < 0
                                            for field in (
                                                "input_tokens", "output_tokens",
                                                "cache_creation_input_tokens", "cache_read_input_tokens",
                                            )
                                        )):
                                    raise ValueError("Anthropic cache usage counters are incomplete")
                                complete_anthropic_cache_usage_seen = True
                            # Provider usage has already been incurred even if this
                            # server fails and another one completes the turn.
                            tagged_usage = _tag_main_usage(
                                chunk, model_id=original_model_id,
                                server_id=server_provider_prefix, attempt_id=attempt_id,
                                tariff_snapshot=tariff_snapshot,
                                region=attempt_region,
                            )
                            latest_supplier_usage = tagged_usage._normalized_llm_usage
                            if credit_tariff_metadata:
                                # Failed promotional attempts cost the customer
                                # nothing when an ordinary fallback is required.
                                latest_credit_usage = tagged_usage
                            else:
                                yield tagged_usage
                            continue

                        if _is_provider_error_marker(chunk):
                            error_msg = chunk.strip()
                            reported_error = (
                                "Provider emitted a stream error marker (details redacted)"
                                if native_cache_context is not None or private_logging else error_msg
                            )
                            logger.error("%s Provider emitted stream error marker: %s",
                                         attempt_log_prefix, reported_error)
                            last_error = reported_error
                            _mark_failed_server(server_model_id)
                            if _any_content_yielded and not recoverable_attempt:
                                yield STANDARDIZED_USER_ERROR_MESSAGE
                                return
                            raise ValueError(error_msg)

                        if _chunk_has_substantive_output(chunk):
                            provider_produced_substantive_output = True
                            _any_content_yielded = True

                        yield chunk

                    if supplier_hold and latest_supplier_usage is not None:
                        await supplier_hold.settle(latest_supplier_usage.to_bucket())
                    if require_anthropic_cache_totals and not complete_anthropic_cache_usage_seen:
                        raise ValueError("Anthropic cache usage counters are incomplete")
                    if not provider_produced_substantive_output:
                        error_msg = (
                            "Provider stream completed without any substantive output "
                            "(no text or tool calls)."
                        )
                        logger.error(f"{attempt_log_prefix} {error_msg}")
                        last_error = error_msg
                        _mark_failed_server(server_model_id)
                        if stop_after_provider_failure:
                            raise ValueError(error_msg)
                        if len(attempted_servers) < len(servers_to_try):
                            logger.warning(
                                f"{attempt_log_prefix} Empty-stream failure detected. "
                                "Will try next server if available."
                            )
                            continue

                        raise AllServersFailedError(original_model_id, attempted_servers, last_error)

                    if latest_credit_usage is not None:
                        yield latest_credit_usage
                    if pending_native_output is not None:
                        yield pending_native_output
                    # Successfully completed - return from function
                    return
                except TimeoutError as timeout_err:
                    # Timeout error (first chunk or inter-chunk) - treat as retryable
                    error_msg = f"Stream timeout: {str(timeout_err)}"
                    reported_error = (
                        "Stream timeout (details redacted)"
                        if native_cache_context is not None or private_logging else error_msg
                    )
                    logger.error("%s %s", attempt_log_prefix, reported_error)
                    last_error = reported_error
                    _mark_failed_server(server_model_id)
                    if stop_after_provider_failure or (recoverable_attempt and _any_content_yielded):
                        # The caller owns the published prefix and must rebuild
                        # the next request before another provider can continue.
                        raise AllServersFailedError(original_model_id, attempted_servers, last_error) from timeout_err
                    if len(attempted_servers) < len(servers_to_try):
                        logger.warning(f"{attempt_log_prefix} Timeout error detected. Will try next server if available.")
                        continue
                    else:
                        logger.error("%s Technical timeout error (not shown to user): %s",
                                     attempt_log_prefix, reported_error)
                        if _any_content_yielded and not recoverable_attempt:
                            yield STANDARDIZED_USER_ERROR_MESSAGE
                        else:
                            raise AllServersFailedError(original_model_id, attempted_servers, last_error)
                        return
                finally:
                    if hasattr(raw_chunk_stream, "aclose"):
                        await raw_chunk_stream.aclose()
            else:
                error_msg = f"Expected a stream but did not receive one. Response type: {type(raw_chunk_stream)}"
                logger.error(f"{attempt_log_prefix} {error_msg}")
                last_error = error_msg
                _mark_failed_server(server_model_id)
                if stop_after_provider_failure:
                    raise ValueError(error_msg)
                # If this is the last server to try, signal failure
                if len(attempted_servers) >= len(servers_to_try):
                    logger.error(f"{attempt_log_prefix} Technical stream error (not shown to user): Expected a stream but received {type(raw_chunk_stream)}")
                    if _any_content_yielded and not recoverable_attempt:
                        yield STANDARDIZED_USER_ERROR_MESSAGE
                    else:
                        raise AllServersFailedError(original_model_id, attempted_servers, last_error)
                continue

        except (ValueError, IOError) as e:
            error_msg = str(e)
            reported_error = (
                f"{type(e).__name__} (details redacted)"
                if native_cache_context is not None or private_logging else error_msg
            )
            logger.error("%s Client or stream error: %s", attempt_log_prefix,
                         reported_error, exc_info=native_cache_context is None and not private_logging)
            last_error = reported_error
            _mark_failed_server(server_model_id)
            if stop_after_provider_failure or (recoverable_attempt and _any_content_yielded):
                raise AllServersFailedError(original_model_id, attempted_servers, last_error) from e
            
            # Special case: Gemini rejected its replayed thought-signature state.
            # Strip thought_signature fields from the message history and retry via shared helper.
            # This is a 400-class error so is_retryable_error() returns False, but stripping
            # the signatures turns it into a recoverable situation.
            # The helper prefers OpenRouter first because Google AI Studio and Vertex both
            # reject stripped signatures with a different error.
            if _is_thought_signature_error(error_msg) and not thought_signatures_stripped:
                compatible_retry_servers = [
                    server for server in servers_to_try if _accepts_stripped_thought_signatures(server)
                ]
                if not compatible_retry_servers:
                    logger.warning(
                        f"{attempt_log_prefix} Gemini thought signature error detected, but no "
                        "configured server accepts stripped signatures. Deferring to model fallback."
                    )
                    raise AllServersFailedError(original_model_id, attempted_servers, last_error) from e

                logger.warning(
                    f"{attempt_log_prefix} Gemini thought signature error detected. "
                    "Stripping stale thought_signature fields and retrying via shared helper."
                )
                llm_api_messages = _strip_thought_signatures_from_messages(llm_api_messages)
                thought_signatures_stripped = True
                async for _para in _retry_with_stripped_thought_signatures(llm_api_messages, servers_to_try):
                    yield _para
                return
            
            # Check if error is retryable
            if is_retryable_error(error_msg):
                logger.warning(f"{attempt_log_prefix} Retryable error detected. Will try next server if available.")
                # If this is not the last server, continue to next server
                if len(attempted_servers) < len(servers_to_try):
                    continue
            else:
                # Non-retryable error - fail immediately
                logger.warning(f"{attempt_log_prefix} Non-retryable error detected. Not trying fallback servers.")
                logger.error("%s Technical error (not shown to user): %s",
                             attempt_log_prefix, reported_error)
                if _any_content_yielded and not recoverable_attempt:
                    yield STANDARDIZED_USER_ERROR_MESSAGE
                else:
                    raise AllServersFailedError(original_model_id, attempted_servers, last_error) from e
                return
                
        except Exception as e:
            error_msg = str(e)
            reported_error = (
                f"{type(e).__name__} (details redacted)"
                if native_cache_context is not None or private_logging else error_msg
            )
            logger.error("%s Unexpected error during main LLM stream: %s",
                         attempt_log_prefix, reported_error,
                         exc_info=native_cache_context is None and not private_logging)
            last_error = reported_error
            _mark_failed_server(server_model_id)
            if stop_after_provider_failure or (recoverable_attempt and _any_content_yielded):
                raise AllServersFailedError(original_model_id, attempted_servers, last_error) from e
            
            # Special case: Gemini rejected its replayed thought-signature state.
            # Delegate to the shared helper which prefers OpenRouter first.
            if _is_thought_signature_error(error_msg) and not thought_signatures_stripped:
                compatible_retry_servers = [
                    server for server in servers_to_try if _accepts_stripped_thought_signatures(server)
                ]
                if not compatible_retry_servers:
                    logger.warning(
                        f"{attempt_log_prefix} Gemini thought signature error detected, but no "
                        "configured server accepts stripped signatures. Deferring to model fallback."
                    )
                    raise AllServersFailedError(original_model_id, attempted_servers, last_error) from e

                logger.warning(
                    f"{attempt_log_prefix} Gemini thought signature error (unexpected exception). "
                    "Stripping stale thought_signature fields and retrying via shared helper."
                )
                llm_api_messages = _strip_thought_signatures_from_messages(llm_api_messages)
                thought_signatures_stripped = True
                async for _para in _retry_with_stripped_thought_signatures(llm_api_messages, servers_to_try):
                    yield _para
                return
            
            # Check if error is retryable
            if is_retryable_error(error_msg):
                logger.warning(f"{attempt_log_prefix} Retryable error detected. Will try next server if available.")
                # If this is not the last server, continue to next server
                if len(attempted_servers) < len(servers_to_try):
                    continue
            else:
                # Non-retryable error - fail immediately
                logger.warning(f"{attempt_log_prefix} Non-retryable error detected. Not trying fallback servers.")
                logger.error("%s Technical unexpected error (not shown to user): %s",
                             attempt_log_prefix, reported_error)
                if _any_content_yielded and not recoverable_attempt:
                    yield STANDARDIZED_USER_ERROR_MESSAGE
                else:
                    raise AllServersFailedError(original_model_id, attempted_servers, last_error) from e
                return
    
    # All servers failed — raise so the caller (main_processor) can try the next model
    error_summary = f"All {len(servers_to_try)} server(s) failed. Attempted servers: {', '.join(attempted_servers)}. Last error: {last_error}"
    logger.error(f"{log_prefix} {error_summary}")
    if _any_content_yielded and not recoverable_attempt:
        yield STANDARDIZED_USER_ERROR_MESSAGE
    else:
        raise AllServersFailedError(original_model_id, attempted_servers, last_error)


def log_main_llm_stream_aggregated_output(
    task_id: str,
    aggregated_response: str,
    error_message: Optional[str] = None,
    expected_failure: bool = False,
):
    """
    Log aggregated LLM stream output with sanitization.
    Even in development mode, we don't log actual response content, only metadata.
    ``expected_failure`` marks an expected rejection (e.g. an anonymous user's
    sign-up limit): it is logged at WARNING so error monitoring ignores it.
    """
    log_prefix = f"[{task_id}] LLM Utils (Main Stream Aggregated Output):"
    error_level = logging.WARNING if expected_failure else logging.ERROR
    
    if os.getenv("SERVER_ENVIRONMENT") == "development":
        if error_message:
            # For errors, we still don't log the actual response content
            log_details = {
                "task_id": task_id,
                "error": error_message,
                "partial_response_length": len(aggregated_response) if aggregated_response else 0,
                "partial_response_content": "[REDACTED_CONTENT]",
                "event_type": "llm_main_stream_aggregated_output_error"
            }
            logger.log(error_level, f"{log_prefix} Error during stream processing: {error_message}", extra=log_details)
        else:
            # Sanitize: show only length, not actual content
            log_details = {
                "task_id": task_id,
                "aggregated_response_length": len(aggregated_response),
                "aggregated_response_content": "[REDACTED_CONTENT]",
                "event_type": "llm_main_stream_aggregated_output_success"
            }
            logger.info(f"{log_prefix} Successfully aggregated stream. Length: {len(aggregated_response)}", extra=log_details)
    else:
        if error_message:
            logger.log(error_level, f"{log_prefix} Error during stream processing: {error_message}. Detailed logging skipped.")
        else:
            logger.info(f"{log_prefix} Successfully aggregated stream. Length: {len(aggregated_response)}. Detailed logging skipped.")
