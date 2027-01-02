"""Commit an encrypted user turn and dispatch its inference from one WS frame.

The same durable transaction, commitment, replay and dispatch gates used by the
two-frame protocol remain authoritative. An ACK is still emitted for recovery,
but processing does not wait for the client to receive it and send another frame.
"""

from __future__ import annotations

import asyncio
import hashlib
import time
import logging
import re
from dataclasses import dataclass
from typing import Any, Awaitable, Callable
from uuid import UUID

import httpx
from fastapi import HTTPException
from redis.exceptions import RedisError

from backend.apps.ai.assistant_speech.call_mailbox import send_call_speech_command
from backend.apps.ai.assistant_speech.warm_call import CallSpeechIdentity, active_warm_speech, offer_typed_answer
from backend.shared.python_utils.chat_orchestration_spawns import OrchestrationError
from backend.shared.python_utils import turn_timeline
from backend.shared.python_utils.tracing.ws_span_helper import end_ws_handler_span, start_ws_handler_span
from backend.shared.python_utils.fast_voice_settings import fast_voice_model
from backend.shared.python_utils.voice_call_admission import admit_voice_call_turn
from backend.core.api.app.routes.handlers.websocket_handlers.chat_turn_preflight_handler import (
    handle_chat_turn_preflight,
)
from backend.core.api.app.routes.handlers.websocket_handlers.client_context_inline import (
    inline_context_is_valid, store_inline_context,
)
from backend.core.api.app.services.chat_recovery_service import ChatRecoveryProtocolError
from backend.core.api.app.services.project_write_authorization_service import (
    ProjectWriteAuthorizationError,
    ProjectWriteAuthorizationService,
)

logger = logging.getLogger(__name__)
_warm_tasks: set[asyncio.Task] = set()
# Dispatches of stored questions whose connection has closed; held so they are not collected.
_detached_dispatches: set[asyncio.Task] = set()


def _offer_call_speech(*, cache: Any, encryption: Any, identity: CallSpeechIdentity,
                        message_id: str, operation: str, fields: dict[str, Any]) -> None:
    """Run speech preparation alongside the normal encrypted transaction."""
    local = active_warm_speech.get(identity.call_id)
    if operation == "admit":
        turn_timeline.mark(
            "voice_call_admit_local_dispatch" if local is not None and local.identity == identity
            else "voice_call_admit_mailbox_dispatch",
            turn_id=message_id, user_id=identity.user_id,
        )
    if local is not None and local.identity == identity:
        local.offer(message_id, operation, fields)
        return
    if len(_warm_tasks) >= 32:
        return

    async def forward() -> None:
        try:
            await send_call_speech_command(
                cache=cache, encryption=encryption, owner=identity.user_id,
                chat_id=identity.chat_id, call_id=identity.call_id,
                turn_id=message_id, operation=operation, contents=fields,
            )
        except (OrchestrationError, TimeoutError, ValueError, RuntimeError, RedisError) as error:
            logger.info("Live call speech preparation unavailable (%s)", type(error).__name__)

    pending = asyncio.create_task(forward())
    _warm_tasks.add(pending)
    pending.add_done_callback(_warm_tasks.discard)


