"""The typing event's chat key read starts early and still finds a key that arrives late."""
# contract-test-file: infrastructure

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from backend.apps.ai.tasks import typing_chat_key as module

CHAT_ID = "11111111-1111-4111-8111-111111111111"


def _cache(*items):
    return SimpleNamespace(get_chat_list_item_data=AsyncMock(side_effect=list(items)))


@pytest.mark.asyncio
async def test_a_cached_key_needs_no_directus_read(monkeypatch):
    directus = AsyncMock()
    monkeypatch.setattr(module, "DirectusService", lambda: SimpleNamespace(get_items=directus))
    cache = _cache(SimpleNamespace(encrypted_chat_key="wrapped"))
    task = module.begin_typing_chat_key(cache, "user", CHAT_ID, "task")
    assert await module.typing_chat_key(task, cache, "user", CHAT_ID, "task") == "wrapped"
    directus.assert_not_awaited()


@pytest.mark.asyncio
async def test_a_cache_miss_reads_directus(monkeypatch):
    directus = AsyncMock(return_value=[{"encrypted_chat_key": "from-directus"}])
    monkeypatch.setattr(module, "DirectusService", lambda: SimpleNamespace(get_items=directus))
    cache = _cache(None)
    task = module.begin_typing_chat_key(cache, "user", CHAT_ID, "task")
    assert await module.typing_chat_key(task, cache, "user", CHAT_ID, "task") == "from-directus"


@pytest.mark.asyncio
async def test_a_key_cached_after_the_early_read_is_still_sent(monkeypatch):
    monkeypatch.setattr(module, "DirectusService", lambda: SimpleNamespace(get_items=AsyncMock(return_value=[])))
    cache = _cache(None, SimpleNamespace(encrypted_chat_key="arrived-later"))
    task = module.begin_typing_chat_key(cache, "user", CHAT_ID, "task")
    assert await module.typing_chat_key(task, cache, "user", CHAT_ID, "task") == "arrived-later"


@pytest.mark.asyncio
async def test_an_unavailable_key_does_not_fail_the_turn(monkeypatch):
    import httpx

    monkeypatch.setattr(module, "DirectusService",
                        lambda: SimpleNamespace(get_items=AsyncMock(side_effect=httpx.ConnectError("down"))))
    cache = _cache(None)
    task = module.begin_typing_chat_key(cache, "user", CHAT_ID, "task")
    assert await module.typing_chat_key(task, cache, "user", CHAT_ID, "task") is None
