"""Messages of an Incognito chat reach only the connection that asks in it."""

import asyncio

import pytest
from starlette.websockets import WebSocket

from backend.core.api.app.routes import connection_manager
from backend.core.api.app.routes.connection_manager import ConnectionManager

PATHS = ["personal", "broadcast", "event"]


def socket(frames, name):
    async def receive():
        return {"type": "websocket.connect"}

    async def send(message):
        if message["type"] == "websocket.send":
            frames.append(name)

    return WebSocket({"type": "websocket"}, receive, send)


async def deliver(manager, path, chat_id):
    message = {"type": "probe", "payload": {"chat_id": chat_id}}
    if path == "personal":
        for device in list(manager.get_connections_for_user("owner")):
            await manager.send_personal_message(message, "owner", device)
    elif path == "broadcast":
        await manager.broadcast_to_user(message, "owner")
    else:
        await manager.broadcast_to_user_specific_event("owner", "probe", message["payload"])


async def connected(frames):
    manager = ConnectionManager()
    sockets = {}
    for name in ("asking", "other"):
        sockets[name] = socket(frames, name)
        await manager.connect(sockets[name], "owner", name)
    frames.clear()
    return manager, sockets


# contract-test: supporting surface=rest_api assertions=incognito-chats.answer.asking-connection
@pytest.mark.parametrize("path", PATHS)
def test_only_the_asking_connection_gets_an_incognito_answer(path):
    async def run():
        frames = []
        manager, _ = await connected(frames)
        manager.note_chat_sender("owner", "private", "asking", is_incognito=True)
        await deliver(manager, path, "private")
        assert frames == ["asking"]
        frames.clear()
        await deliver(manager, path, "ordinary")
        assert sorted(frames) == ["asking", "other"]

    asyncio.run(run())


# contract-test: supporting surface=rest_api assertions=incognito-chats.answer.asking-connection
@pytest.mark.parametrize("path", PATHS)
def test_an_answer_is_not_lost_when_the_asking_connection_is_gone(path):
    async def run():
        frames = []
        manager, sockets = await connected(frames)
        manager.note_chat_sender("owner", "private", "asking", is_incognito=True)
        await sockets["asking"].close()
        await deliver(manager, path, "private")
        assert frames == ["other"]

    asyncio.run(run())


# contract-test: supporting surface=rest_api assertions=incognito-chats.answer.asking-connection
def test_the_mark_follows_the_last_question_and_belongs_to_one_account():
    async def run():
        frames = []
        manager, _ = await connected(frames)
        manager.note_chat_sender("stranger", "private", "asking", is_incognito=True)
        await deliver(manager, "broadcast", "private")
        assert sorted(frames) == ["asking", "other"]
        frames.clear()
        manager.note_chat_sender("owner", "private", "asking", is_incognito=True)
        manager.note_chat_sender("owner", "private", "other", is_incognito=True)
        await deliver(manager, "broadcast", "private")
        assert frames == ["other"]
        frames.clear()
        manager.note_chat_sender("owner", "private", "other", is_incognito=False)
        await deliver(manager, "broadcast", "private")
        assert sorted(frames) == ["asking", "other"]

    asyncio.run(run())


# contract-test: supporting surface=rest_api assertions=incognito-chats.answer.asking-connection
def test_the_memory_of_incognito_chats_is_bounded(monkeypatch):
    monkeypatch.setattr(connection_manager, "MAX_INCOGNITO_CHATS", 2)
    manager = ConnectionManager()
    for chat_id in ("a", "b", "c"):
        manager.note_chat_sender("owner", chat_id, "asking", is_incognito=True)
    manager.note_chat_sender("owner", None, "asking", is_incognito=True)
    assert list(manager.incognito_connection_by_chat) == [("owner", "b"), ("owner", "c")]
