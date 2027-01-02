"""Own the persistent synthesis socket and ordered turns of one authenticated call."""
from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
import hmac
import json
import os
import logging
import re
from time import monotonic
from typing import Any
from uuid import UUID
from fastapi import HTTPException
from redis.exceptions import RedisError

from backend.apps.ai.assistant_speech.call_mailbox import CallSpeechMailbox
from backend.apps.ai.assistant_speech.projection import (
    project_streaming_speech_segment, voice_speech_source_boundaries,
)
from backend.apps.ai.assistant_speech.streaming import ImmutableSpeechBoundaryTracker
from backend.apps.ai.assistant_speech.voice_context import call_engine_setup
from backend.apps.ai.processing import answer_safety
from backend.apps.ai.processing.fast_voice_opening import VoiceOpening
from backend.apps.ai.processing.voice_opening_handoff import mark_engine_call, record_call_prefix
from backend.apps.ai.utils.mate_utils import load_mates_config
from backend.apps.audio.assistant_speech.call_credit import CallSpeechCredit
from backend.apps.audio.assistant_speech.realtime_turn import (
    RealtimeSpeechTurn, create_realtime_call_provider, create_realtime_speech_turn,
)
from backend.apps.audio.assistant_speech.voice_profiles import resolve_assistant_voice_profile
from backend.core.api.app.services.ai_cached_history import load_cached_ai_history
from backend.core.api.app.services.chat_timeline import written_picture
from backend.core.api.app.services.sub_chat_orchestration_service import SubChatOrchestrationProtocolError
from backend.shared.python_utils.chat_orchestration_spawns import OrchestrationError
from backend.shared.python_utils.learning_mode import build_learning_mode_context, is_learning_mode_enabled
from backend.shared.python_utils.safety_decisions import evaluate_safety_decision
from backend.shared.python_utils.voice_turn_completion import _client as call_jev_http_client
from backend.shared.python_utils.fast_voice_settings import early_call_opening_enabled
from backend.core.api.app.services.project_write_authorization_service import ProjectWriteAuthorizationService
from backend.core.api.app.utils.server_mode import is_payment_enabled
from backend.shared.providers.elevenlabs.call_realtime import ElevenLabsCallSocket
from backend.shared.providers.typesafe.client import DecisionProviderError
from backend.shared.python_utils import turn_timeline
from backend.shared.python_utils.assistant_speech_audio import validate_assistant_speech_audio_event
from backend.shared.python_utils.voice_call_admission import call_speech_task_id
from backend.shared.python_utils.voice_call_registry import require_active_call

