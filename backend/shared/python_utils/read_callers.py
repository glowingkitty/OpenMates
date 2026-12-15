"""Development-only count of which code paths issue a hot durable read.

Logs, every ``EVERY`` reads of one kind, the most frequent caller chains as
function names only (never arguments or values). Off outside development.
"""

from __future__ import annotations

import collections
import logging
import sys

from backend.shared.python_utils import turn_timeline

logger = logging.getLogger(__name__)
EVERY = 250
_counts: dict[str, collections.Counter[str]] = collections.defaultdict(collections.Counter)


def count(kind: str, *, skip: int = 2, depth: int = 4) -> None:
    """Count the caller chain of a ``kind`` read (``skip`` frames above this call)."""
    if not turn_timeline.enabled():
        return
    names, frame = [], sys._getframe(skip)
    while frame is not None and len(names) < depth:
        names.append(frame.f_code.co_name)
        frame = frame.f_back
    _add(kind, "<".join(names))


def count_route(kind: str, scope: object) -> None:
    """Count one ``kind`` event under its request's route template (no path values)."""
    if not turn_timeline.enabled() or not isinstance(scope, dict):
        return
    route = scope.get("route")
    _add(kind, f"{scope.get('method', '?')} {getattr(route, 'path', 'unrouted')}")


def _add(kind: str, key: str) -> None:
    counter = _counts[kind]
    counter[key] += 1
    if sum(counter.values()) >= EVERY:
        logger.info("[hot_read_callers] kind=%s %s", kind, dict(counter.most_common(8)))
        counter.clear()
