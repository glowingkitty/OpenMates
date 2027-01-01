# contract-test-file: tooling
"""Earlier messages stored together with a chat never change the chat's time.

Copied chats and chats carried over at sign-up send their earlier messages with
the chat. The server queues each of them without a chat version or chat time.
These tests run the real job against a small in-memory chat row, in both orders
the queue can produce: after and before the chat's own record is written.
"""

import asyncio
import base64

import pytest

pytest.importorskip("celery")

from backend.core.api.app.services import cache as cache_service_module
from backend.core.api.app.tasks import persistence_tasks

CHAT_TIME = 1_700_000_500
FIRST_MESSAGE_TIME = 1_700_000_000
CIPHERTEXT = base64.b64encode(b"x" * 48).decode()


class MemoryDirectus:
    """Keeps one chat row and its messages, like the chats collection."""

    def __init__(self, row: dict | None) -> None:
        self.row = row
        self.messages: list[dict] = []
        self.chat = self

    async def ensure_auth_token(self) -> None:
        return None

    async def get_chat_metadata(self, chat_id: str) -> dict | None:
        return dict(self.row) if self.row else None

    async def create_chat_in_directus(self, payload: dict) -> tuple[dict, bool]:
        self.row = dict(payload)
        return self.row, False

    async def message_exists_by_client_message_id(self, message_id: str) -> bool:
        return any(message["id"] == message_id for message in self.messages)

    async def create_message_in_directus(self, message_data: dict) -> dict:
        self.messages.append(dict(message_data))
        return {"id": message_data["id"]}

    async def update_chat_fields_in_directus(self, *, chat_id: str, fields_to_update: dict) -> bool:
        self.row.update(fields_to_update)
        return True

    async def advance_user_message_version(
        self, chat_id, hashed_user_id, message_id, version, timestamp, hashed_team_id=None
    ) -> bool:
        self.row.update(
            messages_v=version, last_edited_overall_timestamp=timestamp, last_message_timestamp=timestamp
        )
        return True


class NoCache:
    async def append_sync_message_to_history(self, **_kwargs) -> None:
        return None

    async def close(self) -> None:
        return None


def store_messages(monkeypatch, directus: MemoryDirectus, messages: list[dict]) -> None:
    monkeypatch.setattr(persistence_tasks, "DirectusService", lambda: directus)
    monkeypatch.setattr(cache_service_module, "CacheService", NoCache)
    for message in messages:
        asyncio.run(
            persistence_tasks._async_persist_new_chat_message_task(
                chat_id="chat-1",
                hashed_user_id="owner-hash",
                encrypted_content=CIPHERTEXT,
                encrypted_chat_key="wrapped-key",
                task_id="test",
                user_id="owner",
                **message,
            )
        )


def earlier_messages() -> list[dict]:
    """As the chat record handler queues them: no chat version, no chat time."""
    return [
        {
            "message_id": f"message-{index}",
            "role": role,
            "created_at": FIRST_MESSAGE_TIME + index,
            "new_chat_messages_version": None,
            "new_last_edited_overall_timestamp": None,
        }
        for index, role in enumerate(["user", "assistant", "user", "assistant"])
    ]


def test_earlier_messages_keep_the_time_and_version_of_their_chat(monkeypatch) -> None:
    directus = MemoryDirectus({
        "id": "chat-1",
        "messages_v": 4,
        "last_edited_overall_timestamp": CHAT_TIME,
        "last_message_timestamp": CHAT_TIME,
    })

    store_messages(monkeypatch, directus, earlier_messages())

    assert len(directus.messages) == 4
    assert directus.row["messages_v"] == 4
    assert directus.row["last_edited_overall_timestamp"] == CHAT_TIME
    assert directus.row["last_message_timestamp"] == CHAT_TIME


def test_an_earlier_message_that_arrives_before_its_chat_does_not_date_it_today(monkeypatch) -> None:
    directus = MemoryDirectus(None)

    store_messages(monkeypatch, directus, earlier_messages())

    assert len(directus.messages) == 4
    assert directus.row["messages_v"] == 1
    assert directus.row["last_edited_overall_timestamp"] == FIRST_MESSAGE_TIME
    assert directus.row["last_message_timestamp"] == FIRST_MESSAGE_TIME


@pytest.mark.parametrize("role", ["user", "assistant"])
def test_a_new_message_still_moves_the_chat_to_its_time(monkeypatch, role: str) -> None:
    directus = MemoryDirectus({
        "id": "chat-1",
        "messages_v": 4,
        "last_edited_overall_timestamp": CHAT_TIME,
        "last_message_timestamp": CHAT_TIME,
    })
    later = CHAT_TIME + 60

    store_messages(monkeypatch, directus, [{
        "message_id": "message-new",
        "role": role,
        "created_at": later,
        "new_chat_messages_version": 5,
        "new_last_edited_overall_timestamp": later,
    }])

    assert directus.row["messages_v"] == 5
    assert directus.row["last_edited_overall_timestamp"] == later
    assert directus.row["last_message_timestamp"] == later
