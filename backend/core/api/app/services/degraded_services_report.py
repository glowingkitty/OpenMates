# backend/core/api/app/services/degraded_services_report.py
#
# Builds the weekday Discord degraded-services digest from OpenObserve logs.
# This module is intentionally lightweight and import-safe for unit tests: it
# does not import Celery, Redis, or task packages. The Celery task in
# health_check_tasks.py only orchestrates these helpers.

import json
import os
import re
from collections import Counter
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

import httpx

from backend.shared.python_utils.notification_spool import spool_notification

from backend.core.api.app.services.operational_monitoring import resolve_operations_discord_destination

DEGRADED_SERVICES_REPORT_LOOKBACK_HOURS = 24
DEGRADED_SERVICES_REPORT_MIN_OCCURRENCES = 3
DEGRADED_SERVICES_REPORT_QUERY_LIMIT = 1000
DEGRADED_SERVICES_REPORT_TOP_MESSAGES = 12
DEGRADED_SERVICES_DISCORD_LIMIT = 1900
DEGRADED_SERVICES_DISCORD_TIMEOUT_SECONDS = 10.0
SENSITIVE_LOG_PATTERNS = (
    (re.compile(r"\b(?:acct|pi|ch|re|in|cs|sub|cus|evt|pm|seti)_[A-Za-z0-9_]+\b"), "[REDACTED_ID]"),
    (re.compile(r"\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9_]+\b"), "[REDACTED_SECRET]"),
    (re.compile(r"\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b", re.IGNORECASE), "[REDACTED_EMAIL]"),
    (re.compile(r"\bBasic\s+[A-Za-z0-9+/=]+", re.IGNORECASE), "[REDACTED_SECRET]"),
    (re.compile(r"https?://\S+", re.IGNORECASE), "[REDACTED_URL]"),
    (re.compile(r"\b(?:bearer|password|passwd|token|secret|api[_ -]?key)\s*[:=]?\s*\S+", re.IGNORECASE), "[REDACTED_SECRET]"),
)


def redact_degraded_log_message(message: str) -> str:
    redacted = message
    for pattern, replacement in SENSITIVE_LOG_PATTERNS:
        redacted = pattern.sub(replacement, redacted)
    return redacted


def extract_exact_log_message(raw_message: str) -> tuple[str, str]:
    """Return logger name and inner log message from JSON log payloads."""
    try:
        payload = json.loads(raw_message)
        if isinstance(payload, dict):
            name = str(payload.get("name") or "unknown")
            message = str(payload.get("message") or raw_message)
            return name, message
    except (TypeError, ValueError):
        pass

    return "unknown", str(raw_message or "")


def is_degraded_report_candidate(level: str, exact_message: str) -> bool:
    level_upper = level.upper()
    if level_upper in {"ERROR", "CRITICAL"}:
        return True

    lowered = exact_message.lower()
    return any(
        marker in lowered
        for marker in (
            " is degraded",
            " is unhealthy",
            "failed",
            "timeout",
            "no active celery workers found",
        )
    )


def build_degraded_issue_report(
    log_rows: list[dict[str, Any]],
    *,
    min_occurrences: int = DEGRADED_SERVICES_REPORT_MIN_OCCURRENCES,
    top_messages: int = DEGRADED_SERVICES_REPORT_TOP_MESSAGES,
) -> list[dict[str, Any]]:
    grouped: Counter[tuple[str, str, str, str]] = Counter()

    def api_event_key(row: dict[str, Any]) -> Optional[tuple[str, str, str]]:
        try:
            payload = json.loads(str(row.get("message") or ""))
        except (TypeError, ValueError):
            return None
        if not isinstance(payload, dict) or not payload.get("timestamp"):
            return None
        return (str(payload["timestamp"]), str(payload.get("name") or ""), str(payload.get("message") or ""))

    # Promtail ingests api.log and Docker stdout. Match only those two known
    # sources using the application's timestamp (ingestion timestamps differ).
    # Preserve repeats within one source and file-only events during gaps.
    mirrored_api_events = Counter(
        key for row in log_rows
        if (row.get("service") or row.get("container")) == "api" and row.get("job") != "api-logs"
        if (key := api_event_key(row)) is not None
    )

    for row in log_rows:
        raw_message = str(row.get("message") or "")
        service = str(row.get("service") or row.get("container") or "unknown")
        if row.get("job") == "api-logs":
            service = "api"
            key = api_event_key(row)
            if key is not None and mirrored_api_events[key] > 0:
                mirrored_api_events[key] -= 1
                continue
        level = str(row.get("level") or "UNKNOWN").upper()
        logger_name, exact_message = extract_exact_log_message(raw_message)

        if not exact_message or "[ADMIN_LOG_QUERY]" in exact_message:
            continue
        if not is_degraded_report_candidate(level, exact_message):
            continue

        grouped[(service, level, logger_name, redact_degraded_log_message(exact_message))] += 1

    issues = [
        {
            "service": service,
            "level": level,
            "logger": logger_name,
            "message": exact_message,
            "count": count,
        }
        for (service, level, logger_name, exact_message), count in grouped.items()
        if count >= min_occurrences
    ]
    issues.sort(
        key=lambda item: (item["level"] == "CRITICAL", item["level"] == "ERROR", item["count"]),
        reverse=True,
    )
    return issues[:top_messages]


