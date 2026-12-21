# contract-test-file: infrastructure
"""Chat version writes on the send path use one Redis round trip each."""

import pytest

from backend.core.api.app.services.cache_chat_mixin import ChatCacheMixin


class Pipe:
    def __init__(self, client):
        self.client = client
        self.commands = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    def __getattr__(self, name):
        def queue(*args):
            self.commands.append((name, args))
            return self
        return queue

    async def execute(self):
        self.client.executions.append([name for name, _ in self.commands])
        return [5 if name == "hincrby" else 1 for name, _ in self.commands]


class Client:
    def __init__(self):
        self.executions = []

    def pipeline(self, transaction=True):
        assert transaction is False
        return Pipe(self)


class Cache(ChatCacheMixin):
    CHAT_IDS_VERSIONS_TTL = 600
    CHAT_VERSIONS_TTL = 600

    def __init__(self):
        self._client = Client()

    @property
    async def client(self):
        return self._client


@pytest.mark.asyncio
async def test_increment_is_one_ordered_pipeline():
    cache = Cache()
    assert await cache.increment_chat_component_version("u", "c", "messages_v") == 5
    assert cache._client.executions == [["hincrby", "hsetnx", "hsetnx", "expire"]]


@pytest.mark.asyncio
async def test_set_version_is_one_ordered_pipeline():
    cache = Cache()
    assert await cache.set_chat_version_component("u", "c", "messages_v", 3) is True
    assert cache._client.executions == [["eval", "hsetnx", "hsetnx", "expire"]]


@pytest.mark.asyncio
async def test_score_update_is_one_pipeline():
    cache = Cache()
    assert await cache.add_chat_to_ids_versions("u", "c", 10) is True
    assert cache._client.executions == [["zadd", "expire"]]
