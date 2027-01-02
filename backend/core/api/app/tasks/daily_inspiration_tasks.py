# backend/core/api/app/tasks/daily_inspiration_tasks.py
# Celery tasks for Daily Inspiration generation and delivery.
#
# Two entry points:
#
# 1. generate_inspirations_for_user (async helper, not a Celery task itself)
#    Called from ask_skill_task.py for immediate generation after the first paid request.
#    Runs in the same app-ai-worker context as the AI task.
#
# 2. generate_daily_inspirations (Celery task, scheduled by Beat)
#    Runs once per day. Scans all active users and generates a 6-item mixed set
#    for users who viewed at least one inspiration the previous day.
#    Users are processed sequentially to respect Brave and LLM rate limits.
#
# Delivery:
# - If the user is online at generation time: publish via WebSocket immediately
#   (via Redis channel websocket:user:{user_id}, consumed by the embed data listener)
# - If offline: store encrypted in pending cache (7-day TTL), deliver on next login
#   (see websockets.py for the login delivery hook)
#
# Privacy:
# - No user content (phrases, videos) is persisted server-side.
# - Pending delivery cache uses a vault key per user (server-side encryption).
# - View tracking stores only UUIDs, not content.

import asyncio
import hashlib
import logging
import random
import time
from typing import Any, Dict, List, Optional
from datetime import datetime, timezone

from redis import exceptions as redis_exceptions

from backend.core.api.app.tasks.celery_config import app
from backend.core.api.app.tasks.base_task import BaseServiceTask
from backend.shared.python_utils.e2e_user_detection import is_non_production_e2e_user_profile

logger = logging.getLogger(__name__)
DAILY_VIDEO_COUNT = 3
DAILY_WIKI_COUNT = 3
DAILY_INSPIRATION_COUNT = DAILY_VIDEO_COUNT + DAILY_WIKI_COUNT

# Cache key to mark that a user has already received their first-run inspirations.
# Prevents re-triggering on every paid request after the first one.
# TTL: 7 days (refreshed after each daily generation run)
_FIRST_RUN_FLAG_KEY_PREFIX = "daily_inspiration_first_run_done:"
_FIRST_RUN_FLAG_TTL = 7 * 86400  # 7 days
# One first-run attempt per user per day, whatever its outcome. The done flag
# above is only set after a complete delivered set; without this claim a user
# whose candidates keep failing review re-ran the full generation (video
# searches, LLM review) after every chat reply.
_FIRST_RUN_ATTEMPT_KEY_PREFIX = "daily_inspiration_first_run_attempted:"
_FIRST_RUN_ATTEMPT_TTL = 86400


# ─────────────────────────────────────────────────────────────────────────────
# Shared async helper: generate + deliver for one user
# ─────────────────────────────────────────────────────────────────────────────

