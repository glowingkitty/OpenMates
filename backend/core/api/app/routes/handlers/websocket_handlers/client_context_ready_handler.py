"""First-party authenticated context delivery; admission is the authority source."""
from __future__ import annotations

import logging
import time
from typing import Any

from backend.core.api.app.services.client_context_continuation import (
    receive_client_context, receive_client_context_failure,
)
from backend.shared.python_utils.tracing.ws_span_helper import end_ws_handler_span, start_ws_handler_span


logger = logging.getLogger(__name__)


async def handle_client_context_ready(
    *, manager: Any, cache_service: Any, directus_service: Any, encryption_service: Any,
    user_id: str, device_fingerprint_hash: str, payload: dict,
    user_otel_attrs: dict | None = None,
) -> None:
    _otel_span, _otel_token = start_ws_handler_span("client_context_ready", user_id, payload, user_otel_attrs)
    try:
        started = time.perf_counter()
        allowed = {"chat_id", "turn_id", "message_id", "request_id", "team_id", "phase", "context"}
        status = "rejected"
        if isinstance(payload, dict) and not set(payload) - allowed:
            try:
                # This live membership check supplements the exact admission binding;
                # neither the payload nor cached metadata can grant Team authority.
                if payload.get("team_id"):
                    await directus_service.team.require_team_role(
                        payload["team_id"], user_id, {"owner", "admin", "member", "viewer"})
                status = await receive_client_context(
                    cache_service=cache_service, encryption_service=encryption_service,
                    user_id=user_id, device_fingerprint_hash=device_fingerprint_hash, **payload,
                )
            except Exception:
                # No private payload/error detail is reflected or logged.
                status = "rejected"
        payload = payload if isinstance(payload, dict) else {}
        processed = time.perf_counter()
        await manager.send_personal_message(
            {"type": "chat_turn_context_ack", "payload": {
                key: payload.get(key) for key in ("chat_id", "turn_id", "message_id", "request_id", "phase")
            } | {"status": status}}, user_id, device_fingerprint_hash,
        )
        logger.info(
            "Client context ack stage=sent process_ms=%.0f send_ms=%.0f status=%s phase=%s",
            (processed - started) * 1000, (time.perf_counter() - processed) * 1000,
            status, payload.get("phase") if payload.get("phase") in {"routing", "details"} else "other",
        )
    finally:
        end_ws_handler_span(_otel_span, _otel_token)


async def handle_client_context_failed(
    *, manager: Any, cache_service: Any, directus_service: Any, encryption_service: Any,
    user_id: str, device_fingerprint_hash: str, payload: dict,
    user_otel_attrs: dict | None = None,
) -> None:
    _otel_span, _otel_token = start_ws_handler_span("client_context_failed", user_id, payload, user_otel_attrs)
    try:
        allowed = {"chat_id", "turn_id", "message_id", "request_id", "team_id", "reason"}
        status = "rejected"
        if isinstance(payload, dict) and not set(payload) - allowed:
            try:
                if payload.get("team_id"):
                    await directus_service.team.require_team_role(
                        payload["team_id"], user_id, {"owner", "admin", "member", "viewer"})
                status = await receive_client_context_failure(
                    cache_service=cache_service, encryption_service=encryption_service,
                    user_id=user_id, device_fingerprint_hash=device_fingerprint_hash, **payload,
                )
            except Exception:
                status = "rejected"
        payload = payload if isinstance(payload, dict) else {}
        await manager.send_personal_message(
            {"type": "chat_turn_context_failed_ack", "payload": {
                key: payload.get(key) for key in ("chat_id", "turn_id", "message_id", "request_id")
            } | {"status": status}}, user_id, device_fingerprint_hash,
        )
    finally:
        end_ws_handler_span(_otel_span, _otel_token)
