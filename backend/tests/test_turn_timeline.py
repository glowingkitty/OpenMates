"""Turn latency timeline: owner-scoped, first mark wins, development runtimes only."""

import asyncio

import fakeredis.aioredis
import pytest

from backend.shared.python_utils import turn_timeline

TURN = "8b0c7a52-0f1e-4c55-9d6f-2a7b1c3d4e5f"


class _FakeCache:
    def __init__(self) -> None:
        self._client = fakeredis.aioredis.FakeRedis()

    @property
    async def client(self):
        return self._client


@pytest.fixture
def cache(monkeypatch):
    fake = _FakeCache()
    monkeypatch.setattr(turn_timeline, "_cache", fake)
    monkeypatch.setenv("SERVER_ENVIRONMENT", "development")
    return fake


# contract-test: supporting surface=rest_api assertions=projects.agentic.edit-latency-timeline
def test_owner_reads_first_marks_and_other_users_get_nothing(cache):
    async def run():
        turn_timeline.mark("model_request", 1000, turn_id=TURN, user_id="owner")
        await turn_timeline.flush()
        turn_timeline.mark("model_request", 2000, turn_id=TURN, user_id="owner")
        turn_timeline.mark("api_admitted", 900, turn_id=TURN, user_id="owner")
        await turn_timeline.flush()
        assert await turn_timeline.read(TURN, "owner") == {"model_request": 1000, "api_admitted": 900}
        assert await turn_timeline.read(TURN, "someone-else") is None
        assert await turn_timeline.read("6f1d2c3b-0000-4000-8000-000000000000", "owner") is None

    asyncio.run(run())


# contract-test: supporting surface=rest_api assertions=projects.agentic.edit-latency-timeline
def test_bound_task_marks_without_ids_and_binding_does_not_leak(cache):
    async def turn_task():
        turn_timeline.bind_turn(TURN, "owner")
        turn_timeline.mark("worker_claimed", 5)

    async def run():
        await asyncio.create_task(turn_task())
        turn_timeline.mark("unbound_mark", 7)
        await turn_timeline.flush()
        assert await turn_timeline.read(TURN, "owner") == {"worker_claimed": 5}
        assert turn_timeline.bound_turn_id() is None

    asyncio.run(run())


# contract-test: supporting surface=rest_api assertions=projects.agentic.edit-latency-timeline
def test_disabled_outside_development(cache, monkeypatch):
    monkeypatch.setenv("SERVER_ENVIRONMENT", "production")

    async def run():
        turn_timeline.mark("model_request", 1, turn_id=TURN, user_id="owner")
        await turn_timeline.flush()
        assert await turn_timeline.read(TURN, "owner") is None
        assert await cache._client.keys("*") == []

    asyncio.run(run())


# contract-test: supporting surface=rest_api assertions=projects.agentic.edit-latency-timeline
def test_invalid_mark_name_is_refused(cache):
    async def run():
        with pytest.raises(ValueError):
            turn_timeline.mark("Model Request!", turn_id=TURN, user_id="owner")

    asyncio.run(run())


# contract-test: supporting surface=rest_api assertions=projects.agentic.edit-latency-timeline
def test_message_id_alias_reads_the_turn_for_its_owner_only(cache):
    message = "5a4e3d2c-1b0a-4f9e-8d7c-6b5a4f3e2d1c"

    async def run():
        turn_timeline.mark("voice_stt_final_ready", 800, turn_id=message, user_id="owner")
        turn_timeline.mark("api_admitted", 900, turn_id=TURN, user_id="owner")
        turn_timeline.alias(message, TURN, "owner")
        turn_timeline.alias(TURN, TURN, "owner")
        await turn_timeline.flush()
        assert await turn_timeline.read(message, "owner") == {
            "voice_stt_final_ready": 800, "api_admitted": 900,
        }
        assert await turn_timeline.read(TURN, "owner") == {"api_admitted": 900}
        assert await turn_timeline.read(message, "someone-else") is None

    asyncio.run(run())


# contract-test: supporting surface=rest_api assertions=projects.agentic.edit-latency-timeline
def test_a_message_id_resolves_to_its_turn_for_its_owner_only(cache):
    message = "6b5f4e3d-2c1b-4a0f-9e8d-7c6b5a4f3e2d"

    async def run():
        turn_timeline.alias(message, TURN, "owner")
        await turn_timeline.flush()
        assert await turn_timeline.resolve_turn(message, "owner") == TURN
        assert await turn_timeline.resolve_turn(message, "someone-else") == message
        assert await turn_timeline.resolve_turn("unknown-message", "owner") == "unknown-message"

    asyncio.run(run())
