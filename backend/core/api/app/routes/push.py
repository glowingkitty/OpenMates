# backend/core/api/app/routes/push.py
"""
Push notification routes — browser Web Push and native Apple device registration.

Architecture:
- GET  /v1/push/vapid-public-key  → returns the server VAPID public key (no auth required)
- POST /v1/push/subscribe          → saves/updates a browser PushSubscription for the current user
- DELETE /v1/push/subscribe        → removes a browser PushSubscription for the current user

The subscription is stored in Directus user field `push_notification_subscription` as a JSON
string (the raw browser PushSubscription object: {endpoint, keys: {p256dh, auth}}).
The `push_notification_enabled` flag is set to True/False accordingly.

See docs/architecture/notifications.md for the full notification flow.
"""

import json
import logging
from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, ConfigDict, Field, StrictBool
from typing import Annotated, Literal, Optional

from backend.core.api.app.routes.auth_routes.auth_dependencies import get_current_user, get_directus_service, get_cache_service
from backend.core.api.app.routes.auth_routes.auth_utils import verify_auth_client
from backend.core.api.app.models.user import User
from backend.core.api.app.services.directus import DirectusService
from backend.core.api.app.services.cache import CacheService
from backend.core.api.app.services.notification_email_preferences import push_chat_title_enabled, push_preview_enabled
from backend.core.api.app.services.push_subscription_targets import (
    merge_push_subscription_target,
    remove_push_subscription_target,
    remove_push_subscription_targets,
)
from backend.core.api.app.services.push_subscription_lock import (
    PushSubscriptionLockUnavailable,
    push_subscription_write_lock,
    require_push_subscription_lock,
)
from backend.core.api.app.services.push_notification_service import apns_topic_for_platform

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/v1/push", tags=["Push Notifications"])
notifications_router = APIRouter(prefix="/v1/notifications", tags=["Push Notifications"])

# ---------------------------------------------------------------------------
# Request / response models
# ---------------------------------------------------------------------------

class PushSubscribeRequest(BaseModel):
    """Browser PushSubscription JSON passed from the frontend after subscribe()."""
    endpoint: str
    keys: dict  # {p256dh: str, auth: str}
    expirationTime: Optional[int] = None  # milliseconds since epoch, or null


class PushVapidKeyResponse(BaseModel):
    vapid_public_key: str


class PushSubscribeResponse(BaseModel):
    success: bool
    message: str


DayTime = Annotated[str, Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")]


class QuietHoursPreference(BaseModel):
    """When no push may come, in the user's own time zone. Days are 0 (Sunday) to 6."""
    model_config = ConfigDict(extra="forbid", populate_by_name=True)
    on: StrictBool
    from_: DayTime = Field(alias="from")
    until: DayTime
    days: list[Annotated[int, Field(strict=True, ge=0, le=6)]] = Field(max_length=7)
    allow: list[Literal["reminders"]] = Field(max_length=1)


class PushPreferencesRequest(BaseModel):
    """Push content switches and the quiet hours; send any of them. Nothing else is writable."""
    quietHours: Optional[QuietHoursPreference] = None
    includeChatTitle: Optional[StrictBool] = None
    includeAnswerText: Optional[StrictBool] = None


class AppleNotificationPreviewPreferences(BaseModel):
    alertsEnabled: bool
    includeChatTitle: bool
    includeAnswerText: bool


class NativeDeviceRegisterResponse(PushSubscribeResponse):
    """Echo a reply binding only after this server durably stores it."""
    reply_context_id: Optional[str] = None


class NativeDeviceRegisterRequest(BaseModel):
    """Native Apple push token registration from the iOS/macOS/watchOS app."""
    token: str
    platform: str = "apns"
    environment: Optional[str] = None
    notification_public_key: Optional[str] = None
    # Optional X-Wing key for hybrid preview sealing (plan post-quantum-hybrid D8).
    notification_pq_public_key: Optional[str] = None
    encryption_version: Optional[str] = None
    device_id: Optional[str] = None
    alerts_enabled: Optional[bool] = None
    reply_context_id: Optional[str] = None
    preview_enabled: Optional[StrictBool] = None


class NativeDeviceUnregisterRequest(BaseModel):
    """One native installation to remove during explicit logout."""
    token: str
    device_id: str


async def _get_existing_subscription_json(
    cache_service: CacheService,
    directus_service: DirectusService,
    user_id: str,
) -> Optional[str]:
    cached_user = await cache_service.get_user_by_id(user_id)
    subscription = cached_user.get("push_notification_subscription") if isinstance(cached_user, dict) else None
    if isinstance(subscription, str):
        return subscription

    directus_user = await directus_service.get_user_fields_direct(
        user_id,
        ["push_notification_subscription"],
    )
    if directus_user is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Could not load existing push subscriptions",
        )
    subscription = directus_user.get("push_notification_subscription") if isinstance(directus_user, dict) else None
    return subscription if isinstance(subscription, str) else None


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------

