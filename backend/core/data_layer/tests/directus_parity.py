"""Compare both inspiration defaults adapters against the same isolated Postgres."""

import argparse
import asyncio
import hashlib
import json
import math
import os
from pathlib import Path
import statistics
import sys
import time

import httpx

from adapter_fixture import load_adapter
from app_analytics_parity import seed_app_analytics, verify_app_analytics
from chat_preferences_parity import verify_chat_preferences
from health_events_parity import seed_health_events, verify_health_events
from reminders_parity import seed_reminders, verify_reminders
from upload_image_index_parity import verify_upload_image_index
from user_existence_parity import verify_user_existence

from backend.core.api.app.services.directus.onboarding_usecase_methods import (
    OnboardingUsecaseMethods,
    create_onboarding_usecase_writer,
)
from backend.core.api.app.services.inspiration_data_client import (
    create_inspiration_audit_client,
    create_inspiration_counter_client,
    create_inspiration_data_client,
    create_inspiration_pool_writer,
    create_inspiration_write_client,
    create_user_inspirations_open_writer,
    create_user_inspirations_reader,
    create_user_inspirations_writer,
)
from backend.core.directus.setup import setup_schemas

ROOT = Path(__file__).resolve().parents[4]
COLLECTION = "daily_inspiration_defaults"
POOL_COLLECTION = "daily_inspiration_pool"
USER_COLLECTION = "user_daily_inspirations"
USECASE_COLLECTION = "onboarding_usecases"
PREFERENCE_COLLECTION = "user_chat_preferences"
UPLOAD_COLLECTION = "upload_files"
DAY = "2026-01-03"
FIXTURE_VIDEO_ID = "fixture-v01"
INTERNAL_PATH = "/internal/v1/inspiration-defaults"
OWNER_IDS = ("fixture-inspiration-owner", "fixture-other-owner")
FIRST_GENERATION = 1767398400


class DirectusRead:
    """Issue the selected collection, filter, sort and limit over real Directus HTTP."""

    def __init__(self, client: httpx.AsyncClient):
        self.client = client

    async def get_items(self, name: str, params: dict, *, admin_required: bool = False) -> list:
        assert name in {COLLECTION, POOL_COLLECTION, USER_COLLECTION}
        assert admin_required == (name != USER_COLLECTION)
        params = dict(params)
        if "filter" in params:
            params["filter"] = json.dumps(params["filter"])
        if isinstance(params.get("sort"), list):
            params["sort"] = ",".join(params["sort"])
        if isinstance(params.get("fields"), list):
            params["fields"] = ",".join(params["fields"])
        response = await self.client.get(f"/items/{name}", params=params)
        response.raise_for_status()
        return response.json()["data"]

    async def create_item(self, name: str, payload: dict) -> tuple[bool, dict]:
        assert name in {COLLECTION, POOL_COLLECTION, USER_COLLECTION, USECASE_COLLECTION}
        response = await self.client.post(f"/items/{name}", json=payload)
        response.raise_for_status()
        return True, response.json()["data"]

    async def delete_item(self, name: str, item_id: str) -> bool:
        assert name in {COLLECTION, POOL_COLLECTION, USER_COLLECTION}
        response = await self.client.delete(f"/items/{name}/{item_id}")
        response.raise_for_status()
        return True

    async def update_item(self, name: str, item_id: str, payload: dict, *, admin_required: bool = False) -> dict:
        assert name in {POOL_COLLECTION, USER_COLLECTION}
        assert admin_required == (name == POOL_COLLECTION)
        response = await self.client.patch(f"/items/{name}/{item_id}", json=payload)
        response.raise_for_status()
        return response.json()["data"]


