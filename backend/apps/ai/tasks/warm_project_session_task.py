"""Warm a focused Project's edit session ahead of its first edit (AI worker side).

The API sends this when a Project focus is activated or a chat with an active
focus is opened. The task only hands the scope to this worker process's warm
listener and returns; the listener re-verifies focus, consent and sources and
prepares the sandbox in the background (``warm_project_runtime``). ``keep`` is
false while a turn runs in the chat: only the sandbox is prepared, and that turn
retains the session when it ends.
"""
from __future__ import annotations

from uuid import UUID

from backend.core.api.app.tasks.celery_config import app

WARM_PROJECT_SESSION_TASK = "apps.ai.tasks.warm_project_session"


@app.task(name=WARM_PROJECT_SESSION_TASK, max_retries=0, ignore_result=True)
def warm_project_session(user_id: str, chat_id: str, project_id: str, activation_id: str,
                         keep: bool = True) -> None:
    from backend.apps.ai.tasks.warm_project_runtime import warm_project_scope
    from backend.core.api.app.services.project_warm_session_directory import WarmProjectScope

    try:
        scope = WarmProjectScope(UUID(user_id), UUID(chat_id), UUID(project_id), UUID(activation_id))
    except ValueError:
        return
    warm_project_scope(scope, keep=keep)


WARM_CHAT_SESSION_TASK = "apps.ai.tasks.warm_chat_session"


@app.task(name=WARM_CHAT_SESSION_TASK, max_retries=0, ignore_result=True)
def warm_chat_session(user_id: str, chat_id: str) -> None:
    """Lease this worker for one saved Personal chat (a voice call just started); no message data."""
    from backend.apps.ai.tasks.warm_project_runtime import retain_chat_scope
    from backend.core.api.app.services.project_warm_session_directory import WarmChatScope

    try:
        scope = WarmChatScope(UUID(user_id), UUID(chat_id))
    except ValueError:
        return
    if scope.owner_id.int and scope.chat_id.int:
        retain_chat_scope(scope)