async def generate_and_deliver_inspirations_for_user(
    user_id: str,
    count: int,
    cache_service: Any,
    secrets_manager: Any,
    task_id: str = "daily_inspiration",
    *,
    is_online: bool = False,
    task_instance: Optional[Any] = None,
    language: str = "en",
) -> bool:
    """
    Generate `count` inspirations for a user and deliver them.

    Delivery strategy:
    - Online (is_online=True): publish `daily_inspiration` WebSocket event immediately
    - Offline: store in pending delivery cache (encrypted with vault key)

    Args:
        user_id: User UUID
        count: Number of video inspirations to generate (1-3)
        cache_service: CacheService instance
        secrets_manager: SecretsManager instance (must be initialized)
        task_id: Logging context
        is_online: Whether the user has an active WebSocket connection right now
        task_instance: BaseServiceTask instance (used for publish_websocket_event when online)
        language: User's UI language code (e.g. "en", "de"). Controls the language
                  of the generated curiosity phrase and the Brave video search locale.

    Returns:
        True if generation and delivery succeeded, False on error
    """
    from backend.apps.ai.daily_inspiration.schemas import has_complete_daily_inspiration_set
    from backend.apps.ai.daily_inspiration.content_filter import check_daily_inspiration_entry
    from backend.apps.ai.daily_inspiration.generator import generate_inspirations
    from backend.apps.ai.daily_inspiration.wiki_generator import generate_wiki_inspirations

    logger.info(
        f"[DailyInspiration][{task_id}] Generating {count} inspiration(s) for user {user_id[:8]}... "
        f"(online={is_online})"
    )

    # Retrieve topic suggestions for personalization
    topic_suggestions = await cache_service.get_inspiration_topic_suggestions(user_id)
    logger.debug(
        f"[DailyInspiration][{task_id}] Found {len(topic_suggestions)} topic suggestions "
        f"for user {user_id[:8]}..."
    )

    # Run generation (language controls LLM phrase language + Brave search locale).
    # Keep the expensive video pipeline capped at 3, then add 3 wiki cards to
    # reach the daily 6-item set.
    video_inspirations = await generate_inspirations(
        user_id=user_id,
        count=min(count, DAILY_VIDEO_COUNT),
        topic_suggestions=topic_suggestions,
        secrets_manager=secrets_manager,
        task_id=task_id,
        language=language,
    )
    wiki_inspirations = await generate_wiki_inspirations(
        topic_suggestions,
        secrets_manager,
        count=DAILY_WIKI_COUNT,
        language=language,
        task_id=f"{task_id}_wiki",
    )
    inspirations = video_inspirations + wiki_inspirations

    policy_checked_inspirations = []
    for inspiration in inspirations:
        policy_entry = {
            "title": inspiration.title,
            "phrase": inspiration.phrase,
            "assistant_response": inspiration.assistant_response or "",
            "category": inspiration.category,
            "content_type": inspiration.content_type,
            "video_title": inspiration.video.title if inspiration.video else None,
            "video_channel_name": inspiration.video.channel_name if inspiration.video else None,
            "wiki_metadata": inspiration.wiki.model_dump() if inspiration.wiki else None,
        }
        policy_result = check_daily_inspiration_entry(policy_entry)
        if policy_result["verdict"] == "REJECT":
            logger.warning(
                "[DailyInspiration][%s] Final content policy rejected %s inspiration %r: %s",
                task_id,
                inspiration.content_type,
                inspiration.title,
                policy_result.get("violations", {}),
            )
            continue
        policy_checked_inspirations.append(inspiration)
    inspirations = policy_checked_inspirations

    if not inspirations:
        # Expected outcome: every candidate was rejected by the age/content/policy
        # reviews (each rejection is logged upstream), so there is nothing to deliver.
        logger.warning(
            "[DailyInspiration][%s] No approved inspirations for user %s... "
            "(videos=%d, wiki=%d, rejected_by_final_policy=%d)",
            task_id, user_id[:8], len(video_inspirations), len(wiki_inspirations),
            len(video_inspirations) + len(wiki_inspirations) - len(policy_checked_inspirations),
        )
        return False

    # Randomize once per user per UTC day before delivery. The ordered list is
    # then persisted/synced so every device sees the same daily order.
    today_seed = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    random.Random(f"{user_id}:{today_seed}").shuffle(inspirations)
    ordered_base_ts = int(datetime.now(timezone.utc).timestamp())
    for idx, inspiration in enumerate(inspirations):
        inspiration.language = inspiration.language or language
        inspiration.generated_at = ordered_base_ts - idx

    # Serialize inspiration objects to dicts for delivery / cache storage
    serialized = [insp.model_dump() for insp in inspirations]

    # ── 0. Copy to inspiration pool (cleartext, no PII) ──────────────────────
    # Each generated inspiration is added to the shared pool so it can be used
    # as a default inspiration for users without recent paid requests.
    # Video deduplication by youtube_id prevents duplicates; pool is capped at 500.
    try:
        from backend.core.api.app.services.directus.directus import DirectusService
        from backend.core.api.app.utils.encryption import EncryptionService

        directus_service: Optional[DirectusService] = None

        # Prefer a service already attached to the task instance (real Celery context)
        if task_instance is not None and hasattr(task_instance, "_directus_service"):
            directus_service = task_instance._directus_service
        # Fallback: check if cache_service has one (older call paths)
        elif hasattr(cache_service, "_directus_service"):
            directus_service = cache_service._directus_service  # type: ignore[assignment]

        # Last resort: create a short-lived DirectusService for the pool copy.
        # This handles script and test contexts where no service is pre-attached.
        _own_directus = False
        if not directus_service:
            directus_service = DirectusService(
                cache_service=cache_service,
                encryption_service=EncryptionService(),
            )
            _own_directus = True

        try:
            for insp in inspirations:
                try:
                    await directus_service.inspiration_pool.add_to_pool(
                        youtube_id=insp.video.youtube_id if insp.video else None,
                        language=language,
                        phrase=insp.phrase,
                        title=insp.title or "",
                        assistant_response=insp.assistant_response or "",
                        category=insp.category,
                        content_type=insp.content_type,
                        video_title=insp.video.title if insp.video else None,
                        video_description=insp.video.description if insp.video else None,
                        video_thumbnail_url=insp.video.thumbnail_url if insp.video else None,
                        video_channel_name=insp.video.channel_name if insp.video else None,
                        video_view_count=insp.video.view_count if insp.video else None,
                        video_duration_seconds=insp.video.duration_seconds if insp.video else None,
                        video_published_at=insp.video.published_at if insp.video else None,
                        wiki_metadata=insp.wiki.model_dump() if insp.wiki else None,
                        follow_up_suggestions=insp.follow_up_suggestions,
                        generated_at=insp.generated_at,
                    )
                except Exception as pool_exc:
                    logger.warning(
                        f"[DailyInspiration][{task_id}] Failed to add inspiration to pool "
                        f"(type={insp.content_type}): {pool_exc}"
                    )
        finally:
            # Close the short-lived client we created (don't close shared instances)
            if _own_directus:
                try:
                    await directus_service.close()
                except Exception:
                    pass
    except Exception as pool_err:
        # Non-fatal — pool copy is a best-effort optimization
        logger.warning(
            f"[DailyInspiration][{task_id}] Pool copy failed (non-fatal): {pool_err}"
        )

    # Do not replace usable personalized content with a partial rejected set.
    # Approved partial inventory has still entered the shared pool above.
    if not has_complete_daily_inspiration_set(serialized):
        logger.info("[DailyInspiration][%s] Withholding incomplete reviewed daily set", task_id)
        return False

    # ── 1. Always store in pending cache (belt-and-suspenders) ──────────────────
    # The pending cache ensures inspirations survive even if the user is offline or
    # the WebSocket broadcast doesn't reach them. On WS connect, the
    # _deliver_pending_inspirations() handler broadcasts from pending cache to ALL
    # devices, and the client ACK clears the cache.
    try:
        await cache_service.store_pending_inspirations(
            user_id=user_id,
            inspirations=serialized,
        )
        logger.info(
            f"[DailyInspiration][{task_id}] Stored {len(inspirations)} inspiration(s) "
            f"in pending cache for user {user_id[:8]}..."
        )
    except Exception as e:
        logger.error(
            f"[DailyInspiration][{task_id}] Pending cache storage failed for user {user_id[:8]}...: {e}",
            exc_info=True,
        )
        return False

    # ── 1b. Invalidate the Phase 1 sync cache so the next login gets a fresh ──
    # Directus fetch (not a stale empty list).
    #
    # Inspirations are stored in Directus only AFTER the client receives them
    # and calls POST /v1/daily-inspirations. At this point they live only in the
    # pending cache. Deleting the sync cache key forces Phase 1 to do a cache
    # miss → Directus fetch, which will be empty. But that is fine: the pending
    # delivery path (_deliver_pending_inspirations on WS connect) runs shortly
    # after Phase 1 and delivers the inspirations via WebSocket, and THEN they
    # are persisted to Directus (and the sync cache is repopulated on the NEXT
    # Phase 1 after that).
    #
    # Without this delete, the Phase 1 sync cache may hold a stale empty list
    # for up to 10 minutes (the TTL), causing no inspirations to appear after
    # login even though they exist in the pending cache.
    try:
        hashed_user_id = hashlib.sha256(user_id.encode()).hexdigest()
        await cache_service.clear_daily_inspirations_sync(hashed_user_id)
        logger.debug(
            f"[DailyInspiration][{task_id}] Invalidated Phase 1 sync cache for user {user_id[:8]}... "
            f"(will be repopulated on next Phase 1 after client ACKs inspirations)"
        )
    except Exception as e:
        # Non-fatal — pending cache is the primary delivery path
        logger.warning(
            f"[DailyInspiration][{task_id}] Could not invalidate sync cache for user {user_id[:8]}...: {e}"
        )

    # ── 2. Also try immediate broadcast for online users ──────────────────────
    # If the user is currently connected via WebSocket, broadcast immediately via
    # Redis pubsub → API's pubsub listener → broadcast_to_user_specific_event()
    # → ALL connected devices. This is fire-and-forget; if it fails or no one is
    # connected, the pending cache path above handles it on next reconnect.
    if task_instance is not None:
        try:
            delivery_payload = {
                "inspirations": serialized,
                "user_id": user_id,
            }
            await task_instance.publish_websocket_event(
                user_id_hash=user_id,
                event="daily_inspiration",
                payload=delivery_payload,
            )
            logger.info(
                f"[DailyInspiration][{task_id}] Also broadcast {len(inspirations)} inspiration(s) "
                f"via WebSocket pubsub for user {user_id[:8]}... (if online)"
            )
        except Exception as e:
            # Non-fatal — pending cache already has the data
            logger.warning(
                f"[DailyInspiration][{task_id}] WebSocket broadcast failed for user {user_id[:8]}...: {e} "
                f"(non-fatal, pending cache is the primary delivery path)"
            )

    # Clear view tracking after generation (resets the counter for the next day)
    await cache_service.clear_inspiration_views(user_id)

    # Mark first-run as done (prevents re-triggering on subsequent paid requests)
    try:
        client = await cache_service.client
        if client:
            flag_key = f"{_FIRST_RUN_FLAG_KEY_PREFIX}{user_id}"
            await client.set(flag_key, "1", ex=_FIRST_RUN_FLAG_TTL)
    except Exception as e:
        logger.warning(f"[DailyInspiration][{task_id}] Could not set first-run flag: {e}")

    return True