def configure_schema() -> None:
    """Create the pilot table with the checked-in setup and seed through Directus."""
    setup_schemas.CMS_URL = os.environ["OM_PARITY_DIRECTUS_URL"]
    token = setup_schemas.login()
    assert token
    for collection in (
        COLLECTION, POOL_COLLECTION, USER_COLLECTION, USECASE_COLLECTION, PREFERENCE_COLLECTION, UPLOAD_COLLECTION,
        "chats", "drafts", "chat_call_cleanup_candidates", "chat_recovery_account_fences", "chat_recovery_chat_deletion_fences",
    ):
        schema = ROOT / f"backend/core/directus/schemas/{collection}.yml"
        ok, _ = setup_schemas.create_collection(token, schema)
        assert ok
    headers = {"Authorization": f"Bearer {token}"}
    with httpx.Client(base_url=setup_schemas.CMS_URL, headers=headers, trust_env=False) as client:
        seed_health_events(client, token)
        seed_app_analytics(client, token)
        seed_reminders(client, token)
        for language, count in (("en", 56), ("de", 2)):
            for position in range(count):
                client.post(f"/items/{POOL_COLLECTION}", json={
                    "language": language,
                    "phrase": "How do tides work? 🌊",
                    "title": None,
                    "category": "general_knowledge",
                    "content_type": "video" if language == "en" and position == 0 else "wiki",
                    "youtube_id": FIXTURE_VIDEO_ID if language == "en" and position == 0 else None,
                    "wiki_metadata": json.dumps({"page": "Tide", "language": language}),
                    "generated_at": 1767398400 + position,
                    "created_at": "2026-01-03T00:00:00+00:00",
                }).raise_for_status()
        for day, language, count in ((DAY, "en", 12), (DAY, "de", 1), ("2026-01-02", "en", 3)):
            for position in range(count, 0, -1):
                response = client.post(f"/items/{COLLECTION}", json={
                    "date": day,
                    "language": language,
                    "position": position,
                    "pool_entry_id": f"00000000-0000-4000-8000-{position:012d}",
                    "phrase": "How do tides work? 🌊",
                    "title": None,
                    "category": "general_knowledge",
                    "content_type": "wiki",
                    "wiki_metadata": json.dumps({"page": "Tide", "language": language}),
                    "follow_up_suggestions": '["When is high tide?"]',
                    "generated_at": 1767398400,
                    "created_at": "2026-01-03T00:00:00+00:00",
                })
                response.raise_for_status()
        for owner_index, owner_id in enumerate(OWNER_IDS):
            owner_hash = hashlib.sha256(owner_id.encode()).hexdigest()
            response = client.post(f"/items/{USER_COLLECTION}", json=[
                {
                    "hashed_user_id": owner_hash,
                    "daily_inspiration_id": f"bbbbbbbb-1111-4000-800{owner_index}-{position:012d}",
                    "encrypted_phrase": f"opaque-{owner_index}-{position}+/=🔒",
                    "encrypted_title": None if position == 0 else "opaque-title",
                    "encrypted_follow_up_suggestions": "opaque-suggestions==",
                    "content_type": "wiki",
                    "generated_at": FIRST_GENERATION + position,
                    "is_opened": position == 1,
                    "created_at": FIRST_GENERATION + position,
                }
                for position in range(34 if owner_index == 0 else 2)
            ])
            response.raise_for_status()


async def verify_internal_access() -> None:
    """Reject missing and wrong credentials, invalid inputs and writes."""
    token = os.environ["OPENMATES_DATA_INSPIRATIONS_TOKEN"]
    headers = {"Authorization": f"Bearer {token}"}
    async with httpx.AsyncClient(base_url=os.environ["OPENMATES_DATA_URL"], trust_env=False) as client:
        params = {"date": DAY, "language": "en"}
        assert (await client.get(INTERNAL_PATH, params=params)).status_code == 401
        wrong = {"Authorization": "Bearer " + "0" * 64}
        assert (await client.get(INTERNAL_PATH, params=params, headers=wrong)).status_code == 401
        bad = {"date": "2026-02-31", "language": "en"}
        assert (await client.get(INTERNAL_PATH, params=bad, headers=headers)).status_code == 400
        assert (await client.post(INTERNAL_PATH, headers=headers)).status_code == 405
        pool = "/internal/v1/inspiration-pool"
        assert (await client.get(pool, params={"language": "en", "limit": 500})).status_code == 401
        assert (await client.get(pool, params={"language": "en", "limit": 501}, headers=headers)).status_code == 400
        assert (await client.get(pool + "/languages")).status_code == 401
        lookup = pool + "/by-video"
        assert (await client.get(lookup, params={"youtube_id": FIXTURE_VIDEO_ID})).status_code == 401
        assert (
            await client.get(lookup, params={"youtube_id": "x" * 256}, headers=headers)
        ).status_code == 400
        for path in (INTERNAL_PATH + "/audit", pool + "/audit"):
            assert (await client.get(path, params={"limit": 1})).status_code == 401
            assert (await client.get(path, params={"limit": 501}, headers=headers)).status_code == 400
        health = INTERNAL_PATH + "/health"
        assert (await client.get(health, params={"date": DAY})).status_code == 401
        assert (await client.get(health, params={"date": "2026-02-31"}, headers=headers)).status_code == 400


async def verify_adapter_failure(adapter) -> None:
    """Keep the caller's empty-result contract when the Rust workload token is rejected."""
    valid_token = os.environ["OPENMATES_DATA_INSPIRATIONS_TOKEN"]
    os.environ["OPENMATES_DATA_INSPIRATIONS_TOKEN"] = "0" * 64
    try:
        client = create_inspiration_data_client()
        assert client is not None
        async with client:
            rejected = adapter(None, client)
            assert await rejected.get_defaults_for_date(DAY, "en") == []
    finally:
        os.environ["OPENMATES_DATA_INSPIRATIONS_TOKEN"] = valid_token


