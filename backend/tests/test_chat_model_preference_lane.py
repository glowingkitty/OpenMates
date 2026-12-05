"""A model chosen just before sending never holds the socket's send preparation."""
# contract-test-file: infrastructure

import asyncio

import pytest

from backend.core.api.app.routes.handlers.websocket_handlers.chat_model_preference_lane import (
    PREFERENCE_FRAMES,
    ChatModelPreferenceLane,
)


def test_both_preference_frames_use_the_lane():
    assert PREFERENCE_FRAMES == {"get_chat_model_preference", "update_chat_model_preference"}


@pytest.mark.asyncio
async def test_a_running_save_does_not_hold_the_caller_and_frames_keep_their_order():
    release = asyncio.Event()
    order: list[str] = []

    async def handle(name: str, wait: bool = False):
        if wait:
            await release.wait()
        order.append(name)

    lane = ChatModelPreferenceLane()
    lane.submit(lambda: handle("update", wait=True))
    last = lane.submit(lambda: handle("get"))
    # The receive loop goes on at once: the privacy snapshot is handled now.
    order.append("snapshot_handled")
    await asyncio.sleep(0)
    assert order == ["snapshot_handled"]
    release.set()
    await asyncio.wait_for(last, timeout=1)
    assert order == ["snapshot_handled", "update", "get"]


@pytest.mark.asyncio
async def test_each_frame_keeps_the_payload_it_was_submitted_with():
    seen: list[str] = []
    release = asyncio.Event()

    async def handle(payload: dict):
        await release.wait()
        seen.append(payload["chat_id"])

    lane = ChatModelPreferenceLane()
    last = None
    for chat_id in ("first", "second"):
        payload = {"chat_id": chat_id}
        last = lane.submit(lambda payload=payload: handle(payload))
    release.set()
    await asyncio.wait_for(last, timeout=1)
    assert seen == ["first", "second"]


@pytest.mark.asyncio
async def test_a_failed_frame_does_not_stop_the_next_one():
    order: list[str] = []

    async def failing():
        raise RuntimeError("not handled")

    async def handle():
        order.append("next")

    lane = ChatModelPreferenceLane()
    lane.submit(failing)
    last = lane.submit(handle)
    await asyncio.wait_for(last, timeout=1)
    assert order == ["next"]
