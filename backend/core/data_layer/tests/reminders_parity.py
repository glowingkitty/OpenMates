"""Verify exact reminder records for two owners on both backends."""

import hashlib
import json
import os
from pathlib import Path
import time

import httpx

from backend.core.api.app.services.directus.reminder_methods import (
    ReminderMethods,
    create_reminder_owner_reader,
    create_reminder_owner_writer,
    create_reminder_system_reader,
    create_reminder_system_writer,
    create_reminder_writer,
)
from backend.core.directus.setup import setup_schemas

ROOT = Path(__file__).resolve().parents[4]
OWNERS = tuple(hashlib.sha256(owner).hexdigest() for owner in (b"reminder-owner", b"reminder-other-owner"))
PATH = "/internal/v1/reminders/list"


class DirectusReminders:
    """Keep the original owner's Directus filters and bounds."""

    def __init__(self, client: httpx.AsyncClient):
        self.client = client
        self.base_url = str(client.base_url).rstrip("/")

    async def get_items(self, name: str, params: dict, *, no_cache: bool = True) -> list:
        assert name == "reminders"
        assert no_cache
        params = dict(params)
        if isinstance(params.get("filter"), dict):
            params["filter"] = json.dumps(params["filter"])
        response = await self.client.get(f"/items/{name}", params=params)
        response.raise_for_status()
        return response.json()["data"]

    async def _make_api_request(self, method: str, url: str) -> httpx.Response:
        assert method == "GET" and url.startswith(self.base_url + "/items/reminders?")
        return await self.client.request(method, url)

    async def create_item(self, name: str, payload: dict) -> tuple[bool, dict]:
        assert name == "reminders"
        response = await self.client.post(f"/items/{name}", json=payload)
        response.raise_for_status()
        return True, response.json()["data"]

    async def update_item(self, name: str, reminder_id: str, payload: dict) -> dict:
        assert name == "reminders"
        response = await self.client.patch(f"/items/{name}/{reminder_id}", json=payload)
        response.raise_for_status()
        return response.json()["data"]


def seed_reminders(client: httpx.Client, token: str) -> None:
    """Seed ciphertext, nested reminder configuration, multiple statuses and owners."""
    created, _ = setup_schemas.create_collection(token, ROOT / "backend/core/directus/schemas/reminders.yml")
    assert created
    response = client.post("/items/reminders", json=[
        {
            "hashed_user_id": owner,
            "encrypted_user_id": "opaque-user",
            "encrypted_prompt": f"opaque-reminder-{position}🔒",
            "encrypted_notification_context": "opaque-context==",
            "notification_preview_token_hash": hashlib.sha256(b"preview-fixture").hexdigest(),
            "notification_preview_expires_at": 1767399000,
            "vault_key_id": "reminder-fixture-key",
            "trigger_at": 1767398400 + position,
            "trigger_type": "specific",
            "timezone": "Europe/Berlin",
            "repeat_config": {"type": "interval", "interval": 1, "interval_unit": "days"},
            "status": status,
        }
        for owner, position, status in (
            (OWNERS[0], 5, "pending"), (OWNERS[0], 3, "pending"),
            (OWNERS[0], 1, "fired"), (OWNERS[1], 2, "pending"),
        )
    ])
    response.raise_for_status()


async def verify_reminders(directus: httpx.AsyncClient, public_reader: httpx.AsyncClient) -> None:
    """Compare status, order, limits, ciphertext and owner scoping."""
    os.environ["OPENMATES_REMINDERS_OWNER_READ_BACKEND"] = "rust"
    reader = create_reminder_owner_reader()
    assert reader is not None
    old = ReminderMethods(DirectusReminders(directus))
    async with reader:
        new = ReminderMethods(None, reader)
        for owner, status, limit, count in (
            (OWNERS[0], "pending", 100, 2), (OWNERS[0], "fired", 100, 1),
            (OWNERS[0], None, 100, 3), (OWNERS[0], "", 100, 3),
            (OWNERS[0], "pending", 0, 1), (OWNERS[1], "pending", 100, 1),
            ("0" * 64, None, 100, 0),
        ):
            expected = await old.get_user_reminders(owner, status, limit)
            actual = await new.get_user_reminders(owner, status, limit)
            assert actual == expected and len(actual) == count
            assert all(row["hashed_user_id"] == owner for row in actual)
            assert [row["trigger_at"] for row in actual] == sorted(row["trigger_at"] for row in actual)
        pending = await new.get_user_reminders(OWNERS[0])
        assert pending[0]["encrypted_prompt"] == "opaque-reminder-3🔒"
        assert pending[0]["repeat_config"] == {"type": "interval", "interval": 1, "interval_unit": "days"}
        request = {"owner_hash": OWNERS[0], "limit": 1}
        assert (await public_reader.post(PATH, json=request)).status_code == 401
        assert (await reader.post(PATH, json={**request, "owner_hash": "*"})).status_code == 422
        assert (await reader.post(PATH, json={**request, "limit": 1001})).status_code == 422
        await verify_system_reminders(directus, reader, pending[0])


