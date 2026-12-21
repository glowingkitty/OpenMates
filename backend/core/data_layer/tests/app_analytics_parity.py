"""Verify anonymous app-event insertion and popularity against Directus."""

import asyncio
import json
import os
from pathlib import Path
import time

import httpx

from backend.core.api.app.services.directus.analytics_methods import (
    AnalyticsMethods,
    create_analytics_reader,
    create_analytics_writer,
)
from backend.core.api.app.services.directus.app_analytics_rollup_methods import (
    AppAnalyticsRollupMethods,
    create_analytics_rollup_writer,
)
from backend.core.directus.setup import setup_schemas

ROOT = Path(__file__).resolve().parents[4]
COLLECTION = "app_analytics"
ITEMS = f"/items/{COLLECTION}"
RANK = "/internal/v1/app-analytics/most-used"
EVENTS = "/internal/v1/app-analytics/events"
ROLLUP_COLLECTION = "app_analytics_daily"
ROLLUP_DAY = "2026-01-03"
ROLLUP_START = 1767398400


class DirectusAnalytics:
    """Run the legacy adapter's actual requests against the isolated fixture."""

    def __init__(self, client: httpx.AsyncClient):
        self.client = client

    async def create_item(self, name: str, payload: dict, *, admin_required: bool = False) -> tuple[bool, dict]:
        assert name in {COLLECTION, ROLLUP_COLLECTION} and admin_required == (name == ROLLUP_COLLECTION)
        response = await self.client.post(f"/items/{name}", json=payload)
        response.raise_for_status()
        return True, response.json()["data"]

    async def get_items(self, name: str, params: dict) -> list:
        assert name in {COLLECTION, ROLLUP_COLLECTION}
        params = dict(params)
        if isinstance(params.get("filter"), dict):
            params["filter"] = json.dumps(params["filter"])
        if isinstance(params.get("fields"), list):
            params["fields"] = ",".join(params["fields"])
        response = await self.client.get(f"/items/{name}", params=params)
        response.raise_for_status()
        return response.json()["data"]

    async def update_item(self, name: str, row_id: str, payload: dict, *, admin_required: bool) -> dict:
        assert name == ROLLUP_COLLECTION and admin_required
        response = await self.client.patch(f"/items/{name}/{row_id}", json=payload)
        response.raise_for_status()
        return response.json()["data"]


def seed_app_analytics(client: httpx.Client, token: str) -> None:
    """Seed tied popularity, invalid legacy identifiers and an out-of-window entry."""
    created, _ = setup_schemas.create_collection(token, ROOT / "backend/core/directus/schemas/app_analytics.yml")
    assert created
    rollup_created, _ = setup_schemas.create_collection(
        token, ROOT / "backend/core/directus/schemas/app_analytics_daily.yml",
    )
    assert rollup_created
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
        await verify_daily_rollup(directus, reader)


async def verify_daily_rollup(directus: httpx.AsyncClient, reader: httpx.AsyncClient) -> None:
    """Compare UTC grouping, duplicate handling, retries and unaffected day rows."""
    os.environ["OPENMATES_ANALYTICS_ROLLUP_BACKEND"] = "rust"
    writer = create_analytics_rollup_writer()
    assert writer is not None
    legacy = DirectusAnalytics(directus)
    old = AppAnalyticsRollupMethods(legacy)
    new = AppAnalyticsRollupMethods(None, writer)
    response = await directus.post(ITEMS, json=[
        {"app_id": "web", "skill_id": "search", "timestamp": ROLLUP_START, "focus_mode_id": ""},
        {"app_id": "web", "skill_id": "search", "timestamp": ROLLUP_START + 1},
        {"app_id": "documents", "skill_id": "write", "timestamp": ROLLUP_START + 86399},
        {"app_id": "excluded", "timestamp": ROLLUP_START - 1},
        {"app_id": "excluded", "timestamp": ROLLUP_START + 86400},
    ])
    response.raise_for_status()
    first = {"id": "bbbbbbbb-3333-4000-8000-000000000001", "date": ROLLUP_DAY,
             "app_id": "web", "skill_id": "search", "count": 99}
    duplicate = {**first, "id": "bbbbbbbb-3333-4000-8000-000000000002", "count": 7}
    stale = {**first, "id": "bbbbbbbb-3333-4000-8000-000000000003", "app_id": "stale", "count": 12}
    other_day = {**first, "id": "bbbbbbbb-3333-4000-8000-000000000004", "date": "2026-01-08", "count": 14}
    daily_items = f"/items/{ROLLUP_COLLECTION}"
    seed = [first, duplicate, stale, other_day]
    response = await directus.post(daily_items, json=seed)
    response.raise_for_status()
    expected_counts = {"success": True, "date": ROLLUP_DAY, "events": 3, "aggregated": 2}
    assert await old.aggregate_day(ROLLUP_DAY) == expected_counts
    expected = await legacy.get_items(ROLLUP_COLLECTION, {"limit": 10})
    assert any(row["id"] == first["id"] and row["count"] == 2 for row in expected)
    response = await directus.request("DELETE", daily_items, json={"keys": [row["id"] for row in expected]})
    response.raise_for_status()
    response = await directus.post(daily_items, json=seed)
    response.raise_for_status()

    async with writer:
        outcomes = await asyncio.gather(new.aggregate_day(ROLLUP_DAY), new.aggregate_day(ROLLUP_DAY))
        assert outcomes == [expected_counts, expected_counts]
        actual = await legacy.get_items(ROLLUP_COLLECTION, {"limit": 10})
        expected.sort(key=lambda row: (row["app_id"], row["date"], row["count"]))
        actual.sort(key=lambda row: (row["app_id"], row["date"], row["count"]))
        assert len(actual) == len(expected) == 5
        for expected_row, actual_row in zip(expected, actual):
            if expected_row["app_id"] == "documents":
                expected_row = {**expected_row, "id": actual_row["id"]}
            assert actual_row == expected_row
        assert await new.aggregate_day("2026-01-09") == {"success": True, "date": "2026-01-09", "aggregated": 0}
        path = "/internal/v1/app-analytics/aggregate-day"
        assert (await writer.post(path, json={"date": "2026-02-31"})).status_code == 422
        assert (await reader.post(path, json={"date": ROLLUP_DAY})).status_code == 401