async def verify_replacement(adapter, directus: DirectusRead, reader: httpx.AsyncClient, entries: list[dict]) -> None:
    """Compare successful writes and exercise scoped authorization, rollback and concurrency."""
    os.environ["OPENMATES_INSPIRATION_DEFAULTS_WRITE_BACKEND"] = "rust"
    writer = create_inspiration_write_client()
    assert writer is not None
    valid = entries[:2]
    reference_day, candidate_day = "2026-01-05", "2026-01-06"
    old = adapter(directus)
    async with writer:
        new = adapter(None, reader, writer)
        assert await old.set_defaults_for_date(reference_day, "en", valid[:1]) == 1
        assert await new.set_defaults_for_date(candidate_day, "en", valid[:1]) == 1
        assert await old.set_defaults_for_date(reference_day, "en", valid) == 2
        assert await new.set_defaults_for_date(candidate_day, "en", valid) == 2
        old_rows = await old.get_defaults_for_date(reference_day, "en")
        committed = await new.get_defaults_for_date(candidate_day, "en")
        generated = {"id", "date", "created_at"}
        assert len(committed) == len(old_rows) == 2
        assert [
            {key: value for key, value in row.items() if key not in generated} for row in committed
        ] == [{key: value for key, value in row.items() if key not in generated} for row in old_rows]

        # An invalid UUID fails inside the transaction after the old set was locked.
        bad = {**valid[1], "id": "invalid-uuid"}
        assert await new.set_defaults_for_date(candidate_day, "en", [valid[0], bad]) == 0
        assert await new.get_defaults_for_date(candidate_day, "en") == committed
        assert await old.get_defaults_for_date(reference_day, "en") == old_rows

        replacement = "/internal/v1/inspiration-defaults/replace"
        request = {"date": candidate_day, "language": "en", "entries": []}
        assert (await reader.post(replacement, json=request)).status_code == 401
        assert (await writer.get(INTERNAL_PATH, params={"date": candidate_day, "language": "en"})).status_code == 401
        assert (await writer.post(replacement, json={**request, "date": DAY})).status_code == 409

        reversed_entries = valid[::-1]
        assert await asyncio.gather(
            new.set_defaults_for_date(candidate_day, "en", valid),
            new.set_defaults_for_date(candidate_day, "en", reversed_entries),
        ) == [2, 2]
        rows = await new.get_defaults_for_date(candidate_day, "en")
        assert [row["position"] for row in rows] == [1, 2]
        assert [row["pool_entry_id"] for row in rows] in (
            [row["id"] for row in valid], [row["id"] for row in reversed_entries],
        )
        await verify_retention(old, new, directus, reader, writer, reference_day, candidate_day)


async def verify_retention(old, new, directus, reader, writer, yesterday: str, today: str) -> None:
    """Re-seed expired synthetic rows to compare both retention operations."""
    retention = "/internal/v1/inspiration-defaults/prune"
    assert (await reader.post(retention, json={"keep_date": today})).status_code == 401
    assert (await writer.post(retention, json={"keep_date": "2026-02-31"})).status_code == 422
    expired = await directus.get_items(
        COLLECTION, {"filter": {"date": {"_nin": [today, yesterday]}}, "limit": 500},
        admin_required=True,
    )
    kept = [
        await old.get_defaults_for_date(day, "en")
        for day in (yesterday, today)
    ]
    assert expired and all(kept)
    assert await old.delete_old_defaults(today) == len(expired)
    for row in expired:
        await directus.create_item(COLLECTION, {key: value for key, value in row.items() if key != "id"})
    assert await new.delete_old_defaults(today) == len(expired)
    assert await new.delete_old_defaults(today) == 0
    assert [await new.get_defaults_for_date(day, "en") for day in (yesterday, today)] == kept


