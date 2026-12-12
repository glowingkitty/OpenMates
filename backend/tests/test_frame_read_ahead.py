"""A sent turn's context frames are not queued behind slower side frames on the same socket."""
# contract-test-file: infrastructure

import asyncio
from pathlib import Path

import pytest

from backend.core.api.app.routes.handlers.websocket_handlers.frame_read_ahead import FrameReadAhead


def _source(frames):
    queue = list(frames)

    async def receive():
        if not queue:
            await asyncio.Event().wait()
        item = queue.pop(0)
        if isinstance(item, BaseException):
            raise item
        return item

    return receive


async def _settle():
    for _ in range(5):
        await asyncio.sleep(0)


@pytest.mark.asyncio
async def test_a_context_frame_is_handled_before_side_frames_received_ahead_of_it():
    # Contract: the details frame of the admitted turn passes draft/metadata frames already waiting.
    reader = FrameReadAhead(_source([
        {"type": "delete_draft"}, {"type": "encrypted_chat_metadata"},
        {"type": "chat_turn_context_ready", "payload": {"phase": "details"}},
    ]))
    reader.start()
    await _settle()
    order = [(await reader.next())["type"] for _ in range(3)]
    await reader.close()
    assert order == ["chat_turn_context_ready", "delete_draft", "encrypted_chat_metadata"]


@pytest.mark.asyncio
async def test_a_context_frame_never_passes_a_turn_admission():
    # Contract: a context frame is never handled before the turn frame it could belong to.
    reader = FrameReadAhead(_source([
        {"type": "delete_draft"}, {"type": "chat_turn_admit"},
        {"type": "chat_turn_context_ready"},
    ]))
    reader.start()
    await _settle()
    order = [(await reader.next())["type"] for _ in range(3)]
    await reader.close()
    assert order == ["delete_draft", "chat_turn_admit", "chat_turn_context_ready"]


@pytest.mark.asyncio
async def test_other_frames_keep_their_order_and_a_disconnect_comes_after_them():
    # Contract: ordinary frames stay in order and a receive failure is raised only after the frames read before it.
    reader = FrameReadAhead(_source([{"type": "a"}, {"type": "b"}, ConnectionError("closed")]))
    assert (await reader.next())["type"] == "a"
    assert (await reader.next())["type"] == "b"
    with pytest.raises(ConnectionError):
        await reader.next()
    await reader.close()


@pytest.mark.asyncio
async def test_reading_ahead_stops_at_its_limit():
    # Contract: a client cannot make the server buffer frames without bound.
    received = 0

    async def receive():
        nonlocal received
        received += 1
        return {"type": "side"}

    reader = FrameReadAhead(receive, limit=3)
    reader.start()
    await _settle()
    assert received <= 4
    await reader.close()


def test_the_main_socket_loop_reads_through_the_read_ahead():
    # Contract: the main socket receives its frames through the read-ahead, so the reordering applies.
    source = (Path(__file__).resolve().parents[1] / "core/api/app/routes/websockets.py").read_text()
    assert "data = await frame_reader.next()" in source
    assert "await frame_reader.close()" in source
