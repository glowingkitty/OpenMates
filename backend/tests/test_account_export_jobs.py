"""Account Export V1 backend contract tests.

Purpose: prove the resumable job contract before CLI, SDK, web, or Apple work.
Architecture: docs/specs/account-export-v1/spec.yml.
Security: personal exports must exclude team data and reusable credentials.
Privacy: last_export_at changes only after complete or accepted partial exports.
Run: python3 -m pytest backend/tests/test_account_export_jobs.py
"""

from __future__ import annotations

import hashlib
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from backend.core.api.app.services import sub_chat_orchestration_service
from backend.core.api.app.services.account_export_service import (
    AccountExportFilterError,
    AccountExportService,
)


class FakeDirectusService:
    def __init__(self) -> None:
        self.collections: dict[str, list[dict]] = {
            "chats": [
                {
                    "id": "personal-chat",
                    "hashed_user_id": _hash("user-1"),
                    "hashed_team_id": None,
                    "anonymous_encrypted_chat_key": "anonymous-wrapped-chat-key",
                    "encrypted_chat_key": "wrapped-chat-key",
                    "chat_key_wrappers": {"device-1": "wrapped-key"},
                    "shared_encrypted_chat_key": "shared-wrapped-chat-key",
                },
                {"id": "team-chat", "hashed_user_id": _hash("user-1"), "hashed_team_id": "team-hash"},
            ],
            "messages": [
                {"id": "message-1", "client_message_id": "msg-1", "chat_id": "personal-chat", "encrypted_content": "ciphertext-1"},
                {"id": "message-2", "client_message_id": "msg-2", "chat_id": "personal-chat", "encrypted_content": "ciphertext-2"},
                {"id": "team-message", "client_message_id": "msg-team", "chat_id": "team-chat", "encrypted_content": "team"},
            ],
            "embeds": [
                {
                    "id": "embed-row-1",
                    "embed_id": "embed-1",
                    "hashed_user_id": _hash("user-1"),
                    "hashed_chat_id": _hash("personal-chat"),
                    "status": "finished",
                    "s3_file_keys": [{"bucket": "chatfiles", "key": "user-1/embed-1/original.bin"}],
                },
                {"id": "team-embed", "embed_id": "embed-team", "hashed_user_id": _hash("user-1"), "hashed_team_id": "team-hash"},
            ],
            "upload_files": [
                {
                    "id": "upload-1",
                    "embed_id": "embed-1",
                    "user_id": "user-1",
                    "original_filename": "export-test.pdf",
                    "files_metadata": {"original": {"s3_key": "user-1/embed-1/original.bin", "size_bytes": 123}},
                    "aes_key": "raw-upload-key",
                    "vault_wrapped_aes_key": "vault-wrapped-upload-key",
                },
            ],
            "projects": [{"id": "project-row-1", "project_id": "project-1", "hashed_user_id": _hash("user-1"), "hashed_team_id": None}],
            "user_tasks": [{"id": "task-row-1", "task_id": "task-1", "hashed_user_id": _hash("user-1"), "hashed_team_id": None}],
            "user_task_archives": [{"id": "task-archive-1", "hashed_user_id": _hash("user-1"), "archive_s3_key": "task-archives/hash/tasks.json.gz", "task_count": 1}],
            "user_plans": [{"id": "plan-row-1", "plan_id": "plan-1", "hashed_user_id": _hash("user-1"), "hashed_team_id": None}],
            "workflows": [{"id": "workflow-row-1", "workflow_id": "workflow-1", "hashed_user_id": _hash("user-1"), "hashed_team_id": None}],
            "workflow_runs": [{"id": "workflow-run-row-1", "run_id": "run-1", "workflow_id": "workflow-1", "hashed_user_id": _hash("user-1")}],
            "usage": [{"id": "usage-1", "user_id_hash": _hash("user-1"), "hashed_team_id": None, "encrypted_model_used": "usage-ciphertext"}],
            "usage_monthly_chat_summaries": [{"id": "usage-archive-1", "user_id_hash": _hash("user-1"), "year_month": "2026-01", "is_archived": True, "archive_s3_key": "usage-archives/hash/2026-01/usage.json.gz"}],
            "invoices": [{
                "id": "invoice-1",
                "user_id_hash": _hash("user-1"),
                "encrypted_s3_object_key": "v1-object",
                "encrypted_aes_key": "v1-key",
                "encrypted_filename": "v1-name",
                "aes_nonce": "v1-nonce",
            }],
            "invoice_ciphertext_versions": [{
                "id": "invoice-version-2",
                "invoice_id": "invoice-1",
                "user_id_hash": _hash("user-1"),
                "version_number": 2,
                "verified_at": "2026-08-03T00:00:00Z",
                "encrypted_s3_object_key": "v2-object",
                "encrypted_aes_key": "v2-key",
                "encrypted_filename": "v2-name",
                "aes_nonce": "v2-nonce",
            }],
            "user_app_settings_and_memories": [{"id": "memory-1", "hashed_user_id": _hash("user-1"), "hashed_team_id": None}],
        }
        self.updated_users: list[tuple[str, dict]] = []

    async def get_items(self, collection: str, params: dict | None = None):
        rows = list(self.collections.get(collection, []))
        filters = (params or {}).get("filter") or {}
        for field, condition in filters.items():
            if isinstance(condition, dict) and "_eq" in condition:
                rows = [row for row in rows if row.get(field) == condition["_eq"]]
            if isinstance(condition, dict) and condition.get("_null") is True:
                rows = [row for row in rows if row.get(field) is None]
            if isinstance(condition, dict) and "_in" in condition:
                rows = [row for row in rows if row.get(field) in condition["_in"]]
        return rows

    async def get_user(self, user_id: str):
        return {
            "id": user_id,
            "email": "person@example.invalid",
            "first_name": "Test",
            "last_name": "User",
            "password": "password-hash",
            "vault_key_id": "vault-key-id",
            "last_export_at": None,
            "terms_accepted_at": "2026-01-01T00:00:00Z",
            "privacy_policy_accepted_at": "2026-01-01T00:00:00Z",
        }

    async def update_user(self, user_id: str, payload: dict) -> None:
        self.updated_users.append((user_id, payload))