def truncate_discord_message(message: str, limit: int = DEGRADED_SERVICES_DISCORD_LIMIT) -> str:
    if len(message) <= limit:
        return message
    suffix = "\n...truncated; see OpenObserve for the full 24h report."
    return message[: max(0, limit - len(suffix))].rstrip() + suffix


def format_degraded_report_message(
    *,
    environment: str,
    issues: list[dict[str, Any]],
    lookback_hours: int = DEGRADED_SERVICES_REPORT_LOOKBACK_HOURS,
) -> str:
    header = f"OpenMates {environment} degraded services report ({lookback_hours}h)"
    if not issues:
        return f"{header}\nNo repeated degraded API/container errors found."

    lines = [header, f"Repeated issues (>= {DEGRADED_SERVICES_REPORT_MIN_OCCURRENCES} occurrences):"]
    for issue in issues:
        exact_message = str(issue["message"]).replace("```", "'''")
        lines.append(
            f"- {issue['count']}x [{issue['level']}] {issue['service']} / {issue['logger']}\n"
            f"  ```{exact_message[:700]}```"
        )
    return truncate_discord_message("\n".join(lines))


def select_degraded_report_webhook_url(environment: str) -> Optional[str]:
    normalized = "production" if environment.lower() == "prod" else environment.lower()
    return resolve_operations_discord_destination(normalized, os.environ)["url"]


async def send_discord_degraded_report(content: str, webhook_url: str) -> None:
    async with httpx.AsyncClient(timeout=DEGRADED_SERVICES_DISCORD_TIMEOUT_SECONDS) as client:
        response = await client.post(webhook_url, json={"content": content})
        response.raise_for_status()
        spool_notification("degraded_services_report", content)


async def collect_recent_degraded_log_rows(
    lookback_hours: int = DEGRADED_SERVICES_REPORT_LOOKBACK_HOURS,
) -> list[dict[str, Any]]:
    from backend.core.api.app.services.openobserve_log_collector import OpenObserveLogCollectorService

    start_time = datetime.now(timezone.utc) - timedelta(hours=lookback_hours)
    end_time = datetime.now(timezone.utc)
    collector = OpenObserveLogCollectorService()
    rows: list[dict[str, Any]] = []
    seen_events: set[tuple[Any, ...]] = set()
    while True:
        # Keyset pagination: plain OFFSET paging is not stable on OpenObserve
        # (shards/ingestion lag shift rows between pages), which produced
        # "reversed" page boundaries. Continue from the last seen timestamp and
        # skip only the rows already collected at that exact timestamp.
        cursor_filter = ""
        offset = 0
        if rows:
            cursor_ts = rows[-1]["_timestamp"]
            cursor_filter = f" AND _timestamp <= {cursor_ts}"
            offset = sum(1 for row in rows if row["_timestamp"] == cursor_ts)
        sql = (
            'SELECT _timestamp, service, container, job, level, message FROM "default" '
            f"WHERE level IN ('WARNING', 'ERROR', 'CRITICAL'){cursor_filter} "
            "ORDER BY _timestamp DESC "
            f"LIMIT {DEGRADED_SERVICES_REPORT_QUERY_LIMIT} OFFSET {offset}"
        )
        # Cached OFFSET queries can return overlapping slices on OpenObserve.
        page = await collector._search(
            "default", sql, start_time=start_time, end_time=end_time, use_cache=False,
        )
        if page is None:
            # Do not publish partial counts as a full 24-hour report.
            raise RuntimeError("Failed to collect the complete degraded-services log window")
        timestamps = [row.get("_timestamp") for row in page]
        if any(not isinstance(timestamp, int) for timestamp in timestamps):
            raise RuntimeError("Incomplete degraded-services log timestamps")
        if any(newer < older for newer, older in zip(timestamps, timestamps[1:])):
            raise RuntimeError("Unordered degraded-services log page")
        if rows and page and rows[-1]["_timestamp"] < page[0]["_timestamp"]:
            raise RuntimeError("Reversed degraded-services log page boundary")
        # Include ingestion time and source: inner messages alone are not event
        # identities. Never deduplicate genuine repeats within a source/page.
        page_events = {
            tuple(row.get(field) for field in ("_timestamp", "service", "container", "job", "level", "message"))
            for row in page
        }
        if seen_events.intersection(page_events):
            # Identical events straddling a tied boundary are ambiguous too:
            # fail closed rather than silently drop or inflate occurrences.
            raise RuntimeError("Overlapping degraded-services log pages")
        seen_events.update(page_events)
        rows.extend(page)
        if len(page) < DEGRADED_SERVICES_REPORT_QUERY_LIMIT:
            return rows
