# backend/core/api/app/services/directus/reminder_methods.py
#
# Directus CRUD methods for the reminders collection.
# The reminders table is the durable source of truth; the Dragonfly cache ZSET
# is a disposable hot index rebuilt from this table on startup or cache miss.
#
# All content fields are vault-encrypted (prompt, chat history, chat title,
# chat IDs, user ID). Only scheduling metadata (trigger_at, status) is stored
# in plaintext to enable efficient DB queries.
#
# Reference: docs/apps/reminder.md

import json
import logging
import time
from typing import Dict, Any, Optional, List

import httpx

from backend.core.api.app.services.data_layer_client import create_client

logger = logging.getLogger(__name__)

# Directus collection name
COLLECTION = "reminders"

# Hot cache window: reminders due within this many seconds are loaded into cache
HOT_CACHE_WINDOW_SECONDS = 48 * 3600  # 48 hours


def create_reminder_owner_reader() -> httpx.AsyncClient | None:
    """Provision the separate credential for authorized owner listings."""
    return create_client("OPENMATES_REMINDERS_OWNER_READ_BACKEND", "OPENMATES_DATA_REMINDERS_READ_TOKEN")


def create_reminder_system_reader() -> httpx.AsyncClient | None:
    """Provision the separate credential for authorized lookups and scheduler reads."""
    return create_client("OPENMATES_REMINDERS_SYSTEM_READ_BACKEND", "OPENMATES_DATA_REMINDERS_SYSTEM_TOKEN")


def create_reminder_writer() -> httpx.AsyncClient | None:
    """Provision the insert-only credential for new reminders."""
    return create_client("OPENMATES_REMINDERS_CREATE_BACKEND", "OPENMATES_DATA_REMINDERS_CREATE_TOKEN")


def create_reminder_owner_writer() -> httpx.AsyncClient | None:
    """Provision the separate credential for settings and owner cancellation."""
    return create_client("OPENMATES_REMINDERS_OWNER_WRITE_BACKEND", "OPENMATES_DATA_REMINDERS_OWNER_WRITE_TOKEN")


def create_reminder_system_writer() -> httpx.AsyncClient | None:
    """Provision the separate scheduler and email delivery credential."""
    return create_client("OPENMATES_REMINDERS_SYSTEM_WRITE_BACKEND", "OPENMATES_DATA_REMINDERS_SYSTEM_WRITE_TOKEN")