async def verify_system_reminders(
    directus: httpx.AsyncClient, owner_reader: httpx.AsyncClient, sample: dict,
) -> None:
    """Compare by-ID and overdue reads while checking the credential boundary."""
    os.environ["OPENMATES_REMINDERS_SYSTEM_READ_BACKEND"] = "rust"
    reader = create_reminder_system_reader()
    assert reader is not None
    old = ReminderMethods(DirectusReminders(directus))
    response = await directus.post("/items/reminders", json={
        "hashed_user_id": OWNERS[0], "encrypted_prompt": "opaque-future",
        "status": "pending", "trigger_at": int(time.time()) + 86400,
    })
    response.raise_for_status()
    async with reader:
        new = ReminderMethods(None, system_reader=reader)
        lookup = sample["id"]
        assert await old.get_reminder(lookup) == sample
        assert await new.get_reminder(lookup) == sample
        assert await new.get_reminder("00000000-0000-4000-8000-000000000000") is None
        expected = await old.get_overdue_pending_reminders()
        assert len(expected) == 3 and all(row["status"] == "pending" for row in expected)
        assert await new.get_overdue_pending_reminders() == expected
        assert await old.count_pending_reminders() == 4
        assert await new.count_pending_reminders() == 4

        record = "/internal/v1/reminders/record"
        overdue = "/internal/v1/reminders/overdue"
        assert (await owner_reader.post(record, json={"id": lookup})).status_code == 401
        assert (await owner_reader.post(overdue, json={"due_before": 1767399000})).status_code == 401
        assert (await owner_reader.get("/internal/v1/reminders/pending-count")).status_code == 401
        assert (await reader.post(record, json={"id": "invalid"})).status_code == 422
        assert (await reader.post(PATH, json={"owner_hash": OWNERS[0], "limit": 1})).status_code == 401
        await verify_window(directus, old, new, owner_reader)
        await verify_create(old, new, reader)
        await verify_owner_update(old, new, reader)
        await verify_system_update(old, new, reader)


async def verify_window(
    directus: httpx.AsyncClient, old: ReminderMethods, new: ReminderMethods, owner_reader: httpx.AsyncClient,
) -> None:
    """Verify an unbounded warm-up window and reject a partial transport response."""
    now = int(time.time())
    response = await directus.post("/items/reminders", json=[
        {"hashed_user_id": OWNERS[1], "encrypted_prompt": "opaque-window-fixture",
         "status": "pending", "trigger_at": now + 60 + index}
        for index in range(505)
    ])
    response.raise_for_status()
    expected = await old.get_pending_reminders_in_window()
    assert len(expected) == 509
    assert await new.get_pending_reminders_in_window() == expected
    assert (await owner_reader.post(
        "/internal/v1/reminders/window", json={"due_before": now + 86400},
    )).status_code == 401

    partial = httpx.MockTransport(lambda _: httpx.Response(200, content=b'{"id":"partial-fixture"}\n'))
    async with httpx.AsyncClient(base_url="http://fixture", transport=partial) as interrupted:
        assert await ReminderMethods(None, system_reader=interrupted).get_pending_reminders_in_window() == []


async def verify_create(old: ReminderMethods, system: ReminderMethods, reader: httpx.AsyncClient) -> None:
    """Compare creation and prove repeated IDs preserve existing reminder bytes."""
    os.environ["OPENMATES_REMINDERS_CREATE_BACKEND"] = "rust"
    writer = create_reminder_writer()
    assert writer is not None
    payload = {
        "id": "bbbbbbbb-5555-4000-8000-000000000001",
        "hashed_user_id": OWNERS[0],
        "encrypted_user_id": "vault:v1:fixture-owner==",
        "encrypted_prompt": "vault:v1:fixture-prompt+/=",
        "encrypted_notification_context": "vault:v1:fixture-context==",
        "vault_key_id": "fixture-key",
        "trigger_at": 1767399000,
        "status": "pending",
        "repeat_config": {"type": "daily", "interval": 1},
    }
    assert await old.create_reminder(payload)
    expected = await old.get_reminder(payload["id"])
    assert expected is not None
    async with writer:
        new = ReminderMethods(None, writer=writer)
        equivalent = {**payload, "id": "bbbbbbbb-5555-4000-8000-000000000002"}
        assert await new.create_reminder(equivalent)
        expected["id"] = equivalent["id"]
        assert await system.get_reminder(equivalent["id"]) == expected
        assert not await new.create_reminder({**equivalent, "encrypted_prompt": "would overwrite"})
        assert await system.get_reminder(equivalent["id"]) == expected
        path = "/internal/v1/reminders/create"
        assert (await reader.post(path, json=equivalent)).status_code == 401
        assert (await writer.post(path, json={**equivalent, "user_id": "fixture"})).status_code == 422
        assert (await writer.post("/internal/v1/reminders/record", json={"id": equivalent["id"]})).status_code == 401


