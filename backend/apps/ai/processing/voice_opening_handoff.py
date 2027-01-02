"""Transfer a matching call draft to its canonical worker using the owner's Vault key."""

from __future__ import annotations

import asyncio
from hashlib import sha256
import hmac
import json
import logging
import re
from time import monotonic
from typing import TYPE_CHECKING, Any, AsyncIterator, Iterable
from uuid import uuid4

from fastapi import HTTPException
from redis.exceptions import RedisError

from backend.apps.ai.processing.fast_voice_opening import (
    VoiceOpening, _opening_safety, _parse_draft, draft_opening_text, voice_provider_allowed,
    VoiceOpeningConnections,
)
from backend.core.api.app.utils.server_mode import is_payment_enabled
from backend.shared.python_utils import turn_timeline
from backend.shared.python_utils.chat_orchestration_spawns import OrchestrationError, redis_client, seal, unseal
from backend.shared.python_utils.voice_call_admission import require_active_voice_dispatch

if TYPE_CHECKING:
    from backend.apps.audio.assistant_speech.call_credit import CallSpeechCredit

logger = logging.getLogger(__name__)
HANDOFF_TTL_SECONDS = 12
PENDING_HANDOFF_WAIT_SECONDS = 0.3
PENDING_HANDOFF_POLL_SECONDS = 0.04
CALL_ANSWER_STALLED_SECONDS = 12.0
ENGINE_CALL_TTL_SECONDS = 24 * 3600
TYPED_DRAFT_TTL_SECONDS = 60
TYPED_ANSWER_TTL_SECONDS = 600
# The draft's model began about a second before the worker could ask one itself.
TYPED_CLAIM_WAIT_SECONDS = 1.5
# Reasoning level that the engine asks for a typed answer; another wish needs the ordinary request.
_TYPED_REASONING = "LOW"
_LOCAL_FILE_RESTATEMENT_MODEL = "local/file-request-restatement"
_FILE_CREATION = re.compile(r"\s*(?:please\s+)?(?:create|make|add)\s+(?:a\s+)?(?:new\s+)?file\b", re.IGNORECASE)
_FINAL_DRAFT_HEAD_START_SECONDS = 0.2


def _file_restatement(text: str) -> VoiceOpening | None:
    if not _FILE_CREATION.match(text):
        return None
    return VoiceOpening("You want to create a file.", False, _LOCAL_FILE_RESTATEMENT_MODEL)


async def _select_call_draft(draft_job: asyncio.Task[VoiceOpening | None],
                             fallback: VoiceOpening | None) -> VoiceOpening | None:
    if fallback is None:
        return await draft_job
    try:
        async with asyncio.timeout(_FINAL_DRAFT_HEAD_START_SECONDS):
            candidate = await asyncio.shield(draft_job)
    except (TimeoutError, RuntimeError, OSError):
        candidate = None
    if candidate is not None:
        return candidate
    turn_timeline.mark("voice_provisional_file_restatement")
    return fallback


def _key(call_id: str, message_id: str) -> str:
    return f"voice:opening:{call_id}:{message_id}"


def _engine_call_key(call_id: str) -> str:
    return f"voice:engine-call:{call_id}"


async def mark_engine_call(cache: Any, call_id: str) -> None:
    """Tell the worker that a voice engine answers in this call.

    The worker follows this mark and not its own setting. Two processes with
    different settings would otherwise both answer and bill one turn.
    """
    if not await cache.set(_engine_call_key(call_id), True, ttl=ENGINE_CALL_TTL_SECONDS):
        raise RuntimeError("Voice engine call could not be marked")