async def verify_audit_removals(
    defaults_adapter, pool_adapter, directus: DirectusRead, reader: httpx.AsyncClient,
) -> None:
    """Audit deletion can remove one identified row from either inspiration table."""
    os.environ["OPENMATES_INSPIRATION_AUDIT_DELETE_BACKEND"] = "rust"
    auditor = create_inspiration_audit_client()
    assert auditor is not None
    async with auditor:
        pairs = (
            (defaults_adapter(directus), defaults_adapter(None, reader, audit_client=auditor), INTERNAL_PATH),
            (pool_adapter(directus), pool_adapter(None, reader, auditor), "/internal/v1/inspiration-pool"),
        )
        for legacy, current, path in pairs:
            before = await legacy.get_audit_entries()
            old_id, new_id = (row["id"] for row in before[:2])
            delete_path = path + "/audit/delete"
            assert (await reader.post(delete_path, json={"id": new_id})).status_code == 401
            assert (await auditor.get(path + "/audit", params={"limit": 1})).status_code == 401
            assert (await auditor.post(delete_path, json={"id": "invalid-uuid"})).status_code == 422
            assert await legacy.delete_audit_entry(old_id)
            assert await current.delete_audit_entry(new_id)
            assert not await current.delete_audit_entry(new_id)
            expected = [row for row in before if row["id"] not in {old_id, new_id}]
            assert await legacy.get_audit_entries() == expected
            assert await current.get_audit_entries() == expected


def process_rss(pid: int) -> int:
    """Measure resident bytes for the named process on the Linux runner."""
    for line in Path(f"/proc/{pid}/status").read_text().splitlines():
        if line.startswith("VmRSS:"):
            return int(line.split()[1]) * 1024
    raise RuntimeError("The isolated service process did not report resident memory")


async def verify_interactions(pool_adapter, directus: DirectusRead, reader: httpx.AsyncClient, video: dict) -> None:
    """Compare increments from a null count and prove concurrent writes accumulate."""
    os.environ["OPENMATES_INSPIRATION_COUNTER_BACKEND"] = "rust"
    counter = create_inspiration_counter_client()
    assert counter is not None
    old = pool_adapter(directus)
    row_id = video["id"]
    await directus.update_item(POOL_COLLECTION, row_id, {"interaction_count": None}, admin_required=True)
    assert await old.increment_interaction(row_id)
    assert await old.increment_interaction_by_youtube_id(FIXTURE_VIDEO_ID)
    expected = await old._get_by_youtube_id(FIXTURE_VIDEO_ID)
    assert expected["interaction_count"] == 2
    await directus.update_item(POOL_COLLECTION, row_id, {"interaction_count": None}, admin_required=True)

    async with counter:
        new = pool_adapter(None, reader, counter_client=counter)
        assert await new.increment_interaction(row_id)
        assert await new.increment_interaction_by_youtube_id(FIXTURE_VIDEO_ID)
        assert await new._get_by_youtube_id(FIXTURE_VIDEO_ID) == expected
        missing_row = "00000000-0000-4000-8000-000000000000"
        assert await old.increment_interaction(missing_row) is await new.increment_interaction(missing_row) is False
        assert await old.increment_interaction_by_youtube_id("missing-v01") is False
        assert await new.increment_interaction_by_youtube_id("missing-v01") is False
        path = "/internal/v1/inspiration-pool/increment"
        assert (await reader.post(path, json={"by": "row", "id": row_id})).status_code == 401
        assert (await counter.post(path, json={"by": "row", "id": "invalid-uuid"})).status_code == 422
        assert (await counter.post(path, json={"by": "video", "id": "x" * 256})).status_code == 422
        assert (await counter.post(
            "/internal/v1/inspiration-pool/audit/delete", json={"id": row_id}
        )).status_code == 401
        assert await asyncio.gather(
            new.increment_interaction(row_id),
            new.increment_interaction_by_youtube_id(FIXTURE_VIDEO_ID),
        ) == [True, True]
        assert (await new._get_by_youtube_id(FIXTURE_VIDEO_ID))["interaction_count"] == 4


