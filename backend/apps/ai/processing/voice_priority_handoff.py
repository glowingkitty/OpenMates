"""Prefetch the ordinary compact Jev batch for an admitted first call turn."""

from __future__ import annotations

import asyncio
import hmac
import logging
from typing import Any

import httpx
from redis.exceptions import RedisError

from backend.apps.ai.processing.jev_decisions import evaluate_jev_decisions
from backend.apps.ai.processing.jev_preprocessing import (
    VOICE_PRIORITY_QUESTIONS, _early_routing_questions, _messages, _public_decision_questions,
    _question_batches,
)
from backend.apps.ai.processing.stage_one_handoff import request_fingerprint, routing_admission_is_current
from backend.core.api.app.services.cache import CacheService
from backend.core.api.app.services.billing_service import BillingService
from backend.core.api.app.services.directus import DirectusService
from backend.core.api.app.utils.encryption import EncryptionService
from backend.core.api.app.utils.server_mode import is_payment_enabled
from backend.shared.providers.typesafe.models import DecisionResponse
from backend.shared.python_utils import turn_timeline
from backend.shared.python_utils.chat_orchestration_spawns import OrchestrationError, seal, unseal
from backend.shared.python_utils.url_normalizer import extract_urls_from_text
from backend.shared.python_utils.voice_call_admission import require_active_voice_dispatch
from backend.shared.python_utils.voice_turn_completion import _client as call_jev_http_client

_TTL_SECONDS = 12
_tasks: set[asyncio.Task[None]] = set()
logger = logging.getLogger(__name__)


def _key(request: Any) -> str:
    return f"voice:priority:{request.voice_call_id}:{request.message_id}"


def schedule_first_voice_priority(request: Any, model: str | None, secrets: Any) -> None:
    """Keep admission and worker startup independent of the optional warm batch."""
    if (not model or secrets is None or len(_tasks) >= 32
            or not request.recovery_preflight_id or not request.recovery_task_id
            or request.chat_has_title or request.mate_id or request.voice_heard_boundary or request.active_input_reply
            or request.current_chat_summary or request.active_project_focus
            or (request.user_preferences or {}).get("workflow_ai") is True):
        return
    task = asyncio.create_task(_prefetch(request, model, secrets))
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)


def _candidate(request: Any) -> tuple[dict, dict] | None:
    messages = _messages(request.message_history)
    if (not messages or len(messages) > 2
            or messages[-1] != {"role": "user", "content": request.current_user_content}
            or (len(messages) == 2 and messages[0]["role"] != "assistant")):
        return None
    from backend.apps.ai.processing.preprocessor import _build_topic_areas_list, _sanitize_text_content

    text = messages[-1]["content"]
    if (sum(len(message["content"]) for message in messages) > 4000
            or extract_urls_from_text(text) or _sanitize_text_content(text) != text):
        return None
    state = {"messages": messages, "previous_category": None, "is_first_message": True,
             "recent_content_free_skill_activity": []}
    definitions = _early_routing_questions(_build_topic_areas_list(), False)
    definitions.update(_public_decision_questions(True))
    questions = {key: value for key, value in definitions.items() if key in VOICE_PRIORITY_QUESTIONS}
    return state, questions


async def _prefetch(request: Any, model: str, secrets: Any) -> None:
    from backend.core.api.app.services.chat_recovery_service import ChatRecoveryProtocolError

    cache = CacheService()
    encryption = EncryptionService(cache_service=cache)
    directus = DirectusService(cache_service=cache, encryption_service=encryption)
    timeline = {"turn_id": turn_timeline.request_turn_id(request), "user_id": request.user_id}
    try:
        async with asyncio.timeout(1.5):
            candidate = _candidate(request)
            if candidate is None:
                return
            state, questions = candidate
            binding = await require_active_voice_dispatch(cache, request)
            if not (binding and binding.spoken) or len(_question_batches(state, questions)) != 1:
                return
            async def has_balance() -> bool:
                if not is_payment_enabled():
                    return True
                balance = await BillingService(
                    cache_service=cache, directus_service=directus, encryption_service=encryption,
                ).get_authoritative_personal_balance(user_id=request.user_id, user_id_hash=request.user_id_hash)
                return balance > 0

            authorized, funded = await asyncio.gather(
                routing_admission_is_current(directus, request, request.recovery_task_id),
                has_balance(), return_exceptions=True,
            )
            for result in (authorized, funded):
                if isinstance(result, BaseException):
                    raise result
            if not authorized or not funded:
                return
            redis = await cache.client
            if not redis or not await redis.set(_key(request) + ":lease", "1", nx=True, ex=_TTL_SECONDS):
                return
            turn_timeline.mark("voice_priority_prefetch_start", **timeline)
            response = await evaluate_jev_decisions(
                state=state, questions=questions, secrets_manager=secrets, model_id=model,
                telemetry_task_id=f"{request.chat_id}_{request.message_id}",
                telemetry_purpose="preprocess_decision", http_client=call_jev_http_client(),
            )
            ciphertext = await seal(cache, encryption, request.user_id, {
                "task_id": request.recovery_task_id, "chat_id": request.chat_id,
                "call_id": request.voice_call_id, "message_id": request.message_id,
                "fingerprint": request_fingerprint(state, {"model": model, "questions": questions}),
                "response": response.model_dump(mode="json"),
            })
            if await cache.set(_key(request), ciphertext, ttl=_TTL_SECONDS):
                turn_timeline.mark("voice_priority_prefetch_ready", **timeline)
    except (ChatRecoveryProtocolError, OrchestrationError, RuntimeError, ValueError, OSError, RedisError, httpx.HTTPError) as error:
        logger.info("Voice Jev prefetch unavailable category=%s", type(error).__name__)
    finally:
        await directus.close()


async def load_voice_priority(
    request: Any, cache: Any, encryption: Any, model: str, *, state: dict, questions: dict,
) -> DecisionResponse | None:
    """Use only the exact admitted worker turn and exact ordinary Jev input."""
    if request.chat_has_title or not request.recovery_task_id:
        return None
    try:
        saved = await cache.get_and_delete(_key(request))
        if saved is None:
            return None
        binding = await require_active_voice_dispatch(cache, request)
        if not (binding and binding.spoken):
            return None
        record = await unseal(cache, encryption, request.user_id, saved)
        if not isinstance(record, dict) or any(record.get(field) != getattr(request, source) for field, source in (
            ("task_id", "recovery_task_id"), ("chat_id", "chat_id"),
            ("call_id", "voice_call_id"), ("message_id", "message_id"),
        )):
            return None
        digest = record.get("fingerprint")
        if not isinstance(digest, str) or not hmac.compare_digest(
            digest, request_fingerprint(state, {"model": model, "questions": questions}),
        ):
            return None
        response = DecisionResponse.model_validate(record.get("response"))
        if set(response.answers) != set(questions) or any(
            response.answers[key].type != question["type"] for key, question in questions.items()
        ):
            return None
        turn_timeline.mark("voice_priority_prefetch_reused")
        return response
    except (OrchestrationError, RuntimeError, ValueError, OSError, RedisError, httpx.HTTPError) as error:
        logger.info("Voice Jev prefetch unusable category=%s", type(error).__name__)
        return None