async def verify_owner_update(old: ReminderMethods, system: ReminderMethods, reader: httpx.AsyncClient) -> None:
    """Compare owner edits and prove wrong owners and stale state leave rows intact."""
    os.environ["OPENMATES_REMINDERS_OWNER_WRITE_BACKEND"] = "rust"
    writer = create_reminder_owner_writer()
    assert writer is not None
    old_id = "bbbbbbbb-5555-4000-8000-000000000001"
    new_id = "bbbbbbbb-5555-4000-8000-000000000002"
    patch = {"trigger_at": 1767399300, "encrypted_prompt": "vault:v1:edited-prompt", "repeat_config": None}
    old_original = await old.get_reminder(old_id)
    original = await system.get_reminder(new_id)
    assert old_original is not None and original is not None
    assert original["repeat_config"] is not None
    assert await old.update_reminder(old_id, patch, owner_hash=OWNERS[0], expected_status="pending")
    expected = await old.get_reminder(old_id)
    assert expected is not None
    expected["id"] = new_id

    async with writer:
        new = ReminderMethods(None, owner_writer=writer)
        assert not await new.update_reminder(new_id, patch, owner_hash=OWNERS[1], expected_status="pending")
        assert not await new.update_reminder(new_id, patch, owner_hash=OWNERS[0], expected_status="fired")
        assert await system.get_reminder(new_id) == original
        assert await new.update_reminder(new_id, patch, owner_hash=OWNERS[0], expected_status="pending")
        assert await system.get_reminder(new_id) == expected

        assert await old.update_reminder(old_id, {"status": "cancelled"}, owner_hash=OWNERS[0])
        assert await new.update_reminder(new_id, {"status": "cancelled"}, owner_hash=OWNERS[0])
        assert not await new.update_reminder(new_id, patch, owner_hash=OWNERS[0], expected_status="pending")
        assert await system.get_reminder(new_id) == {**expected, "status": "cancelled"}
        path = "/internal/v1/reminders/update-owner"
        payload = {"id": new_id, "owner_hash": OWNERS[0], "patch": {"status": "fired"}}
        assert (await reader.post(path, json=payload)).status_code == 401
        assert (await writer.post(path, json=payload)).status_code == 422
        assert (await writer.post(
            "/internal/v1/reminders/record", json={"id": new_id},
        )).status_code == 401


async def verify_system_update(old: ReminderMethods, system: ReminderMethods, reader: httpx.AsyncClient) -> None:
    """Compare scheduling and expiry changes with the original metadata writes."""
    os.environ["OPENMATES_REMINDERS_SYSTEM_WRITE_BACKEND"] = "rust"
    writer = create_reminder_system_writer()
    assert writer is not None
    old_id = "bbbbbbbb-5555-4000-8000-000000000003"
    new_id = "bbbbbbbb-5555-4000-8000-000000000004"
    seed = {
        "hashed_user_id": OWNERS[0], "encrypted_user_id": "opaque-user",
        "encrypted_prompt": "opaque-system-fixture", "vault_key_id": "fixture",
        "status": "pending", "trigger_at": 1767399000, "occurrence_count": 0,
    }
    assert await old.create_reminder({"id": old_id, **seed})
    assert await old.create_reminder({"id": new_id, **seed})
    async with writer:
        new = ReminderMethods(None, system_writer=writer)
        changes = (
            {"status": "pending", "occurrence_count": 1, "trigger_at": 1767399300},
            {"status": "fired", "occurrence_count": 2},
            {"notification_preview_expires_at": 1767400100},
        )
        for patch in changes:
            assert await old.update_reminder(old_id, patch)
            assert await new.update_reminder(new_id, patch)
            expected = await old.get_reminder(old_id)
            assert expected is not None
            assert await system.get_reminder(new_id) == {**expected, "id": new_id}
        assert not await new.update_reminder("00000000-0000-4000-8000-000000000000", {"status": "failed"})
        path = "/internal/v1/reminders/update-system"
        assert (await reader.post(path, json={"id": new_id, "patch": {"status": "failed"}})).status_code == 401
        assert (await writer.post(
            path, json={"id": new_id, "patch": {"encrypted_prompt": "would overwrite"}},
        )).status_code == 422
        assert (await writer.post(
            "/internal/v1/reminders/update-owner",
            json={"id": new_id, "owner_hash": OWNERS[0], "patch": {"status": "cancelled"}},
        )).status_code == 401