async def record_call_prefix(
    *, cache: Any, encryption: Any, user_id: str, chat_id: str, message_id: str,
    task_id: str, utterance: str, opening: VoiceOpening, first: bool = False,
) -> bool:
    """Keep accepted text for its canonical turn, including delivery after hangup.

    The voice engine's ``first`` copy also claims the turn: it fails once the worker has begun.
    """
    data = await seal(cache, encryption, user_id, {
        "chat": chat_id, "message": message_id, "task": task_id,
        "digest": sha256(utterance.encode()).hexdigest(),
        "text": opening.text, "alone": opening.alone, "model": opening.model, "answer": opening.answer,
    })
    if opening.answer:
        data = {**data, "answer": True}
    if first:
        client = await redis_client(cache)
        return bool(await client.set(f"voice:spoken-prefix:{task_id}", json.dumps(data), ex=600, nx=True))
    return bool(await cache.set(f"voice:spoken-prefix:{task_id}", data, ttl=600))


async def call_answers(cache: Any, task_id: str) -> bool:
    """Whether the voice engine already speaks in this turn: its answer, or that it hands the question over."""
    data = await cache.get(f"voice:spoken-prefix:{task_id}")
    return isinstance(data, dict) and data.get("answer") is True


def answer_report(opening: VoiceOpening, config: Any, *, cache_pricing_enabled: bool) -> tuple[Any, ...]:
    """Bill a spoken answer like the worker's own: the provider's report with this route and price."""
    from backend.apps.ai.llm_providers.anthropic_shared import AnthropicUsageMetadata
    from backend.apps.ai.llm_providers.google_client import GoogleUsageMetadata
    from backend.apps.ai.llm_providers.openai_shared import OpenAIUsageMetadata
    from backend.apps.ai.processing.model_usage_tracker import ModelUsageTracker
    from backend.apps.ai.utils.llm_utils import _configured_server_region, _snapshot_for_customer_scope, _tag_main_usage

    usage, suggestion = opening.answer["usage"], opening.answer["suggestion"]
    server, (provider, model) = usage["server"], opening.model.split("/", 1)
    region = _configured_server_region(opening.model, server, usage["server_model"])
    pricing = config.get_model_pricing(provider, model, inference_host=server, region=region)
    event = _tag_main_usage(
        {"anthropic": AnthropicUsageMetadata, "google_ai_studio": GoogleUsageMetadata,
         "openai": OpenAIUsageMetadata, "inception": OpenAIUsageMetadata}[server](**usage["fields"]),
        model_id=opening.model, server_id=server, attempt_id=uuid4().hex, region=region,
        tariff_snapshot=_snapshot_for_customer_scope(pricing, cache_pricing_enabled=cache_pricing_enabled) if pricing else None,
    )
    tracker = ModelUsageTracker()
    tracker.record_reported_usage(model_id=opening.model, normalized_usage=event._normalized_llm_usage)
    tracker.mark_successful_model(opening.model)
    return (*([{"__suggested_followup_message__": True, "suggested_followup_message": suggestion}] if suggestion else []),
            tracker.sentinel(tool_inference_iterations=0), event)


async def read_call_prefix(cache: Any, encryption: Any, request: Any, task_id: str) -> VoiceOpening | None:
    """Recover the same approved prose, waiting while the voice engine still writes its answer."""
    opening, moved = await _read_call_prefix(cache, encryption, request, task_id), monotonic()
    while opening is not None and (opening.answer or {}).get("state") == "pending":
        if monotonic() - moved > CALL_ANSWER_STALLED_SECONDS:
            break
        await asyncio.sleep(PENDING_HANDOFF_POLL_SECONDS)
        newer = await _read_call_prefix(cache, encryption, request, task_id) or opening
        opening, moved = newer, moved if newer == opening else monotonic()
    return opening


