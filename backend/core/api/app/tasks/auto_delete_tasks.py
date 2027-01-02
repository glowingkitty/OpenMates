# backend/core/api/app/tasks/auto_delete_tasks.py
#
# Daily Celery Beat tasks for automatic deletion of stale data.
#
# ─── Task 1: auto_delete_old_chats ───────────────────────────────────────────
# Deletes old chats for users who have configured a retention period via
# Privacy → Auto Deletion → Chats.
#
# How it works:
#   - Users can set auto_delete_chats_after_days via POST /v1/settings/auto-delete-chats.
#   - This task runs daily at 02:30 UTC and queries for all users who have a
#     non-null value for that field.
#   - For each such user, it finds chats whose last_message_timestamp is older
#     than the configured retention period.
#   - Stale chats are passed to the existing persist_delete_chat Celery task,
#     which handles the full deletion pipeline:
#       drafts → messages → embeds (incl. shared embeds no longer needed) →
#       S3 files → upload_files records → storage counter update → chat record.
#
# Scalability and rate-limiting:
#   - Users are processed one at a time (not in parallel) to avoid thundering-herd.
#   - At most MAX_CHATS_PER_USER_PER_RUN chats are scheduled per user per run.
#     If a user has more stale chats, the remainder are caught the following day.
#   - Each chat deletion is dispatched as an independent Celery task, distributing
#     load across the persistence queue workers over time.
#
# Schedule: every day at 02:30 UTC (celery_config.py beat_schedule).
#
# ─── Task 2: auto_delete_old_issues ──────────────────────────────────────────
# Deletes all issue reports older than ISSUE_RETENTION_DAYS (14 days).
#
# How it works:
#   - This is a system-level policy — no per-user preference is required.
#   - The task runs daily at 03:00 UTC (staggered from chat auto-delete).
#   - It queries Directus for all issues whose created_at is older than the
#     retention cutoff.
#   - For each stale issue, it performs a full deletion:
#       1. Decrypt and delete the YAML report from S3 (if present)
#       2. Decrypt and delete the screenshot PNG from S3 (if present)
#       3. Delete the Directus record
#   - S3 failures are logged and skipped (do not abort the Directus delete).
#   - Issues are processed in batches of MAX_ISSUES_PER_RUN to limit system
#     load; remaining issues are handled in the next daily run.
#
# Architecture notes:
#   - S3 keys stored in Directus are Vault-encrypted; they must be decrypted
#     via EncryptionService before being passed to S3.
#   - The same deletion logic is used by inspect_issue.py --delete and the
#     DELETE /v1/admin/debug/issues/{id} REST endpoint.
#   - The S3 bucket already has a 365-day lifecycle policy. This task ensures
#     that both the Directus record AND the S3 objects are cleaned up at 14
#     days instead of waiting for S3 auto-expiry (which leaves orphaned DB rows).
#
# Schedule: every day at 03:00 UTC (celery_config.py beat_schedule).
#
# ─── Usage record retention ──────────────────────────────────────────────────
# Usage record retention is NOT handled by a Celery task.
#   - Directus rows: the existing monthly usage archive task
#     (usage.archive_old_entries) moves rows older than 3 months to S3, keeping
#     Directus lean. Nothing ever ages Directus rows beyond that.
#   - S3 archive objects: retention is enforced by the S3 bucket lifecycle
#     policy on `usage_archives` (3 years). See s3/config.py.
# A previous per-user usage auto-delete task was removed because its S3
# DeleteObject loop triggered bucket-wide throttling and stalled the API
# event loop (sync boto3 in async context).

import asyncio
import hashlib
import json
import logging
import time
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from backend.core.api.app.tasks.celery_config import app
from backend.core.api.app.services.directus import DirectusService
from backend.core.api.app.services.directus.items_gateway_routing import prefetch_legacy_credentials
from backend.core.api.app.services.direct_chat_access import is_personal_retention_chat
from backend.core.api.app.services.directus.user.device_management import (
    DEVICE_EXPIRY_DAYS,
    _normalize_device_list,
)
from backend.core.api.app.services.issue_report_screenshots import (
    decrypt_screenshot_keys,
    issue_has_screenshots,
)
from backend.core.api.app.services.s3.service import S3UploadService
from backend.core.api.app.utils.encryption import EncryptionService
from backend.core.api.app.utils.secrets_manager import SecretsManager
from backend.shared.python_utils.storage_availability import (
    is_storage_unavailable_error,
    require_storage_available,
)

