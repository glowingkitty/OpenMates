"""Run one optional persistent Project listener in an existing AI worker."""

from __future__ import annotations

import asyncio
from contextvars import Context
import logging
import os
import time
from threading import Thread
from uuid import UUID, uuid4

from backend.apps.ai.processing.project_sandbox_gate import sandbox_applies_to_project
from backend.apps.ai.tasks.loop_stall_watch import watch_loop_stalls
from backend.apps.ai.tasks.warm_project_execution import execute_warm_project_turn
from backend.apps.ai.tasks.warm_project_prime import prime_warm_project_turn
from backend.apps.ai.tasks.warm_project_turn import _personal_focus_identity, warm_project_transport_enabled
from backend.core.api.app.services.cache import CacheService
from backend.core.api.app.services.directus import DirectusService
from backend.core.api.app.services.project_sandbox_service import ProjectSandboxService
from backend.core.api.app.services.focus_read_memo import focus_read_key
from backend.core.api.app.services.project_warm_rights_epoch import WarmProjectRights, read_rights_epoch
from backend.core.api.app.services.project_warm_session_directory import (
    WARM_PROJECT_MAX_PER_WORKER,
    WarmChatScope,
    WarmProjectScope,
    WarmProjectSessionDirectory,
    WarmTurnScope,
    WarmWorkerAddress,
)
from backend.core.api.app.services.project_warm_state import WarmSessionSeed
from backend.core.api.app.services.project_warm_turn_dispatch import WarmProjectTurnDispatch
from backend.core.api.app.services.project_warm_turn_envelope import WarmProjectTurnEnvelope
from backend.core.api.app.services.project_warm_worker import WarmProjectWorker
from backend.core.api.app.services.project_write_authorization_service import ProjectWriteAuthorizationService
from backend.core.api.app.utils.encryption import EncryptionService
from backend.core.api.app.utils.secrets_manager import SecretsManager
from backend.shared.providers.e2b_project_sandbox import ProjectDaemonConnections

logger = logging.getLogger(__name__)