async def verify_pool_writes(pool_adapter, directus: DirectusRead, reader: httpx.AsyncClient) -> None:
    """Compare inserted records and cap results, then race two same-video inserts."""
    os.environ["OPENMATES_INSPIRATION_POOL_WRITE_BACKEND"] = "rust"
    writer = create_inspiration_pool_writer()
    assert writer is not None
    old = pool_adapter(directus)
    candidate = {
        "language": "en", "phrase": "How do tides work?", "title": "Tides",
        "assistant_response": "Water moves with the Moon's gravity.",
        "category": "general_knowledge", "content_type": "wiki", "generated_at": 1767398500,
        "wiki_metadata": {"page": "Tide"}, "follow_up_suggestions": ["When is high tide?"],
    }

    async with writer:
        new = pool_adapter(None, reader, pool_writer=writer)
        old_row = await old.add_to_pool(youtube_id=None, **candidate)
        new_row = await new.add_to_pool(youtube_id=None, **candidate)
        assert old_row and new_row and new_row["id"] != old_row["id"]
        assert {k: v for k, v in old_row.items() if k not in {"id", "created_at"}} == {
            k: v for k, v in new_row.items() if k not in {"id", "created_at"}
        }

        video = {**candidate, "youtube_id": "legacy-video-fixture-01", "content_type": "video"}
        first, second = await asyncio.gather(new.add_to_pool(**video), new.add_to_pool(**video))
        assert first is not None and second == first
        assert await old.add_to_pool(**video) == first

        path = "/internal/v1/inspiration-pool"
        assert (await reader.post(path + "/add", json={})).status_code == 401
        assert (await reader.post(path + "/prune", json={})).status_code == 401
        assert (await writer.post(path + "/increment", json={"by": "row", "id": first["id"]})).status_code == 401

        original_count = len(await old.get_audit_entries(500))
        overflow_fixture = [
            {
                "id": f"bbbbbbbb-0000-4000-8000-{index:012d}",
                "language": "en", "phrase": "An older pool entry", "category": "general_knowledge",
                "generated_at": 1700000000 + index // 2, "content_type": "wiki",
            }
            for index in range(503 - original_count)
        ]
        await seed_pool_overflow(directus, overflow_fixture)
        assert await old.enforce_pool_cap() == 3
        expected = await old.get_audit_entries(500)
        assert len(expected) == 500
        retained = {row["id"] for row in expected}
        removed = [row for row in overflow_fixture if row["id"] not in retained]
        assert len(removed) == 3
        await seed_pool_overflow(directus, removed)
        # PostgreSQL rejects NUL in JSONB text independently of pool column widths.
        assert await new.add_to_pool(youtube_id=None, **{**candidate, "title": "t\x00"}) is None
        assert await new.enforce_pool_cap() == 3
        assert await new.get_audit_entries(500) == expected

        newest = await new.add_to_pool(youtube_id=None, **{**candidate, "generated_at": 1767398501})
        after_insert = await new.get_audit_entries(500)
        assert newest is not None and after_insert[0] == newest
        assert len(after_insert) == 500
        assert await new.enforce_pool_cap() == 0


async def seed_pool_overflow(directus: DirectusRead, rows: list[dict]) -> None:
    """Seed older rows in one Directus request against the isolated fixture database."""
    response = await directus.client.post(f"/items/{POOL_COLLECTION}", json=rows)
    response.raise_for_status()


async def verify_health_caps(old, new, directus: DirectusRead) -> None:
    """Prove the reported counts retain both legacy query limits."""
    date = "2026-01-08"
    for batch in range(5):
        response = await directus.client.post(f"/items/{COLLECTION}", json=[
            {
                "date": date, "language": "en", "position": batch * 100 + position,
                "pool_entry_id": "00000000-0000-4000-8000-000000000001",
                "phrase": "How do tides work?", "category": "general_knowledge",
            }
            for position in range(1, 101)
        ])
        response.raise_for_status()
    expected = {"daily_inspiration_today": 100, "daily_inspiration_total": 500}
    assert await old.get_data_health(date) == expected
    assert await new.get_data_health(date) == expected


async def verify_user_inspirations(directus: DirectusRead, public_reader: httpx.AsyncClient) -> None:
    """Compare exact ciphertext and prove that each authenticated owner resolves independently."""
    os.environ["OPENMATES_USER_INSPIRATIONS_READ_BACKEND"] = "rust"
    private_reader = create_user_inspirations_reader()
    assert private_reader is not None
    adapter = load_adapter("user_daily_inspiration", "UserDailyInspirationMethods")
    old = adapter(directus)
    async with private_reader:
        new = adapter(None, private_reader)
        for owner, since, limit, count in (
            (OWNER_IDS[0], None, 30, 30),
            (OWNER_IDS[0], FIRST_GENERATION + 32, 30, 2),
            (OWNER_IDS[1], FIRST_GENERATION, 10, 2),
            ("missing-owner", None, 10, 0),
        ):
            expected = await old.get_user_inspirations(owner, since, limit)
            assert len(expected) == count
            actual = await new.get_user_inspirations(owner, since, limit)
            assert actual == expected
            assert all(row["hashed_user_id"] == hashlib.sha256(owner.encode()).hexdigest() for row in actual)

        other_rows = await new.get_user_inspirations(OWNER_IDS[1])
        assert other_rows[-1]["encrypted_phrase"] == "opaque-1-0+/=🔒"
        assert other_rows[-1]["encrypted_title"] is None
        path = "/internal/v1/user-inspirations/list"
        request = {"owner_hash": hashlib.sha256(OWNER_IDS[0].encode()).hexdigest(), "limit": 1}
        assert (await public_reader.post(path, json=request)).status_code == 401
        assert (await private_reader.post(path, json={**request, "owner_hash": "*"})).status_code == 422
        assert (await private_reader.post(path, json={**request, "limit": 31})).status_code == 422
        assert (await private_reader.get(INTERNAL_PATH, params={"date": DAY, "language": "en"})).status_code == 401
        await verify_user_opened(adapter, directus, private_reader)
        await verify_user_writes(adapter, directus, private_reader)


