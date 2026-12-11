# backend/core/api/app/routes/inference_api.py
#
# Developer API-key REST API (classification: API-key only, no session cookie).
# Lets a self-hosted OpenMates instance run ONE plain model call, or read its
# key/balance status, using an OpenMates API key; the key owner's credits pay.
#
#   POST /v1/inference/chat/completions  scope ai:inference, OpenAI-shaped
#   GET  /v1/api-key/status              any scope, read-only
#
# The model call is stateless: tools are passed through and never executed, no
# ai.ask pipeline runs, prompts and outputs are never stored or logged (only
# model, token counts and credits). Official cloud only; a self-hosted server
# answers 404. Design: docs/architecture/ai/self-host-openmates-cloud-key.md.

"""Single-call inference for self-hosted instances that use an OpenMates API key.

Classification: developer API-key REST API (API key only, never a session cookie).
One plain model call per request: no ai.ask pipeline, tools are returned to the
caller and never executed, and no prompt or answer is stored; only the usage
record that every API-key call leaves. Before any provider call a ceiling quote
must fit the key's budget and the owner's balance; the final charge uses the real
usage and never exceeds the quote. Rate limited per API key, not per IP.
Official cloud only: deployments without cloud billing answer 404.
Design: docs/architecture/ai/self-host-openmates-cloud-key.md.
"""

import hashlib
import json
import logging
import time
import uuid
from typing import Any, AsyncIterator, Dict, List, Optional, Tuple

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse

from backend.apps.ai.llm_providers.openai_shared import OpenAIUsageMetadata
from backend.core.api.app.routes import openai_compat as oc
from backend.core.api.app.routes.apps_api import (
    charge_credits_via_internal_api,
    get_api_key_budget_spend,
    require_api_key_budget_for_charge,
)
from backend.core.api.app.services.api_key_authorization import (
    ApiKeyAuthorizationService,
    ApiKeyScopeError,
)
from backend.core.api.app.services.limiter import api_key_or_remote_address, limiter
from backend.core.api.app.utils.api_key_auth import (
    ApiKeyNotFoundError,
    DeviceNotApprovedError,
    get_api_key_auth_service,
)
from backend.core.api.app.utils.server_mode import is_cloud_billing_enabled
from backend.shared.python_utils.billing_utils import calculate_total_credits

logger = logging.getLogger(__name__)

router = APIRouter(tags=["Inference API"])

DEFAULT_MAX_OUTPUT_TOKENS = 8192
# Upper estimate per image part; image data is not counted byte by byte.
IMAGE_PART_TOKEN_CEILING = 3000
INVALID_KEY_MESSAGE = "The API key is revoked, expired or invalid."


def _err(status: int, message: str, code: str, error_type: str = "invalid_request_error") -> JSONResponse:
    return oc._openai_error(status_code=status, message=message, error_type=error_type, code=code)


def _not_found() -> JSONResponse:
    return _err(404, "Not found.", "not_found")


async def _authenticate(request: Request) -> Tuple[Optional[Dict[str, Any]], Optional[JSONResponse]]:
    """API key only. A session cookie alone is never accepted."""
    header = request.headers.get("Authorization", "")
    if not header.startswith("Bearer "):
        return None, _err(401, INVALID_KEY_MESSAGE, "invalid_api_key", "authentication_error")
    service = get_api_key_auth_service(request)
    try:
        return await service.authenticate_api_key(header[7:].strip(), request=request), None
    except DeviceNotApprovedError as exc:
        return None, _err(403, str(exc), "device_not_approved", "permission_error")
    except ApiKeyNotFoundError:
        return None, _err(401, INVALID_KEY_MESSAGE, "invalid_api_key", "authentication_error")


def _budget_error(exc: HTTPException) -> JSONResponse:
    detail = exc.detail if isinstance(exc.detail, dict) else {}
    code = detail.get("error", "api_key_credit_limit_exceeded")
    remaining = detail.get("remaining_credits")
    return _err(
        402,
        f"The API key credit limit is exceeded (remaining credits: {remaining}).",
        code,
        "insufficient_quota",
    )


async def _owner_balance(request: Request, user_id: str) -> int:
    """Credit balance of the key owner: cache first, Directus profile on a miss."""
    cache = request.app.state.cache_service
    user = await cache.get_user_by_id(user_id)
    if not isinstance(user, dict) or not isinstance(user.get("credits"), int):
        directus = request.app.state.directus_service
        ok, profile, _ = await directus.get_user_profile(user_id)
        user = profile if ok and isinstance(profile, dict) else {}
    credits = user.get("credits")
    return credits if isinstance(credits, int) else 0


def _inference_model_config(config: Any, model_id: Any) -> Optional[Dict[str, Any]]:
    """Catalog text model with token pricing (not limited to ai.ask models)."""
    if not isinstance(model_id, str):
        return None
    model_config = oc._model_config_for_id(config, model_id)
    if not model_config or "text" not in (model_config.get("output_types") or []):
        return None
    if not (model_config.get("pricing") or {}).get("tokens"):
        return None
    return model_config