logger = logging.getLogger(__name__)

# ─── Rate-limit constants ─────────────────────────────────────────────────────

# Maximum number of users to process per device-expiry daily run.
MAX_DEVICE_EXPIRY_USERS_PER_RUN: int = 500

# Maximum number of chats to schedule for deletion per user per daily run.
# If a user has more stale chats they will be handled over subsequent runs.
MAX_CHATS_PER_USER_PER_RUN: int = 100

# Maximum number of issues to delete per daily run.
# Issue volume is much lower than chats — 200 is a safe upper bound.
# If more stale issues exist they will be caught on subsequent runs.
MAX_ISSUES_PER_RUN: int = 200

# System-level retention period for issue reports (in days).
# Issues older than this are unconditionally deleted (Directus + S3).
ISSUE_RETENTION_DAYS: int = 14

# ─── Core logic ──────────────────────────────────────────────────────────────


async def _process_auto_delete_for_user(
    user_id: str,
    cutoff_ts: int,
    directus_service: DirectusService,
) -> int:
    """
    Find and schedule deletion for stale chats belonging to one user.

    Args:
        user_id:           Plaintext user ID.
        cutoff_ts:         Unix timestamp; chats last updated before this are stale.
        directus_service:  Authenticated Directus service.

    Returns:
        Number of chats scheduled for deletion.
    """
    hashed_user_id = hashlib.sha256(user_id.encode()).hexdigest()

    # Query chats that belong to this user and haven't had any message since cutoff.
    # We use last_message_timestamp (most recent completed message) as the primary
    # staleness signal. We fall back to last_edited_overall_timestamp to catch
    # chats that were opened but never sent a message (draft-only chats).
    params = {
        'filter[hashed_user_id][_eq]': hashed_user_id,
        'filter[hashed_team_id][_null]': True,
        # Chat must be stale by BOTH message and edit timestamps (more conservative).
        # Using _lt (less than) on the cutoff so we only delete genuinely old chats.
        'filter[last_message_timestamp][_lt]': cutoff_ts,
        'filter[last_message_timestamp][_nnull]': True,  # Must have at least one message
        'fields': 'id,hashed_user_id,hashed_team_id,chat_visibility,participant_user_hashes,participant_key_envelopes',
        'limit': MAX_CHATS_PER_USER_PER_RUN,
        'sort': 'last_message_timestamp',  # oldest first
    }

    stale_chats = await directus_service.get_items(
        'chats', params=params, no_cache=True, admin_required=True, raise_on_error=True,
    )

    if not stale_chats or not isinstance(stale_chats, list):
        return 0

    chat_ids = [
        c['id'] for c in stale_chats
        if c.get('id') and is_personal_retention_chat(c, hashed_user_id)
    ]
    if not chat_ids:
        return 0

    # Dispatch persist_delete_chat for each stale chat.
    # We use the existing Celery task so the full deletion pipeline runs
    # (embeds, S3, upload_files, storage counter update).
    scheduled_count = 0
    for chat_id in chat_ids:
        try:
            live_chat = await directus_service.chat.get_chat_metadata(
                chat_id, admin_required=True,
            )
            if not is_personal_retention_chat(live_chat, hashed_user_id):
                continue
            app.send_task(
                'app.tasks.persistence_tasks.persist_delete_chat',
                kwargs={'user_id': user_id, 'chat_id': chat_id},
                queue='persistence',
            )
            scheduled_count += 1
        except Exception as dispatch_err:
            logger.error(
                f"[AutoDelete] Failed to dispatch deletion for chat {chat_id} "
                f"(user {user_id[:8]}...): {dispatch_err}"
            )

    logger.info(
        f"[AutoDelete] Scheduled {scheduled_count} chat(s) for deletion "
        f"for user {user_id[:8]}... (cutoff: {cutoff_ts})."
    )
    return scheduled_count


