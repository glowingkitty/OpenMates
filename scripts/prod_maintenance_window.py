"""Alert maintenance window around planned production updates (owner, 1 Dec 2026).

During a planned production deploy or restart, the dev-host production monitors must not post
"production down" alerts. The window opens when the update-prod-server workflow runs
`scripts/ai_test_users_deploy_guard.py begin` (it writes ~/.openmates/prod-update-in-progress with
`started_at`) and closes when `... end` removes that marker after the deploy reports healthy, or
GRACE after `started_at`, whichever comes first. Only failures after that count as downtime.

A missing marker means no window. A malformed marker also means no window (alerts keep flowing)
and is reported on stderr.

Callers: scripts/prod_tls_health.py, scripts/prod_email_health.py, scripts/prod_smoke_cron.py,
scripts/run_tests.py (prod smoke evidence).
Tests: scripts/tests/test_prod_maintenance_window.py
"""

from __future__ import annotations

import json
import sys
from collections.abc import Iterable
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

MARKER = Path.home() / ".openmates" / "prod-update-in-progress"
GRACE = timedelta(minutes=15)
CLOCK_SKEW = timedelta(minutes=1)


def window_active(marker: dict[str, Any] | None, now: datetime) -> bool:
    """True while a planned production update started less than GRACE ago and has not ended."""
    if marker is None:
        return False
    try:
        started = datetime.fromisoformat(str(marker["started_at"]))
    except (KeyError, TypeError, ValueError):
        print("[maintenance-window] marker has no valid started_at; alerting normally", file=sys.stderr)
        return False
    if started.tzinfo is None:
        print("[maintenance-window] marker started_at has no timezone; alerting normally", file=sys.stderr)
        return False
    age = now - started
    if age < -CLOCK_SKEW:
        print("[maintenance-window] marker started_at is in the future; alerting normally", file=sys.stderr)
        return False
    return age < GRACE


def read_marker(path: Path | None = None) -> dict[str, Any] | None:
    """Marker content, or None when absent or unreadable (unreadable is logged)."""
    try:
        text = (path or MARKER).read_text(encoding="utf-8")
    except FileNotFoundError:
        return None
    except OSError as exc:
        print(f"[maintenance-window] marker unreadable ({type(exc).__name__}); alerting normally", file=sys.stderr)
        return None
    try:
        data = json.loads(text)
    except ValueError:
        print("[maintenance-window] marker is not JSON; alerting normally", file=sys.stderr)
        return None
    if not isinstance(data, dict):
        print("[maintenance-window] marker is not a JSON object; alerting normally", file=sys.stderr)
        return None
    return data


def active(now: datetime | None = None, path: Path | None = None) -> bool:
    """Whether the alert maintenance window is open right now."""
    is_active = window_active(read_marker(path), now or datetime.now(timezone.utc))
    if is_active:
        print("[maintenance-window] planned production update in progress; failure alerts suppressed",
              file=sys.stderr)
    return is_active


def without_down(observations: Iterable[Any], in_window: bool) -> list[Any]:
    """Drop "down" uptime observations during the window so no incident opens from deploy-time failures.

    "up" and "checker" observations pass through, so a failure that was already alerted before the
    window can still recover; a failure that persists after the window opens an incident normally.
    """
    items = list(observations)
    if not in_window:
        return items
    return [item for item in items if item.outcome != "down"]