class ReminderMethods:
    """
    Methods for CRUD operations on the reminders Directus collection.

    This class follows the same pattern as HealthEventMethods, ChatMethods, etc.
    All methods access Directus via the parent DirectusService instance (self.ds).
    """

    def __init__(
        self, directus_service, owner_reader: httpx.AsyncClient | None = None,
        system_reader: httpx.AsyncClient | None = None,
        writer: httpx.AsyncClient | None = None,
        owner_writer: httpx.AsyncClient | None = None,
        system_writer: httpx.AsyncClient | None = None,
    ):
        """
        Initialize ReminderMethods.

        Args:
            directus_service: The parent DirectusService instance.
        """
        self.ds = directus_service
        self._owner_reader = owner_reader
        self._system_reader = system_reader
        self._writer = writer
        self._owner_writer = owner_writer
        self._system_writer = system_writer

    @staticmethod
    async def _write_rust_patch(
        writer: httpx.AsyncClient, path: str, payload: dict[str, Any],
    ) -> bool:
        """Acknowledge the update only when exactly one row changed."""
        response = await writer.post(f"/internal/v1/reminders/{path}", json=payload)
        response.raise_for_status()
        summary = response.json()
        count = summary.get("updated") if isinstance(summary, dict) else None
        return type(count) is int and count == 1

    @staticmethod
    async def _read_rust_reminders(
        reader: httpx.AsyncClient, path: str, payload: dict[str, Any], limit: int,
    ) -> list[dict[str, Any]]:
        """Validate the bounded reply without logging reminder payloads."""
        response = await reader.post(f"/internal/v1/reminders/{path}", json=payload)
        response.raise_for_status()
        items = response.json()
        if not isinstance(items, list) or len(items) > limit or any(
            not isinstance(item, dict) for item in items
        ):
            raise ValueError("Invalid Rust reminder response")
        return items

    @staticmethod
    async def _read_rust_window(reader: httpx.AsyncClient, due_before: int) -> list[dict[str, Any]]:
        """Only return a complete snapshot to the hot-cache loader."""
        reminders = []
        complete = None
        async with reader.stream(
            "POST", "/internal/v1/reminders/window", json={"due_before": due_before},
        ) as response:
            response.raise_for_status()
            async for line in response.aiter_lines():
                record = json.loads(line)
                if complete is not None or not isinstance(record, dict):
                    raise ValueError("Invalid reminder snapshot stream")
                if "complete" in record:
                    complete = record["complete"]
                    if type(complete) is not int:
                        raise ValueError("Invalid reminder snapshot count")
                else:
                    reminders.append(record)
        if complete != len(reminders):
            raise ValueError("Incomplete reminder snapshot")
        return reminders

    async def create_reminder(self, reminder_data: Dict[str, Any]) -> bool:
        """
        Persist a new reminder in durable storage.

        Args:
            reminder_data: Dict with all reminder fields. Must include at minimum:
                - id (UUID)
                - hashed_user_id
                - encrypted_user_id
                - encrypted_prompt
                - vault_key_id
                - trigger_at
                - status

        Returns:
            True if created successfully, False otherwise.
        """
        try:
            reminder_id = reminder_data.get("id")
            if not reminder_id:
                logger.error("[REMINDER_DB] Cannot create reminder: missing id")
                return False

            if self._writer is not None:
                response = await self._writer.post("/internal/v1/reminders/create", json=reminder_data)
                response.raise_for_status()
                result = response.json()
                inserted = result.get("inserted") if isinstance(result, dict) else None
                success = type(inserted) is int and inserted == 1
            else:
                success, result = await self.ds.create_item(COLLECTION, reminder_data)

            if success:
                logger.info(
                    f"[REMINDER_DB] Created reminder {reminder_id} in durable storage, "
                    f"trigger_at={reminder_data.get('trigger_at')}"
                )
            else:
                logger.error(f"[REMINDER_DB] Failed to create reminder {reminder_id}: {result}")

            return success

        except Exception as e:
            logger.error(f"[REMINDER_DB] Error creating reminder: {e}", exc_info=True)
            return False

    async def update_reminder(
        self, reminder_id: str, update_data: Dict[str, Any],
        *, owner_hash: str | None = None, expected_status: str | None = None,
    ) -> bool:
        """
        Update fields on an existing reminder.

        Args:
            reminder_id: The reminder UUID.
            update_data: Dict of fields to update (e.g., status, trigger_at, occurrence_count).
            owner_hash: The authenticated owner for a user-facing edit.
            expected_status: The prior state the caller checked, when required by the operation.

        Returns:
            True if updated successfully, False otherwise.
        """
        try:
            if not reminder_id:
                return False

            if owner_hash is not None and self._owner_writer is not None:
                result = await self._write_rust_patch(
                    self._owner_writer, "update-owner",
                    {"id": reminder_id, "owner_hash": owner_hash,
                     "expected_status": expected_status, "patch": update_data},
                )
            elif owner_hash is None and self._system_writer is not None:
                result = await self._write_rust_patch(
                    self._system_writer, "update-system", {"id": reminder_id, "patch": update_data},
                )
            else:
                result = await self.ds.update_item(COLLECTION, reminder_id, update_data)

            if result:
                logger.debug(f"[REMINDER_DB] Updated reminder {reminder_id}: {list(update_data.keys())}")
                return True
            else:
                logger.error(f"[REMINDER_DB] Failed to update reminder {reminder_id}")
                return False

        except Exception as e:
            logger.error(f"[REMINDER_DB] Error updating reminder {reminder_id}: {e}", exc_info=True)
            return False

    async def get_reminder(self, reminder_id: str) -> Optional[Dict[str, Any]]:
        """
        Get a single reminder by ID.

        Args:
            reminder_id: The reminder UUID.

        Returns:
            Reminder data dict or None if not found.
        """
        try:
            if not reminder_id:
                return None

            if self._system_reader is not None:
                items = await self._read_rust_reminders(self._system_reader, "record", {"id": reminder_id}, 1)
                return items[0] if items else None

            items = await self.ds.get_items(COLLECTION, {
                "filter[id][_eq]": reminder_id,
                "limit": 1,
            }, no_cache=True)

            if items and len(items) > 0:
                return items[0]
            return None

        except Exception as e:
            logger.error(f"[REMINDER_DB] Error getting reminder {reminder_id}: {e}", exc_info=True)
            return None

    async def get_user_reminders(
        self,
        hashed_user_id: str,
        status_filter: Optional[str] = "pending",
        limit: int = 100,
    ) -> List[Dict[str, Any]]:
        """
        Get all reminders for a user, optionally filtered by status.

        Args:
            hashed_user_id: SHA256 hash of the user's UUID.
            status_filter: Filter by status ('pending', 'fired', 'cancelled') or None for all.
            limit: Maximum number of results (default 100).

        Returns:
            List of reminder data dicts sorted by trigger_at ascending.
        """
        try:
            if not hashed_user_id:
                return []

            if self._owner_reader is not None:
                page_size = min(max(1, limit), 1000)
                items = await self._read_rust_reminders(
                    self._owner_reader, "list",
                    {"owner_hash": hashed_user_id, "status": status_filter or None, "limit": page_size},
                    page_size,
                )
                if any(item.get("hashed_user_id") != hashed_user_id for item in items):
                    raise ValueError("Invalid owner reminder response")
                return items

            params: Dict[str, Any] = {
                "filter[hashed_user_id][_eq]": hashed_user_id,
                "sort": "trigger_at",
                "limit": min(max(1, limit), 1000),
            }

            if status_filter:
                params["filter[status][_eq]"] = status_filter

            items = await self.ds.get_items(COLLECTION, params)
            return items if items else []

        except Exception as e:
            logger.error(
                f"[REMINDER_DB] Error getting reminders for hashed_user {hashed_user_id[:16]}...: {e}",
                exc_info=True,
            )
            return []

    async def get_pending_reminders_in_window(
        self,
        window_seconds: int = HOT_CACHE_WINDOW_SECONDS,
    ) -> List[Dict[str, Any]]:
        """
        Get all pending reminders with trigger_at within the hot cache window.

        Used by the promotion task and startup cache warm-up to load near-term
        reminders into the Dragonfly ZSET.

        Args:
            window_seconds: How far ahead to look (default 48 hours).

        Returns:
            List of reminder data dicts.
        """
        try:
            current_time = int(time.time())
            window_end = current_time + window_seconds

            if self._system_reader is not None:
                items = await self._read_rust_window(self._system_reader, window_end)
            else:
                params: Dict[str, Any] = {
                    "filter": {
                        "_and": [
                            {"status": {"_eq": "pending"}},
                            {"trigger_at": {"_lte": window_end}},
                        ]
                    },
                    "sort": "trigger_at",
                    "limit": -1,
                }
                items = await self.ds.get_items(COLLECTION, params)
            count = len(items) if items else 0
            logger.info(
                f"[REMINDER_DB] Found {count} pending reminders within "
                f"{window_seconds // 3600}h window (trigger_at <= {window_end})"
            )
            return items if items else []

        except Exception as e:
            logger.error(f"[REMINDER_DB] Error getting reminders in window: {e}", exc_info=True)
            return []

    async def get_overdue_pending_reminders(self) -> List[Dict[str, Any]]:
        """
        Get pending reminders that are past their trigger time.

        These are reminders that should have fired but were missed (e.g., because
        the cache was empty during their trigger window). The fire task uses this
        as a fallback when the ZSET is empty.

        Returns:
            List of overdue reminder data dicts.
        """
        try:
            current_time = int(time.time())

            if self._system_reader is not None:
                items = await self._read_rust_reminders(
                    self._system_reader, "overdue", {"due_before": current_time}, 500,
                )
            else:
                params: Dict[str, Any] = {
                    "filter": {
                        "_and": [
                            {"status": {"_eq": "pending"}},
                            {"trigger_at": {"_lte": current_time}},
                        ]
                    },
                    "sort": "trigger_at",
                    "limit": 500,
                }
                items = await self.ds.get_items(COLLECTION, params)
            count = len(items) if items else 0
            if count > 0:
                logger.warning(
                    f"[REMINDER_DB] Found {count} overdue pending reminders (trigger_at <= {current_time})"
                )
            return items if items else []

        except Exception as e:
            logger.error(f"[REMINDER_DB] Error getting overdue reminders: {e}", exc_info=True)
            return []

    async def count_pending_reminders(self) -> int:
        """
        Count the total number of pending reminders in the database.

        Used for monitoring and admin stats.

        Returns:
            Number of pending reminders.
        """
        try:
            if self._system_reader is not None:
                response = await self._system_reader.get("/internal/v1/reminders/pending-count")
                response.raise_for_status()
                summary = response.json()
                count = summary.get("pending") if isinstance(summary, dict) else None
                if type(count) is not int or count < 0:
                    raise ValueError("Invalid pending reminder count")
                return count

            url = f"{self.ds.base_url}/items/{COLLECTION}?filter[status][_eq]=pending&limit=0&meta=filter_count"
            response = await self.ds._make_api_request("GET", url)

            if response.status_code == 200:
                data = response.json()
                meta = data.get("meta", {})
                return meta.get("filter_count", 0)

            return 0

        except Exception as e:
            logger.error(f"[REMINDER_DB] Error counting pending reminders: {e}", exc_info=True)
            return 0
