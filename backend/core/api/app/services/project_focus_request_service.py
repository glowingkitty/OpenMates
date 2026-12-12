"""Transient cancellable Project focus selection; never decrypts Projects."""

from __future__ import annotations

import hashlib
import asyncio
import json
import logging
import re
import time
from typing import Any
from uuid import UUID

from backend.core.api.app.services.project_write_authorization_service import (
    ProjectWriteAuthorizationError,
    ProjectWriteAuthorizationService,
)

logger = logging.getLogger(__name__)


def _turn_tag(value: Any) -> str:
    """Short hash of a turn marker for logs; keeps the 'cancelled:' prefix visible, never the raw id."""
    if value is None:
        return "missing"
    text = str(value)
    prefix = "cancelled:" if text.startswith("cancelled:") else ""
    return prefix + hashlib.sha256(text.encode()).hexdigest()[:10]

PROJECT_FOCUS_REQUEST_TTL = 20 * 60
PROJECT_CANDIDATE_LIMIT = 40
PROJECT_FOCUS_PREFIX = "project-"
PROJECT_FOCUS_COUNTDOWN_SECONDS = 4
PROJECT_FOCUS_POLICIES = frozenset({"delayed", "immediate", "approval"})
SPECIALIST_METADATA_FIELDS = ("focus_id", "item_id", "revision", "title")


def project_specialist_selection(value: Any, project_id: str) -> list[dict[str, str]]:
    """Bound the selected metadata for the exact pending Project consent."""
    if not isinstance(value, list) or not 1 <= len(value) <= 3:
        return []
    selected = []
    ids = set()
    for row in value:
        if not isinstance(row, dict) or not all(isinstance(row.get(key), str) for key in SPECIALIST_METADATA_FIELDS):
            return []
        item_id, title, revision = row["item_id"], row["title"], row["revision"]
        if (row["focus_id"] != f"project-focus:{project_id}:{item_id}"
                or not item_id or item_id in ids or len(row["focus_id"]) > 128
                or not 0 < len(title) <= 180 or not re.fullmatch(r"[a-f0-9]{64}", revision)):
            return []
        selected.append({key: row[key] for key in SPECIALIST_METADATA_FIELDS})
        ids.add(item_id)
    return selected


def project_focus_activation_policy(settings: dict[str, Any] | None) -> str:
    """Missing legacy policy remains the cancellable delayed default."""
    policy = settings.get("focus_activation_policy") if settings else None
    return policy if policy in PROJECT_FOCUS_POLICIES else "delayed"


def explicitly_named_project_focus_ids(text: str, candidates: list[dict[str, Any]]) -> list[str]:
    """Plain names are automatic suggestions, never explicit activation intent."""
    normalized = " ".join(text.split())
    return [
        PROJECT_FOCUS_PREFIX + candidate["project_id"]
        for candidate in candidates
        if candidate.get("auto_selection", True) is True
        and re.search(r"(?<!\w)" + re.escape(candidate["name"]) + r"(?!\w)", normalized, re.IGNORECASE)
    ]