@router.get("/vapid-public-key", response_model=PushVapidKeyResponse)
async def get_vapid_public_key(request: Request):
    """
    Return the server VAPID public key so the browser can create a PushSubscription.
    No authentication required — the key is public by design.
    """
    push_service = getattr(request.app.state, "push_notification_service", None)
    if push_service is None or not push_service.is_ready():
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Push notification service is not available",
        )
    return PushVapidKeyResponse(vapid_public_key=push_service.get_vapid_public_key())


@router.post("/subscribe", response_model=PushSubscribeResponse)
async def subscribe_push(
    request: Request,
    body: PushSubscribeRequest,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
    cache_service: CacheService = Depends(get_cache_service),
):
    """
    Save the browser PushSubscription for the authenticated user.
    Enables push notifications and stores the subscription endpoint + keys.
    """
    user_id = str(current_user.id)
    target = {
        "type": "web",
        "endpoint": body.endpoint,
        "keys": body.keys,
        "expirationTime": body.expirationTime,
    }

    try:
        async with push_subscription_write_lock(cache_service, user_id) as lock:
            existing_subscription_json = await _get_existing_subscription_json(cache_service, directus_service, user_id)
            subscription_json = merge_push_subscription_target(existing_subscription_json, target)
            await require_push_subscription_lock(lock)
            updated = await directus_service.update_user(user_id, {
                "push_notification_enabled": True,
                "push_notification_subscription": subscription_json,
            })
            if not updated:
                raise HTTPException(status_code=500, detail="Failed to save subscription")

            # Notification updates must not invalidate authenticated sessions or chat caches.
            await cache_service.update_user(user_id, {
                "push_notification_enabled": True,
                "push_notification_subscription": subscription_json,
            })
        logger.info(f"[PushRoutes] Saved push subscription for user {user_id[:6]}...")
        return PushSubscribeResponse(success=True, message="Subscription saved")
    except HTTPException:
        raise
    except PushSubscriptionLockUnavailable as exc:
        raise HTTPException(status_code=503, detail="Push subscription temporarily unavailable") from exc
    except Exception as e:
        logger.error(f"[PushRoutes] Failed to save push subscription for {user_id[:6]}...: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Internal server error")


@notifications_router.delete(
    "/unregister-device",
    response_model=PushSubscribeResponse,
    dependencies=[Depends(verify_auth_client)],
)
async def unregister_native_device(
    body: NativeDeviceUnregisterRequest,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
    cache_service: CacheService = Depends(get_cache_service),
):
    """Remove only the current Apple installation before explicit logout."""
    user_id = str(current_user.id)
    token = body.token.strip()
    device_id = body.device_id.strip()
    if not token or not device_id:
        raise HTTPException(status_code=400, detail="Missing native device identity")

    try:
        async with push_subscription_write_lock(cache_service, user_id) as lock:
            existing_subscription_json = await _get_existing_subscription_json(cache_service, directus_service, user_id)
            subscription_json, push_enabled = remove_push_subscription_target(
                existing_subscription_json,
                {"type": "apns", "token": token, "device_id": device_id},
            )
            await require_push_subscription_lock(lock)
            updated = await directus_service.update_user(user_id, {
                "push_notification_enabled": push_enabled,
                "push_notification_subscription": subscription_json,
            })
            if not updated:
                raise HTTPException(status_code=500, detail="Failed to remove device token")
            # Notification updates must not invalidate authenticated sessions or chat caches.
            await cache_service.update_user(user_id, {
                "push_notification_enabled": push_enabled,
                "push_notification_subscription": subscription_json,
            })
        logger.info("[PushRoutes] Removed one native APNs installation for user %s...", user_id[:6])
        return PushSubscribeResponse(success=True, message="Device unregistered")
    except HTTPException:
        raise
    except PushSubscriptionLockUnavailable as exc:
        raise HTTPException(status_code=503, detail="Push subscription temporarily unavailable") from exc
    except Exception as exc:
        logger.error(
            "[PushRoutes] Failed to remove native installation for user %s...: %s",
            user_id[:6],
            exc,
            exc_info=True,
        )
        raise HTTPException(status_code=500, detail="Internal server error")