@dataclass
class ContextAdmissionLane:
    """One same-socket continuation; only its exact context frames may pass it."""

    chat_id: str
    turn_id: str
    message_id: str
    request_id: str
    team_id: str | None
    task: asyncio.Task[None]

    def __post_init__(self) -> None:
        self.task.add_done_callback(self._capture_completion)

    @staticmethod
    def _capture_completion(task: asyncio.Task[None]) -> None:
        if task.cancelled():
            return
        failure = task.exception()
        if failure is not None:
            logger.error("Admitted chat continuation failed: %s", type(failure).__name__)

    def accepts(self, data: Any) -> bool:
        if not isinstance(data, dict) or data.get("type") not in {
            "chat_turn_context_ready", "chat_turn_context_failed",
        }:
            return False
        payload = data.get("payload")
        return isinstance(payload, dict) and all(
            payload.get(key) == value for key, value in (
                ("chat_id", self.chat_id), ("turn_id", self.turn_id),
                ("message_id", self.message_id), ("request_id", self.request_id),
                ("team_id", self.team_id),
            )
        )

    async def receive_next(self, receive: Callable[[], Awaitable[Any]]) -> tuple[Any, bool]:
        """Buffer one unrelated frame locally until admission finishes."""
        data = await receive()
        if self.task.done() or not self.accepts(data):
            await self.task
            return data, False
        return data, True

    def detach(self) -> None:
        """Let a stored question go on to its worker although its connection closed.

        The turn is durable and bound to that connection, so a repeat from a new
        one could not dispatch it: a cancelled dispatch would lose the question.
        """
        if not self.task.done():
            _detached_dispatches.add(self.task)
            self.task.add_done_callback(_detached_dispatches.discard)

    async def close(self) -> None:
        if not self.task.done():
            self.task.cancel()
        try:
            await self.task
        except asyncio.CancelledError:
            pass
        except Exception:
            # The completion callback already captured and logged the failure.
            pass


async def _closed_edit_focus(
    directus: Any, cache: Any, user_id: str, chat_id: str, content: object, inventory_revision: object,
) -> dict[str, Any] | None:
    """Return optional fresh metadata advice for an authenticated named edit."""
    from backend.apps.ai.processing.project_edit_prefetch import closed_project_edit_path, named_edit_path
    from backend.core.api.app.services.personal_send_context_snapshot import (
        personal_focus_inventory_part_digests, personal_focus_inventory_revision,
        read_personal_focus_inventory, safe_project_focus_projection,
    )

    if not isinstance(content, str) or not named_edit_path(content):
        return None
    authorization = ProjectWriteAuthorizationService(directus, cache)
    offered = inventory_revision if (
        isinstance(inventory_revision, str) and re.fullmatch(r"[a-f0-9]{64}", inventory_revision)) else None
    try:
        authorized = await authorization.get_active_focus_with_project(user_id=user_id, chat_id=chat_id)
        focus = authorized[0] if authorized else None
    except (httpx.HTTPError, HTTPException, ProjectWriteAuthorizationError) as error:
        logger.info("Saved Project discovery advice unavailable (%s)", type(error).__name__)
        return None
    if (not focus or focus.get("team_id") or not focus.get("activation_id")
            or not closed_project_edit_path(content, focus)):
        return None
    advice = {key: focus[key] for key in ("project_id", "focus_id", "activation_id", "team_id")}
    if inventory_revision is not None and offered is None:
        # A malformed offer is never answered with the current revision.
        return advice
    projection = safe_project_focus_projection(focus)
    try:
        # Leave slow inventory verification to the separate request rather
        # than holding the durable acknowledgement behind a slow read.
        async with asyncio.timeout(.45):
            inventory = await read_personal_focus_inventory(directus, user_id, projection, authorized[1], authorized[2])
    except (TimeoutError, httpx.HTTPError, HTTPException, RuntimeError) as error:
        logger.info("Saved Project inventory advice unavailable (%s)", type(error).__name__)
        return advice
    if inventory is not None:
        revision = personal_focus_inventory_revision(user_id, chat_id, projection, inventory)
        if offered is None:
            # The browser's own inventory read finished after it sent the turn.
            # The server's current revision lets it confirm that read against
            # this acknowledgement instead of a second verify request; it
            # still reuses the read only when both revisions are equal.
            advice.update(active=True, inventory_revision=revision)
        elif revision == offered:
            advice.update(active=True, inventory_revision=offered)
        else:
            logger.info("Personal inventory admission mismatch offered=%s current=%s parts=%s",
                        offered[:8], revision[:8],
                        personal_focus_inventory_part_digests(projection, inventory))
    return advice


