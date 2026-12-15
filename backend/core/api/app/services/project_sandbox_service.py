# backend/core/api/app/services/project_sandbox_service.py
#
# Lifecycle of the per-(user, chat, Project) E2B sandbox that runs the hosted
# Project agent. ensure_ready finds or creates the sandbox, obtains the sealed
# Project key grant from one of the user's devices, relays it to the daemon in
# memory only, and syncs the Project's ciphertext heads in. The server never
# handles the Project key: the grant is sealed to the sandbox's own key.
#
# Key safety: the grant travels device -> WebSocket handler -> Redis pub/sub
# (transient, never SET) -> this process -> POST /v1/key. It is not logged, not
# put in spans and not stored. The cache record holds ids, timestamps and the
# daemon's access tokens only.
# Plan: docs/plans/hosted-project-sandbox (contracts.md sections 1-3).

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import time
import uuid
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Optional

import httpx
from fastapi import HTTPException
from redis.exceptions import LockError

from backend.core.api.app.services.project_sandbox_checkpoint import (
    ProjectSandboxCheckpointStore, checkpoint_pointer, checkpoint_scope, current_checkpoint_versions,
)
from backend.shared.providers import e2b_project_sandbox as sandbox_provider
from backend.shared.providers.e2b_project_sandbox import (
    ProjectSandboxClient,
    ProjectSandboxConnection,
    ProjectSandboxError,
)

logger = logging.getLogger(__name__)

if TYPE_CHECKING:
    from backend.apps.ai.processing.project_folder_scope import ProjectSearchScope

SANDBOX_RECORD_PREFIX = "project_sandbox:"
KEY_REQUEST_PREFIX = "project_sandbox_key_request:"
KEY_GRANT_CHANNEL_PREFIX = "project_sandbox_key_grant:"
KEY_REQUEST_EVENT = "send_project_sandbox_key_request"
KEY_GRANT_WAIT_SECONDS = 30.0
KEY_REQUEST_TTL_SECONDS = 120
DEFAULT_MAX_LIFETIME_SECONDS = 4 * 3600
OPT_IN_MAX_LIFETIME_SECONDS = 24 * 3600
ORPHAN_GRACE_SECONDS = 300
SYNC_BATCH_SIZE = 20
HEAD_FETCH_CONCURRENCY = 5
BACKGROUND_HYDRATION_ITEM_LIMIT = 500
LEASE_RENEWAL_INTERVAL_SECONDS = 60
STARTUP_LOCK_TIMEOUT_SECONDS = 180
STARTUP_LOCK_WAIT_SECONDS = 40
CHECKPOINT_IDLE_SECONDS = 8 * 60
CHECKPOINT_REAPER_MARGIN_SECONDS = 30
SANDBOX_CREDITS_PER_SECOND = "0.05"  # code app: 3 credits per minute, billed per second
RECORD_FIELDS = (
    "sandbox_id", "job_id", "team_id", "created_at", "last_active_at", "max_lifetime_seconds",
    "sandbox_host", "bearer_token", "traffic_access_token", "lease_renewed_at",
    "checkpoint_format", "startup_pending", "active_until",
)


def log_project_edit_stage(trace_id: str | None, stage: str, started: float) -> None:
    """Emit stage timing without commands, paths, file bodies or key data."""
    if trace_id:
        logger.info("[project_edit] trace=%s executor=cloud stage=%s elapsed_ms=%.1f",
                    trace_id, stage, (time.monotonic() - started) * 1000)


