"""Account deletion storage lifecycle contract tests.

Account deletion inventories non-regulated profile, chatfile, and archive
objects before deleting content or owner rows. Durable regional tombstones then
outlive the account and prevent replica repair from resurrecting ciphertext.
Contract: architecture.storage-lifecycle.
"""

from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest

from backend.core.api.app.services import storage_reference_service


REPO_ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture(autouse=True)
def _internal_storage_transaction_token(monkeypatch):
    monkeypatch.setenv("INTERNAL_API_SHARED_TOKEN", "unit-test-account-storage-token")


class FakeDirectus:
    base_url = "http://directus.test"

    def __init__(self) -> None:
        self.created: list[dict] = []
        self.get_items_calls: list[tuple[str, dict[str, object]]] = []
        self.chats = [{"id": "chat-1", "hashed_user_id": "hashed-user-1", "hashed_team_id": None,
                       "storage_state": "hot", "archive_version": 1}]
        self.personal_fences = []

    async def _make_api_request(self, _method, _url, **kwargs):
        body = kwargs["json"]
        data = body["data"]
        if body["operation"] == "invalidate_deletion":
            assert data["scope"] == "chat" and data["chat_id"] in [row["id"] for row in self.chats]
            self.personal_fences.append({"id": data["chat_id"], "chat_id": data["chat_id"],
                                         "hashed_user_id": data["hashed_user_id"], "hashed_team_id": None})
            result = {"chat_deletion_fenced": True, "chat_id": data["chat_id"]}
        else:
            assert body["operation"] == "inspect_output_asset_references"
            assert data["target_chat_ids"] == ["chat-1"]
            result = {"slots": [], "next_cursor": None}
        return SimpleNamespace(status_code=200, json=lambda: {"data": result})

    async def get_user_fields_direct(self, _user_id: str, _fields: list[str]) -> dict:
        return {"id": "user-1", "profile_image_s3_key": "profiles/user-1.enc"}

    async def get_items(self, collection: str, **kwargs: object) -> list[dict]:
        self.get_items_calls.append((collection, kwargs))
        if collection == "chats":
            return self.chats
        if collection == "chat_recovery_chat_deletion_fences":
            return self.personal_fences
        rows = {
            "embeds": [
                {
                    "id": "embed-1",
                    "embed_id": "embed-identity-1",
                    "hashed_embed_id": hashlib.sha256(b"embed-identity-1").hexdigest(),
                    "hashed_chat_id": hashlib.sha256(b"chat-1").hexdigest(),
                    "hashed_user_id": "hashed-user-1",
                    "s3_file_keys": [{"bucket": "chatfiles", "key": "files/embed.enc"}],
                }
            ],
            "upload_files": [
                {
                    "id": "upload-1",
                    "user_id": "user-1",
                    "files_metadata": {
                        "original": {"s3_key": "files/upload.enc"},
                    },
                }
            ],
            "embed_diffs": [
                {"id": "diff-1", "embed_id": "embed-identity-1", "hashed_user_id": "hashed-user-1",
                 "hashed_team_id": None, "archive_state": "copied", "archive_object_key": "embed-versions/one.json"}
            ],
            "embed_keys": [],
            "project_items": [],
            "chat_message_archive_pages": [
                {"id": "page-1", "object_key": "message-pages/one.json.gz", "large_objects": [
                    {"object_key": "message-pages/large.json"}
                ]}
            ],
            "chat_message_archive_segments": [{"id": "segment-1"}],
            "chat_recovery_outputs": [
                {"id": "recovery-1", "payload_storage": "s3", "payload_s3_key": "chat-recovery/one.json"}
            ],
            "chat_recovery_legacy_batch_claims": [],
            "usage_monthly_chat_summaries": [
                {"id": "usage-1", "archive_s3_key": "usage/archive-1.gz"}
            ],
            "usage_monthly_app_summaries": [
                {"id": "hot-summary-without-archive", "archive_s3_key": None}
            ],
            "usage_monthly_api_key_summaries": [],
            "user_task_archives": [
                {"id": "task-archive-1", "archive_s3_key": "tasks/archive-1.gz"}
            ],
            "workspace_change_archives": [
                {
                    "id": "workspace-archive-1",
                    "s3_bucket_key": "workspace_history_archives",
                    "s3_object_key": "workspace/archive-1.json",
                }
            ],
            "cold_archive_manifests": [
                {
                    "id": "cold-manifest-1",
                    "archive_id": "cold-archive-1",
                    "file_references": [
                        {"logical_bucket": "chatfiles", "object_key": "files/embed.enc"}
                    ],
                }
            ],
            "cold_archive_parts": [
                {
                    "id": "cold-part-1",
                    "archive_id": "cold-archive-1",
                    "logical_bucket": "cold_archives",
                    "object_key": "cold/chat-1/part-1.json.gz",
                }
            ],
            "directus_users": [
                {"id": "user-1", "profile_image_s3_key": "profiles/user-1.enc"}
            ],
        }
        return rows[collection]

    async def update_item_if_version(self, collection, item_id, data, expected_version, **_kwargs):
        assert collection == "chats"
        chat = next(row for row in self.chats if row["id"] == item_id)
        if chat["archive_version"] != expected_version:
            return None
        chat.update(data)
        return dict(chat)

    async def create_item(self, collection: str, payload: dict, **_kwargs: object):
        assert collection == "storage_deletion_tombstones"
        self.created.append(payload)
        return True, {"id": f"tombstone-{len(self.created)}", **payload}

