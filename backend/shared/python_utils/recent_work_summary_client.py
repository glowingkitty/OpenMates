"""Transient internal HTTP IPC; never falls back to Redis/durable chat decryption."""

from __future__ import annotations

import json
import logging
import os
import ssl
import time

import certifi
import httpx

from backend.shared.python_utils import turn_timeline
from backend.shared.python_utils.recent_work_summary_cache import RecentChatSummary, SummarySource, PRIVATE_CONTEXT_FIELDS

PRIVATE_ASYNC_TOOL_RESULT_PLACEHOLDER = (
    "Private Project tool content is unavailable. Tell the user the file result could not be read; "
    "do not infer its contents."
)

logger = logging.getLogger(__name__)


def history_field(message: object, name: str) -> object:
    """One field of a history message, whether a message model or its dict form."""
    return message.get(name) if isinstance(message, dict) else getattr(message, name, None)


def override_safe_message_dicts(history: list) -> list[dict]:
    """An async tool event is data, even though its transport role is user."""
    return [{"role": "tool" if history_field(message, "sender_name") == "async_tool_result"
             else history_field(message, "role"), "content": history_field(message, "content")}
            for message in history]


def restore_async_tool_completion_message(request: object, transient: dict) -> None:
    """Restore IPC-only tool history in memory and mark it for safe serialization."""
    if not getattr(request, "is_async_skill_continuation", False):
        return
    history = getattr(request, "message_history", None)
    if not history:
        return
    entries = transient.get("async_tool_history")
    entries = list(entries[:20]) if isinstance(entries, list) else []
    completion = transient.get("async_tool_completion")
    if isinstance(completion, dict) and completion.get("task_id") == getattr(request, "async_skill_task_id", None):
        entries.append({"index": len(history) - 1, "content": completion.get("message")})
    restored = []
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        index, content = entry.get("index"), entry.get("content")
        if (not isinstance(index, int) or isinstance(index, bool)
                or not 0 <= index < len(history) or not isinstance(content, str) or not content):
            continue
        message = history[index]
        if (getattr(message, "sender_name", None) == "async_tool_result"
                and message.content == PRIVATE_ASYNC_TOOL_RESULT_PLACEHOLDER):
            message.content = content
            restored.append({"index": index, "content": content,
                             "message_id": getattr(message, "message_id", None)})
    # A placeholder left in history makes the model say the file result could not
    # be read. Never silent: name the task and counts (no content, no ids of files).
    unresolved = sum(1 for message in history
                     if getattr(message, "sender_name", None) == "async_tool_result"
                     and message.content == PRIVATE_ASYNC_TOOL_RESULT_PLACEHOLDER)
    if unresolved:
        logger.warning(
            "Private async tool results unresolved in continuation %s: %d placeholder(s), "
            "%d history entr(ies) handed over, completion %s",
            getattr(request, "async_skill_task_id", None), unresolved, len(entries),
            "present" if isinstance(completion, dict) else "missing",
        )
    setattr(request, "_private_async_tool_history", restored)


PRIVATE_HANDOFF_BUDGET_BYTES = 195_000  # below the 200 KB transient store limit


