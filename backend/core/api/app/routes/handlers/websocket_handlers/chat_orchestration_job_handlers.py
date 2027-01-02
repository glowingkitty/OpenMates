"""Claim, result and delivery handlers for chat orchestration jobs.

Access model: first-party authenticated WebSocket only, for connections that
declared the ``chat_orchestration_jobs`` capability. The server never sees chat
keys: the claiming device performs the client-side effect and reports only
ok/error_code (plus a bounded result for read_chat, sealed in Redis).
Contract: backend/shared/python_utils/chat_orchestration_jobs.py.
"""

from __future__ import annotations

import asyncio
import logging
import time
from typing import Any
from uuid import UUID

import httpx

from backend.core.api.app.services.sub_chat_orchestration_service import _orchestration_backend
from backend.shared.python_utils import chat_orchestration_interpretation as interpretation
from backend.shared.python_utils.chat_orchestration_jobs import (
    build_offer,
    claim_job,
    list_pending_offers,
    record_job_result,
)
from backend.shared.python_utils.chat_orchestration_safety import conversation_rules, timeline_switch_on
from backend.shared.python_utils.tracing.ws_span_helper import end_ws_handler_span, start_ws_handler_span
from backend.shared.providers.typesafe.client import DecisionProviderError, JevDecisionClient

AVAILABLE_MESSAGE = "chat_orchestration_job_available"
CLAIM_RESULT_MESSAGE = "chat_orchestration_job_claim_result"
RESULT_ACK_MESSAGE = "chat_orchestration_job_result_ack"
ROUTE_MESSAGE = "orchestrator_route"
# Both calls together; the device waits half a second longer (wire contract, section 5).
ROUTE_SECONDS = 2.0
# News of another chat for a running call: the start of an answer and the name of its card.
CALL_NEWS_TEXT, CALL_NEWS_TITLE = 800, 200

logger = logging.getLogger(__name__)


def _job_id(payload: Any) -> Any:
    return payload.get("job_id") if isinstance(payload, dict) else None


async def handle_chat_orchestration_job_claim(*, manager: Any, cache_service: Any, user_id: str,
                                              user_otel_attrs: dict | None = None,
                                              device_fingerprint_hash: str, payload: Any) -> None:
    _otel_span, _otel_token = start_ws_handler_span("chat_orchestration_job_claim", user_id, payload, user_otel_attrs)
    try:
        if not manager.supports_chat_orchestration_jobs(user_id, device_fingerprint_hash):
            granted, reason = False, "executor_not_ready"
        else:
            granted, reason = await claim_job(cache_service=cache_service, user_id=user_id,
                                              device_hash=device_fingerprint_hash, job_id=_job_id(payload))
        await manager.send_personal_message(
            {"type": CLAIM_RESULT_MESSAGE, "payload": {"job_id": _job_id(payload), "granted": granted, "reason": reason}},
            user_id, device_fingerprint_hash)
    finally:
        end_ws_handler_span(_otel_span, _otel_token)


async def handle_chat_orchestration_job_result(*, manager: Any, cache_service: Any, encryption_service: Any,
                                               user_otel_attrs: dict | None = None,
                                               user_id: str, device_fingerprint_hash: str, payload: Any) -> None:
    _otel_span, _otel_token = start_ws_handler_span("chat_orchestration_job_result", user_id, payload, user_otel_attrs)
    try:
        data = payload if isinstance(payload, dict) else {}
        accepted, reason = await record_job_result(
            cache_service=cache_service, encryption_service=encryption_service, user_id=user_id,
            device_hash=device_fingerprint_hash, job_id=data.get("job_id"), ok=data.get("ok"),
            error_code=data.get("error_code"), result=data.get("result"))
        await manager.send_personal_message(
            {"type": RESULT_ACK_MESSAGE, "payload": {"job_id": data.get("job_id"), "accepted": accepted, "reason": reason}},
            user_id, device_fingerprint_hash)
    finally:
        end_ws_handler_span(_otel_span, _otel_token)


async def handle_orchestrator_route(*, manager: Any, config_manager: Any, secrets_manager: Any, user_id: str,
                                    device_fingerprint_hash: str, payload: Any,
                                    user_otel_attrs: dict | None = None) -> None:
    """Carry one question "which card does this sentence belong to" to the decision model and back.

    Stopgap until the Rust replacement: the socket and the decision client exist only here. The
    Rust data layer owns every rule (stored consent, questions, daily limit); nothing of the
    question or the answers is stored, logged or read here. ``answers: null`` is every other end.
    """
    data = payload if isinstance(payload, dict) else {}
    request_id = data.get("request_id")
    try:
        UUID(request_id if isinstance(request_id, str) else "")
    except ValueError:
        return
    _otel_span, _otel_token = start_ws_handler_span("orchestrator_route_get", user_id, payload, user_otel_attrs)
    try:
        answers = None
        if timeline_switch_on(config_manager, user_id, "timeline_orchestrator"):
            started = time.monotonic()
            try:
                async with asyncio.timeout(ROUTE_SECONDS):
                    answers, outcome = await _route_answers(secrets_manager, user_id, data)
            except (TimeoutError, httpx.HTTPError, DecisionProviderError, OSError, RuntimeError, ValueError) as exc:
                outcome = type(exc).__name__
            logger.info("[CHAT_ORCH] route question outcome=%s ms=%d", outcome, (time.monotonic() - started) * 1000)
        await manager.send_personal_message(
            {"type": ROUTE_MESSAGE, "payload": {"request_id": request_id, "answers": answers}},
            user_id, device_fingerprint_hash)
    finally:
        end_ws_handler_span(_otel_span, _otel_token)