async def _async_auto_delete_old_chats() -> Dict[str, Any]:
    """
    Main async logic for the daily auto-delete run.

    1. Query all users who have auto_delete_chats_after_days set.
    2. For each user, compute the cutoff timestamp and dispatch deletions.
    3. Return a summary dict for logging/monitoring.
    """
    run_start = time.time()
    logger.info("[AutoDelete] Starting daily auto-delete run.")

    directus_service = DirectusService()

    summary: Dict[str, Any] = {
        'users_processed': 0,
        'chats_scheduled': 0,
        'users_failed': 0,
        'duration_seconds': 0.0,
    }

    try:
        await prefetch_legacy_credentials(directus_service)

        # Fetch all users with a non-null auto_delete_chats_after_days.
        # We only need id and auto_delete_chats_after_days.
        params = {
            'filter[auto_delete_chats_after_days][_nnull]': True,
            'fields': 'id,auto_delete_chats_after_days',
            'limit': -1,
        }
        users_with_auto_delete = await directus_service.get_items(
            'directus_users', params=params, no_cache=True
        )

        if not users_with_auto_delete or not isinstance(users_with_auto_delete, list):
            logger.info("[AutoDelete] No users with auto-delete configured. Nothing to do.")
            return summary

        logger.info(
            f"[AutoDelete] Found {len(users_with_auto_delete)} user(s) "
            f"with auto-delete configured."
        )

        now_ts = int(time.time())

        for user_record in users_with_auto_delete:
            user_id = user_record.get('id')
            days = user_record.get('auto_delete_chats_after_days')

            if not user_id or not days or int(days) <= 0:
                continue

            cutoff_ts = now_ts - int(days) * 86400  # seconds per day

            try:
                chats_scheduled = await _process_auto_delete_for_user(
                    user_id=user_id,
                    cutoff_ts=cutoff_ts,
                    directus_service=directus_service,
                )
                summary['users_processed'] += 1
                summary['chats_scheduled'] += chats_scheduled
            except Exception as user_err:
                logger.error(
                    f"[AutoDelete] Error processing user {user_id[:8]}...: {user_err}",
                    exc_info=True,
                )
                summary['users_failed'] += 1

        elapsed = time.time() - run_start
        summary['duration_seconds'] = round(elapsed, 2)

        logger.info(
            f"[AutoDelete] Daily run complete in {elapsed:.1f}s. "
            f"Users processed: {summary['users_processed']}, "
            f"Chats scheduled: {summary['chats_scheduled']}, "
            f"Failures: {summary['users_failed']}."
        )
        return summary

    except Exception as e:
        logger.error(f"[AutoDelete] Fatal error in auto-delete run: {e}", exc_info=True)
        raise


# ─── Celery task wrapper ──────────────────────────────────────────────────────


@app.task(
    name="app.tasks.auto_delete_tasks.auto_delete_old_chats",
    bind=True,
    max_retries=1,
    default_retry_delay=600,  # 10-minute delay before retry on catastrophic failure
)
def auto_delete_old_chats(self) -> Dict[str, Any]:
    """
    Celery Beat task — runs every day at 02:30 UTC.

    For each user who has configured a chat retention period, finds chats
    older than the retention window (based on last_message_timestamp) and
    dispatches persist_delete_chat for each one.

    At most MAX_CHATS_PER_USER_PER_RUN (100) chats are scheduled per user per
    day to limit system load. Remaining stale chats are caught the next day.
    """
    task_id = self.request.id if self and hasattr(self, 'request') else 'UNKNOWN'
    logger.info(f"[AutoDelete] Task started. task_id={task_id}")

    loop = None
    try:
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        result = loop.run_until_complete(_async_auto_delete_old_chats())
        logger.info(f"[AutoDelete] Task completed. Summary: {result}")
        return result
    except Exception as e:
        logger.error(
            f"[AutoDelete] Task failed. task_id={task_id}: {e}", exc_info=True
        )
        raise self.retry(exc=e)
    finally:
        if loop:
            loop.close()


# ═══════════════════════════════════════════════════════════════════════════════
# Issue auto-delete
# ═══════════════════════════════════════════════════════════════════════════════


