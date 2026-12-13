"""Verify exact reminder records for two owners on both backends."""

import hashlib
import os
from pathlib import Path

import httpx

from backend.core.api.app.services.directus.reminder_methods import (
    ReminderMethods,
    create_reminder_owner_reader,
)
from backend.core.directus.setup import setup_schemas

ROOT = Path(__file__).resolve().parents[4]
OWNERS = tuple(hashlib.sha256(owner).hexdigest() for owner in (b"reminder-owner", b"reminder-other-owner"))
PATH = "/internal/v1/reminders/list"


class DirectusReminders:
    """Keep the original owner's Directus filters and bounds."""

    def __init__(self, client: httpx.AsyncClient):
        self.client = client

    async def get_items(self, name: str, params: dict) -> list:
        assert name == "reminders"
        response = await self.client.get(f"/items/{name}", params=params)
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
