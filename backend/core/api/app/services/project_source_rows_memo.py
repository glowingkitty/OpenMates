"""A warm Personal Project's source list, kept between edits until its rights change.

Each turn in a focused Project chat lists the Project's sources from Directus
(0.25-0.57 s in CI) only to learn which sources exist and which were revoked.
Every write that changes that list (create, delete, capability change, creation
completed, Project settings, delete, move to a Team) bumps the Project's warm
rights epoch, and account deletion bumps the owner's (project_warm_rights_epoch).
This memo keeps the owner-scoped rows of a Personal Project tagged with both
epochs and returns them only while both are unchanged and the rows are younger
than ``MAX_AGE_SECONDS``.

- Team Projects are never kept: team source status changes do not bump the epoch.
- An unreadable epoch reads fresh and keeps nothing (fail closed).
- The epoch is read before the rows, so a change racing the read leaves rows
  tagged with the older epoch, which the next turn sees as stale.
- Whether a source is connected right now is not part of this memo; callers
  still check each source's live binding every turn.
"""

from __future__ import annotations

import copy
import time
from collections import OrderedDict
from typing import Any

from backend.core.api.app.services.project_warm_rights_epoch import WarmRightsEpoch, read_rights_epoch

MAX_AGE_SECONDS = 300.0
MAX_ENTRIES = 512

_rows: "OrderedDict[tuple[str, str], tuple[WarmRightsEpoch, float, list[dict[str, Any]]]]" = OrderedDict()


async def list_sources_for_turn(
    directus: Any, cache: Any, *, project_id: str, user_id: str, team_id: str | None,
) -> list[dict[str, Any]]:
    """The Project's source rows for this owner, reused while the rights epochs are unchanged."""
    if team_id or cache is None or not hasattr(type(cache), "client"):
        # Team Projects, and services built without a Redis-backed cache, keep nothing.
        return await directus.project.list_sources(project_id, user_id, team_id=team_id)
    epoch = await read_rights_epoch(cache, user_id, project_id)
    if epoch is None:
        return await directus.project.list_sources(project_id, user_id, team_id=None)
    key = (user_id, project_id)
    kept = _rows.get(key)
    if kept is not None and kept[0] == epoch and time.monotonic() - kept[1] <= MAX_AGE_SECONDS:
        _rows.move_to_end(key)
        return copy.deepcopy(kept[2])
    rows = await directus.project.list_sources(project_id, user_id, team_id=None)
    _rows[key] = (epoch, time.monotonic(), copy.deepcopy(rows))
    _rows.move_to_end(key)
    while len(_rows) > MAX_ENTRIES:
        _rows.popitem(last=False)
    return rows


def clear() -> None:
    """Forget every kept list (tests)."""
    _rows.clear()