async def _is_first_run_done(cache_service: Any, user_id: str) -> bool:
    """Check whether the first-run inspiration generation has already been completed for a user."""
    try:
        client = await cache_service.client
        if not client:
            return False
        flag_key = f"{_FIRST_RUN_FLAG_KEY_PREFIX}{user_id}"
        val = await client.get(flag_key)
        return val is not None
    except Exception:
        return False


async def _claim_first_run_attempt(cache_service: Any, user_id: str, task_id: str) -> bool:
    """Atomically claim today's single first-run attempt; skip when the cache cannot record it."""
    try:
        client = await cache_service.client
        if not client:
            logger.warning("[DailyInspiration][%s] No cache to record the first-run attempt; skipping", task_id)
            return False
        claimed = await client.set(
            f"{_FIRST_RUN_ATTEMPT_KEY_PREFIX}{user_id}", "1", ex=_FIRST_RUN_ATTEMPT_TTL, nx=True,
        )
    except (redis_exceptions.RedisError, OSError) as exc:
        logger.warning("[DailyInspiration][%s] First-run attempt claim failed (%s); skipping", task_id, type(exc).__name__)
        return False
    return bool(claimed)


async def _load_inspiration_user_profile(
    cache_service: Any,
    user_id: str,
    directus_service: Optional[Any] = None,
) -> Dict[str, Any]:
    """Best-effort profile lookup for non-production E2E account suppression."""
    try:
        if hasattr(cache_service, "get_user_by_id"):
            cached_user = await cache_service.get_user_by_id(user_id)
            if isinstance(cached_user, dict) and cached_user:
                return cached_user
    except Exception:
        logger.debug("[DailyInspiration] Cache user lookup failed for %s...", user_id[:8], exc_info=True)

    if directus_service is None or not hasattr(directus_service, "get_user_profile"):
        return {}

    try:
        success, profile, _message = await directus_service.get_user_profile(user_id)
        if success and isinstance(profile, dict):
            return profile
    except Exception:
        logger.debug("[DailyInspiration] Directus user lookup failed for %s...", user_id[:8], exc_info=True)
    return {}


