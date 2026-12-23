"""Spawned-chat lookup: creator ids that are not uuids never reach the chats table.

``chats.creator_chat_id`` is a uuid column. OpenAI-compatible chats use ids such
as ``openai-...``; comparing those with the column fails in the database (seen
on dev on 23 Dec as a 500 from the items gateway), so the durable fallback is
skipped for them and uuid creators still use it.
"""

from __future__ import annotations

import asyncio
import uuid
from typing import Any

from backend.shared.python_utils import chat_orchestration_spawns as spawns


class _EmptyRedis:
    async def smembers(self, _key: str) -> set[str]:
        return set()


class _Cache:
    def __init__(self) -> None:
        self._client = _EmptyRedis()

    @property
    async def client(self) -> _EmptyRedis:
        return self._client


class _RecordingDirectus:
    def __init__(self, rows: list[dict[str, Any]]) -> None:
        self.rows = rows
        self.calls: list[dict[str, Any]] = []

    async def get_items(self, collection: str, params: dict[str, Any]) -> list[dict[str, Any]]:
        self.calls.append({"collection": collection, **params})
        return self.rows


def _list(creator_chat_id: str, directus: _RecordingDirectus) -> list[dict[str, Any]]:
    return asyncio.run(spawns.list_spawned(
        cache_service=_Cache(), encryption_service=None, user_id="user-a",
        creator_chat_id=creator_chat_id, directus_service=directus))


# contract-test: supporting surface=rest_api assertions=chat-orchestration.skills.list-read-send
def test_non_uuid_creator_skips_the_chats_lookup() -> None:
    directus = _RecordingDirectus(rows=[])
    assert _list("openai-chatcmpl-example", directus) == []
    assert directus.calls == []


# contract-test: supporting surface=rest_api assertions=chat-orchestration.skills.list-read-send
def test_uuid_creator_still_reads_durable_spawned_chats() -> None:
    spawned = str(uuid.uuid4())
    directus = _RecordingDirectus(rows=[{"id": spawned, "created_at": 1, "updated_at": 2}])
    creator = str(uuid.uuid4())
    items = _list(creator, directus)
    assert [item["chat_id"] for item in items] == [spawned]
    assert directus.calls[0]["filter[creator_chat_id][_eq]"] == creator
