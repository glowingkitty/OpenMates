"""Private commit hints for the durable Project Task change feed."""

import re

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from backend.core.api.app.routes.internal_api import get_cache_service
from backend.core.api.app.utils.internal_auth import VerifiedInternalRequest
from backend.core.api.app.utils.sync_hint_source import require_rust_sync_hint_token, uses_rust_sync_hints

legacy_router = APIRouter(prefix="/internal", dependencies=[VerifiedInternalRequest])
rust_hint_router = APIRouter(prefix="/internal", dependencies=[Depends(require_rust_sync_hint_token)])
_SCOPE = re.compile(r"(?:personal|team):[0-9a-f]{64}")


class TaskSyncHints(BaseModel):
    scopes: list[str] = Field(min_length=1, max_length=500)


@legacy_router.post("/task-sync/changed")
async def task_sync_changed(body: TaskSyncHints, request: Request) -> dict[str, bool]:
    """Receive Directus hints while the legacy listener owns delivery."""
    if uses_rust_sync_hints():
        return {"accepted": False}
    return await _publish_task_sync_hints(body, request)


@rust_hint_router.post("/task-sync/changed/rust")
async def task_sync_changed_rust(body: TaskSyncHints, request: Request) -> dict[str, bool]:
    """Receive Rust project task hints after the listener switch."""
    if not uses_rust_sync_hints():
        return {"accepted": False}
    return await _publish_task_sync_hints(body, request)


async def _publish_task_sync_hints(body: TaskSyncHints, request: Request) -> dict[str, bool]:
    if any(not _SCOPE.fullmatch(scope) for scope in body.scopes):
        raise HTTPException(status_code=400, detail="invalid_task_sync_scope")
    cache = get_cache_service(request)
    for scope in set(body.scopes):
        if not await cache.publish_event(f"project_task_sync:{scope}", {"changed": True}):
            raise HTTPException(status_code=503, detail="task_sync_hint_deferred")
    return {"accepted": True}