async def _should_skip_e2e_inspiration_user(
    cache_service: Any,
    user_id: str,
    task_id: str,
    directus_service: Optional[Any] = None,
) -> bool:
    profile = await _load_inspiration_user_profile(cache_service, user_id, directus_service)
    if not is_non_production_e2e_user_profile(profile):
        return False
    logger.info(
        "[DailyInspiration][%s] Skipping generation for non-production E2E user %s...",
        task_id,
        user_id[:8],
    )
    return True


# ─────────────────────────────────────────────────────────────────────────────
# Public entry point: called from ask_skill_task.py after first paid request
# ─────────────────────────────────────────────────────────────────────────────

async def trigger_first_run_inspirations(
    user_id: str,
    cache_service: Any,
    secrets_manager: Any,
    task_id: str = "daily_inspiration_first_run",
    language: str = "en",
    directus_service: Optional[Any] = None,
) -> None:
    """
    Trigger immediate inspiration generation for a user's first paid request.

    Checks the first-run flag to avoid re-generating on every subsequent paid request.
    Called from ask_skill_task.py (non-fatal; exceptions are caught and logged by caller).

    Args:
        user_id: User UUID
        cache_service: Initialized CacheService instance
        secrets_manager: Initialized SecretsManager instance
        task_id: Logging context
        language: User's UI language code (e.g. "en", "de")
    """
    # Check if we've already done the first run for this user
    already_done = await _is_first_run_done(cache_service, user_id)
    if already_done:
        logger.debug(
            f"[DailyInspiration][{task_id}] First-run already completed for user {user_id[:8]}... — skipping"
        )
        return
    # First-run seeds have no view requirement, but still require tracked activity.
    # Skip expensive generation when activity cannot be established from cache.
    try:
        paid_data = await cache_service.get_inspiration_paid_request_data(user_id)
        recent_activity = bool(paid_data) and (
            time.time() - paid_data.get("last_paid_request_timestamp", 0) < 86400
        )
    except Exception:
        logger.warning(
            "[DailyInspiration][%s] First-run activity lookup failed; skipping generation",
            task_id,
            exc_info=True,
        )
        return
    if not recent_activity:
        logger.debug("[DailyInspiration][%s] No recent tracked activity; skipping first-run", task_id)
        return
    if await _should_skip_e2e_inspiration_user(cache_service, user_id, task_id, directus_service):
        return
    if not await _claim_first_run_attempt(cache_service, user_id, task_id):
        logger.debug("[DailyInspiration][%s] First-run already attempted in the last 24h; skipping", task_id)
        return

    logger.info(
        f"[DailyInspiration][{task_id}] First paid request detected for user {user_id[:8]}... "
        "— triggering immediate inspiration generation"
    )

    # For first-run, user is likely online (they just completed a paid request).
    # We deliver via pending cache (delivered on next login/connection) to keep the
    # ask_skill_task lightweight and avoid adding to its critical path.
    await generate_and_deliver_inspirations_for_user(
        user_id=user_id,
        count=DAILY_VIDEO_COUNT,
        cache_service=cache_service,
        secrets_manager=secrets_manager,
        task_id=task_id,
        is_online=False,  # Use pending cache for reliability
        task_instance=None,
        language=language,
    )