async def verify_user_opened(adapter, directus: DirectusRead, reader: httpx.AsyncClient) -> None:
    """Compare state updates while checking owner scope and preserved ciphertext."""
    os.environ["OPENMATES_USER_INSPIRATIONS_OPEN_BACKEND"] = "rust"
    writer = create_user_inspirations_open_writer()
    assert writer is not None
    old = adapter(directus)
    owner, other_owner = OWNER_IDS[1], OWNER_IDS[0]
    original_rows = await old.get_user_inspirations(owner)
    original = original_rows[-1]
    assert original["is_opened"] is False
    row_id, inspiration_id = original["id"], original["daily_inspiration_id"]
    chat_id = hashlib.sha256(b"fixture-opened-chat").hexdigest()

    assert await old.mark_opened(owner, inspiration_id, chat_id)
    assert await old.mark_opened(owner, inspiration_id)
    expected = (await old.get_user_inspirations(owner))[-1]
    assert expected["is_opened"] is True and expected["opened_chat_id"] == chat_id
    await directus.update_item(USER_COLLECTION, row_id, {"is_opened": False, "opened_chat_id": None})

    async with writer:
        new = adapter(None, reader, writer)
        assert await new.mark_opened(other_owner, inspiration_id, "wrong-owner-chat") is False
        assert (await new.get_user_inspirations(owner))[-1]["is_opened"] is False
        assert await new.mark_opened(owner, inspiration_id, chat_id)
        assert await new.mark_opened(owner, inspiration_id)
        actual = (await new.get_user_inspirations(owner))[-1]
        assert actual["updated_at"] >= expected["updated_at"]
        assert {k: v for k, v in actual.items() if k != "updated_at"} == {
            k: v for k, v in expected.items() if k != "updated_at"
        }
        assert actual["encrypted_phrase"] == original["encrypted_phrase"]
        assert await new.mark_opened(owner, "missing-inspiration", chat_id) is False
        path = "/internal/v1/user-inspirations/open"
        params = {
            "owner_hash": original["hashed_user_id"],
            "daily_inspiration_id": inspiration_id,
            "updated_at": expected["updated_at"],
        }
        assert (await reader.post(path, json=params)).status_code == 401
        assert (await writer.post(path, json={**params, "encrypted_phrase": "different"})).status_code == 422
        assert (await writer.post(
            "/internal/v1/user-inspirations/list", json={"owner_hash": original["hashed_user_id"], "limit": 1}
        )).status_code == 401