def _hash(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


# contract-test: supporting surface=rest_api assertions=contracts.project.encrypted-embed,storage.export.persisted-bounded-complete,storage.privacy.ciphertext-boundary
@pytest.mark.asyncio
async def test_project_export_includes_scoped_specification_history_without_wrapped_keys():
    directus = FakeDirectusService()
    base = {"hashed_user_id": _hash("user-1"), "hashed_team_id": None, "home_project_hash": _hash("project-1")}
    directus.collections["user_specifications"] = [
        {**base, "id": "spec-1", "key_wrappers": [{"encrypted_specification_key": "wrapped-secret"}], "encrypted_title": "cipher-title"},
        {**base, "id": "team-spec", "hashed_team_id": "team-hash"},
        {**base, "id": "foreign-project-spec", "home_project_hash": _hash("another-project")},
    ]
    directus.collections["user_specification_revisions"] = [{**base, "id": "revision-1", "encrypted_specification_document": "cipher-document"}]
    service = AccountExportService(directus_service=directus)
    job = await service.start_export(user_id="user-1", domains=["projects"])
    parts = [part["payload"] for part in job["chunks"]]
    heads = next(part["items"] for part in parts if part["source"] == "user_specifications")
    revisions = next(part["items"] for part in parts if part["source"] == "user_specification_revisions")
    assert [row["id"] for row in heads] == ["spec-1"]
    assert "key_wrappers" not in heads[0]
    assert revisions[0]["encrypted_specification_document"] == "cipher-document"


# contract-test: direct surface=rest_api assertions=storage.export.persisted-bounded-complete,storage.privacy.ciphertext-boundary
@pytest.mark.asyncio
async def test_start_export_creates_resumable_job_without_updating_last_export_at() -> None:
    directus = FakeDirectusService()
    service = AccountExportService(directus_service=directus)

    job = await service.start_export(user_id="user-1")

    assert job["status"] == "queued"
    assert job["selected_domains"] == service.default_domains
    assert job["default_domains"] == service.default_domains
    assert job["progress"]["total_domains"] == len(service.default_domains)
    chunk_domains = list(dict.fromkeys(chunk["domain"] for chunk in job["chunks"]))
    assert chunk_domains == service.default_domains
    assert directus.updated_users == []


# contract-test: direct surface=rest_api assertions=storage.export.persisted-bounded-complete,storage.privacy.ciphertext-boundary
@pytest.mark.asyncio
async def test_deferred_start_returns_before_chunks_are_materialized() -> None:
    service = AccountExportService(directus_service=FakeDirectusService())

    job = await service.start_export(user_id="user-1", build_immediately=False)

    assert job["status"] == "queued"
    assert job["chunks"] == []
    assert job["domain_results"] == {}

    ready = await service.build_export(user_id="user-1", export_id=job["export_id"])

    assert ready["status"] == "ready"
    assert list(dict.fromkeys(chunk["domain"] for chunk in ready["chunks"])) == service.default_domains
    assert ready["progress"]["total_parts"] == len(ready["chunks"])
    assert ready["domain_results"]["chats"]["status"] == "ready"


# contract-test: direct surface=rest_api assertions=storage.export.persisted-bounded-complete,storage.privacy.ciphertext-boundary
@pytest.mark.asyncio
async def test_manifest_excludes_team_scoped_rows_and_counts_defaults() -> None:
    service = AccountExportService(directus_service=FakeDirectusService())

    job = await service.start_export(user_id="user-1", domains=["chats", "usage", "memories_app_settings"])
    manifest = await service.get_manifest(user_id="user-1", export_id=job["export_id"])

    assert manifest["domains"]["chats"]["count"] == 1
    assert manifest["domains"]["usage"]["count"] == 1
    assert manifest["domains"]["memories_app_settings"]["count"] == 1
    assert manifest["excluded"]["team_data"] == "personal_export_excludes_team_scoped_rows"


# contract-test: direct surface=rest_api assertions=storage.export.persisted-bounded-complete,storage.privacy.ciphertext-boundary
@pytest.mark.asyncio
async def test_billing_export_selects_latest_verified_invoice_ciphertext() -> None:
    service = AccountExportService(directus_service=FakeDirectusService())

    job = await service.start_export(user_id="user-1", domains=["billing_invoices"])
    chunk = await service.get_chunk(
        user_id="user-1",
        export_id=job["export_id"],
        chunk_id="billing_invoices-0001",
    )

    assert chunk["payload"]["source"] == "invoices+invoice_ciphertext_versions"
    assert chunk["payload"]["items"][0]["id"] == "invoice-1"
    assert chunk["payload"]["items"][0]["ciphertext_version_number"] == 2
    assert "encrypted_s3_object_key" not in chunk["payload"]["items"][0]
    assert "encrypted_aes_key" not in chunk["payload"]["items"][0]


# contract-test: direct surface=rest_api assertions=storage.export.persisted-bounded-complete,storage.privacy.ciphertext-boundary
@pytest.mark.asyncio
async def test_default_export_materializes_all_default_domains() -> None:
    service = AccountExportService(directus_service=FakeDirectusService())

    job = await service.start_export(user_id="user-1")
    manifest = await service.get_manifest(user_id="user-1", export_id=job["export_id"])

    for domain in service.default_domains:
        assert manifest["domains"][domain]["status"] == "ready"
        assert manifest["domains"][domain]["source"] != "not_yet_materialized"
    assert manifest["domains"]["chats"]["count"] == 1
    assert manifest["domains"]["embeds"]["count"] == 1
    assert manifest["domains"]["referenced_uploads"]["count"] == 1
    assert manifest["domains"]["projects"]["count"] == 1
    assert manifest["domains"]["tasks"]["count"] == 1
    assert manifest["domains"]["plans"]["count"] == 1
    assert manifest["domains"]["workflows_runs"]["count"] == 2
    assert manifest["domains"]["profile_account_settings"]["count"] == 1
    assert manifest["domains"]["compliance_consent_history"]["count"] == 1


# contract-test: direct surface=rest_api assertions=storage.export.persisted-bounded-complete,storage.privacy.ciphertext-boundary
@pytest.mark.asyncio
async def test_export_payload_includes_related_messages_embeds_uploads_and_s3_references() -> None:
    service = AccountExportService(directus_service=FakeDirectusService())

    job = await service.start_export(user_id="user-1")
    chunks = await service.list_chunks(user_id="user-1", export_id=job["export_id"])
    by_domain = {chunk["domain"]: chunk["payload"] for chunk in chunks}

    chat = by_domain["chats"]["items"][0]
    assert [message["client_message_id"] for message in chat["messages"]] == ["msg-1", "msg-2"]
    assert chat["embeds"][0]["embed_id"] == "embed-1"
    assert by_domain["embeds"]["items"][0]["embed_id"] == "embed-1"
    referenced_upload = by_domain["referenced_uploads"]["items"][0]
    assert referenced_upload["embed_id"] == "embed-1"
    assert referenced_upload["s3_objects"] == [{"bucket": "chatfiles", "key": "user-1/embed-1/original.bin", "size_bytes": 123}]
    assert by_domain["usage"]["archives"] == [{"archive_s3_key": "usage-archives/hash/2026-01/usage.json.gz", "year_month": "2026-01"}]
    assert by_domain["tasks"]["archives"] == [{"archive_s3_key": "task-archives/hash/tasks.json.gz", "task_count": 1}]


# contract-test: direct surface=rest_api assertions=storage.export.persisted-bounded-complete
@pytest.mark.asyncio
async def test_start_export_rejects_unsupported_domain_filters() -> None:
    service = AccountExportService(directus_service=FakeDirectusService())

    with pytest.raises(AccountExportFilterError):
        await service.start_export(
            user_id="user-1",
            domains=["billing_invoices"],
            filters={"billing_invoices": {"from": "2026-01-01"}},
        )


# contract-test: direct surface=rest_api assertions=storage.export.persisted-bounded-complete
@pytest.mark.asyncio
async def test_partial_export_requires_explicit_acceptance_for_last_export_at() -> None:
    directus = FakeDirectusService()
    service = AccountExportService(directus_service=directus)
    job = await service.start_export(user_id="user-1", domains=["chats"])

    partial = await service.record_domain_failure(
        user_id="user-1",
        export_id=job["export_id"],
        domain="chats",
        item_id="chat-missing-key",
        reason="missing_key_material",
    )
    assert partial["status"] == "partial"
    assert directus.updated_users == []

    accepted = await service.accept_partial(user_id="user-1", export_id=job["export_id"])

    assert accepted["status"] == "partial_accepted"
    assert directus.updated_users[0][0] == "user-1"
    assert "last_export_at" in directus.updated_users[0][1]


# contract-test: direct surface=rest_api assertions=storage.export.persisted-bounded-complete,storage.privacy.ciphertext-boundary
@pytest.mark.asyncio
async def test_download_chunks_never_emit_forbidden_secret_fields() -> None:
    service = AccountExportService(directus_service=FakeDirectusService())
    job = await service.start_export(user_id="user-1", domains=["chats", "usage", "connected_account_overview"])

    chunks = await service.list_chunks(user_id="user-1", export_id=job["export_id"])
    serialized = repr(chunks).lower()

    for forbidden in (
        "refresh_token",
        "access_token",
        "api_key",
        "password_hash",
        "totp",
        "private_key",
        "anonymous_encrypted_chat_key",
        "encrypted_chat_key",
        "chat_key_wrappers",
        "shared_encrypted_chat_key",
        "encrypted_model_used",
        "anonymous-wrapped-chat-key",
        "wrapped-chat-key",
        "shared-wrapped-chat-key",
        "usage-ciphertext",
    ):
        assert forbidden not in serialized


# contract-test: direct surface=rest_api assertions=chat-awareness.consent.no-implicit-discovery,storage.export.persisted-bounded-complete
@pytest.mark.asyncio
async def test_profile_export_carries_the_stored_consent_and_fails_when_it_cannot_be_read(monkeypatch) -> None:
    service = AccountExportService(directus_service=SimpleNamespace(
        get_user=AsyncMock(return_value={"id": "user-1", "username": "alice"})))
    consent = {"state": "declined", "orchestrator_chat_id": "44444444-4444-4444-8444-444444444444", "decided_at": 1}
    post = AsyncMock(return_value=SimpleNamespace(status_code=200, json=lambda: consent))
    monkeypatch.setattr(sub_chat_orchestration_service, "_orchestration_backend", lambda: SimpleNamespace(post=post))
    assert (await service._safe_profile_payload(user_id="user-1"))["orchestrator_consent"] == consent
    # Asked with the part switched off: a stored decision is still the person's own data.
    assert post.await_args.kwargs["json"] == {
        "enabled": False, "user_id": "user-1", "operation": {"name": "export_consent"}}

    post.return_value = SimpleNamespace(status_code=200, json=lambda: None)
    assert "orchestrator_consent" not in await service._safe_profile_payload(user_id="user-1")

    post.return_value = SimpleNamespace(status_code=503)
    with pytest.raises(RuntimeError):
        await service._safe_profile_payload(user_id="user-1")
