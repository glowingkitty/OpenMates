"""First-party authenticated Project consent completion; existing AI budgets apply."""

import asyncio
from typing import Any

import httpx
from fastapi import HTTPException

from backend.apps.ai.tasks.async_skill_continuation import dispatch_async_skill_continuation
from backend.core.api.app.services.project_focus_request_service import (
    ProjectFocusRequestService,
    project_specialist_selection,
)
from backend.core.api.app.services.project_focus_routing import validated_focus_candidates_for_project
from backend.core.api.app.services.project_write_authorization_service import ProjectWriteAuthorizationError
from backend.shared.python_utils.tracing.ws_span_helper import end_ws_handler_span, start_ws_handler_span


async def _approved_specialists(service, pending, payload, *, user_id, chat_id, directus_service):
    selection = project_specialist_selection(
        pending.get("selected_specialists") or [pending.get("selected_specialist")], pending["project_id"],
    )
    supplied = payload.get("specialist_documents")
    if len(selection) == 1 and supplied is None:
        supplied = [payload.get("specialist_document")]
    if not selection or not isinstance(supplied, list) or len(selection) != len(supplied):
        return []
    if any(not isinstance(document, dict) or any(document.get(field) != row[field]
           for field in ("focus_id", "item_id", "revision"))
           for row, document in zip(selection, supplied, strict=True)):
        return []
    current = await validated_focus_candidates_for_project(
        {"project_id": pending["project_id"], "focuses": [
            {**row, "description": row["title"]} for row in selection
        ]},
        directus_service=directus_service, user_id=user_id, team_id=pending.get("team_id"),
    )
    revisions = {(row["focus_id"], row["revision"]) for row in current}
    if any((row["focus_id"], row["revision"]) not in revisions for row in selection):
        return []
    resolved = await asyncio.gather(*(
        service.authorization.validate_specialist_context(
            user_id=user_id, chat_id=chat_id, focus_id=row["focus_id"],
            instruction=document.get("document"), item_revision=row["revision"], require_accepted=False,
        )
        for row, document in zip(selection, supplied, strict=True)
    ))
    if sum(len(context["instruction"]) for context in resolved) > 60_000:
        return []
    return [{**context, "title": row["title"]} for row, context in zip(selection, resolved, strict=True)]


async def handle_project_focus_decision(
    *, websocket: Any, manager: Any, cache_service: Any, directus_service: Any,
    user_id: str, device_fingerprint_hash: str, payload: dict[str, Any],
    user_otel_attrs: dict | None = None,
) -> None:
    _otel_span, _otel_token = start_ws_handler_span("project_focus_decision", user_id, payload, user_otel_attrs)
    try:
        chat_id, request_id, accepted = payload.get("chat_id"), payload.get("request_id"), payload.get("accepted")
        if not isinstance(chat_id, str) or not isinstance(request_id, str) or type(accepted) is not bool:
            await websocket.send_json({"type": "project_focus_decision_error", "payload": {"code": "invalid_decision"}})
            return
        service = ProjectFocusRequestService(cache_service, directus_service)
        try:
            if not manager.can_execute_project_file_job(user_id, device_fingerprint_hash, chat_id):
                raise ProjectWriteAuthorizationError("PROJECT_EXECUTOR_NOT_READY")
            pending = await service.require_pending(user_id=user_id, chat_id=chat_id, request_id=request_id,
                                                    require_completed_countdown=accepted)
            if accepted:
                focus = await service.authorization.get_active_focus(user_id=user_id, chat_id=chat_id)
                if not focus or focus.get("project_id") != pending["project_id"] or focus.get("team_id") != pending.get("team_id"):
                    raise ProjectWriteAuthorizationError("PROJECT_FOCUS_REQUIRED")
            specialists = []
            if accepted and pending.get("selected_specialist"):
                try:
                    specialists = await asyncio.wait_for(_approved_specialists(
                        service, pending, payload, user_id=user_id, chat_id=chat_id,
                        directus_service=directus_service,
                    ), timeout=1.5)
                except (ProjectWriteAuthorizationError, HTTPException, httpx.HTTPError, TimeoutError, ValueError):
                    specialists = []
            consumed = await service.consume_decision(user_id=user_id, chat_id=chat_id,
                                                      request_id=request_id, accepted=accepted)
            if not isinstance(consumed, dict) or consumed.get("request_id") != request_id:
                raise ProjectWriteAuthorizationError("PROJECT_FOCUS_REQUEST_EXPIRED", status_code=409)
            if specialists:
                try:
                    await service.authorization.accept_specialist_focus(
                        user_id=user_id, chat_id=chat_id, focus_id=specialists[0]["focus_id"],
                        request_id=request_id,
                        **({"additional_focus_ids": [row["focus_id"] for row in specialists[1:]]}
                           if len(specialists) > 1 else {}),
                    )
                except ProjectWriteAuthorizationError:
                    specialists = []
            await dispatch_async_skill_continuation(
                cache_service=cache_service,
                async_task_id=pending["continuation_id"],
                completed_results=[{"project_id": pending["project_id"], "access_granted": accepted,
                                    "message": "Project focus activated." if accepted else "User declined Project access. Do not ask again in this turn or access its files."}],
                project_focus_documents=[{"item_id": row["item_id"], "revision": row["item_revision"],
                                          "document": row["instruction"]} for row in specialists] or None,
                selected_specialist_focus_id=specialists[0]["focus_id"] if specialists else None,
                selected_specialist_title=specialists[0]["title"] if specialists else None,
                **({"selected_specialist_catalog": [
                    {"id": row["item_id"], "revision": row["item_revision"], "title": row["title"], "summary": ""}
                    for row in specialists
                ]} if len(specialists) > 1 else {}),
            )
            await websocket.send_json({"type": "project_focus_decision_confirmed", "payload": {"chat_id": chat_id, "request_id": request_id}})
            if specialists:
                await websocket.send_json({"type": "focus_mode_activated", "payload": {
                    "chat_id": chat_id, "focus_id": specialists[0]["focus_id"],
                    "focus_mode_name": ", ".join(row["title"] for row in specialists),
                }})
        except ProjectWriteAuthorizationError as exc:
            await websocket.send_json({"type": "project_focus_decision_error", "payload": {"chat_id": chat_id, "request_id": request_id, "code": exc.code}})
    finally:
        end_ws_handler_span(_otel_span, _otel_token)
