# contract-test-file: infrastructure
# backend/tests/test_phased_sync_handler.py
"""
Regression tests for Phase 1a chat metadata assembly.

Phase 1a combines Redis list-item cache data with Directus fallback metadata.
When Redis is partially warm, missing encrypted header fields must be filled
from Directus so the client has metadata to decrypt on cold boot.
"""

import asyncio
import sys
import types
from types import SimpleNamespace
from unittest.mock import AsyncMock


if "redis.asyncio" not in sys.modules:
    redis_module = types.ModuleType("redis")
    redis_asyncio_module = types.ModuleType("redis.asyncio")

    class FakeRedis:
        pass

    redis_asyncio_module.Redis = FakeRedis
    redis_module.asyncio = redis_asyncio_module
    redis_exceptions_module = types.ModuleType("redis.exceptions")
    redis_exceptions_module.RedisError = Exception
    redis_exceptions_module.ConnectionError = Exception
    redis_exceptions_module.TimeoutError = Exception
    redis_module.__path__ = []  # `from redis.exceptions import ...` needs a package.
    redis_module.exceptions = redis_exceptions_module
    sys.modules["redis"] = redis_module
    sys.modules["redis.asyncio"] = redis_asyncio_module
    sys.modules["redis.exceptions"] = redis_exceptions_module

import pytest

from backend.core.api.app.routes.handlers.websocket_handlers import phased_sync_handler
from backend.core.api.app.routes.handlers.websocket_handlers.phased_sync_handler import (
    _count_directus_filled_metadata_fields,
    _handle_phase1_sync,
    _handle_phase1b_sync,
    _is_parent_chat_details,
    _merge_partial_cache_chat_details,
    _phase2_metadata_is_current,
    _phase1_metadata_invariant_violations,
    handle_phased_sync_request,
)


@pytest.fixture
def anyio_backend():
    # The handler schedules asyncio tasks, as does its FastAPI/Uvicorn runtime.
    return "asyncio"


def _hash(value: str) -> str:
    import hashlib

    return hashlib.sha256(value.encode()).hexdigest()


# contract-test: supporting surface=gui.web assertions=teams.context.full-switch-local,teams.workspace.surface-parity,chats.persistence.client-encrypted
@pytest.mark.anyio
async def test_chat_key_wrapper_fetch_uses_team_scope_for_team_sync() -> None:
    calls = []

    class FakeChatKeyWrapper:
        async def get_sync_wrapper_window_for_chat(
            self,
            hashed_chat_id,
            *,
            hashed_user_id=None,
            hashed_team_id=None,
        ):
            calls.append({
                "hashed_chat_id": hashed_chat_id,
                "hashed_user_id": hashed_user_id,
                "hashed_team_id": hashed_team_id,
            })
            return {"wrappers": [{"id": "team-wrapper"}], "has_more_before": False,
                    "start_cursor": "team-wrapper", "oversized_wrapper_id": None}

    class FakeChat:
        async def get_chat_metadata(self, chat_id, *, admin_required=True):
            assert chat_id == "chat-1"
            assert admin_required is True
            return {"id": chat_id, "hashed_team_id": _hash("team-1"), "chat_visibility": "team"}

    directus = SimpleNamespace(chat=FakeChat(), chat_key_wrapper=FakeChatKeyWrapper())

    wrappers, windows = await phased_sync_handler._fetch_chat_key_wrappers_for_chats(
        directus,
        ["chat-1"],
        "user-1",
        team_id="team-1",
    )

    assert wrappers == [{"id": "team-wrapper"}]
    assert windows["chat-1"]["start_cursor"] == "team-wrapper"
    assert calls == [{
        "hashed_chat_id": _hash("chat-1"),
        "hashed_user_id": None,
        "hashed_team_id": _hash("team-1"),
    }]


@pytest.mark.anyio
async def test_phase2_uses_batched_draft_metadata_without_per_chat_lookup() -> None:
    calls = []

    async def load_draft(cache_service, directus_service, user_id, chat_id):
        calls.append(chat_id)
        raise AssertionError("batched draft metadata should not need per-chat lookup")

    wrappers = [
        {
            "chat_details": {"id": "chat-with-draft"},
            "user_encrypted_draft_content": "directus-cipher",
            "user_draft_version_db": 4,
        },
        {
            "chat_details": {
                "id": "chat-without-draft",
                "draft_v": 3,
                "encrypted_draft_md": "stale-cipher",
                "encrypted_draft_preview": "stale-preview",
            },
            "user_encrypted_draft_content": None,
            "user_draft_version_db": 0,
        },
    ]

    await phased_sync_handler._apply_phase2_authoritative_drafts(
        wrappers,
        cache_service=object(),
        directus_service=object(),
        user_id="user-1",
        draft_loader=load_draft,
    )

    assert calls == []
    assert wrappers[0]["chat_details"]["draft_v"] == 4
    assert wrappers[0]["chat_details"]["encrypted_draft_md"] == "directus-cipher"
    assert wrappers[0]["chat_details"]["encrypted_draft_preview"] is None
    assert wrappers[1]["chat_details"]["draft_v"] == 0
    assert wrappers[1]["chat_details"]["encrypted_draft_md"] is None
    assert wrappers[1]["chat_details"]["encrypted_draft_preview"] is None


@pytest.mark.anyio
async def test_phase2_overlays_cache_draft_candidates_without_directus_lookup() -> None:
    directus_calls = []

    async def load_draft(cache_service, directus_service, user_id, chat_id):
        directus_calls.append(chat_id)
        raise AssertionError("cache draft candidates should not fall back to Directus per chat")

    class FakeCache:
        def __init__(self):
            self.reads = []
            self.cached_drafts = {
                "cache-newer": ("cache-cipher", 5, "cache-preview"),
                "directus-newer": ("cache-old", 3, "cache-old-preview"),
                "tombstoned": (None, 6, None),
            }

        async def get_user_draft_from_cache(self, user_id, chat_id):
            self.reads.append(chat_id)
            return self.cached_drafts.get(chat_id)

        async def is_user_draft_tombstoned(self, user_id, chat_id):
            return chat_id == "tombstoned"

    wrappers = [
        {
            "chat_details": {"id": "cache-newer"},
            "user_encrypted_draft_content": "directus-cipher",
            "user_draft_version_db": 4,
        },
        {
            "chat_details": {"id": "directus-newer"},
            "user_encrypted_draft_content": "directus-current",
            "user_draft_version_db": 4,
        },
        {
            "chat_details": {"id": "tombstoned"},
            "user_encrypted_draft_content": "directus-stale",
            "user_draft_version_db": 4,
        },
        {
            "chat_details": {"id": "no-cache-key"},
            "user_encrypted_draft_content": "directus-only",
            "user_draft_version_db": 2,
        },
    ]
    cache = FakeCache()

    await phased_sync_handler._apply_phase2_authoritative_drafts(
        wrappers,
        cache_service=cache,
        directus_service=object(),
        user_id="user-1",
        draft_loader=load_draft,
        cache_draft_chat_ids={"cache-newer", "directus-newer", "tombstoned"},
    )

    by_id = {wrapper["chat_details"]["id"]: wrapper["chat_details"] for wrapper in wrappers}
    assert directus_calls == []
    assert set(cache.reads) == {"cache-newer", "directus-newer", "tombstoned"}
    assert by_id["cache-newer"]["draft_v"] == 5
    assert by_id["cache-newer"]["encrypted_draft_md"] == "cache-cipher"
    assert by_id["cache-newer"]["encrypted_draft_preview"] == "cache-preview"
    assert by_id["directus-newer"]["draft_v"] == 4
    assert by_id["directus-newer"]["encrypted_draft_md"] == "directus-current"
    assert by_id["tombstoned"]["draft_v"] == 0
    assert by_id["tombstoned"]["encrypted_draft_md"] is None
    assert by_id["no-cache-key"]["draft_v"] == 2
    assert by_id["no-cache-key"]["encrypted_draft_md"] == "directus-only"


@pytest.mark.anyio
async def test_phase2_draft_lookups_are_bounded_and_concurrent() -> None:
    active = 0
    max_active = 0

    async def load_draft(cache_service, directus_service, user_id, chat_id):
        nonlocal active, max_active
        active += 1
        max_active = max(max_active, active)
        await asyncio.sleep(0.01)
        active -= 1
        if chat_id == "chat-0":
            return None
        if chat_id == "chat-1":
            raise RuntimeError("draft unavailable")
        return f"cipher-{chat_id}", 1, None

    wrappers = [
        {
            "chat_details": {
                "id": f"chat-{index}",
                "draft_v": 9,
                "encrypted_draft_md": "stale-cipher",
                "encrypted_draft_preview": "stale-preview",
            }
        }
        for index in range(25)
    ]

    await phased_sync_handler._apply_phase2_authoritative_drafts(
        wrappers,
        cache_service=object(),
        directus_service=object(),
        user_id="user-1",
        draft_loader=load_draft,
    )

    assert max_active > 1
    assert max_active <= phased_sync_handler.PHASE2_DRAFT_LOOKUP_CONCURRENCY
    assert wrappers[0]["chat_details"]["draft_v"] == 0
    assert wrappers[0]["chat_details"]["encrypted_draft_md"] is None
    assert wrappers[1]["chat_details"]["draft_v"] == 9
    assert wrappers[1]["chat_details"]["encrypted_draft_md"] == "stale-cipher"
    assert all(wrapper["chat_details"]["draft_v"] == 1 for wrapper in wrappers[2:])


@pytest.mark.anyio
async def test_phase2_draft_only_discovery_is_bounded_and_concurrent() -> None:
    active = 0
    max_active = 0

    async def build_wrapper(cache_service, directus_service, user_id, chat_id):
        nonlocal active, max_active
        active += 1
        max_active = max(max_active, active)
        await asyncio.sleep(0.01)
        active -= 1
        return {"chat_details": {"id": chat_id}}

    chat_ids = [f"chat-{index}" for index in range(25)]
    wrappers = await phased_sync_handler._build_phase2_draft_only_wrappers(
        cache_service=object(),
        directus_service=object(),
        user_id="user-1",
        chat_ids=chat_ids,
        wrapper_builder=build_wrapper,
    )

    assert max_active > 1
    assert max_active <= phased_sync_handler.PHASE2_DRAFT_LOOKUP_CONCURRENCY
    assert [wrapper["chat_details"]["id"] for wrapper in wrappers] == chat_ids