async def _delete_issue_s3_files(
    issue: Dict[str, Any],
    encryption_service: EncryptionService,
    s3_service: S3UploadService,
) -> int:
    """
    Delete all S3 files associated with an issue (YAML report + screenshot).

    Any storage failure raises so the caller preserves the authoritative record
    and lets the bounded Celery retry path retain deletion intent.

    Args:
        issue:              Raw Directus issue record.
        encryption_service: Initialized EncryptionService (for decrypting S3 keys).
        s3_service:         Initialized S3UploadService.

    Returns:
        Number of S3 files successfully deleted (YAML plus every screenshot).
    """
    deleted = 0

    # Delete encrypted YAML report (issue-reports/…yaml.encrypted)
    yaml_key_enc = issue.get("encrypted_issue_report_yaml_s3_key")
    has_screenshots = issue_has_screenshots(issue)
    if yaml_key_enc or has_screenshots:
        await require_storage_available(s3_service)

    if yaml_key_enc:
        s3_key = await encryption_service.decrypt_issue_report_data(yaml_key_enc)
        if s3_key:
            await s3_service.delete_file(bucket_key="issue_logs", file_key=s3_key)
            deleted += 1
            logger.info("[IssueAutoDelete] Deleted issue report object")

    # Delete every screenshot PNG (issue-screenshots/….png); legacy rows hold one key
    if has_screenshots:
        for s3_key in await decrypt_screenshot_keys(issue, encryption_service):
            await s3_service.delete_file(bucket_key="issue_logs", file_key=s3_key)
            deleted += 1
            logger.info("[IssueAutoDelete] Deleted issue screenshot object")

    return deleted


async def _async_auto_delete_old_issues() -> Dict[str, Any]:
    """
    Main async logic for the daily issue auto-delete run.

    1. Query Directus for all issues whose created_at is older than
       ISSUE_RETENTION_DAYS (14 days), up to MAX_ISSUES_PER_RUN per run.
    2. For each stale issue:
       a. Delete the YAML report from S3 (if the encrypted key is present).
       b. Delete the screenshot PNG from S3 (if the encrypted key is present).
       c. Delete the Directus record.
    3. Return a summary dict for logging/monitoring.

    S3 deletion failures are treated as warnings — the Directus record is
    deleted regardless so orphaned rows don't accumulate. Any S3 objects that
    were not deleted will be caught by the bucket's 365-day lifecycle policy.
    """
    run_start = time.time()
    logger.info("[IssueAutoDelete] Starting daily issue auto-delete run.")

    summary: Dict[str, Any] = {
        'issues_found': 0,
        'issues_deleted': 0,
        'issues_failed': 0,
        's3_files_deleted': 0,
        'duration_seconds': 0.0,
    }

    directus_service: Optional[DirectusService] = None
    encryption_service: Optional[EncryptionService] = None
    s3_service: Optional[S3UploadService] = None
    secrets_manager: Optional[SecretsManager] = None

    try:
        # ── Initialize services ────────────────────────────────────────────────
        directus_service = DirectusService()
        await prefetch_legacy_credentials(directus_service)

        encryption_service = EncryptionService()

        secrets_manager = SecretsManager()
        await secrets_manager.initialize()

        s3_service = S3UploadService(secrets_manager=secrets_manager)
        await s3_service.initialize(configure_buckets=False)

        # ── Compute cutoff timestamp ───────────────────────────────────────────
        # Directus stores created_at as ISO 8601 strings. We use _lt (less than)
        # on a UTC ISO timestamp to find issues created before the cutoff.
        cutoff_dt = datetime.fromtimestamp(
            time.time() - ISSUE_RETENTION_DAYS * 86400, tz=timezone.utc
        )
        cutoff_iso = cutoff_dt.strftime("%Y-%m-%dT%H:%M:%S")

        # ── Fetch stale issues ─────────────────────────────────────────────────
        params: Dict[str, Any] = {
            'filter[created_at][_lt]': cutoff_iso,
            'fields': (
                'id,'
                'encrypted_issue_report_yaml_s3_key,'
                'encrypted_screenshot_s3_key,'
                'encrypted_screenshot_s3_keys'
            ),
            'limit': MAX_ISSUES_PER_RUN,
            'sort': 'created_at',  # oldest first
        }
        stale_issues: List[Dict[str, Any]] = await directus_service.get_items(
            'issues', params=params, no_cache=True, admin_required=True
        )

        if not stale_issues or not isinstance(stale_issues, list):
            logger.info("[IssueAutoDelete] No stale issues found. Nothing to do.")
            return summary

        summary['issues_found'] = len(stale_issues)
        logger.info(
            f"[IssueAutoDelete] Found {len(stale_issues)} issue(s) older than "
            f"{ISSUE_RETENTION_DAYS} days (cutoff: {cutoff_iso})."
        )

        # ── Delete each stale issue ────────────────────────────────────────────
        for issue in stale_issues:
            issue_id: Optional[str] = issue.get('id')
            if not issue_id:
                continue

            try:
                # 1 & 2. Delete S3 files (YAML + screenshot). Failures are warnings.
                s3_deleted = await _delete_issue_s3_files(
                    issue=issue,
                    encryption_service=encryption_service,
                    s3_service=s3_service,
                )
                summary['s3_files_deleted'] += s3_deleted

                # 3. Delete Directus record. This is the authoritative step.
                success = await directus_service.delete_item(
                    'issues', issue_id, admin_required=True
                )
                if not success:
                    logger.error(
                        f"[IssueAutoDelete] Directus delete returned False for "
                        f"issue {issue_id}. Skipping."
                    )
                    summary['issues_failed'] += 1
                    continue

                summary['issues_deleted'] += 1
                logger.debug(f"[IssueAutoDelete] Deleted issue {issue_id}.")

            except HTTPException as issue_err:
                if is_storage_unavailable_error(issue_err):
                    raise
                logger.error(
                    f"[IssueAutoDelete] HTTP error deleting issue {issue_id}",
                    exc_info=True,
                )
                summary['issues_failed'] += 1
            except Exception as issue_err:
                logger.error(
                    f"[IssueAutoDelete] Error deleting issue {issue_id}: {issue_err}",
                    exc_info=True,
                )
                summary['issues_failed'] += 1

        elapsed = time.time() - run_start
        summary['duration_seconds'] = round(elapsed, 2)

        logger.info(
            f"[IssueAutoDelete] Daily run complete in {elapsed:.1f}s. "
            f"Found: {summary['issues_found']}, "
            f"Deleted: {summary['issues_deleted']}, "
            f"S3 files deleted: {summary['s3_files_deleted']}, "
            f"Failures: {summary['issues_failed']}."
        )
        return summary

    except Exception as e:
        logger.error(
            f"[IssueAutoDelete] Fatal error in issue auto-delete run: {e}",
            exc_info=True,
        )
        raise

    finally:
        # Clean up httpx / Redis clients to prevent "event loop is closed" errors
        # on subsequent Celery task runs within the same worker process.
        if secrets_manager is not None:
            try:
                await secrets_manager.aclose()
            except Exception:
                pass
        if directus_service is not None and hasattr(directus_service, 'close'):
            try:
                await directus_service.close()
            except Exception:
                pass


