"""The Task context read starts when the worker claims a turn and only for turns with Task tools."""
# contract-test-file: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from backend.apps.ai.processing import task_tool_context
from backend.apps.ai.processing.task_tool_context import start_task_context_read


def _request(capabilities, incognito=False):
    return SimpleNamespace(
        client_capabilities=capabilities, is_incognito=incognito, user_id="user-1",
        chat_id="chat-1", current_user_content="Update the README", team_id=None,
        _early_task_context=None,
    )


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_starts_the_owner_scoped_read_once_for_task_capable_turns(monkeypatch):
    resolve = AsyncMock(return_value="context")
    monkeypatch.setattr(task_tool_context, "resolve_task_tool_context", resolve)
    directus = SimpleNamespace(user_task=object())
    request = _request(["task_update_jobs"])
    start_task_context_read(request, directus)
    started = request._early_task_context
    start_task_context_read(request, directus)
    assert request._early_task_context is started
    assert await started == "context"
    resolve.assert_awaited_once_with(
        task_methods=directus.user_task, user_id="user-1", chat_id="chat-1",
        message_text="Update the README", team_id=None,
    )


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_skips_incognito_and_turns_without_task_tools(monkeypatch):
    resolve = AsyncMock()
    monkeypatch.setattr(task_tool_context, "resolve_task_tool_context", resolve)
    directus = SimpleNamespace(user_task=object())
    for request in (_request([]), _request(["task_update_jobs"], incognito=True)):
        start_task_context_read(request, directus)
        assert request._early_task_context is None
    start_task_context_read(_request(["task_update_jobs"]), SimpleNamespace())
    await asyncio.sleep(0)
    resolve.assert_not_awaited()