@pytest.mark.anyio
async def test_phase2_draft_only_discovery_settles_batch_before_raising() -> None:
    active = 0
    completed = 0

    async def build_wrapper(cache_service, directus_service, user_id, chat_id):
        nonlocal active, completed
        if chat_id == "chat-0":
            raise RuntimeError("draft unavailable")
        active += 1
        await asyncio.sleep(0.01)
        active -= 1
        completed += 1
        return {"chat_details": {"id": chat_id}}

    with pytest.raises(RuntimeError, match="draft unavailable"):
        await phased_sync_handler._build_phase2_draft_only_wrappers(
            cache_service=object(),
            directus_service=object(),
            user_id="user-1",
            chat_ids=[f"chat-{index}" for index in range(10)],
            wrapper_builder=build_wrapper,
        )

    assert active == 0
    assert completed == 9


def test_phase1_partial_cache_metadata_is_filled_from_directus(doc_assert) -> None:
    doc_assert("phase1-partial-cache-metadata-fills-from-directus")
    cached_details = {
        "id": "chat-1",
        "encrypted_title": None,
        "encrypted_chat_key": "cached-key",
        "encrypted_icon": None,
        "encrypted_category": None,
        "messages_v": 0,
        "title_v": 0,
        "unread_count": 0,
    }
    directus_details = {
        "id": "chat-1",
        "encrypted_title": "directus-title",
        "encrypted_chat_key": "directus-key",
        "encrypted_icon": "directus-icon",
        "encrypted_category": "directus-category",
        "messages_v": 4,
        "title_v": 1,
        "unread_count": 2,
        "parent_id": "parent-chat-1",
        "is_sub_chat": True,
        "budget_limit": 500,
        "budget_spent": 125,
    }

    merged = _merge_partial_cache_chat_details(
        cached_details,
        directus_details,
        prefer_directus_versions=True,
    )

    assert merged["encrypted_title"] == "directus-title"
    assert merged["encrypted_icon"] == "directus-icon"
    assert merged["encrypted_category"] == "directus-category"
    assert merged["messages_v"] == 4
    assert merged["title_v"] == 1
    assert merged["unread_count"] == 0
    assert merged["encrypted_chat_key"] == "cached-key"
    assert merged["parent_id"] == "parent-chat-1"
    assert merged["is_sub_chat"] is True
    assert merged["budget_limit"] == 500
    assert merged["budget_spent"] == 125

    assert _count_directus_filled_metadata_fields(cached_details, directus_details) == 3
    assert _phase1_metadata_invariant_violations(merged) == []


@pytest.mark.anyio
async def test_sync_status_recovers_missing_primed_flag_when_chat_index_matches_directus(monkeypatch) -> None:
    rewarm_calls = []

    async def fake_rewarm(cache_service, user_id):
        rewarm_calls.append((cache_service, user_id))

    monkeypatch.setattr(
        phased_sync_handler,
        "_trigger_cache_rewarming_if_needed",
        fake_rewarm,
    )

    class FakeCache:
        def __init__(self):
            self.primed_users = []
            self.deleted_keys = []

        async def is_user_cache_primed(self, user_id):
            return False

        async def get_chat_ids_versions(self, user_id, with_scores=False):
            return ["chat-1", "chat-2"]

        async def set_user_cache_primed_flag(self, user_id):
            self.primed_users.append(user_id)

        async def delete(self, key):
            self.deleted_keys.append(key)
            return True

    class FakeDirectusChat:
        async def get_user_chat_count(self, user_id):
            return 2

    class FakeDirectus:
        def __init__(self):
            self.chat = FakeDirectusChat()

    manager = SimpleNamespace(sent=[])

    async def send_personal_message(message, user_id, device_fingerprint_hash):
        manager.sent.append(message)

    manager.send_personal_message = send_personal_message
    cache = FakeCache()

    await phased_sync_handler.handle_sync_status_request(
        websocket=None,
        manager=manager,
        cache_service=cache,
        directus_service=FakeDirectus(),
        encryption_service=SimpleNamespace(),
        user_id="user-1",
        device_fingerprint_hash="device-1",
        payload={},
    )

    assert rewarm_calls == []
    assert cache.primed_users == ["user-1"]
    assert cache.deleted_keys == ["cache_warming_in_progress:user-1"]
    assert manager.sent == [
        {
            "type": "sync_status_response",
            "payload": {
                "is_primed": True,
                "chat_count": 2,
                "timestamp": manager.sent[0]["payload"]["timestamp"],
            },
        }
    ]


@pytest.mark.parametrize(
    ("cached_chat_count", "db_chat_count", "expected"),
    [
        (0, 0, True),
        (100, 99, True),
        (100, 100, True),
        (99, 2368, False),
        (100, 2368, True),
    ],
)
def test_cache_index_covers_startup_window_boundaries(cached_chat_count, db_chat_count, expected) -> None:
    assert phased_sync_handler._cache_index_covers_startup_window(
        cached_chat_count,
        db_chat_count,
    ) is expected


@pytest.mark.anyio
async def test_sync_status_recovers_when_bounded_startup_cache_covers_large_account(monkeypatch) -> None:
    rewarm_calls = []

    async def fake_rewarm(cache_service, user_id):
        rewarm_calls.append((cache_service, user_id))

    monkeypatch.setattr(
        phased_sync_handler,
        "_trigger_cache_rewarming_if_needed",
        fake_rewarm,
    )

    class FakeCache:
        def __init__(self):
            self.primed_users = []
            self.deleted_keys = []

        async def is_user_cache_primed(self, user_id):
            return False

        async def get_chat_ids_versions(self, user_id, with_scores=False):
            return [f"chat-{index}" for index in range(100)]

        async def set_user_cache_primed_flag(self, user_id):
            self.primed_users.append(user_id)

        async def delete(self, key):
            self.deleted_keys.append(key)
            return True

    class FakeDirectusChat:
        async def get_user_chat_count(self, user_id):
            return 2368

    class FakeDirectus:
        def __init__(self):
            self.chat = FakeDirectusChat()

    manager = SimpleNamespace(sent=[])

    async def send_personal_message(message, user_id, device_fingerprint_hash):
        manager.sent.append(message)

    manager.send_personal_message = send_personal_message
    cache = FakeCache()

    await phased_sync_handler.handle_sync_status_request(
        websocket=None,
        manager=manager,
        cache_service=cache,
        directus_service=FakeDirectus(),
        encryption_service=SimpleNamespace(),
        user_id="user-1",
        device_fingerprint_hash="device-1",
        payload={},
    )

    assert rewarm_calls == []
    assert cache.primed_users == ["user-1"]
    assert cache.deleted_keys == ["cache_warming_in_progress:user-1"]
    assert manager.sent[0]["payload"]["is_primed"] is True
    assert manager.sent[0]["payload"]["chat_count"] == 2368


@pytest.mark.anyio
async def test_sync_status_rewarms_when_large_account_startup_cache_is_incomplete(monkeypatch) -> None:
    rewarm_calls = []

    async def fake_rewarm(cache_service, user_id):
        rewarm_calls.append((cache_service, user_id))

    monkeypatch.setattr(
        phased_sync_handler,
        "_trigger_cache_rewarming_if_needed",
        fake_rewarm,
    )

    class FakeCache:
        async def is_user_cache_primed(self, user_id):
            return False

        async def get_chat_ids_versions(self, user_id, with_scores=False):
            return [f"chat-{index}" for index in range(99)]

    class FakeDirectusChat:
        async def get_user_chat_count(self, user_id):
            return 2368

    class FakeDirectus:
        def __init__(self):
            self.chat = FakeDirectusChat()

    manager = SimpleNamespace(sent=[])

    async def send_personal_message(message, user_id, device_fingerprint_hash):
        manager.sent.append(message)

    manager.send_personal_message = send_personal_message
    cache = FakeCache()

    await phased_sync_handler.handle_sync_status_request(
        websocket=None,
        manager=manager,
        cache_service=cache,
        directus_service=FakeDirectus(),
        encryption_service=SimpleNamespace(),
        user_id="user-1",
        device_fingerprint_hash="device-1",
        payload={},
    )

    assert rewarm_calls == [(cache, "user-1")]
    assert manager.sent[0]["payload"]["is_primed"] is False
    assert manager.sent[0]["payload"]["chat_count"] == 2368


def test_phase1_partial_cache_keeps_cached_message_version_when_present() -> None:
    cached_details = {
        "id": "chat-1",
        "encrypted_title": None,
        "encrypted_chat_key": "cached-key",
        "messages_v": 4,
        "title_v": 1,
    }
    directus_details = {
        "id": "chat-1",
        "encrypted_title": "directus-title",
        "encrypted_chat_key": "directus-key",
        "messages_v": 5,
        "title_v": 2,
    }

    merged = _merge_partial_cache_chat_details(cached_details, directus_details)

    assert merged["encrypted_title"] == "directus-title"
    assert merged["encrypted_chat_key"] == "cached-key"
    assert merged["messages_v"] == 4
    assert merged["title_v"] == 2


def test_phase1_merge_prefers_newer_directus_metadata_fields() -> None:
    cached_details = {
        "id": "chat-1",
        "encrypted_title": "stale-title",
        "encrypted_chat_key": "cached-key",
        "encrypted_icon": "stale-icon",
        "encrypted_category": "stale-category",
        "encrypted_chat_summary": "stale-summary",
        "messages_v": 10,
        "title_v": 5,
        "metadata_v": 7,
        "unread_count": 3,
    }
    directus_details = {
        "id": "chat-1",
        "encrypted_title": "fresh-title",
        "encrypted_chat_key": "directus-key",
        "encrypted_icon": "fresh-icon",
        "encrypted_category": "fresh-category",
        "encrypted_chat_summary": "fresh-summary",
        "messages_v": 9,
        "title_v": 5,
        "metadata_v": 8,
        "unread_count": 0,
    }

    merged = _merge_partial_cache_chat_details(cached_details, directus_details)

    assert merged["encrypted_title"] == "fresh-title"
    assert merged["encrypted_icon"] == "fresh-icon"
    assert merged["encrypted_category"] == "fresh-category"
    assert merged["encrypted_chat_summary"] == "fresh-summary"
    assert merged["encrypted_chat_key"] == "cached-key"
    assert merged["messages_v"] == 10
    assert merged["unread_count"] == 3
    assert merged["metadata_v"] == 8


