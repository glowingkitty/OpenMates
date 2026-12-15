"""Post-processing metadata writes never hold a socket's send preparation."""
# contract-test-file: infrastructure

import asyncio

import pytest

from backend.core.api.app.routes.handlers.websocket_handlers.background_metadata_lane import (
    BackgroundMetadataLane,
)


async def _never_fails(_error):
    raise AssertionError("no failure expected")


@pytest.mark.asyncio
async def test_privacy_snapshot_passes_a_running_write_but_chat_mutations_wait():
    release = asyncio.Event()
    order: list[str] = []

    async def slow_write():
        await release.wait()
        order.append("metadata_written")

    lane = BackgroundMetadataLane(_never_fails)
    lane.submit(slow_write)

    await asyncio.wait_for(lane.before("personal_send_context_snapshot"), timeout=0.1)
    await asyncio.wait_for(lane.before("update_chat_model_preference"), timeout=0.1)
    order.append("snapshot_handled")

    mutation = asyncio.ensure_future(lane.before("encrypted_chat_metadata"))
    await asyncio.sleep(0)
    assert not mutation.done()
    release.set()
    await asyncio.wait_for(mutation, timeout=1)
    order.append("mutation_handled")
    assert order == ["snapshot_handled", "metadata_written", "mutation_handled"]


@pytest.mark.asyncio
async def test_writes_keep_the_order_the_client_sent():
    order: list[int] = []
    gate = asyncio.Event()

    async def write(index: int):
        if index == 0:
            await gate.wait()
        order.append(index)

    lane = BackgroundMetadataLane(_never_fails)
    for index in range(3):
        lane.submit(lambda index=index: write(index))
    gate.set()
    await lane.before("encrypted_chat_metadata")
    assert order == [0, 1, 2]


@pytest.mark.asyncio
async def test_failed_write_closes_the_socket_and_fails_the_next_chat_frame():
    closed: list[BaseException] = []

    async def on_failure(error):
        closed.append(error)

    async def failing_write():
        raise RuntimeError("not persisted")

    lane = BackgroundMetadataLane(on_failure)
    lane.submit(failing_write)
    with pytest.raises(RuntimeError, match="not persisted"):
        await lane.before("delete_draft")
    await asyncio.sleep(0)
    assert len(closed) == 1


@pytest.mark.asyncio
async def test_cache_warmups_pass_and_metadata_job_writes_join_the_lane():
    from backend.core.api.app.routes.handlers.websocket_handlers.background_metadata_lane import (
        FRAMES_THAT_MAY_PASS, LANE_FRAMES,
    )

    assert {"chat_metadata_warmup", "workflow_metadata_warmup",
            "native_client_lifecycle", "set_active_chat"} <= FRAMES_THAT_MAY_PASS
    assert not {"encrypted_chat_metadata", "delete_draft", "store_embed"} & FRAMES_THAT_MAY_PASS
    assert "metadata_job_persist" in LANE_FRAMES
    release = asyncio.Event()
    order: list[str] = []

    async def write(name: str):
        if name == "post_processing":
            await release.wait()
        order.append(name)

    lane = BackgroundMetadataLane(_never_fails)
    lane.submit(lambda: write("post_processing"))
    await asyncio.wait_for(lane.before("chat_metadata_warmup"), timeout=0.1)
    await asyncio.wait_for(lane.before("native_client_lifecycle"), timeout=0.1)
    await asyncio.wait_for(lane.before("set_active_chat"), timeout=0.1)
    await asyncio.wait_for(lane.before("metadata_job_persist"), timeout=0.1)
    lane.submit(lambda: write("metadata_job"))
    claim = asyncio.ensure_future(lane.before("metadata_job_claim"))
    await asyncio.sleep(0)
    assert not claim.done()
    release.set()
    await asyncio.wait_for(claim, timeout=1)
    assert order == ["post_processing", "metadata_job"]


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=chats.send.immediate-admission
async def test_turn_frames_pass_a_running_metadata_write():
    release = asyncio.Event()
    lane = BackgroundMetadataLane(_never_fails)

    async def slow_write():
        await release.wait()

    lane.submit(slow_write)
    for frame in ("chat_turn_admit", "chat_turn_context_ready", "chat_turn_context_failed", "ping"):
        await asyncio.wait_for(lane.before(frame), timeout=0.1)
    follow = asyncio.ensure_future(lane.before("delete_draft"))
    await asyncio.sleep(0)
    assert not follow.done()
    release.set()
    await asyncio.wait_for(follow, timeout=1)


