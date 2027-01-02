"""First-party Live Activities installation and exact-run action routes."""

from __future__ import annotations

import time
from dataclasses import replace
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, Field
from redis.exceptions import LockError

from backend.core.api.app.models.user import User
from backend.core.api.app.routes.auth_routes.auth_dependencies import (
    get_cache_service, get_current_user, get_directus_service,
)
from backend.core.api.app.routes.auth_routes.auth_utils import verify_auth_client
from backend.core.api.app.routes.handlers.websocket_handlers.cancel_ai_task_handler import cancel_owned_ai_task
from backend.core.api.app.services.cache import CacheService
from backend.core.api.app.services.chat_live_activity import (
    IDENTITY, authorized_census, load_census, record_owner_phase, valid_uuid,
)
from backend.core.api.app.services.chat_live_activity_delivery import (
    START_GRACE, account_devices, device_key, device_lock, enqueue_account, redis_client,
    register_device, require_device, save_device,
)
from backend.core.api.app.services.directus import DirectusService
from backend.core.api.app.services.notification_email_preferences import push_chat_title_enabled
from backend.core.api.app.services.session_security_state import token_hash
from backend.shared.python_utils.ai_task_cancellation import cancellation_scope_key

router = APIRouter(prefix="/v1/notifications/live-activity", tags=["Push Notifications"])
PushToken = Annotated[str, Field(pattern=r"^[a-f0-9]{32,512}$", repr=False)]
DeviceID = Annotated[str, Field(min_length=36, max_length=36)]
Capability = Annotated[str, Header(alias="X-OpenMates-Activity-Registration", pattern=r"^[A-Za-z0-9_-]{43}$")]
Environment = Literal["sandbox", "production"]


class RegistrationRequest(BaseModel):
    deviceID: DeviceID
    startToken: PushToken
    environment: Environment


class TokenRequest(BaseModel):
    activityID: Annotated[str, Field(pattern=r"^[a-zA-Z0-9_:-]{1,128}$")]
    token: PushToken | None = None
    dismissed: bool = False


class StopRequest(BaseModel):
    chatID: Annotated[str, Field(min_length=36, max_length=36)]
    runID: Annotated[str, Field(pattern=IDENTITY.pattern)]
    startedAt: Annotated[int, Field(gt=0)]


@router.post("/register", dependencies=[Depends(verify_auth_client)])
async def register(
    body: RegistrationRequest, request: Request,
    user: User = Depends(get_current_user),
    cache: CacheService = Depends(get_cache_service),
    directus: DirectusService = Depends(get_directus_service),
):
    """Issue a revocable installation capability bound to the existing first-party session."""
    if not valid_uuid(body.deviceID):
        raise HTTPException(422, "Invalid iPhone installation")
    refresh = getattr(request.state, "auth_refresh_token", None)
    if not refresh:
        raise HTTPException(401, "A session is required")
    try:
        capability = await register_device(
            directus, cache, owner=str(user.id), session_digest=token_hash(refresh),
            device_id=body.deviceID, start_token=body.startToken, environment=body.environment,
        )
    except LockError:
        raise HTTPException(503, "The installation is busy") from None
    return {"capability": capability, "deviceID": body.deviceID, "accountID": str(user.id)}


@router.get("/{device_id}/snapshot", dependencies=[Depends(verify_auth_client)])
async def snapshot(
    device_id: str, capability: Capability,
    cache: CacheService = Depends(get_cache_service),
    directus: DirectusService = Depends(get_directus_service),
):
    """Device-only scope. Expose status and exact routing to the signed-in phone."""
    client = await redis_client(cache)
    device = await require_device(directus, cache, client, device_id, capability)
    census = await authorized_census(directus, device.owner, await load_census(cache, device.owner))
    user = await directus.get_user_fields_direct(
        device.owner, ["push_notification_preferences"], no_cache=True,
    )
    allow_title = bool(user and push_chat_title_enabled(user.get("push_notification_preferences")))
    rows = [{**row.device_row(), "allowTitle": allow_title} for row in census.open_runs[:3]]
    return {"rows": rows, "content": census.apns_state()}