class WarmProjectRuntime:
    """Own transports in a loop that survives individual broker tasks."""

    def __init__(self, address: WarmWorkerAddress) -> None:
        self.address = address
        self._loop: asyncio.AbstractEventLoop | None = None
        self._stop: asyncio.Event | None = None
        self._worker: WarmProjectWorker | None = None
        self._cache: CacheService | None = None
        self._directus: DirectusService | None = None
        self._sandbox: ProjectSandboxService | None = None
        self._background: set[asyncio.Task[None]] = set()
        self._offering: set[str] = set()
        self._thread = Thread(target=self._run, name="warm-project-listener", daemon=True)

    def start(self) -> None:
        """Start the worker-local listener without delaying broker process startup."""
        self._thread.start()

    def stop(self) -> None:
        """Stop the inbox and close loop-local handles during process shutdown."""
        loop, stop = self._loop, self._stop
        if loop is not None and stop is not None:
            try:
                loop.call_soon_threadsafe(stop.set)
            except RuntimeError:
                return
            self._thread.join(timeout=2)

    def offer(self, scope: WarmTurnScope, seed: WarmSessionSeed | None = None, *,
              warm_up: bool = False, keep: bool = True) -> None:
        """Try to retain the scope's sandbox in a warm session, without blocking the caller.

        After an ordinary Project turn the seed carries that turn's prompt and
        request. ``warm_up`` (focus activation, a Project chat opened, or a turn
        that left no keyed sandbox) also starts or restores the sandbox and asks
        the user's device for the Project key, exactly as a first file operation
        would, so the first edit finds the session ready. ``keep=False`` only
        prepares that sandbox: a turn still running in the chat retains the
        session itself when it ends and then attaches at once.
        """
        loop = self._loop
        if loop is None:
            return
        try:
            if isinstance(scope, WarmChatScope):
                loop.call_soon_threadsafe(self._start_offer, scope, seed, warm_up, keep, context=Context())
            else:
                loop.call_soon_threadsafe(self._start_offer, scope, seed, warm_up, keep)
        except RuntimeError:
            return

    def _start_offer(self, scope: WarmTurnScope, seed: WarmSessionSeed | None, warm_up: bool, keep: bool) -> None:
        # A preparation in flight never hides the retention that follows its turn.
        key = f"{scope.key}:{'keep' if keep else 'prepare'}"
        if (self._stop is None or self._stop.is_set() or key in self._offering
                or len(self._background) >= WARM_PROJECT_MAX_PER_WORKER):
            return
        task = asyncio.create_task(self._offer(scope, seed, warm_up, keep))
        self._background.add(task)
        self._offering.add(key)
        task.add_done_callback(lambda done: self._finish_offer(done, key))

    def _finish_offer(self, task: asyncio.Task[None], key: str) -> None:
        self._background.discard(task)
        self._offering.discard(key)
        if not task.cancelled() and (error := task.exception()) is not None:
            logger.info("Warm Project retention unavailable (%s)", type(error).__name__)

    async def _offer(self, scope: WarmTurnScope, seed: WarmSessionSeed | None = None,
                     warm_up: bool = False, keep: bool = True) -> None:
        if self._worker is None or self._cache is None or self._directus is None or self._sandbox is None:
            return
        if isinstance(scope, WarmChatScope):
            await self._worker.retain(scope, None)
            return
        if await self._worker.directory.locate(scope) is not None:
            # Warmed at activation or chat open before this turn's seed existed.
            if seed is not None and self._worker.adopt_seed(scope, seed):
                logger.info("[project_edit] stage=warm_session_offer warm_up=%s retained=live seeded=True", warm_up)
            return
        started = time.monotonic()
        user, chat, project = str(scope.owner_id), str(scope.chat_id), str(scope.project_id)
        # Epochs first: a revoking write bumps after it commits, so the checks
        # below can only pair with an older epoch, never a newer one.
        epoch = await read_rights_epoch(self._cache, user, project)
        authorization = ProjectWriteAuthorizationService(self._directus, self._cache)
        authorized, entry = await asyncio.gather(
            authorization.get_active_focus_with_project(user_id=user, chat_id=chat),
            self._cache.get(authorization._focus_key(user, chat)),
        )
        focus = authorized[0] if authorized else None
        if (not focus or focus.get("project_id") != project
                or focus.get("activation_id") != str(scope.activation_id)
                or any(focus.get(key) for key in ("team_id", "source_id", "specialist_focus_id", "specialist_focus_ids"))):
            return
        allowed, sources = await asyncio.gather(
            sandbox_applies_to_project(user_id=user, focus=focus, directus_service=self._directus),
            self._directus.project.list_sources(project, user, team_id=None),
        )
        if not allowed or any(source.get("status") != "revoked" for source in sources):
            return
        resources = ProjectDaemonConnections()
        retained, attached = False, None
        trace = str(scope.activation_id)
        try:
            async with resources.activate():
                attached = await self._sandbox.prepare_warm_attach(
                    user_id=user, chat_id=chat, project_id=project, trace_id=trace,
                )
                if (attached is None and warm_up
                        and await self._directus.project.has_hosted_file(project, user, team_id=None)):
                    # Same consent, device grant and checkpoint restore as a first file operation.
                    await self._sandbox.ensure_ready(
                        user_id=user, chat_id=chat, project_id=project, team_id=None, trace_id=trace,
                    )
                    attached = await self._sandbox.prepare_warm_attach(
                        user_id=user, chat_id=chat, project_id=project, trace_id=trace,
                    )
            if attached and keep:
                identity = _personal_focus_identity(focus)
                rows = (focus_read_key(user, chat, entry), authorized[1], authorized[2]) if (
                    isinstance(entry, dict) and entry.get("project_id") == project
                    and _personal_focus_identity(entry) == identity) else None
                rights = WarmProjectRights(epoch, identity, rows) if epoch is not None and identity else None
                retained = await self._worker.retain(scope, resources, rights, seed)
        finally:
            if not retained:
                await resources.aclose()
            logger.info("[project_edit] stage=warm_session_offer warm_up=%s keep=%s prepared=%s retained=%s "
                        "seeded=%s elapsed_ms=%d", warm_up, keep, bool(attached), retained,
                        seed is not None and seed.prompt is not None, int((time.monotonic() - started) * 1000))

    def _run(self) -> None:
        try:
            asyncio.run(self._serve())
        except Exception as exc:
            # This is an optional worker boundary. Broker execution continues
            # if the listener unexpectedly stops.
            logger.warning("Warm Project listener stopped (%s)", type(exc).__name__)

    async def _serve(self) -> None:
        from backend.core.api.app.tasks.celery_config import warm_worker_cache

        cache = CacheService()
        encryption = EncryptionService(cache_service=cache)
        directus = DirectusService(cache_service=cache, encryption_service=encryption)
        token = warm_worker_cache.set(cache)
        try:
            redis = await cache.client
            secrets = SecretsManager()
            sandbox = ProjectSandboxService(cache, directus, secrets_manager=secrets)
            directory = WarmProjectSessionDirectory(redis)
            dispatch = WarmProjectTurnDispatch(directory, WarmProjectTurnEnvelope(redis, encryption))

            async def run_turn(session, turn) -> bool:
                if isinstance(session.scope, WarmChatScope):
                    from backend.apps.ai.tasks.warm_chat_reply import execute_warm_chat_reply

                    return await execute_warm_chat_reply(session, turn, dispatch, cache, directus)
                return await execute_warm_project_turn(session, turn, dispatch, cache, directus)

            async def decline_turn(session, turn) -> None:
                await dispatch.decline(turn, session.scope, session.lease)

            async def prime_turn(session, prime_id) -> None:
                await prime_warm_project_turn(session, prime_id, cache, directus, encryption)

            self._cache, self._directus, self._sandbox = cache, directus, sandbox
            self._stop = asyncio.Event()
            self._worker = WarmProjectWorker(directory, self.address, run_turn, decline_turn, prime_turn)
            self._loop = asyncio.get_running_loop()
            listener = asyncio.create_task(self._worker.serve())
            stopping = asyncio.create_task(self._stop.wait())
            stall_watch = asyncio.create_task(watch_loop_stalls("warm_project"))
            try:
                finished, _ = await asyncio.wait((listener, stopping), return_when=asyncio.FIRST_COMPLETED)
                if listener in finished:
                    await listener
            finally:
                self._loop = None
                self._stop.set()
                pending = (listener, stopping, stall_watch, *self._background)
                for task in pending:
                    task.cancel()
                await asyncio.gather(*pending, return_exceptions=True)
                try:
                    await self._worker.aclose()
                finally:
                    from backend.apps.ai.processing.jev_decisions import close_turn_decision_http_client

                    await close_turn_decision_http_client()
        finally:
            self._worker = None
            self._cache = self._directus = self._sandbox = None
            warm_worker_cache.reset(token)
            try:
                await directus.close()
            finally:
                await cache.close()