async def _route_answers(secrets_manager: Any, user_id: str, data: dict) -> tuple[dict | None, str]:
    """The decision model's raw answers, or None with the reason in one word."""
    backend = _orchestration_backend()
    if backend is None:
        return None, "no_data_layer"
    asked = await backend.post("/internal/v1/orchestrator-questions", json={
        "enabled": True, "user_id": user_id, "chat_id": data.get("chat_id"), "route": data.get("route")})
    if asked.status_code != 200:
        return None, f"refused_{asked.status_code}"
    question = asked.json()
    # No second model and no retry: the questions were measured with this one, and time is short.
    # Naming the provider rules out every fallback: only one company ever sees the sentence.
    client = JevDecisionClient(provider="typesafe", secrets_manager=secrets_manager,
                               timeout_seconds=ROUTE_SECONDS, max_retries=0, allow_gemini=False)
    decision = await client.evaluate(state=question["state"], questions=question["questions"])
    return decision.model_dump()["answers"], "answered"


async def handle_orchestrator_message(*, manager: Any, config_manager: Any, user_id: str, device_fingerprint_hash: str,
                                      message_type: str, payload: Any) -> None:
    """Capabilities of the timeline, and reading or storing the owner's consent (first-party socket only).

    Stopgap until the Rust replacement: every rule is in the Rust data layer. There is always an answer.
    """
    enabled = timeline_switch_on(config_manager, user_id, "timeline_orchestrator")
    if message_type == "timeline_capabilities_get":
        switch = await conversation_rules(user_id, "switch", enabled=enabled) or {}
        answer = {"type": "timeline_capabilities", "payload": {
            "card_details": False, "orchestrator": switch.get("enabled") is True}}
    else:
        storing, data = message_type == "orchestrator_consent_set", payload if isinstance(payload, dict) else {}
        fields = {name: data.get(name) for name in ("decision", "orchestrator_chat_id")} if storing else {}
        consent = await conversation_rules(
            user_id, "store_consent" if storing else "read_consent", enabled=enabled, **fields)
        # "unavailable": nothing was read or stored; never shown as saved.
        answer = {"type": "orchestrator_consent", "payload": consent or {
            "state": "unavailable", "orchestrator_chat_id": None, "decided_at": None}}
        if storing and consent:
            await manager.broadcast_to_user(answer, user_id, exclude_device_hash=device_fingerprint_hash)
    await manager.send_personal_message(answer, user_id, device_fingerprint_hash)


async def handle_orchestrator_call_news(*, cache_service: Any, encryption_service: Any, config_manager: Any,
                                        user_id: str, payload: Any) -> bool:
    """Speak news of another chat in the owner's running call; True when it was queued.

    Stopgap until the Rust replacement: only connects the socket with the existing spoken updates.
    The device has stored the entry already. Without the stored yes for exactly this conversation,
    or without a call running in it, nothing is kept or said.
    """
    data = payload if isinstance(payload, dict) else {}
    chat_id, title, text = data.get("creator_chat_id"), data.get("title"), data.get("text")
    try:
        ids = {name: str(UUID(data.get(name))) for name in ("creator_chat_id", "spawned_chat_id", "event_message_id")}
    except (AttributeError, TypeError, ValueError):
        return False
    if not isinstance(text, str) or not 0 < len(text) <= CALL_NEWS_TEXT or not (
            title is None or isinstance(title, str) and len(title) <= CALL_NEWS_TITLE):
        return False
    if not timeline_switch_on(config_manager, user_id, "timeline_orchestrator"):
        return False
    consent = await conversation_rules(user_id, "read_consent", enabled=True) or {}
    if consent.get("state") != "granted" or consent.get("orchestrator_chat_id") != chat_id:
        return False
    if await interpretation.bound_call(cache_service=cache_service, user_id=user_id, chat_id=chat_id) is None:
        return False
    # The user asked for this work in the call, so it is no chain of automatic turns.
    await interpretation.reset_streak(cache_service=cache_service, user_id=user_id, chat_id=chat_id)
    return await interpretation.queue_event(
        cache_service=cache_service, encryption_service=encryption_service, user_id=user_id, debounce=False,
        payload={**ids, "action": "report", "title": title, "text": text, "created_at": int(time.time())})


async def offer_job_to_devices(*, manager: Any, cache_service: Any, encryption_service: Any,
                               user_id: str, job_id: str) -> None:
    """Deliver one job to every capable connected device (first claim wins)."""
    offer = await build_offer(cache_service=cache_service, encryption_service=encryption_service,
                              user_id=user_id, job_id=job_id)
    if offer is None:
        return
    for device_hash in list(manager.get_connections_for_user(user_id)):
        if manager.supports_chat_orchestration_jobs(user_id, device_hash):
            await manager.send_personal_message({"type": AVAILABLE_MESSAGE, "payload": offer},
                                                user_id, device_hash)


async def send_pending_chat_orchestration_jobs(*, manager: Any, cache_service: Any, encryption_service: Any,
                                               user_id: str, device_fingerprint_hash: str) -> None:
    """Re-offer unclaimed start_chat/creator_event jobs to a device that just connected."""
    if not manager.supports_chat_orchestration_jobs(user_id, device_fingerprint_hash):
        return
    for offer in await list_pending_offers(cache_service=cache_service, encryption_service=encryption_service,
                                           user_id=user_id):
        await manager.send_personal_message({"type": AVAILABLE_MESSAGE, "payload": offer},
                                            user_id, device_fingerprint_hash)