async def validated_project_candidates(
    value: Any, *, directus_service: Any, user_id: str, team_id: str | None,
) -> list[dict[str, Any]]:
    """Client-decrypted names are data; DB ownership decides candidate eligibility."""
    if not isinstance(value, list) or not value:
        return []
    if team_id:
        await directus_service.team.require_team_role(team_id, user_id, {"owner", "admin", "member"})
    candidate_ids = []
    seen_ids = set()
    for candidate in value[:PROJECT_CANDIDATE_LIMIT]:
        if not isinstance(candidate, dict):
            continue
        project_id = candidate.get("project_id")
        if not isinstance(project_id, str) or project_id in seen_ids:
            continue
        try:
            UUID(project_id)
        except (ValueError, TypeError, AttributeError):
            continue
        candidate_ids.append(project_id)
        seen_ids.add(project_id)
    allowed = await directus_service.project.get_routing_candidate_project_ids(
        candidate_ids, user_id, team_id=team_id,
    )
    result = []
    seen = set()
    for candidate in value[:PROJECT_CANDIDATE_LIMIT]:
        if not isinstance(candidate, dict):
            continue
        project_id, name = candidate.get("project_id"), candidate.get("name")
        if not isinstance(project_id, str) or project_id not in allowed or project_id in seen or not isinstance(name, str):
            continue
        try:
            UUID(project_id)
        except (ValueError, TypeError, AttributeError):
            continue
        name = " ".join(name.split())[:160]
        if name:
            summary = candidate.get("summary", "")
            focuses = []
            supplied_focuses = candidate.get("focuses")
            for focus in supplied_focuses[:20] if isinstance(supplied_focuses, list) else []:
                if not isinstance(focus, dict):
                    continue
                item_id, revision = focus.get("item_id"), focus.get("revision")
                if not isinstance(item_id, str) or not isinstance(revision, str):
                    continue
                try:
                    UUID(item_id)
                except (ValueError, TypeError, AttributeError):
                    continue
                if not re.fullmatch(r"[a-f0-9]{64}", revision):
                    continue
                focuses.append({"item_id": item_id, "revision": revision,
                                **{field: " ".join(focus.get(field, "").split())[:limit]
                                   for field, limit in (("title", 180), ("description", 640), ("when_to_use", 640))
                                   if isinstance(focus.get(field), str)}})
            result.append({"project_id": project_id, "name": name,
                           "summary": " ".join(summary.split())[:640] if isinstance(summary, str) else "",
                           **({"focuses": focuses} if isinstance(supplied_focuses, list) else {})})
            seen.add(project_id)
    batch_settings = getattr(directus_service.project, "get_project_settings_for_projects", None)
    if callable(batch_settings):
        preferences = await batch_settings([candidate["project_id"] for candidate in result], user_id, team_id=team_id)
        for candidate in result:
            settings = preferences.get(candidate["project_id"])
            candidate["auto_selection"] = not settings or settings.get("auto_selection") is not False
            candidate["focus_activation_policy"] = project_focus_activation_policy(settings)
    else:
        # Compatibility for lightweight test doubles that predate the bounded query.
        settings_slots = asyncio.Semaphore(8)
        async def load_preference(candidate: dict[str, Any]) -> None:
            async with settings_slots:
                settings = await directus_service.project.get_project_settings(candidate["project_id"], user_id, team_id=team_id)
                candidate["auto_selection"] = not settings or settings.get("auto_selection") is not False
                candidate["focus_activation_policy"] = project_focus_activation_policy(settings)
        await asyncio.gather(*(load_preference(candidate) for candidate in result))
    return [candidate for candidate in result if candidate["auto_selection"]]