class ProjectSandboxUnavailable(Exception):
    """The hosted sandbox cannot be used; ``reason`` is no_device, declined, template_missing or create_failed."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


@dataclass
class ProjectSandboxHandle:
    sandbox_id: str
    job_id: str
    client: ProjectSandboxClient
    has_deferred_files: bool = False


@dataclass(frozen=True)
class PreparedProjectSandboxAttach:
    """One recent hello from an already-keyed sandbox, scoped to this turn."""

    record_key: str
    sandbox_id: str
    job_id: str
    activity_at: float
    ready_at: float
    hydrated: bool | None
    # Set once this turn's checked warm read loaded ``loaded_path`` into this
    # same VM from the item rows with ``loaded_manifest_stamp``.
    loaded_path: str | None = None
    loaded_manifest_stamp: str | None = None


def item_manifest_stamp(rows: list[dict]) -> str:
    """Order-independent digest of the encrypted item rows a scoped load used."""
    values = sorted(json.dumps(row, sort_keys=True, separators=(",", ":")) for row in rows)
    return hashlib.sha256(json.dumps(values).encode()).hexdigest()


def sandbox_record_key(user_id: str, chat_id: str, project_id: str) -> str:
    return f"{SANDBOX_RECORD_PREFIX}{user_id}:{chat_id}:{project_id}"


def key_grant_channel(request_id: str) -> str:
    return f"{KEY_GRANT_CHANNEL_PREFIX}{request_id}"


class ProjectSandboxService:
    def __init__(self, cache_service: Any, directus_service: Any, connection_manager: Any = None, *,
                 secrets_manager: Any = None, transport: Optional[httpx.AsyncBaseTransport] = None,
                 grant_wait_seconds: float = KEY_GRANT_WAIT_SECONDS, head_loader: Any = None, s3_service: Any = None) -> None:
        self.cache = cache_service
        self.directus = directus_service
        # The AI task runs in a Celery worker without live sockets; events reach devices over
        # the user_cache_events fan-out. The manager is only used when the caller has one.
        self.connection_manager = connection_manager
        self.secrets_manager = secrets_manager
        self.transport = transport
        self.grant_wait_seconds = grant_wait_seconds
        self._head_loader = head_loader
        self._s3_service = s3_service

    # -- public API -------------------------------------------------------------------

    async def ensure_ready(self, *, user_id: str, chat_id: str, project_id: str, team_id: Optional[str],
                           max_lifetime_seconds: int = DEFAULT_MAX_LIFETIME_SECONDS,
                           target_path: str | None = None, trace_id: str | None = None,
                           active_seconds: float = 0,
                           search_scope: ProjectSearchScope | None = None,
                           prepared_attach: PreparedProjectSandboxAttach | None = None) -> ProjectSandboxHandle:
        if not 0 < max_lifetime_seconds <= OPT_IN_MAX_LIFETIME_SECONDS:
            raise ValueError("max_lifetime_seconds must be between 1 and 86400")
        record_key = sandbox_record_key(user_id, chat_id, project_id)
        record = await self._prepared_attach_record(record_key, team_id, prepared_attach)
        overlapped = record is not None
        if record is not None:
            client = self._client(record)
            hello = {"has_key": True, "hydrated": prepared_attach.hydrated}
            log_project_edit_stage(trace_id, "attach_overlapped", time.monotonic())
        if record is None:
            record, client, hello = await self._attached(user_id, chat_id, project_id, trace_id)
        near_idle = bool(record and record.get("checkpoint_format") == 1
                         and time.time() - record["last_active_at"] >= CHECKPOINT_IDLE_SECONDS - CHECKPOINT_REAPER_MARGIN_SECONDS)
        touched = False
        if not record or not hello.get("has_key") or record.get("startup_pending") or near_idle:
            overlapped = False
            lock = await self._startup_lock(record_key)
            checkpoint_fetch: asyncio.Task[str | None] | None = None
            try:
                async with lock:
                    # An earlier focus warmup or operation may have created or keyed the VM.
                    record, client, hello = await self._attached(user_id, chat_id, project_id, trace_id, retire=True)
                    if record is None or (record.get("startup_pending") and record.get("checkpoint_format") == 1):
                        checkpoint_fetch = asyncio.create_task(
                            self._fetch_checkpoint(user_id, chat_id, project_id, trace_id)
                        )
                    if record is None:
                        started = time.monotonic()
                        record, hello = await self._create(user_id, chat_id, project_id, team_id, max_lifetime_seconds)
                        log_project_edit_stage(trace_id, "cold_start", started)
                        client = self._client(record)
                    if not hello.get("has_key"):
                        await self._grant_key(user_id, chat_id, project_id, record, hello, client, trace_id)
                        hello = {"hydrated": False}
                    if record.get("startup_pending") and record.get("checkpoint_format") == 1:
                        try:
                            ciphertext = await checkpoint_fetch if checkpoint_fetch is not None else None
                            if ciphertext:
                                await self._restore_checkpoint(
                                    user_id, project_id, team_id, client, ciphertext, trace_id,
                                )
                                hello["hydrated"] = True
                        except (ProjectSandboxError, ProjectSandboxUnavailable, HTTPException) as exc:
                            logger.info("Project checkpoint could not be reconciled (%s); rebuilding", type(exc).__name__)
                            if not await self.kill(user_id=user_id, chat_id=chat_id, project_id=project_id, reason="restore_failed"):
                                raise ProjectSandboxUnavailable("termination_pending") from exc
                            started = time.monotonic()
                            record, hello = await self._create(user_id, chat_id, project_id, team_id, max_lifetime_seconds)
                            log_project_edit_stage(trace_id, "cold_start", started)
                            client = self._client(record)
                            await self._grant_key(user_id, chat_id, project_id, record, hello, client, trace_id)
                            hello = {"hydrated": False}
                    if record.get("startup_pending"):
                        record["startup_pending"] = False
                        await self._store(record_key, record)
                    if near_idle:
                        await self.touch(user_id=user_id, chat_id=chat_id, project_id=project_id,
                                         trace_id=trace_id, active_seconds=active_seconds)
                        touched = True
            except LockError as exc:
                raise ProjectSandboxUnavailable("setup_busy") from exc
            finally:
                if checkpoint_fetch is not None:
                    checkpoint_fetch.cancel()
                    await asyncio.gather(checkpoint_fetch, return_exceptions=True)
        has_deferred_files = False
        loaded_items = (await self._loaded_scope_items(prepared_attach, user_id, project_id, team_id,
                                                       target_path, trace_id)
                        if overlapped and hello.get("hydrated") is False and search_scope is None else None)
        if loaded_items is not None:
            # This turn's warm read already put the target into this VM from the
            # same item rows; the daemon still checks the edit's expected base.
            has_deferred_files = 1 < len(loaded_items) <= BACKGROUND_HYDRATION_ITEM_LIMIT
        elif hello.get("hydrated") is False:
            scope_args = {"search_scope": search_scope} if search_scope is not None else {}
            has_deferred_files = await self._sync_in(
                user_id, project_id, team_id, client, target_path, trace_id, **scope_args,
            )
        if not touched:
            await self.touch(user_id=user_id, chat_id=chat_id, project_id=project_id,
                             trace_id=trace_id, active_seconds=active_seconds)
        return ProjectSandboxHandle(record["sandbox_id"], record["job_id"], client, has_deferred_files)

    async def hydrate_remaining(self, *, user_id: str, chat_id: str, project_id: str,
                                sandbox_id: str, activation_id: str) -> None:
        """Fill a still-active scoped tree without requesting keys or creating a VM."""
        from backend.apps.ai.processing.project_sandbox_gate import sandbox_applies_to_project
        from backend.core.api.app.services.project_write_authorization_service import ProjectWriteAuthorizationService

        redis = await self.cache.client
        if redis is None:
            return
        key = sandbox_record_key(user_id, chat_id, project_id)
        lock = redis.lock(f"project_sandbox_hydrate:{key}", timeout=90, blocking=False)
        try:
            async with lock, asyncio.timeout(75):
                focus = await ProjectWriteAuthorizationService(self.directus, self.cache).get_active_focus(
                    user_id=user_id, chat_id=chat_id,
                )
                if not focus or focus.get("activation_id") != activation_id or focus.get("project_id") != project_id:
                    return
                if not await sandbox_applies_to_project(user_id=user_id, focus=focus, directus_service=self.directus):
                    return
                record, client, hello = await self._attached(user_id, chat_id, project_id, activation_id)
                if (record and record["sandbox_id"] == sandbox_id and record.get("team_id") == focus.get("team_id")
                        and hello.get("has_key") is True and hello.get("hydrated") is False):
                    await self._sync_in(user_id, project_id, focus.get("team_id"), client,
                                        None, activation_id, item_limit=BACKGROUND_HYDRATION_ITEM_LIMIT)
        except (LockError, TimeoutError, ProjectSandboxError, ProjectSandboxUnavailable, HTTPException) as exc:
            logger.info("Project background hydration ended early (%s)", type(exc).__name__)

    async def _prepared_attach_record(
        self, record_key: str, team_id: str | None, prepared: PreparedProjectSandboxAttach | None,
    ) -> dict | None:
        if prepared is None or prepared.record_key != record_key or time.monotonic() - prepared.ready_at > 8:
            return None
        record = _clean_record(await self.cache.get(record_key))
        if (not record or record.get("team_id") != team_id or record.get("startup_pending")
                or record["sandbox_id"] != prepared.sandbox_id or record["job_id"] != prepared.job_id
                or record["last_active_at"] != prepared.activity_at
                or time.time() - record["created_at"] >= record["max_lifetime_seconds"]):
            return None
        return record

    async def warm_only_client(
        self, *, user_id: str, chat_id: str, project_id: str, prepared: PreparedProjectSandboxAttach,
    ) -> ProjectSandboxClient | None:
        """Reuse only an unchanged, already-keyed Personal sandbox ahead of the normal operation."""
        key = sandbox_record_key(user_id, chat_id, project_id)
        record = await self._prepared_attach_record(key, None, prepared)
        if not record or (record.get("checkpoint_format") == 1
                          and time.time() - record["last_active_at"] >= CHECKPOINT_IDLE_SECONDS - CHECKPOINT_REAPER_MARGIN_SECONDS):
            return None
        return self._client(record)

    async def prepare_warm_attach(
        self, *, user_id: str, chat_id: str, project_id: str, trace_id: str | None = None,
    ) -> PreparedProjectSandboxAttach | None:
        """Overlap hello with routing. Leave grants, file access and leases to ensure_ready."""
        record, _, hello = await self._attached(user_id, chat_id, project_id, trace_id)
        if not record or record.get("team_id") or record.get("startup_pending") or hello.get("has_key") is not True:
            return None
        return PreparedProjectSandboxAttach(
            sandbox_record_key(user_id, chat_id, project_id), record["sandbox_id"], record["job_id"],
            record["last_active_at"], time.monotonic(), hello.get("hydrated"),
        )

    async def prewarm(self, *, user_id: str, chat_id: str, project_id: str, team_id: str | None,
                      trace_id: str | None = None) -> None:
        """Reserve a clean VM without asking a device for its key or loading file bodies."""
        if not os.getenv(sandbox_provider.PROJECT_SANDBOX_TEMPLATE_ENV, "").strip():
            return
        record_key = sandbox_record_key(user_id, chat_id, project_id)
        lock = await self._startup_lock(record_key)
        try:
            async with lock:
                if _clean_record(await self.cache.get(record_key)):
                    return
                started = time.monotonic()
                await self._create(user_id, chat_id, project_id, team_id, DEFAULT_MAX_LIFETIME_SECONDS)
                log_project_edit_stage(trace_id, "prewarm", started)
        except LockError as exc:
            raise ProjectSandboxUnavailable("setup_busy") from exc

    async def _startup_lock(self, record_key: str):
        redis = await self.cache.client
        if redis is None:
            raise ProjectSandboxUnavailable("no_device")
        return redis.lock(
            f"project_sandbox_setup:{record_key}", timeout=STARTUP_LOCK_TIMEOUT_SECONDS,
            blocking_timeout=STARTUP_LOCK_WAIT_SECONDS,
        )

    async def _attached(self, user_id, chat_id, project_id, trace_id, *, retire: bool = False):
        """Read a live sandbox independently of the provider's idempotent connect call."""
        record = _clean_record(await self.cache.get(sandbox_record_key(user_id, chat_id, project_id)))
        if not record:
            return None, None, {}
        reason = "max_lifetime"
        if time.time() - record["created_at"] < record["max_lifetime_seconds"]:
            client = self._client(record)
            try:
                started = time.monotonic()
                hello = await client.call("/v1/hello", timeout=10.0)
                log_project_edit_stage(trace_id, "attach", started)
            except ProjectSandboxError:
                reason = "unreachable"
            else:
                return record, client, hello
        if retire and not await self.kill(user_id=user_id, chat_id=chat_id, project_id=project_id, reason=reason):
            raise ProjectSandboxUnavailable("termination_pending")
        return None, None, {}

    async def touch(self, *, user_id: str, chat_id: str, project_id: str, trace_id: str | None = None,
                    active_seconds: float = 0) -> None:
        record_key = sandbox_record_key(user_id, chat_id, project_id)
        record = _clean_record(await self.cache.get(record_key))
        if not record:
            return
        now = time.time()
        renewed_at = record.get("lease_renewed_at") or record["created_at"]
        if now - renewed_at >= LEASE_RENEWAL_INTERVAL_SECONDS:
            started = time.monotonic()
            try:
                await sandbox_provider.extend_idle(
                    record["sandbox_id"], secrets_manager=self.secrets_manager,
                )
            except ProjectSandboxError:
                logger.warning("Project sandbox %s could not renew its idle timeout", record["sandbox_id"])
            else:
                record["lease_renewed_at"] = time.time()
            log_project_edit_stage(trace_id, "lease_renewal", started)
        record["last_active_at"] = now
        if active_seconds > 0:
            record["active_until"] = max(record.get("active_until") or 0, now + active_seconds)
        await self._store(record_key, record)

    async def kill(self, *, user_id: str, chat_id: str, project_id: str, reason: str) -> bool:
        record_key = sandbox_record_key(user_id, chat_id, project_id)
        record = _clean_record(await self.cache.get(record_key))
        if not record:
            return True
        if not await self.kill_record(user_id, record, reason):
            return False
        await self.cache.delete(record_key)
        return True

    async def kill_record(self, user_id: str, record: dict, reason: str) -> bool:
        """Kill the sandbox of ``record`` and bill its lifetime per second."""
        try:
            await sandbox_provider.kill_project_sandbox(record["sandbox_id"], secrets_manager=self.secrets_manager)
        except ProjectSandboxError as exc:
            logger.error("Project sandbox %s kill failed: %s", record["sandbox_id"], exc.code)
            return False
        logger.info("Project sandbox %s killed (%s)", record["sandbox_id"], reason)
        await self._bill(user_id, record)
        return True

    # -- creation, key relay, sync ----------------------------------------------------

    async def _create(self, user_id, chat_id, project_id, team_id, max_lifetime_seconds):
        job_id = str(uuid.uuid4())
        try:
            connection, hello = await sandbox_provider.create_project_sandbox(
                project_id=project_id, job_id=job_id, chat_id=chat_id, team_id=team_id,
                secrets_manager=self.secrets_manager,
                transport=self.transport)
        except ProjectSandboxError as exc:
            reason = "template_missing" if exc.code == "template_missing" else "create_failed"
            raise ProjectSandboxUnavailable(reason) from exc
        now = time.time()
        record = {
            "sandbox_id": connection.sandbox_id, "job_id": job_id, "team_id": team_id, "created_at": now,
            "last_active_at": now, "lease_renewed_at": now, "max_lifetime_seconds": max_lifetime_seconds,
            "sandbox_host": connection.sandbox_host, "bearer_token": connection.bearer_token,
            "traffic_access_token": connection.traffic_access_token,
            "checkpoint_format": hello.get("checkpoint_format"),
            "startup_pending": True,
        }
        await self._store(sandbox_record_key(user_id, chat_id, project_id), record)
        return record, hello

    def _client(self, record: dict) -> ProjectSandboxClient:
        return sandbox_provider.client_for(ProjectSandboxConnection(
            record["sandbox_id"], record["sandbox_host"], record["traffic_access_token"],
            record["bearer_token"]), self.transport)

    async def _store(self, key: str, record: dict) -> None:
        ttl = int(record["max_lifetime_seconds"] + 600)
        await self.cache.set(key, {name: record.get(name) for name in RECORD_FIELDS}, ttl=ttl)

    async def _grant_key(self, user_id, chat_id, project_id, record, hello, client, trace_id):
        started = time.monotonic()
        try:
            await self._request_and_relay_key(user_id, chat_id, project_id, record, hello, client)
        except (ProjectSandboxUnavailable, ProjectSandboxError, HTTPException):
            await self.kill(user_id=user_id, chat_id=chat_id, project_id=project_id, reason="setup_failed")
            raise
        log_project_edit_stage(trace_id, "grant", started)

    async def _request_and_relay_key(self, user_id, chat_id, project_id, record, hello, client) -> None:
        request_id = str(uuid.uuid4())
        expires_at = int(record["created_at"] + record["max_lifetime_seconds"])
        redis = await self.cache.client
        if not redis:
            raise ProjectSandboxUnavailable("no_device")
        request = {
            "request_id": request_id, "job_id": record["job_id"], "sandbox_id": record["sandbox_id"],
            "project_id": project_id, "chat_id": chat_id,
            "sandbox_public_key": hello["sandbox_public_key"], "expires_at": expires_at}
        # Hybrid X-Wing grant key (post-quantum D7); an older sandbox has none and
        # the device then seals a classical v1 grant.
        if isinstance(hello.get("sandbox_pq_public_key"), str):
            request["sandbox_pq_public_key"] = hello["sandbox_pq_public_key"]
        await self.cache.set(KEY_REQUEST_PREFIX + request_id, {
            "user_id": user_id, "job_id": record["job_id"], "sandbox_id": record["sandbox_id"],
            "chat_id": chat_id, "project_id": project_id}, ttl=KEY_REQUEST_TTL_SECONDS)
        pubsub = redis.pubsub()
        await pubsub.subscribe(key_grant_channel(request_id))  # before asking, so no answer is missed
        try:
            await redis.publish(f"user_cache_events:{user_id}", json.dumps({
                "event_type": KEY_REQUEST_EVENT,
                "payload": request,
            }))
            answer = await self._wait_for_answer(pubsub)
        finally:
            await pubsub.unsubscribe(key_grant_channel(request_id))
            await pubsub.aclose()
            await self.cache.delete(KEY_REQUEST_PREFIX + request_id)
        if answer is None:
            raise ProjectSandboxUnavailable("no_device")
        if answer.get("kind") != "grant":
            raise ProjectSandboxUnavailable("declined")
        try:
            await client.call("/v1/key", {"sealed_grant": answer["sealed_grant"]})
        finally:
            answer.clear()

    async def _wait_for_answer(self, pubsub) -> Optional[dict]:
        deadline = time.monotonic() + self.grant_wait_seconds
        while time.monotonic() < deadline:
            message = await pubsub.get_message(ignore_subscribe_messages=True, timeout=0.5)
            if not message:
                continue
            data = message["data"]
            try:
                parsed = json.loads(data.decode("utf-8") if isinstance(data, bytes) else data)
            except (ValueError, UnicodeDecodeError):
                continue
            if isinstance(parsed, dict) and parsed.get("kind") in ("grant", "decline"):
                if parsed["kind"] == "decline" and parsed.get("reason") in ("no_key", "invalid"):
                    # This device lacks the key or the chat's Project focus;
                    # another device of the user may still answer.
                    continue
                return parsed
        return None

    async def _checkpoint_store(self) -> ProjectSandboxCheckpointStore | None:
        if self._s3_service is None:
            if self.secrets_manager is None:
                return None
            from backend.core.api.app.services.s3 import S3UploadService

            storage = S3UploadService(self.secrets_manager, directus_service=self.directus)
            await storage.initialize(configure_buckets=False)
            self._s3_service = storage
        return ProjectSandboxCheckpointStore(self._s3_service, self.cache)

    async def _fetch_checkpoint(self, user_id: str, chat_id: str, project_id: str, trace_id: str | None) -> str | None:
        started = time.monotonic()
        scope = checkpoint_scope(user_id, chat_id, project_id)
        try:
            if await checkpoint_pointer(self.cache, scope) is None:
                return None
            store = await self._checkpoint_store()
            return await store.get(scope) if store else None
        except HTTPException as exc:
            logger.info("Project checkpoint storage unavailable (status %s)", exc.status_code)
            return None
        finally:
            log_project_edit_stage(trace_id, "checkpoint_storage", started)

    async def _restore_checkpoint(self, user_id: str, project_id: str, team_id: str | None,
                                  client: ProjectSandboxClient, ciphertext: str, trace_id: str | None) -> None:
        started = time.monotonic()
        _, items = await asyncio.gather(
            client.call("/v1/restore", {"ciphertext": ciphertext}, timeout=120.0),
            self.directus.project.list_items(project_id, user_id, team_id=team_id),
        )
        log_project_edit_stage(trace_id, "restore_decrypt", started)

        changed_started = time.monotonic()
        plan = await client.call("/v1/restore-manifest", {"items": items})
        embed_ids = list(dict.fromkeys(plan.get("embed_ids") or []))
        loaded = plan.get("loaded_versions") or {}
        versions = await current_checkpoint_versions(self.directus, items, embed_ids)
        changed = [embed_id for embed_id, version in versions.items() if loaded.get(embed_id) != version]
        eager_media = await self._sync_heads(user_id, project_id, team_id, client, changed, strict=True, keep_loaded=False)
        await client.call("/v1/restore-heads", {"versions": versions})
        await self._load_eager_media(user_id, project_id, team_id, client, eager_media)
        await client.call("/v1/baseline", {}, timeout=120.0)
        log_project_edit_stage(trace_id, "restore_reconcile", changed_started)
        log_project_edit_stage(trace_id, "restore", started)

    async def checkpoint_idle(self, *, user_id: str, chat_id: str, project_id: str, now: float) -> bool:
        """Save ciphertext and delete an idle capable VM under its startup lock."""
        key = sandbox_record_key(user_id, chat_id, project_id)
        lock = await self._startup_lock(key)
        try:
            async with lock:
                record = _clean_record(await self.cache.get(key))
                if (not record or record.get("checkpoint_format") != 1
                        or now - record["last_active_at"] < CHECKPOINT_IDLE_SECONDS
                        or (record.get("active_until") or 0) > now):
                    return False
                client = self._client(record)
                hello = await client.call("/v1/hello", timeout=10.0)
                if hello.get("has_key"):
                    store = await self._checkpoint_store()
                    if store is None:
                        return False
                    saved = await client.call("/v1/checkpoint", {}, timeout=120.0)
                    await store.put(checkpoint_scope(user_id, chat_id, project_id), saved.get("ciphertext"))
                return await self.kill(user_id=user_id, chat_id=chat_id, project_id=project_id, reason="idle")
        except (LockError, ProjectSandboxError, HTTPException) as exc:
            logger.info("Project sandbox idle checkpoint deferred (%s)", type(exc).__name__)
            return False

    async def _loaded_scope_items(
        self, prepared: PreparedProjectSandboxAttach | None, user_id: str, project_id: str,
        team_id: str | None, target_path: str | None, trace_id: str | None,
    ) -> list[dict] | None:
        """Item rows, when they still match the scoped load this turn's warm read made."""
        if prepared is None or prepared.loaded_path is None or prepared.loaded_path != target_path:
            return None
        started = time.monotonic()
        items = await self.directus.project.list_items(project_id, user_id, team_id=team_id)
        if item_manifest_stamp(items) != prepared.loaded_manifest_stamp:
            return None
        log_project_edit_stage(trace_id, "manifest_reused", started)
        return items

    async def _sync_in(self, user_id: str, project_id: str, team_id: str | None, client: ProjectSandboxClient,
                       target_path: str | None, trace_id: str | None, *, item_limit: int | None = None,
                       search_scope: ProjectSearchScope | None = None) -> bool:
        started = time.monotonic()
        items = await self.directus.project.list_items(project_id, user_id, team_id=team_id)
        if item_limit is not None and len(items) > item_limit:
            return False
        # Only the sandbox can match the requested path and policy dependencies against
        # encrypted item rows. The reply returns opaque embed ids, never the tree.
        request = {"items": items}
        if target_path is not None:
            request["target_path"] = target_path
        if search_scope is not None and len(items) > BACKGROUND_HYDRATION_ITEM_LIMIT and target_path is None:
            request["plan_large_search"] = True
        plan = await client.call("/v1/file-ids", request)
        file_ids = list(dict.fromkeys(plan.get("embed_ids") or []))
        scoped = plan.get("scoped") is True
        log_project_edit_stage(trace_id, "manifest", started)
        if search_scope is not None and isinstance(plan.get("search_policy_ids"), list):
            folder_ids = await self._choose_large_search_ids(
                user_id, project_id, team_id, client, plan, search_scope, trace_id,
            )
            if folder_ids is not None:
                started = time.monotonic()
                eager_media = await self._sync_heads(user_id, project_id, team_id, client, folder_ids,
                                                    strict=True, keep_loaded=True)
                await self._load_eager_media(user_id, project_id, team_id, client, eager_media)
                log_project_edit_stage(trace_id, "fetch", started)
                return False
        started = time.monotonic()
        eager_media = await self._sync_heads(user_id, project_id, team_id, client, file_ids,
                                            strict=scoped, keep_loaded="scoped" in plan)
        await self._load_eager_media(user_id, project_id, team_id, client, eager_media)
        log_project_edit_stage(trace_id, "fetch", started)
        if not scoped:
            await client.call("/v1/baseline", {}, timeout=120.0)
        return scoped and 1 < len(items) <= BACKGROUND_HYDRATION_ITEM_LIMIT

    async def _choose_large_search_ids(
        self, user_id: str, project_id: str, team_id: str | None, client: ProjectSandboxClient,
        plan: dict, search_scope: ProjectSearchScope, trace_id: str | None,
    ) -> list[str] | None:
        from backend.apps.ai.processing.project_folder_scope import choose_search_folder

        manifest_ids = plan.get("search_manifest_ids")
        if not isinstance(manifest_ids, list) or len(manifest_ids) <= BACKGROUND_HYDRATION_ITEM_LIMIT:
            return None
        policy_ids = list(dict.fromkeys(plan["search_policy_ids"]))
        await self._sync_heads(user_id, project_id, team_id, client, policy_ids, strict=True, keep_loaded=False)
        options = await client.call("/v1/search-scope", {"embed_ids": manifest_ids})
        labels = options.get("folders")
        if not isinstance(labels, list) or any(not isinstance(label, str) for label in labels):
            return None
        folder = await choose_search_folder(
            query=search_scope.query, folder_labels=labels, model_id=search_scope.model_id,
            secrets_manager=self.secrets_manager, trace_id=trace_id,
        )
        if folder is None:
            return None
        selected = await client.call("/v1/search-scope", {"embed_ids": manifest_ids, "folder": folder})
        search_scope.folder = folder
        return list(dict.fromkeys(selected.get("embed_ids") or []))

    async def _sync_heads(self, user_id, project_id, team_id, client, file_ids, *, strict, keep_loaded):
        build_project_embed_head = self._head_loader
        if build_project_embed_head is None:
            from backend.core.api.app.routes.embeds_api import build_project_embed_head
        fetch_slots = asyncio.Semaphore(HEAD_FETCH_CONCURRENCY)

        async def fetch(embed_id: str) -> dict | None:
            async with fetch_slots:
                try:
                    return await build_project_embed_head(
                        directus_service=self.directus, user_id=user_id, project_id=project_id,
                        embed_id=embed_id, team_id=team_id)
                except HTTPException as exc:
                    logger.info("Sandbox sync-in skipped one file head (status %s)", exc.status_code)
                    if strict:
                        # Applying a scoped edit without all its policy dependencies
                        # would turn an unreadable permissions file into an absent one.
                        raise ProjectSandboxUnavailable("target_hydration_failed") from exc
                    return None

        eager_media = set()
        for start in range(0, len(file_ids), SYNC_BATCH_SIZE):
            loaded = await asyncio.gather(*(fetch(embed_id) for embed_id in file_ids[start:start + SYNC_BATCH_SIZE]))
            heads = [head for head in loaded if head is not None]
            if not heads:
                continue
            answer = await client.call("/v1/sync-in", {"heads": heads, "keep_loaded": keep_loaded},
                                       timeout=120.0)
            if strict and answer.get("failed"):
                raise ProjectSandboxUnavailable("target_hydration_failed")
            if answer.get("failed"):
                logger.info("Sandbox sync-in: %d heads could not be materialized", len(answer["failed"]))
            eager_media.update(row["embed_id"] for row in (answer.get("eager_media") or [])
                               if isinstance(row, dict) and row.get("embed_id") in file_ids)
        return eager_media

    async def _load_eager_media(self, user_id, project_id, team_id, client, embed_ids):
        if not embed_ids:
            return
        from backend.apps.ai.processing.project_media_loading import load_project_media
        try:
            store = await self._checkpoint_store()
        except HTTPException as exc:
            logger.info("Project eager media storage unavailable (status %s)", exc.status_code)
            return
        if store is None:
            return
        for embed_id in sorted(embed_ids):
            try:
                await load_project_media(
                    client=client, requested_embed_id=embed_id, user_id=user_id, project_id=project_id,
                    team_id=team_id, directus=self.directus, secrets_manager=self.secrets_manager,
                    head_loader=self._head_loader, storage=store.storage,
                )
            except (ProjectSandboxError, HTTPException) as exc:
                code = exc.code if isinstance(exc, ProjectSandboxError) else exc.status_code
                logger.info("Project eager media remained unavailable (code %s)", code)

    async def _bill(self, user_id: str, record: dict) -> None:
        from backend.shared.python_utils.metered_author_billing import code_execution_credits, post_skill_charge

        seconds = max(0.0, min(time.time(), record["created_at"] + record["max_lifetime_seconds"] + 900)
                      - record["created_at"])
        credits = code_execution_credits(seconds, SANDBOX_CREDITS_PER_SECOND)
        if credits <= 0:
            return
        payload = {
            "user_id": user_id, "user_id_hash": hashlib.sha256(user_id.encode("utf-8")).hexdigest(),
            "credits": credits, "skill_id": "project_sandbox", "app_id": "code",
            "api_key_hash": None, "device_hash": None,
            "usage_details": {"sandbox_id": record["sandbox_id"], "duration_seconds": round(seconds, 3),
                              "credits_per_second": SANDBOX_CREDITS_PER_SECOND},
        }
        try:
            await post_skill_charge(payload, team_id=record.get("team_id"),
                                    event_id=f"project-sandbox:{record['sandbox_id']}")
        except httpx.HTTPError as exc:
            logger.error("Project sandbox %s billing failed: %s", record["sandbox_id"], type(exc).__name__)