def test_phase1_merge_preserves_cached_metadata_on_equal_version() -> None:
    cached_details = {
        "id": "chat-1",
        "encrypted_title": "cached-current-title",
        "encrypted_chat_key": "cached-key",
        "encrypted_icon": "cached-icon",
        "encrypted_category": "cached-category",
        "encrypted_chat_summary": "manual-summary-from-live-sync",
        "messages_v": 10,
        "title_v": 5,
        "metadata_v": 7,
        "updated_at": 200,
        "last_edited_overall_timestamp": 200,
    }
    directus_details = {
        "id": "chat-1",
        "encrypted_title": "directus-title-same-version",
        "encrypted_chat_key": "directus-key",
        "encrypted_icon": "directus-icon-same-version",
        "encrypted_category": "directus-category-same-version",
        "encrypted_chat_summary": "stale-generated-summary",
        "messages_v": 9,
        "title_v": 5,
        "metadata_v": 7,
        "updated_at": 100,
        "last_edited_overall_timestamp": 100,
    }

    merged = _merge_partial_cache_chat_details(cached_details, directus_details)

    assert merged["encrypted_title"] == "cached-current-title"
    assert merged["encrypted_icon"] == "cached-icon"
    assert merged["encrypted_category"] == "cached-category"
    assert merged["encrypted_chat_summary"] == "manual-summary-from-live-sync"
    assert merged["encrypted_chat_key"] == "cached-key"
    assert merged["messages_v"] == 10
    assert merged["metadata_v"] == 7
    assert merged["updated_at"] == 200


def test_phase1_merge_rejects_older_directus_metadata_fields() -> None:
    cached_details = {
        "id": "chat-1",
        "encrypted_title": "cached-current-title",
        "encrypted_chat_key": "cached-key",
        "encrypted_chat_summary": "cached-current-summary",
        "messages_v": 10,
        "title_v": 5,
        "metadata_v": 8,
    }
    directus_details = {
        "id": "chat-1",
        "encrypted_title": "directus-old-title",
        "encrypted_chat_summary": "directus-old-summary",
        "messages_v": 9,
        "title_v": 5,
        "metadata_v": 7,
    }

    merged = _merge_partial_cache_chat_details(cached_details, directus_details)

    assert merged["encrypted_title"] == "cached-current-title"
    assert merged["encrypted_chat_summary"] == "cached-current-summary"
    assert merged["messages_v"] == 10
    assert merged["metadata_v"] == 8


def test_phase2_metadata_current_handles_missing_cached_message_version() -> None:
    assert _phase2_metadata_is_current(
        {"messages_v": 3, "title_v": 1, "metadata_v": 1, "draft_v": 0},
        SimpleNamespace(messages_v=None, title_v=1, metadata_v=1),
        {"messages_v": 3, "draft_v": 0},
    ) is True


@pytest.mark.parametrize("cached_messages,stored_messages,client_messages,expected", [
    (3, None, 3, True),
    (3, None, 2, False),
    (None, 3, 3, True),
    (None, 3, 2, False),
    (None, None, 0, True),
])
# contract-test: supporting surface=gui.web assertions=sync.startup.bounded-phases,sync.phase2.metadata-only
def test_phase2_metadata_handles_nullable_message_counters(cached_messages, stored_messages, client_messages, expected) -> None:
    assert _phase2_metadata_is_current(
        {"messages_v": client_messages, "title_v": 1, "metadata_v": 1, "draft_v": 0},
        SimpleNamespace(messages_v=cached_messages, title_v=1, metadata_v=1),
        {"messages_v": stored_messages, "draft_v": None},
    ) is expected


# contract-test: supporting surface=gui.web assertions=sync.phase2.metadata-only,sync.phase2.drafts.authoritative-encrypted
def test_phase2_nullable_metadata_preserves_newer_server_versions() -> None:
    assert _phase2_metadata_is_current(
        {"messages_v": None, "title_v": None, "metadata_v": None, "draft_v": None},
        SimpleNamespace(messages_v=None, title_v=None, metadata_v=None),
        {"messages_v": None, "draft_v": None},
    )
    assert not _phase2_metadata_is_current(
        {"messages_v": 3, "title_v": 1, "metadata_v": None, "draft_v": 0},
        SimpleNamespace(messages_v=3, title_v=1, metadata_v=2),
        {"messages_v": None, "draft_v": None},
    )


def test_phase1_metadata_invariant_reports_missing_titled_header() -> None:
    violations = _phase1_metadata_invariant_violations(
        {
            "id": "chat-1",
            "encrypted_title": None,
            "encrypted_chat_key": "key",
            "encrypted_icon": "icon",
            "encrypted_category": "category",
            "title_v": 1,
        }
    )

    assert violations == ["encrypted_title"]


def test_parent_chat_detection_excludes_sub_chats() -> None:
    assert _is_parent_chat_details({"id": "parent", "parent_id": None, "is_sub_chat": False}) is True
    assert _is_parent_chat_details({"id": "child", "parent_id": "parent", "is_sub_chat": True}) is False
    assert _is_parent_chat_details({"id": "child", "parent_id": "parent", "is_sub_chat": False}) is False
    assert _is_parent_chat_details({"id": "child", "parent_id": None, "is_sub_chat": True}) is False


@pytest.mark.anyio
async def test_phase_all_runs_phase1b_and_phase2_concurrently(monkeypatch, doc_assert) -> None:
    doc_assert("phase-all-does-not-run-background-content-sync")
    calls = []
    phase1b_started = asyncio.Event()
    phase2_started = asyncio.Event()

    async def fake_phase1(*args, **kwargs):
        calls.append("phase1")
        assert args[-1] == 7
        return ["parent-1"]

    async def fake_phase1b(*args, **kwargs):
        assert kwargs["context_epoch"] == 7
        calls.append("phase1b_start")
        phase1b_started.set()
        await phase2_started.wait()
        calls.append("phase1b_finish")

    async def fake_phase2(*args, **kwargs):
        assert args[-1] == 7
        await phase1b_started.wait()
        calls.append("phase2_start")
        phase2_started.set()
        calls.append("phase2_finish")

    async def fake_phase3(*args, **kwargs):
        calls.append("phase3")

    async def fake_app_settings(*args, **kwargs):
        calls.append("app_settings")

    monkeypatch.setattr(phased_sync_handler, "_handle_phase1_sync", fake_phase1)
    monkeypatch.setattr(phased_sync_handler, "_handle_phase1b_sync", fake_phase1b)
    monkeypatch.setattr(phased_sync_handler, "_handle_phase2_sync", fake_phase2)
    monkeypatch.setattr(phased_sync_handler, "_handle_phase3_sync", fake_phase3)
    monkeypatch.setattr(phased_sync_handler, "_handle_app_settings_memories_sync", fake_app_settings)

    manager = SimpleNamespace(sent=[])

    originating_socket = SimpleNamespace()

    async def send_bound_personal_message(message, user_id, device_fingerprint_hash, *, expected_websocket=None):
        assert expected_websocket is originating_socket
        manager.sent.append(message)

    manager.send_personal_message = send_bound_personal_message

    await asyncio.wait_for(
        handle_phased_sync_request(
            websocket=originating_socket,
            manager=manager,
            cache_service=SimpleNamespace(),
            directus_service=SimpleNamespace(),
            encryption_service=SimpleNamespace(),
            user_id="user-1",
            device_fingerprint_hash="device-1",
            payload={"phase": "all", "context_epoch": 7},
        ),
        timeout=1,
    )

    assert calls.index("phase2_start") < calls.index("phase1b_finish")
    assert calls.index("app_settings") > calls.index("phase1b_finish")
    assert calls.index("app_settings") > calls.index("phase2_finish")
    assert "phase3" not in calls
    assert all(message["type"] != "background_message_sync" for message in manager.sent)
    assert manager.sent[-1]["payload"]["context_epoch"] == 7


