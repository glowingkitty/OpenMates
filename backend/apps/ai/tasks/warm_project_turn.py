"""First-party worker admission for the narrow direct Project edit path."""

from __future__ import annotations

import asyncio
import hashlib
import logging
import time
import os
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any
from uuid import UUID

from redis.exceptions import RedisError

from backend.shared.python_utils import turn_timeline
from backend.apps.ai.processing.project_edit_prefetch import (
    WARM_EDIT_ROUTING_FIELDS,
    warm_project_edit_path,
)
from backend.apps.ai.processing.project_sandbox_gate import sandbox_applies_to_project
from backend.apps.ai.processing.stage_one_handoff import (
    routing_admission_is_current,
    routing_turn_is_current,
)
from backend.core.api.app.services.chat_recovery_service import ChatRecoveryProtocolError, ChatRecoveryService
from backend.core.api.app.services.focus_read_memo import focus_read_key
from backend.core.api.app.services.project_warm_rights_epoch import (
    WarmProjectRights,
    read_rights_epoch,
)
from backend.core.api.app.services.project_warm_session_directory import (
    WarmChatScope, WarmProjectScope, WarmProjectSessionDirectory,
)
from backend.core.api.app.services.project_warm_turn_dispatch import WarmProjectTurnDispatch
from backend.core.api.app.services.project_warm_turn_envelope import (
    WarmProjectTurn,
    WarmProjectTurnEnvelope,
)
from backend.core.api.app.services.project_warm_worker import WarmProjectSession
from backend.core.api.app.utils.encryption import EncryptionService
from backend.core.api.app.services.project_write_authorization_service import (
    ProjectWriteAuthorizationService,
)

if TYPE_CHECKING:
    from backend.apps.ai.skills.ask_skill import AskSkillDefaultConfig, AskSkillRequest


logger = logging.getLogger(__name__)

_admitted_turn: ContextVar[tuple[WarmProjectTurn, Any] | None] = ContextVar(
    "admitted_warm_project_turn", default=None,
)
WARM_PROJECT_BROKER_FALLBACK_HEADER = "x-openmates-warm-project-fallback"


def warm_project_transport_enabled() -> bool:
    """Restrict the experimental transport to explicitly enabled dev runtimes."""
    if os.getenv("SERVER_ENVIRONMENT") not in {"development", "dev"}:
        return False
    if (override := os.getenv("OPENMATES_DEV_WARM_PROJECT_TRANSPORT")) is not None:
        return override == "true"
    from backend.core.api.app.utils.config_manager import ConfigManager

    features = ConfigManager().get_backend_config().get("feature_flags") or {}
    return features.get("project_warm_sessions") is True


def warm_chat_transport_enabled() -> bool:
    """Enable saved-chat reuse only on configured development workers."""
    if not warm_project_transport_enabled():
        return False
    from backend.core.api.app.utils.config_manager import ConfigManager

    features = ConfigManager().get_backend_config().get("feature_flags") or {}
    return features.get("chat_reply_warm_sessions") is True


@contextmanager
def bind_released_warm_project_turn(
    task_id: str | None, outbox_id: str | None, turn_id: str | None, cache: Any,
) -> Iterator[None]:
    """Carry released outbox identity in process from the authenticated WS handler."""
    if not warm_project_transport_enabled() or not (task_id and outbox_id and turn_id):
        yield
        return
    try:
        turn = WarmProjectTurn(UUID(task_id), UUID(outbox_id), UUID(turn_id))
    except ValueError:
        yield
        return
    token = _admitted_turn.set((turn, cache))
    try:
        yield
    finally:
        _admitted_turn.reset(token)