# ─── Celery task wrapper ──────────────────────────────────────────────────────


@app.task(
    name="app.tasks.auto_delete_tasks.auto_delete_old_issues",
    bind=True,
    max_retries=1,
    default_retry_delay=600,  # 10-minute retry delay on catastrophic failure
)
def auto_delete_old_issues(self) -> Dict[str, Any]:
    """
    Celery Beat task — runs every day at 03:00 UTC.

    Deletes all issue reports older than ISSUE_RETENTION_DAYS (14 days).
    Each deletion removes:
      - The encrypted YAML report from S3 (issue-reports/…)
      - The screenshot PNG from S3 (issue-screenshots/…)
      - The Directus record from the issues collection

    At most MAX_ISSUES_PER_RUN (200) issues are deleted per run.
    Remaining stale issues are caught the next day.
    """
    task_id = self.request.id if self and hasattr(self, 'request') else 'UNKNOWN'
    logger.info(f"[IssueAutoDelete] Task started. task_id={task_id}")

    loop = None
    try:
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        result = loop.run_until_complete(_async_auto_delete_old_issues())
        logger.info(f"[IssueAutoDelete] Task completed. Summary: {result}")
        return result
    except Exception as e:
        logger.error(
            f"[IssueAutoDelete] Task failed. task_id={task_id}: {e}", exc_info=True
        )
        raise self.retry(exc=e)
    finally:
        if loop:
            loop.close()



