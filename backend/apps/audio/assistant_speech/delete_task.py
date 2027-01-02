# backend/apps/audio/assistant_speech/delete_task.py
#
# Lifecycle cleanup for assistant-response speech. It removes each segment's
# private chatfiles object and upload_files record before deleting durable speech
# metadata; source text is never loaded or emitted during cleanup. An hourly sweep
# repeats the cleanup of a recorded deletion that did not finish.

from __future__ import annotations

import asyncio
import hashlib
import logging
from datetime import datetime, timedelta, timezone
from typing import Any

from backend.apps.audio.assistant_speech.persistence import cleanup_generated_speech_asset, delete_speech_assets
from backend.core.api.app.tasks.base_task import BaseServiceTask
from backend.core.api.app.tasks.celery_config import app
from backend.shared.python_utils.storage_availability import initialize_task_storage

logger = logging.getLogger(__name__)

DELETION_FENCES = "chat_recovery_chat_deletion_fences"
SWEEP_PAGE = 200
# The direct job and its retries take about 16 minutes; the sweep only follows after them.
SWEEP_AFTER = timedelta(minutes=30)


@app.task(bind=True, name="apps.audio.tasks.assistant_speech_delete", base=BaseServiceTask, queue="app_music", autoretry_for=(Exception,), retry_backoff=30, retry_jitter=False, max_retries=5, acks_late=True, reject_on_worker_lost=True)
def assistant_speech_delete_task(self: BaseServiceTask, arguments: dict[str, Any]) -> None:
    """Delete all generated files and metadata for one owner-scoped response."""
    asyncio.run(_async_delete_assistant_speech(self, arguments))


async def _async_delete_assistant_speech(task: BaseServiceTask, arguments: dict[str, Any]) -> None:

    async def delete_asset(segment: dict[str, object]) -> None:
        asset_ids = {segment.get("generated_asset_id"), segment.get("pending_generated_asset_id")} - {None, ""}
        for asset_id in asset_ids:
            await cleanup_generated_speech_asset(
                task._directus_service,
                str(asset_id),
                delete_file=lambda file_key: s3.delete_file(bucket_key="chatfiles", file_key=file_key),
                fallback_file_key=(
                    f"{arguments['user_id']}/assistant_speech/{asset_id}/original.mp3"
                    if asset_id == segment.get("pending_generated_asset_id") else None
                ),
            )

    try:
        await task.initialize_core_services()
        s3 = await initialize_task_storage(task)
        await delete_speech_assets(
            task._directus_service,
            user_id=str(arguments["user_id"]),
            chat_id=str(arguments["chat_id"]),
            assistant_message_id=str(arguments["assistant_message_id"]),
            delete_asset=delete_asset,
        )
    finally:
        await task.cleanup_services()


@app.task(bind=True, name="apps.audio.tasks.assistant_speech_delete_sweep", base=BaseServiceTask, queue="app_music")
def assistant_speech_delete_sweep_task(self: BaseServiceTask) -> dict[str, int]:
    """Repeat the cleanup of deleted responses whose own job did not finish."""
    async def run() -> dict[str, int]:
        try:
            await self.initialize_core_services()
            leftovers = await find_unfinished_speech_deletions(self._directus_service, now=datetime.now(timezone.utc))
            for user_id, chat_id, message_id in leftovers:
                app.send_task(
                    "apps.audio.tasks.assistant_speech_delete",
                    kwargs={"arguments": {"user_id": user_id, "chat_id": chat_id, "assistant_message_id": message_id}},
                    queue="app_music",
                )
            if leftovers:
                logger.warning("Assistant speech cleanup repeated for %d deleted responses", len(leftovers))
            return {"responses": len(leftovers)}
        finally:
            await self.cleanup_services()
    return asyncio.run(run())


async def find_unfinished_speech_deletions(directus: Any, *, now: datetime) -> list[tuple[str, str, str]]:
    """Responses with speech left although their chat or message is recorded as deleted.

    "cancelled" alone proves nothing: an interrupted answer in a living chat has it
    too. Only the permanent deletion record of exactly this chat or message counts.
    """
    found: set[tuple[str, str, str]] = set()
    offset = 0
    while True:
        rows = await _strict_items(directus, "assistant_speech_segments", {
            "filter[status][_eq]": "cancelled", "fields": "id,user_id,chat_id,assistant_message_id",
            "sort": "id", "limit": SWEEP_PAGE, "offset": offset,
        })
        responses = {
            (str(row["user_id"]), str(row["chat_id"]), str(row["assistant_message_id"]))
            for row in rows if row.get("user_id") and row.get("chat_id") and row.get("assistant_message_id")
        } - found
        if responses:
            found |= await _recorded_as_deleted(directus, responses, before=now - SWEEP_AFTER)
        if len(rows) < SWEEP_PAGE:
            return sorted(found)
        offset += SWEEP_PAGE


async def _recorded_as_deleted(
    directus: Any, responses: set[tuple[str, str, str]], *, before: datetime,
) -> set[tuple[str, str, str]]:
    chats: set[str] = set()
    messages: set[tuple[str, str, str]] = set()
    chat_ids = ",".join(sorted({chat_id for _, chat_id, _ in responses}))
    hashes = {message_id: _sha256(message_id) for _, _, message_id in responses}
    # Whole chats and single messages apart, so that a chat with many deleted
    # messages cannot push another chat's record out of a bounded answer.
    records = await _strict_items(directus, DELETION_FENCES, {
        "filter[id][_in]": chat_ids, "fields": "id,chat_id,scope,fenced_at", "limit": -1,
    })
    records += await _strict_items(directus, DELETION_FENCES, {
        "filter[chat_id][_in]": chat_ids, "filter[scope][_eq]": "message",
        "filter[hashed_message_id][_in]": ",".join(sorted(hashes.values())),
        "fields": "id,chat_id,scope,hashed_user_id,hashed_message_id,fenced_at", "limit": -1,
    })
    for record in records:
        if not _older_than(record.get("fenced_at"), before):
            continue
        chat_id = str(record.get("chat_id") or "")
        if record.get("scope") == "message":
            messages.add((str(record.get("hashed_user_id")), chat_id, str(record.get("hashed_message_id"))))
        elif record.get("scope") in (None, "chat") and record.get("id") == chat_id:
            chats.add(chat_id)
    return {
        (user_id, chat_id, message_id) for user_id, chat_id, message_id in responses
        if chat_id in chats or (_sha256(user_id), chat_id, hashes[message_id]) in messages
    }


async def _strict_items(directus: Any, collection: str, params: dict[str, object]) -> list[dict[str, Any]]:
    rows = await directus.get_items(collection, params=params, no_cache=True, raise_on_error=True)
    if not isinstance(rows, list):
        raise RuntimeError(f"Assistant speech sweep could not read {collection}")
    return rows


def _older_than(value: object, before: datetime) -> bool:
    if not isinstance(value, str):
        return False
    recorded = datetime.fromisoformat(value.replace("Z", "+00:00"))
    # Directus returns the UTC column without a zone.
    return (recorded if recorded.tzinfo else recorded.replace(tzinfo=timezone.utc)) <= before


def _sha256(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()