class ProjectFocusRequestService:
    def __init__(self, cache_service: Any, directus_service: Any) -> None:
        self.cache = cache_service
        self.authorization = ProjectWriteAuthorizationService(directus_service, cache_service)

    @staticmethod
    def key(user_id: str, chat_id: str) -> str:
        return f"project_focus_request:v1:{hashlib.sha256(user_id.encode()).hexdigest()}:{chat_id}"

    @staticmethod
    def decision_key(user_id: str, chat_id: str, request_id: str) -> str:
        return ProjectFocusRequestService.key(user_id, chat_id) + ":decision:" + request_id

    @staticmethod
    def approval_key(user_id: str, chat_id: str, request_id: str) -> str:
        return ProjectFocusRequestService.key(user_id, chat_id) + ":approval:" + request_id

    async def _eval(self, script: str, keys: list[str], arguments: list[Any]) -> Any:
        try:
            client = await self.cache.client
            if not client:
                raise ValueError("Cache unavailable")
            return await client.eval(script, len(keys), *keys, *arguments)
        except Exception:
            raise ProjectWriteAuthorizationError("PROJECT_FOCUS_CACHE_UNAVAILABLE", status_code=503) from None

    async def write_activation(self, pending: dict[str, Any], binding: dict[str, Any]) -> bool:
        """Serialize the final authority write with cancellation and new turns."""
        from backend.apps.ai.tasks.async_skill_continuation import async_skill_latest_user_turn_key
        from backend.core.api.app.services.project_write_authorization_service import PROJECT_FOCUS_TTL_SECONDS
        user, chat, request_id = pending["user_id"], pending["chat_id"], pending["request_id"]
        pointer = self.key(user, chat)
        script = """-- PROJECT_FOCUS_ACTIVATE
        local raw=redis.call('GET',KEYS[1]); local current=redis.call('GET',KEYS[2])
        if not raw or not current then return 0 end
        local p=cjson.decode(raw); local c=cjson.decode(current)
        if p.request_id~=ARGV[1] or c.request_id~=ARGV[1] or p.user_id~=ARGV[2]
          or p.chat_id~=ARGV[3] or p.project_id~=ARGV[4] or p.message_id~=ARGV[5]
          or redis.call('GET',KEYS[3])~=ARGV[5] then return 0 end
        local now=tonumber(ARGV[6])
        if tonumber(p.expires_at or 0)<=now then return 0 end
        if p.activation_policy=='approval' then
          if redis.call('GET',KEYS[5])~=ARGV[1] then return 0 end
        elseif not p.activate_at or tonumber(p.activate_at)>now then return 0 end
        local old=redis.call('GET',KEYS[4]); local old_id=''
        if old then old_id=cjson.decode(old).activation_id or '' end
        if old_id~=(p.expected_base_activation_id or '') then return 0 end
        redis.call('SET',KEYS[4],ARGV[7],'EX',ARGV[8]); return 1
        """
        keys = [pointer + ":" + request_id, pointer,
            async_skill_latest_user_turn_key(user, chat), self.authorization._focus_key(user, chat),
            self.approval_key(user, chat, request_id)]
        written = bool(await self._eval(script, keys,
            [request_id, user, chat, pending["project_id"], pending["message_id"], time.time(),
             json.dumps(binding), PROJECT_FOCUS_TTL_SECONDS]))
        if not written:
            logger.warning("Project focus activation write refused (hashed): activation=%s pending_turn=%s policy=%s",
                           _turn_tag(request_id), _turn_tag(pending.get("message_id")),
                           pending.get("activation_policy", "delayed"))
        return written

    async def activation_is_current(self, *, user_id: str, chat_id: str, binding: dict[str, Any]) -> bool:
        request_id = binding.get("activation_request_id")
        if not request_id:
            current = await self.cache.get(self.authorization._focus_key(user_id, chat_id))
            return isinstance(current, dict) and current.get("activation_id") == binding.get("activation_id")
        from backend.apps.ai.tasks.async_skill_continuation import async_skill_latest_user_turn_key
        pointer = self.key(user_id, chat_id)
        script = """-- PROJECT_FOCUS_CURRENT
        local raw=redis.call('GET',KEYS[1]); if not raw then return 0 end
        local b=cjson.decode(raw); if b.activation_id~=ARGV[1] or b.activation_request_id~=ARGV[2] then return 0 end
        local decision=redis.call('GET',KEYS[2])
        if decision then local d=cjson.decode(decision)
          if d.accepted==true and d.activation_id==ARGV[1] then return 1 else return 0 end end
        local p=redis.call('GET',KEYS[3]); local c=redis.call('GET',KEYS[4]); if not p or not c then return 0 end
        p=cjson.decode(p); c=cjson.decode(c)
        if p.request_id~=ARGV[2] or c.request_id~=ARGV[2] or p.user_id~=ARGV[3] or p.chat_id~=ARGV[4]
          or p.message_id~=redis.call('GET',KEYS[5]) or tonumber(p.expires_at or 0)<=tonumber(ARGV[5]) then return 0 end
        return 1
        """
        try:
            return bool(await self._eval(script, [self.authorization._focus_key(user_id, chat_id),
                self.decision_key(user_id, chat_id, request_id), pointer + ":" + request_id, pointer,
                async_skill_latest_user_turn_key(user_id, chat_id)],
                [binding.get("activation_id") or "", request_id, user_id, chat_id, time.time()]))
        except ProjectWriteAuthorizationError:
            return False

    async def consume_decision(self, *, user_id: str, chat_id: str, request_id: str, accepted: bool) -> dict | None:
        """Consume an exact decision and revoke only its own activation atomically."""
        from backend.apps.ai.tasks.async_skill_continuation import async_skill_latest_user_turn_key
        from backend.core.api.app.services.project_write_authorization_service import PROJECT_FOCUS_TTL_SECONDS
        pointer = self.key(user_id, chat_id)
        script = """-- PROJECT_FOCUS_DECISION
        local raw=redis.call('GET',KEYS[1]); local current=redis.call('GET',KEYS[2]); if not raw or not current then return nil end
        local p=cjson.decode(raw); local c=cjson.decode(current)
        if p.request_id~=ARGV[1] or c.request_id~=ARGV[1] or p.user_id~=ARGV[2] or p.chat_id~=ARGV[3]
          or p.message_id~=redis.call('GET',KEYS[3]) or tonumber(p.expires_at or 0)<=tonumber(ARGV[4]) then return nil end
        local braw=redis.call('GET',KEYS[4]); local b=nil; if braw then b=cjson.decode(braw) end
        local accepted=ARGV[5]=='true'; local activation=''
        if accepted then
          if not b or b.activation_request_id~=ARGV[1] or b.project_id~=p.project_id then return nil end
          if p.activation_policy=='approval' then
            if redis.call('GET',KEYS[7])~=ARGV[1] then return nil end
          elseif not p.activate_at or tonumber(p.activate_at)>tonumber(ARGV[4]) then return nil end
          activation=b.activation_id
        elseif b and b.activation_request_id==ARGV[1] then
          activation=b.activation_id; redis.call('DEL',KEYS[4])
          local specialist=redis.call('GET',KEYS[6])
          if specialist and cjson.decode(specialist).base_activation_id==activation then redis.call('DEL',KEYS[6]) end
        end
        redis.call('SET',KEYS[5],cjson.encode({accepted=accepted,activation_id=activation}),'EX',ARGV[6])
        redis.call('DEL',KEYS[1],KEYS[7]); return raw
        """
        raw = await self._eval(script, [pointer + ":" + request_id, pointer,
            async_skill_latest_user_turn_key(user_id, chat_id), self.authorization._focus_key(user_id, chat_id),
            self.decision_key(user_id, chat_id, request_id), self.authorization._specialist_key(user_id, chat_id),
            self.approval_key(user_id, chat_id, request_id)],
            [request_id, user_id, chat_id, time.time(), "true" if accepted else "false", PROJECT_FOCUS_TTL_SECONDS])
        return json.loads(raw) if raw else None

    async def create_pending(self, *, user_id: str, chat_id: str, request_id: str,
                             project_id: str, message_id: str, team_id: str | None = None,
                             activation_policy: str = "delayed",
                             selected_specialist: dict[str, Any] | None = None,
                             selected_specialists: list[dict[str, Any]] | None = None) -> dict[str, Any]:
        """Start the policy-specific request; expiry always bounds its lifetime."""
        if activation_policy not in PROJECT_FOCUS_POLICIES:
            raise ValueError("Unsupported Project focus activation policy")
        now = time.time()
        previous = await self.cache.get(self.authorization._focus_key(user_id, chat_id))
        pending = {"request_id": request_id, "continuation_id": request_id, "user_id": user_id,
                   "chat_id": chat_id, "project_id": project_id, "message_id": message_id,
                   "team_id": team_id, "activation_policy": activation_policy,
                   "activate_at": None if activation_policy == "approval" else now + (PROJECT_FOCUS_COUNTDOWN_SECONDS if activation_policy == "delayed" else 0),
                   "expires_at": now + PROJECT_FOCUS_REQUEST_TTL,
                   "expected_base_activation_id": previous.get("activation_id", "") if isinstance(previous, dict) else ""}
        selected = project_specialist_selection(selected_specialists or [selected_specialist], project_id)
        if selected:
            pending["selected_specialist"] = selected[0]
            if len(selected) > 1:
                pending["selected_specialists"] = selected
        key = self.key(user_id, chat_id)
        if not await self.cache.set(key + ":" + request_id, pending, ttl=PROJECT_FOCUS_REQUEST_TTL):
            raise ProjectWriteAuthorizationError("PROJECT_FOCUS_CACHE_UNAVAILABLE", status_code=503)
        if not await self.cache.set(key, pending, ttl=PROJECT_FOCUS_REQUEST_TTL):
            await self.cache.delete(key + ":" + request_id)
            raise ProjectWriteAuthorizationError("PROJECT_FOCUS_CACHE_UNAVAILABLE", status_code=503)
        return pending

    async def approve_pending(self, *, user_id: str, chat_id: str, request_id: str,
                              project_id: str) -> dict[str, Any]:
        """Record a first-party approval before private focus instructions are loaded."""
        pending = await self.require_pending(user_id=user_id, chat_id=chat_id, request_id=request_id,
                                             project_id=project_id)
        settings = await self.authorization.directus_service.project.get_project_settings(
            project_id, user_id, team_id=pending.get("team_id"),
        )
        if pending.get("activation_policy") != "approval" or project_focus_activation_policy(settings) != "approval" or settings and settings.get("auto_selection") is False:
            raise ProjectWriteAuthorizationError("PROJECT_FOCUS_SELECTION_DISABLED", status_code=409)
        if not await self.cache.set(self.approval_key(user_id, chat_id, request_id), request_id,
                                    ttl=PROJECT_FOCUS_REQUEST_TTL):
            raise ProjectWriteAuthorizationError("PROJECT_FOCUS_CACHE_UNAVAILABLE", status_code=503)
        return pending

    async def require_pending(
        self, *, user_id: str, chat_id: str, request_id: str, project_id: str | None = None,
        require_completed_countdown: bool = False,
    ) -> dict[str, Any]:
        from backend.apps.ai.tasks.async_skill_continuation import async_skill_latest_user_turn_key

        pending = await self.cache.get(self.key(user_id, chat_id) + ":" + request_id)
        current = await self.cache.get(self.key(user_id, chat_id))
        if (not isinstance(pending, dict) or pending.get("request_id") != request_id
                or not isinstance(current, dict) or current.get("request_id") != request_id
                or pending.get("user_id") != user_id
                or time.time() >= pending.get("expires_at", 0)
                or project_id is not None and pending.get("project_id") != project_id):
            raise ProjectWriteAuthorizationError("PROJECT_FOCUS_REQUEST_EXPIRED", status_code=409)
        latest = await self.cache.get(async_skill_latest_user_turn_key(user_id, chat_id))
        if latest != pending.get("message_id"):
            # Which turn replaced the pending request's turn (TASK-8904 stale activation on dev).
            logger.warning(
                "Project focus activation stale (hashed): latest_turn=%s pending_turn=%s activation=%s",
                _turn_tag(latest), _turn_tag(pending.get("message_id")), _turn_tag(request_id),
            )
            raise ProjectWriteAuthorizationError("PROJECT_FOCUS_REQUEST_STALE", status_code=409)
        await self.authorization._require_chat_access(user_id, chat_id, pending.get("team_id"))
        project, _ = await self.authorization._require_project_access(
            user_id, pending["project_id"], pending.get("team_id"), write=False,
        )
        if require_completed_countdown:
            settings = await self.authorization.directus_service.project.get_project_settings(
                pending["project_id"], user_id, team_id=pending.get("team_id"),
            )
            if project.get("archived") or settings and settings.get("auto_selection") is False:
                raise ProjectWriteAuthorizationError("PROJECT_FOCUS_SELECTION_DISABLED", status_code=409)
            if project_focus_activation_policy(settings) != pending.get("activation_policy", "delayed"):
                raise ProjectWriteAuthorizationError("PROJECT_FOCUS_SELECTION_DISABLED", status_code=409)
            if pending.get("activation_policy") == "approval":
                if await self.cache.get(self.approval_key(user_id, chat_id, request_id)) != request_id:
                    raise ProjectWriteAuthorizationError("PROJECT_FOCUS_APPROVAL_REQUIRED", status_code=409)
                return pending
            activate_at = pending.get("activate_at")
            if not isinstance(activate_at, (int, float)) or time.time() < activate_at:
                raise ProjectWriteAuthorizationError("PROJECT_FOCUS_COUNTDOWN_PENDING", status_code=409)
        return pending

    @staticmethod
    def pending_event(pending: dict[str, Any]) -> dict[str, Any]:
        event = {
            "chat_id": pending["chat_id"],
            "focus_id": PROJECT_FOCUS_PREFIX + pending["project_id"],
            "embed_id": pending["request_id"],
            "expires_at": pending["activate_at"] if pending.get("activation_policy") == "delayed" else pending["expires_at"],
            "activation_policy": pending.get("activation_policy", "delayed"),
        }
        if pending.get("selected_specialist"):
            event["selected_specialist"] = pending["selected_specialist"]
        if pending.get("selected_specialists"):
            event["selected_specialists"] = pending["selected_specialists"]
        return event
