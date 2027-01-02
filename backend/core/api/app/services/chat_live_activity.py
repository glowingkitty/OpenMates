"""Account-scoped census for the single running-chats Live Activity.

Only the status projection may leave the server for APNs. The full census is
first-party session/device data; it is never used for chat content or decryption.
"""

from __future__ import annotations

import json
import logging
import re
import time
from dataclasses import dataclass, replace
from typing import Any, Literal
from uuid import UUID

from redis.exceptions import RedisError

logger = logging.getLogger(__name__)

Phase = Literal["thinking", "writing", "skill", "waiting", "done", "failed"]
RUN_TTL = 7 * 24 * 60 * 60
# A hard-killed inference worker may never report an end. Allow normal async
# continuations to hand off before settling an abandoned run.
WORKING_TTL = 3600
MAX_VISIBLE_ROWS = 3
DUE_ACCOUNTS = "chat-live-activity:v1:due"
SKILLS = frozenset({"web_search", "web_browse", "code", "image", "research"})
NEEDS_USER = frozenset({
    "permission_required", "connected_account_required", "user_input_required",
    "sub_chat_confirmation_required", "focus_mode_confirmation_required", "needs_input",
})
OPEN_PHASES = frozenset({"thinking", "writing", "skill", "waiting"})
IDENTITY = re.compile(r"[a-zA-Z0-9_:-]{1,255}")

_RECORD = """
local old_raw = redis.call('HGET', KEYS[1], ARGV[1])
local old = old_raw and cjson.decode(old_raw)
local item = cjson.decode(ARGV[2])
local starts = ARGV[5] == '1'
if starts then
    if old and old.runID == item.runID then return 0 end
    local next_start = redis.call('INCR', KEYS[3])
    if next_start < item.startedAt then
        redis.call('SET', KEYS[3], item.startedAt)
    else
        item.startedAt = next_start
    end
    redis.call('EXPIRE', KEYS[3], ARGV[3])
else
    if not old or old.runID ~= item.runID or old.phase == 'done' or old.phase == 'failed' then return 0 end
    if old.phase == item.phase and old.skill == item.skill then return 0 end
    item.startedAt = old.startedAt
    item.teamID = old.teamID
end
redis.call('HSET', KEYS[1], ARGV[1], cjson.encode(item))
redis.call('EXPIRE', KEYS[1], ARGV[3])
redis.call('ZADD', KEYS[2], 'LT', item.updatedAt, ARGV[4])
return 1
"""


def _runs_key(owner: str) -> str:
    return f"chat-live-activity:v1:runs:{owner}"


def _clock_key(owner: str) -> str:
    return f"chat-live-activity:v1:clock:{owner}"


def valid_uuid(value: Any) -> bool:
    try:
        return bool(value) and str(UUID(value)) == value
    except (ValueError, TypeError, AttributeError):
        return False


@dataclass(frozen=True)
class ChatActivityRun:
    """Internal identity used to recheck one exact execution at Open or Stop."""

    chatID: str
    runID: str
    startedAt: int
    updatedAt: int
    phase: Phase
    skill: str | None = None
    teamID: str | None = None

    def apns_row(self) -> dict[str, int | str]:
        row: dict[str, int | str] = {"startedAt": self.startedAt, "phase": self.phase}
        if self.phase == "skill" and self.skill in SKILLS:
            row["skill"] = self.skill
        return row

    def device_row(self) -> dict[str, int | str]:
        return {**self.apns_row(), "chatID": self.chatID, "runID": self.runID}


@dataclass(frozen=True)
class Census:
    open_runs: tuple[ChatActivityRun, ...]
    terminal: Phase | None

    def apns_state(self) -> dict[str, Any]:
        return {
            "rows": [item.apns_row() for item in self.open_runs[:MAX_VISIBLE_ROWS]],
            "total": len(self.open_runs),
            "waiting": sum(item.phase == "waiting" for item in self.open_runs),
            "terminal": self.terminal if not self.open_runs else None,
        }


def eligible(request: Any) -> bool:
    """Keep transient sessions and every form of child chat out of the census."""
    return (
        valid_uuid(getattr(request, "chat_id", None))
        and valid_uuid(getattr(request, "user_id", None))
        and not getattr(request, "parent_id", None)
        and not getattr(request, "active_input_parallel_source", None)
        and not any(getattr(request, flag, False) for flag in (
            "is_sub_chat", "is_incognito", "is_anonymous", "is_external",
        ))
    )


def skill_label(skills: Any) -> str | None:
    """Use only the small public labels mapped from known built-in skill IDs."""
    if not isinstance(skills, (list, tuple)):
        return None
    labels = {
        ("web", "search"): "web_search", ("web", "browse"): "web_browse",
        ("code", "run"): "code", ("images", "generate"): "image",
        ("research", "research"): "research",
    }
    for skill in skills:
        if isinstance(skill, (tuple, list)) and len(skill) == 2 and all(isinstance(part, str) for part in skill):
            if label := labels.get(tuple(skill)):
                return label
    return None