async def _handle_chat_turn_admit_impl(
    *, websocket: Any, manager: Any, cache_service: Any,
    directus_service: Any, encryption_service: Any,
    user_id: str, user_id_hash: str, device_fingerprint_hash: str,
    payload: dict[str, Any], stable_device_fingerprint_hash: str | None = None,
    user_otel_attrs: dict | None = None, is_allowlisted_test_account: bool = False,
    schedule_context_dispatch: Callable[[ContextAdmissionLane], None] | None = None,
    on_durable_admission: Callable[[], None] | None = None,
) -> None:
    admit_started = time.perf_counter()
    request = payload.get("inference_request")
    message = request.get("message") if isinstance(request, dict) else None
    voice_delivery = None
    explicit_project = None
    try:
        if payload.get("protocol_version") != 1 or not isinstance(message, dict):
            raise ValueError("Invalid admission envelope")
        for field in ("chat_id", "turn_id"):
            UUID(str(payload[field]))
        # Client message IDs include the chat suffix before their UUID. The
        # durable preflight accepts a bounded string and binds it exactly below.
        message_id = payload["message_id"]
        if not isinstance(message_id, str) or not 1 <= len(message_id) <= 255:
            raise ValueError("Invalid message identity")
        if (
            request.get("chat_id") != payload["chat_id"]
            or request.get("turn_id") != payload["turn_id"]
            or message.get("message_id") != payload["message_id"]
            or request.get("team_id") != payload.get("team_id")
            or request.get("is_incognito") is True
            or "admission_context" in request
            or "active_input_reply" in request
            or "active_input_steer_task_id" in request
            or "active_input_steer_batch_id" in request
            or "client_context_binding_ref" in request
            or "client_context_turn_id" in request
            or "first_personal_admission" in request
            or "include_first_personal_projection" in request
            or "expected_wrapped_chat_key" in request
        ):
            raise ValueError("Admission scope mismatch")
        if request.get("client_context_pending") is True:
            UUID(str(request["client_context_request_id"]))
        if "inline_context" in payload and not inline_context_is_valid(payload["inline_context"]):
            raise ValueError("Invalid inline context")
        if "inline_context_unfocused" in payload and (
            payload["inline_context_unfocused"] is not True
            or set(payload.get("inline_context") or ()) != {"routing", "details"}
            or "inline_context_activation_id" in payload
            or payload.get("team_id") is not None
        ):
            raise ValueError("Invalid unfocused inline context")
        if "inline_context_activation_id" in payload and (
            "inline_context" not in payload
            or not isinstance(payload["inline_context_activation_id"], str)
            or not 1 <= len(payload["inline_context_activation_id"]) <= 128
        ):
            raise ValueError("Invalid inline context activation")
        if "explicit_project_activation" in request:
            explicit_project = request["explicit_project_activation"]
            if (
                not isinstance(explicit_project, dict)
                or set(explicit_project) != {"project_id", "focus_id", "instruction"}
                or not isinstance(explicit_project["instruction"], str)
                or not 1 <= len(explicit_project["instruction"]) <= 128_000
            ):
                raise ValueError("Invalid explicit Project activation")
            for field in ("project_id", "focus_id"):
                if str(UUID(explicit_project[field])) != explicit_project[field]:
                    raise ValueError("Invalid Project activation identifier")
        # Validate this signed-in call while the socket still owns it. A later
        # hangup must not revoke the already admitted ordinary encrypted turn.
        if message.get("voice_mode") is True and fast_voice_model():
            if payload.get("team_id") is not None or message.get("role") != "user":
                raise ValueError("Invalid call turn")
            turn_timeline.mark("voice_call_admit_registry_start", turn_id=message_id, user_id=user_id)
            voice_delivery = await admit_voice_call_turn(
                cache_service, message=message, websocket_scope=websocket.scope,
                user_id=user_id, chat_id=payload["chat_id"], message_id=message_id,
            )
            turn_timeline.mark("voice_call_admit_registry_end", turn_id=message_id, user_id=user_id)
    except (KeyError, TypeError, ValueError, AttributeError):
        await websocket.send_json({"type": "error", "payload": {
            "code": "invalid_chat_turn_admission", "turn_id": payload.get("turn_id"),
            "message": "The encrypted chat turn did not match its request.",
        }})
        return

    speech_identity = None
    encrypted_message = payload.get("encrypted_user_message")
    # Saved chats carry their wrapped key in the encrypted admission envelope.
    # The inference request repeats it only when it creates a chat.
    envelope_key = payload.get("encrypted_chat_key")
    request_key_matches = "encrypted_chat_key" not in request or request["encrypted_chat_key"] == envelope_key
    if (voice_delivery and voice_delivery.warm_speech and isinstance(message.get("content"), str)
            and isinstance(encrypted_message, dict)
            and isinstance(encrypted_message.get("encrypted_content"), str) and encrypted_message["encrypted_content"]
            and isinstance(envelope_key, str) and envelope_key and request_key_matches):
        speech_identity = CallSpeechIdentity(
            user_id, websocket.scope["voice_call_session_id"], payload["chat_id"], voice_delivery.voice_call_id,
        )
        history = request.get("message_history")
        # Leave the main request and its ordered history untouched. The bounded
        # speech check receives only role and content from this same request.
        if history is None or isinstance(history, list):
            recent = [
                {key: item.get(key) for key in ("role", "content", "message_id", "sender_name")}
                for item in (history or [])[-10:] if isinstance(item, dict)
            ]
            if not recent or recent[-1].get("message_id") != message_id:
                recent.append({"role": "user", "content": message["content"], "message_id": message_id})
            _offer_call_speech(
                cache=cache_service, encryption=encryption_service, identity=speech_identity,
                message_id=message_id, operation="admit",
                fields={
                    "utterance": message["content"], "history": recent,
                    "chat_key": envelope_key, "expected_version": payload.get("expected_messages_v"),
                    "source_version": message.get("assistant_response_source_revision", 1),
                    "mate_category": request.get("current_mate_category"),
                    "wellbeing_scores": request.get("wellbeing_scores"),
                    "has_focus": bool(explicit_project or request.get("active_focus_id") or message.get("active_focus_id")),
                    "has_model_or_skill_override": "@" in message["content"], "chat_id": payload["chat_id"],
                    "has_heard_boundary": bool(message.get("voice_heard_boundary") or request.get("voice_heard_boundary")),
                },
            )

    async def bind_atomic_context_before_ack(_admission: dict[str, Any]) -> str:
        from backend.core.api.app.services.client_context_continuation import register_client_context

        try:
            return await register_client_context(
                cache_service=cache_service, encryption_service=encryption_service,
                user_id=user_id, device_fingerprint_hash=device_fingerprint_hash,
                chat_id=payload["chat_id"], turn_id=payload["turn_id"],
                message_id=payload["message_id"],
                request_id=request["client_context_request_id"],
                team_id=payload.get("team_id"),
            )
        except Exception:
            logger.warning("Admitted context binding unavailable", exc_info=True)
            raise ChatRecoveryProtocolError(503, "durable_preflight_failed") from None

    queued_after_task_id = None
    if (payload.get("team_id") is None and type(payload.get("expected_messages_v")) is int
            and payload["expected_messages_v"] > 0):
        try:
            queued_after_task_id = await cache_service.get_active_ai_task(payload["chat_id"])
            if queued_after_task_id:
                try:
                    queued_after_task_id = str(UUID(str(queued_after_task_id)))
                except (TypeError, ValueError, AttributeError):
                    queued_after_task_id = None
        except Exception:
            # A cache hint never grants durable routing authority.
            logger.warning("Active-task hint unavailable for durable queue proof", exc_info=True)

    # The answer to an ordinary question is prepared beside the admission. The engine holds
    # every word back until `admitted`, and the worker uses it only after its own checks.
    typed_answer = offer_typed_answer(
        app=getattr(websocket, "app", None), user_id=user_id, user_id_hash=user_id_hash, payload=payload,
        cache=cache_service, encryption=encryption_service, directus=directus_service,
    ) if (voice_delivery is None and explicit_project is None and payload.get("team_id") is None
          and not queued_after_task_id) else None

    speech_commit_offered = False

    def offer_speech_commit(admission: dict[str, Any]) -> None:
        nonlocal speech_commit_offered
        if speech_identity is None or speech_commit_offered:
            return
        _offer_call_speech(
            cache=cache_service, encryption=encryption_service, identity=speech_identity,
            message_id=message_id, operation="commit", fields={"version": admission.get("committed_messages_v")},
        )
        speech_commit_offered = True

    async def activate_and_bind_before_ack(admission: dict[str, Any]) -> str | None:
        turn_timeline.mark("api_admit_atomic_start", turn_id=payload["turn_id"], user_id=user_id)
        if explicit_project is None and admission.get("preflight_id") and admission.get("state") == "PREPARED":
            # The exact encrypted turn already committed. Ordinary context binding
            # and the client ACK do not grant any additional speech authority.
            offer_speech_commit(admission)
            if speech_commit_offered:
                turn_timeline.mark("api_admit_voice_receipt_offered", turn_id=payload["turn_id"], user_id=user_id)
        binding = None
        if explicit_project is not None and admission.get("state") == "LEGACY":
            logger.warning("Project focus admission refused reason=legacy_admission")
            raise ChatRecoveryProtocolError(409, "project_focus_admission_unavailable")
        # The atomic first-Personal transaction returns ENQUEUED after it creates
        # a held outbox. No worker can consume that newly admitted turn yet.
        new_admission = admission.get("state") == "PREPARED" or (
            admission.get("state") == "ENQUEUED" and admission.get("newly_enqueued") is True
        )
        if explicit_project is not None and new_admission:
            version = admission.get("committed_messages_v")
            if type(version) is not int or version < 1:
                logger.warning("Project focus admission refused reason=no_committed_version")
                raise ChatRecoveryProtocolError(409, "project_focus_admission_unavailable")
            try:
                binding = await ProjectWriteAuthorizationService(directus_service, cache_service).activate_focus(
                    user_id=user_id, chat_id=payload["chat_id"], team_id=payload.get("team_id"),
                    **explicit_project, admitted_turn=(payload["turn_id"], version),
                )
            except ProjectWriteAuthorizationError as exc:
                # Fixed reason codes only (e.g. PROJECT_FOCUS_MISMATCH); never Project content.
                logger.warning("Project focus admission refused reason=%s", exc.code)
                raise ChatRecoveryProtocolError(exc.status_code, "project_focus_admission_unavailable") from None
            if len(_warm_tasks) < 32:
                from backend.core.api.app.services.project_sandbox_service import prewarm_focused_project

                task = asyncio.create_task(prewarm_focused_project(
                    user_id=user_id, chat_id=payload["chat_id"], focus=binding,
                    cache_service=cache_service, directus_service=directus_service,
                    secrets_manager=getattr(websocket.app.state, "secrets_manager", None),
                ))
                _warm_tasks.add(task)
                task.add_done_callback(_warm_tasks.discard)
                task.add_done_callback(ContextAdmissionLane._capture_completion)
        elif explicit_project is not None and admission.get("state") in {"ENQUEUED", "RUNNING"}:
            binding = await ProjectWriteAuthorizationService(directus_service, cache_service).get_active_focus(
                user_id=user_id, chat_id=payload["chat_id"],
            )
            if binding and binding.get("activation_turn_id") != payload["turn_id"]:
                binding = None
        elif early_focus is not None and new_admission:
            context_ref, binding = await asyncio.gather(bind_atomic_context_before_ack(admission), early_focus)
            turn_timeline.mark("api_admit_focus_checked", turn_id=payload["turn_id"], user_id=user_id)
            if binding:
                admission["project_focus"] = binding
            return context_ref
        if binding:
            admission["project_focus"] = {
                key: binding[key] for key in ("project_id", "focus_id", "activation_id", "team_id")
            }
        if request.get("client_context_pending") is True:
            return await bind_atomic_context_before_ack(admission)
        return None

    # The focus advice of a saved Personal edit turn does not depend on the
    # admission, so it is read beside the durable preflight and used only
    # after that commit; dispatch checks the live focus again either way.
    early_focus = asyncio.create_task(_closed_edit_focus(
        directus_service, cache_service, user_id, payload["chat_id"], message.get("content"),
        payload.get("prepared_project_inventory_revision"),
    )) if (explicit_project is None and payload.get("team_id") is None
           and not queued_after_task_id and request.get("client_context_pending") is True
           and message.get("chat_has_title") is True and message.get("role") == "user") else None
    if early_focus is not None and len(_warm_tasks) < 32:
        # The warm worker may start the model now; the admitted turn adopts it only on identical inputs.
        from backend.core.api.app.services.project_warm_prime import offer_warm_prime

        # The early call resolves its turn through this alias before admission ends.
        turn_timeline.alias(payload["message_id"], payload["turn_id"], user_id)
        prime = asyncio.create_task(offer_warm_prime(
            cache_service, encryption_service, user_id=user_id, chat_id=payload["chat_id"],
            message_id=payload["message_id"], content=message.get("content"),
        ))
        _warm_tasks.add(prime)
        prime.add_done_callback(_warm_tasks.discard)
        prime.add_done_callback(ContextAdmissionLane._capture_completion)
    acknowledgement = None
    try:
        acknowledgement = await handle_chat_turn_preflight(
            websocket=websocket, manager=manager, directus_service=directus_service,
            user_id=user_id, user_id_hash=user_id_hash,
            device_fingerprint_hash=device_fingerprint_hash,
            stable_device_fingerprint_hash=stable_device_fingerprint_hash,
            payload=payload, user_otel_attrs=user_otel_attrs,
            atomic_before_ack=(activate_and_bind_before_ack
                               if speech_identity is not None or explicit_project is not None
                               or request.get("client_context_pending") is True
                               else None),
            allow_atomic_first_personal=not (voice_delivery and voice_delivery.warm_speech),
            server_queued_after_task_id=queued_after_task_id,
            allow_atomic_personal_voice=speech_identity is not None and explicit_project is None,
        )
    finally:
        if typed_answer is not None:
            typed_answer.admitted(bool(acknowledgement and acknowledgement.get("preflight_id") and (
                acknowledgement.get("state") == "PREPARED"
                or acknowledgement.get("state") == "ENQUEUED" and acknowledgement.get("newly_enqueued") is True)))
        if early_focus is not None:
            # A no-op once used; otherwise the admission was not new or the
            # preflight failed, and the unused read is stopped and collected.
            early_focus.cancel()
            await asyncio.gather(early_focus, return_exceptions=True)
    logger.info("Chat turn admit stage=preflight_ack_sent ms=%.1f turn_hash=%s",
                (time.perf_counter() - admit_started) * 1000,
                hashlib.sha256(str(payload.get("turn_id")).encode()).hexdigest()[:16])
    if not acknowledgement or not acknowledgement.get("preflight_id"):
        return
    offer_speech_commit(acknowledgement)
    turn_timeline.mark("api_admitted", turn_id=payload["turn_id"], user_id=user_id)
    turn_timeline.alias(payload["message_id"], payload["turn_id"], user_id)

    content = message.get("content")
    if (explicit_project is None and request.get("client_context_pending") is True
            and payload.get("team_id") is None and message.get("chat_has_title") is True
            and isinstance(content, str)):
        from backend.apps.ai.processing.project_edit_prefetch import named_edit_path

        if named_edit_path(content):
            logger.info("Project admission context turn=%s predecessor=%s focus_confirmed=%s",
                        payload["turn_id"], queued_after_task_id is not None, bool(acknowledgement.get("project_focus")))
    if (explicit_project is None and payload.get("team_id") is None and not queued_after_task_id
            and (acknowledgement.get("state") == "PREPARED"
                 or (acknowledgement.get("state") == "ENQUEUED" and acknowledgement.get("newly_enqueued") is True))
            and request.get("client_context_pending") is True
            and message.get("chat_has_title") is True and message.get("role") == "user"
            and isinstance(content, str) and len(_warm_tasks) < 32):
        from backend.core.api.app.services.project_sandbox_service import prewarm_admitted_project_edit

        task = asyncio.create_task(prewarm_admitted_project_edit(
            user_id=user_id, chat_id=payload["chat_id"], content=content, cache_service=cache_service,
            directus_service=directus_service, secrets_manager=getattr(websocket.app.state, "secrets_manager", None),
        ))
        _warm_tasks.add(task)
        task.add_done_callback(_warm_tasks.discard)
        task.add_done_callback(ContextAdmissionLane._capture_completion)

    binding_ref = acknowledgement.get("client_context_binding_ref")
    if request.get("client_context_pending") is True and binding_ref is None:
        from backend.core.api.app.services.client_context_continuation import register_client_context

        try:
            binding_ref = await register_client_context(
                cache_service=cache_service, encryption_service=encryption_service,
                user_id=user_id, device_fingerprint_hash=device_fingerprint_hash,
                chat_id=payload["chat_id"], turn_id=payload["turn_id"],
                message_id=payload["message_id"],
                request_id=request["client_context_request_id"], team_id=payload.get("team_id"),
            )
        except Exception:
            logger.warning("Admitted context binding unavailable", exc_info=True)
            await websocket.send_json({"type": "error", "payload": {
                "code": "client_context_unavailable", "turn_id": payload["turn_id"],
                "message": "Chat context preparation is temporarily unavailable.",
            }})
            return

    # Epoch zero deliberately uses the existing legacy dispatch path. Epoch one
    # rechecks the commitment and uses its stable task/billing/outbox identities.
    dispatch = dict(request)
    first_personal_admission = None
    if acknowledgement.get("state") != "LEGACY":
        dispatch.update(protocol_version=1, preflight_id=acknowledgement["preflight_id"])
        # The transaction supplies authority; this server-only hint selects
        # the narrow first Personal path after atomic preflight has committed.
        if (
            payload.get("team_id") is None
            and type(payload.get("expected_messages_v")) is int
            and payload["expected_messages_v"] == 0
            and isinstance(payload.get("encrypted_chat_metadata"), dict)
            and acknowledgement.get("state") in ("PREPARED", "ENQUEUED")
            and acknowledgement.get("committed_messages_v") == 1
        ):
            # The preflight has committed but inference has not been enqueued.
            # Reject mismatched client wrappers before the locked enqueue call.
            if (not isinstance(payload.get("encrypted_chat_key"), str)
                or not payload["encrypted_chat_key"]
                or request.get("encrypted_chat_key") != payload["encrypted_chat_key"]):
                await websocket.send_json({"type": "error", "payload": {
                    "code": "invalid_chat_turn_admission", "turn_id": payload["turn_id"],
                    "message": "The encrypted chat turn did not match its request.",
                }})
                return
            first_personal_admission = {
                "chat_id": payload["chat_id"], "turn_id": payload["turn_id"],
                "message_id": payload["message_id"],
                "preflight_id": acknowledgement["preflight_id"],
                "wrapped_chat_key": payload["encrypted_chat_key"],
                **({"enqueue_result": acknowledgement}
                   if acknowledgement.get("state") == "ENQUEUED" else {}),
            }
    # A saved Personal turn admitted in one transaction: the receive path uses its enqueue result.
    saved_personal_admission = {
        "chat_id": payload["chat_id"], "turn_id": payload["turn_id"], "message_id": payload["message_id"],
        "preflight_id": acknowledgement["preflight_id"], "commitment": acknowledgement["admission_commitment"],
        "enqueue_result": acknowledgement,
    } if (acknowledgement.get("state") == "ENQUEUED"
          and isinstance(acknowledgement.get("admission_commitment"), str)) else None
    if isinstance(payload.get("inline_context"), dict):
        # Same checks as the separate frames, stored before dispatch can start.
        unfocused = payload.get("inline_context_unfocused") is True
        may_store = bool(binding_ref)
        if may_store and unfocused and not acknowledgement.get("project_focus"):
            try:
                may_store = await ProjectWriteAuthorizationService(
                    directus_service, cache_service,
                ).has_no_focus_binding(user_id=user_id, chat_id=payload["chat_id"])
            except (RedisError, OSError, TimeoutError):
                logger.info("Unfocused inline context deferred after focus lookup was unavailable")
                may_store = False
        await store_inline_context(
            manager=manager, cache_service=cache_service, directus_service=directus_service,
            encryption_service=encryption_service, user_id=user_id,
            device_fingerprint_hash=device_fingerprint_hash, chat_id=payload["chat_id"],
            turn_id=payload["turn_id"], message_id=payload["message_id"],
            request_id=request.get("client_context_request_id"), team_id=payload.get("team_id"),
            inline=payload["inline_context"],
            focus_confirmed=bool(acknowledgement.get("project_focus")), bound=may_store,
            built_for_activation=payload.get("inline_context_activation_id"),
            built_without_focus=unfocused,
            confirmed_activation=(acknowledgement.get("project_focus") or {}).get("activation_id"),
            snapshot_confirmed=(
                "prepared_project_inventory_revision" not in payload
                or (acknowledgement.get("project_focus") or {}).get("inventory_revision")
                == payload["prepared_project_inventory_revision"]),
        )
        turn_timeline.mark("api_inline_context_stored", turn_id=payload["turn_id"], user_id=user_id)
    if on_durable_admission is not None:
        on_durable_admission()
    from backend.core.api.app.routes.handlers.websocket_handlers.message_received_handler import (
        handle_message_received,
    )

    async def continue_dispatch() -> None:
        await handle_message_received(
            websocket=websocket, manager=manager, cache_service=cache_service,
            directus_service=directus_service, encryption_service=encryption_service,
            user_id=user_id, device_fingerprint_hash=device_fingerprint_hash,
            payload=dispatch, user_otel_attrs=user_otel_attrs,
            is_allowlisted_test_account=is_allowlisted_test_account,
            client_context_binding_ref=binding_ref,
            client_context_turn_id=payload["turn_id"] if binding_ref else None,
            first_personal_admission=first_personal_admission,
            saved_personal_admission=saved_personal_admission,
            **({"durable_voice_delivery": voice_delivery}
               if voice_delivery is not None and acknowledgement.get("state") != "LEGACY" else {}),
        )
        # Metadata refresh is best-effort and never precedes dispatch. Keep a
        # bounded strong reference while fresh-scoped renewal completes.
        if len(_warm_tasks) < 32:
            from backend.core.api.app.routes.handlers.websocket_handlers.workflow_metadata_warmup_handler import (
                warm_encrypted_discovery_indices,
            )

            task = asyncio.create_task(warm_encrypted_discovery_indices(
                cache_service=cache_service, directus_service=directus_service,
                user_id=user_id, team_id=payload.get("team_id"),
            ))
            _warm_tasks.add(task)
            task.add_done_callback(_warm_tasks.discard)

    if binding_ref and schedule_context_dispatch is not None:
        task = asyncio.create_task(continue_dispatch())
        lane = ContextAdmissionLane(
            chat_id=payload["chat_id"], turn_id=payload["turn_id"],
            message_id=payload["message_id"],
            request_id=request["client_context_request_id"],
            team_id=payload.get("team_id"), task=task,
        )
        try:
            schedule_context_dispatch(lane)
        except BaseException:
            await lane.close()
            raise
        return
    await continue_dispatch()


async def handle_chat_turn_admit(
    *, user_id: str, payload: dict[str, Any], user_otel_attrs: dict | None = None, **kwargs: Any,
) -> None:
    """Run the admission flow inside a ws.chat_turn_admit span."""
    _otel_span, _otel_token = start_ws_handler_span("chat_turn_admit", user_id, payload, user_otel_attrs)
    try:
        await _handle_chat_turn_admit_impl(
            user_id=user_id, payload=payload, user_otel_attrs=user_otel_attrs, **kwargs,
        )
    finally:
        end_ws_handler_span(_otel_span, _otel_token)