async def try_warm_project_dispatch(
    request: AskSkillRequest, task_id: str, invocation: dict[str, Any],
    timeline: dict[str, Any] | None = None,
) -> bool | None:
    """Attempt direct dispatch for an exact admitted turn or keep ordinary routing."""
    admission = _admitted_turn.get()
    if admission is None or not warm_project_transport_enabled():
        if timeline and request.recovery_task_id:
            turn_timeline.mark("api_warm_chat_unbound", **timeline)
        return None
    turn, cache = admission
    scope = direct_project_scope(request)
    if scope is None and warm_chat_transport_enabled():
        from backend.apps.ai.tasks.warm_chat_reply import saved_warm_chat_scope

        scope = saved_warm_chat_scope(request, trace="api")
    elif scope is None and timeline and request.recovery_task_id:
        turn_timeline.mark("api_warm_chat_disabled", **timeline)
    if scope is None or task_id != str(turn.task_id) or request.recovery_turn_id != str(turn.turn_id):
        return None
    try:
        redis = await cache.client
        directory = WarmProjectSessionDirectory(redis)
        if isinstance(scope, WarmChatScope) and await directory.locate(scope) is None:
            if timeline:
                turn_timeline.mark("api_warm_chat_no_lease", **timeline)
            return None
        vault_key = await cache.get_user_vault_key_id(str(scope.owner_id))
        if not vault_key:
            if isinstance(scope, WarmChatScope) and timeline:
                turn_timeline.mark("api_warm_chat_missing_vault_key", **timeline)
            return None
        transport = WarmProjectTurnDispatch(
            directory,
            WarmProjectTurnEnvelope(redis, EncryptionService(cache_service=cache)),
        )
        return await transport.dispatch(turn, scope, vault_key, invocation, timeline)
    except RedisError:
        # A cache outage cannot turn this optional lane into an admission error.
        return False


def _uuid(value: Any) -> UUID:
    return UUID(value) if isinstance(value, str) else UUID(int=0)


def _personal_focus_identity(focus: object) -> tuple[str, ...] | None:
    if (not isinstance(focus, dict) or any(focus.get(key) for key in (
        "team_id", "team_id_hash", "source_id", "specialist_focus_id", "specialist_focus_ids",
    ))):
        return None
    identity = tuple(focus.get(key) for key in ("project_id", "activation_id", "focus_id", "instruction_revision"))
    return identity if all(isinstance(part, str) and part for part in identity) else None


def direct_project_scope(request: AskSkillRequest) -> WarmProjectScope | None:
    """Derive a candidate only from the server-created saved turn projection."""
    if not warm_project_edit_path(request.model_dump(include=WARM_EDIT_ROUTING_FIELDS)):
        return None
    return saved_project_scope(request)


def saved_project_scope(request: AskSkillRequest) -> WarmProjectScope | None:
    """Identify an already admitted Personal Project for background retention."""
    if (not request.recovery_task_id or not request.recovery_preflight_id
            or any(getattr(request, field, None) for field in (
                "team_id", "team_id_hash", "is_external", "is_anonymous", "is_incognito",
                "is_sub_chat", "is_sub_chat_continuation", "is_async_skill_continuation",
                "is_focus_mode_continuation", "is_e2b_upload_consent_continuation", "voice_mode",
            ))):
        return None
    focus = _personal_focus_identity(request.active_project_focus)
    admission = request.admission_context
    if (focus is None or not isinstance(admission, dict)
            or admission.get("context_revision") != "server-admission-v1"
            or admission.get("active_project_id") != focus[0]
            or admission.get("active_project_activation_id") != focus[1]):
        return None
    try:
        scope = WarmProjectScope(_uuid(request.user_id), _uuid(request.chat_id), _uuid(focus[0]), _uuid(focus[1]))
    except ValueError:
        return None
    return scope if all(value.int for value in (scope.owner_id, scope.chat_id, scope.project_id, scope.activation_id)) else None