async def prewarm_admitted_project_edit(
    *, user_id: str, chat_id: str, content: str, cache_service: Any, directus_service: Any,
    secrets_manager: Any = None,
) -> None:
    """Start a clean sandbox for a bounded saved edit without requesting its key."""
    if not os.getenv(sandbox_provider.PROJECT_SANDBOX_TEMPLATE_ENV, "").strip():
        return
    from backend.apps.ai.processing.project_edit_prefetch import closed_project_edit_path, named_edit_path
    from backend.core.api.app.services.project_write_authorization_service import ProjectWriteAuthorizationService

    if not named_edit_path(content):
        return
    focus = await ProjectWriteAuthorizationService(directus_service, cache_service).get_active_focus(
        user_id=user_id, chat_id=chat_id,
    )
    if (not focus or focus.get("team_id") or not closed_project_edit_path(content, focus)
            or _clean_record(await cache_service.get(sandbox_record_key(user_id, chat_id, focus["project_id"])))):
        return
    await prewarm_focused_project(
        user_id=user_id, chat_id=chat_id, focus=focus, cache_service=cache_service,
        directus_service=directus_service, secrets_manager=secrets_manager,
    )


async def prewarm_focused_project(*, user_id: str, chat_id: str, focus: dict,
                                  cache_service: Any, directus_service: Any,
                                  secrets_manager: Any = None) -> None:
    """Prewarm only a still-active hosted Project whose user enabled sandbox processing."""
    if not os.getenv(sandbox_provider.PROJECT_SANDBOX_TEMPLATE_ENV, "").strip():
        return
    from backend.apps.ai.processing.project_sandbox_gate import sandbox_applies_to_project
    from backend.core.api.app.services.project_write_authorization_service import ProjectWriteAuthorizationService

    project_id, team_id = focus["project_id"], focus.get("team_id")
    try:
        scope = await ProjectWriteAuthorizationService(directus_service, cache_service).get_active_focus(
            user_id=user_id, chat_id=chat_id,
        )
        activation_id = focus.get("activation_id")
        if not activation_id or not scope or scope.get("activation_id") != activation_id:
            return
        if not await sandbox_applies_to_project(user_id=user_id, focus=scope, directus_service=directus_service):
            return
        sources = await directus_service.project.list_sources(project_id, user_id, team_id=team_id)
        if any(source.get("status") != "revoked" for source in sources):
            return
        if not await directus_service.project.has_hosted_file(project_id, user_id, team_id=team_id):
            return
        await ProjectSandboxService(cache_service, directus_service, secrets_manager=secrets_manager).prewarm(
            user_id=user_id, chat_id=chat_id, project_id=project_id, team_id=team_id,
            trace_id=str(focus["activation_id"]),
        )
    except (ProjectSandboxUnavailable, ProjectSandboxError, HTTPException) as exc:
        logger.info("Project sandbox warmup ended early (%s)", type(exc).__name__)