# ─── Task 4: auto_expire_stale_devices ─────────────────────────────────────────
# Removes stale device fingerprints from all users' connected_devices lists.
#
# How it works:
#   - Each device record now stores {hash, first_seen, last_seen} timestamps.
#   - This task queries all users who have a non-empty connected_devices field.
#   - For each user, it removes device entries whose last_seen is older than
#     DEVICE_EXPIRY_DAYS (90 days). Legacy entries with last_seen=0 (migrated
#     from the old plain-string format) are also treated as expired.
#   - Updates both Directus and cache when stale devices are removed.
#
# GDPR rationale:
#   - Data minimization (Article 5(1)(c)): device fingerprints should not be
#     stored indefinitely. 90 days is sufficient for new-device detection.
#   - Users returning after 90+ days will see a "new device" security prompt,
#     which is correct security behavior.
#
# Schedule: every day at 04:00 UTC (staggered from other auto-delete tasks).


async def _async_auto_expire_stale_devices() -> Dict[str, Any]:
    """Remove device entries not seen within DEVICE_EXPIRY_DAYS from all users."""
    from backend.core.api.app.services.cache import CacheService

    cache_service = CacheService()
    encryption_service = EncryptionService()
    directus_service = DirectusService(
        cache_service=cache_service,
        encryption_service=encryption_service,
    )

    cutoff = int(time.time()) - (DEVICE_EXPIRY_DAYS * 86400)
    users_processed = 0
    users_cleaned = 0
    devices_removed = 0

    try:
        # Fetch users with non-null connected_devices
        users = await directus_service.get_items(
            "directus_users",
            params={
                "filter[connected_devices][_nnull]": True,
                "fields": "id,connected_devices",
                "limit": MAX_DEVICE_EXPIRY_USERS_PER_RUN,
            },
        )

        if not users or not isinstance(users, list):
            logger.info("[DeviceExpiry] No users with connected_devices found.")
            return {"users_processed": 0, "users_cleaned": 0, "devices_removed": 0}

        logger.info(f"[DeviceExpiry] Found {len(users)} user(s) with connected_devices.")

        for user_record in users:
            user_id = user_record.get("id")
            if not user_id:
                continue

            users_processed += 1
            raw = user_record.get("connected_devices")
            devices = _normalize_device_list(raw)

            if not devices:
                continue

            # Partition: keep devices seen after cutoff, remove the rest
            kept = [d for d in devices if d.get("last_seen", 0) > cutoff]
            removed_count = len(devices) - len(kept)

            if removed_count == 0:
                continue

            users_cleaned += 1
            devices_removed += removed_count
            logger.info(
                f"[DeviceExpiry] User {user_id[:6]}...: removing {removed_count} stale device(s), "
                f"keeping {len(kept)}"
            )

            serialized = json.dumps(kept)
            try:
                # Update Directus
                user_url = f"{directus_service.base_url}/users/{user_id}"
                await directus_service._make_api_request(
                    "PATCH", user_url, json={"connected_devices": serialized}, account_profile_write=True,
                )
                # Update cache
                await cache_service.update_user(user_id, {"connected_devices": serialized})
            except Exception as e:
                logger.error(
                    f"[DeviceExpiry] Failed to update devices for user {user_id[:6]}...: {e}",
                    exc_info=True,
                )

        summary = {
            "users_processed": users_processed,
            "users_cleaned": users_cleaned,
            "devices_removed": devices_removed,
        }
        logger.info(f"[DeviceExpiry] Completed. {summary}")
        return summary

    except Exception as e:
        logger.error(f"[DeviceExpiry] Fatal error: {e}", exc_info=True)
        raise
    finally:
        await cache_service.close()
        await directus_service.close()


@app.task(
    name="app.tasks.auto_delete_tasks.auto_expire_stale_devices",
    bind=True,
    max_retries=1,
    default_retry_delay=300,
)
def auto_expire_stale_devices(self) -> Dict[str, Any]:
    """Celery task wrapper: remove device entries older than DEVICE_EXPIRY_DAYS."""
    task_id = self.request.id
    logger.info(f"[DeviceExpiry] Task started. task_id={task_id}")

    loop = None
    try:
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        result = loop.run_until_complete(_async_auto_expire_stale_devices())
        logger.info(f"[DeviceExpiry] Task completed. Summary: {result}")
        return result
    except Exception as e:
        logger.error(
            f"[DeviceExpiry] Task failed. task_id={task_id}: {e}", exc_info=True
        )
        raise self.retry(exc=e)
    finally:
        if loop:
            loop.close()