async def open_verified_project_turn(
    session: WarmProjectSession, turn: WarmProjectTurn, envelope: WarmProjectTurnEnvelope,
    cache: Any, directus: Any,
) -> tuple[AskSkillRequest, AskSkillDefaultConfig] | None:
    """Open and verify the exact invocation before the common durable claim.

    The caller must independently retain the ordinary cancellation, private
    context, sandbox manifest and write-time checks. This read-only guard
    leaves the outbox available for ordinary dispatch if it rejects a turn.
    """
    from backend.apps.ai.skills.ask_skill import AskSkillDefaultConfig, AskSkillRequest

    scope = session.scope
    owner = str(scope.owner_id)
    started = time.monotonic()
    vault_key = await cache.get_user_vault_key_id(owner)
    if not vault_key:
        return None
    invocation = await envelope.load(turn, scope, session.lease, vault_key)
    loaded_ms = (time.monotonic() - started) * 1000
    if invocation is None or set(invocation) != {"request_data_dict", "skill_config_dict"}:
        return None
    try:
        request = AskSkillRequest.model_validate(invocation["request_data_dict"])
        config = AskSkillDefaultConfig.model_validate(invocation["skill_config_dict"])
        if (direct_project_scope(request) != scope
                or _uuid(request.recovery_task_id) != turn.task_id
                or _uuid(request.recovery_turn_id) != turn.turn_id
                or request.user_id_hash != hashlib.sha256(owner.encode()).hexdigest()):
            return None
        check_ms: dict[str, float] = {}

        async def timed(name: str, check: Any) -> Any:
            begun = time.monotonic()
            try:
                return await check
            finally:
                check_ms[name] = (time.monotonic() - begun) * 1000

        # Read the epochs before any rights check: a revoking write commits, then
        # bumps, so a stale read can only ever record an older epoch (re-verified).
        epoch = await read_rights_epoch(cache, owner, str(scope.project_id))
        requested = _personal_focus_identity(request.active_project_focus)
        cached = (session.rights is not None and epoch is not None
                  and session.rights.epoch == epoch and session.rights.focus == requested)
        # Rights decision. Cached (epoch unchanged): the focus binding is re-read from
        # Redis and compared, replacing the Directus focus, consent and source reads.
        # Not cached (first turn, epoch moved, Redis unreadable): full re-verification.
        # The routing admission is always checked, never cached. The durable claim
        # covers preflight/chat/owner/turn/outbox identity and expiry only, while the
        # admission also covers what it does not: account fence, protocol pause, chat
        # visibility/participants, message edited or dequeued since the preflight, and
        # the routing-proof message version.
        checks = [
            timed("turn", routing_turn_is_current(cache, request, str(turn.task_id))),
            timed("admission", routing_admission_is_current(directus, request, str(turn.task_id))),
        ]
        focus_key = ProjectWriteAuthorizationService._focus_key(owner, str(scope.chat_id))
        if cached:
            checks.append(timed("focus_cached", cache.get(focus_key)))
        else:
            checks += [
                timed("focus", ProjectWriteAuthorizationService(directus, cache).get_active_focus_with_project(
                    user_id=owner, chat_id=str(scope.chat_id),
                )),
                timed("consent", sandbox_applies_to_project(
                    user_id=owner, focus=request.active_project_focus, directus_service=directus,
                )),
                timed("sources", directus.project.list_sources(str(scope.project_id), owner, team_id=None)),
                timed("focus_entry", cache.get(focus_key)),
            ]
        results = await asyncio.gather(*checks, return_exceptions=True)
        for result in results:
            if isinstance(result, BaseException):
                raise result
        turn_timeline.mark("warm_open_verified")
        logger.info("[project_edit] stage=warm_open_verify elapsed_ms=%.1f load_ms=%.1f cached=%s checks=%s",
                    (time.monotonic() - started) * 1000, loaded_ms, cached,
                    ",".join(f"{name}:{ms:.0f}" for name, ms in sorted(check_ms.items())))
    except ValueError:
        return None
    except ChatRecoveryProtocolError as exc:
        if exc.status_code < 500:
            return None
        raise
    active, admitted = results[0], results[1]
    if active is not True or admitted is not True:
        return None
    if cached:
        if _personal_focus_identity(results[2]) != requested:
            return None
        _seed_focus_rows(request, session.rights.focus_rows, owner, str(scope.chat_id), results[2])
        return request, config
    authorized, consent, sources, entry = results[2:]
    focus = authorized[0] if authorized else None
    if (consent is not True or any(source.get("status") != "revoked" for source in sources)
            or _personal_focus_identity(focus) != requested):
        return None
    rows = None
    if (focus is not None and isinstance(entry, dict) and entry.get("project_id") == focus.get("project_id")
            and not entry.get("team_id") and _personal_focus_identity(entry) == requested):
        # The rows depend only on the owner, chat and Project; keying them by the
        # whole live entry only narrows reuse to an unchanged activation.
        rows = (focus_read_key(owner, str(scope.chat_id), entry), authorized[1], authorized[2])
        _seed_focus_rows(request, rows, owner, str(scope.chat_id), entry)
    if epoch is not None and requested is not None:
        session.rights = WarmProjectRights(epoch, requested, rows)
    return request, config