@pytest.mark.anyio
# contract-test: supporting surface=gui.web assertions=sync.startup.bounded-phases
@pytest.mark.parametrize("team_id", [None, "team-1"])
async def test_opened_startup_sends_only_resume_metadata_then_modified_inventory(monkeypatch, team_id):
    recent = [
        {"id": "opened-first", "messages_v": 8},
        {"id": "opened-second", "messages_v": 0},
        {"id": "opened-no-version"},
        {"id": "opened-invalid-version", "messages_v": True},
    ]
    feed = SimpleNamespace(startup_opened=AsyncMock(return_value=recent))
    originating_socket = SimpleNamespace(
        query_params={"client_capabilities": "chat_startup_opened_v1"},
        app=SimpleNamespace(state=SimpleNamespace(chat_sync_feed=feed)),
    )
    manager = SimpleNamespace(send_personal_message=AsyncMock())
    legacy = AsyncMock()
    legacy_metadata = AsyncMock(return_value=["legacy-team-parent"])
    modified = AsyncMock()
    monkeypatch.setattr(phased_sync_handler, "_handle_phase1_sync", legacy_metadata)
    monkeypatch.setattr(phased_sync_handler, "_handle_phase1b_sync", legacy)
    monkeypatch.setattr(phased_sync_handler, "_handle_phase2_sync", modified)
    async def suggestions_after_priority(*_args):
        assert manager.send_personal_message.await_count == 1
        assert manager.send_personal_message.await_args.args[0]["type"] == "chat_startup_opened_ready"
        return []

    monkeypatch.setattr(phased_sync_handler, "_fetch_new_chat_suggestions", suggestions_after_priority)
    monkeypatch.setattr(phased_sync_handler, "_fetch_daily_inspirations", AsyncMock(return_value=[]))
    monkeypatch.setattr(phased_sync_handler, "_handle_app_settings_memories_sync", AsyncMock())

    await handle_phased_sync_request(
        websocket=originating_socket, manager=manager, cache_service=SimpleNamespace(),
        directus_service=SimpleNamespace(team=SimpleNamespace(require_team_role=AsyncMock())),
        encryption_service=SimpleNamespace(), user_id="user-1", device_fingerprint_hash="device-1",
        payload={"phase": "all", "context_epoch": 7, "team_id": team_id},
    )

    frames = [call.args[0] for call in manager.send_personal_message.await_args_list]
    modified.assert_awaited_once()
    if team_id:
        legacy_metadata.assert_awaited_once()
        legacy.assert_awaited_once()
        feed.startup_opened.assert_not_awaited()
        assert "startup_feed" not in modified.await_args.kwargs
        assert [frame["type"] for frame in frames] == ["phased_sync_complete"]
        return
    assert [frame["type"] for frame in frames] == [
        "chat_startup_opened_ready", "phase_1_last_chat_ready", "phased_sync_complete",
    ]
    priority, shell = (frame["payload"] for frame in frames[:2])
    assert priority["chat_id"] == shell["chat_id"] == "opened-first"
    assert priority["offline_chat_ids"] == [row["id"] for row in recent]
    assert priority["messages_versions"] == {"opened-first": 8, "opened-second": 0}
    feed.startup_opened.assert_awaited_once_with("user-1", None)
    assert "offline_chat_ids" not in shell and "messages_versions" not in shell
    assert shell["messages"] is None and shell["recent_chat_metadata"] == []
    legacy_metadata.assert_not_awaited()
    assert modified.await_args.kwargs["startup_feed"] is feed
    legacy.assert_not_awaited()


@pytest.mark.anyio
async def test_phase1b_refetches_directus_when_sync_cache_is_partial(monkeypatch, doc_assert) -> None:
    doc_assert("phase1b-partial-sync-cache-refetches-directus")

    class FakeCache:
        async def get_chat_versions(self, user_id, chat_id):
            return SimpleNamespace(messages_v=3)

        async def get_sync_messages_history(self, user_id, chat_id):
            return ["cached-user-message"]

        async def get_sync_embeds_for_chat(self, chat_id):
            return []

    class FakeDirectusChat:
        async def get_chats_metadata_batch(self, chat_ids, admin_required=False):
            assert chat_ids == ["chat-1"]
            assert admin_required is True
            return {"chat-1": {"id": "chat-1", "hashed_user_id": _hash("user-1"), "hashed_team_id": None}}

        async def get_chat_metadata(self, chat_id, *, admin_required=True):
            raise AssertionError("Phase 1b must reuse the entry fence metadata")

        async def get_message_count_for_chat(self, chat_id):
            return 2

        async def get_message_window_for_chat(self, **kwargs):
            return {
                "messages": ["directus-user-message", "directus-assistant-message"],
                "has_more_before": False,
                "start_cursor": {"created_at": 1, "message_id": "msg-1"},
            }

    class FakeDirectusEmbed:
        async def get_embed_window_by_hashed_chat_id(self, hashed_chat_id):
            return {"embeds": [], "has_more_before": False, "start_cursor": None, "oversized_embed_id": None}

        async def get_sync_embed_key_window_for_page(self, hashed_chat_id, hashed_user_id, hashed_embed_ids):
            return {"embed_keys": [], "has_more_after": False, "end_cursor": None,
                    "oversized_key_id": None, "payload_bytes": 0}

    class FakeDirectus:
        def __init__(self):
            self.chat = FakeDirectusChat()
            self.embed = FakeDirectusEmbed()

    async def fake_checkpoint(*args, **kwargs):
        return None

    async def fake_code_outputs(*args, **kwargs):
        return [], {}

    async def fake_key_wrappers(*args, **kwargs):
        return [], {}

    monkeypatch.setattr(phased_sync_handler, "get_latest_chat_compression_checkpoint", fake_checkpoint)
    monkeypatch.setattr(phased_sync_handler, "load_sync_sidecars_for_chats", fake_code_outputs)
    monkeypatch.setattr(phased_sync_handler, "_fetch_chat_key_wrappers_for_chats", fake_key_wrappers)

    manager = SimpleNamespace(sent=[])

    async def send_personal_message(message, user_id, device_fingerprint_hash):
        manager.sent.append(message)

    manager.send_personal_message = send_personal_message

    await _handle_phase1b_sync(
        manager=manager,
        cache_service=FakeCache(),
        directus_service=FakeDirectus(),
        user_id="user-1",
        device_fingerprint_hash="device-1",
        phase1_chat_ids=["chat-1"],
        client_chat_versions={"chat-1": {"messages_v": 0}},
        sent_embed_ids=set(),
    )

    payload_chat = manager.sent[0]["payload"]["chats"][0]
    assert payload_chat["messages"] == ["directus-user-message", "directus-assistant-message"]
    assert payload_chat["server_message_count"] == 2
    assert payload_chat["message_window"]["has_more_before"] is False


@pytest.mark.anyio
async def test_phase1_full_content_ids_are_limited_to_recent_parent_chats(monkeypatch, doc_assert) -> None:
    doc_assert("phase1-full-content-limited-to-recent-parent-chats")
    parent_ids = [f"parent-{idx}" for idx in range(60)]
    recent_ids = ["last-sub"]
    for idx, parent_id in enumerate(parent_ids):
        recent_ids.append(parent_id)
        recent_ids.append(f"sub-{idx}")

    metadata = {
        "last-sub": {
            "id": "last-sub",
            "encrypted_title": "title-last-sub",
            "encrypted_chat_key": "key-last-sub",
            "encrypted_icon": "icon-last-sub",
            "encrypted_category": "category-last-sub",
            "messages_v": 1,
            "title_v": 1,
            "parent_id": "parent-old",
            "is_sub_chat": True,
        }
    }
    for idx, parent_id in enumerate(parent_ids):
        metadata[parent_id] = {
            "id": parent_id,
            "encrypted_title": f"title-{parent_id}",
            "encrypted_chat_key": f"key-{parent_id}",
            "encrypted_icon": f"icon-{parent_id}",
            "encrypted_category": f"category-{parent_id}",
            "messages_v": idx + 1,
            "title_v": 1,
            "parent_id": None,
            "is_sub_chat": False,
        }
        metadata[f"sub-{idx}"] = {
            "id": f"sub-{idx}",
            "encrypted_title": f"title-sub-{idx}",
            "encrypted_chat_key": f"key-sub-{idx}",
            "encrypted_icon": f"icon-sub-{idx}",
            "encrypted_category": f"category-sub-{idx}",
            "messages_v": idx + 1,
            "title_v": 1,
            "parent_id": parent_id,
            "is_sub_chat": True,
        }
        metadata[f"preview-{idx}"] = {
            "id": f"preview-{idx}",
            "encrypted_title": f"title-preview-{idx}",
            "encrypted_chat_key": f"key-preview-{idx}",
            "encrypted_icon": f"icon-preview-{idx}",
            "encrypted_category": f"category-preview-{idx}",
            "messages_v": 1,
            "title_v": 1,
            "parent_id": parent_id,
            "is_sub_chat": True,
        }

    metadata[parent_ids[0]]["pinned"] = True
    for chat_metadata in metadata.values():
        chat_metadata["hashed_user_id"] = _hash("user-1")
        chat_metadata["hashed_team_id"] = None

    class FakeCache:
        async def get_new_chat_suggestions(self, hashed_user_id):
            return []

        async def get_daily_inspirations_sync(self, hashed_user_id):
            return []

        async def get_chat_ids_versions(self, user_id, start=0, end=99, with_scores=False):
            return recent_ids[start : end + 1]

        async def get_user_by_id(self, user_id):
            return {"last_opened": "chats/last-sub"}

        async def get_batch_chat_list_item_data(self, user_id, chat_ids):
            return {}

        async def get_batch_chat_versions(self, user_id, chat_ids):
            return {}

    class FakeDirectusChat:
        async def get_new_chat_suggestions_for_user(self, hashed_user_id, limit=30):
            return []

        async def get_user_chats_metadata(self, user_id, limit=100, sort=None, admin_required=True, team_id=None):
            assert user_id == "user-1"
            assert limit == 100
            assert sort == "-pinned,-last_edited_overall_timestamp"
            assert admin_required is True and team_id is None
            return [metadata[chat_id] for chat_id in recent_ids[:limit] if chat_id in metadata]

        async def get_chats_metadata_batch(self, chat_ids, admin_required=False):
            return {chat_id: metadata[chat_id] for chat_id in chat_ids if chat_id in metadata}

        async def get_chat_metadata(self, chat_id, *, admin_required=True):
            assert admin_required is True
            return metadata.get(chat_id)

    class FakeDirectus:
        def __init__(self):
            self.chat = FakeDirectusChat()

        async def get_items(self, collection, params, admin_required=True):
            assert params["limit"] == 50
            assert params["filter[hashed_user_id][_eq]"] == _hash("user-1")
            parent_filter = params["filter[parent_id][_in]"].split(",")
            assert parent_filter == parent_ids[:20]
            return [
                {"id": f"preview-{idx}", "parent_id": parent_id, "is_sub_chat": True}
                for idx, parent_id in enumerate(parent_filter)
            ]

    manager = SimpleNamespace(sent=[])

    async def send_personal_message(message, user_id, device_fingerprint_hash):
        manager.sent.append(message)

    manager.send_personal_message = send_personal_message

    content_ids = await _handle_phase1_sync(
        manager=manager,
        cache_service=FakeCache(),
        directus_service=FakeDirectus(),
        user_id="user-1",
        device_fingerprint_hash="device-1",
        client_chat_versions={},
        client_chat_ids=[],
        sent_embed_ids=set(),
    )

    assert content_ids == parent_ids[:20]
    phase1_payload = manager.sent[0]["payload"]
    assert phase1_payload["chat_details"]["id"] == "last-sub"
    sent_metadata_ids = {chat["id"] for chat in phase1_payload["recent_chat_metadata"]}
    assert set(parent_ids[:20]).issubset(sent_metadata_ids)
    assert "preview-0" in sent_metadata_ids
    assert "sub-0" not in content_ids
    assert "last-sub" not in content_ids

    assert len(content_ids) == 20
    assert phase1_payload["messages"] is None
    assert all(not str(chat_id).startswith(("sub-", "preview-")) for chat_id in content_ids)
    assert next(chat for chat in phase1_payload["recent_chat_metadata"] if chat["id"] == parent_ids[0])["pinned"] is True

    fetched_content_ids = []

    async def content_window(**kwargs):
        fetched_content_ids.append(kwargs["chat_id"])
        assert kwargs["chat_id"] in parent_ids[:20]
        return {"messages": ["encrypted-ciphertext"], "server_message_count": 1,
                "has_more_before": False, "start_cursor": None}

    async def no_checkpoint(*args, **kwargs):
        return None

    async def no_sidecars(*args, **kwargs):
        return [], {}

    async def no_wrappers(*args, **kwargs):
        return [], {}

    class ContentCache:
        async def get_chat_versions(self, user_id, chat_id):
            return SimpleNamespace(messages_v=1)

    class ContentEmbeds:
        async def get_embed_window_by_hashed_chat_id(self, *args, **kwargs):
            return {"embeds": [], "has_more_before": False, "start_cursor": None, "oversized_embed_id": None}

        async def get_sync_embed_key_window_for_page(self, *args, **kwargs):
            return {"embed_keys": [], "has_more_after": False, "end_cursor": None, "oversized_key_id": None}

    directus = FakeDirectus()
    directus.embed = ContentEmbeds()
    monkeypatch.setattr(phased_sync_handler, "load_bounded_sync_message_window", content_window)
    monkeypatch.setattr(phased_sync_handler, "get_latest_chat_compression_checkpoint", no_checkpoint)
    monkeypatch.setattr(phased_sync_handler, "load_sync_sidecars_for_chats", no_sidecars)
    monkeypatch.setattr(phased_sync_handler, "_fetch_chat_key_wrappers_for_chats", no_wrappers)
    await _handle_phase1b_sync(
        manager=manager, cache_service=ContentCache(), directus_service=directus,
        user_id="user-1", device_fingerprint_hash="device-1", phase1_chat_ids=content_ids,
        client_chat_versions={}, sent_embed_ids=set(),
    )
    assert fetched_content_ids == parent_ids[:20]
    assert [row["chat_id"] for row in manager.sent[-1]["payload"]["chats"]] == parent_ids[:20]


