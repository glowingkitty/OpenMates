"""Verify health-event read adapters against the real, isolated Directus fixture."""

import os
from pathlib import Path

import httpx

from backend.core.api.app.services.directus.health_event_methods import (
    HealthEventMethods,
    HealthStatusUnavailable,
    create_health_event_reader,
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
