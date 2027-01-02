"""Live Activity delivery state and bounded APNs projection for iPhone installations."""

from __future__ import annotations

import hashlib
import json
import logging
import secrets
import time
from dataclasses import asdict, dataclass, replace
from typing import Any

import httpx
from fastapi import HTTPException
from redis.exceptions import LockError, RedisError

from backend.core.api.app.services.chat_live_activity import (
    Census, DUE_ACCOUNTS, authorized_census, load_census,
)
from backend.core.api.app.services.push_notification_service import (
    APNS_MAX_PAYLOAD_BYTES, apns_topic_for_platform, push_notification_service,
)
from backend.core.api.app.services.session_security_state import get_session_lineage_state

logger = logging.getLogger(__name__)
SWEEP_SECONDS = 12
START_GRACE = 90
ROLLOVER_SECONDS = 7 * 3600 + 55 * 60
SYSTEM_ACTIVITY_SECONDS = 8 * 3600
MAX_DEVICES = 10
DEVICE_TTL = 30 * 24 * 60 * 60
RETRY_SECONDS = 30
START_ALERT = {"title": {"loc-key": "live_activities.running.alert_title"},
               "body": {"loc-key": "live_activities.running.alert_body"}}


@dataclass(frozen=True)
class Device:
    owner: str
    device_id: str
    session_digest: str
    capability_digest: str
    start_token: str
    environment: str
    activity_id: str = ""
    update_token: str = ""
    started_at: int = 0
    last_payload: str = ""
    last_sent_at: int = 0
    dismissed: bool = False
    remote_start_accepted: bool = False


def device_key(device_id: str) -> str:
    return f"chat-live-activity:v1:device:{device_id}"


def account_devices(owner: str) -> str:
    return f"chat-live-activity:v1:devices:{owner}"


def device_lock(client: Any, device_id: str):
    return client.lock(device_key(device_id) + ":lock", timeout=40, blocking_timeout=3)


async def redis_client(cache: Any) -> Any:
    client = await cache.client
    if client is None:
        raise HTTPException(503, "Live Activity service is unavailable")
    return client


async def load_device(client: Any, device_id: str) -> Device | None:
    raw = await client.get(device_key(device_id))
    return Device(**json.loads(raw)) if raw else None


async def save_device(client: Any, device: Device) -> None:
    await client.set(device_key(device.device_id), json.dumps(asdict(device)), ex=DEVICE_TTL)
    await client.expire(account_devices(device.owner), DEVICE_TTL)


async def enqueue_account(client: Any, owner: str, *, at: float | None = None) -> None:
    when = at if at is not None else time.time()
    await client.zadd(DUE_ACCOUNTS, {owner: int(when * 1000)}, lt=True)


def _digest(capability: str) -> str:
    return hashlib.sha256(capability.encode()).hexdigest()


async def validate_device(directus: Any, cache: Any, device: Device) -> bool:
    if await get_session_lineage_state(
        directus, cache, device.session_digest, user_id=device.owner, allow_risk=False,
    ) is None:
        return False
    user = await directus.get_user_fields_direct(device.owner, ["status"], no_cache=True)
    return bool(user and user.get("status") in (None, "active"))


async def require_device(directus: Any, cache: Any, client: Any, device_id: str, capability: str) -> Device:
    device = await load_device(client, device_id)
    if not device or not secrets.compare_digest(device.capability_digest, _digest(capability)):
        raise HTTPException(401, "Live Activity registration is invalid")
    requests = await client.eval(
        "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],60) end; return n",
        1, device_key(device_id) + ":requests",
    )
    if requests > 90:
        raise HTTPException(429, "Live Activity request limit reached")
    if not await validate_device(directus, cache, device):
        raise HTTPException(401, "Live Activity registration is invalid")
    return device


