"""Verify anonymous app-event insertion and popularity against Directus."""

import os
from pathlib import Path
import time

import httpx

from backend.core.api.app.services.directus.analytics_methods import (
    AnalyticsMethods,
    create_analytics_reader,
    create_analytics_writer,
)
from backend.core.directus.setup import setup_schemas

ROOT = Path(__file__).resolve().parents[4]
COLLECTION = "app_analytics"
ITEMS = f"/items/{COLLECTION}"
RANK = "/internal/v1/app-analytics/most-used"
EVENTS = "/internal/v1/app-analytics/events"


class DirectusAnalytics:
    """Run the legacy adapter's actual requests against the isolated fixture."""

    def __init__(self, client: httpx.AsyncClient):
        self.client = client

    async def create_item(self, name: str, payload: dict) -> tuple[bool, dict]:
        assert name == COLLECTION
        response = await self.client.post(ITEMS, json=payload)
        response.raise_for_status()
        return True, response.json()["data"]

    async def get_items(self, name: str, params: dict) -> list:
        assert name == COLLECTION
        response = await self.client.get(ITEMS, params=params)
        response.raise_for_status()
        return response.json()["data"]


def seed_app_analytics(client: httpx.Client, token: str) -> None:
    """Seed tied popularity, invalid legacy identifiers and an out-of-window entry."""
    created, _ = setup_schemas.create_collection(token, ROOT / "backend/core/directus/schemas/app_analytics.yml")
    assert created
    today = int(time.time())
    apps = ("videos", "calendar", "ai", "calendar", "videos", "ai", "ai", "", None, "expired")
    response = client.post(ITEMS, json=[
        {
            "id": f"bbbbbbbb-2222-4000-8000-{index:012d}",
            "app_id": app_id,
            "skill_id": "fixture",
            "timestamp": today - (31 if app_id == "expired" else 1) * 86400,
        }
        for index, app_id in enumerate(apps)
    ])
    response.raise_for_status()


async def verify_app_analytics(directus: httpx.AsyncClient, public_reader: httpx.AsyncClient) -> None:
    """Compare exact ranking and event fields, and exercise denied credentials."""
    os.environ["OPENMATES_ANALYTICS_READ_BACKEND"] = "rust"
    os.environ["OPENMATES_ANALYTICS_WRITE_BACKEND"] = "rust"
    reader, writer = create_analytics_reader(), create_analytics_writer()
    assert reader is not None and writer is not None
    old = AnalyticsMethods(DirectusAnalytics(directus))
    async with reader, writer:
        new = AnalyticsMethods(None, reader, writer)
        expected = [
            {"app_id": "ai", "usage_count": 3},
            {"app_id": "videos", "usage_count": 2},
            {"app_id": "calendar", "usage_count": 2},
        ]
        assert await old.get_most_used_apps_last_30_days() == expected
        assert await new.get_most_used_apps_last_30_days() == expected
        assert await new.get_most_used_apps_last_30_days(limit=2) == expected[:2]

        payload = {
            "app_id": "web", "skill_id": "search", "timestamp": int(time.time()),
            "model_used": "fixture-model", "focus_mode_id": "fixture-focus",
            "settings_memory_type": "app_settings",
        }
        legacy_id = await old.create_analytics_entry(**payload)
        current_id = await new.create_analytics_entry(**payload)
        assert legacy_id and current_id and legacy_id != current_id
        for row_id in (legacy_id, current_id):
            response = await directus.get(f"{ITEMS}/{row_id}")
            response.raise_for_status()
            assert response.json()["data"] == {"id": row_id, **payload}
        assert await new.create_analytics_entry("web", "search", model_used="bad\x00") is None
        params = {"since": payload["timestamp"], "limit": 1}
        assert (await reader.get(RANK, params=params)).json() == [{"app_id": "web", "usage_count": 2}]
        assert (await public_reader.get(RANK, params=params)).status_code == 401
        assert (await reader.post(EVENTS, json=payload)).status_code == 401
        assert (await writer.get(RANK, params=params)).status_code == 401
        assert (await writer.post(EVENTS, json={**payload, "user_id": "fixture"})).status_code == 422
