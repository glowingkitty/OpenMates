"""Ask an AI worker to warm a focused Project's edit session before its first edit.

Called in the background when a Project focus is activated and when a client
reads a chat's active Project focus (every client does so when it opens a
Project chat). It never blocks the caller and grants nothing: the worker
re-verifies the live focus, upload consent and sources before it starts or
restores the sandbox, asks the user's device for the Project key exactly as a
first file operation would, and retains the session. The session closes after
the ordinary idle timeout. Repeated reads are folded into one request per chat
and Project for ``WARM_UP_DEBOUNCE_SECONDS``. While a turn runs in the chat (an
activation sent with the first message), only the sandbox is prepared and that
turn retains the session when it ends.
"""
from __future__ import annotations

import logging
from typing import Any
from uuid import UUID

from redis.exceptions import RedisError

from backend.core.api.app.services.project_warm_session_directory import (
    WarmChatScope,
    WarmProjectScope,
    WarmProjectSessionDirectory,
)

logger = logging.getLogger(__name__)

WARM_UP_DEBOUNCE_SECONDS = 30
_DEBOUNCE_PREFIX = "ai:{warm-project}:warm-up:"


def warm_up_scope(user_id: str, chat_id: str, focus: object) -> WarmProjectScope | None:
    """The warm session scope of an active Personal Project focus, else None."""
    from backend.apps.ai.tasks.warm_project_turn import _personal_focus_identity

    identity = _personal_focus_identity(focus)
    if identity is None:
        return None
    try:
        return WarmProjectScope(UUID(user_id), UUID(chat_id), UUID(identity[0]), UUID(identity[1]))
    except ValueError:
        return None


async def request_warm_project_session(cache: Any, *, user_id: str, chat_id: str, focus: object) -> bool:
    """Send one warm-up request for this focus unless one is recent or a session is live."""
    from backend.apps.ai.tasks.warm_project_turn import warm_project_transport_enabled

    if not warm_project_transport_enabled():
        return False
    scope = warm_up_scope(user_id, chat_id, focus)
    if scope is None:
        return False
    try:
        redis = await cache.client
        if redis is None:
            return False
        if await WarmProjectSessionDirectory(redis).locate(scope) is not None:
            return False
        # A running turn (an activation sent with the first message) keeps the session
        # itself when it ends, primed with its own prompt and request; a session kept
        # now would sit in another worker process, out of that seed's reach. Only the
        # keyed sandbox is prepared meanwhile, so that retention attaches at once.
        keep = not await cache.get_active_ai_task(chat_id)
        marker = (_DEBOUNCE_PREFIX + scope.key.rsplit(":", 1)[-1] + ":" + scope.activation_id.hex
                  + ("" if keep else ":prepare"))
        if not await redis.set(marker, "1", nx=True, ex=WARM_UP_DEBOUNCE_SECONDS):
            return False
    except RedisError as error:
        # Warming is optional: the first edit then takes the ordinary path.
        logger.info("[project_warm_session] warm-up unavailable cause=%s", type(error).__name__)
        return False
    from backend.apps.ai.tasks.warm_project_session_task import WARM_PROJECT_SESSION_TASK
    from backend.core.api.app.tasks.celery_config import app as celery_app

    celery_app.send_task(WARM_PROJECT_SESSION_TASK, args=[
        str(scope.owner_id), str(scope.chat_id), str(scope.project_id), str(scope.activation_id), keep,
    ], queue="app_ai")
    logger.info("[project_edit] stage=warm_up_requested keep=%s", keep)
    return True


async def request_warm_chat_session(cache: Any, *, user_id: str, chat_id: str) -> bool:
    """Ask a worker to lease this saved chat when a voice call starts; idempotent and non-blocking."""
    from backend.apps.ai.tasks.warm_project_turn import warm_chat_transport_enabled

    if not warm_chat_transport_enabled():
        return False
    try:
        scope = WarmChatScope(UUID(user_id), UUID(chat_id))
    except ValueError:
        return False
    if not (scope.owner_id.int and scope.chat_id.int):
        return False
    try:
        redis = await cache.client
        if redis is None or await WarmProjectSessionDirectory(redis).locate(scope) is not None:
            return False
        marker = _DEBOUNCE_PREFIX + "chat:" + scope.key.rsplit(":", 1)[-1]
        if not await redis.set(marker, "1", nx=True, ex=WARM_UP_DEBOUNCE_SECONDS):
            return False
    except RedisError as error:
        logger.info("[warm_chat_session] lease request unavailable cause=%s", type(error).__name__)
        return False
    from backend.apps.ai.tasks.warm_project_session_task import WARM_CHAT_SESSION_TASK
    from backend.core.api.app.tasks.celery_config import app as celery_app

    celery_app.send_task(WARM_CHAT_SESSION_TASK, args=[user_id, chat_id], queue="app_ai")
    return True