def _effective_max_tokens(body: Dict[str, Any], model_config: Dict[str, Any]) -> int:
    model_max = (model_config.get("features") or {}).get("max_output_tokens")
    model_max = model_max if isinstance(model_max, int) and model_max > 0 else DEFAULT_MAX_OUTPUT_TOKENS
    requested = body.get("max_tokens")
    if isinstance(requested, int) and requested > 0:
        return min(requested, model_max)
    return model_max


def _input_token_ceiling(messages: List[Any], tools: List[Any]) -> int:
    """UTF-8 bytes bound text tokens from above; image parts get a fixed ceiling."""
    images = 0
    stripped: List[Any] = []
    for message in messages:
        content = message.get("content") if isinstance(message, dict) else None
        if isinstance(content, list):
            parts = []
            for part in content:
                if isinstance(part, dict) and part.get("type") in ("image_url", "input_image", "image"):
                    images += 1
                else:
                    parts.append(part)
            message = {**message, "content": parts}
        stripped.append(message)
    text_bytes = len(json.dumps([stripped, tools]).encode())
    return text_bytes + images * IMAGE_PART_TOKEN_CEILING


def _quote(model_config: Dict[str, Any], body: Dict[str, Any], max_tokens: int) -> int:
    request_bytes = _input_token_ceiling(body["messages"], body.get("tools") or [])
    return max(
        calculate_total_credits(
            pricing_config=model_config.get("pricing") or {},
            input_tokens=request_bytes,
            output_tokens=max_tokens,
        ),
        1,
    )


def _usage_json(usage: Optional[OpenAIUsageMetadata], credits: int) -> Dict[str, int]:
    return {
        "prompt_tokens": usage.input_tokens if usage else 0,
        "completion_tokens": usage.output_tokens if usage else 0,
        "total_tokens": usage.total_tokens if usage else 0,
        "total_credits": credits,
    }


async def _settle(
    *, model_config: Dict[str, Any], model_id: str, user_info: Dict[str, Any],
    usage: Optional[OpenAIUsageMetadata], quote: int,
) -> int:
    """Charge real usage (min 1, never above the quote); billing errors are logged loudly."""
    if usage is None:
        logger.warning("Inference call for %s returned no usage; charging the quote", model_id)
        credits = quote
    else:
        credits = calculate_total_credits(
            pricing_config=model_config.get("pricing") or {},
            input_tokens=usage.input_tokens,
            output_tokens=usage.output_tokens,
        )
        credits = min(max(credits, 1), quote)
    user_id = user_info["user_id"]
    details: Dict[str, Any] = {
        "api_key_name": user_info.get("api_key_encrypted_name"),
        "external_request": True,
        "self_host_inference": True,
        "model_used": model_id,
        "server_provider": model_id.split("/", 1)[0],
        "server_region": None,
        "input_tokens": usage.input_tokens if usage else None,
        "output_tokens": usage.output_tokens if usage else None,
    }
    try:
        await charge_credits_via_internal_api(
            user_id=user_id,
            user_id_hash=hashlib.sha256(user_id.encode()).hexdigest(),
            credits=credits,
            app_id="ai",
            skill_id="inference",
            usage_details=details,
            api_key_hash=user_info.get("api_key_hash"),
            device_hash=user_info.get("device_hash"),
            raise_on_error=True,
        )
    except (HTTPException, httpx.HTTPError):
        logger.error(
            "Inference billing FAILED: model=%s credits=%s api_key_hash=%s",
            model_id, credits, user_info.get("api_key_hash"), exc_info=True,
        )
    logger.info("Inference: model=%s in=%s out=%s credits=%s", model_id,
                usage.input_tokens if usage else None, usage.output_tokens if usage else None, credits)
    return credits


async def _stream(call_body: Dict[str, Any], request_id: str, settle_kwargs: Dict[str, Any]) -> AsyncIterator[str]:
    created = int(time.time())
    usage: Optional[OpenAIUsageMetadata] = None

    def chunk(delta: Dict[str, Any], finish: Optional[str]) -> str:
        payload = {
            "id": request_id, "object": oc.OPENAI_CHAT_COMPLETION_CHUNK_OBJECT, "created": created,
            "model": call_body["model"], "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
        }
        return f"data: {json.dumps(payload)}\n\n"

    async for item in oc._direct_client_tool_events(call_body, request_id):
        if isinstance(item, str):
            yield chunk({"content": item}, None)
        elif isinstance(item, OpenAIUsageMetadata):
            usage = item
        elif hasattr(item, "function_name"):
            yield chunk({"tool_calls": [oc._tool_call_to_openai(item)]}, "tool_calls")
    credits = await _settle(usage=usage, **settle_kwargs)
    final = {
        "id": request_id, "object": oc.OPENAI_CHAT_COMPLETION_CHUNK_OBJECT, "created": created,
        "model": call_body["model"], "choices": [], "usage": _usage_json(usage, credits),
    }
    yield f"data: {json.dumps(final)}\n\n"
    yield "data: [DONE]\n\n"