@router.get("/preferences", response_model=AppleNotificationPreviewPreferences, dependencies=[Depends(verify_auth_client)])
async def get_push_preview_preferences(
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
) -> AppleNotificationPreviewPreferences:
    """First-party, session-authenticated read of the caller's preview choices."""
    row = await directus_service.get_user_fields_direct(
        str(current_user.id), ["push_notification_enabled", "push_notification_preferences"], no_cache=True,
    )
    if not isinstance(row, dict) or "push_notification_preferences" not in row:
        raise HTTPException(status_code=503, detail="Push preview preferences unavailable")
    preferences = row["push_notification_preferences"]
    if isinstance(preferences, str):
        try:
            preferences = json.loads(preferences)
        except ValueError as exc:
            raise HTTPException(status_code=503, detail="Push preview preferences unavailable") from exc
    if preferences is not None and not isinstance(preferences, dict):
        raise HTTPException(status_code=503, detail="Push preview preferences unavailable")
    enabled = row.get("push_notification_enabled") is True and (preferences or {}).get("aiResponses", True) is not False
    return AppleNotificationPreviewPreferences(
        alertsEnabled=enabled,
        includeChatTitle=enabled and push_chat_title_enabled(preferences),
        includeAnswerText=enabled and push_preview_enabled(preferences),
    )


@router.patch("/preferences", response_model=PushSubscribeResponse, dependencies=[Depends(verify_auth_client)])
async def update_push_preferences(
    body: PushPreferencesRequest,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
    cache_service: CacheService = Depends(get_cache_service),
):
    """
    Save the push content switches: `includeChatTitle` (chat title as the notification
    title, default on) and `includeAnswerText` (answer excerpt, default on; replaces the old
    default-off `includePreview` key, which is ignored so stale defaults do not opt out),
    and `quietHours`, replaced as a whole.

    API surface: first-party client only (session auth); carries booleans, times and no
    chat content. Titles and summaries never reach this route or storage.
    """
    changes = {key: value for key, value in body.model_dump(by_alias=True).items() if value is not None}
    if not changes:
        raise HTTPException(status_code=422, detail="No push preference supplied")
    user_id = str(current_user.id)
    row = await directus_service.get_user_fields_direct(user_id, ["push_notification_preferences"], no_cache=True)
    current = row.get("push_notification_preferences") if isinstance(row, dict) else None
    if isinstance(current, str):
        try:
            current = json.loads(current)
        except ValueError:
            current = None
    preferences = {**(current if isinstance(current, dict) else {}), **changes}
    if not await directus_service.update_user(user_id, {"push_notification_preferences": preferences}):
        raise HTTPException(status_code=500, detail="Failed to save push preferences")
    # Notification updates must not invalidate authenticated sessions or chat caches.
    await cache_service.update_user(user_id, {"push_notification_preferences": preferences})
    return PushSubscribeResponse(success=True, message="Preferences saved")


@router.delete("/subscribe", response_model=PushSubscribeResponse)
async def unsubscribe_push(
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
    cache_service: CacheService = Depends(get_cache_service),
):
    """
    Remove the browser PushSubscription for the authenticated user.
    Disables push notifications.
    """
    user_id = str(current_user.id)

    try:
        async with push_subscription_write_lock(cache_service, user_id) as lock:
            existing_subscription_json = await _get_existing_subscription_json(cache_service, directus_service, user_id)
            subscription_json, push_enabled = remove_push_subscription_targets(existing_subscription_json, "web")
            await require_push_subscription_lock(lock)
            updated = await directus_service.update_user(user_id, {
                "push_notification_enabled": push_enabled,
                "push_notification_subscription": subscription_json,
            })
            if not updated:
                raise HTTPException(status_code=500, detail="Failed to remove subscription")

            # Notification updates must not invalidate authenticated sessions or chat caches.
            await cache_service.update_user(user_id, {
                "push_notification_enabled": push_enabled,
                "push_notification_subscription": subscription_json,
            })
        logger.info(f"[PushRoutes] Removed push subscription for user {user_id[:6]}...")
        return PushSubscribeResponse(success=True, message="Subscription removed")
    except HTTPException:
        raise
    except PushSubscriptionLockUnavailable as exc:
        raise HTTPException(status_code=503, detail="Push subscription temporarily unavailable") from exc
    except Exception as e:
        logger.error(f"[PushRoutes] Failed to remove push subscription for {user_id[:6]}...: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Internal server error")


