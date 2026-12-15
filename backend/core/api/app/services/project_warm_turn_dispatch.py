"""Internal direct transport for the exact existing durable inference turn."""

from __future__ import annotations

import asyncio
import hashlib
import logging
import time
from typing import Any
from uuid import UUID

from redis.exceptions import RedisError

from backend.shared.python_utils import turn_timeline

from backend.core.api.app.services.project_warm_session_directory import (
    WarmProjectLease,
    WarmProjectScope,
    WarmProjectSessionDirectory,
)
from backend.core.api.app.services.project_warm_turn_envelope import (
    WarmProjectTurn,
    WarmProjectTurnEnvelope,
)

# Best effort only. The caller uses ordinary dispatch with the very same
# task identity if no receipt arrives, even if a direct worker claimed it.
# The worker's open checks and durable claim took 0.33-1.22 s on isolated CI;
# a shorter budget sent such turns to the slower ordinary path and dropped the
# warm session. A busy or ineligible worker declines at once, so this budget
# is only spent on a worker that is still verifying the turn.
_RECEIPT_BUDGET_SECONDS = 2.0
logger = logging.getLogger(__name__)


def _receipt_channel(turn: WarmProjectTurn) -> str:
    return turn.key + ":claimed"


def _receipt_value(lease: WarmProjectLease, turn: WarmProjectTurn) -> bytes:
    return (lease.session_id.hex + ":" + turn.outbox_id.hex + ":" + turn.turn_id.hex).encode("ascii")


class WarmProjectTurnDispatch:
    """Deliver a prepared invocation and observe its durable claim receipt."""

    def __init__(
        self, directory: WarmProjectSessionDirectory, envelope: WarmProjectTurnEnvelope,
    ) -> None:
        self.directory = directory
        self.envelope = envelope

    async def dispatch(
        self, turn: WarmProjectTurn, scope: WarmProjectScope, vault_key_id: str,
        invocation: dict[str, Any], timeline: dict[str, Any] | None = None,
    ) -> bool:
        """Return whether the owning worker proved an exact durable claim.

        ``timeline`` names the turn for content-free timing marks of each step.
        """
        marks = timeline or {}
        started = time.monotonic()
        try:
            async with asyncio.timeout(_RECEIPT_BUDGET_SECONDS):
                lease = await self.directory.locate(scope)
                turn_timeline.mark("api_warm_located", **marks)
                if lease is None or not await self.envelope.put(
                    turn, scope, lease, vault_key_id, invocation,
                ):
                    return False
                turn_timeline.mark("api_warm_envelope_stored", **marks)
                claimed = await self._notify_and_wait(turn, scope, lease, marks)
                logger.info("[project_warm_session] offered task=%s claimed=%s duration_ms=%.1f",
                            turn.task_id, claimed, (time.monotonic() - started) * 1000)
                return claimed
        except (RedisError, TimeoutError) as exc:
            logger.info("[project_warm_session] fallback task=%s cause=%s duration_ms=%.1f",
                        turn.task_id, type(exc).__name__, (time.monotonic() - started) * 1000)
            return False

    async def _notify_and_wait(
        self, turn: WarmProjectTurn, scope: WarmProjectScope, lease: WarmProjectLease,
        marks: dict[str, Any],
    ) -> bool:
        channel = _receipt_channel(turn)
        expected = _receipt_value(lease, turn)
        async with self.directory.redis.pubsub() as replies:
            await replies.subscribe(channel)
            async for message in replies.listen():
                if message["type"] == "subscribe":
                    # The server has installed the reply subscription before
                    # the worker can see the turn.
                    if not await self.directory.notify(
                        scope, lease, turn.task_id, turn.outbox_id, turn.turn_id,
                    ):
                        return False
                    turn_timeline.mark("api_warm_notified", **marks)
                elif message["type"] == "message":
                    data = message["data"]
                    if data in (expected, expected.decode("ascii")):
                        return True
                    declined = b"declined:" + expected
                    if data in (declined, declined.decode("ascii")):
                        return False
        return False

    async def decline(
        self, turn: WarmProjectTurn, scope: WarmProjectScope, lease: WarmProjectLease,
    ) -> bool:
        """Trigger prompt fallback when the exact owning worker cannot take this turn."""
        try:
            return await self.directory.publish_if_owned(
                scope, lease, _receipt_channel(turn), b"declined:" + _receipt_value(lease, turn),
            )
        except RedisError:
            return False

    async def acknowledge_claim(
        self, turn: WarmProjectTurn, scope: WarmProjectScope, lease: WarmProjectLease,
        claim: dict[str, Any],
    ) -> bool:
        """Publish only after the current worker wins the actual outbox claim."""
        if (lease.activation_id != scope.activation_id or claim.get("claimed") is not True
                or claim.get("state") != "RUNNING"
                or claim.get("hashed_user_id") != hashlib.sha256(str(scope.owner_id).encode()).hexdigest()):
            return False
        expected = {
            "inference_task_id": turn.task_id, "outbox_id": turn.outbox_id,
            "turn_id": turn.turn_id, "chat_id": scope.chat_id,
        }
        try:
            if any(UUID(str(claim.get(key))) != value for key, value in expected.items()):
                return False
            return await self.directory.publish_if_owned(
                scope, lease, _receipt_channel(turn), _receipt_value(lease, turn),
            )
        except (RedisError, ValueError):
            # The durable claim is still owned when the receipt is lost.
            return False
