# backend/core/api/app/tasks/app_analytics_tasks.py
#
# Celery task to aggregate raw app_analytics events into daily summaries.
#
# The app_analytics collection stores one row per LLM usage event (from each skill/app call).
# This task runs daily at 3 AM UTC and aggregates yesterday's rows into app_analytics_daily,
# grouping by (date, app_id, skill_id, model_used, focus_mode_id, settings_memory_type).
#
# This avoids running expensive GROUP BY queries at dashboard render time.
# The raw app_analytics rows are not deleted — they may be kept for longer-term queries
# or cleaned up by a separate retention policy.
#
# Architecture: see docs/analytics.md

import logging
import asyncio
from datetime import date, timedelta

from backend.core.api.app.tasks.celery_config import app
from backend.core.api.app.tasks.base_task import BaseServiceTask

logger = logging.getLogger(__name__)


@app.task(name="app_analytics.aggregate_daily", base=BaseServiceTask, bind=True)
def aggregate_app_analytics_daily(self):
    """
    Daily task: aggregate yesterday's app_analytics events into app_analytics_daily.
    Runs at 03:00 UTC on the persistence queue.
    """
    return asyncio.run(run_aggregate_app_analytics(self))


async def run_aggregate_app_analytics(task: BaseServiceTask) -> dict:
    """
    Main coroutine for the app analytics daily aggregation task.

    Queries app_analytics for all events in yesterday's date range,
    groups by dimension tuple, and upserts records in app_analytics_daily.
    """
    log_prefix = "AppAnalyticsAggregateTask:"
    yesterday = (date.today() - timedelta(days=1)).isoformat()
    logger.info(f"{log_prefix} Aggregating app_analytics for {yesterday}")

    try:
        await task.initialize_services()

        result = await task.directus_service.analytics_rollup.aggregate_day(yesterday)
        logger.info(
            "%s Aggregated %s events into %s groups for %s",
            log_prefix, result.get("events", 0), result["aggregated"], yesterday,
        )
        return result

    except Exception as e:
        logger.error(f"{log_prefix} Aggregation task failed: {e}", exc_info=True)
        return {"success": False, "error": str(e)}
    finally:
        await task.cleanup_services()