_runtime: WarmProjectRuntime | None = None


def start_warm_project_runtime() -> None:
    """Enable only configured dev AI processes with a stable shared host identity."""
    global _runtime
    if not warm_project_transport_enabled() or _runtime is not None:
        return
    from backend.core.api.app.utils.config_manager import ConfigManager

    config = ConfigManager().get_backend_config().get("project_warm_sessions") or {}
    try:
        host = UUID(os.getenv("OPENMATES_DEV_WARM_PROJECT_HOST_ID") or config.get("host_id") or "")
    except ValueError:
        logger.info("Warm Project listener requires a configured dev host identity")
        return
    _runtime = WarmProjectRuntime(WarmWorkerAddress(host, uuid4()))
    _runtime.start()


def stop_warm_project_runtime() -> None:
    """Shut down this process's listener and release its retained resources."""
    global _runtime
    if _runtime is not None:
        _runtime.stop()
        _runtime = None


def retain_project_scope(scope: WarmProjectScope, seed: WarmSessionSeed | None = None) -> None:
    """Offer an eligible Project after its turn without waiting on the worker listener."""
    if _runtime is not None:
        _runtime.offer(scope, seed, warm_up=True)


def retain_chat_scope(scope: WarmChatScope) -> None:
    """Offer a successful Personal reply's chat to the existing worker listener."""
    if _runtime is not None:
        _runtime.offer(scope)


def warm_project_scope(scope: WarmProjectScope, *, keep: bool = True) -> None:
    """Prepare a focused Project's warm session ahead of its first edit (background).

    ``keep=False``: prepare only the keyed sandbox while a turn runs in the chat.
    """
    if _runtime is not None:
        _runtime.offer(scope, warm_up=True, keep=keep)