def _clean_record(value: Any) -> Optional[dict]:
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            return None
    if not isinstance(value, dict) or not value.get("sandbox_id"):
        return None
    return {name: value.get(name) for name in RECORD_FIELDS}


async def reap_project_sandboxes(cache_service: Any, *, secrets_manager: Any = None,
                                 s3_service: Any = None, now: Optional[float] = None) -> dict:
    """Checkpoint idle compatible sandboxes and bound every sandbox lifetime."""
    now = now if now is not None else time.time()
    running = await sandbox_provider.list_project_sandbox_ids(secrets_manager=secrets_manager)
    redis = await cache_service.client
    service = ProjectSandboxService(cache_service, None, secrets_manager=secrets_manager, s3_service=s3_service)
    known: set[str] = set()
    killed = orphaned = dropped = idle = 0
    async for raw_key in redis.scan_iter(match=f"{SANDBOX_RECORD_PREFIX}*"):
        key = raw_key.decode("utf-8") if isinstance(raw_key, bytes) else raw_key
        record = _clean_record(await cache_service.get(key))
        if not record:
            continue
        known.add(record["sandbox_id"])
        user_id, chat_id, project_id = key[len(SANDBOX_RECORD_PREFIX):].split(":", 2)
        if record["sandbox_id"] not in running:
            await cache_service.delete(key)
            dropped += 1
        elif now - record["created_at"] >= record["max_lifetime_seconds"]:
            lock = await service._startup_lock(key)
            try:
                async with lock:
                    latest = _clean_record(await cache_service.get(key))
                    if latest and now - latest["created_at"] >= latest["max_lifetime_seconds"]:
                        if await service.kill(user_id=user_id, chat_id=chat_id, project_id=project_id,
                                              reason="reaper_max_lifetime"):
                            killed += 1
            except LockError:
                logger.info("Expired Project sandbox cleanup deferred during startup")
        elif (record.get("checkpoint_format") == 1
              and now - record["last_active_at"] >= CHECKPOINT_IDLE_SECONDS
              and (record.get("active_until") or 0) <= now):
            if await service.checkpoint_idle(user_id=user_id, chat_id=chat_id, project_id=project_id, now=now):
                idle += 1
    for sandbox_id, started_at in running.items():
        if sandbox_id in known or now - started_at < ORPHAN_GRACE_SECONDS:
            continue  # a sandbox being created has no record yet
        await sandbox_provider.kill_project_sandbox(sandbox_id, secrets_manager=secrets_manager)
        orphaned += 1
    return {"killed_expired": killed, "killed_idle": idle, "killed_orphaned": orphaned, "dropped_records": dropped}