async def verify_user_writes(adapter, directus: DirectusRead, reader: httpx.AsyncClient) -> None:
    """Compare encrypted inserts, updates, rejected writes and scoped retention."""
    os.environ["OPENMATES_USER_INSPIRATIONS_WRITE_BACKEND"] = "rust"
    writer = create_user_inspirations_writer()
    assert writer is not None
    old = adapter(directus)
    owner, other_owner = OWNER_IDS
    owner_hash = hashlib.sha256(owner.encode()).hexdigest()
    entry = {
        "daily_inspiration_id": "bbbbbbbb-1111-4000-8000-012345678900",
        "encrypted_phrase": "opaque-phrase+/=🔒",
        "encrypted_title": "opaque-title",
        "encrypted_assistant_response": "opaque-message",
        "encrypted_category": "opaque-category",
        "generated_at": FIRST_GENERATION + 100,
        "content_type": "wiki",
    }

    old_created = await old.upsert_inspiration(owner, entry)
    assert old_created is not None
    revised = {**entry, "encrypted_phrase": "different-ciphertext+/=", "encrypted_title": None}
    old_revised = await old.upsert_inspiration(owner, revised)
    assert old_revised is not None and old_revised["id"] == old_created["id"]
    await directus.delete_item(USER_COLLECTION, old_created["id"])
    comparison_exclusions = {"id", "created_at", "updated_at"}

    async with writer:
        new = adapter(None, reader, writer=writer)
        # Two simultaneous first writes must resolve to one row, even on catalogs
        # that lack the historical client-ID uniqueness declaration.
        first, second = await asyncio.gather(
            new.upsert_inspiration(owner, entry),
            new.upsert_inspiration(owner, entry),
        )
        assert first is not None and second is not None and first["id"] == second["id"]
        actual = await new.upsert_inspiration(owner, revised)
        assert actual is not None and actual["id"] == first["id"]
        assert actual["created_at"] == first["created_at"]
        for expected, result in ((old_created, first), (old_revised, actual)):
            assert {k: v for k, v in expected.items() if k not in comparison_exclusions} == {
                k: v for k, v in result.items() if k not in comparison_exclusions
            }
        assert await new.upsert_inspiration(owner, {**revised, "encrypted_phrase": "bad\x00"}) is None
        assert (await new.get_user_inspirations(owner, limit=1)) == [actual]

        # The legacy catalog can allow the same client ID for different owners,
        # but writing in that scope must never update the existing owner's row.
        other_entry = {**entry, "encrypted_phrase": "other-owner-ciphertext"}
        old_other = await old.upsert_inspiration(other_owner, other_entry)
        if old_other is not None:
            await directus.delete_item(USER_COLLECTION, old_other["id"])
        other = await new.upsert_inspiration(other_owner, other_entry)
        assert (other is None) == (old_other is None)
        if other is not None:
            assert other["id"] != actual["id"] and other["encrypted_phrase"] == other_entry["encrypted_phrase"]
        assert (await new.get_user_inspirations(owner, limit=1)) == [actual]
        other_before = await new.get_user_inspirations(other_owner)

        old_rows = await directus.get_items(USER_COLLECTION, {
            "filter": {"hashed_user_id": {"_eq": owner_hash}}, "sort": "-generated_at", "limit": 100,
        })
        assert len(old_rows) == 35
        assert await old.enforce_max_records(owner, 30) == 5
        expected = await old.get_user_inspirations(owner, limit=30)
        response = await directus.client.post(f"/items/{USER_COLLECTION}", json=old_rows[30:])
        response.raise_for_status()
        assert await new.enforce_max_records(owner, 30) == 5
        assert await new.get_user_inspirations(owner, limit=30) == expected
        assert await new.get_user_inspirations(other_owner) == other_before
        assert await new.enforce_max_records(owner, 30) == 0
        path = "/internal/v1/user-inspirations/prune"
        assert (await reader.post(path, json={"owner_hash": owner_hash, "max_count": 30})).status_code == 401
        assert (await writer.post(path, json={"owner_hash": owner_hash, "max_count": 101})).status_code == 422