@notifications_router.post(
    "/register-device",
    response_model=NativeDeviceRegisterResponse,
    response_model_exclude_none=True,
    dependencies=[Depends(verify_auth_client)],
)
async def register_native_device(
    body: NativeDeviceRegisterRequest,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
    cache_service: CacheService = Depends(get_cache_service),
):
    """
    Save a native Apple APNs device token for the authenticated user.

    The native app already calls this endpoint after APNs registration. Store the
    token in the existing push subscription field with a type discriminator so
    the offline assistant-completion path can dispatch either Web Push or APNs.
    """
    user_id = str(current_user.id)
    token = body.token.strip()
    if not token:
        raise HTTPException(status_code=400, detail="Missing device token")

    platform = body.platform.strip().lower() or "apns"
    if platform not in {"apns", "ios", "macos", "watchos"}:
        raise HTTPException(status_code=400, detail="Unsupported native push platform")
    try:
        topic = apns_topic_for_platform(platform)
    except ValueError as exc:
        raise HTTPException(status_code=503, detail="Native push topic unavailable") from exc
    if platform == "watchos" and not (body.device_id or "").strip():
        raise HTTPException(status_code=400, detail="Missing Watch installation identity")
    if platform == "watchos" and body.environment not in {"sandbox", "production"}:
        raise HTTPException(status_code=400, detail="Unsupported Watch push environment")

    # First-party authenticated device surface (verify_auth_client + session).
    # Owner is always current_user; no caller account/profile selector is accepted.
    # This stores routing only: no inference, credits, or expanded REST access.
    if getattr(body, "reply_context_id", None) is not None:
        from backend.core.api.app.services.push_reply_context import valid_reply_registration

        if not valid_reply_registration(
            body.reply_context_id, body.notification_public_key, body.encryption_version, body.device_id,
        ):
            raise HTTPException(status_code=400, detail="Invalid notification reply registration")

    pq_key = getattr(body, "notification_pq_public_key", None)
    if pq_key is not None:
        from backend.core.api.app.services.push_notification_service import valid_notification_pq_public_key

        if not valid_notification_pq_public_key(pq_key):
            raise HTTPException(status_code=400, detail="Invalid notification post-quantum key")

    target = {
        "type": "apns",
        "token": token,
        "platform": platform,
        "topic": topic,
        "environment": body.environment,
        "notification_public_key": body.notification_public_key,
        **({"notification_pq_public_key": pq_key} if pq_key is not None else {}),
        "encryption_version": body.encryption_version,
        "device_id": (body.device_id or "").strip() or None,
        "preview_enabled": getattr(body, "preview_enabled", None) is not False,
    }
    if getattr(body, "reply_context_id", None) is not None:
        target["reply_context_id"] = body.reply_context_id
        target["reply_context_owner_id"] = user_id
    try:
        async with push_subscription_write_lock(cache_service, user_id) as lock:
            existing_subscription_json = await _get_existing_subscription_json(cache_service, directus_service, user_id)
            subscription_json = merge_push_subscription_target(existing_subscription_json, target)
            await require_push_subscription_lock(lock)
            values = {"push_notification_subscription": subscription_json}
            # Preserve completion-alert preference during token rotation.
            if getattr(body, "alerts_enabled", None) is not False:
                values["push_notification_enabled"] = True
            updated = await directus_service.update_user(user_id, values)
            if not updated:
                raise HTTPException(status_code=500, detail="Failed to save device token")

            # Notification updates must not invalidate authenticated sessions or chat caches.
            await cache_service.update_user(user_id, values)
        logger.info(
            "[PushRoutes] Native APNs registration saved platform=%s production=%s has_preview_key=%s "
            "preview_enabled=%s reply_context=%s",
            platform, body.environment == "production", bool(body.notification_public_key),
            target["preview_enabled"], "reply_context_id" in target,
        )
        return NativeDeviceRegisterResponse(
            success=True, message="Device registered",
            reply_context_id=getattr(body, "reply_context_id", None),
        )
    except HTTPException:
        raise
    except PushSubscriptionLockUnavailable as exc:
        raise HTTPException(status_code=503, detail="Push subscription temporarily unavailable") from exc
    except Exception as e:
        logger.error(f"[PushRoutes] Failed to save native token for {user_id[:6]}...: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Internal server error")