async def _read_call_prefix(cache: Any, encryption: Any, request: Any, task_id: str) -> VoiceOpening | None:
    """Read one copy, only for the already admitted current request."""
    from backend.shared.python_utils.voice_call_admission import call_speech_task_id

    try:
        if not isinstance(request.message_id, str) or call_speech_task_id(request.message_id) != task_id:
            return None
        data = await cache.get(f"voice:spoken-prefix:{task_id}")
        if data is None and request.voice_call_id and await cache.get(_engine_call_key(request.voice_call_id)):
            # From here on the turn is the worker's, unless the engine was faster.
            client = await redis_client(cache)
            if not await client.set(f"voice:spoken-prefix:{task_id}", "worker", ex=600, nx=True):
                data = await cache.get(f"voice:spoken-prefix:{task_id}")
        if not isinstance(data, dict) or not isinstance(request.current_user_content, str):
            return None
        body = await unseal(cache, encryption, request.user_id, data)
        if (not isinstance(body, dict)
                or (body.get("chat"), body.get("message"), body.get("task")) != (
                    request.chat_id, request.message_id, task_id,
                )
                or body.get("digest") != sha256(request.current_user_content.encode()).hexdigest()
                or not isinstance(body.get("text"), str) or not isinstance(body.get("model"), str)
                or type(body.get("alone")) is not bool):
            return None
        if body.get("answer"):
            return VoiceOpening(body["text"], body["alone"], body["model"], body["answer"])
        route = "ALONE" if body["alone"] else "HANDOFF"
        return _parse_draft(f"{route}\n{body['text']}", body["model"])
    except (TypeError, ValueError, RuntimeError, OrchestrationError, RedisError) as error:
        logger.info("Call prefix unavailable category=%s", type(error).__name__)
        return None


def _typed_key(user_id: str, turn_id: str) -> str:
    return "typed:answer:" + sha256(f"{user_id}:{turn_id}".encode()).hexdigest()


def conversation_digest(rows: Iterable[tuple[str, Any]]) -> str:
    """Name one exact conversation without keeping its words."""
    return sha256(json.dumps([[role, content] for role, content in rows], ensure_ascii=False).encode()).hexdigest()


async def announce_typed_answer(cache: Any, user_id: str, turn_id: str) -> bool:
    """Tell the worker that an answer to this question is being prepared; true only once for each question."""
    client = await redis_client(cache)
    return bool(await client.set(f"{_typed_key(user_id, turn_id)}:draft", "1", ex=TYPED_DRAFT_TTL_SECONDS, nx=True))


async def leave_typed_answer(cache: Any, user_id: str, turn_id: str) -> None:
    """Tell the worker that no prepared answer comes, so that it does not wait for one."""
    client = await redis_client(cache)
    await client.set(_typed_key(user_id, turn_id), json.dumps("left"), ex=TYPED_ANSWER_TTL_SECONDS, nx=True)


async def record_typed_answer(
    *, cache: Any, encryption: Any, user_id: str, turn_id: str, scope: dict[str, str], utterance: str,
    opening: VoiceOpening, first: bool, picture: dict[str, Any] | None = None,
) -> bool:
    """Keep the approved part of a prepared answer for the worker, sealed with the owner's key.

    The first copy claims the question: it fails once the worker has begun an answer of its own.
    """
    data = await seal(cache, encryption, user_id, {
        **scope, "digest": sha256(utterance.encode()).hexdigest(),
        "text": opening.text, "alone": opening.alone, "model": opening.model, "answer": opening.answer,
        "picture": picture,
    })
    client = await redis_client(cache)
    return bool(await client.set(
        _typed_key(user_id, turn_id), json.dumps(data), ex=TYPED_ANSWER_TTL_SECONDS, nx=first, xx=not first,
    ))


def _typed_difference(request: Any, preprocessing: Any, body: dict[str, Any]) -> str | None:
    """Name the first thing in which the worker's own checks differ from what the answer was prepared for."""
    model = preprocessing.selected_main_llm_model_id
    history = [(row.role, row.content) for row in request.message_history or []]
    content = request.current_user_content
    if history and history[-1][0] == "user":
        content = history.pop()[1]
    checks = {
        "scope": (body.get("chat"), body.get("message")) == (request.chat_id, request.message_id),
        "words": isinstance(content, str) and body.get("digest") == sha256(content.encode()).hexdigest(),
        "history": body.get("conversation") == conversation_digest(history),
        "model": body.get("model") == model and not preprocessing.credit_direct_hosts,
        "effort": preprocessing.requested_reasoning_level == _TYPED_REASONING,
        "mate": body.get("category") == preprocessing.category,
        "language": body.get("language") == preprocessing.output_language,
        "tools": not (preprocessing.relevant_app_skills or preprocessing.user_requested_skills_only
                      or preprocessing.enable_subchats or preprocessing.relevant_workflows),
        "focus": not (preprocessing.relevant_focus_modes or preprocessing.user_requested_focus_only
                      or preprocessing.pending_project_focus_id or preprocessing.pending_project_catalog_id
                      or preprocessing.pending_project_create or preprocessing.pending_project_specialist),
        "saved_data": not (preprocessing.load_app_settings_and_memories or preprocessing.relevant_rules
                           or preprocessing.relevant_related_work),
        "advice": not preprocessing.requires_advice_disclaimer,
    }
    return next((name for name, same in checks.items() if not same), None)


