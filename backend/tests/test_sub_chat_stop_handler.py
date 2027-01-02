# backend/tests/test_sub_chat_stop_handler.py
#
# Unit coverage for stopping sequential sub-chat queues from the websocket layer.
# The tests use fake cache, Directus, manager, and Celery control objects so no
# real Redis, Directus, Celery worker, or LLM provider is required.

import json
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock

import pytest

from backend.apps.ai.sub_chat_orchestration import open_sub_chat_wait
from backend.core.api.app.routes.handlers.websocket_handlers import sub_chat_stop_handler


class FakeCache:
    def __init__(self, context: dict[str, Any]) -> None:
        self.context = context
        self.published: list[tuple[str, dict[str, Any]]] = []
        self.cleared_active: list[str] = []
        self.deleted: list[str] = []

    async def get(self, key: str) -> dict[str, Any] | None:
        return self.context

    async def set(self, key: str, value: dict[str, Any], ttl: int | None = None) -> None:
        self.context = value

    async def delete(self, key: str) -> None:
        self.deleted.append(key)
        if key.startswith("sub_chat_pending:"):
            self.context = {}

    async def publish_event(self, channel: str, payload: dict[str, Any]) -> None:
        self.published.append((channel, payload))

    async def clear_active_ai_task(self, chat_id: str) -> bool:
        self.cleared_active.append(chat_id)
        return True


class FakeDirectusChat:
    async def check_chat_ownership(self, chat_id: str, user_id: str) -> bool:
        return True


class FakeDirectus:
    def __init__(self) -> None:
        self.chat = FakeDirectusChat()


class FakeManager:
    def __init__(self) -> None:
        self.messages: list[dict[str, Any]] = []

    async def send_personal_message(self, message: dict[str, Any], user_id: str, device_fingerprint_hash: str) -> None:
        self.messages.append(message)


def sequential_context() -> dict[str, Any]:
    return {
        "parent_task_id": "parent-task",
        "parent_request_data": {
            "user_id": "user-1", "user_id_hash": "hash-1", "orchestration_id": "root-1",
            "message_history": [{"role": "user", "content": "Private garden question"}],
        },
        "execution_mode": "sequential",
        "expected_sub_chat_ids": ["child-1", "child-2", "child-3"],
        "completed": {"child-1": {"summary": "done", "task_id": "task-1"}},
        "active_sub_chat_id": "child-2",
        "active_task_id": "task-2",
    }


def record_transitions(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    transitions: list[dict[str, Any]] = []

    async def execute(operation: str, payload: dict[str, Any]) -> dict[str, Any]:
        assert operation == "transition_child"
        transitions.append(payload)
        return {"batch_id": "batch-1"}

    monkeypatch.setattr(sub_chat_stop_handler, "SubChatOrchestrationService",
                        lambda _directus: SimpleNamespace(execute=execute))
    return transitions


# contract-test: supporting surface=rest_api assertions=chat-orchestration.sub-chats.waiting-data
@pytest.mark.asyncio
@pytest.mark.parametrize("dispatch_fails", [False, True])
async def test_sub_chat_stop_without_running_child_continues_parent_and_deletes_wait(
    monkeypatch: pytest.MonkeyPatch, sealed_sub_chat_waits: None, dispatch_fails: bool,
) -> None:
    from backend.apps.ai.tasks import stream_consumer

    cache = FakeCache({**sequential_context(), "active_sub_chat_id": None, "active_task_id": None})
    transitions = record_transitions(monkeypatch)
    dispatch = AsyncMock(side_effect=RuntimeError("broker unavailable") if dispatch_fails else None)
    monkeypatch.setattr(stream_consumer, "_dispatch_sub_chat_parent_continuation", dispatch)
    manager = FakeManager()

    stop = sub_chat_stop_handler.handle_sub_chat_stop(
        manager=manager,  # type: ignore[arg-type]
        user_id="user-1",
        device_fingerprint_hash="device-1",
        payload={"chat_id": "parent-chat", "task_id": "parent-task"},
        cache_service=cache,  # type: ignore[arg-type]
        directus_service=FakeDirectus(),  # type: ignore[arg-type]
    )
    try:
        await stop
    except RuntimeError:
        assert dispatch_fails

    dispatch.assert_awaited_once()
    assert dispatch.await_args.kwargs["cache_service"] is cache
    assert dispatch.await_args.kwargs["durable_batch_id"] == "batch-1"
    assert [entry["child_chat_id"] for entry in transitions] == ["child-2", "child-3"]
    assert cache.context == {}
    assert cache.deleted == ["sub_chat_pending:parent-chat"] + [
        f"sub_chat_completion:parent-chat:child-{index}" for index in (1, 2, 3)
    ]


# contract-test: supporting surface=rest_api assertions=chat-orchestration.sub-chats.waiting-data
@pytest.mark.asyncio
async def test_sub_chat_stop_revokes_active_child_and_cancels_queued(
    monkeypatch: pytest.MonkeyPatch, sealed_sub_chat_waits: None,
) -> None:
    cache = FakeCache(sequential_context())
    manager = FakeManager()
    revoked: list[str] = []
    transitions = record_transitions(monkeypatch)
    monkeypatch.setattr(sub_chat_stop_handler, "_revoke_child_task", lambda task_id: revoked.append(task_id))

    await sub_chat_stop_handler.handle_sub_chat_stop(
        manager=manager,  # type: ignore[arg-type]
        user_id="user-1",
        device_fingerprint_hash="device-1",
        payload={"chat_id": "parent-chat", "task_id": "parent-task"},
        cache_service=cache,  # type: ignore[arg-type]
        directus_service=FakeDirectus(),  # type: ignore[arg-type]
    )

    assert revoked == ["task-2"]
    assert cache.cleared_active == ["child-2"]
    assert cache.context["stop_requested"] is True
    assert cache.context["completed"]["child-3"]["cancelled"] is True
    assert [entry["child_chat_id"] for entry in transitions] == ["child-3"]
    assert "Private garden question" not in json.dumps(cache.context)
    opened = await open_sub_chat_wait(cache, cache.context)
    assert opened["parent_request_data"]["message_history"][0]["content"] == "Private garden question"
    assert cache.published[0][0] == "chat_stream::parent-chat"
    assert cache.published[0][1]["status"] == "stopping"
    assert manager.messages[0]["payload"]["status"] == "stopping"