@router.post("/{device_id}/claim", dependencies=[Depends(verify_auth_client)])
async def claim_local_start(
    device_id: str, capability: Capability,
    cache: CacheService = Depends(get_cache_service),
    directus: DirectusService = Depends(get_directus_service),
):
    """Reserve a local start before asking ActivityKit so APNs cannot also start it."""
    client = await redis_client(cache)
    try:
        async with device_lock(client, device_id):
            device = await require_device(directus, cache, client, device_id, capability)
            now = int(time.time())
            if device.dismissed or device.update_token or (device.started_at and now - device.started_at < START_GRACE):
                raise HTTPException(409, "A Live Activity already has a start reservation")
            census = await authorized_census(directus, device.owner, await load_census(cache, device.owner))
            if not census.open_runs:
                raise HTTPException(409, "There are no running chats")
            await save_device(client, replace(device, started_at=now, remote_start_accepted=False))
            await enqueue_account(client, device.owner, at=now + START_GRACE)
    except LockError:
        raise HTTPException(503, "The installation is busy") from None
    return {"ok": True}


@router.put("/{device_id}/token", dependencies=[Depends(verify_auth_client)])
async def activity_token(
    device_id: str, body: TokenRequest, capability: Capability,
    cache: CacheService = Depends(get_cache_service),
    directus: DirectusService = Depends(get_directus_service),
):
    """Rotate a single update token when ActivityKit wakes the containing app."""
    client = await redis_client(cache)
    try:
        async with device_lock(client, device_id):
            device = await require_device(directus, cache, client, device_id, capability)
            if body.token and not body.dismissed:
                if device.activity_id and body.activityID != device.activity_id:
                    raise HTTPException(409, "There is already a current Live Activity")
                await save_device(client, replace(
                    device, activity_id=body.activityID, update_token=body.token,
                    started_at=device.started_at or int(time.time()), last_payload="", dismissed=False,
                    remote_start_accepted=False,
                ))
            elif device.activity_id == body.activityID:
                await save_device(client, replace(
                    device, activity_id="", update_token="", last_payload="", dismissed=body.dismissed, started_at=0,
                ))
            await enqueue_account(client, device.owner)
    except LockError:
        raise HTTPException(503, "The installation is busy") from None
    return {"ok": True}


@router.delete("/{device_id}/registration", dependencies=[Depends(verify_auth_client)])
async def unregister(
    device_id: str, capability: Capability,
    cache: CacheService = Depends(get_cache_service),
    directus: DirectusService = Depends(get_directus_service),
):
    """Clear the Live Activities grant without changing regular APNs notifications."""
    client = await redis_client(cache)
    try:
        async with device_lock(client, device_id):
            device = await require_device(directus, cache, client, device_id, capability)
            await client.delete(device_key(device_id))
            await client.srem(account_devices(device.owner), device_id)
    except LockError:
        raise HTTPException(503, "The installation is busy") from None
    return {"ok": True}


@router.post("/{device_id}/stop", dependencies=[Depends(verify_auth_client)])
async def stop(
    device_id: str, body: StopRequest, capability: Capability, request: Request,
    cache: CacheService = Depends(get_cache_service),
    directus: DirectusService = Depends(get_directus_service),
):
    """Authorize exactly one displayed, still-current run through the normal stop policy."""
    client = await redis_client(cache)
    device = await require_device(directus, cache, client, device_id, capability)
    census = await authorized_census(directus, device.owner, await load_census(cache, device.owner))
    row = next((item for item in census.open_runs if (item.chatID, item.runID, item.startedAt)
                == (body.chatID, body.runID, body.startedAt)), None)
    if row is None:
        raise HTTPException(409, "The displayed run is no longer active")
    actor = await cache.get(cancellation_scope_key(body.chatID, body.runID))
    if not isinstance(actor, dict) or actor.get("user_id") != device.owner or actor.get("session_nonce"):
        raise HTTPException(403, "The run cannot be stopped from a Live Activity")
    status = await cancel_owned_ai_task(
        cache_service=cache, directus_service=directus, manager=getattr(request.app.state, "manager", None),
        device_fingerprint_hash="", user_id=device.owner, chat_id=body.chatID, task_id=body.runID,
    )
    if status is None:
        # A plain typed question can already be terminal as a server execution.
        # In that case Stop closes the current waiting activity, never a later turn.
        if row.phase != "waiting" or await cache.get_active_ai_task(row.chatID):
            raise HTTPException(409, "The displayed run could not be stopped")
    await record_owner_phase(cache, device.owner, body.chatID, body.runID, "done")
    return {"ok": True}