@pytest.mark.anyio
async def test_phase1_emits_keyless_metadata_rows_for_client_key_recovery(doc_assert) -> None:
    doc_assert("phase1-emits-keyless-metadata-rows-for-client-key-recovery")

    metadata = {
        "keyless-parent": {
            "id": "keyless-parent",
            "encrypted_title": "title-keyless",
            "encrypted_icon": "icon-keyless",
            "encrypted_category": "category-keyless",
            "messages_v": 2,
            "title_v": 1,
            "parent_id": None,
            "is_sub_chat": False,
        },
        "valid-parent": {
            "id": "valid-parent",
            "encrypted_title": "title-valid",
            "encrypted_chat_key": "key-valid",
            "encrypted_icon": "icon-valid",
            "encrypted_category": "category-valid",
            "messages_v": 1,
            "title_v": 1,
            "parent_id": None,
            "is_sub_chat": False,
        },
    }

    for chat_metadata in metadata.values():
        chat_metadata["hashed_user_id"] = _hash("user-1")
        chat_metadata["hashed_team_id"] = None

    class FakeCache:
        async def get_new_chat_suggestions(self, hashed_user_id):
            return []

        async def get_daily_inspirations_sync(self, hashed_user_id):
            return []

        async def get_user_by_id(self, user_id):
            return {"last_opened": "chats/keyless-parent"}

        async def get_batch_chat_list_item_data(self, user_id, chat_ids):
            return {}

        async def get_batch_chat_versions(self, user_id, chat_ids):
            return {}

    class FakeDirectusChat:
        async def get_user_chats_metadata(
            self, user_id, limit=100, sort=None, admin_required=True, team_id=None
        ):
            del user_id, limit, sort, admin_required, team_id
            return [metadata["keyless-parent"], metadata["valid-parent"]]

        async def get_chats_metadata_batch(self, chat_ids, admin_required=False):
            return {
                chat_id: metadata[chat_id]
                for chat_id in chat_ids
                if chat_id in metadata
            }

        async def get_chat_metadata(self, chat_id, *, admin_required=True):
            assert admin_required is True
            return metadata.get(chat_id)

    class FakeDirectus:
        def __init__(self):
            self.chat = FakeDirectusChat()

        async def get_items(self, collection, params, admin_required=True):
            return []

    manager = SimpleNamespace(sent=[])

    async def send_personal_message(message, user_id, device_fingerprint_hash):
        manager.sent.append(message)

    manager.send_personal_message = send_personal_message

    content_ids = await _handle_phase1_sync(
        manager=manager,
        cache_service=FakeCache(),
        directus_service=FakeDirectus(),
        user_id="user-1",
        device_fingerprint_hash="device-1",
        client_chat_versions={},
        client_chat_ids=[],
        sent_embed_ids=set(),
    )

    assert content_ids == ["keyless-parent", "valid-parent"]
    phase1_payload = manager.sent[0]["payload"]
    assert phase1_payload["chat_id"] == "keyless-parent"
    assert phase1_payload["chat_details"]["id"] == "keyless-parent"
    sent_metadata_ids = {chat["id"] for chat in phase1_payload["recent_chat_metadata"]}
    assert "valid-parent" in sent_metadata_ids


@pytest.mark.anyio
async def test_phase1_emits_keyless_direct_sub_chat_metadata_for_client_key_recovery(doc_assert) -> None:
    doc_assert("phase1-emits-keyless-direct-sub-chat-metadata-for-client-key-recovery")

    metadata = {
        "valid-parent": {
            "id": "valid-parent",
            "encrypted_title": "title-valid",
            "encrypted_chat_key": "key-valid",
            "encrypted_icon": "icon-valid",
            "encrypted_category": "category-valid",
            "messages_v": 1,
            "title_v": 1,
            "parent_id": None,
            "is_sub_chat": False,
        },
        "keyless-sub": {
            "id": "keyless-sub",
            "encrypted_title": "title-keyless-sub",
            "encrypted_icon": "icon-keyless-sub",
            "encrypted_category": "category-keyless-sub",
            "messages_v": 1,
            "title_v": 1,
            "parent_id": "valid-parent",
            "is_sub_chat": True,
        },
    }

    for chat_metadata in metadata.values():
        chat_metadata["hashed_user_id"] = _hash("user-1")
        chat_metadata["hashed_team_id"] = None

    class FakeCache:
        async def get_new_chat_suggestions(self, hashed_user_id):
            return []

        async def get_daily_inspirations_sync(self, hashed_user_id):
            return []

        async def get_user_by_id(self, user_id):
            return {"last_opened": "chats/valid-parent"}

        async def get_batch_chat_list_item_data(self, user_id, chat_ids):
            return {}

        async def get_batch_chat_versions(self, user_id, chat_ids):
            return {}

    class FakeDirectusChat:
        async def get_user_chats_metadata(
            self, user_id, limit=100, sort=None, admin_required=True, team_id=None
        ):
            del user_id, limit, sort, admin_required, team_id
            return [metadata["valid-parent"]]

        async def get_chats_metadata_batch(self, chat_ids, admin_required=False):
            return {
                chat_id: metadata[chat_id]
                for chat_id in chat_ids
                if chat_id in metadata
            }

        async def get_chat_metadata(self, chat_id, *, admin_required=True):
            assert admin_required is True
            return metadata.get(chat_id)

    class FakeDirectus:
        def __init__(self):
            self.chat = FakeDirectusChat()

        async def get_items(self, collection, params, admin_required=True):
            return [
                {"id": "keyless-sub", "parent_id": "valid-parent", "is_sub_chat": True}
            ]

    manager = SimpleNamespace(sent=[])

    async def send_personal_message(message, user_id, device_fingerprint_hash):
        manager.sent.append(message)

    manager.send_personal_message = send_personal_message

    content_ids = await _handle_phase1_sync(
        manager=manager,
        cache_service=FakeCache(),
        directus_service=FakeDirectus(),
        user_id="user-1",
        device_fingerprint_hash="device-1",
        client_chat_versions={},
        client_chat_ids=[],
        sent_embed_ids=set(),
    )

    assert content_ids == ["valid-parent"]
    phase1_payload = manager.sent[0]["payload"]
    sent_metadata_ids = {chat["id"] for chat in phase1_payload["recent_chat_metadata"]}
    assert "keyless-sub" in sent_metadata_ids