FIRST_RUN_TASK_NAME = "daily_inspiration.first_run"


@app.task(name=FIRST_RUN_TASK_NAME, base=BaseServiceTask, bind=True)
def first_run_inspirations_task(self, user_id: str, language: str = "en", task_id: str = "daily_inspiration_first_run"):
    """First-run generation on the persistence queue.

    The chat task only enqueues this, so a reply's worker slot is free for the
    user's next message instead of waiting on video search and validation.
    """
    return asyncio.run(_first_run_inspirations_async(self, user_id, language, task_id))


async def _first_run_inspirations_async(task: BaseServiceTask, user_id: str, language: str, task_id: str) -> None:
    await task.initialize_services()
    await trigger_first_run_inspirations(
        user_id=user_id,
        cache_service=task._cache_service,
        secrets_manager=task._secrets_manager,
        task_id=task_id,
        language=language,
        directus_service=task._directus_service,
    )


# ─────────────────────────────────────────────────────────────────────────────
# Celery task: scheduled daily generation
# ─────────────────────────────────────────────────────────────────────────────

@app.task(name="daily_inspiration.generate_daily", base=BaseServiceTask, bind=True)
def generate_daily_inspirations(self):
    """
    Daily Celery task: generate personalized inspirations for all active users.

    Scheduled by Beat (see celery_config.py beat_schedule).
    Active = made at least one paid request in the last 24 hours.
    Count = if the user viewed any inspiration, generate the full 6-item mixed set (3 video + 3 wiki).
    Users with 0 views get no new inspirations (cost optimization).

    Processing is sequential per user to respect API rate limits.
    """
    return asyncio.run(_generate_daily_inspirations_async(self))


