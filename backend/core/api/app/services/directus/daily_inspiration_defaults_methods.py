# backend/core/api/app/services/directus/daily_inspiration_defaults_methods.py
"""
Directus methods for the daily_inspiration_defaults collection.

Architecture:
- Stores daily-selected "top 3" inspiration entries per language.
- Populated once per day by the daily defaults selection Celery task.
- Content is denormalized from daily_inspiration_pool to avoid JOINs.
- Old dates are cleaned up automatically.
- The public /v1/default-inspirations endpoint reads from this table.
"""
import logging
from datetime import datetime, timedelta, timezone
from typing import List, Dict, Any, TYPE_CHECKING

import httpx

from backend.core.api.app.services.inspiration_data_client import read_inspiration_records

if TYPE_CHECKING:
    from backend.core.api.app.services.directus.directus import DirectusService

logger = logging.getLogger(__name__)

COLLECTION = "daily_inspiration_defaults"
_DATA_LAYER_READ_PATH = "/internal/v1/inspiration-defaults"
_DATA_LAYER_REPLACE_PATH = f"{_DATA_LAYER_READ_PATH}/replace"
_DATA_LAYER_PRUNE_PATH = f"{_DATA_LAYER_READ_PATH}/prune"


class DailyInspirationDefaultsMethods:
    """Directus CRUD for the daily_inspiration_defaults collection."""

    def __init__(
        self,
        directus_service_instance: "DirectusService",
        data_client: httpx.AsyncClient | None = None,
        write_client: httpx.AsyncClient | None = None,
    ) -> None:
        self.directus_service = directus_service_instance
        self._data_client = data_client
        self._write_client = write_client

    # ──────────────────────────────────────────────────────────────────────────
    # Read: get today's defaults for a given language
    # ──────────────────────────────────────────────────────────────────────────

    async def get_defaults_for_date(
        self,
        date_str: str,
        language: str,
    ) -> List[Dict[str, Any]]:
        """
        Fetch today's default inspirations for a language.

        Args:
            date_str: Date string in YYYY-MM-DD format (UTC).
            language: Language code (e.g. 'en', 'de').

        Returns:
            List of up to 10 default inspiration records, ordered by position.
        """
        if self._data_client is not None:
            return await read_inspiration_records(
                self._data_client, _DATA_LAYER_READ_PATH, {"date": date_str, "language": language}, 10,
            )

        try:
            items = await self.directus_service.get_items(
                COLLECTION,
                {
                    "filter": {
                        "_and": [
                            {"date": {"_eq": date_str}},
                            {"language": {"_eq": language}},
                        ]
                    },
                    "sort": ["position"],
                    "limit": 10,
                },
                admin_required=True,
            )
            return items or []
        except Exception as exc:
            logger.error(
                "[InspirationDefaults] get_defaults_for_date failed for date=%s lang=%s: %s",
                date_str,
                language,
                exc,
                exc_info=True,
            )
            return []

    async def get_audit_entries(self, limit: int = 200) -> list[dict[str, Any]]:
        """Return recent curated defaults in stable order for the Python audit."""
        if self._data_client is not None:
            return await read_inspiration_records(
                self._data_client, f"{_DATA_LAYER_READ_PATH}/audit", {"limit": limit}, limit,
            )
        return await self.directus_service.get_items(
            COLLECTION, {"sort": ["-date", "id"], "limit": limit}, admin_required=True,
        ) or []

    # ──────────────────────────────────────────────────────────────────────────
    # Write: set today's defaults (called by the daily selection job)
    # ──────────────────────────────────────────────────────────────────────────

    async def set_defaults_for_date(
        self,
        date_str: str,
        language: str,
        pool_entries: List[Dict[str, Any]],
    ) -> int:
        """
        Write the daily defaults for a language.  Deletes any existing entries
        for the same date+language first (idempotent).

        Args:
            date_str: Date string in YYYY-MM-DD format (UTC).
            language: Language code.
            pool_entries: List of up to 10 pool entry dicts (from daily_inspiration_pool)
                          to store as today's defaults.

        Returns:
            Number of entries successfully written.
        """
        now_iso = datetime.now(timezone.utc).isoformat()
        entries = [
            {
                "pool_entry_id": str(entry.get("id", "")),
                # Denormalized content
                "phrase": entry.get("phrase", ""),
                "title": entry.get("title", ""),
                "assistant_response": entry.get("assistant_response", ""),
                "category": entry.get("category", ""),
                "content_type": entry.get("content_type", "video"),
                "youtube_id": entry.get("youtube_id", ""),
                "video_title": entry.get("video_title"),
                "video_description": entry.get("video_description"),
                "editorial_review": entry.get("editorial_review"),
                "video_thumbnail_url": entry.get("video_thumbnail_url"),
                "video_channel_name": entry.get("video_channel_name"),
                "video_view_count": entry.get("video_view_count"),
                "video_duration_seconds": entry.get("video_duration_seconds"),
                "video_published_at": entry.get("video_published_at"),
                "wiki_metadata": entry.get("wiki_metadata"),
                "feature_metadata": entry.get("feature_metadata"),
                "follow_up_suggestions": entry.get("follow_up_suggestions", "[]"),
                "generated_at": entry.get("generated_at", 0),
                "created_at": now_iso,
            }
            for entry in pool_entries[:10]
        ]
        if self._write_client is not None:
            written = await self._write_defaults(
                self._write_client, _DATA_LAYER_REPLACE_PATH,
                {"date": date_str, "language": language, "entries": entries}, "written", len(entries),
            )
            if written != len(entries):
                logger.warning("Rust inspiration replacement did not confirm the entire batch")
                return 0
            return written

        await self._delete_for_date_language(date_str, language)
        created = 0
        for position, entry in enumerate(entries, start=1):
            payload = {**entry, "date": date_str, "language": language, "position": position}
            try:
                success, _result = await self.directus_service.create_item(
                    COLLECTION, payload
                )
                if success:
                    created += 1
                else:
                    logger.warning(
                        "[InspirationDefaults] Failed to create default pos=%d for date=%s lang=%s",
                        position,
                        date_str,
                        language,
                    )
            except Exception as exc:
                logger.error(
                    "[InspirationDefaults] create_item failed for pos=%d date=%s lang=%s: %s",
                    position,
                    date_str,
                    language,
                    exc,
                    exc_info=True,
                )

        if created > 0:
            logger.info(
                "[InspirationDefaults] Set %d defaults for date=%s lang=%s",
                created,
                date_str,
                language,
            )
        return created

    @staticmethod
    async def _write_defaults(
        client: httpx.AsyncClient, path: str, payload: dict[str, Any], result_key: str, maximum: int,
    ) -> int:
        """Return the committed count without exposing internal credentials in logs."""
        try:
            response = await client.post(path, json=payload)
            response.raise_for_status()
            result = response.json()
        except (httpx.HTTPError, ValueError) as error:
            logger.warning("Rust inspiration write failed: %s", type(error).__name__)
            return 0
        count = result.get(result_key) if isinstance(result, dict) else None
        if type(count) is not int or not 0 <= count <= maximum:
            logger.warning("Rust inspiration write returned an invalid row count")
            return 0
        return count

    # ──────────────────────────────────────────────────────────────────────────
    # Cleanup: delete old dates
    # ──────────────────────────────────────────────────────────────────────────

    async def delete_old_defaults(self, keep_date_str: str) -> int:
        """
        Delete all default entries with date != keep_date_str (and != yesterday).

        Keeps today's and yesterday's defaults (yesterday is used as fallback
        when celery beat misses the daily run). Deletes everything older.

        The Directus ``date`` field is typed as ``string``, so comparison
        operators like ``_lt`` are not supported. Instead we use ``_nin``
        (not-in) to exclude the dates we want to keep.

        Args:
            keep_date_str: YYYY-MM-DD string for today (UTC).

        Returns:
            Number of deleted entries.
        """
        if self._write_client is not None:
            return await self._write_defaults(
                self._write_client, _DATA_LAYER_PRUNE_PATH, {"keep_date": keep_date_str}, "deleted", 500,
            )

        try:
            # Keep today and yesterday (yesterday serves as fallback)
            yesterday_str = (
                datetime.strptime(keep_date_str, "%Y-%m-%d")
                - timedelta(days=1)
            ).strftime("%Y-%m-%d")

            items = await self.directus_service.get_items(
                COLLECTION,
                {
                    "filter": {
                        "date": {"_nin": [keep_date_str, yesterday_str]},
                    },
                    "fields": ["id"],
                    "limit": 500,
                },
                admin_required=True,
            )

            if not items:
                return 0

            deleted = 0
            for item in items:
                item_id = item.get("id")
                if not item_id:
                    continue
                try:
                    success = await self.directus_service.delete_item(
                        COLLECTION, str(item_id)
                    )
                    if success:
                        deleted += 1
                except Exception as del_exc:
                    logger.warning(
                        "[InspirationDefaults] Failed to delete old default id=%s: %s",
                        item_id,
                        del_exc,
                    )

            if deleted > 0:
                logger.info(
                    "[InspirationDefaults] Cleaned up %d old defaults (kept %s and %s)",
                    deleted,
                    keep_date_str,
                    yesterday_str,
                )
            return deleted

        except Exception as exc:
            logger.error(
                "[InspirationDefaults] delete_old_defaults failed: %s",
                exc,
                exc_info=True,
            )
            return 0

    # ──────────────────────────────────────────────────────────────────────────
    # Internal helpers
    # ──────────────────────────────────────────────────────────────────────────

    async def _delete_for_date_language(
        self, date_str: str, language: str
    ) -> int:
        """Delete all entries for a specific date + language (idempotent write prep)."""
        try:
            items = await self.directus_service.get_items(
                COLLECTION,
                {
                    "filter": {
                        "_and": [
                            {"date": {"_eq": date_str}},
                            {"language": {"_eq": language}},
                        ]
                    },
                    "fields": ["id"],
                    "limit": 10,
                },
                admin_required=True,
            )

            if not items:
                return 0

            deleted = 0
            for item in items:
                item_id = item.get("id")
                if not item_id:
                    continue
                try:
                    success = await self.directus_service.delete_item(
                        COLLECTION, str(item_id)
                    )
                    if success:
                        deleted += 1
                except Exception:
                    pass

            return deleted

        except Exception:
            return 0