# contract-test: supporting surface=gui.web assertions=sync.phase2.metadata-only,sync.phase2.drafts.authoritative-encrypted
@pytest.mark.anyio
async def test_phase2_window_stays_100_with_pinned_and_draft_only_metadata() -> None:
    cache_insertions = []

    class FakeChat:
        async def get_user_chat_count(self, user_id, team_id=None):
            assert user_id == "user-1" and team_id is None
            return 125

        async def get_core_chats_and_user_drafts_for_cache_warming(self, user_id, limit=100, team_id=None):
            assert user_id == "user-1" and team_id is None
            assert limit == 100
            return [{
                "chat_details": {"id": f"recent-{index}", "encrypted_chat_key": "opaque-key",
                                 "encrypted_title": "opaque-title", "pinned": index == 0,
                                 "messages_v": 3, "last_edited_overall_timestamp": 200 - index},
                "messages": None,
                "server_message_count": None,
                "user_encrypted_draft_content": "recent-draft-cipher" if index == 14 else None,
                "user_draft_version_db": 5 if index == 14 else 0,
            } for index in range(limit)]

        async def get_all_user_drafts(self, user_id):
            assert user_id == "user-1"
            return {"draft-only": {"encrypted_content": "draft-only-cipher", "version": 7}}

        async def get_message_window_for_chat(self, **kwargs):
            raise AssertionError("Phase 2 must not fetch message content")

    class FakeDirectus:
        chat = FakeChat()

        async def get_items(self, collection, params, **kwargs):
            assert collection == "chats" and params["filter[id][_in]"] == "draft-only"
            return []

    class FakeCache:
        async def get_all_user_draft_chat_ids(self, user_id):
            return []

        async def get_user_draft_from_cache(self, user_id, chat_id):
            return None

        async def get_user_draft_metadata_from_cache(self, user_id, chat_id):
            return {}

        async def is_user_draft_tombstoned(self, user_id, chat_id):
            return False

        async def add_chat_to_ids_versions(self, user_id, chat_id, timestamp):
            cache_insertions.append(chat_id)

    manager = SimpleNamespace(sent=[])

    async def send_personal_message(message, user_id, device_fingerprint_hash):
        manager.sent.append(message)

    manager.send_personal_message = send_personal_message
    await phased_sync_handler._handle_phase2_sync(
        manager=manager, cache_service=FakeCache(), directus_service=FakeDirectus(),
        user_id="user-1", device_fingerprint_hash="device-1", client_chat_versions={},
        client_chat_ids=[], sent_embed_ids=set(),
    )
    assert len(manager.sent) == 1
    payload = manager.sent[0]["payload"]
    assert payload["total_chat_count"] == 125
    assert payload["chat_count"] == 101  # Existing draft discovery remains additive.
    assert [row["chat_details"]["id"] for row in payload["chats"][:100]] == [f"recent-{i}" for i in range(100)]
    by_id = {row["chat_details"]["id"]: row["chat_details"] for row in payload["chats"]}
    assert by_id["recent-0"]["pinned"] is True
    assert by_id["recent-14"]["encrypted_draft_md"] == "recent-draft-cipher"
    assert by_id["recent-14"]["draft_v"] == 5
    assert by_id["draft-only"]["encrypted_draft_md"] == "draft-only-cipher"
    assert by_id["draft-only"]["draft_v"] == 7
    assert cache_insertions == ["draft-only"]
    assert all(row.get("messages") is None for row in payload["chats"])
    assert not ({"embeds", "embed_keys", "chat_key_wrappers"} & payload.keys())


# ─── Live visibility fence: batched reads and call budgets ────────────────────

_FENCE_USER = "user-1"
_FENCE_TEAM = "team-1"
_FENCE_PEER = "peer-1"


def _owned_row(chat_id: str, **extra) -> dict:
    return {
        "id": chat_id,
        "hashed_user_id": _hash(_FENCE_USER),
        "hashed_team_id": None,
        "encrypted_title": f"title-{chat_id}",
        "encrypted_chat_key": f"key-{chat_id}",
        "encrypted_icon": f"icon-{chat_id}",
        "encrypted_category": f"category-{chat_id}",
        "messages_v": 1,
        "title_v": 1,
        "parent_id": None,
        "is_sub_chat": False,
        **extra,
    }


def _direct_row(chat_id: str) -> dict:
    members = [_hash(_FENCE_USER), _hash(_FENCE_PEER)]
    return {
        "id": chat_id,
        "hashed_user_id": _hash(_FENCE_PEER),
        "hashed_team_id": _hash(_FENCE_TEAM),
        "chat_visibility": "direct",
        "participant_user_hashes": members,
        "participant_key_envelopes": {
            member: {"key_id": "key-1", "encrypted_chat_key": "OMDM1." + "a" * 16}
            for member in members
        },
        "encrypted_chat_key": None,
    }


class _CountingChat:
    """Directus chat facade that counts every metadata read."""

    def __init__(self, rows: dict, calls) -> None:
        self.rows = rows
        self.calls = calls
        self.batch_results: list = []

    async def get_chat_metadata(self, chat_id, *, admin_required=False):
        self.calls["get_chat_metadata"] += 1
        return self.rows.get(chat_id)

    async def get_chats_metadata_batch(self, chat_ids, admin_required=False):
        self.calls["get_chats_metadata_batch"] += 1
        self.calls.setdefault("batch_admin_flags", []).append(admin_required)
        if self.batch_results:
            rows = self.batch_results.pop(0)
        else:
            rows = self.rows
        return {chat_id: rows[chat_id] for chat_id in chat_ids if chat_id in rows}

    async def get_user_chats_metadata(self, user_id, limit=100, sort=None, admin_required=True, team_id=None):
        self.calls["get_user_chats_metadata"] += 1
        return list(self.rows.values())[:limit]

    async def get_message_count_for_chat(self, chat_id):
        self.calls["get_message_count_for_chat"] += 1
        return 1


class _CountingDirectus:
    def __init__(self, rows: dict, active_team_member: bool = True) -> None:
        from collections import Counter

        self.calls = Counter()
        self.chat = _CountingChat(rows, self.calls)
        self.active_team_member = active_team_member
        self.embed = self
        self.chat_key_wrapper = self

    async def get_items(self, collection, params=None, **kwargs):
        self.calls[f"get_items:{collection}"] += 1
        if collection in {"team_memberships", "teams"}:
            return [{"id": "row"}] if self.active_team_member else []
        return []

    async def get_embed_window_by_hashed_chat_id(self, hashed_chat_id):
        self.calls["embed_window"] += 1
        return {"embeds": [], "has_more_before": False, "start_cursor": None, "oversized_embed_id": None}

    async def get_sync_embed_key_window_for_page(self, hashed_chat_id, hashed_user_id, hashed_embed_ids):
        self.calls["embed_key_window"] += 1
        return {"embed_keys": [], "has_more_after": False, "end_cursor": None,
                "oversized_key_id": None, "payload_bytes": 0}

    async def get_sync_wrapper_window_for_chat(self, hashed_chat_id, **principal):
        self.calls["chat_key_wrapper_window"] += 1
        return {"wrappers": [], "has_more_before": False, "start_cursor": None, "oversized_wrapper_id": None}


def _metadata_reads(calls) -> int:
    return calls["get_chat_metadata"] + calls["get_chats_metadata_batch"]


# contract-test: supporting surface=gui.web assertions=teams.direct-chat.participant-isolation,sync.access.first-party-authenticated
@pytest.mark.anyio
async def test_live_visibility_fence_batches_unknown_ids_and_preserves_order() -> None:
    rows = {
        "own-b": _owned_row("own-b"),
        "own-a": _owned_row("own-a"),
        "other-owner": {**_owned_row("other-owner"), "hashed_user_id": _hash("someone-else")},
        "team-row": {**_owned_row("team-row"), "hashed_team_id": _hash(_FENCE_TEAM)},
    }
    directus = _CountingDirectus(rows)

    visible = await phased_sync_handler._live_visible_sync_chat_metadata(
        directus,
        ["own-b", "missing", "other-owner", "team-row", "own-a", "known"],
        _FENCE_USER,
        None,
        known_metadata={"known": _owned_row("known")},
    )

    # Personal scope: other owners, Team rows and missing chats are skipped;
    # known rows are not re-read and survivors keep input order.
    assert list(visible) == ["own-b", "own-a", "known"]
    assert directus.calls["get_chats_metadata_batch"] == 1
    assert directus.calls["batch_admin_flags"] == [True]
    assert directus.calls["get_chat_metadata"] == 0


# contract-test: supporting surface=gui.web assertions=teams.direct-chat.participant-isolation
@pytest.mark.anyio
async def test_live_visibility_fence_applies_team_scope_and_direct_membership() -> None:
    team_row = {**_owned_row("team-chat"), "hashed_team_id": _hash(_FENCE_TEAM),
                "hashed_user_id": _hash(_FENCE_PEER)}
    other_team = {**_owned_row("other-team"), "hashed_team_id": _hash("team-2")}
    rows = {"team-chat": team_row, "other-team": other_team, "direct-chat": _direct_row("direct-chat")}

    directus = _CountingDirectus(rows)
    visible = await phased_sync_handler._live_visible_sync_chat_metadata(
        directus, ["direct-chat", "other-team", "team-chat"], _FENCE_USER, _FENCE_TEAM,
    )
    assert list(visible) == ["direct-chat", "team-chat"]
    # Direct rows are projected to the caller's envelope only.
    assert "participant_key_envelopes" not in visible["direct-chat"]
    assert visible["direct-chat"]["encrypted_chat_key"] == "OMDM1." + "a" * 16
    # Membership is checked only for the direct chat.
    assert directus.calls["get_items:team_memberships"] == 1

    revoked = _CountingDirectus(rows, active_team_member=False)
    visible = await phased_sync_handler._live_visible_sync_chat_metadata(
        revoked, ["direct-chat", "team-chat"], _FENCE_USER, _FENCE_TEAM,
        known_metadata={"direct-chat": rows["direct-chat"]},
    )
    assert list(visible) == ["team-chat"]


# contract-test: supporting surface=gui.web assertions=sync.startup.bounded-phases
@pytest.mark.anyio
async def test_phase1a_reuses_list_metadata_without_per_chat_fence_reads() -> None:
    rows = {f"chat-{index:03d}": _owned_row(f"chat-{index:03d}") for index in range(100)}
    directus = _CountingDirectus(rows)

    class FakeCache:
        async def get_new_chat_suggestions(self, hashed_user_id):
            return []

        async def get_daily_inspirations_sync(self, hashed_user_id):
            return []

        async def get_user_by_id(self, user_id):
            return {"last_opened": "chats/chat-005"}

        async def get_batch_chat_list_item_data(self, user_id, chat_ids):
            return {}

        async def get_batch_chat_versions(self, user_id, chat_ids):
            return {}

    manager = SimpleNamespace(sent=[])

    async def send_personal_message(message, user_id, device_fingerprint_hash):
        manager.sent.append(message)

    manager.send_personal_message = send_personal_message

    content_ids = await _handle_phase1_sync(
        manager=manager, cache_service=FakeCache(), directus_service=directus,
        user_id=_FENCE_USER, device_fingerprint_hash="device-1",
        client_chat_versions={}, client_chat_ids=[], sent_embed_ids=set(),
    )

    assert content_ids[0] == "chat-005"
    assert content_ids[1:] == [f"chat-{index:03d}" for index in range(20) if index != 5][:19]
    assert manager.sent[0]["payload"]["chat_details"]["id"] == "chat-005"
    assert directus.calls["get_chat_metadata"] == 0
    assert directus.calls["get_chats_metadata_batch"] == 0