async def _generate_daily_inspirations_async(task: BaseServiceTask) -> Dict[str, Any]:
    """Async implementation of generate_daily_inspirations."""
    task_id = "daily_inspiration_daily_job"
    logger.info(f"[DailyInspiration][{task_id}] Daily generation job started")

    try:
        await task.initialize_services()
    except Exception as e:
        logger.error(
            f"[DailyInspiration][{task_id}] Failed to initialize services: {e}",
            exc_info=True,
        )
        return {"success": False, "error": str(e)}

    cache_service = task._cache_service
    secrets_manager = task._secrets_manager

    if not cache_service or not secrets_manager:
        logger.error(f"[DailyInspiration][{task_id}] Required services unavailable — aborting")
        return {"success": False, "error": "Services not initialized"}

    # ── Discover active users ──────────────────────────────────────────────────
    # Active = have a paid_request tracking key in Redis (set by billing_service.py).
    # We scan for all keys matching `daily_inspiration_last_paid_request:*`.
    # This is the most cost-effective approach: no Directus query needed.
    try:
        client = await cache_service.client
        if not client:
            logger.error(f"[DailyInspiration][{task_id}] Redis client unavailable")
            return {"success": False, "error": "Redis unavailable"}

        pattern = "daily_inspiration_last_paid_request:*"
        active_user_keys: List[str] = []

        # Use SCAN for efficient key enumeration (avoids blocking KEYS command).
        # NOTE: aioredis/redis-py returns keys as bytes — decode to str so that
        # subsequent string operations (split, comparisons) work correctly.
        cursor = 0
        while True:
            cursor, batch = await client.scan(cursor, match=pattern, count=100)
            active_user_keys.extend(
                k.decode("utf-8") if isinstance(k, bytes) else k for k in batch
            )
            if cursor == 0:
                break

        logger.info(
            f"[DailyInspiration][{task_id}] Found {len(active_user_keys)} users with paid-request tracking"
        )
    except Exception as e:
        logger.error(
            f"[DailyInspiration][{task_id}] Failed to scan for active users: {e}",
            exc_info=True,
        )
        return {"success": False, "error": str(e)}

    if not active_user_keys:
        logger.info(f"[DailyInspiration][{task_id}] No active users found — daily job complete")
        return {"success": True, "processed": 0, "skipped": 0, "errors": 0}

    processed = 0
    skipped = 0
    errors = 0

    for key in active_user_keys:
        # Extract user_id from key: "daily_inspiration_last_paid_request:{user_id}"
        user_id = key.split(":", 1)[1] if ":" in key else None
        if not user_id:
            logger.warning(f"[DailyInspiration][{task_id}] Cannot parse user_id from key: {key}")
            continue

        try:
            # Read the full paid-request tracking data (timestamp + language)
            paid_data = await cache_service.get_inspiration_paid_request_data(user_id)
            if not paid_data:
                logger.debug(
                    f"[DailyInspiration][{task_id}] User {user_id[:8]}... has no paid request data — skipping"
                )
                skipped += 1
                continue

            # Check 24h activity using the timestamp from paid_data
            import time as _time
            last_ts = paid_data.get("last_paid_request_timestamp", 0)
            if (_time.time() - last_ts) >= 86400:
                logger.debug(
                    f"[DailyInspiration][{task_id}] User {user_id[:8]}... has no paid request "
                    "in last 24h — skipping"
                )
                skipped += 1
                continue

            # Extract the user's language for personalised generation
            user_language = paid_data.get("language", "en") or "en"
            if await _should_skip_e2e_inspiration_user(
                cache_service,
                user_id,
                task_id,
                getattr(task, "_directus_service", None),
            ):
                skipped += 1
                continue

            # How many inspirations did this user view?
            viewed_count = await cache_service.get_viewed_inspiration_count(user_id)
            if viewed_count == 0:
                logger.debug(
                    f"[DailyInspiration][{task_id}] User {user_id[:8]}... viewed 0 inspirations — skipping"
                )
                skipped += 1
                continue

            count_to_generate = DAILY_VIDEO_COUNT

            success = await generate_and_deliver_inspirations_for_user(
                user_id=user_id,
                count=count_to_generate,
                cache_service=cache_service,
                secrets_manager=secrets_manager,
                task_id=task_id,
                is_online=False,  # Pending cache is always populated (primary path)
                task_instance=task,  # Pass task so pubsub broadcast also reaches online users
                language=user_language,
            )

            if success:
                processed += 1
            else:
                errors += 1

            # Brief pause between users to avoid API rate limits
            await asyncio.sleep(2)

        except Exception as e:
            logger.error(
                f"[DailyInspiration][{task_id}] Error processing user {user_id[:8]}...: {e}",
                exc_info=True,
            )
            errors += 1

    result = {
        "success": True,
        "processed": processed,
        "skipped": skipped,
        "errors": errors,
    }
    logger.info(
        f"[DailyInspiration][{task_id}] Daily generation job completed: "
        f"{processed} generated, {skipped} skipped, {errors} errors"
    )
    return result