async def register_device(
    directus: Any, cache: Any, *, owner: str, session_digest: str,
    device_id: str, start_token: str, environment: str,
) -> str:
    """Grant an app installation authorization for this scope only, never a session token."""
    client = await redis_client(cache)
    capability = secrets.token_urlsafe(32)
    new = Device(owner, device_id, session_digest, _digest(capability), start_token, environment)
    if not await validate_device(directus, cache, new):
        raise HTTPException(403, "An active iPhone session is required")
    async with device_lock(client, device_id):
        current = await load_device(client, device_id)
        if current and current.owner != owner:
            await client.srem(account_devices(current.owner), device_id)
        if current and (current.owner, current.environment) == (owner, environment):
            new = replace(current, session_digest=session_digest, capability_digest=new.capability_digest,
                          start_token=start_token)
        key = account_devices(owner)
        if not await client.sismember(key, device_id) and await client.scard(key) >= MAX_DEVICES:
            raise HTTPException(409, "Too many Live Activity devices")
        await save_device(client, new)
        await client.sadd(key, device_id)
        await client.expire(key, DEVICE_TTL)
        await enqueue_account(client, owner)
    return capability


def encode_payload(census: Census, event: str, now: int) -> bytes:
    """Serialize only controlled status and timing, including the APNs envelope."""
    content = census.apns_state()
    aps: dict[str, Any] = {
        "timestamp": now, "event": event, "content-state": content,
    }
    if event == "start":
        aps.update({
            "attributes-type": "ChatLiveActivityAttributes", "attributes": {"version": 1},
            "alert": START_ALERT, "input-push-token": 1,
        })
    if event in ("start", "update"):
        aps["stale-date"] = now + 180
        aps["relevance-score"] = 100 if content["waiting"] else 50
    if event == "end":
        aps["dismissal-date"] = now + 45
    payload = json.dumps({"aps": aps}, separators=(",", ":"), ensure_ascii=False).encode()
    if len(payload) > APNS_MAX_PAYLOAD_BYTES:
        raise ValueError("ActivityKit payload exceeds APNs budget")
    return payload


async def send_activitykit(
    http: httpx.AsyncHTTPTransport, device: Device, event: str, body: bytes, *, urgent: bool,
) -> int | None:
    """Use the same APNs credentials and bundle selection as completion alerts."""
    credentials = push_notification_service.apns_credentials()
    if credentials is None:
        return None
    team_id, key_id, private_key = credentials
    token = device.start_token if event == "start" else device.update_token
    if not token:
        return None
    host = "api.sandbox.push.apple.com" if device.environment == "sandbox" else "api.push.apple.com"
    headers = {
        "authorization": "bearer " + push_notification_service._build_apns_jwt(
            team_id, key_id, private_key,
        ),
        "apns-topic": apns_topic_for_platform("ios") + ".push-type.liveactivity",
        "apns-push-type": "liveactivity",
        "apns-priority": "10" if urgent else "5",
        "apns-expiration": "0",
        "content-type": "application/json",
    }
    try:
        # Keep APNs token and response bodies out of the httpx application logs.
        request = httpx.Request(
            "POST", f"https://{host}/3/device/{token}", headers=headers, content=body,
            extensions={"timeout": {"connect": 5, "read": 5, "write": 5, "pool": 5}},
        )
        response = await http.handle_async_request(request)
        await response.aclose()
    except httpx.RequestError:
        logger.warning("ActivityKit APNs delivery could not be confirmed")
        return None
    status = response.status_code
    if status != 200:
        logger.warning("Live Activity delivery returned status=%d", status)
    return status


