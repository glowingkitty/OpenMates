"""Verify health-event read adapters against the real, isolated Directus fixture."""

import os
from pathlib import Path

import httpx

from backend.core.api.app.services.directus.health_event_methods import (
    HealthEventMethods,
    HealthStatusUnavailable,
    create_health_event_reader,
    create_health_event_writer,
)
from backend.core.directus.setup import setup_schemas

ROOT = Path(__file__).resolve().parents[4]
COLLECTION = "health_events"
HISTORY_PATH = "/internal/v1/health-events/history"
SINCE = 1767312000


class DirectusHealth:
    """Keep the original health method's HTTP request shape for comparison."""

    def __init__(self, client: httpx.AsyncClient):
        self.client = client
        self.base_url = str(client.base_url).rstrip("/")

    async def _make_api_request(self, method: str, url: str) -> httpx.Response:
        assert method == "GET" and url.startswith(self.base_url + "/items/health_events?")
        return await self.client.request(method, url)

    async def create_item(self, name: str, payload: dict) -> tuple[bool, dict]:
        assert name == COLLECTION
        response = await self.client.post(f"/items/{name}", json=payload)
        response.raise_for_status()
        return True, response.json()["data"]

    async def bulk_delete_items(self, name: str, item_ids: list[str]) -> bool:
        assert name == COLLECTION
        response = await self.client.request("DELETE", f"/items/{name}", json={"keys": item_ids})
        response.raise_for_status()
        return response.status_code == 204


def seed_health_events(client: httpx.Client, token: str) -> None:
    """Use the real collection schema and several distinct service transitions."""
    created, _ = setup_schemas.create_collection(token, ROOT / "backend/core/directus/schemas/health_events.yml")
    assert created
    response = client.post(f"/items/{COLLECTION}", json=[
        {
            "service_type": service_type,
            "service_id": service_id,
            "new_status": status,
            "created_at": timestamp,
            "duration_seconds": 35 if status == "unhealthy" else None,
            "error_message": "Fixture unavailable" if status == "unhealthy" else None,
            "response_time_ms": 13.37,
        }
        for service_type, service_id, status, timestamp in [
            ("app", "workflows", "healthy", "2026-01-03T00:00:00+00:00"),
            ("app", "workflows", "unhealthy", "2026-01-02T00:00:00+00:00"),
            ("app", "workflows", "healthy", "2026-01-01T12:00:00"),
            ("app", "notes", "unhealthy", "2026-01-03T05:00:00+00:00"),
            ("external", "mail", "degraded", "2026-01-03T07:00:00+00:00"),
        ]
    ])
    response.raise_for_status()


async def verify_health_events(directus: httpx.AsyncClient, public_reader: httpx.AsyncClient) -> None:
    """Compare ordering, summaries, time bounds and the distinct failure contract."""
    os.environ["OPENMATES_HEALTH_EVENTS_READ_BACKEND"] = "rust"
    reader = create_health_event_reader()
    assert reader is not None
    old = HealthEventMethods(DirectusHealth(directus))
    async with reader:
        new = HealthEventMethods(None, reader)
        expected = {"new_status": "healthy", "created_at": "2026-01-03T00:00:00+00:00"}
        assert await old.get_last_status("app", "workflows") == expected
        assert await new.get_last_status("app", "workflows") == expected
        assert await new.get_last_status("provider", "missing") is None

        assert await new.get_health_history() == await old.get_health_history()
        history = await old.get_health_history("app", "workflows", SINCE, 2)
        assert [event["new_status"] for event in history] == ["healthy", "unhealthy"]
        assert await new.get_health_history("app", "workflows", SINCE, 2) == history
        assert await new.get_health_history(service_id="mail", limit=0) == await old.get_health_history(
            service_id="mail", limit=0,
        )
        expected_summary = await old.get_incident_summary(SINCE, "app")
        assert expected_summary["total_incidents"] == 2 and expected_summary["total_downtime_seconds"] == 70
        assert await new.get_incident_summary(SINCE, "app") == expected_summary

        assert (await public_reader.get(HISTORY_PATH, params={"limit": 1})).status_code == 401
        assert (await reader.get(HISTORY_PATH, params={"limit": 1001})).status_code == 400
        wrong_scope = HealthEventMethods(None, public_reader)
        try:
            await wrong_scope.get_last_status("app", "workflows")
        except HealthStatusUnavailable:
            pass
        else:
            raise AssertionError("A denied prior-status read must never look like empty history")
        assert await wrong_scope.get_health_history() == []
        assert await wrong_scope.get_incident_summary() == {"error": "Failed to retrieve data"}
        await verify_health_writes(DirectusHealth(directus), reader)


async def verify_health_writes(directus: DirectusHealth, reader: httpx.AsyncClient) -> None:
    """Compare appended transitions, rejected writes and the set of old events removed."""
    os.environ["OPENMATES_HEALTH_EVENTS_WRITE_BACKEND"] = "rust"
    writer = create_health_event_writer()
    assert writer is not None
    old = HealthEventMethods(directus)
    async with writer:
        new = HealthEventMethods(None, reader, writer)
        transition = {
            "previous_status": "healthy",
            "new_status": "degraded",
            "response_time_ms": 42.375,
            "duration_seconds": 18,
            "error_message": "Synthetic transition",
        }
        assert await old.record_health_event("app", "legacy-writer", **transition)
        assert await new.record_health_event("app", "rust-writer", **transition)
        legacy = (await old.get_health_history("app", "legacy-writer"))[0]
        current = (await new.get_health_history("app", "rust-writer"))[0]
        generated = {"id", "created_at", "service_id"}
        assert {k: v for k, v in current.items() if k not in generated} == {
            k: v for k, v in legacy.items() if k not in generated
        }
        assert await new.record_health_event("app", "rust-writer", **{**transition, "error_message": "invalid\x00"}) is False
        assert await new.get_health_history("app", "rust-writer") == [current]
        assert (await reader.post("/internal/v1/health-events/append", json={})).status_code == 401
        assert (await writer.get(HISTORY_PATH, params={"limit": 1})).status_code == 401

        prune = "/internal/v1/health-events/prune"
        obsolete = {"id": current["id"], "created_at": "2020-01-01T00:00:00+00:00"}
        assert (await reader.post(prune, json={"rows": [obsolete]})).status_code == 401
        response = await writer.post(prune, json={"rows": [obsolete]})
        response.raise_for_status()
        assert response.json() == {"deleted": 0}

        _, malformed = await directus.create_item(COLLECTION, {
            "service_type": "app", "service_id": "malformed-fixture",
            "new_status": "healthy", "created_at": "malformed-date",
        })
        snapshot = await old.get_health_history()
        assert await old.cleanup_old_events(retention_days=1) == -1
        assert await new.cleanup_old_events(retention_days=1) == -1
        assert await new.get_health_history() == snapshot
        assert await directus.bulk_delete_items(COLLECTION, [malformed["id"]])

        original = await old.get_health_history()
        assert await old.cleanup_old_events(retention_days=1) == 5
        expected = await old.get_health_history()
        surviving = {row["id"] for row in expected}
        removed = [row for row in original if row["id"] not in surviving]
        assert len(removed) == 5
        response = await directus.client.post(f"/items/{COLLECTION}", json=removed)
        response.raise_for_status()
        assert await new.cleanup_old_events(retention_days=1) == 5
        assert await new.get_health_history() == expected
        assert await new.cleanup_old_events(retention_days=1) == 0