# contract-test: direct surface=rest_api assertions=storage.deletion.global-authoritative,storage.files.reference-safe-single-copy,storage.privacy.ciphertext-boundary
@pytest.mark.anyio
async def test_account_inventory_persists_every_non_regulated_object_before_owner_removal() -> None:
    directus = FakeDirectus()

    persisted = await storage_reference_service.persist_account_storage_tombstones(
        directus_service=directus,
        user_id="user-1",
        user_id_hash="hashed-user-1",
        regions=("nbg1", "fsn1", "hel1"),
        now=datetime(2026, 8, 26, tzinfo=timezone.utc),
    )

    assert {
        (row["logical_bucket"], row["object_key"])
        for row in persisted
    } == {
        ("profile_images_private", "profiles/user-1.enc"),
        ("chatfiles", "files/embed.enc"),
        ("chatfiles", "files/upload.enc"),
        ("chatfiles", "embed-versions/one.json"),
        ("cold_archives", "message-pages/one.json.gz"),
        ("cold_archives", "message-pages/large.json"),
        ("cold_archives", "chat-recovery/one.json"),
        ("usage_archives", "usage/archive-1.gz"),
        ("task_archives", "tasks/archive-1.gz"),
        ("workspace_history_archives", "workspace/archive-1.json"),
        ("cold_archives", "cold/chat-1/part-1.json.gz"),
    }
    assert all("user_id" not in row for row in directus.created)
    archive_filters = {
        collection: kwargs["params"]["filter"]
        for collection, kwargs in directus.get_items_calls
        if collection
        in {
            "usage_monthly_chat_summaries",
            "usage_monthly_app_summaries",
            "usage_monthly_api_key_summaries",
            "user_task_archives",
        }
        and "filter" in kwargs["params"]
    }
    assert archive_filters == {
        "usage_monthly_chat_summaries": {
            "user_id_hash": {"_eq": "hashed-user-1"}
        },
        "usage_monthly_app_summaries": {
            "user_id_hash": {"_eq": "hashed-user-1"}
        },
        "usage_monthly_api_key_summaries": {
            "user_id_hash": {"_eq": "hashed-user-1"}
        },
        "user_task_archives": {"hashed_user_id": {"_eq": "hashed-user-1"}},
    }


