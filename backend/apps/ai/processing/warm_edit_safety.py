"""Warm Project follow-up edits: sticky routing with a parallel safety verdict.

A follow-up edit in the same active Project activation reuses the previous
turn's Jev decision for routing (kept only in this worker's memory, a few
minutes, bounded). The current turn's Jev decision still runs, in parallel
with main-processing setup. By default main processing awaits its safety
verdict before the first model call.

A streamed fence edit is optimistic (owner decision, 6 Dec): the model call
starts at once and runs in parallel with the verdict, but its output is held
by hold_until_verdict until the verdict passes. Nothing reaches the client or
a Project before that: a block or a failed decision closes the provider stream
unseen, and no fence can close, so nothing is written. Jev stays the decision
model. A cold worker, an expired or mismatched record, or any other turn shape
takes the normal sequential path.
"""

from __future__ import annotations

import asyncio
import copy
import logging
import time
from collections import OrderedDict
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass
from typing import Any

logger = logging.getLogger(__name__)

STICKY_DECISION_TTL_SECONDS = 600
_MAX_STICKY_DECISIONS = 256
_MAX_PENDING_GATES = 256


@dataclass(frozen=True)
class WarmSafetyVerdict:
    """Outcome of the current turn's own Jev decision."""

    blocked_text: str | None
    wellbeing_scores: dict[str, float] | None = None
    # The decision itself was unavailable: fail closed, as sequential preprocessing does.
    failed: bool = False


@dataclass
class _StickyDecision:
    identity: tuple
    arguments: dict[str, Any]
    stored_at: float


_sticky: OrderedDict[tuple[str, str], _StickyDecision] = OrderedDict()
_pending: OrderedDict[tuple[str, str], asyncio.Task[WarmSafetyVerdict]] = OrderedDict()


def _identity(request_data: Any, model_override: str | None) -> tuple | None:
    focus = getattr(request_data, "active_project_focus", None) or {}
    activation = focus.get("activation_id") if isinstance(focus, dict) else None
    if not activation:
        return None
    return (activation, focus.get("project_id"), focus.get("team_id"), focus.get("focus_id"), model_override)


def recall(request_data: Any, model_override: str | None) -> dict[str, Any] | None:
    """The previous warm turn's decision for this exact activation, or None."""
    identity = _identity(request_data, model_override)
    key = (str(request_data.user_id), str(request_data.chat_id))
    record = _sticky.get(key)
    if identity is None or record is None or record.identity != identity:
        return None
    if time.monotonic() - record.stored_at > STICKY_DECISION_TTL_SECONDS:
        _sticky.pop(key, None)
        return None
    return copy.deepcopy(record.arguments)


def remember(request_data: Any, model_override: str | None, arguments: dict[str, Any]) -> None:
    identity = _identity(request_data, model_override)
    if identity is None or not isinstance(arguments, dict):
        return
    key = (str(request_data.user_id), str(request_data.chat_id))
    stored = copy.deepcopy(arguments)
    # Wellbeing is assessed per turn from the turn's own verdict, never carried over.
    stored.pop("wellbeing_scores", None)
    previous = _sticky.get(key)
    if (stored.get("relevant_related_work") is None and previous is not None
            and previous.identity == identity):
        # A warm decision has no Stage-one related-work pick; keep the one main made.
        stored["relevant_related_work"] = previous.arguments.get("relevant_related_work")
    _sticky[key] = _StickyDecision(identity, stored, time.monotonic())
    _sticky.move_to_end(key)
    while len(_sticky) > _MAX_STICKY_DECISIONS:
        _sticky.popitem(last=False)


def remember_related(request_data: Any, selected: list[dict[str, Any]]) -> None:
    """Keep main's related-work pick (identity and revision only) for the next sticky turn.

    Main revalidates each item against its current revision before use, so a
    changed or removed source is dropped rather than reused.
    """
    key = (str(request_data.user_id), str(request_data.chat_id))
    record = _sticky.get(key)
    identity = _identity(request_data, None)
    if record is None or identity is None or record.identity[:4] != identity[:4]:
        return
    record.arguments["relevant_related_work"] = [
        {"id": row["id"], "kind": row["kind"], "revision": row["revision"]} for row in selected
    ]


def forget(request_data: Any) -> None:
    _sticky.pop((str(request_data.user_id), str(request_data.chat_id)), None)


def start_gate(
    request_data: Any, decision: Awaitable[dict[str, Any]],
    evaluate: Callable[[dict[str, Any]], Awaitable[WarmSafetyVerdict]],
) -> None:
    """Run the current turn's Jev decision and its safety evaluation in the background."""

    async def verdict() -> WarmSafetyVerdict:
        try:
            arguments = await decision
        except Exception as exc:  # noqa: BLE001 - any Jev failure fails this turn closed, logged below
            logger.warning("Warm edit Jev decision unavailable; failing the turn closed (%s)", type(exc).__name__)
            forget(request_data)
            return WarmSafetyVerdict(blocked_text=None, failed=True)
        return await evaluate(arguments)

    key = (str(request_data.chat_id), str(request_data.message_id))
    task = asyncio.ensure_future(verdict())
    # The gate owner retrieves the result; a turn that ends before reaching
    # the model must not leave an unretrieved task exception behind.
    task.add_done_callback(lambda done: done.cancelled() or done.exception())
    _pending[key] = task
    while len(_pending) > _MAX_PENDING_GATES:
        _, stale = _pending.popitem(last=False)
        stale.cancel()


def has_gate(request_data: Any) -> bool:
    return (str(request_data.chat_id), str(request_data.message_id)) in _pending


async def await_gate(request_data: Any) -> WarmSafetyVerdict | None:
    """The verdict for this turn's speculative routing, or None when the turn had none."""
    task = _pending.pop((str(request_data.chat_id), str(request_data.message_id)), None)
    if task is None:
        return None
    return await task

def take_gate(request_data: Any) -> asyncio.Task[WarmSafetyVerdict] | None:
    """Hand this turn's pending verdict to an optimistic stream (consumed once)."""
    return _pending.pop((str(request_data.chat_id), str(request_data.message_id)), None)

@dataclass
class HeldVerdict:
    """What hold_until_verdict saw: the verdict and how long the stream waited for it."""

    verdict: WarmSafetyVerdict | None = None
    released: bool = False
    held_ms: float = 0.0
    # (reply that ends the turn, wellbeing instruction for a rerun), set by the caller's release check.
    effect: tuple[str | None, str | None] = (None, None)

async def hold_until_verdict(
    stream: AsyncIterator[Any], gate: asyncio.Task[WarmSafetyVerdict], seen: HeldVerdict,
    release: Callable[[WarmSafetyVerdict], bool],
) -> AsyncIterator[Any]:
    """Dispatch the provider call now; release its output only once ``release(verdict)`` is true.

    Without release the provider stream is closed before any item leaves this
    generator, so nothing is shown, streamed to a card, or written.
    """
    iterator = stream.__aiter__()
    first = asyncio.ensure_future(anext(iterator))
    started = time.monotonic()
    try:
        seen.verdict = await gate
    except BaseException:
        first.cancel()
        raise
    seen.held_ms = (time.monotonic() - started) * 1000
    if not release(seen.verdict):
        first.cancel()
        # The withheld first item, or its provider error, is discarded with the stream.
        await asyncio.gather(first, return_exceptions=True)
        close = getattr(iterator, "aclose", None)
        if close is not None:
            await close()
        return
    seen.released = True
    try:
        item = await first
    except StopAsyncIteration:
        return
    yield item
    while True:
        try:
            item = await anext(iterator)
        except StopAsyncIteration:
            return
        yield item