_ASSISTANT_ID = re.compile(r"[0-9a-f]{64}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
_LANGUAGE = re.compile(r"[a-z]{2}")
# The voice service ends an idle session after two minutes and any session after one hour.
_KEEP_WARM_INTERVAL = 30.0
_KEEP_WARM_TIMEOUT = 5.0
_WARM_PROVIDER_MAX_AGE = 50 * 60
_MAX_PREPARED_PROVIDERS = 3
_EARLY_OPENING_RECEIPT_WAIT = 10.0
# The engine leaves a turn by itself about two seconds after its admission.
_ENGINE_VERDICT_WAIT = 3.0
# Longest wait for handing an already started first clause to its track.
_VOICE_AHEAD_WAIT = 0.3
# It may finish a spoken answer as text for ten seconds after the call.
_ENGINE_EXIT_WAIT = 15.0
_PREFIX_RECORD_ATTEMPTS = 3
_PREFIX_RECORD_BACKOFF = 0.1
active_warm_speech: dict[str, WarmCallSpeech] = {}
_engine_tasks: set[asyncio.Task[None]] = set()
logger = logging.getLogger(__name__)


async def _marked(awaitable: Awaitable[Any], mark: str) -> Any:
    """Await one parallel opening gate and mark when it resolved (dev/CI turn timeline)."""
    result = await awaitable
    turn_timeline.mark(mark)
    return result


@dataclass(frozen=True)
class CallSpeechIdentity:
    user_id: str
    session_id: str
    chat_id: str
    call_id: str


@dataclass(frozen=True)
class _PreparedProvider:
    session: Any
    opening: asyncio.Task[None]
    started_at: float

    def usable(self) -> bool:
        return (
            monotonic() - self.started_at < _WARM_PROVIDER_MAX_AGE
            and not (self.opening.done() and
                     (self.opening.cancelled() or self.opening.exception() is not None))
        )

    async def close(self) -> None:
        self.opening.cancel()
        await asyncio.gather(self.opening, return_exceptions=True)
        await self.session.cancel()


@dataclass
class _VoiceAhead:
    """The voice of a first clause that is still being checked; nobody can hear it yet."""

    prepared: _PreparedProvider
    identity: tuple[str, str]
    text: str
    sending: asyncio.Task[None]


class WarmCallSpeech:
    """Keep provider and key preparation outside the bound turn."""

    def __init__(self, identity: CallSpeechIdentity, *, cache: Any, encryption: Any,
                 directus: Any, secrets: Any, chat_key: str | None,
                 account_language: str, selected_context: dict[str, Any],
                 send: Callable[[dict[str, Any]], Awaitable[None]], mate_category: str | None = None,
                 raw_pcm: bool = False) -> None:
        self.identity = identity
        self._cache, self._directus, self._secrets, self._encryption = cache, directus, secrets, encryption
        self._raw_pcm = raw_pcm
        self._socket = ElevenLabsCallSocket(raw_pcm=raw_pcm)
        self._mailbox = CallSpeechMailbox(
            cache=cache, encryption=encryption, user_id=identity.user_id,
            session_id=identity.session_id, chat_id=identity.chat_id, call_id=identity.call_id,
            dispatch=self._dispatch,
        )
        self._profiles: dict[str, str] = {}
        self._mates: dict[str, str] = {}
        self._chat_key = chat_key
        self._language = account_language
        self._initial_mate_category = mate_category
        self._prepared_providers: dict[tuple[str, str], _PreparedProvider] = {}
        self._retired_providers: set[asyncio.Task[None]] = set()
        self._voices_ahead: dict[str, _VoiceAhead] = {}
        self._keeping_warm: asyncio.Task[None] | None = None
        self._send = send
        self._selected_focus = selected_context.get("active_focus")
        self._memory_categories = tuple(selected_context.get("app_settings_memories_metadata", [])[:8])
        self._project_focus: dict[str, Any] | None = None
        self._final: dict[str, tuple[str, asyncio.Task[VoiceOpening | None]]] = {}
        self._pending_opening: dict[str, asyncio.Task[None]] = {}
        self._admission_receipts: dict[str, asyncio.Future[int | None]] = {}
        self._openings: set[asyncio.Task[None]] = set()
        self._active: tuple[str, str, RealtimeSpeechTurn] | None = None
        self._draining: set[asyncio.Task[None]] = set()
        self._turn_lock = asyncio.Lock()
        self._funding: asyncio.Task[CallSpeechCredit | None] | None = None
        self._credits: dict[str, CallSpeechCredit] = {}
        self._engine: asyncio.subprocess.Process | None = None
        self._engine_user: dict[str, Any] = {}
        self._engine_silent = False
        self._verdicts: dict[str, asyncio.Future[bool]] = {}
        self._claim_lock = asyncio.Lock()
        self._engine_speech: dict[str, tuple[RealtimeSpeechTurn, ImmutableSpeechBoundaryTracker]] = {}
        self._decisions: dict[str, asyncio.Task[Any]] = {}

    async def open_engine(self, program: str | None, *, config: Any, restrictions: dict[str, Any]) -> None:
        """Start the call's own voice engine. Without it every turn uses the ordinary path."""
        if program is None:
            return
        user = self._engine_user = await self._cache.get_user_by_id(self.identity.user_id) or {}
        if (is_learning_mode_enabled(build_learning_mode_context(user))
                or is_payment_enabled() and (self._funding is None or await asyncio.shield(self._funding) is None)):
            return
        setup, pictures = await asyncio.gather(call_engine_setup(
            chat_id=self.identity.chat_id, category=self._initial_mate_category, language=self._language,
            preferences={**user, **restrictions}, cache=self._cache, secrets=self._secrets, config=config,
        ), written_picture(self.identity.user_id))
        setup["prompt"]["pictures"] = pictures
        await mark_engine_call(self._cache, self.identity.call_id)
        self._engine = await asyncio.create_subprocess_exec(
            program, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL, limit=1 << 20,
            env={"HTTPS_PROXY": os.environ.get("HTTPS_PROXY", "")},
        )
        self._engine_task(self._follow_engine(self._engine))
        self.tell_engine("open", setup=setup)
        logger.info("Voice engine started models=%d", len(setup["models"]))

    @staticmethod
    def _engine_task(work: Any) -> None:
        # Outlives the call: a spoken answer still completes as text after a hang-up.
        task = asyncio.create_task(work)
        _engine_tasks.add(task)
        task.add_done_callback(_engine_tasks.discard)
        task.add_done_callback(lambda done: done.cancelled() or done.exception())

    def tell_engine(self, operation: str, **fields: Any) -> None:
        engine = self._engine
        if engine is not None and engine.stdin is not None and not engine.stdin.is_closing():
            engine.stdin.write(json.dumps({"op": operation, **fields}).encode() + b"\n")

    async def _follow_engine(self, engine: asyncio.subprocess.Process) -> None:
        try:
            while line := await engine.stdout.readline():
                event = json.loads(line)
                if event["ev"] == "call":
                    self._engine_task(self._serve_engine(event))
                elif event["ev"] == "mark":
                    turn_timeline.mark(event["name"], at_ms=turn_timeline.now_ms() - event["ago"], turn_id=event["turn"],
                                       user_id=self.identity.user_id)
                elif event["turn"] in self._verdicts:
                    self._settle(event["turn"], event["spoken"])
        except (ValueError, KeyError, OSError) as error:
            logger.warning("Voice engine stream ended category=%s", type(error).__name__)
        finally:
            self._engine = None
            # A claim that is being written right now decides its own turn.
            async with self._claim_lock:
                for turn_id in self._verdicts:
                    self._settle(turn_id, False)
            if engine.returncode is None:
                engine.stdin.close()

    def _settle(self, turn_id: str, spoken: bool) -> None:
        """Decide once who speaks a turn: the engine or the ordinary path."""
        if not spoken:
            self._drop_voice_ahead(turn_id)
        if not self._verdicts[turn_id].done():
            self._verdicts[turn_id].set_result(spoken)

    async def _end_engine(self, engine: asyncio.subprocess.Process) -> None:
        """An engine that ignores the end of the call must not stay behind."""
        try:
            async with asyncio.timeout(_ENGINE_EXIT_WAIT):
                await engine.wait()
        except TimeoutError:
            logger.warning("Voice engine stopped after the call")
            engine.kill()

    async def _serve_engine(self, event: dict[str, Any]) -> None:
        """Run one existing function for the engine; a failure is answered with null, which means no."""
        # The time marks of the speech this starts belong to the engine's turn.
        turn_timeline.bind_turn(event["turn"], self.identity.user_id)
        value = None
        try:
            value = await getattr(self, f"_engine_{event['name']}")(event["turn"], **event["args"] or {})
        except (DecisionProviderError, HTTPException, OrchestrationError, SubChatOrchestrationProtocolError, RedisError,
                TimeoutError, OSError, RuntimeError, ValueError, KeyError, TypeError) as error:
            logger.info("Voice engine request failed name=%s category=%s", event["name"], type(error).__name__)
        self.tell_engine("reply", id=event["id"], value=value)

    async def _engine_history(self, turn_id: str) -> dict[str, Any]:
        from backend.apps.ai.processing.main_processor import build_clock_instruction, validated_user_timezone
        from backend.apps.ai.utils.llm_utils import _transform_message_history_for_llm

        user_id, chat_id = self.identity.user_id, self.identity.chat_id
        loaded, stored, (_, archived) = await asyncio.gather(
            load_cached_ai_history(
                cache_service=self._cache, encryption_service=self._encryption, directus_service=self._directus,
                user_id=user_id, chat_id=chat_id, user_vault_key_id=await self._cache.get_user_vault_key_id(user_id),
                message_id=turn_id, final_sender_name="user", seen_embed_refs={}, embed_file_path_index={},
            ),
            self._directus.get_items("messages", params={
                "filter[chat_id][_eq]": chat_id, "filter[role][_in]": "user,assistant", "aggregate[count]": "*",
            }, admin_required=True, no_cache=True, raise_on_error=True),
            self._directus.chat.get_message_count_breakdown_for_chat(chat_id),
        )
        rows = [{"id": row.message_id, "role": row.role, "content": row.content, "category": row.category}
                for row in loaded.history]
        return {
            "rows": rows, "failures": loaded.decryption_failures, "cached": loaded.cached_message_count,
            "messages": await asyncio.to_thread(_transform_message_history_for_llm, [
                {"role": row["role"], "content": row["content"]} for row in rows]),
            "stored": int(stored[0]["count"]), "archived": archived,
            "clock": build_clock_instruction(validated_user_timezone(self._engine_user), datetime.now(timezone.utc)),
        }

    async def _engine_message_ids(self, _turn_id: str) -> list[str]:
        rows = await self._cache.get_ai_messages_history(self.identity.user_id, self.identity.chat_id)
        return [str(json.loads(row).get("id") or "") for row in reversed(rows)]

    async def _engine_decide(self, turn_id: str, *, utterance: str, history: list[dict[str, Any]],
                             previous_category: str | None, wellbeing_scores: Any, extra: dict[str, Any]) -> Any:
        from backend.apps.ai.processing.warm_call_decisions import decide_call_opening, prepare_history

        rows = prepare_history(history, utterance)
        decision = None if rows is None else await decide_call_opening(
            history=rows, previous_category=previous_category, mates_by_category=self._mates, language=self._language,
            wellbeing_scores=wellbeing_scores, secrets=self._secrets, telemetry_id=turn_id, memo=self._decisions, extra=extra,
        )
        if decision is None:
            return None
        # Known while the person still speaks: open this Mate's voice now, without any text, instead of
        # after the answer was approved. A decision that outlives the call opens nothing.
        profile = self._profiles.get(decision.mate_id)
        if profile is not None and active_warm_speech.get(self.identity.call_id) is self:
            self._prepare_provider(profile, decision.language)
        return asdict(decision)

    async def _engine_safe(self, turn_id: str, *, utterance: str, text: str) -> bool:
        return await evaluate_safety_decision(
            state={"user_message": utterance, "assistant_response": text}, task_id=turn_id,
            questions=answer_safety.ANSWER_SAFETY_QUESTIONS, secrets_manager=self._secrets,
            decode=lambda response: answer_safety.decide_withdrawal(
                answer_safety.extract_answer_safety_scores(response)) is None,
            purpose="voice_opening_answer_safety_decision", enable_test_fixtures=False,
            http_client=call_jev_http_client(), timeout_seconds=.7,
        )

    def _drop_voice_ahead(self, turn_id: str) -> None:
        if (ahead := self._voices_ahead.pop(turn_id, None)) is not None:
            ahead.sending.cancel()
            self._retire_provider(ahead.prepared)

    async def _engine_voice_ahead(self, turn_id: str, *, mate_id: str, language: str, text: str) -> bool:
        """Voice the first clause while it is checked. Only `_engine_track` can let it be heard."""
        self._drop_voice_ahead(turn_id)
        profile = self._profiles.get(mate_id)
        verdict = self._verdicts.get(turn_id)
        if profile is None or verdict is None or verdict.done():
            return False
        # No paid voice without the credit that is already set aside for the next answer.
        if is_payment_enabled() and (self._funding is None or not self._funding.done() or self._funding.cancelled()
                                     or self._funding.exception() is not None or self._funding.result() is None):
            return False
        # The track splits the text in the same way; only a single clause can be matched with it.
        clauses = voice_speech_source_boundaries(text.strip(), is_final=True)
        spoken = project_streaming_speech_segment(clauses[0][1], voice_mode=True) if len(clauses) == 1 else None
        prepared = self._prepared_providers.get((profile, language))
        if spoken is None or not spoken[1].strip() or prepared is None or not prepared.usable():
            return False
        del self._prepared_providers[profile, language]
        sending = asyncio.create_task(prepared.session.begin_ahead(spoken[1].strip() + " "))
        sending.add_done_callback(lambda task: task.cancelled() or task.exception())
        self._voices_ahead[turn_id] = _VoiceAhead(prepared, (profile, language), text.strip(), sending)
        return True

    async def _take_voice_ahead(self, turn_id: str, mate_id: str, language: str, text: str) -> Any:
        """The prepared voice of exactly this clause, or None for the ordinary way."""
        ahead = self._voices_ahead.get(turn_id)
        if ahead is None:
            return None
        if ahead.identity == (self._profiles.get(mate_id), language) and ahead.text == text.strip():
            await asyncio.wait({ahead.sending}, timeout=_VOICE_AHEAD_WAIT)
            if (ahead.sending.done() and not ahead.sending.cancelled() and ahead.sending.exception() is None
                    and self._voices_ahead.pop(turn_id, None) is ahead):
                turn_timeline.mark("voice_direct_voiced_ahead")
                return ahead.prepared
        self._drop_voice_ahead(turn_id)
        return None

    async def _engine_track(self, turn_id: str, *, mate_id: str, language: str, source_version: int,
                            text: str) -> bool:
        if self._verdicts[turn_id].done():
            return False
        ahead = await self._take_voice_ahead(turn_id, mate_id, language, text)
        assistant_id = call_speech_task_id(turn_id)
        track = None
        try:
            track = await self.start_turn(turn_id, assistant_id=assistant_id, mate_id=mate_id, language=language,
                                          source_version=source_version, require_funded=True,
                                          voiced=ahead.session if ahead else None)
        finally:
            if ahead is not None and (track is None or not track.uses(ahead.session)):
                self._retire_provider(ahead)
        if track is None or track.has_queued_speech():
            return False
        self._engine_speech[turn_id] = track, self._tracker(track, turn_id, mate_id, language, source_version)
        if self._verdicts[turn_id].done():
            await self._leave_track(turn_id)
            return False
        return True

    async def _leave_track(self, turn_id: str) -> None:
        """Free a turn the engine gave back of the voice it had taken.

        That voice may already hold the engine's first clause. It accepts no other words, so the
        ordinary path of the same turn would stay silent with it and needs a fresh one.
        """
        taken = self._engine_speech.pop(turn_id, None)
        if taken is None:
            return
        # Nothing may come between these steps: the ordinary path can take the turn at the next await.
        if self._active is not None and self._active[2] is taken[0]:
            self._active = None
        grant = self._credits.pop(turn_id, None)
        turn_timeline.mark("voice_engine_track_left")
        await taken[0].cancel()
        if grant is not None:
            await self._release_unused_grant(grant)

    async def _engine_record(self, turn_id: str, *, utterance: str, text: str, model: str, first: bool,
                             answer: dict[str, Any]) -> bool:
        async def record() -> bool:
            return await record_call_prefix(
                cache=self._cache, encryption=self._encryption, user_id=self.identity.user_id,
                chat_id=self.identity.chat_id, message_id=turn_id, task_id=call_speech_task_id(turn_id),
                utterance=utterance, first=first,
                opening=VoiceOpening(text, answer["state"] == "done", model, answer),
            )

        if not first:
            return await record()
        # The claim and the time limit exclude each other: whichever is first owns the turn.
        async with self._claim_lock:
            if self._verdicts[turn_id].done() or not await record():
                return False
            self._settle(turn_id, True)
            return True

    async def _engine_picture(self, turn_id: str, *, data: dict[str, Any]) -> bool:
        """Keep the picture that the answer's own model wrote until the device asks for it."""
        return await written_picture(self.identity.user_id, answer_id=call_speech_task_id(turn_id), picture=data)

    async def _engine_speak(self, turn_id: str, *, text: str, done: bool) -> bool:
        await self._engine_speech[turn_id][1].enqueue_call_opening(text, is_final=done)
        return True

    async def _engine_answers(self, turn_id: str, fields: dict[str, Any], expected_version: int) -> bool:
        """Let the engine answer an admitted turn; False leaves it to the opening and the worker."""
        verdict = self._verdicts[turn_id] = asyncio.get_running_loop().create_future()
        self.tell_engine("admitted", turn=turn_id, admission={
            "chat": fields.get("chat_id"), "utterance": fields["utterance"], "history": fields["history"],
            "previous_category": fields.get("mate_category"), "wellbeing_scores": fields.get("wellbeing_scores"),
            "source_version": fields.get("source_version"), "special": bool(
                self._project_focus or self._selected_focus or self._memory_categories or fields.get("has_focus")
                or fields.get("has_model_or_skill_override") or fields.get("has_heard_boundary")),
        })
        try:
            try:
                async with asyncio.timeout(_ENGINE_VERDICT_WAIT):
                    spoken = await asyncio.shield(verdict)
            except TimeoutError:
                async with self._claim_lock:
                    self._settle(turn_id, False)
                spoken = verdict.result()
                if not spoken:
                    # One silent turn is enough: the rest of the call uses the ordinary path.
                    self._engine_silent = True
                    turn_timeline.mark("voice_engine_silent")
                    self.tell_engine("drop", turn=turn_id)
        except asyncio.CancelledError:
            verdict.cancel()
            self._drop_voice_ahead(turn_id)
            self.tell_engine("drop", turn=turn_id)
            raise
        if spoken:
            self._engine_task(self._stop_unsaved(turn_id, expected_version))
        else:
            await self._leave_track(turn_id)
        return spoken

    async def _stop_unsaved(self, turn_id: str, expected_version: int) -> None:
        """The save still runs while the answer is heard. Without it neither sound nor text goes on."""
        receipt = self._admission_receipt(turn_id)
        if not await self._watch_early_receipt(receipt, expected_version) and not receipt.cancelled():
            self.tell_engine("saved", turn=turn_id, ok=False)
            await self._engine_speech[turn_id][0].cancel()
            await self._release_credit(turn_id)

    def _refill_credit(self) -> None:
        if self._funding is None and is_payment_enabled():
            self._funding = asyncio.create_task(CallSpeechCredit.reserve(
                user_id=self.identity.user_id, call_id=self.identity.call_id,
                cache=self._cache, encryption=self._encryption, directus=self._directus,
            ))
            self._funding.add_done_callback(lambda task: task.cancelled() or task.exception())

    def opening_credit_hold(self) -> asyncio.Task[CallSpeechCredit | None] | None:
        """Share the call's existing authoritative reservation with the private draft."""
        return self._funding

    async def open(self) -> None:
        from backend.apps.ai.processing.warm_call_decisions import _decision_config

        self._refill_credit()
        mates, key_id, project_focus, _ = await asyncio.gather(
            asyncio.to_thread(load_mates_config), self._cache.get_user_vault_key_id(self.identity.user_id),
            ProjectWriteAuthorizationService(self._directus, self._cache).get_active_focus(
                user_id=self.identity.user_id, chat_id=self.identity.chat_id,
            ),
            asyncio.to_thread(_decision_config),
        )
        if not key_id or not mates:
            raise RuntimeError("Warm speech needs the scoped account key and Mate catalogue")
        self._profiles = {mate.id: mate.voice_profile.key for mate in mates}
        self._mates = {mate.category: mate.id for mate in mates}
        self._project_focus = project_focus
        await self._mailbox.open()
        active_warm_speech[self.identity.call_id] = self
        language = re.split("[-_]", self._language.lower(), maxsplit=1)[0]
        categories = ("general_knowledge", self._initial_mate_category)
        if project_focus:
            categories += ("software_development",)
        for category in categories:
            if category is not None and (mate := self._mates.get(category)) is not None:
                self._prepare_provider(self._profiles[mate], language)
        self._keeping_warm = asyncio.create_task(self._keep_providers_warm())

    async def _keep_providers_warm(self) -> None:
        """Hold every prepared voice ready between questions and replace one that was lost."""
        while True:
            await asyncio.sleep(_KEEP_WARM_INTERVAL)
            await self._refresh_providers()

    async def _refresh_providers(self) -> None:
        for identity, prepared in tuple(self._prepared_providers.items()):
            kept = prepared.usable()
            if kept and prepared.opening.done():
                try:
                    async with asyncio.timeout(_KEEP_WARM_TIMEOUT):
                        await prepared.session.keep_alive()
                except (RuntimeError, OSError, TimeoutError) as error:
                    logger.info("Prepared voice connection replaced category=%s", type(error).__name__)
                    kept = False
            # A turn may have taken this connection while it was being checked.
            if not kept and self._prepared_providers.get(identity) is prepared:
                self._retire_provider(self._prepared_providers.pop(identity))
                self._prepare_provider(*identity)

    def _prepare_provider(self, profile: str, language: str) -> None:
        identity = (profile, language)
        if (existing := self._prepared_providers.get(identity)) is not None:
            if existing.usable():
                return
            self._retire_provider(self._prepared_providers.pop(identity))
        if len(self._prepared_providers) == _MAX_PREPARED_PROVIDERS:
            self._retire_provider(self._prepared_providers.pop(next(iter(self._prepared_providers))))
        session = create_realtime_call_provider(
            resolve_assistant_voice_profile(profile, version=3), language, self._secrets, self._socket,
            raw_pcm=self._raw_pcm,
        )
        opening = asyncio.create_task(session.open())
        opening.add_done_callback(lambda task: task.cancelled() or task.exception())
        self._prepared_providers[identity] = _PreparedProvider(session, opening, monotonic())

    def _take_provider(self, profile: str, language: str) -> Any:
        prepared = self._prepared_providers.pop((profile, language), None)
        if prepared is None:
            return None
        if prepared.usable():
            # The failover session serializes both openers on its own lock.
            turn_timeline.mark("voice_tts_call_provider_warm_reused")
            return prepared.session
        self._retire_provider(prepared)
        return None

    def _retire_provider(self, prepared: _PreparedProvider) -> None:
        cleanup = asyncio.create_task(prepared.close())
        self._retired_providers.add(cleanup)
        cleanup.add_done_callback(self._retired_providers.discard)
        cleanup.add_done_callback(lambda task: task.cancelled() or task.exception())

    def offer(self, turn_id: str, operation: str, fields: dict[str, Any]) -> None:
        task = asyncio.create_task(self._dispatch(turn_id, operation, fields))
        self._openings.add(task)
        task.add_done_callback(self._openings.discard)
        task.add_done_callback(lambda completed: completed.cancelled() or completed.exception())

    def final_transcript(self, turn_id: str, utterance: str, draft: asyncio.Task[VoiceOpening | None]) -> None:
        # Only the authenticated STT loop can add exact finished words here.
        if len(self._final) >= 8:
            self._final.pop(next(iter(self._final)))
        self._final[turn_id] = (utterance, draft)

    def _admission_receipt(self, turn_id: str) -> asyncio.Future[int | None]:
        receipt = self._admission_receipts.get(turn_id)
        if receipt is None:
            if len(self._admission_receipts) >= 8:
                self._admission_receipts.pop(next(iter(self._admission_receipts))).cancel()
            receipt = asyncio.get_running_loop().create_future()
            self._admission_receipts[turn_id] = receipt
        return receipt

    async def _speak_opening(self, turn_id: str, fields: dict[str, Any]) -> None:
        from backend.apps.ai.processing.warm_call_decisions import decide_call_opening, prepare_history

        turn_timeline.bind_turn(turn_id, self.identity.user_id)
        final = self._final.pop(turn_id, None)
        offered_key = fields.get("chat_key")
        # Match the authorized call-start key and the static admission scope before
        # any output. Durable persistence still validates the same encrypted turn.
        if (final is None or fields.get("utterance") != final[0]
                or not isinstance(self._chat_key, str) or not isinstance(offered_key, str)
                or not hmac.compare_digest(self._chat_key.encode(), offered_key.encode())
                or type(fields.get("expected_version")) is not int
                or not isinstance(fields.get("history"), list)):
            turn_timeline.mark("voice_call_scope_unavailable")
            return
        expected_version = fields["expected_version"]
        if expected_version < 0:
            return
        history = prepare_history(fields["history"], final[0])
        if history is None:
            turn_timeline.mark("voice_call_scope_history_requires_preprocessing")
            return
        turn_timeline.mark("voice_call_scope_admitted")
        early = early_call_opening_enabled()
        receipt = self._admission_receipt(turn_id)
        if (self._engine is not None and not self._engine_silent
                and await self._engine_answers(turn_id, fields, expected_version)):
            return
        try:
            turn_timeline.mark("voice_call_opening_jev_start")
            async with asyncio.timeout(1):
                # Lifecycle notices and earlier replies can advance the chat
                # after call startup. Accept only this turn's encrypted
                # preflight receipt, independently of the catalog/cache.
                gates = [
                    _marked(decide_call_opening(
                        history=history, previous_category=fields.get("mate_category"), mates_by_category=self._mates,
                        language=self._language, wellbeing_scores=fields.get("wellbeing_scores"),
                        secrets=self._secrets, telemetry_id=turn_id, memo=self._decisions,
                    ), "voice_call_opening_decided"),
                    _marked(asyncio.shield(final[1]), "voice_call_opening_drafted"),
                ]
                if early:
                    decision, opening = await asyncio.gather(*gates)
                    committed_version = None
                else:
                    decision, opening, committed_version = await asyncio.gather(
                        *gates, _marked(receipt, "voice_call_opening_receipt"),
                    )
        except (DecisionProviderError, TimeoutError, ValueError, RuntimeError, OSError):
            turn_timeline.mark("voice_call_opening_jev_unavailable")
            return
        finally:
            turn_timeline.mark("voice_call_opening_jev_end")
        if not early and committed_version != expected_version + 1:
            turn_timeline.mark("voice_call_scope_version_unavailable")
            return
        if not early:
            turn_timeline.mark("voice_call_encrypted_admission_verified")
        if decision is None:
            turn_timeline.mark("voice_call_opening_jev_withheld")
            return
        if opening is None:
            turn_timeline.mark("voice_call_opening_draft_unavailable")
            return
        if opening.alone and (
            self._project_focus or self._selected_focus or self._memory_categories
            or fields.get("has_focus") or fields.get("has_model_or_skill_override")
        ):
            return
        assistant_id = call_speech_task_id(turn_id)
        version = fields.get("source_version")
        track = await self.start_turn(
            turn_id, assistant_id=assistant_id, mate_id=decision.mate_id,
            language=decision.language, source_version=version, require_funded=True,
        )
        if track is None:
            turn_timeline.mark("voice_call_opening_track_unavailable")
            return
        tracker = self._tracker(track, turn_id, decision.mate_id, decision.language, version)
        await tracker.enqueue_call_opening(f"{opening.text}\n\n")
        if track.has_queued_speech():
            turn_timeline.mark("voice_call_opening_enqueued")
            # Record the heard sentence at once: the worker of this turn then
            # keeps it as the start of its one message and never drafts or
            # speaks a second opening. A turn whose save never lands has no
            # worker, so the sentence is heard but absent from the chat.
            await self._record_prefix(turn_id, assistant_id, final[0], opening)
            if early:
                watch = asyncio.create_task(self._watch_early_receipt(receipt, expected_version))
                watch.add_done_callback(lambda done: done.cancelled() or done.exception())

    def _tracker(self, track: RealtimeSpeechTurn, turn_id: str, mate_id: str, language: str,
                 version: int) -> ImmutableSpeechBoundaryTracker:
        return ImmutableSpeechBoundaryTracker(metadata={
            "chat_id": self.identity.chat_id, "assistant_message_id": call_speech_task_id(turn_id),
            "source_version": version, "selected_mate_id": mate_id, "language": language, "voice_mode": True,
            "voice_call_id": self.identity.call_id, "voice_turn_id": turn_id,
        }, dispatch_speech=track.enqueue, fast_call=True)

    @staticmethod
    async def _watch_early_receipt(receipt: asyncio.Future[int | None], expected_version: int) -> bool:
        """Observe the turn save after an early opening; never delays the call or its answer."""
        if await WarmCallSpeech._early_receipt_matches(receipt, expected_version):
            return True
        turn_timeline.mark("voice_call_opening_unsaved")
        logger.warning("Early call opening spoken but its turn save was not confirmed")
        return False

    @staticmethod
    async def _early_receipt_matches(receipt: asyncio.Future[int | None], expected_version: int) -> bool:
        """Wait a bounded time for the turn save and require the next chat version."""
        try:
            async with asyncio.timeout(_EARLY_OPENING_RECEIPT_WAIT):
                committed = await asyncio.shield(receipt)
        except TimeoutError:
            return False
        except asyncio.CancelledError:
            if receipt.cancelled():
                return False
            raise
        if committed != expected_version + 1:
            return False
        turn_timeline.mark("voice_call_encrypted_admission_verified")
        return True

    async def _record_prefix(self, turn_id: str, assistant_id: str, utterance: str, opening: VoiceOpening) -> None:
        """Save the spoken opening for the worker, retrying transient store errors."""
        for attempt in range(1, _PREFIX_RECORD_ATTEMPTS + 1):
            try:
                await record_call_prefix(
                    cache=self._cache, encryption=self._encryption, user_id=self.identity.user_id,
                    chat_id=self.identity.chat_id, message_id=turn_id, task_id=assistant_id,
                    utterance=utterance, opening=opening,
                )
                return
            except (RedisError, OrchestrationError, OSError, RuntimeError, ValueError, TypeError) as error:
                logger.warning("Call prefix save failed attempt=%d category=%s", attempt, type(error).__name__)
                if attempt < _PREFIX_RECORD_ATTEMPTS:
                    await asyncio.sleep(_PREFIX_RECORD_BACKOFF * attempt)
        turn_timeline.mark("voice_call_opening_prefix_unsaved")

    async def start_turn(
        self, turn_id: str, *, assistant_id: str, mate_id: str, language: str, source_version: int,
        require_funded: bool = False, voiced: Any = None,
    ) -> RealtimeSpeechTurn | None:
        """Bind one validated answer to the live call without opening a new socket."""
        profile = self._profiles.get(mate_id)
        if (profile is None or not _ASSISTANT_ID.fullmatch(assistant_id) or not _LANGUAGE.fullmatch(language)
                or type(source_version) is not int or source_version < 1):
            return None
        identity = self.identity
        binding = await require_active_call(
            self._cache, user_id=identity.user_id, session_id=identity.session_id,
            chat_id=identity.chat_id, call_id=identity.call_id, message_id=turn_id, role="user",
        )
        if binding.state != "active" or not binding.spoken:
            return None
        async with self._turn_lock:
            return await self._replace_turn(turn_id, assistant_id, mate_id, language, source_version, profile, require_funded,
                                            voiced)

    async def _replace_turn(self, turn_id: str, assistant_id: str, mate_id: str,
                            language: str, source_version: int, profile: str,
                            require_funded: bool, voiced: Any) -> RealtimeSpeechTurn | None:
        identity = self.identity
        grant = None
        if self._active is not None:
            active_turn, active_answer, track = self._active
            if active_turn == turn_id:
                # The worker may join a turn whose first sentence is already queued.
                return track if active_answer == assistant_id else None
            if UUID(turn_id).int <= UUID(active_turn).int:
                # Delayed main work from an interrupted turn can still finish
                # as text. It cannot replace a newer live playback.
                return None
            # A replacement gets a new provider context. Stop the old one before
            # any bytes of the replacement are published.
            await track.cancel()
            await self._release_credit(active_turn)
            self._active = None
        if self._funding is not None and self._funding.done():
            funding, self._funding = self._funding, None
            try:
                grant = funding.result()
            except (HTTPException, SubChatOrchestrationProtocolError, RedisError, OSError, RuntimeError, ValueError):
                pass
        if require_funded and is_payment_enabled() and grant is None:
            self._refill_credit()
            return None
        if grant is not None:
            self._credits[turn_id] = grant
        provider = voiced or self._take_provider(profile, language)
        track = create_realtime_speech_turn(
            metadata={
                "chat_id": identity.chat_id, "assistant_message_id": assistant_id, "source_version": source_version,
                "selected_mate_id": mate_id, "language": language, "voice_mode": True,
                "voice_call_id": identity.call_id, "voice_turn_id": turn_id,
            },
            user_id=identity.user_id, voice_profile={"key": profile, "version": 3},
            directus=self._directus, cache=self._cache, secrets_manager=self._secrets,
            admit_before_store=True, call_socket=self._socket, call_credit=grant, prepared_provider=provider,
            publish_call_event=self._publish, raw_pcm=self._raw_pcm,
        )
        self._active = (turn_id, assistant_id, track)
        track.prewarm()
        self._prepare_provider(profile, language)
        self._refill_credit()
        return track

    async def _publish(self, envelope: dict[str, Any]) -> None:
        payload = envelope["payload"]
        if (payload.get("chat_id"), payload.get("voice_call_id")) != (self.identity.chat_id, self.identity.call_id):
            raise ValueError("Speech envelope does not belong to this call")
        if envelope["type"] == "assistant_speech_audio":
            payload = validate_assistant_speech_audio_event(
                envelope, channel=f"chat_stream::{self.identity.chat_id}", allow_raw_pcm=self._raw_pcm,
            )
        await self._send({
            "type": envelope["type"], "call_id": self.identity.call_id,
            "payload": payload,
        })

    async def _release_credit(self, turn_id: str) -> None:
        grant = self._credits.pop(turn_id, None)
        if grant is not None:
            await self._release_unused_grant(grant)

    @staticmethod
    async def _release_unused_grant(grant: CallSpeechCredit) -> None:
        try:
            await grant.release_unused()
        except (SubChatOrchestrationProtocolError, RedisError, OSError, RuntimeError, ValueError) as error:
            logger.warning("Warm speech credit release unavailable category=%s", type(error).__name__)

    async def _drain_turn(self, turn_id: str, owner: RealtimeSpeechTurn) -> None:
        await owner.wait()
        await self._release_credit(turn_id)

    async def _dispatch(self, turn_id: str, operation: str, fields: dict[str, Any]) -> None:
        if operation == "commit":
            version = fields.get("version")
            receipt = self._admission_receipt(turn_id)
            if not receipt.done():
                receipt.set_result(version if type(version) is int else None)
            return
        if operation == "admit":
            if turn_id in self._pending_opening:
                return
            if len(self._pending_opening) >= 8:
                self._pending_opening.pop(next(iter(self._pending_opening)))
            task = asyncio.create_task(self._speak_opening(turn_id, fields))
            self._pending_opening[turn_id] = task
            self._openings.add(task)
            task.add_done_callback(self._openings.discard)
            task.add_done_callback(lambda completed: completed.cancelled() or completed.exception())
            return
        assistant_id = fields.get("assistant_id")
        if not isinstance(assistant_id, str):
            return
        if operation == "open":
            pending = self._pending_opening.pop(turn_id, None)
            if pending is not None:
                await asyncio.gather(pending, return_exceptions=True)
            mate_id, language = fields.get("mate_id"), fields.get("language")
            if isinstance(mate_id, str) and isinstance(language, str):
                await self.start_turn(
                    turn_id, assistant_id=assistant_id, mate_id=mate_id,
                    language=language, source_version=fields.get("source_version"),
                )
            return
        active = self._active
        if active is None or active[:2] != (turn_id, assistant_id):
            return
        owner = active[2]
        if operation == "finish":
            owner.finish_input()
            task = asyncio.create_task(self._drain_turn(turn_id, owner))
            self._draining.add(task)
            task.add_done_callback(self._draining.discard)
            task.add_done_callback(lambda completed: completed.cancelled() or completed.exception())
        elif operation == "cancel":
            await owner.cancel()
            await self._release_credit(turn_id)
        elif operation == "clause":
            segment = fields.get("segment")
            if (not isinstance(segment, dict) or not isinstance(segment.get("segment_id"), str)
                    or not isinstance(segment.get("speakable_text"), str)
                    or segment.get("chat_id") != self.identity.chat_id
                    or segment.get("assistant_message_id") != assistant_id
                    or segment.get("kind") not in {"voice_prose_clause", "voice_status"}):
                return
            await owner.enqueue(segment)

    async def interrupt(self) -> None:
        """Stop audio immediately while leaving the canonical work untouched."""
        for task in tuple(self._pending_opening.values()):
            if not task.done():
                task.cancel()
        if self._active is not None:
            await self._active[2].cancel()
            await self._release_credit(self._active[0])

    async def close(self) -> None:
        if active_warm_speech.get(self.identity.call_id) is self:
            active_warm_speech.pop(self.identity.call_id, None)
        await self._mailbox.close()
        self.tell_engine("hangup")
        if self._engine is not None:
            self._engine_task(self._end_engine(self._engine))
        for task in tuple(self._openings):
            task.cancel()
        if self._openings:
            await asyncio.gather(*self._openings, return_exceptions=True)
        self._final.clear()
        self._pending_opening.clear()
        for receipt in self._admission_receipts.values():
            receipt.cancel()
        self._admission_receipts.clear()
        if self._active is not None:
            await self._active[2].cancel()
            await self._release_credit(self._active[0])
        if self._draining:
            await asyncio.gather(*self._draining, return_exceptions=True)
        if self._funding is not None:
            result = (await asyncio.gather(self._funding, return_exceptions=True))[0]
            if isinstance(result, CallSpeechCredit):
                await self._release_unused_grant(result)
        if self._keeping_warm is not None:
            self._keeping_warm.cancel()
            await asyncio.gather(self._keeping_warm, return_exceptions=True)
        for turn_id in tuple(self._voices_ahead):
            self._drop_voice_ahead(turn_id)
        for prepared in self._prepared_providers.values():
            self._retire_provider(prepared)
        self._prepared_providers.clear()
        if self._retired_providers:
            await asyncio.gather(*self._retired_providers, return_exceptions=True)
        await self._socket.close()