# contract-test: direct surface=rest_api assertions=storage.deletion.global-authoritative
@pytest.mark.anyio
async def test_account_deletion_fences_chats_before_inventory() -> None:
    directus = FakeDirectus()

    count = await storage_reference_service.fence_account_chats_for_deletion(
        directus_service=directus,
        user_id_hash="hashed-user-1",
    )

    assert count == 1
    assert directus.chats[0]["storage_state"] == "deleting"
    assert directus.chats[0]["archive_version"] == 2
    assert directus.personal_fences[0]["chat_id"] == "chat-1"


# contract-test: direct surface=rest_api assertions=storage.deletion.global-authoritative
@pytest.mark.anyio
async def test_explicit_chat_deletion_fences_archive_publication() -> None:
    directus = FakeDirectus()
    assert await storage_reference_service.fence_chat_for_deletion(
        directus_service=directus, chat_id="chat-1",
    ) is True
    assert directus.chats[0]["storage_state"] == "deleting"
    assert directus.chats[0]["archive_version"] == 2

    directus.chats[0]["storage_state"] = "archiving"
    with pytest.raises(RuntimeError, match="transition"):
        await storage_reference_service.fence_chat_for_deletion(
            directus_service=directus, chat_id="chat-1",
        )


# contract-test: direct surface=rest_api assertions=storage.deletion.global-authoritative
@pytest.mark.anyio
async def test_chat_deletion_waits_for_archiver_lease_before_reference_removal() -> None:
    directus = FakeDirectus()

    async def segments(collection: str, **_kwargs):
        if collection == "chat_message_archive_segments":
            return [{"id": "segment-1", "state": "copying", "lease_until": 200}]
        return []

    directus.get_items = segments
    now = datetime.fromtimestamp(100, tz=timezone.utc)
    with pytest.raises(RuntimeError, match="active or settling"):
        await storage_reference_service.assert_no_active_chat_archive_writer_leases(
            directus_service=directus, chat_id="chat-1", now=now,
        )
    with pytest.raises(RuntimeError, match="active or settling"):
        await storage_reference_service.assert_no_active_chat_archive_writer_leases(
            directus_service=directus, chat_id="chat-1",
            now=datetime.fromtimestamp(289, tz=timezone.utc),
        )
    await storage_reference_service.assert_no_active_chat_archive_writer_leases(
        directus_service=directus, chat_id="chat-1",
        now=datetime.fromtimestamp(290, tz=timezone.utc),
    )


# contract-test: direct surface=rest_api assertions=storage.deletion.global-authoritative
@pytest.mark.anyio
async def test_account_fence_waits_for_active_archive_writer_before_inventory() -> None:
    directus = FakeDirectus()
    original_get_items = directus.get_items

    async def rows(collection: str, **kwargs):
        if collection == "chat_message_archive_segments":
            return [{"id": "segment-1", "state": "copying", "lease_until": 4_102_444_800}]
        return await original_get_items(collection, **kwargs)

    directus.get_items = rows
    with pytest.raises(RuntimeError, match="active or settling"):
        await storage_reference_service.fence_account_chats_for_deletion(
            directus_service=directus, user_id_hash="hashed-user-1",
        )
    assert directus.chats[0]["storage_state"] == "deleting"


# contract-test: direct surface=rest_api assertions=storage.deletion.global-authoritative,storage.privacy.ciphertext-boundary
@pytest.mark.anyio
async def test_account_inventory_decrypts_and_tombstones_legacy_profile_object() -> None:
    directus = FakeDirectus()

    async def legacy_user(_user_id: str, _fields: list[str]) -> dict:
        return {
            "id": "user-1",
            "profile_image_s3_key": None,
            "encrypted_profileimage_url": "vault:v1:legacy-url",
            "vault_key_id": "vault-user-1",
        }

    directus.get_user_fields_direct = legacy_user

    class FakeEncryption:
        async def decrypt_with_user_key(self, _ciphertext: str, _key_id: str) -> str:
            return "https://dev-openmates-profile-images.nbg1.your-objectstorage.com/legacy/avatar.webp"

    persisted = await storage_reference_service.persist_account_storage_tombstones(
        directus_service=directus,
        user_id="user-1",
        user_id_hash="hashed-user-1",
        regions=("nbg1", "fsn1", "hel1"),
        now=datetime(2026, 8, 26, tzinfo=timezone.utc),
        encryption_service=FakeEncryption(),
    )

    legacy = next(row for row in persisted if row["logical_bucket"] == "profile_images_legacy")
    assert legacy["object_key"] == "legacy/avatar.webp"
    assert legacy["purge_states"] == {1: {"nbg1": "pending"}}


