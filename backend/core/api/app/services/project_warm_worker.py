"""Loop-local ownership of retained Project resources inside an AI worker."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any, Protocol
from uuid import UUID

from backend.shared.python_utils import turn_timeline
from backend.core.api.app.services.project_warm_session_directory import (
    WARM_CHAT_IDLE_SECONDS,
    WARM_PROJECT_IDLE_SECONDS,
    WARM_PROJECT_MAX_PER_WORKER,
    WarmChatScope,
    WarmProjectLease,
    WarmProjectScope,
    WarmProjectSessionDirectory,
    WarmTurnScope,
    WarmWorkerAddress,
)
from backend.core.api.app.services.project_warm_prime import parse_prime_signal
from backend.core.api.app.services.project_warm_rights_epoch import WarmProjectRights
from backend.core.api.app.services.project_warm_state import WarmSessionSeed, bound_held_state
from backend.core.api.app.services.project_warm_turn_envelope import WarmProjectTurn


logger = logging.getLogger(__name__)
TAIL_SHUTDOWN_SECONDS = 20.0


class WarmProjectResources(Protocol):
    """Retained, scope-bound resources owned by one existing worker loop."""

    async def aclose(self) -> None:
        """Release retained handles and discard in-memory context."""
        ...


@dataclass(slots=True)
class WarmProjectSession:
    scope: WarmTurnScope
    lease: WarmProjectLease
    resources: WarmProjectResources | None
    idle_timer: asyncio.TimerHandle | None = None
    busy: bool = False
    # Turns still running on this session: one foreground turn plus tails.
    active: int = 0
    # A failed or unclaimed turn ends the session once its running turns finish.
    retired: bool = False
    # Rights verified at a revocation epoch; reused by later turns until it moves.
    rights: WarmProjectRights | None = None
    # Options of the last first model call (no history or file content), kept in
    # worker memory only and dropped when the rights epoch moves.
    prompt: Any = None
    # The last admitted request (worker memory only): the base a prime predicts the next turn from.
    last_request: Any = None
    # (message id, early model call) started from a prime before its turn was admitted.
    primed: tuple[str, Any] | None = None
    # A prime still opening; its turn waits briefly for it.
    priming: asyncio.Task[None] | None = None
    # Called by the running turn once its response is published.
    release_foreground: Callable[[], None] = lambda: None


RunWarmTurn = Callable[[WarmProjectSession, WarmProjectTurn], Awaitable[bool]]
PrimeWarmTurn = Callable[[WarmProjectSession, UUID], Awaitable[None]]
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
        prime_turn: PrimeWarmTurn | None = None,
    ) -> None:
        self.directory = directory
        self.address = address
        self._run_turn = run_turn
        self._decline_turn = decline_turn
        self._prime_turn = prime_turn
        self._sessions: dict[str, WarmProjectSession] = {}
        self._running: asyncio.Task[None] | None = None
        self._turns: set[asyncio.Task[None]] = set()
        self._cleanup: set[asyncio.Task[None]] = set()
        self._closing = False
        self._retaining: set[str] = set()

    async def retain(
        self, scope: WarmTurnScope, resources: WarmProjectResources | None,
        rights: WarmProjectRights | None = None, seed: WarmSessionSeed | None = None,
    ) -> bool:
        """Adopt resources for a verified scope. The caller owns them on failure.

        A seed's prompt and request are kept only when its rights match the
        rights just verified for this session (same epochs and focus identity).
        """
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
            session = WarmProjectSession(scope, lease, resources, rights=rights)
            if seed is not None and rights is not None and seed.rights == WarmProjectRights(rights.epoch, rights.focus):
                session.prompt, session.last_request = seed.prompt, seed.request
            self._sessions[scope.key] = session
            bound_held_state(session, sessions=len(self._sessions), event="retained")
            self._schedule_expiry(session)
            return True
        finally:
            self._retaining.remove(scope.key)

    def adopt_seed(self, scope: WarmProjectScope, seed: WarmSessionSeed) -> bool:
        """Give an idle unprimed session (retained at activation or chat open) a turn's prompt and request.

        Kept only under the same rule as at retention: the seed's rights read the
        same epochs and focus identity the session verified.
        """
        session = self._sessions.get(scope.key)
        if (session is None or session.busy or session.retired or session.prompt is not None
                or session.rights is None or seed.prompt is None
                or seed.rights != WarmProjectRights(session.rights.epoch, session.rights.focus)):
            return False
        session.prompt, session.last_request = seed.prompt, seed.request
        bound_held_state(session, sessions=len(self._sessions), event="seeded")
        return True

    def _schedule_expiry(self, session: WarmProjectSession) -> None:
        idle = WARM_CHAT_IDLE_SECONDS if isinstance(session.scope, WarmChatScope) else WARM_PROJECT_IDLE_SECONDS
        session.idle_timer = asyncio.get_running_loop().call_later(idle, self._start_expiry, session)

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
        if not session.busy and session.active == 0:
            await self._drop(session)

    async def _drop(self, session: WarmProjectSession) -> None:
        if self._sessions.get(session.scope.key) is not session:
            return
        self._sessions.pop(session.scope.key)
        if session.idle_timer is not None:
            session.idle_timer.cancel()
        primed, session.primed, session.last_request, session.prompt = session.primed, None, None, None
        bound_held_state(session, sessions=len(self._sessions), event="closed")
        try:
            if primed is not None:
                await primed[1].close()
            if session.resources is not None:
                await session.resources.aclose()
        finally:
            await self.directory.release(session.scope, session.lease)

    async def _execute(self, session: WarmProjectSession, turn: WarmProjectTurn) -> None:
        """Run one turn; its after-turn tail keeps running after the foreground is released."""
        task = asyncio.current_task()
        released = False
        # This task runs one turn, so its timeline binding cannot leak to another.
        turn_timeline.bind_turn(str(turn.turn_id), str(session.scope.owner_id))
        turn_timeline.mark("warm_turn_received")
        if isinstance(session.scope, WarmChatScope):
            turn_timeline.mark("warm_chat_session_received")

        def release() -> None:
            nonlocal released
            if released:
                return
            released = True
            turn_timeline.mark("warm_session_released", turn_id=str(turn.turn_id),
                               user_id=str(session.scope.owner_id))
            session.busy = False
            if self._running is task:
                self._running = None

        session.release_foreground = release
        claimed = False
        try:
            claimed = await self._run_turn(session, turn)
            if claimed is False and self._decline_turn is not None:
                await self._decline_turn(session, turn)
        except BaseException:
            session.retired = True
            raise
        finally:
            release()
            session.active -= 1
            session.retired = session.retired or not claimed
            if session.active == 0:
                await self._settle(session)

    async def _settle(self, session: WarmProjectSession) -> None:
        """Keep an idle healthy session warm, otherwise release its resources."""
        retained = False
        try:
            retained = (not session.retired and not self._closing
                        and await self.directory.claim(session.scope, session.lease))
        finally:
            if retained and not self._closing:
                bound_held_state(session, sessions=len(self._sessions), event="turn_settled")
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
            if (prime := parse_prime_signal(signal)) is not None:
                self._prime(*prime)
                return False
            scope_key, session_id, task_id, outbox_id, turn_id = signal.rsplit(":", 4)
            turn = WarmProjectTurn(UUID(task_id), UUID(outbox_id), UUID(turn_id))
        except (ValueError, UnicodeError):
            return False
        session = self._sessions.get(scope_key)
        if session is None or session.lease.session_id.hex != session_id:
            return False
        if session.busy or session.retired or self._running is not None:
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
        session.active += 1
        if session.idle_timer is not None:
            session.idle_timer.cancel()
            session.idle_timer = None
        self._running = asyncio.create_task(self._execute(session, turn))
        self._turns.add(self._running)
        self._running.add_done_callback(self._finish_turn)
        return True

    def _prime(self, scope_key: str, session_id: str, prime_id: UUID) -> None:
        """Let an idle session start the next turn's model call early; no turn is accepted."""
        session = self._sessions.get(scope_key)
        if (self._prime_turn is None or session is None or self._closing or session.busy
                or isinstance(session.scope, WarmChatScope)
                or session.retired or session.lease.session_id.hex != session_id
                or (session.priming is not None and not session.priming.done())):
            return
        session.priming = asyncio.create_task(self._prime_turn(session, prime_id))
        self._cleanup.add(session.priming)
        session.priming.add_done_callback(self._cleanup.discard)
        session.priming.add_done_callback(self._report_background_error)

    def _finish_turn(self, task: asyncio.Task[None]) -> None:
        self._turns.discard(task)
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
        """Wait for every running turn, including after-turn tails."""
        if self._turns:
            await asyncio.wait(tuple(self._turns))

    async def aclose(self) -> None:
        """Stop accepting work, settle running tails and close retained resources."""
        self._closing = True
        try:
            if self._turns:
                _, pending = await asyncio.wait(tuple(self._turns), timeout=TAIL_SHUTDOWN_SECONDS)
                for task in pending:
                    task.cancel()
                await asyncio.gather(*pending, return_exceptions=True)
        finally:
            await asyncio.gather(
                *(self._drop(session) for session in tuple(self._sessions.values())),
                *self._cleanup,
            )
