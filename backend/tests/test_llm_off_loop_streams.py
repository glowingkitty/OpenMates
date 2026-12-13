"""Synchronous provider streams are read off the event loop, in order, and closed when left early."""
# contract-test-file: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline

import asyncio
import time

import pytest

from backend.apps.ai.llm_providers.off_loop import events_off_loop


class _SlowStream:
    def __init__(self, events):
        self._events = list(events)
        self.closed = False

    def __iter__(self):
        for event in self._events:
            time.sleep(0.2)  # a network wait inside the SDK
            yield event

    def close(self):
        self.closed = True


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_other_tasks_run_while_a_stream_waits_and_events_keep_their_order():
    ticks = 0

    async def ticker():
        nonlocal ticks
        while True:
            await asyncio.sleep(0.02)
            ticks += 1

    beat = asyncio.create_task(ticker())
    stream = _SlowStream(["a", "b", "c"])
    received = [event async for event in events_off_loop(stream)]
    beat.cancel()
    assert received == ["a", "b", "c"]
    assert ticks >= 15  # the loop kept running during ~0.6 s of stream waits
    assert stream.closed


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_a_stream_left_early_is_closed():
    stream = _SlowStream(["a", "b", "c"])
    events = events_off_loop(stream)
    assert await anext(events) == "a"
    await events.aclose()
    assert stream.closed