@pytest.mark.asyncio
async def test_embed_key_writes_join_the_lane_and_the_next_turn_passes_them():
    from backend.core.api.app.routes.handlers.websocket_handlers.background_metadata_lane import (
        LANE_FRAMES, TURN_FRAMES,
    )

    assert "store_embed_keys" in LANE_FRAMES
    release = asyncio.Event()
    order: list[str] = []

    async def slow_keys():
        await release.wait()
        order.append("keys_written")

    lane = BackgroundMetadataLane(_never_fails)
    lane.submit(slow_keys)
    for frame in TURN_FRAMES:
        await asyncio.wait_for(lane.before(frame), timeout=0.1)
    order.append("turn_admitted")
    # An embed diff for the same embeds joins the lane behind the keys.
    await asyncio.wait_for(lane.before("store_embed_diff"), timeout=0.1)

    async def diff_write():
        order.append("diff_handled")

    lane.submit(diff_write)
    await asyncio.sleep(0)
    assert order == ["turn_admitted"]
    release.set()
    await asyncio.wait_for(lane.drain(), timeout=1)
    assert order == ["turn_admitted", "keys_written", "diff_handled"]


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=chats.send.immediate-admission
async def test_plain_embed_writes_are_passed_by_turn_frames_but_other_frames_wait():
    from backend.core.api.app.routes.handlers.websocket_handlers.background_metadata_lane import (
        LANE_FRAMES, TURN_FRAMES, carries_recovery_bundle,
    )

    assert {"store_embed", "store_embed_diff"} <= LANE_FRAMES
    assert not carries_recovery_bundle({"embed_id": "e1", "request_id": "r1"})
    release = asyncio.Event()
    order: list[str] = []

    async def slow_embed():
        await release.wait()
        order.append("embed_written")

    lane = BackgroundMetadataLane(_never_fails)
    lane.submit(slow_embed)
    for frame in TURN_FRAMES:
        await asyncio.wait_for(lane.before(frame), timeout=0.1)
    order.append("turn_admitted")
    other = asyncio.ensure_future(lane.before("commit_embed_revision"))
    await asyncio.sleep(0)
    assert not other.done()
    release.set()
    await asyncio.wait_for(other, timeout=1)
    assert order == ["turn_admitted", "embed_written"]


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=chats.send.immediate-admission
async def test_recovery_bundle_embed_is_not_passed_by_turn_frames():
    from backend.core.api.app.routes.handlers.websocket_handlers.background_metadata_lane import (
        carries_recovery_bundle,
    )

    for field in ("recovery_record_id", "recovery_key_wrappers", "recovery_message_id"):
        assert carries_recovery_bundle({"embed_id": "e1", field: "x"})
    release = asyncio.Event()
    order: list[str] = []

    async def slow_embed():
        await release.wait()
        order.append("embed_written")

    lane = BackgroundMetadataLane(_never_fails)
    lane.submit(slow_embed)
    # The receive loop drains the lane before handling a bundle inline.
    drain = asyncio.ensure_future(lane.drain())
    await asyncio.sleep(0)
    assert not drain.done()
    release.set()
    await asyncio.wait_for(drain, timeout=1)
    order.append("bundle_inline")
    assert order == ["embed_written", "bundle_inline"]