def _phase1b_harness(monkeypatch, rows):
    directus = _CountingDirectus(rows)
    window_metadata = {}

    async def content_window(**kwargs):
        window_metadata[kwargs["chat_id"]] = kwargs.get("metadata")
        return {"messages": [f"cipher-{kwargs['chat_id']}"], "server_message_count": 1,
                "has_more_before": False, "start_cursor": None}

    async def no_checkpoint(*args, **kwargs):
        directus.calls["checkpoint"] += 1
        return None

    async def no_sidecars(*args, **kwargs):
        directus.calls["sidecars"] += 1
        return [], {}

    monkeypatch.setattr(phased_sync_handler, "load_bounded_sync_message_window", content_window)
    monkeypatch.setattr(phased_sync_handler, "get_latest_chat_compression_checkpoint", no_checkpoint)
    monkeypatch.setattr(phased_sync_handler, "load_sync_sidecars_for_chats", no_sidecars)

    class ContentCache:
        async def get_chat_versions(self, user_id, chat_id):
            return SimpleNamespace(messages_v=1)

    manager = SimpleNamespace(sent=[])

    async def send_personal_message(message, user_id, device_fingerprint_hash):
        manager.sent.append(message)

    manager.send_personal_message = send_personal_message
    return directus, ContentCache(), manager, window_metadata


# contract-test: supporting surface=gui.web assertions=sync.startup.bounded-phases
@pytest.mark.anyio
async def test_phase1b_uses_one_entry_fence_and_one_pre_send_fence(monkeypatch) -> None:
    chat_ids = [f"chat-{index:02d}" for index in range(20)]
    rows = {chat_id: _owned_row(chat_id) for chat_id in chat_ids}
    directus, cache, manager, window_metadata = _phase1b_harness(monkeypatch, rows)

    await _handle_phase1b_sync(
        manager=manager, cache_service=cache, directus_service=directus,
        user_id=_FENCE_USER, device_fingerprint_hash="device-1", phase1_chat_ids=chat_ids,
        client_chat_versions={}, sent_embed_ids=set(),
    )

    assert [row["chat_id"] for row in manager.sent[-1]["payload"]["chats"]] == chat_ids
    assert directus.calls["get_chats_metadata_batch"] == 2
    assert directus.calls["get_chat_metadata"] == 0
    # The entry fence row is handed to the message window loader.
    assert window_metadata == {chat_id: rows[chat_id] for chat_id in chat_ids}
    assert directus.calls["chat_key_wrapper_window"] == 20

    # GET-budget regression guard: metadata reads stay constant and every other
    # Directus read is bounded per chat (embeds, embed keys, checkpoint, key
    # wrapper) plus the two sidecar loaders. Previously this was ~6 metadata
    # GETs per chat on top of the content reads.
    assert _metadata_reads(directus.calls) <= 2
    per_chat_reads = sum(
        count for name, count in directus.calls.items()
        if name not in {"get_chats_metadata_batch", "get_chat_metadata", "sidecars", "batch_admin_flags"}
        and isinstance(count, int)
    )
    assert per_chat_reads <= 4 * len(chat_ids)


# contract-test: supporting surface=gui.web assertions=teams.direct-chat.participant-isolation
@pytest.mark.anyio
async def test_phase1b_entry_fence_drops_out_of_scope_chats(monkeypatch) -> None:
    rows = {
        "own-1": _owned_row("own-1"),
        "foreign": {**_owned_row("foreign"), "hashed_user_id": _hash("someone-else")},
        "own-2": _owned_row("own-2"),
    }
    directus, cache, manager, window_metadata = _phase1b_harness(monkeypatch, rows)

    await _handle_phase1b_sync(
        manager=manager, cache_service=cache, directus_service=directus,
        user_id=_FENCE_USER, device_fingerprint_hash="device-1",
        phase1_chat_ids=["own-2", "foreign", "own-1"],
        client_chat_versions={}, sent_embed_ids=set(),
    )

    assert [row["chat_id"] for row in manager.sent[-1]["payload"]["chats"]] == ["own-2", "own-1"]
    assert set(window_metadata) == {"own-1", "own-2"}


# contract-test: supporting surface=gui.web assertions=teams.direct-chat.participant-isolation
@pytest.mark.anyio
async def test_phase1b_pre_send_fence_drops_frame_when_access_is_revoked(monkeypatch) -> None:
    chat_ids = ["chat-a", "chat-b"]
    rows = {chat_id: _owned_row(chat_id) for chat_id in chat_ids}
    directus, cache, manager, _ = _phase1b_harness(monkeypatch, rows)
    # Entry fence sees both chats; access to chat-b is gone before dispatch.
    directus.chat.batch_results = [rows, {"chat-a": rows["chat-a"]}]

    await _handle_phase1b_sync(
        manager=manager, cache_service=cache, directus_service=directus,
        user_id=_FENCE_USER, device_fingerprint_hash="device-1", phase1_chat_ids=chat_ids,
        client_chat_versions={}, sent_embed_ids=set(),
    )

    assert manager.sent == []
    assert directus.calls["get_chats_metadata_batch"] == 2


@pytest.mark.anyio
async def test_message_window_reuses_fenced_metadata_and_rechecks_direct_membership() -> None:
    from backend.core.api.app.routes.handlers.websocket_handlers import sync_message_hydration as hydration

    class Chat:
        async def get_chat_metadata(self, chat_id, admin_required=False):
            raise AssertionError("supplied metadata must not be re-read")

        async def get_message_window_for_chat(self, **kwargs):
            return {"messages": [], "has_more_before": False, "start_cursor": None}

        async def get_message_count_for_chat(self, chat_id):
            return 0

    revoked = SimpleNamespace(chat=Chat())

    async def no_membership(collection, params=None, **kwargs):
        return []

    revoked.get_items = no_membership

    window = await hydration.load_bounded_sync_message_window(
        cache_service=None, directus_service=revoked, user_id=_FENCE_USER, chat_id="own",
        log_prefix="[test]", metadata=_owned_row("own"),
    )
    assert window["messages"] == []

    with pytest.raises(PermissionError):
        await hydration.load_bounded_sync_message_window(
            cache_service=None, directus_service=revoked, user_id=_FENCE_USER, chat_id="direct",
            log_prefix="[test]", metadata=_direct_row("direct"),
        )


# ─── Delta hints: client embed ids and cold-Redis Phase 2 versions ───────────


def test_embed_hints_skip_only_finished_embeds_by_embed_id_or_row_id() -> None:
    from backend.core.api.app.routes.handlers.websocket_handlers.sync_delta_hints import select_sync_embeds

    embeds = [
        {"id": "row-1", "embed_id": "embed-1", "status": "finished"},
        {"id": "row-2", "embed_id": "embed-2", "status": "finished"},
        {"id": "row-3", "embed_id": "embed-3", "status": "processing"},
        {"id": "row-4", "embed_id": "embed-4", "status": "rendering"},
        {"id": "row-5", "embed_id": "embed-5", "status": "error"},
        {"id": "row-6", "embed_id": "embed-6", "status": "finished"},
        {"id": "row-1-dup", "embed_id": "embed-1", "status": "finished"},
    ]
    reasons: dict = {}
    sent: set = set()
    selected = select_sync_embeds(
        embeds,
        seen_embed_ids=set(),
        sent_embed_ids=sent,
        # Web hint (embed_id), TS CLI hint (row id) and hints for still-changing rows.
        client_embed_ids={"embed-1", "row-2", "embed-3", "row-4"},
        skip_reasons=reasons,
    )

    assert [embed["embed_id"] for embed in selected] == ["embed-3", "embed-4", "embed-6"]
    assert sent == {"embed-3", "embed-4", "embed-6"}
    assert reasons == {"client_embed_id": 2, "client_row_id": 1, "terminal_failure": 1}


# contract-test: supporting surface=gui.web assertions=sync.startup.bounded-phases
@pytest.mark.anyio
async def test_phase1b_honours_row_id_embed_hints_for_finished_embeds(monkeypatch) -> None:
    rows = {"chat-a": _owned_row("chat-a")}
    directus, cache, manager, _ = _phase1b_harness(monkeypatch, rows)

    async def embed_window(hashed_chat_id):
        return {"embeds": [
            {"id": "row-final", "embed_id": "embed-final", "status": "finished"},
            {"id": "row-live", "embed_id": "embed-live", "status": "processing"},
        ], "has_more_before": False, "start_cursor": None, "oversized_embed_id": None}

    directus.get_embed_window_by_hashed_chat_id = embed_window

    await _handle_phase1b_sync(
        manager=manager, cache_service=cache, directus_service=directus,
        user_id=_FENCE_USER, device_fingerprint_hash="device-1", phase1_chat_ids=["chat-a"],
        client_chat_versions={}, sent_embed_ids=set(),
        client_embed_ids={"row-final", "row-live"},
    )

    assert [embed["embed_id"] for embed in manager.sent[-1]["payload"]["embeds"]] == ["embed-live"]


