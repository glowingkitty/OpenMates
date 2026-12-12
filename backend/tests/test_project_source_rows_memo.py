"""A warm Personal Project's source list is reused only while its rights epochs are unchanged."""
# contract-test-file: infrastructure

import asyncio
from types import SimpleNamespace

import pytest
from fakeredis.aioredis import FakeRedis
from redis.exceptions import RedisError

from backend.core.api.app.services import project_source_rows_memo as memo
from backend.core.api.app.services import project_warm_rights_epoch as epochs
from backend.core.api.app.services.directus.project_methods import ProjectMethods

USER = "owner-1"
PROJECT = "project-1"


class Cache:
    def __init__(self, redis):
        self._redis = redis

    @property
    async def client(self):
        return self._redis


class FailingCache:
    @property
    async def client(self):
        raise RedisError("down")


class Directus:
    def __init__(self):
        self.reads = 0
        self.rows = [{"source_id": "s1", "status": "active"}]
        self.project = SimpleNamespace(list_sources=self.list_sources)

    async def list_sources(self, project_id, user_id, team_id=None):
        self.reads += 1
        return [dict(row) for row in self.rows]


@pytest.fixture(autouse=True)
def _fresh_memo():
    memo.clear()
    yield
    memo.clear()


def _list(directus, cache, team_id=None):
    return memo.list_sources_for_turn(directus, cache, project_id=PROJECT, user_id=USER, team_id=team_id)


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
def test_unchanged_epochs_reuse_the_rows_and_a_source_change_reads_fresh():
    async def run():
        directus, cache = Directus(), Cache(FakeRedis())
        first = await _list(directus, cache)
        first[0]["status"] = "mutated by caller"
        assert await _list(directus, cache) == [{"source_id": "s1", "status": "active"}]
        assert directus.reads == 1

        directus.rows = [{"source_id": "s1", "status": "revoked"}]
        await epochs.bump_project_rights(cache, PROJECT)
        assert await _list(directus, cache) == [{"source_id": "s1", "status": "revoked"}]
        assert directus.reads == 2

    asyncio.run(run())


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
def test_an_owner_rights_change_reads_fresh():
    async def run():
        directus, cache = Directus(), Cache(FakeRedis())
        await _list(directus, cache)
        await epochs.bump_user_rights(cache, USER)
        await _list(directus, cache)
        assert directus.reads == 2

    asyncio.run(run())


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
def test_team_projects_and_unreadable_epochs_always_read_fresh():
    async def run():
        directus = Directus()
        cache = Cache(FakeRedis())
        await _list(directus, cache, team_id="team-1")
        await _list(directus, cache, team_id="team-1")
        assert directus.reads == 2

        failing = FailingCache()
        await _list(directus, failing)
        await _list(directus, failing)
        assert directus.reads == 4
        assert await _list(directus, cache) and directus.reads == 5

    asyncio.run(run())


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
def test_old_rows_are_read_fresh(monkeypatch):
    async def run():
        directus, cache = Directus(), Cache(FakeRedis())
        clock = [1000.0]
        monkeypatch.setattr(memo.time, "monotonic", lambda: clock[0])
        await _list(directus, cache)
        clock[0] += memo.MAX_AGE_SECONDS + 1
        await _list(directus, cache)
        assert directus.reads == 2

    asyncio.run(run())


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
def test_every_personal_source_list_write_bumps_the_project_epoch():
    for name in ("create_source", "delete_source", "update_source_capabilities", "complete_source_creation",
                 "update_project", "upsert_project_settings", "delete_project", "move_project_to_team"):
        method = getattr(ProjectMethods, name)
        assert getattr(method, "__wrapped__", None) is not None, name
        assert "bump_project_rights" in method.__code__.co_names, name
