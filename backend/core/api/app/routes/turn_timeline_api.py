# backend/core/api/app/routes/turn_timeline_api.py
#
# Turn timeline read API for latency benchmarks (docs/proposals/project-edit-latency.md,
# step 0). Access model: first-party client surface only, session auth, and only in
# development runtimes (dev server, isolated CI stack); everywhere else it answers 404.
# Not part of the public or developer API-key surface. A user reads only the marks of
# their own turns: another user's turn and an unknown turn both answer 404. The marks
# are stage names with epoch milliseconds, never content.

import logging
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request

from backend.core.api.app.models.user import User
from backend.core.api.app.routes.auth_routes.auth_dependencies import get_current_user
from backend.core.api.app.services.limiter import limiter
from backend.shared.python_utils import turn_timeline

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/v1/debug", tags=["Turn timeline"])


@router.get("/turn-timeline/{turn_id}")
@limiter.limit("120/minute")
async def get_turn_timeline(
    request: Request,
    turn_id: str,
    current_user: User = Depends(get_current_user),
) -> dict:
    if not turn_timeline.enabled():
        raise HTTPException(status_code=404, detail="Not found")
    try:
        turn_id = str(UUID(turn_id))
    except ValueError:
        raise HTTPException(status_code=404, detail="Not found") from None
    try:
        marks = await turn_timeline.read(turn_id, current_user.id)
    except RuntimeError:
        raise HTTPException(status_code=503, detail="Timeline store unavailable") from None
    if marks is None:
        raise HTTPException(status_code=404, detail="Not found")
    return {"turn_id": turn_id, "marks": marks}