def _seed_focus_rows(request: Any, rows: Any, owner: str, chat_id: str, entry: Any) -> None:
    """Hand this turn the session's authorized focus rows for its pre-model checks.

    Only for the exact live focus entry they were read for; each check still
    re-reads the entry from Redis and repeats every check after the rows, and
    every write authorization reads Directus fresh.
    """
    if rows is not None and isinstance(entry, dict) and rows[0] == focus_read_key(owner, chat_id, entry):
        request._warm_focus_rows = rows


@dataclass(slots=True)
class WarmBrokerFallbackClaim:
    """Track whether the broker fallback owns the shared durable turn."""

    owns_turn: bool = False

    async def execute(self, directus: Any, request: AskSkillRequest, task_id: str) -> dict[str, Any]:
        if request.recovery_task_id != task_id:
            return {"claimed": False, "state": "DIRECT_SCOPE_CHANGED"}
        claim = await ChatRecoveryService(directus).execute("claim_inference", {
            "protocol_version": 1, "inference_task_id": task_id,
        })
        self.owns_turn = claim.get("claimed") is True
        return claim


@dataclass(slots=True)
class WarmProjectClaim:
    """Supply the exact direct binding to the common worker claim point."""

    session: WarmProjectSession
    turn: WarmProjectTurn
    dispatch: WarmProjectTurnDispatch
    owns_turn: bool = False

    async def execute(self, directus: Any, request: AskSkillRequest, task_id: str) -> dict[str, Any]:
        """Claim under the same row lock as broker delivery, then emit the receipt."""
        scope, lease = self.session.scope, self.session.lease
        if isinstance(scope, WarmChatScope):
            from backend.apps.ai.tasks.warm_chat_reply import saved_warm_chat_scope

            request_scope = saved_warm_chat_scope(request)
        else:
            request_scope = direct_project_scope(request)
        if (str(self.turn.task_id) != task_id or request_scope != scope
                or await self.dispatch.directory.locate(scope) != lease):
            return {"claimed": False, "state": "DIRECT_SCOPE_CHANGED"}
        try:
            claim = await ChatRecoveryService(directus).execute("claim_inference", {
                "protocol_version": 1,
                "inference_task_id": task_id,
                "expected_preflight_id": request.recovery_preflight_id,
                "expected_chat_id": str(scope.chat_id),
                "expected_owner_hash": request.user_id_hash,
                "expected_turn_id": str(self.turn.turn_id),
                "expected_outbox_id": str(self.turn.outbox_id),
            })
        except ChatRecoveryProtocolError as exc:
            if exc.status_code < 500:
                return {"claimed": False, "state": "DIRECT_SCOPE_CHANGED"}
            raise
        self.owns_turn = claim.get("claimed") is True
        if self.owns_turn:
            if isinstance(scope, WarmChatScope):
                turn_timeline.mark("warm_chat_session_claimed")
            await self.dispatch.acknowledge_claim(self.turn, scope, lease, claim)
        return claim