def private_async_tool_history_for_handoff(request: object, sealed_fields: dict) -> list[dict]:
    """Carry restored Project file results across a same-turn barrier checkpoint.

    The checkpoint's request copy serializes these results as placeholders, so
    without this list a resumed turn tells the user the files could not be read.
    Oldest results expire first when the handoff would exceed its size limit.
    """
    project_id = (getattr(request, "active_project_focus", None) or {}).get("project_id")
    markers = getattr(request, "_private_async_tool_history", None) or []
    history = [{"index": marker["index"], "content": marker["content"], "project_id": project_id}
               for marker in markers[-20:]
               if isinstance(marker, dict) and isinstance(marker.get("index"), int)
               and isinstance(marker.get("content"), str) and marker["content"]]
    if not history:
        return []
    if not isinstance(project_id, str) or not project_id:
        logger.warning("Private Project tool results dropped from same-turn checkpoint: "
                       "%d result(s) without an active Project binding", len(history))
        return []
    while history:
        size = len(json.dumps({**sealed_fields, "async_tool_history": history},
                              ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode())
        if size <= PRIVATE_HANDOFF_BUDGET_BYTES:
            return history
        history.pop(0)
        logger.warning("Expired an older private Project tool result from the same-turn "
                       "checkpoint (%d byte budget, %d result(s) kept)",
                       PRIVATE_HANDOFF_BUDGET_BYTES, len(history))
    return history


def rebind_private_async_tool_history_after_compression(request: object, compressed_history: list) -> list:
    """Keep private file results available to the answer model, only in RAM."""
    from backend.core.api.app.schemas.chat import AIHistoryMessage

    original_history = getattr(request, "message_history", []) or []
    rebound = []
    for marker in getattr(request, "_private_async_tool_history", [])[:20]:
        index, content = marker.get("index"), marker.get("content")
        if (not isinstance(index, int) or isinstance(index, bool)
                or not 0 <= index < len(original_history) or not isinstance(content, str)):
            continue
        original = original_history[index]
        if getattr(original, "sender_name", None) != "async_tool_result":
            continue
        message_id = marker.get("message_id") or getattr(original, "message_id", None)
        match = next((position for position, message in enumerate(compressed_history)
                      if getattr(message, "sender_name", None) == "async_tool_result"
                      and message_id and getattr(message, "message_id", None) == message_id), None)
        if match is None:
            compressed_history.append(AIHistoryMessage(
                role="user", sender_name="async_tool_result", message_id=message_id,
                content=content, created_at=getattr(original, "created_at", 0),
            ))
            match = len(compressed_history) - 1
        else:
            compressed_history[match].content = content
        rebound.append({"index": match, "content": content, "message_id": message_id})
    setattr(request, "_private_async_tool_history", rebound)
    return compressed_history


def authoritative_context_turn_id(request: object) -> str:
    """Use only a successful API-memory restoration, never client turn metadata."""
    return getattr(request, "_authoritative_context_turn_id", None) or request.message_id


_ASYNC_HANDOFF_CAPABILITY = object()


def bind_verified_async_handoff_delivery(request: object, execution_task_id: str) -> None:
    """Bind runtime-only IPC authority after the durable delivery claim succeeds."""
    object.__setattr__(request, "_verified_async_handoff_delivery_task_id", execution_task_id)
    object.__setattr__(request, "_verified_async_handoff_capability", _ASYNC_HANDOFF_CAPABILITY)


def recent_work_authority_task_id(request: object, execution_task_id: str) -> str:
    """Use the live active-task owner after a verified same-turn resume claim."""
    if (getattr(request, "is_async_skill_continuation", False)
            and getattr(request, "same_turn_batch_id", None)
            and getattr(request, "_verified_same_turn_delivery_task_id", None) == execution_task_id):
        return execution_task_id
    if (getattr(request, "is_async_skill_continuation", False)
            and getattr(request, "_verified_async_handoff_delivery_task_id", None) == execution_task_id
            and getattr(request, "_verified_async_handoff_capability", None) is _ASYNC_HANDOFF_CAPABILITY):
        return execution_task_id
    resolve = getattr(request, "resolved_recovery_inference_task_id", None)
    return (getattr(request, "_focus_authority_task_id", None)
            or (resolve() if callable(resolve) else None) or execution_task_id)


def bind_restored_context_turn(request: object, restored: dict) -> None:
    """Runtime-only authority: this marker is emitted solely by the IPC opener."""
    setattr(request, "_authoritative_context_turn_id", restored.get("_authoritative_context_turn_id"))


async def mint_response_summary_completion(request: object, task_id: str,
                                          *, client: RecentWorkSummaryClient | None = None) -> None:
    """Bind memory-only postprocessing authority before final delivery clears a turn."""
    if any(getattr(request, flag, False) for flag in ("is_external", "is_incognito", "is_anonymous")):
        return
    revision = f"{task_id}:{getattr(request, 'assistant_response_source_revision', 1)}"
    ticket = await (client or RecentWorkSummaryClient()).mint_completion(
        owner_id=request.user_id, chat_id=request.chat_id, task_id=recent_work_authority_task_id(request, task_id), revision=revision,
        turn_id=authoritative_context_turn_id(request),
    )
    # Private, non-model fields stay out of model_dump/Celery result serialization.
    if ticket:
        setattr(request, "_recent_summary_completion_ticket", ticket)
        setattr(request, "_recent_summary_revision", revision)


async def write_response_summary_completion(request: object, task_id: str, summary: str | None,
                                           *, client: RecentWorkSummaryClient | None = None) -> bool:
    """Write only a newly generated final summary, preserving its completion anchor."""
    ticket = getattr(request, "_recent_summary_completion_ticket", None)
    revision = getattr(request, "_recent_summary_revision", None)
    if not ticket or not revision or not isinstance(summary, str) or not summary.strip():
        return False
    project = getattr(request, "active_project_focus", None) or {}
    return await (client or RecentWorkSummaryClient()).write(
        owner_id=request.user_id, chat_id=request.chat_id, task_id=recent_work_authority_task_id(request, task_id),
        revision=revision, text=summary,
        project_id=project.get("project_id") or project.get("id"), completion_ticket=ticket,
    )


CONTEXT_HANDOFF_TIMEOUT_SECONDS = 20.0



_TLS_CONTEXT: ssl.SSLContext | None = None


def _tls_context() -> ssl.SSLContext:
    """One CA-verifying TLS context per process.

    A new httpx client otherwise loads the CA bundle each time, which is CPU
    work on the event loop for every summary call of a turn.
    """
    global _TLS_CONTEXT
    if _TLS_CONTEXT is None:
        _TLS_CONTEXT = ssl.create_default_context(cafile=certifi.where())
    return _TLS_CONTEXT

class RecentWorkSummaryClient:
    """Worker-facing runtime IPC. Errors are optional cache misses without logging."""

    def __init__(self, *, base_url: str | None = None, token: str | None = None,
                 transport: httpx.AsyncBaseTransport | None = None):
        self._base_url = (base_url or os.getenv("INTERNAL_API_BASE_URL", "http://api:8000")).rstrip("/")
        self._token = token or os.getenv("INTERNAL_API_SHARED_TOKEN", "")
        self._transport = transport

    async def _post(self, path: str, payload: dict) -> dict | None:
        summary_trace = turn_timeline.enabled() and path in {"active", "completion", "write", "read"}
        if not self._token:
            if summary_trace:
                logger.info("Recent-work summary route=%s status=unconfigured", path)
            return None
        # A private context handoff carries required turn content (Project file results).
        # It waits longer than an optional summary call, and a miss is never silent:
        # the turn would otherwise tell the user the files could not be read.
        handoff = path.startswith("context/")
        try:
            async with httpx.AsyncClient(transport=self._transport,
                                         timeout=CONTEXT_HANDOFF_TIMEOUT_SECONDS if handoff else 5.0,
                                         trust_env=False, verify=_tls_context()) as client:
                response = await client.post(
                    f"{self._base_url}/internal/recent-work/{path}", json=payload,
                    headers={"X-Internal-Service-Token": self._token},
                )
                status_code = response.status_code
                if status_code != 200:
                    if summary_trace:
                        logger.info("Recent-work summary route=%s status=%d", path, status_code)
                    if handoff:
                        logger.warning("Private context %s refused with status %s", path, status_code)
                    return None
                result = response.json()
                if summary_trace and isinstance(result, dict):
                    summaries = result.get("summaries")
                    logger.info("Recent-work summary route=%s status=200 stored=%s sources=%d",
                                path, result.get("stored") is True,
                                len(summaries) if isinstance(summaries, list) else 0)
                return result if isinstance(result, dict) else None
        except Exception as error:  # IPC miss stays a cache miss; diagnostics are logged by type only.
            if summary_trace:
                logger.info("Recent-work summary route=%s category=%s", path, type(error).__name__)
            if handoff:
                logger.warning("Private context %s unavailable: %s", path, type(error).__name__)
            return None

    async def seal_context(self, *, owner_id: str, chat_id: str, turn_id: str,
                           request_id: str, fields: dict) -> str | None:
        result = await self._post("context/seal", {
            "owner_id": owner_id, "current_chat_id": chat_id, "task_id": request_id,
            "turn_id": turn_id, "request_id": request_id, "fields": fields,
        })
        reference = result.get("reference") if result else None
        return reference if isinstance(reference, str) else None

    async def open_context(self, *, owner_id: str, chat_id: str, turn_id: str,
                           request_id: str, reference: str) -> dict | None:
        result = await self._post("context/open", {
            "owner_id": owner_id, "current_chat_id": chat_id, "task_id": request_id,
            "turn_id": turn_id, "request_id": request_id, "reference": reference,
        })
        fields = result.get("fields") if result else None
        return fields if isinstance(fields, dict) and not set(fields) - PRIVATE_CONTEXT_FIELDS else None

    async def release_context(self, *, owner_id: str, chat_id: str, turn_id: str,
                              request_id: str, reference: str) -> bool:
        result = await self._post("context/release", {
            "owner_id": owner_id, "current_chat_id": chat_id, "task_id": request_id,
            "turn_id": turn_id, "request_id": request_id, "reference": reference,
        })
        return bool(result and result.get("released"))

    async def mark_active(self, *, owner_id: str, chat_id: str, task_id: str, turn_id: str,
                          summary: str | None = None, summary_version: int | None = None, active_goal: str | None = None) -> bool:
        result = await self._post("active", {"owner_id": owner_id, "current_chat_id": chat_id,
            "task_id": task_id, "turn_id": turn_id, "summary": summary, "summary_version": summary_version, "active_goal": active_goal})
        return bool(result and result.get("stored") is True)

    async def write(
        self, *, owner_id: str, chat_id: str, task_id: str, revision: str,
        text: str, project_id: str | None = None, active: bool = False,
        assistant_completed_at: float | None = None,
        completion_ticket: str | None = None,
    ) -> bool:
        result = await self._post("write", {
            "owner_id": owner_id, "current_chat_id": chat_id, "task_id": task_id,
            "revision": revision, "text": text[:4_000], "project_id": project_id,
            "active": active, "assistant_completed_at": assistant_completed_at,
            "completion_ticket": completion_ticket,
        })
        return bool(result and result.get("stored") is True)

    async def mint_completion(self, *, owner_id: str, chat_id: str, task_id: str,
                              revision: str, turn_id: str) -> str | None:
        result = await self._post("completion", {
            "owner_id": owner_id, "current_chat_id": chat_id, "task_id": task_id,
            "revision": revision, "turn_id": turn_id,
        })
        ticket = result.get("ticket") if result else None
        return ticket if isinstance(ticket, str) else None

    async def read(
        self, *, owner_id: str, current_chat_id: str, task_id: str,
        authorized_chat_ids: list[str] | None = None, current_project_id: str | None = None,
        project_scope_only: bool = False,
    ) -> list[RecentChatSummary]:
        payload = {
            "owner_id": owner_id, "current_chat_id": current_chat_id, "task_id": task_id,
            "current_project_id": current_project_id,
        }
        if authorized_chat_ids is not None:
            payload["authorized_chat_ids"] = authorized_chat_ids[:128]
        if project_scope_only:
            payload["project_scope_only"] = True
        result = await self._post("read", payload)
        if not result or not isinstance(result.get("summaries"), list):
            return []
        summaries = []
        try:
            for item in result["summaries"][:24]:
                source = SummarySource(**item["source"])
                if (source.owner_id != owner_id or not source.chat_id or source.chat_id == current_chat_id
                        or authorized_chat_ids is not None and source.chat_id not in authorized_chat_ids
                        or project_scope_only and source.project_id != current_project_id
                        or not source.revision or source.expires_at <= time.time()):
                    continue
                if isinstance(item["text"], str):
                    summaries.append(RecentChatSummary(source, item["text"][:4_000]))
        except (KeyError, TypeError, ValueError):
            return []
        return summaries


async def seal_private_context_payload(payload: dict, *, request_id: str,
                                       client: RecentWorkSummaryClient | None = None, ensure_turn_binding: bool = False) -> dict:
    """Remove private bodies before any durable queue/cache boundary; fail closed."""
    result = dict(payload)
    fields = {key: result.pop(key) for key in PRIVATE_CONTEXT_FIELDS if result.get(key)}
    for key in PRIVATE_CONTEXT_FIELDS:
        result.pop(key, None)
    if not fields and not ensure_turn_binding:
        return result
    reference = await (client or RecentWorkSummaryClient()).seal_context(
        owner_id=result.get("user_id", ""), chat_id=result.get("chat_id", ""),
        turn_id=result.get("message_id", ""), request_id=request_id, fields=fields,
    )
    if not reference:
        raise RuntimeError("Transient private context handoff unavailable")
    result["agentic_context_ref"] = reference
    result["agentic_context_request_id"] = request_id
    result["agentic_context_turn_id"] = result.get("message_id")
    return result


async def restore_private_context_payload(payload: dict,
                                          *, client: RecentWorkSummaryClient | None = None) -> dict:
    """Optional memory-only read; a miss never recovers old documents from storage."""
    result = {key: value for key, value in payload.items()
              if key not in PRIVATE_CONTEXT_FIELDS and key != "_authoritative_context_turn_id"}
    reference = result.get("agentic_context_ref")
    if not reference:
        return result
    fields = await (client or RecentWorkSummaryClient()).open_context(
        owner_id=result.get("user_id", ""), chat_id=result.get("chat_id", ""),
        turn_id=result.get("agentic_context_turn_id") or result.get("message_id", ""), request_id=result.get("agentic_context_request_id", ""),
        reference=reference,
    )
    if fields is not None:
        result.update(fields)
        result["_authoritative_context_turn_id"] = result.get("agentic_context_turn_id") or result.get("message_id")
    return result


async def mark_response_summary_active(request: object, task_id: str,
                                       *, client: RecentWorkSummaryClient | None = None) -> bool:
    if any(getattr(request, flag, False) for flag in ("is_external", "is_incognito", "is_anonymous")):
        return False
    return await (client or RecentWorkSummaryClient()).mark_active(
        owner_id=request.user_id, chat_id=request.chat_id, task_id=recent_work_authority_task_id(request, task_id), turn_id=authoritative_context_turn_id(request),
        summary=getattr(request, "current_chat_summary", None),
        summary_version=getattr(request, "current_chat_summary_v", None),
        active_goal=(getattr(request, "current_user_content", None) or "")[:4000] or None)