def _typed_request(request: Any) -> bool:
    """Only a first answer to an ordinary question of a signed-in person in their own chat."""
    return bool(
        request.user_id and request.recovery_turn_id and isinstance(request.message_id, str)
        and not (request.voice_mode or request.is_incognito or request.is_external or request.team_id
                 or request.active_focus_id or request.active_project_focus or request.current_project
                 or request.mate_id or request.same_turn_checkpoint or request.active_input_reply
                 or request.active_input_steer_task_id or request.accepted_plan_context
                 or request.mentioned_settings_memories_cleartext or (request.learning_mode or {}).get("enabled")
                 or request.is_app_settings_memories_continuation or request.is_focus_mode_continuation
                 or request.is_async_skill_continuation or request.is_connected_account_permission_continuation
                 or request.is_sub_chat_continuation
                 or request.parent_id or request.is_sub_chat or request.custom_rule_documents))


class TypedAnswerFollower:
    """Shows the answer that was prepared while the checks of its question still ran.

    The worker asks for it only after its own safety, permission, credit and model decisions. It uses the
    answer only when these agree with what the answer was prepared for.
    """

    def __init__(self, cache: Any, encryption: Any, request: Any) -> None:
        self._cache, self._encryption, self._request = cache, encryption, request
        self._key = _typed_key(request.user_id, request.recovery_turn_id)
        self._raw: Any = None
        self._picture: dict[str, Any] | None = None
        self.opening: VoiceOpening | None = None

    async def _read(self) -> dict[str, Any] | None:
        """Open the newest copy; ``None`` while it is the one that is already known."""
        raw = await (await redis_client(self._cache)).get(self._key)
        if raw is None or raw == self._raw:
            return None
        self._raw = raw
        data = json.loads(raw)
        if not isinstance(data, dict):
            return None
        body = await unseal(self._cache, self._encryption, self._request.user_id, data)
        self.opening = VoiceOpening(body["text"], body["alone"], body["model"], body["answer"])
        self._picture = body.get("picture")
        return body

    async def claim(self, preprocessing: Any) -> bool:
        """Take the prepared answer, or keep the question; whichever claims it first answers it."""
        client = await redis_client(self._cache)
        if not await client.exists(f"{self._key}:draft"):
            return False
        until = monotonic() + TYPED_CLAIM_WAIT_SECONDS
        while (body := await self._read()) is None and self._raw is None:
            if monotonic() > until and await client.set(
                    self._key, json.dumps("worker"), ex=TYPED_ANSWER_TTL_SECONDS, nx=True):
                turn_timeline.mark("typed_answer_not_waited_for")
                return False
            await asyncio.sleep(PENDING_HANDOFF_POLL_SECONDS)
        if body is None:
            turn_timeline.mark("typed_answer_left")
            return False
        difference = _typed_difference(self._request, preprocessing, body)
        turn_timeline.mark(f"typed_answer_differs_{difference}" if difference else "typed_answer_used")
        return difference is None

    async def follow(self, ordinary: AsyncIterator[Any], report: Any, *, answer_id: str) -> AsyncIterator[Any]:
        """Show the answer while it grows. One that breaks off is completed by the ordinary answer.

        The data of a picture that came with it waits in the timeline service for the end of the answer, when the
        device asks for its picture. Without it, or when it is refused there, the service makes the picture itself.
        """
        shown, moved = "", monotonic()
        while True:
            opening = self.opening
            if len(opening.text) > len(shown) and opening.text.startswith(shown):
                yield opening.text[len(shown):]
                shown, moved = opening.text, monotonic()
            if opening.answer["state"] != "pending" or monotonic() - moved > CALL_ANSWER_STALLED_SECONDS:
                break
            await asyncio.sleep(PENDING_HANDOFF_POLL_SECONDS)
            try:
                await self._read()
            except (TypeError, ValueError, KeyError, RuntimeError, OSError, OrchestrationError, RedisError) as error:
                logger.info("Prepared answer copy unavailable category=%s", type(error).__name__)
        if opening.answer["state"] == "done":
            if self._picture is not None:
                from backend.core.api.app.services.chat_timeline import written_picture

                if await written_picture(self._request.user_id, answer_id=answer_id, picture=self._picture):
                    turn_timeline.mark("typed_answer_picture_written")
            usage = opening.answer["usage"] or {}
            logger.info("Prepared typed answer used host=%s model=%s", usage.get("server"), usage.get("server_model"))
            for item in report(opening):
                yield item
            return
        turn_timeline.mark("typed_answer_broke_off")
        yield "\n\n"
        async for item in ordinary:
            yield item