# contract-test: supporting surface=rest_api assertions=storage.deletion.global-authoritative
def test_account_task_persists_storage_authority_before_bulk_content_deletion() -> None:
    source = (
        REPO_ROOT / "backend/core/api/app/tasks/user_cache_tasks.py"
    ).read_text(encoding="utf-8")

    reference_preflight = source.index("await assert_no_surviving_account_project_references(")
    owner_preflight = source.index("await load_account_deletable_embed_rows(")
    recovery_preflight = source.index("await assert_no_pending_team_account_recovery(")
    authentication_removal = source.index("# ===== PHASE 1: Authentication Data")
    fence_call = source.index("await fence_account_chats_for_deletion(")
    inventory_call = source.index("await persist_account_storage_tombstones(")
    message_delete = source.index("await delete_account_personal_content(", inventory_call)
    storage_row_delete = source.index(
        "await delete_account_storage_reference_rows(", inventory_call
    )
    activation_call = source.index("await activate_storage_tombstones(", inventory_call)
    user_delete = source.index("await directus_service.delete_user(", inventory_call)

    assert fence_call < inventory_call < message_delete < user_delete
    assert inventory_call < storage_row_delete < activation_call < user_delete
    assert reference_preflight < owner_preflight < recovery_preflight < authentication_removal


# contract-test: supporting surface=rest_api assertions=storage.deletion.global-authoritative
def test_chat_delete_task_prepares_archive_authority_before_content_removal() -> None:
    source = (REPO_ROOT / "backend/core/api/app/tasks/persistence_tasks.py").read_text(encoding="utf-8")
    task = source.split("async def _async_persist_delete_chat(", 1)[1].split("@app.task(", 1)[0]
    fence = task.index("await fence_chat_for_deletion(")
    leases = task.index("await assert_no_active_chat_archive_writer_leases(")
    prepare = task.index("archive_tombstones = await persist_chat_message_archive_tombstones(")
    messages = task.index("await directus_service.chat.delete_all_messages_for_chat(")
    row_delete = task.index("await delete_chat_message_archive_rows(")
    activate = task.index("await activate_storage_tombstones(")
    chat_delete = task.index("await directus_service.chat.persist_delete_chat(")
    assert fence < leases < prepare < messages < row_delete < activate < chat_delete


# contract-test: direct surface=rest_api assertions=storage.deletion.global-authoritative
@pytest.mark.anyio
async def test_failed_storage_reference_row_delete_stops_account_finalization() -> None:
    class FailingDirectus:
        async def get_items(self, collection: str, **_kwargs: object) -> list[dict]:
            if collection == "upload_files":
                return [{"id": "upload-row"}]
            return []

        async def bulk_delete_items(self, _collection: str, _item_ids: list[str]) -> bool:
            return False

    with pytest.raises(RuntimeError, match="upload_files"):
        await storage_reference_service.delete_account_storage_reference_rows(
            directus_service=FailingDirectus(),
            user_id="user-1",
            user_id_hash="hashed-user-1",
        )


