"""Loop-local ownership of retained Project resources inside an AI worker."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Protocol
from uuid import UUID

from backend.core.api.app.services.project_warm_session_directory import (
    WARM_PROJECT_IDLE_SECONDS,
    WARM_PROJECT_MAX_PER_WORKER,
    WarmProjectLease,
    WarmProjectScope,
    WarmProjectSessionDirectory,
    WarmWorkerAddress,
)
from backend.core.api.app.services.project_warm_turn_envelope import WarmProjectTurn


logger = logging.getLogger(__name__)


class WarmProjectResources(Protocol):
    """Retained, scope-bound resources owned by one existing worker loop."""

    async def aclose(self) -> None:
        """Release retained handles and discard in-memory context."""
        ...


@dataclass(slots=True)
class WarmProjectSession:
    scope: WarmProjectScope
    lease: WarmProjectLease
    resources: WarmProjectResources
    idle_timer: asyncio.TimerHandle | None = None
    busy: bool = False


RunWarmTurn = Callable[[WarmProjectSession, WarmProjectTurn], Awaitable[bool]]
DeclineWarmTurn = Callable[[WarmProjectSession, WarmProjectTurn], Awaitable[None]]


class WarmProjectWorker:
    """Hold bounded sessions and deliver only the exact current lease's signal.

    The caller runs this object on one persistent event loop. The invocation
    callback must recheck current authority and acquire the durable claim.
    Receiving a signal does not acknowledge the turn or reserve inference.
    """

    def __init__(
        self, directory: WarmProjectSessionDirectory, address: WarmWorkerAddress,
        run_turn: RunWarmTurn, decline_turn: DeclineWarmTurn | None = None,
    ) -> None:
        self.directory = directory
        self.address = address
        self._run_turn = run_turn
        self._decline_turn = decline_turn
        self._sessions: dict[str, WarmProjectSession] = {}
        self._running: asyncio.Task[None] | None = None
        self._cleanup: set[asyncio.Task[None]] = set()
        self._closing = False
        self._retaining: set[str] = set()

    async def retain(self, scope: WarmProjectScope, resources: WarmProjectResources) -> bool:
        """Adopt resources for a verified scope. The caller owns them on failure."""
        retained = len(self._sessions) + len(self._retaining) + len(self._cleanup)
        if (self._closing or retained >= WARM_PROJECT_MAX_PER_WORKER
                or scope.key in self._sessions or scope.key in self._retaining):
            return False
        self._retaining.add(scope.key)
        lease = WarmProjectLease.create(self.address, scope)
        try:
            if not await self.directory.claim(scope, lease):
                return False
            if self._closing:
                await self.directory.release(scope, lease)
                return False
            session = WarmProjectSession(scope, lease, resources)
            self._sessions[scope.key] = session
            self._schedule_expiry(session)
            return True
        finally:
            self._retaining.remove(scope.key)

    def _schedule_expiry(self, session: WarmProjectSession) -> None:
        session.idle_timer = asyncio.get_running_loop().call_later(
            WARM_PROJECT_IDLE_SECONDS, self._start_expiry, session,
        )

    def _start_expiry(self, session: WarmProjectSession) -> None:
        task = asyncio.create_task(self._expire(session))
        self._cleanup.add(task)
        task.add_done_callback(self._finish_expiry)

    def _finish_expiry(self, task: asyncio.Task[None]) -> None:
        self._cleanup.discard(task)
        self._report_background_error(task)

    @staticmethod
    def _report_background_error(task: asyncio.Task[None]) -> None:
        if not task.cancelled() and (error := task.exception()) is not None:
            logger.error("Warm Project worker operation failed (%s)", type(error).__name__)

    async def _expire(self, session: WarmProjectSession) -> None:
        if not session.busy:
            await self._drop(session)

    async def _drop(self, session: WarmProjectSession) -> None:
        if self._sessions.get(session.scope.key) is not session:
            return
        self._sessions.pop(session.scope.key)
        if session.idle_timer is not None:
            session.idle_timer.cancel()
        try:
            await session.resources.aclose()
        finally:
            await self.directory.release(session.scope, session.lease)

    async def _execute(self, session: WarmProjectSession, turn: WarmProjectTurn) -> None:
        claimed = False
        try:
            claimed = await self._run_turn(session, turn)
            if claimed is False and self._decline_turn is not None:
                await self._decline_turn(session, turn)
        finally:
            session.busy = False
            retained = False
            try:
                retained = claimed and not self._closing and await self.directory.claim(session.scope, session.lease)
            finally:
                if retained and not self._closing:
                    self._schedule_expiry(session)
                else:
                    await self._drop(session)

    async def receive(self, signal: object) -> bool:
        """Start at most one direct turn per process, for its exact local lease."""
        if self._closing:
            return False
        try:
            if isinstance(signal, bytes):
                signal = signal.decode("ascii")
            if not isinstance(signal, str) or len(signal) > 256:
                return False
            scope_key, session_id, task_id, outbox_id, turn_id = signal.rsplit(":", 4)
            turn = WarmProjectTurn(UUID(task_id), UUID(outbox_id), UUID(turn_id))
        except (ValueError, UnicodeError):
            return False
        session = self._sessions.get(scope_key)
        if session is None or session.lease.session_id.hex != session_id:
            return False
        if session.busy or self._running is not None:
            if self._decline_turn is not None:
                await self._decline_turn(session, turn)
            return False
        if await self.directory.locate(session.scope) != session.lease:
            return False
        # An expiry or another signal can acquire state while Redis responds.
        if self._closing or self._sessions.get(scope_key) is not session:
            return False
        if self._running is not None:
            if self._decline_turn is not None:
                await self._decline_turn(session, turn)
            return False
        session.busy = True
        if session.idle_timer is not None:
            session.idle_timer.cancel()
            session.idle_timer = None
        self._running = asyncio.create_task(self._execute(session, turn))
        self._running.add_done_callback(self._finish_turn)
        return True

    def _finish_turn(self, task: asyncio.Task[None]) -> None:
        if self._running is task:
            self._running = None
        self._report_background_error(task)

    async def serve(self) -> None:
        """Listen on the private inbox for this exact worker incarnation."""
        async with self.directory.redis.pubsub() as inbox:
            await inbox.subscribe(self.address.channel)
            async for message in inbox.listen():
                if message["type"] == "message":
                    await self.receive(message["data"])

    async def wait_for_turn(self) -> None:
        """Observe completion before allowing another direct turn."""
        if (running := self._running) is not None:
            try:
                await running
            finally:
                if self._running is running:
                    self._running = None

    async def aclose(self) -> None:
        """Stop accepting work and close all retained resources on this loop."""
        self._closing = True
        try:
            await self.wait_for_turn()
        finally:
            await asyncio.gather(
                *(self._drop(session) for session in tuple(self._sessions.values())),
                *self._cleanup,
            )
