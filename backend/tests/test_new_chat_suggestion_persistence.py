"""New chat suggestions are stored in one CMS request, and a failed batch is an error."""

from types import SimpleNamespace

import pytest

from backend.core.api.app.tasks import persistence_tasks


class FakeDirectus:
    def __init__(self, ok: bool = True):
        self.ok = ok
        self.batches: list[tuple[str, list[dict]]] = []

    async def ensure_auth_token(self):
        return "token"

    async def create_items(self, collection, payloads):
        self.batches.append((collection, payloads))
        return (True, payloads) if self.ok else (False, {"status_code": 403})

    async def create_item(self, *args, **kwargs):
        raise AssertionError("suggestions are not created one by one")

    async def get_items(self, collection, params):
        return []


@pytest.fixture
def fakes(monkeypatch):
    deleted = []

    async def delete(hashed_user_id):
        deleted.append(hashed_user_id)

    async def close():
        return None

    monkeypatch.setattr(persistence_tasks, "CacheService",
                        lambda: SimpleNamespace(delete_new_chat_suggestions=delete, close=close))
    return deleted


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_six_suggestions_are_one_request_and_the_cache_is_invalidated(monkeypatch, fakes):
    directus = FakeDirectus()
    monkeypatch.setattr(persistence_tasks, "DirectusService", lambda: directus)
    await persistence_tasks._async_persist_new_chat_suggestions("u-hash", "chat-1", [f"c{i}" for i in range(6)], "t")
    assert len(directus.batches) == 1
    collection, records = directus.batches[0]
    assert collection == "new_chat_suggestions" and [r["encrypted_suggestion"] for r in records] == [
        "c0", "c1", "c2", "c3", "c4", "c5"]
    assert {(r["hashed_user_id"], r["chat_id"]) for r in records} == {("u-hash", "chat-1")}
    assert fakes == ["u-hash"]


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_a_refused_batch_raises_and_keeps_the_cache(monkeypatch, fakes):
    monkeypatch.setattr(persistence_tasks, "DirectusService", lambda: FakeDirectus(ok=False))
    with pytest.raises(RuntimeError):
        await persistence_tasks._async_persist_new_chat_suggestions("u-hash", "chat-1", ["c0"], "t")
    assert fakes == []
