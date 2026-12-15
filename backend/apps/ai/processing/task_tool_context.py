# backend/apps/ai/processing/task_tool_context.py
#
# Tasks V1 main-processor context resolution. This module keeps task mention
# lookup and chat-attached task discovery separate from the large main processor
# so backend tests can verify ownership and primary-chat semantics without a
# model call or live Directus instance.

from __future__ import annotations

import asyncio
import logging
import re
from dataclasses import dataclass, field
from typing import Any

logger = logging.getLogger(__name__)

TASK_MENTION_PATTERN = re.compile(r"(?<![\w-])@?(?P<task_id>TASK-[A-Za-z0-9_-]+)\b")
DEFAULT_ATTACHED_TASK_LIMIT = 50


@dataclass(slots=True)
class TaskToolContext:
    """Task context available to main-processing task tools for one chat turn."""

    user_id: str
    chat_id: str
    team_id: str | None = None
    attached_tasks: list[dict[str, Any]] = field(default_factory=list)
    referenced_tasks: list[dict[str, Any]] = field(default_factory=list)
    missing_reference_ids: list[str] = field(default_factory=list)
    client_persisted_task_ids: set[str] = field(default_factory=set)
    client_persisted_create_titles: dict[str, str] = field(default_factory=dict)
    created_task_sequence: int = 0

    @property
    def visible_tasks(self) -> list[dict[str, Any]]:
        seen: set[str] = set()
        visible: list[dict[str, Any]] = []
        for task in [*self.attached_tasks, *self.referenced_tasks]:
            task_id = str(task.get("task_id") or "")
            if not task_id or task_id in seen:
                continue
            seen.add(task_id)
            visible.append(task)
        return visible


def extract_task_mentions(message_text: str | None) -> list[str]:
    """Return ordered, de-duplicated task short IDs mentioned as @TASK-123."""
    if not message_text:
        return []

    mentions: list[str] = []
    seen: set[str] = set()
    for match in TASK_MENTION_PATTERN.finditer(message_text):
        task_id = match.group("task_id")
        if task_id in seen:
            continue
        seen.add(task_id)
        mentions.append(task_id)
    return mentions


async def resolve_task_tool_context(
    *,
    task_methods: Any,
    user_id: str,
    chat_id: str,
    message_text: str | None,
    team_id: str | None = None,
    attached_limit: int = DEFAULT_ATTACHED_TASK_LIMIT,
) -> TaskToolContext:
    """Resolve chat-attached tasks and explicitly mentioned owned tasks."""
    attached_tasks = (
        await task_methods.list_tasks(user_id, chat_id=chat_id, team_id=team_id, limit=attached_limit)
        if team_id
        else await task_methods.list_tasks(user_id, chat_id=chat_id, limit=attached_limit)
    )
    if not isinstance(attached_tasks, list):
        attached_tasks = []

    attached_ids = {
        str(identifier)
        for task in attached_tasks
        for identifier in (task.get("task_id"), task.get("short_id"))
        if identifier
    }
    referenced_tasks: list[dict[str, Any]] = []
    missing_reference_ids: list[str] = []

    for task_id in extract_task_mentions(message_text):
        if task_id in attached_ids:
            continue
        get_by_short_id = getattr(task_methods, "get_task_by_short_id", None)
        task = await get_by_short_id(task_id, user_id, team_id) if get_by_short_id and team_id else await get_by_short_id(task_id, user_id) if get_by_short_id else None
        if not task:
            task = await task_methods.get_task(task_id, user_id, team_id) if team_id else await task_methods.get_task(task_id, user_id)
        if isinstance(task, dict) and task.get("task_id"):
            if task.get("primary_chat_id") == chat_id:
                attached_tasks.append(task)
                attached_ids.update(str(identifier) for identifier in (task.get("task_id"), task.get("short_id")) if identifier)
            else:
                referenced_tasks.append(task)
        else:
            missing_reference_ids.append(task_id)
            logger.info("Task mention was not visible to user; mention ignored")

    return TaskToolContext(
        user_id=user_id,
        chat_id=chat_id,
        team_id=team_id,
        attached_tasks=attached_tasks,
        referenced_tasks=referenced_tasks,
        missing_reference_ids=missing_reference_ids,
    )


async def refresh_task_tool_context(
    *,
    existing_context: TaskToolContext | None,
    task_methods: Any,
    user_id: str,
    chat_id: str,
    message_text: str | None,
    team_id: str | None = None,
    attached_limit: int = DEFAULT_ATTACHED_TASK_LIMIT,
) -> TaskToolContext:
    """Reload attached tasks while preserving same-turn staged task bookkeeping."""
    refreshed = await resolve_task_tool_context(
        task_methods=task_methods,
        user_id=user_id,
        chat_id=chat_id,
        message_text=message_text,
        team_id=team_id,
        attached_limit=attached_limit,
    )
    if existing_context is None:
        return refreshed

    refreshed.client_persisted_task_ids.update(existing_context.client_persisted_task_ids)
    refreshed.client_persisted_create_titles.update(existing_context.client_persisted_create_titles)
    refreshed.created_task_sequence = existing_context.created_task_sequence
    return refreshed


def build_task_context_prompt(context: TaskToolContext) -> str:
    """Build minimal safe task context for the model without changing ownership."""
    if not context.visible_tasks:
        return ""

    lines = ["### Visible Tasks", "Use task tools for task changes; do not claim a task changed unless a tool call succeeds."]
    for task in context.visible_tasks:
        task_id = task.get("short_id") or task.get("task_id")
        status = task.get("status") or "unknown"
        primary_chat_id = task.get("primary_chat_id") or "none"
        version = task.get("version")
        scope = "attached" if primary_chat_id == context.chat_id else "referenced"
        lines.append(f"- {task_id}: status={status}, version={version}, scope={scope}, primary_chat_id={primary_chat_id}")
    lines.append("Mentioned referenced tasks are context only. Use task_move only when the user explicitly asks to move a task.")
    return "\n".join(lines)


def start_task_context_read(request_data: Any, directus_service: Any) -> None:
    """Start this turn's Task context read when the worker claims the turn.

    The read is the same owner-scoped lookup main processing makes; starting it
    here only moves it earlier. Main processing awaits it (and logs a failure)
    or cancels it when the turn does not use Task tools.
    """
    capabilities = getattr(request_data, "client_capabilities", None) or []
    task_methods = getattr(directus_service, "user_task", None)
    if ("task_update_jobs" not in capabilities or request_data.is_incognito or task_methods is None
            or request_data._early_task_context is not None):
        return
    read = asyncio.ensure_future(resolve_task_tool_context(
        task_methods=task_methods,
        user_id=request_data.user_id,
        chat_id=request_data.chat_id,
        message_text=request_data.current_user_content,
        team_id=getattr(request_data, "team_id", None),
    ))
    # A turn that stops before main processing still retrieves the outcome.
    read.add_done_callback(lambda done: done.cancelled() or done.exception())
    request_data._early_task_context = read
