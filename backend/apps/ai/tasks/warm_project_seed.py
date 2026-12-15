"""Let an ordinary Project turn seed the warm session retained after it.

The turn that activates a Project focus (or any ordinary Project turn without a
live warm session) runs the full pipeline. Its first model call's options and
its request are recorded, in worker memory only, exactly as a warm turn records
them (``warm_speculation``), so the session retained after the turn can start
the next edit's model call early. The rights epochs are read before the turn's
own rights checks; the worker keeps the recorded prompt only when its fresh
check at retention reads the same epochs and focus identity.
"""
from __future__ import annotations

from backend.apps.ai.processing.warm_speculation import WarmSpeculation
from backend.apps.ai.tasks.warm_project_turn import _personal_focus_identity
from backend.core.api.app.services.cache import CacheService
from backend.core.api.app.services.project_warm_rights_epoch import WarmProjectRights, read_rights_epoch
from backend.core.api.app.services.project_warm_state import WarmSessionSeed


async def attach_warm_seed(request: object) -> WarmSessionSeed | None:
    """Record this turn's first-call options and request for a later warm session."""
    identity = _personal_focus_identity(getattr(request, "active_project_focus", None))
    if identity is None or getattr(request, "_warm_speculation", None) is not None:
        return None
    cache = CacheService()
    try:
        epoch = await read_rights_epoch(cache, str(request.user_id), identity[0])
    finally:
        await cache.close()
    if epoch is None:
        return None
    seed = WarmSessionSeed(WarmProjectRights(epoch, identity), request=request)
    # skipped: no early call; the pipeline's first call only records its options on the seed.
    request._warm_speculation = WarmSpeculation(session=seed, trace=str(request.message_id or ""), skipped=True)
    return seed