# contract-test: supporting surface=gui.web assertions=sync.phase2.metadata-only
@pytest.mark.anyio
async def test_phase2_skips_current_chats_from_directus_versions_when_redis_is_cold() -> None:
    def wrapper(chat_id: str, messages_v: int) -> dict:
        return {
            "chat_details": {"id": chat_id, "encrypted_chat_key": "opaque-key", "title_v": 2,
                             "metadata_v": 3, "messages_v": messages_v, "draft_v": 0,
                             "last_edited_overall_timestamp": 100},
            "user_encrypted_draft_content": None,
            "user_draft_version_db": 0,
        }

    class FakeChat:
        async def get_user_chat_count(self, user_id, team_id=None):
            return 3

        async def get_core_chats_and_user_drafts_for_cache_warming(self, user_id, limit=100, team_id=None):
            return [wrapper("current", 5), wrapper("stale", 6), wrapper("new", 1)]

        async def get_all_user_drafts(self, user_id):
            return {}

    class FakeDirectus:
        chat = FakeChat()

        async def get_items(self, collection, params, **kwargs):
            return []

    class ColdCache:
        async def get_all_user_draft_chat_ids(self, user_id):
            return []

        async def get_batch_chat_versions(self, user_id, chat_ids):
            return {}

        async def get_user_draft_from_cache(self, user_id, chat_id):
            return None

        async def get_user_draft_metadata_from_cache(self, user_id, chat_id):
            return {}

        async def is_user_draft_tombstoned(self, user_id, chat_id):
            return False

    manager = SimpleNamespace(sent=[])

    async def send_personal_message(message, user_id, device_fingerprint_hash):
        manager.sent.append(message)

    manager.send_personal_message = send_personal_message
    client_versions = {"title_v": 2, "metadata_v": 3, "messages_v": 5, "draft_v": 0}
    await phased_sync_handler._handle_phase2_sync(
        manager=manager, cache_service=ColdCache(), directus_service=FakeDirectus(),
        user_id="user-1", device_fingerprint_hash="device-1",
        client_chat_versions={"current": client_versions, "stale": client_versions},
        client_chat_ids=["current", "stale"], sent_embed_ids=set(),
    )

    payload = manager.sent[-1]["payload"]
    assert [row["chat_details"]["id"] for row in payload["chats"]] == ["stale", "new"]
    assert payload["total_chat_count"] == 3


# contract-test: supporting surface=gui.web assertions=sync.startup.recent-metadata-cap,sync.deletion.partial-window-not-authoritative
@pytest.mark.anyio
async def test_phase2_client_only_durable_deletion_preserves_authoritative_total(monkeypatch) -> None:
    client_only_id = "172419a1-35dc-4d58-a0e7-806231ebe338"
    counted_id = "c2175bf9-dd93-471a-93ac-ab9aeaf0481a"
    feed = SimpleNamespace(recent_modified=AsyncMock(return_value=(
        [{"id": counted_id, "encrypted_title": "opaque-title"}], 125,
    )))
    manager = SimpleNamespace(send_personal_message=AsyncMock())
    lookup = AsyncMock(return_value={client_only_id})
    monkeypatch.setattr(phased_sync_handler, "_get_tombstoned_chat_ids", AsyncMock(return_value=set()))
    monkeypatch.setattr(phased_sync_handler, "_lookup_durable_deleted_chat_ids", lookup)
    monkeypatch.setattr(phased_sync_handler, "_apply_phase2_authoritative_drafts", AsyncMock())
    monkeypatch.setattr(phased_sync_handler, "stale_draft_probe_fields", AsyncMock(return_value={}))

    await phased_sync_handler._handle_phase2_sync(
        manager=manager, cache_service=SimpleNamespace(), directus_service=SimpleNamespace(),
        user_id="user-1", device_fingerprint_hash="device-1", client_chat_versions={},
        client_chat_ids=[client_only_id], sent_embed_ids=set(), startup_feed=feed,
    )

    payload = manager.send_personal_message.await_args.args[0]["payload"]
    assert payload["total_chat_count"] == 125
    assert payload["explicit_deleted_chat_ids"] == [client_only_id]
    assert payload["authoritative"] is False
    assert [row["chat_details"]["id"] for row in payload["chats"]] == [counted_id]
    assert lookup.await_args.args[2] == [client_only_id, counted_id]


# ─── Phase 1b bounded concurrent per-chat reads ───────────────────────────────


def _phase1b_concurrent_harness(monkeypatch, chat_ids, *, delays, failing=(), embeds_by_chat=None):
    rows = {chat_id: _owned_row(chat_id) for chat_id in chat_ids}
    directus, cache, manager, _ = _phase1b_harness(monkeypatch, rows)
    state = {"active": 0, "peak": 0}

    async def content_window(**kwargs):
        chat_id = kwargs["chat_id"]
        state["active"] += 1
        state["peak"] = max(state["peak"], state["active"])
        try:
            await asyncio.sleep(delays[chat_id])
        finally:
            state["active"] -= 1
        if chat_id in failing:
            raise RuntimeError("directus read failed")
        return {"messages": [f"cipher-{chat_id}"], "server_message_count": 1,
                "has_more_before": False, "start_cursor": None}

    async def embed_window(hashed_chat_id):
        chat_id = next(cid for cid in chat_ids if _hash(cid) == hashed_chat_id)
        await asyncio.sleep(delays[chat_id])
        return {"embeds": (embeds_by_chat or {}).get(chat_id, []), "has_more_before": False,
                "start_cursor": None, "oversized_embed_id": None}

    monkeypatch.setattr(phased_sync_handler, "load_bounded_sync_message_window", content_window)
    directus.get_embed_window_by_hashed_chat_id = embed_window
    return directus, cache, manager, state


# contract-test: supporting surface=gui.web assertions=sync.startup.bounded-phases
@pytest.mark.anyio
async def test_phase1b_concurrent_reads_keep_chat_order_under_random_delays(monkeypatch) -> None:
    import random

    chat_ids = [f"chat-{index:02d}" for index in range(20)]
    rng = random.Random(1234)
    delays = {chat_id: rng.uniform(0, 0.02) for chat_id in chat_ids}
    directus, cache, manager, state = _phase1b_concurrent_harness(monkeypatch, chat_ids, delays=delays)

    await _handle_phase1b_sync(
        manager=manager, cache_service=cache, directus_service=directus,
        user_id=_FENCE_USER, device_fingerprint_hash="device-1", phase1_chat_ids=chat_ids,
        client_chat_versions={}, sent_embed_ids=set(),
    )

    payload = manager.sent[-1]["payload"]
    assert [row["chat_id"] for row in payload["chats"]] == chat_ids
    assert [row["messages"] for row in payload["chats"]] == [[f"cipher-{cid}"] for cid in chat_ids]
    assert list(payload["embed_windows_by_chat_id"]) == chat_ids
    assert 1 < state["peak"] <= phased_sync_handler.PHASE1B_CHAT_READ_CONCURRENCY
    assert directus.calls["get_chats_metadata_batch"] == 2


# contract-test: supporting surface=gui.web assertions=sync.startup.bounded-phases
@pytest.mark.anyio
async def test_phase1b_shared_embed_goes_to_first_chat_even_when_it_finishes_last(monkeypatch) -> None:
    chat_ids = ["chat-first", "chat-second"]
    shared = "embed-shared"
    embeds_by_chat = {
        "chat-first": [{"id": "row-first", "embed_id": shared, "status": "finished"}],
        "chat-second": [
            {"id": "row-second", "embed_id": shared, "status": "finished"},
            {"id": "row-own", "embed_id": "embed-own", "status": "finished"},
        ],
    }
    directus, cache, manager, _ = _phase1b_concurrent_harness(
        monkeypatch, chat_ids, delays={"chat-first": 0.03, "chat-second": 0.0},
        embeds_by_chat=embeds_by_chat,
    )
    sent_embed_ids: set = set()

    await _handle_phase1b_sync(
        manager=manager, cache_service=cache, directus_service=directus,
        user_id=_FENCE_USER, device_fingerprint_hash="device-1", phase1_chat_ids=chat_ids,
        client_chat_versions={}, sent_embed_ids=sent_embed_ids,
    )

    payload = manager.sent[-1]["payload"]
    assert [embed["id"] for embed in payload["embeds"]] == ["row-first", "row-own"]
    assert sent_embed_ids == {shared, "embed-own"}
    assert payload["embed_key_windows_by_chat_id"]["chat-second"]["embed_ids"] == [shared, "embed-own"]


# contract-test: supporting surface=gui.web assertions=sync.startup.bounded-phases
@pytest.mark.anyio
async def test_phase1b_read_failure_is_isolated_to_the_failing_chat(monkeypatch, caplog) -> None:
    chat_ids = ["chat-a", "chat-b", "chat-c"]
    directus, cache, manager, _ = _phase1b_concurrent_harness(
        monkeypatch, chat_ids, delays={cid: 0.0 for cid in chat_ids}, failing={"chat-b"},
    )

    with caplog.at_level("WARNING"):
        await _handle_phase1b_sync(
            manager=manager, cache_service=cache, directus_service=directus,
            user_id=_FENCE_USER, device_fingerprint_hash="device-1", phase1_chat_ids=chat_ids,
            client_chat_versions={}, sent_embed_ids=set(),
        )

    payload = manager.sent[-1]["payload"]
    assert [row["chat_id"] for row in payload["chats"]] == ["chat-a", "chat-c"]
    assert set(payload["chat_key_wrapper_windows_by_chat_id"]) == {"chat-a", "chat-c"}
    assert "Omitting chat chat-b" in caplog.text


@pytest.mark.anyio
async def test_bounded_chat_reads_cancel_and_drain_outstanding_reads() -> None:
    from backend.core.api.app.routes.handlers.websocket_handlers.bounded_chat_reads import read_chats_bounded

    started = asyncio.Event()
    finished: list = []

    async def reader(chat_id):
        try:
            started.set()
            await asyncio.sleep(10)
        finally:
            finished.append(chat_id)

    task = asyncio.create_task(read_chats_bounded(["a", "b", "c"], reader, concurrency=2))
    await started.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    # Every started read was cancelled and drained before the caller saw the cancel.
    assert sorted(finished) == ["a", "b"]


# contract-test: supporting surface=gui.web assertions=chat-unread.persistence.cross-device
def test_phase2_always_sends_unread_chats_because_unread_changes_bump_no_version() -> None:
    from backend.core.api.app.routes.handlers.websocket_handlers.sync_delta_hints import phase2_delta_reason

    def reason(unread_count):
        return phase2_delta_reason(
            {"id": "chat-1", "unread_count": unread_count}, {"messages_v": 2}, SimpleNamespace(),
            refresh=False, on_client=True, is_current=lambda *_args: True,
        )

    assert reason(1) == "sent_unread"
    assert reason(0) == "skipped_current_redis"
    assert reason(None) == "skipped_current_redis"
