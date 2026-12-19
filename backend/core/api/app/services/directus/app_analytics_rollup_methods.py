"""Daily analytics rollup with an independently switchable Rust backend."""

from collections import Counter
from datetime import datetime, timezone
import logging
from typing import TYPE_CHECKING, Any

import httpx

from backend.core.api.app.services.data_layer_client import create_client

if TYPE_CHECKING:
    from backend.core.api.app.services.directus.directus import DirectusService

logger = logging.getLogger(__name__)
DIMENSIONS = ("app_id", "skill_id", "model_used", "focus_mode_id", "settings_memory_type")
DAILY_COLLECTION = "app_analytics_daily"


def create_analytics_rollup_writer() -> httpx.AsyncClient | None:
    """Provision the separate credential for the scheduled daily rollup."""
    return create_client("OPENMATES_ANALYTICS_ROLLUP_BACKEND", "OPENMATES_DATA_ANALYTICS_ROLLUP_TOKEN")


class AppAnalyticsRollupMethods:
    """Update the derived day counts and preserve established summary row IDs."""

    def __init__(
        self, directus: "DirectusService", writer: httpx.AsyncClient | None = None,
    ) -> None:
        self._directus = directus
        self._writer = writer

    async def aggregate_day(self, day: str) -> dict[str, Any]:
        """Return the committed analytical counts for a UTC date."""
        if self._writer is not None:
            response = await self._writer.post("/internal/v1/app-analytics/aggregate-day", json={"date": day})
            response.raise_for_status()
            counts = response.json()
            if not isinstance(counts, dict) or any(
                type(counts.get(key)) is not int or counts[key] < 0 for key in ("events", "aggregated")
            ) or counts["aggregated"] > counts["events"]:
                raise ValueError("Invalid app analytics rollup response")
            result = {"success": True, "date": day, "aggregated": counts["aggregated"]}
            if counts["events"]:
                result["events"] = counts["events"]
            return result

        day_start = int(datetime.strptime(day, "%Y-%m-%d").replace(tzinfo=timezone.utc).timestamp())
        events = await self._directus.get_items(
            "app_analytics",
            params={
                "filter": {"_and": [
                    {"timestamp": {"_gte": day_start}},
                    {"timestamp": {"_lt": day_start + 86400}},
                ]},
                "limit": -1,
                "fields": list(DIMENSIONS),
            },
        )
        if not events:
            return {"success": True, "date": day, "aggregated": 0}
        counts = Counter(tuple(event.get(field) or None for field in DIMENSIONS) for event in events)
        upserted = 0
        for dimensions, count in counts.items():
            fields = dict(zip(DIMENSIONS, dimensions))
            filters = [{"date": {"_eq": day}}]
            filters.extend(
                {field: {"_eq": value} if value is not None else {"_null": True}}
                for field, value in fields.items()
            )
            try:
                existing = await self._directus.get_items(
                    DAILY_COLLECTION, params={"filter": {"_and": filters}, "limit": 1},
                )
                if existing:
                    await self._directus.update_item(
                        DAILY_COLLECTION, existing[0]["id"], {"count": count}, admin_required=True,
                    )
                else:
                    await self._directus.create_item(
                        DAILY_COLLECTION, {"date": day, **fields, "count": count}, admin_required=True,
                    )
                upserted += 1
            except (httpx.HTTPError, ValueError, KeyError) as error:
                logger.error("App analytics rollup could not update a group: %s", error, exc_info=True)
        return {"success": True, "date": day, "events": len(events), "aggregated": upserted}
