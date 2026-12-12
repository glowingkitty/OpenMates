"""A Project file operation whose one-shot "available" event was lost is offered again."""

from __future__ import annotations

from typing import Any

import pytest

from backend.core.api.app.services.project_file_operation_service import (
    PROJECT_FILE_OPERATION_PAUSE_SECONDS,
    ProjectFileOperationService,
)


class MemoryCache:
    def __init__(self) -> None:
        self.values: dict[str, Any] = {}
        self.published: list[tuple[str, dict[str, Any]]] = []

    async def get(self, key: str) -> Any:
        return self.values.get(key)

    async def set(self, key: str, value: Any, ttl: int | None = None) -> bool:
        self.values[key] = value
        return True

    async def delete(self, key: str) -> bool:
        self.values.pop(key, None)
        return True

    async def publish_event(self, channel: str, event: dict[str, Any]) -> bool:
        self.published.append((channel, event))
        return True


async def _create(service: ProjectFileOperationService) -> None:
    await service.create_operation(
        user_id="user-1", chat_id="chat-1",
        project_focus={"project_id": "project-1", "focus_id": "focus-1", "team_id": None, "source_id": "source-1"},
        operation="read_text", arguments={"path": "README.md"},
        continuation_task_id="operation-1", message_id="message-1",
        operation_id="operation-1", publish=False, now=100,
    )


# contract-test: supporting surface=rest_api assertions=projects.files.executor-wait
@pytest.mark.asyncio
async def test_unclaimed_operation_is_offered_again() -> None:
    cache = MemoryCache()
    service = ProjectFileOperationService(cache)
    await _create(service)
    assert cache.published == []
    assert await service.reoffer_if_unclaimed(user_id="user-1", operation_id="operation-1", now=110)
    event = cache.published[-1][1]
    assert event["event_for_client"] == "project_file_operation_available"
    assert "README.md" not in str(event)


# contract-test: supporting surface=rest_api assertions=projects.files.executor-wait
@pytest.mark.asyncio
async def test_claimed_paused_or_unknown_operations_are_not_offered_again() -> None:
    cache = MemoryCache()
    service = ProjectFileOperationService(cache)
    assert not await service.reoffer_if_unclaimed(user_id="user-1", operation_id="missing", now=110)
    await _create(service)
    assert not await service.reoffer_if_unclaimed(
        user_id="user-1", operation_id="operation-1", now=100 + PROJECT_FILE_OPERATION_PAUSE_SECONDS,
    )
    await service.claim(
        user_id="user-1", device_fingerprint_hash="device-a", operation_id="operation-1",
        chat_id="chat-1", project_id="project-1", now=105,
    )
    assert not await service.reoffer_if_unclaimed(user_id="user-1", operation_id="operation-1", now=110)
    assert cache.published == []
