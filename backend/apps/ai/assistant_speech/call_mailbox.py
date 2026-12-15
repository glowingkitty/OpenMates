"""Pass approved prose to the process holding the authenticated call's audio socket."""
from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable, Mapping
import json
import re
from typing import Any
from redis.exceptions import RedisError

from backend.shared.python_utils import turn_timeline
from backend.shared.python_utils.chat_orchestration_spawns import OrchestrationError, seal, unseal
from backend.shared.python_utils.voice_call_registry import active_call_session

MAX_PENDING_COMMANDS = 64
MAX_COMMAND_BYTES = 16_384
_CALL_ID = re.compile(r"[0-9a-f]{32}\Z")
_OPERATIONS = frozenset({"admit", "commit", "open", "clause", "finish", "cancel"})


def _key(call_id: str) -> str:
    if not _CALL_ID.fullmatch(call_id):
        raise ValueError("Invalid live speech scope")
    return f"voice:call:{call_id}:speech-input"


async def send_call_speech_command(
    *, cache: Any, encryption: Any, owner: str, chat_id: str, call_id: str,
    turn_id: str, operation: str, contents: Mapping[str, Any],
) -> bool:
    """Enqueue one encrypted, bounded command for the current call owner only."""
    pending = _key(call_id)
    if operation not in _OPERATIONS or not turn_id:
        raise ValueError("Invalid live speech operation")
    client = await cache.client
    if client is None:
        return False
    session = await active_call_session(cache, user_id=owner, chat_id=chat_id, call_id=call_id)
    if session is None:
        return False
    body = {"owner": owner, "session": session, "chat": chat_id, "call": call_id,
            "turn": turn_id, "operation": operation, "contents": dict(contents)}
    if len(json.dumps(body, separators=(",", ":"), ensure_ascii=False).encode()) > MAX_COMMAND_BYTES:
        raise ValueError("Live speech command is too large")
    if operation == "admit":
        turn_timeline.mark("voice_call_admit_mailbox_seal_start", turn_id=turn_id, user_id=owner)
    packet = json.dumps(await seal(cache, encryption, owner, body), separators=(",", ":"))
    if operation == "admit":
        turn_timeline.mark("voice_call_admit_mailbox_seal_end", turn_id=turn_id, user_id=owner)
    accepted = await client.eval(
        "local active = KEYS[1] "
        "if redis.call('HGET', active, 'user') ~= ARGV[1] or "
        "redis.call('HGET', active, 'session') ~= ARGV[2] or "
        "redis.call('HGET', active, 'chat') ~= ARGV[3] or "
        "redis.call('HGET', active, 'state') ~= 'active' or "
        "redis.call('HGET', active, 'warm_speech') ~= '1' or "
        "redis.call('HGET', KEYS[2], ARGV[4]) ~= 'user' or "
        "redis.call('LLEN', KEYS[3]) >= tonumber(ARGV[5]) then return 0 end "
        "redis.call('RPUSH', KEYS[3], ARGV[6]) "
        "redis.call('EXPIRE', KEYS[3], redis.call('TTL', active)) return 1",
        3, f"voice:call:{call_id}", f"voice:call:{call_id}:messages", pending,
        owner, session, chat_id, turn_id, MAX_PENDING_COMMANDS, packet,
    )
    if operation == "admit" and accepted == 1:
        turn_timeline.mark("voice_call_admit_mailbox_queued", turn_id=turn_id, user_id=owner)
    return accepted == 1


class CallSpeechMailbox:
    """Only the live socket can consume its ordered speech commands."""

    def __init__(
        self, *, cache: Any, encryption: Any, user_id: str, session_id: str, chat_id: str, call_id: str,
        dispatch: Callable[[str, str, dict[str, Any]], Awaitable[None]],
    ) -> None:
        self._cache, self._encryption = cache, encryption
        self._owner, self._session, self._chat, self._call = user_id, session_id, chat_id, call_id
        self._pending = _key(call_id)
        self._dispatch = dispatch
        self._task: asyncio.Task[None] | None = None

    async def open(self) -> None:
        client = await self._cache.client
        if client is None or self._task is not None:
            raise RuntimeError("Live speech mailbox unavailable")
        installed = await client.eval(
            "if redis.call('HGET', KEYS[1], 'user') ~= ARGV[1] or "
            "redis.call('HGET', KEYS[1], 'session') ~= ARGV[2] or "
            "redis.call('HGET', KEYS[1], 'chat') ~= ARGV[3] or "
            "redis.call('HGET', KEYS[1], 'state') ~= 'active' then return 0 end "
            "return redis.call('HSETNX', KEYS[1], 'warm_speech', '1')",
            1, f"voice:call:{self._call}", self._owner, self._session, self._chat,
        )
        if installed != 1:
            raise RuntimeError("Live speech mailbox already owned or inactive")
        self._task = asyncio.create_task(self._receive(client))

    async def _receive(self, client: Any) -> None:
        try:
            while True:
                data = await client.blpop(self._pending, timeout=1)
                if data is None:
                    continue
                received_at = turn_timeline.now_ms()
                try:
                    payload = await unseal(self._cache, self._encryption, self._owner, json.loads(data[1]))
                except (OrchestrationError, ValueError, TypeError):
                    continue
                if not isinstance(payload, dict) or (
                    payload.get("owner"), payload.get("session"), payload.get("chat"), payload.get("call")
                ) != (self._owner, self._session, self._chat, self._call):
                    continue
                turn, operation, contents = (payload.get(key) for key in ("turn", "operation", "contents"))
                if (isinstance(turn, str) and turn and isinstance(operation, str)
                        and operation in _OPERATIONS and isinstance(contents, dict)):
                    if operation == "admit":
                        turn_timeline.mark("voice_call_admit_mailbox_dequeued", turn_id=turn,
                                           user_id=self._owner, at_ms=received_at)
                        turn_timeline.mark("voice_call_admit_mailbox_opened", turn_id=turn, user_id=self._owner)
                    try:
                        await self._dispatch(turn, operation, contents)
                    except (OrchestrationError, RedisError, OSError, RuntimeError, ValueError):
                        # A stale turn or malformed command does not close the
                        # authenticated connection for the next turn.
                        continue
        finally:
            await client.eval(
                "if redis.call('HGET', KEYS[1], 'user') == ARGV[1] and "
                "redis.call('HGET', KEYS[1], 'session') == ARGV[2] and "
                "redis.call('HGET', KEYS[1], 'chat') == ARGV[3] then "
                "redis.call('HDEL', KEYS[1], 'warm_speech') end "
                "return redis.call('DEL', KEYS[2])",
                2, f"voice:call:{self._call}", self._pending, self._owner, self._session, self._chat,
            )

    async def close(self) -> None:
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