# contract-test: direct surface=rest_api assertions=storage.deletion.global-authoritative,storage.privacy.ciphertext-boundary
@pytest.mark.anyio
async def test_account_deletion_removes_persisted_export_jobs_and_parts() -> None:
    class DirectusWithExportRows:
        def __init__(self) -> None:
            self.rows = {
                "account_export_jobs": [{"id": "job-1"}],
                "account_export_parts": [{"id": "part-1"}, {"id": "part-2"}],
            }

        async def get_items(self, collection: str, **_kwargs: object) -> list[dict]:
            return list(self.rows.get(collection, []))

        async def bulk_delete_items(self, collection: str, item_ids: list[str]) -> bool:
            self.rows[collection] = [row for row in self.rows[collection] if row["id"] not in item_ids]
            return True

    directus = DirectusWithExportRows()

    deleted = await storage_reference_service.delete_account_storage_reference_rows(
        directus_service=directus,
        user_id="user-1",
        user_id_hash="hashed-user-1",
    )

    assert deleted["account_export_jobs"] == 1
    assert deleted["account_export_parts"] == 2
    assert directus.rows["account_export_jobs"] == []
    assert directus.rows["account_export_parts"] == []


class _FakeVault:
    """Transit keys behind the real request code."""

    def __init__(self, keys: set[str]) -> None:
        self.keys, self.allowed, self.available = keys, set(), True

    def handle(self, request: httpx.Request) -> httpx.Response:
        if not self.available:
            return httpx.Response(503, json={"errors": ["sealed"]})
        name = request.url.path.split("/keys/")[1]
        key = name.removesuffix("/config")
        if key not in self.keys:
            return httpx.Response(404 if request.method == "GET" else 400, json={"errors": []})
        if name.endswith("/config"):
            self.allowed.add(key)
        elif request.method == "DELETE":
            if key not in self.allowed:
                return httpx.Response(400, json={"errors": ["deletion is not allowed"]})
            self.keys.discard(key)
            return httpx.Response(204)
        return httpx.Response(200, json={"data": {"name": key}})


class _FakeAccounts:
    """Account records as they are left after all content is deleted."""

    base_url = "http://directus.test"

    def __init__(self, rows: dict[str, dict]) -> None:
        self.rows = rows

    async def update_user(self, user_id: str, fields: dict) -> bool:
        self.rows[user_id].update(fields)
        return True

    async def get_user_fields_direct(self, user_id: str, fields: list[str], *, no_cache: bool = False) -> dict:
        return {field: self.rows[user_id].get(field) for field in fields}

    async def delete_user(self, user_id: str, **_kwargs) -> bool:
        del self.rows[user_id]
        return True

    async def _make_api_request(self, _method: str, _url: str, *, params: dict) -> httpx.Response:
        wanted = json.loads(params["filter"])
        conditions = wanted.get("_and", [wanted])
        found = [{"id": user_id} for user_id, row in self.rows.items() if all(
            {"id": user_id, **row}.get(field) == check["_eq"] for condition in conditions for field, check in condition.items())]
        return httpx.Response(200, json={"data": found})


@pytest.fixture
def vault_keys(monkeypatch: pytest.MonkeyPatch):
    # Loaded before the HTTP client is replaced: its modules name the real client type.
    from backend.core.api.app.tasks import user_cache_tasks  # noqa: F401
    from backend.core.api.app.utils import encryption

    vault = _FakeVault({"user_404a", "user_b", "user_active"})
    client = httpx.AsyncClient
    monkeypatch.setattr(encryption.httpx, "AsyncClient",
                        lambda **_kwargs: client(transport=httpx.MockTransport(vault.handle)))
    service = encryption.EncryptionService()
    service.vault_url, service.transit_mount = "http://vault.test", "transit"
    service.vault_token, service._token_valid_until = "synthetic-token", float("inf")
    return vault, service


# contract-test: direct surface=rest_api assertions=storage.deletion.server-key
@pytest.mark.anyio
async def test_account_key_is_gone_after_its_deletion_and_deleting_again_succeeds(vault_keys) -> None:
    """@privacy-promise: cryptographic-erasure"""
    vault, service = vault_keys
    assert await service.delete_user_key("user_b") is True
    assert vault.keys == {"user_404a", "user_active"}
    assert await service.delete_user_key("user_b") is True

    vault.available = False
    assert await service.delete_user_key("user_404a") is False
    assert "user_404a" in vault.keys


