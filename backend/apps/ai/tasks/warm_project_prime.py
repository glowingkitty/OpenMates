"""Start a warm Project turn's model call from its prime, before the turn is admitted.

The prime carries only the user's new message. The worker predicts the rest of
the next request from the previous admitted request it holds in memory and the
chat's cached AI history, built by the same function the API uses. The early
call stays buffered; the admitted turn adopts it only when every model input is
identical (`warm_speculation`), so a wrong prediction costs one discarded call
and changes nothing the user sees.
"""
from __future__ import annotations

import asyncio
import logging
import time
from typing import Any
from uuid import UUID

from backend.apps.ai.processing.warm_speculation import begin_speculative_read, start_warm_speculation
from backend.core.api.app.services.ai_cached_history import load_cached_ai_history
from backend.core.api.app.services.project_warm_prime import WarmPrime, take_warm_prime
from backend.core.api.app.services.project_warm_worker import WarmProjectSession
from backend.shared.python_utils import turn_timeline

logger = logging.getLogger(__name__)

# How long an admitted turn waits for a prime that is still opening.
PRIME_JOIN_SECONDS = 0.4


def _is_output(item: Any) -> bool:
    return isinstance(item, str) and bool(item)


def _sender_name(previous: Any) -> str:
    for message in reversed(list(previous.message_history or [])):
        payload = message if isinstance(message, dict) else message.model_dump()
        if payload.get("role") == "user" and payload.get("sender_name"):
            return str(payload["sender_name"])
    return "user"


async def _predicted_request(previous: Any, prime: WarmPrime, cache: Any, directus: Any, encryption: Any,
                             vault_key_id: str) -> Any:
    from backend.apps.ai.skills.ask_skill import AskSkillRequest
    from backend.core.api.app.schemas.chat import AIHistoryMessage

    sender = _sender_name(previous)
    cached = await load_cached_ai_history(
        cache_service=cache, encryption_service=encryption, directus_service=directus,
        user_id=str(previous.user_id), chat_id=str(previous.chat_id), user_vault_key_id=vault_key_id,
        message_id=prime.message_id, final_sender_name=sender, seen_embed_refs={}, embed_file_path_index={},
    )
    history = list(cached.history)
    if cached.current_message_resolved is None:
        # The API appends the new message the same way once it is not yet cached.
        history.append(AIHistoryMessage(message_id=prime.message_id, role="user", sender_name=sender,
                                        content=prime.content, created_at=int(time.time())))
    payload = previous.model_dump()
    payload.update(message_id=prime.message_id, current_user_content=prime.content,
                   message_history=[message.model_dump() for message in history])
    return AskSkillRequest.model_validate(payload)


def _read_request(previous: Any, prime: WarmPrime) -> Any:
    """The previous request naming the new message: enough to pick and read its file."""
    return previous.model_copy(update={"message_id": prime.message_id, "current_user_content": prime.content})


async def prime_warm_project_turn(
    session: WarmProjectSession, prime_id: UUID, cache: Any, directus: Any, encryption: Any,
) -> None:
    """Open the prime and start the early call; any failure leaves the turn on its ordinary path."""
    previous = session.last_request
    if previous is None or session.busy:
        return
    started = time.monotonic()
    vault_key_id = await cache.get_user_vault_key_id(str(session.scope.owner_id))
    prime = await take_warm_prime(await cache.client, encryption, session.scope, session.lease,
                                  prime_id, vault_key_id)
    if prime is None or session.busy:
        return
    user_id = str(previous.user_id)
    turn_timeline.bind_turn(await turn_timeline.resolve_turn(str(prime.message_id), user_id), user_id)
    turn_timeline.mark("speculative_prime_taken")
    async with session.resources.activate():
        # The file read runs while the history loads; its task keeps the daemon binding.
        early_read = begin_speculative_read(session, _read_request(previous, prime),
                                            cache_service=cache, directus_service=directus)
    try:
        request = await _predicted_request(previous, prime, cache, directus, encryption, vault_key_id)
    except BaseException:
        if early_read is not None:
            early_read.cancel()
        raise
    turn_timeline.mark("speculative_history_ready")
    if session.primed is not None:
        stale, session.primed = session.primed, None
        await stale[1].close()
    async with session.resources.activate():
        # The read and the call run in their own task, which keeps the daemon binding.
        speculation = start_warm_speculation(session, request, cache_service=cache, directus_service=directus,
                                             is_output=_is_output, early_read=early_read)
    if speculation.skipped:
        await speculation.close()
        return
    session.primed = (prime.message_id, speculation)
    logger.info("[project_edit] stage=primed ms=%d", int((time.monotonic() - started) * 1000))


async def take_primed_speculation(session: WarmProjectSession, request: Any) -> Any:
    """Hand the admitted turn the early call started for its own message, else None."""
    priming = session.priming
    if priming is not None and not priming.done():
        try:
            await asyncio.wait_for(asyncio.shield(priming), PRIME_JOIN_SECONDS)
        except TimeoutError:
            pass
    primed, session.primed = session.primed, None
    if primed is None:
        return None
    if primed[0] != request.message_id:
        await primed[1].close()
        return None
    turn_timeline.mark("warm_primed_taken")
    return primed[1]