async def deliver_device(
    client: Any, http: httpx.AsyncHTTPTransport, device: Device, census: Census, now: int,
) -> int | None:
    """Return a retry/maintenance deadline while this device still needs one."""
    state = census.apns_state()
    signature = json.dumps(state, separators=(",", ":"), sort_keys=True)
    grace = SYSTEM_ACTIVITY_SECONDS if device.remote_start_accepted else START_GRACE
    event = None
    if not census.open_runs:
        if device.update_token:
            event = "end"
        elif device.started_at and now - device.started_at < grace:
            return device.started_at + grace
        else:
            if device.started_at or device.dismissed:
                await save_device(client, replace(device, started_at=0, dismissed=False, remote_start_accepted=False))
            return None
    elif device.dismissed:
        return now + 60
    elif not device.update_token:
        if device.started_at and now - device.started_at < grace:
            return device.started_at + grace
        event = "start"
    elif now - device.started_at >= ROLLOVER_SECONDS:
        event = "end"
    elif signature != device.last_payload or now - device.last_sent_at >= 120:
        event = "update"
    else:
        return min(device.started_at + ROLLOVER_SECONDS, now + 60)

    if event == "start":
        # Reserve once before the request. A lost response must not start another card immediately.
        device = replace(device, started_at=now, remote_start_accepted=False)
        await save_device(client, device)
    rollover = event == "end" and bool(census.open_runs)
    ending = Census((), None) if rollover else census
    previous_waiting_rows = {
        row["startedAt"] for row in json.loads(device.last_payload or "{}").get("rows", ()) if row["phase"] == "waiting"
    }
    new_waiting = any(row["phase"] == "waiting" and row["startedAt"] not in previous_waiting_rows for row in state["rows"])
    result = await send_activitykit(
        http, device, event, encode_payload(ending, event, now),
        urgent=event != "update" or new_waiting,
    )
    if result == 410:
        if event == "start":
            await client.delete(device_key(device.device_id))
            await client.srem(account_devices(device.owner), device.device_id)
            return None
        await save_device(client, replace(device, activity_id="", update_token="", last_payload="", started_at=0))
        return now + SWEEP_SECONDS if census.open_runs else None
    if event == "start" and result == 200:
        # A force-quit app may receive the card without running to report its
        # update token. Repeating an accepted start would create another card.
        await save_device(client, replace(device, remote_start_accepted=True))
        return now + SYSTEM_ACTIVITY_SECONDS
    if result != 200:
        return now + RETRY_SECONDS
    if event == "end":
        await save_device(client, replace(
            device, activity_id="", update_token="", last_payload="", started_at=0, dismissed=False,
            remote_start_accepted=False,
        ))
        return now + SWEEP_SECONDS if rollover else None
    await save_device(client, replace(device, last_payload=signature, last_sent_at=now))
    return min(device.started_at + ROLLOVER_SECONDS, now + 60)


async def deliver_due(cache: Any, directus: Any, *, now: int | None = None) -> None:
    client = await redis_client(cache)
    now = now if now is not None else int(time.time())
    async with httpx.AsyncHTTPTransport(http2=True) as http:
        accounts = await client.zrangebyscore(DUE_ACCOUNTS, "-inf", now * 1000, start=0, num=48, withscores=True)
        for raw_owner, due_at in accounts:
            owner = raw_owner.decode() if isinstance(raw_owner, bytes) else raw_owner
            # Move only the observed deadline. An event recorded during delivery schedules its own update.
            if not await client.eval(
                "if tonumber(redis.call('ZSCORE',KEYS[1],ARGV[1])) ~= tonumber(ARGV[2]) then return 0 end "
                "redis.call('ZADD',KEYS[1],ARGV[3],ARGV[1]); return 1",
                1, DUE_ACCOUNTS, owner, due_at, (now + RETRY_SECONDS) * 1000,
            ):
                continue
            deadlines = []
            census = None
            for raw_id in await client.smembers(account_devices(owner)):
                device_id = raw_id.decode() if isinstance(raw_id, bytes) else raw_id
                try:
                    async with device_lock(client, device_id):
                        device = await load_device(client, device_id)
                        if not device or device.owner != owner:
                            await client.srem(account_devices(owner), device_id)
                            continue
                        try:
                            authorized = await validate_device(directus, cache, device)
                        except HTTPException as error:
                            if error.status_code != 401:
                                raise
                            authorized = False
                        if not authorized:
                            if device.update_token:
                                await send_activitykit(
                                    http, device, "end", encode_payload(Census((), None), "end", now), urgent=True,
                                )
                            await client.delete(device_key(device_id))
                            await client.srem(account_devices(owner), device_id)
                            continue
                        if census is None:
                            census = await authorized_census(
                                directus, owner, await load_census(cache, owner, now_ms=now * 1000),
                            )
                        deadline = await deliver_device(client, http, device, census, now)
                        if deadline is not None:
                            deadlines.append(deadline)
                except (HTTPException, LockError, RedisError, OSError):
                    deadlines.append(now + RETRY_SECONDS)
            await client.eval(
                "if tonumber(redis.call('ZSCORE',KEYS[1],ARGV[1])) ~= tonumber(ARGV[2]) then return 0 end "
                "if ARGV[3]=='0' then redis.call('ZREM',KEYS[1],ARGV[1]) "
                "else redis.call('ZADD',KEYS[1],ARGV[3],ARGV[1]); end; return 1",
                1, DUE_ACCOUNTS, owner, (now + RETRY_SECONDS) * 1000,
                min(deadlines) * 1000 if deadlines else 0,
            )