def terminal_phase(response: str, blocked: str | None, *, failed: bool = False) -> Phase:
    """Project a completed reply's last prose question or a structured user wait.

    Ignore fenced examples and links. Only the resulting enum reaches APNs.
    """
    if failed:
        return "failed"
    if blocked in NEEDS_USER:
        return "waiting"
    prose = re.sub(r"```[^\n]*\n[\s\S]*?(?:```|$)|~~~[^\n]*\n[\s\S]*?(?:~~~|$)", "", response)
    prose = re.sub(r"<[^>]*>|https?://[^\s]+|^>[^\n]*", "", prose, flags=re.MULTILINE)
    if prose.rstrip().rstrip("*_`\"'”’»）)]").rstrip().endswith(("?", "？", "؟")):
        return "waiting"
    return "done"


async def record_phase(
    cache: Any, request: Any, run_id: str, phase: Phase, *,
    starts: bool = False, skill: str | None = None,
) -> None:
    """Coalesce per-run transitions without making chat inference wait for APNs."""
    if cache is None or not eligible(request) or not IDENTITY.fullmatch(run_id):
        return
    await record_owner_phase(
        cache, request.user_id, request.chat_id, run_id, phase,
        starts=starts, skill=skill, team_id=getattr(request, "team_id", None),
    )


async def record_owner_phase(
    cache: Any, owner: str, chat_id: str, run_id: str, phase: Phase, *,
    starts: bool = False, skill: str | None = None, team_id: str | None = None,
) -> None:
    now_ms = int(time.time() * 1000)
    item = {
        "chatID": chat_id, "runID": run_id, "startedAt": now_ms, "updatedAt": now_ms,
        "phase": phase, "skill": skill if skill in SKILLS else None, "teamID": team_id,
    }
    try:
        client = await cache.client
        if client is not None:
            await client.eval(
                _RECORD, 3, _runs_key(owner), DUE_ACCOUNTS, _clock_key(owner),
                chat_id, json.dumps(item), RUN_TTL, owner, "1" if starts else "0",
            )
    except (RedisError, OSError):
        logger.warning("Live Activity census write unavailable")


async def load_census(cache: Any, owner: str, *, now_ms: int | None = None) -> Census:
    client = await cache.client
    if client is None:
        raise RedisError("Live Activity census unavailable")
    now_ms = now_ms if now_ms is not None else int(time.time() * 1000)
    current: list[ChatActivityRun] = []
    last_terminal: ChatActivityRun | None = None
    for raw in await client.hvals(_runs_key(owner)):
        try:
            row = ChatActivityRun(**json.loads(raw))
        except (TypeError, ValueError):
            logger.warning("Invalid Live Activity census record")
            continue
        age = now_ms - row.updatedAt
        if row.phase in OPEN_PHASES and age < (RUN_TTL if row.phase == "waiting" else WORKING_TTL) * 1000:
            current.append(row)
            continue
        if row.phase in OPEN_PHASES and row.phase != "waiting":
            row = replace(row, phase="failed", updatedAt=row.updatedAt + WORKING_TTL * 1000)
        if row.phase in {"done", "failed"} and (
            last_terminal is None or row.updatedAt > last_terminal.updatedAt
        ):
            last_terminal = row
    current.sort(key=lambda row: (row.phase != "waiting", row.startedAt))
    return Census(tuple(current), last_terminal.phase if last_terminal else "done")


async def authorized_census(directus: Any, owner: str, census: Census) -> Census:
    """Drop chats whose durable current ownership or membership no longer permits display."""
    from backend.core.api.app.services.direct_chat_access import is_direct_chat, require_direct_chat_access
    from backend.core.api.app.services.directus.team_methods import TEAM_ROLES, TeamPermissionError, hash_id

    current = []
    for row in census.open_runs:
        metadata = await directus.chat.get_chat_metadata(
            row.chatID, admin_required=True,
            fields="id,hashed_user_id,hashed_team_id,chat_visibility,participant_user_hashes,parent_id,is_sub_chat",
        )
        if (not metadata or metadata.get("id") != row.chatID or "hashed_team_id" not in metadata
                or metadata.get("parent_id") or metadata.get("is_sub_chat")):
            continue
        try:
            if row.teamID:
                if metadata["hashed_team_id"] != hash_id(row.teamID):
                    continue
                await directus.team.require_team_role(row.teamID, owner, TEAM_ROLES)
            elif metadata["hashed_team_id"]:
                continue
            if is_direct_chat(metadata):
                full = await directus.chat.get_chat_metadata(row.chatID, admin_required=True)
                if not full:
                    continue
                await require_direct_chat_access(directus, full, owner)
            elif not row.teamID and metadata.get("hashed_user_id") != hash_id(owner):
                continue
        except (PermissionError, TeamPermissionError, ValueError):
            continue
        current.append(row)
    return Census(tuple(current), census.terminal)