async def compare(output_file: Path, directus_pid: int, rust_pid: int) -> None:
    """Compare exact records and measure each warm read on an identical fixture."""
    setup_schemas.CMS_URL = os.environ["OM_PARITY_DIRECTUS_URL"]
    token = setup_schemas.login()
    assert token
    adapter = load_adapter(COLLECTION, "DailyInspirationDefaultsMethods")
    pool_adapter = load_adapter(POOL_COLLECTION, "DailyInspirationPoolMethods")
    async with httpx.AsyncClient(
        base_url=setup_schemas.CMS_URL,
        headers={"Authorization": f"Bearer {token}"},
        trust_env=False,
    ) as directus_client:
        directus = DirectusRead(directus_client)
        old = adapter(directus)
        old_pool = pool_adapter(directus)
        os.environ["OPENMATES_INSPIRATION_DEFAULTS_BACKEND"] = "rust"
        rust_client = create_inspiration_data_client()
        assert rust_client is not None
        async with rust_client:
            new = adapter(None, rust_client)
            new_pool = pool_adapter(None, rust_client)
            for day, language, count in (
                (DAY, "en", 10), (DAY, "de", 1), ("2026-01-02", "en", 3), (DAY, "fr", 0)
            ):
                old_rows = await old.get_defaults_for_date(day, language)
                new_rows = await new.get_defaults_for_date(day, language)
                assert len(old_rows) == count
                assert [row["position"] for row in old_rows] == list(range(1, count + 1))
                assert new_rows == old_rows
            expected_counts = {"daily_inspiration_today": 13, "daily_inspiration_total": 16}
            assert await old.get_data_health(DAY) == expected_counts
            assert await new.get_data_health(DAY) == expected_counts
            assert await new.get_data_health("2026-01-01") == {**expected_counts, "daily_inspiration_today": 0}

            for language, limit, count in (("en", 50, 50), ("en", 500, 56), ("de", 500, 2), ("fr", 500, 0)):
                old_entries = await old_pool.get_pool_entries_by_language(language, limit)
                assert len(old_entries) == count
                assert all(row["language"] == language for row in old_entries)
                assert await new_pool.get_pool_entries_by_language(language, limit) == old_entries
            assert set(await old_pool.get_pool_languages()) == set(await new_pool.get_pool_languages()) == {"en", "de"}
            video = await old_pool._get_by_youtube_id(FIXTURE_VIDEO_ID)
            assert video is not None and video["content_type"] == "video"
            assert await new_pool._get_by_youtube_id(FIXTURE_VIDEO_ID) == video
            assert await old_pool._get_by_youtube_id("missing-v01") is None
            assert await new_pool._get_by_youtube_id("missing-v01") is None
            for pool in (old_pool, new_pool):
                assert await pool.add_to_pool(
                    youtube_id=FIXTURE_VIDEO_ID,
                    language="en",
                    phrase="A duplicate should keep the existing record",
                    title="Tides",
                    assistant_response="",
                    category="general_knowledge",
                    content_type="video",
                ) == video
            for legacy, current, expected in ((old, new, 16), (old_pool, new_pool, 58)):
                rows = await legacy.get_audit_entries()
                assert len(rows) == expected
                assert await current.get_audit_entries() == rows
                assert await current.get_audit_entries(3) == rows[:3]

            await verify_internal_access()
            await verify_adapter_failure(adapter)
            samples = {"directus": [], "rust": []}
            for _ in range(50):
                for name, reader in (("directus", old), ("rust", new)):
                    start = time.perf_counter_ns()
                    rows = await reader.get_defaults_for_date(DAY, "en")
                    assert len(rows) == 10
                    samples[name].append((time.perf_counter_ns() - start) / 1e6)
            await verify_replacement(adapter, directus, rust_client, await old_pool.get_pool_entries_by_language("en"))
            await verify_interactions(pool_adapter, directus, rust_client, video)
            await verify_audit_removals(adapter, pool_adapter, directus, rust_client)
            await verify_pool_writes(pool_adapter, directus, rust_client)
            await verify_health_caps(old, new, directus)
            await verify_user_inspirations(directus, rust_client)
            await verify_health_events(directus_client, rust_client)
            await verify_onboarding_usecases(directus, rust_client)
            await verify_app_analytics(directus_client, rust_client)
            await verify_reminders(directus_client, rust_client)
            await verify_user_existence(directus_client, rust_client)
            await verify_chat_preferences(directus_client, rust_client)
            await verify_upload_image_index(directus_client, rust_client)

    summary = {"measurement_scope": "paired warm reads and per-process RSS on the same runner"}
    for name, durations in samples.items():
        durations.sort()
        summary[name] = {
            "samples": len(durations), "p50_ms": statistics.median(durations),
            "p95_ms": durations[math.ceil(len(durations) * 0.95) - 1],
            "p99_ms": durations[math.ceil(len(durations) * 0.99) - 1],
        }
    await asyncio.sleep(10)
    summary["directus"]["warm_idle_process_rss_bytes"] = process_rss(directus_pid)
    summary["rust"]["warm_idle_process_rss_bytes"] = process_rss(rust_pid)
    output_file.write_text(json.dumps(summary, indent=2) + "\n")
    print("Inspiration defaults parity passed for dates, languages, ordering, nulls and limits.")
    print(json.dumps(summary))


async def verify_onboarding_usecases(directus: DirectusRead, public_reader: httpx.AsyncClient) -> None:
    """Compare committed submissions and reject identity fields on the Rust path."""
    os.environ["OPENMATES_ONBOARDING_WRITE_BACKEND"] = "rust"
    writer = create_onboarding_usecase_writer()
    assert writer is not None
    old = OnboardingUsecaseMethods(directus)
    sample = {
        "summary": "Je veux préparer des repas pour la semaine et limiter le gaspillage.",
        "language": "fr",
        "timestamp": FIRST_GENERATION,
    }
    async with writer:
        new = OnboardingUsecaseMethods(None, writer)
        assert await old.record(**sample)
        assert await new.record(**sample)
        path = "/internal/v1/onboarding-usecases"
        assert (await public_reader.post(path, json=sample)).status_code == 401
        assert (await writer.post(path, json={**sample, "user_id": "fixture"})).status_code == 422
        assert (await writer.get(path)).status_code == 405
        assert await new.record(**{**sample, "summary": "x" * 3001}) is False
        response = await directus.client.get(f"/items/{USECASE_COLLECTION}", params={"limit": 10})
        response.raise_for_status()
        rows = response.json()["data"]
        assert len(rows) == 2 and rows[0]["id"] != rows[1]["id"]
        assert [{key: value for key, value in row.items() if key != "id"} for row in rows] == [sample, sample]


if __name__ == "__main__":
    if sys.argv[1:] == ["seed"]:
        configure_schema()
    else:
        parser = argparse.ArgumentParser(description=__doc__)
        parser.add_argument("--output", type=Path, required=True)
        parser.add_argument("--directus-pid", type=int, required=True)
        parser.add_argument("--rust-pid", type=int, required=True)
        args = parser.parse_args()
        asyncio.run(compare(args.output, args.directus_pid, args.rust_pid))