@router.post("/v1/inference/chat/completions")
@limiter.limit("120/minute", key_func=api_key_or_remote_address)
async def create_inference_completion(request: Request) -> Any:
    if not is_cloud_billing_enabled():
        return _not_found()
    user_info, auth_error = await _authenticate(request)
    if auth_error:
        return auth_error
    try:
        ApiKeyAuthorizationService().require_app_skill_scope(
            user_info.get("api_key_metadata") or {}, "ai", "inference"
        )
    except ApiKeyScopeError as exc:
        return _err(403, f"The API key lacks the scope {exc.missing_scope}.", "missing_scope", "permission_error")

    try:
        body = await request.json()
    except ValueError:
        return _err(400, "Request body must be valid JSON.", "invalid_json")
    if not isinstance(body, dict):
        return _err(400, "Request body must be a JSON object.", "invalid_type")

    config = request.app.state.config_manager
    model_config = _inference_model_config(config, body.get("model"))
    if model_config is None:
        return oc._openai_error(
            status_code=404, message=f"Model '{body.get('model')}' is not available.",
            param="model", code="model_not_found",
        )
    invalid = oc._validate_messages(body) or oc._validate_tools(body) or oc._validate_tool_choice(body)
    if invalid:
        return invalid

    max_tokens = _effective_max_tokens(body, model_config)
    quote = _quote(model_config, body, max_tokens)
    directus = request.app.state.directus_service
    try:
        await require_api_key_budget_for_charge(directus, user_info=user_info, requested_credits=quote)
    except HTTPException as exc:
        if exc.status_code == 402:
            return _budget_error(exc)
        raise
    if await _owner_balance(request, user_info["user_id"]) < quote:
        return _err(402, f"Not enough credits: this request needs up to {quote}.",
                    "insufficient_credits", "insufficient_quota")

    call_body = {
        "model": body["model"], "messages": body["messages"], "tools": body.get("tools"),
        "tool_choice": body.get("tool_choice"), "temperature": body.get("temperature"),
        "max_tokens": max_tokens,
        "_openmates_secrets_manager": getattr(request.app.state, "secrets_manager", None),
    }
    request_id = f"chatcmpl-{uuid.uuid4().hex}"
    settle_kwargs = {"model_config": model_config, "model_id": body["model"],
                     "user_info": user_info, "quote": quote}
    if body.get("stream"):
        return StreamingResponse(_stream(call_body, request_id, settle_kwargs), media_type="text/event-stream")

    parts: List[str] = []
    tool_calls: List[Dict[str, Any]] = []
    usage: Optional[OpenAIUsageMetadata] = None
    async for item in oc._direct_client_tool_events(call_body, request_id):
        if isinstance(item, str):
            parts.append(item)
        elif isinstance(item, OpenAIUsageMetadata):
            usage = item
        elif hasattr(item, "function_name"):
            tool_calls.append(oc._tool_call_to_openai(item))
    credits = await _settle(usage=usage, **settle_kwargs)
    message: Dict[str, Any] = {"role": "assistant", "content": "".join(parts) or None}
    if tool_calls:
        message["tool_calls"] = tool_calls
    return {
        "id": request_id, "object": oc.OPENAI_CHAT_COMPLETION_OBJECT, "created": int(time.time()),
        "model": body["model"],
        "choices": [{"index": 0, "message": message,
                     "finish_reason": "tool_calls" if tool_calls else "stop"}],
        "usage": _usage_json(usage, credits),
    }


@router.get("/v1/api-key/status")
@limiter.limit("30/minute", key_func=api_key_or_remote_address)
async def get_api_key_status(request: Request) -> Any:
    if not is_cloud_billing_enabled():
        return _not_found()
    user_info, auth_error = await _authenticate(request)
    if auth_error:
        return auth_error
    metadata = user_info.get("api_key_metadata") or {}
    limit = metadata.get("credit_limit") or None
    spent = 0
    remaining: Optional[int] = None
    if limit:
        spent = await get_api_key_budget_spend(
            request.app.state.directus_service, user_id=user_info["user_id"],
            api_key_hash=user_info["api_key_hash"], period=limit["period"],
        )
        remaining = max(int(limit["credits"]) - spent, 0)
    return {
        "credits": await _owner_balance(request, user_info["user_id"]),
        "key": {
            "scopes": {"full_access": bool(metadata.get("full_access", True)),
                       "apps": (metadata.get("scopes") or {}).get("apps")},
            "credit_limit": limit,
            "spent_credits": spent,
            "remaining_credits": remaining,
        },
        "device_approved": True,
    }
