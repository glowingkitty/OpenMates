"""First-party, development-only Apple timing pilot.

The private operator sets a seven-day-or-shorter Redis consent key for the
single consenting account. Redis is the pilot's authoritative, expiring store.
"""

import os
from enum import StrEnum
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, model_validator

from backend.core.api.app.models.user import User
from backend.core.api.app.routes.auth_routes.auth_dependencies import get_cache_service, get_current_user
from backend.core.api.app.services.cache import CacheService
from backend.core.api.app.services.limiter import limiter

router = APIRouter(prefix="/v1/settings/apple-startup-timings", include_in_schema=False)
CONSENT_KEY = "apple_startup_timings:consenting_account"
SAMPLE_PREFIX = "apple_startup_timings:sample:"
RETENTION_SECONDS = 7 * 24 * 60 * 60


class Step(StrEnum):
    APP_INIT_FINISHED = "app-init-finished"
    ROOT_TASK_STARTED = "root-task-started"
    CORE_START_INVOKED = "core-start-invoked"
    CACHED_CHAT_LIST_RECEIVED = "cached-chat-list-received"
    CACHED_PROFILE_READY = "cached-profile-ready"
    CACHED_SCOPE_ACTIVATED = "cached-scope-activated"
    FRESH_PROFILE_READY = "fresh-profile-ready"
    FRESH_SCOPE_ACTIVATED = "fresh-scope-activated"
    MAIN_SHELL_INIT = "main-shell-init"
    FIRST_ROW_APPEARED = "first-row-appeared"
    SOCKET_OPENED = "socket-opened"
    FIRST_SYNC_BATCH_STARTED = "first-sync-batch-started"
    FIRST_SYNC_BATCH_DECODED = "first-sync-batch-decoded"
    FIRST_SYNC_BATCH_PUBLISHED = "first-sync-batch-published"
    INITIAL_SYNC_COMPLETE = "initial-sync-complete"
    CHAT_HISTORY_TASK_STARTED = "chat-history-task-started"
    CHAT_LOAD_STARTED = "chat-load-started"
    CHAT_FIRST_MESSAGE_APPEARED = "chat-first-message-appeared"
    RESUME_HANDLER_STARTED = "resume-handler-started"
    RESUME_ACCOUNT_CHECKED = "resume-account-checked"
    RESUME_WELCOME_WORK_SCHEDULED = "resume-welcome-work-scheduled"
    RESUME_SYNC_ACTIVATED = "resume-sync-activated"
    RESUME_HANDLER_RETURNED = "resume-handler-returned"
    RESUME_MAIN_QUEUE_TURN = "resume-main-queue-turn"
    # Web interface (the web app inside the app's web view, TASK-6546): cold
    # start from the tap, and a return from the background ("resume" steps).
    SHELL_APP_INIT = "shell-app-init"
    SHELL_LAUNCH_FINISHED = "shell-launch-finished"
    SHELL_WEBVIEW_CREATED = "shell-webview-created"
    SHELL_LOAD_STARTED = "shell-load-started"
    SHELL_PAGE_COMMITTED = "shell-page-committed"
    SHELL_HTML_RECEIVED = "shell-html-received"
    SHELL_HTML_PARSED = "shell-html-parsed"
    SHELL_SCRIPTS_STARTED = "shell-scripts-started"
    SHELL_FIRST_PAINT = "shell-first-paint"
    SHELL_LANGUAGE_READY = "shell-language-ready"
    SHELL_PAGE_MOUNTED = "shell-page-mounted"
    SHELL_START_SCREEN_READY = "shell-start-screen-ready"
    SHELL_CHAT_LIST_SHOWN = "shell-chat-list-shown"
    SHELL_CHAT_VISIBLE = "shell-chat-visible"
    SHELL_SESSION_CONFIRMED = "shell-session-confirmed"
    SHELL_SOCKET_OPENED = "shell-socket-opened"
    SHELL_SYNC_COMPLETE = "shell-sync-complete"
    SHELL_RESUME_PAINTED = "shell-resume-painted"
    SHELL_RESUME_SOCKET_OPENED = "shell-resume-socket-opened"


class Timing(BaseModel):
    model_config = ConfigDict(extra="forbid")

    step: Step
    elapsed_ms: int = Field(strict=True, ge=0, le=120_000)


class StackFrame(BaseModel):
    model_config = ConfigDict(extra="forbid")

    binary_uuid: UUID
    offset: int = Field(strict=True, ge=0, le=2**40)
    depth: int = Field(strict=True, ge=0, le=63)


class Hang(BaseModel):
    model_config = ConfigDict(extra="forbid")

    duration_ms: int = Field(strict=True, ge=0, le=120_000)
    frames: list[StackFrame] = Field(max_length=64)


class LaunchBucket(BaseModel):
    model_config = ConfigDict(extra="forbid")

    class Kind(StrEnum):
        FIRST_DRAW = "first-draw"
        RESUME = "resume"

    kind: Kind
    start_ms: int = Field(strict=True, ge=0, le=120_000)
    end_ms: int = Field(strict=True, ge=0, le=120_000)
    count: int = Field(strict=True, gt=0, le=1_000_000)


class Timeline(BaseModel):
    model_config = ConfigDict(extra="forbid")

    timings: list[Timing] = Field(default_factory=list, max_length=len(Step))
    hangs: list[Hang] = Field(default_factory=list, max_length=4)
    launch_metrics: list[LaunchBucket] = Field(default_factory=list, max_length=32)

    @model_validator(mode="after")
    def unique_steps(self) -> "Timeline":
        if not (self.timings or self.hangs or self.launch_metrics):
            raise ValueError("Empty performance sample")
        if len({timing.step for timing in self.timings}) != len(self.timings):
            raise ValueError("Repeated timing step")
        return self


async def require_consent(cache: CacheService, user: User):
    if os.getenv("SERVER_ENVIRONMENT") != "development":
        raise HTTPException(status_code=404)
    redis = await cache.client
    async with redis.pipeline(transaction=True) as pipe:
        owner, remaining = await pipe.get(CONSENT_KEY).ttl(CONSENT_KEY).execute()
    if isinstance(owner, bytes):
        owner = owner.decode("utf-8")
    if owner != str(user.id) or not 0 < remaining <= RETENTION_SECONDS:
        raise HTTPException(status_code=403)
    return redis, remaining


@router.get("")
@limiter.limit("12/minute")
async def read_lease(
    request: Request,
    user: User = Depends(get_current_user),
    cache: CacheService = Depends(get_cache_service),
) -> dict[str, int]:
    _, remaining = await require_consent(cache, user)
    return {"remaining_seconds": remaining}


@router.post("", status_code=204)
@limiter.limit("6/minute")
async def store_timeline(
    request: Request,
    timeline: Timeline,
    user: User = Depends(get_current_user),
    cache: CacheService = Depends(get_cache_service),
) -> Response:
    redis, _ = await require_consent(cache, user)
    # Check consent and write atomically, including if the grant was revoked
    # while the request was in flight. Use a random storage key without identity.
    accepted = await redis.eval(
        "local ttl = redis.call('TTL', KEYS[1]); "
        "if ttl <= 0 or ttl > tonumber(ARGV[3]) or redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end; "
        "redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[3]); return 1",
        2,
        CONSENT_KEY,
        SAMPLE_PREFIX + uuid4().hex,
        str(user.id),
        timeline.model_dump_json(exclude_unset=True),
        RETENTION_SECONDS,
    )
    if not accepted:
        raise HTTPException(status_code=403)
    return Response(status_code=204)