# contract-test: direct surface=rest_api assertions=storage.deletion.server-key
@pytest.mark.anyio
async def test_failed_account_key_deletion_is_retried_and_alerts_until_it_works(vault_keys) -> None:
    from backend.core.api.app.tasks import user_cache_tasks

    vault, service = vault_keys
    accounts = _FakeAccounts({
        "deleted": {"status": "active", "vault_key_id": "user_404a"},
        "suspended": {"status": "suspended", "safety_suspension_category": "violence", "vault_key_id": "user_b"},
        "active": {"status": "active", "vault_key_id": "user_active"},
    })
    values: dict[str, object] = {}
    alerts: list[str] = []

    async def remember(key: str, value: object, ttl: int) -> None:
        values[key] = value

    async def recall(key: str) -> object:
        return values.get(key)

    async def nothing(*_args) -> None:
        return None

    async def alert(text: str) -> None:
        alerts.append(text)

    cache = SimpleNamespace(get=recall, set=remember, increment_stat=nothing)

    vault.available = False
    assert await user_cache_tasks._lock_and_destroy_account_key(accounts, service, "deleted") is False
    for _ in range(2):
        assert await user_cache_tasks._retry_account_key_deletions(
            accounts, service, cache, alert) == {"finished": 0, "waiting": 1}
    assert len(alerts) == 1 and "user_404a" not in alerts[0]
    assert accounts.rows["deleted"]["status"] == "suspended"

    vault.available = True
    assert await user_cache_tasks._retry_account_key_deletions(
        accounts, service, cache, alert) == {"finished": 1, "waiting": 0}
    assert vault.keys == {"user_b", "user_active"}
    assert set(accounts.rows) == {"suspended", "active"}


# contract-test: supporting surface=rest_api assertions=storage.deletion.server-key
@pytest.mark.anyio
async def test_account_that_could_not_be_locked_is_locked_later(vault_keys, monkeypatch) -> None:
    from backend.core.api.app.tasks import user_cache_tasks

    vault, service = vault_keys
    accounts = _FakeAccounts({"deleted": {"status": "active", "vault_key_id": "user_b"}})
    working_update = accounts.update_user
    scheduled: list[tuple] = []
    alerts: list[str] = []
    values: dict[str, object] = {}

    async def unavailable(*_args) -> bool:
        return False

    async def remember(key: str, value: object, ttl: int) -> None:
        values[key] = value

    async def recall(key: str) -> object:
        return values.get(key)

    async def alert(text: str) -> None:
        alerts.append(text)

    cache = SimpleNamespace(get=recall, set=remember)
    monkeypatch.setattr(user_cache_tasks.app, "send_task", lambda name, **kwargs: scheduled.append((name, kwargs["args"])))

    accounts.update_user = unavailable
    assert await user_cache_tasks._lock_and_destroy_account_key(accounts, service, "deleted") is False
    assert scheduled == [("account_keys.lock_record", ["deleted"])]
    assert "user_b" in vault.keys
    assert await user_cache_tasks._retry_account_record_lock(accounts, service, cache, alert, user_id="deleted") is False
    assert len(alerts) == 1

    accounts.update_user = working_update
    assert await user_cache_tasks._retry_account_record_lock(accounts, service, cache, alert, user_id="deleted") is True
    assert accounts.rows["deleted"]["status"] == "suspended"

    accounts.update_user = unavailable
    assert await user_cache_tasks._retry_account_record_lock(accounts, service, cache, alert, user_id="gone") is True


# contract-test: supporting surface=rest_api assertions=storage.deletion.server-key
def test_account_record_is_deleted_only_after_its_key_and_retries_are_scheduled() -> None:
    from backend.core.api.app.tasks.celery_config import app

    source = (REPO_ROOT / "backend/core/api/app/tasks/user_cache_tasks.py").read_text(encoding="utf-8")
    destroyed = source.index("key_destroyed = await _lock_and_destroy_account_key(")
    guard = source.index("if not key_destroyed:", destroyed)
    assert guard < source.index("success = await directus_service.delete_user(", destroyed)
    assert any(entry["task"] == "account_keys.retry_deletions" for entry in app.conf.beat_schedule.values())