async def take_typed_answer(cache: Any, encryption: Any, request: Any, preprocessing: Any) -> TypedAnswerFollower | None:
    """The prepared answer of an admitted and checked typed question, or ``None`` for the ordinary way."""
    if not _typed_request(request):
        return None
    follower = TypedAnswerFollower(cache, encryption, request)
    try:
        return follower if await follower.claim(preprocessing) else None
    except (TypeError, ValueError, KeyError, RuntimeError, OSError, OrchestrationError, RedisError) as error:
        logger.info("Prepared answer unavailable category=%s", type(error).__name__)
        return None


async def prepare_call_opening(
    *, model: str, text: str, preferences: dict, secrets: Any, billing: Any,
    user_id: str, user_hash: str, message_id: str,
    connections: VoiceOpeningConnections | None = None,
    credit_hold: asyncio.Future[CallSpeechCredit | None] | None = None,
    mercury_deadline: float | None = None,
    exact_final: bool = False,
) -> VoiceOpening | None:
    """Run only the permitted ephemeral draft and its opening-specific Jev check."""
    turn_timeline.bind_turn(message_id, user_id)
    turn_timeline.mark("voice_provisional_request")
    # Call setup already verified identity, consent and the wallet. Refresh the
    # wallet in parallel with the reversible draft, which cannot release audio.
    draft_job = asyncio.create_task(draft_opening_text(
        model, text, preferences, secrets, connections, mercury_deadline=mercury_deadline,
    ))
    try:
        async with asyncio.timeout(2.5):
            if is_payment_enabled():
                turn_timeline.mark("voice_provisional_credit_start")
                if credit_hold is not None:
                    funded = await asyncio.shield(credit_hold) is not None
                else:
                    funded = await billing.get_authoritative_personal_balance(
                        user_id=user_id, user_id_hash=user_hash,
                    ) > 0
                turn_timeline.mark("voice_provisional_credit_end")
                if not funded:
                    return None
            draft = await _select_call_draft(draft_job, _file_restatement(text) if exact_final else None)
            if draft is None:
                return None
            turn_timeline.mark("voice_provisional_jev_request")
            if await _opening_safety(draft, text, secrets, message_id, reuse_call_transport=True):
                turn_timeline.mark("voice_provisional_jev_approved")
                return draft
    except (TimeoutError, RuntimeError, ValueError, OSError, RedisError, HTTPException) as error:
        logger.info("Provisional voice opening unavailable category=%s", type(error).__name__)
    finally:
        if not draft_job.done():
            draft_job.cancel()
        await asyncio.gather(draft_job, return_exceptions=True)
    return None


def same_spoken_words(provisional: str, final: str) -> bool:
    """True when the two transcripts differ only in casing, spacing or punctuation."""
    words = re.compile(r"\w+")
    first = words.findall(provisional.casefold())
    return bool(first) and first == words.findall(final.casefold())


