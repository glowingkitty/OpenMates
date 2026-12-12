"""The encrypted chat key the typing event carries to the user's other devices.

The ``ai_typing_started`` event arrives before the reply, so it carries the
chat's wrapped key (ciphertext; the server never sees the plain key) and a
secondary device can decrypt the reply without inventing a wrong random key.
The key is read from the chat list cache and, when that misses (common for a
new chat), from Directus. That Directus read took about 0.24 s on a loaded dev
host (TASK-4218), so the task starts it when preprocessing begins and only
awaits it when the typing payload is built.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

import httpx

from backend.core.api.app.services.directus import DirectusService
from backend.core.api.app.utils.chat_id import is_valid_uuid

logger = logging.getLogger(__name__)


async def _read_encrypted_chat_key(cache_service: Any, user_id: str, chat_id: str, task_id: str) -> str | None:
    started = asyncio.get_running_loop().time()
    item = await cache_service.get_chat_list_item_data(user_id, chat_id)
    key = getattr(item, "encrypted_chat_key", None) if item else None
    source = "cache"
    if not key and is_valid_uuid(chat_id):
        source = "directus"
        rows = await DirectusService().get_items("chats", {
            "filter[id][_eq]": chat_id, "fields": "encrypted_chat_key", "limit": 1,
        })
        key = rows[0].get("encrypted_chat_key") if rows else None
        if not key:
            logger.info("[Task ID: %s] encrypted_chat_key not yet in Directus (very new chat)", task_id)
    logger.info("[Task ID: %s] [PRE_MAIN] stage=typing_chat_key source=%s found=%s elapsed_ms=%.1f",
                task_id, source, bool(key), (asyncio.get_running_loop().time() - started) * 1000)
    return key


def begin_typing_chat_key(cache_service: Any, user_id: str, chat_id: str, task_id: str) -> asyncio.Task[str | None]:
    """Start the key read now; the typing payload awaits it later with ``typing_chat_key``."""
    return asyncio.create_task(_read_encrypted_chat_key(cache_service, user_id, chat_id, task_id))


async def typing_chat_key(task: asyncio.Task[str | None], cache_service: Any, user_id: str, chat_id: str,
                          task_id: str) -> str | None:
    """The key, or None when it is unavailable; the typing event is still sent without it.

    A brand-new chat's key may reach the cache while preprocessing runs, after
    the early read missed it, so a miss checks the cache once more.
    """
    try:
        key = await task
        if not key:
            item = await cache_service.get_chat_list_item_data(user_id, chat_id)
            key = getattr(item, "encrypted_chat_key", None) if item else None
        return key
    except (httpx.HTTPError, OSError, RuntimeError, ValueError, TypeError) as error:
        logger.warning("[Task ID: %s] Could not fetch encrypted_chat_key for typing event: %s",
                       task_id, type(error).__name__)
        return None