async def reapprove_call_opening(
    task: asyncio.Task[VoiceOpening | None], final: str, secrets: Any, message_id: str,
) -> VoiceOpening | None:
    """Keep an early draft for a formatting-only final, but run Jev on the exact final text."""
    draft = await task
    if draft is None:
        return None
    turn_timeline.mark("voice_provisional_jev_request")
    try:
        if await _opening_safety(draft, final, secrets, message_id, reuse_call_transport=True):
            turn_timeline.mark("voice_provisional_jev_approved")
            return draft
    except (TimeoutError, RuntimeError, ValueError, OSError, RedisError, HTTPException) as error:
        logger.info("Final voice opening check unavailable category=%s", type(error).__name__)
    return None


async def transfer_call_opening(
    *, task: asyncio.Task[VoiceOpening | None], provisional: str, final: str,
    owner: str, call_id: str, chat_id: str, message_id: str, cache: Any, encryption: Any,
) -> None:
    """Seal only a byte-for-byte match. The worker verifies its canonical input independently."""
    if provisional != final:
        task.cancel()
        return
    key = _key(call_id, message_id)
    pending = f"{key}:pending"
    turn_timeline.mark("voice_provisional_exact_match", turn_id=message_id, user_id=owner)
    try:
        if not task.done():
            await cache.set(pending, True, ttl=HANDOFF_TTL_SECONDS)
        draft = await task
        if draft is not None:
            ciphertext = await seal(cache, encryption, owner, {
                "call": call_id, "chat": chat_id, "message": message_id,
                "digest": sha256(final.encode()).hexdigest(),
                "line": draft.text, "alone": draft.alone, "model": draft.model,
            })
            if not await cache.set(key, ciphertext, ttl=HANDOFF_TTL_SECONDS):
                logger.info("Matched voice opening cache unavailable")
    except (OrchestrationError, RuntimeError, ValueError, OSError, RedisError) as error:
        logger.info("Matched voice opening transfer unavailable category=%s", type(error).__name__)
    finally:
        await cache.delete(pending)


async def take_call_opening(request: Any, cache: Any, encryption: Any) -> VoiceOpening | None:
    """Consume only the live call's approved draft with a matching canonical user message."""
    try:
        binding = await require_active_voice_dispatch(cache, request)
        if not binding or not binding.spoken:
            return None
        key = _key(request.voice_call_id, request.message_id)
        saved = await cache.get_and_delete(key)
        if saved is None and await cache.get(f"{key}:pending"):
            try:
                async with asyncio.timeout(PENDING_HANDOFF_WAIT_SECONDS):
                    while saved is None:
                        await asyncio.sleep(PENDING_HANDOFF_POLL_SECONDS)
                        saved = await cache.get_and_delete(key)
                        if saved is None and not await cache.get(f"{key}:pending"):
                            break
            except TimeoutError:
                turn_timeline.mark("voice_provisional_handoff_wait_elapsed")
        if saved is None:
            return None
        body = await unseal(cache, encryption, request.user_id, saved)
        text = request.current_user_content
        if (not isinstance(body, dict) or not isinstance(text, str)
                or body.get("call") != request.voice_call_id or body.get("chat") != request.chat_id
                or body.get("message") != request.message_id or not isinstance(body.get("digest"), str)
                or not hmac.compare_digest(body["digest"], sha256(text.encode()).hexdigest())):
            return None
        route, line, alone = body.get("model"), body.get("line"), body.get("alone")
        if not isinstance(route, str) or not isinstance(line, str) or type(alone) is not bool:
            return None
        draft = _parse_draft(f'{"ALONE" if alone else "HANDOFF"}\n{line}', route)
        if route == _LOCAL_FILE_RESTATEMENT_MODEL:
            if draft != _file_restatement(text):
                return None
        elif not voice_provider_allowed(route, request.user_preferences):
            return None
        if draft is not None:
            turn_timeline.mark("voice_provisional_reused")
        return draft
    except (OrchestrationError, RuntimeError, ValueError, OSError, RedisError) as error:
        logger.info("Matched voice opening unavailable to worker category=%s", type(error).__name__)
        return None
