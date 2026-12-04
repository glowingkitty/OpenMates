"""Run Project file tools inline in the chat's hosted E2B sandbox (users who allowed E2B only)."""

from __future__ import annotations

import asyncio
import logging
import time
import uuid
from typing import Any, Optional

from fastapi import HTTPException
from kombu.exceptions import OperationalError

from backend.apps.ai.processing.project_edit_prefetch import take_named_update_attach
from backend.apps.ai.processing.project_file_tools import requests_project_ocr
from backend.apps.ai.processing.project_folder_scope import ProjectSearchScope
from backend.apps.ai.processing.project_sandbox_gate import sandbox_applies_to_project
from backend.apps.ai.processing.project_transcription_intent import requests_project_transcription
from backend.core.api.app.services.project_sandbox_service import (
    ProjectSandboxService,
    ProjectSandboxUnavailable,
    log_project_edit_stage,
)
from backend.core.api.app.services.project_sandbox_writeback import commit_revisions
from backend.core.api.app.services.project_write_authorization_service import (
    ProjectWriteAuthorizationError,
    ProjectWriteAuthorizationService,
)
from backend.shared.providers.e2b_project_sandbox import ProjectSandboxError

logger = logging.getLogger(__name__)


# Operations the sandbox runs itself (openmates-sandbox-host `/v1/op`). Others, such as
# `commit` (a Project Timeline commit), keep the device path (projects.sandbox.jobs).
SANDBOX_OPERATIONS = frozenset(
    {"list", "search", "read_text", "create_file", "update_file", "rename_file", "delete_file",
     "load_media", "edit_video", "ocr_file", "transcribe_media"}
)


async def run_project_tool_in_sandbox(
    *, request_data: Any, operation: str, operation_arguments: dict, dispatch_focus: dict,
    cache_service: Any, directus_service: Any, log_prefix: str,
    secrets_manager: Any = None, sandbox_service: Optional[ProjectSandboxService] = None,
    head_loader: Any = None, prefetch_only: bool = False, folder_decision_model: str | None = None,
) -> Optional[dict]:
    """Return the model-facing tool result, or None when the device path must handle the operation."""
    if operation not in SANDBOX_OPERATIONS:
        return None
    user_id, chat_id = request_data.user_id, request_data.chat_id
    if not await sandbox_applies_to_project(user_id=user_id, focus=dispatch_focus,
                                            directus_service=directus_service, log_prefix=log_prefix):
        return None
    project_id = str(dispatch_focus["project_id"])
    team_id = dispatch_focus.get("team_id")
    service = sandbox_service or ProjectSandboxService(cache_service, directus_service,
                                                       secrets_manager=secrets_manager)
    operation_id = str(uuid.uuid4())
    logger.info("%s [project_edit] trace=%s operation=%s", log_prefix, operation_id, operation)
    target = operation_arguments.get("path") if operation in {
        "read_text", "update_file", "create_file", "load_media", "ocr_file", "transcribe_media",
    } else None
    deriving_text = operation in {"ocr_file", "transcribe_media"}
    if (operation == "load_media" or deriving_text) and (not isinstance(target, str) or not target.strip()):
        return {"status": "rejected", "operation": operation, "reason": "Give the exact Project-relative media path."}
    latest = getattr(request_data, "current_user_content", None)
    query = operation_arguments.get("query")
    search_scope: ProjectSearchScope | None = None
    if (operation == "search" and operation_arguments.get("target") == "content"
            and operation_arguments.get("path") in (None, "", ".")
            and folder_decision_model and isinstance(query, str) and query):
        search_scope = ProjectSearchScope(
            query=f"{query}\n{latest}" if isinstance(latest, str) else query,
            model_id=folder_decision_model,
        )
    if operation == "ocr_file" and not requests_project_ocr(latest):
        return {"status": "rejected", "operation": operation, "code": "ocr_request_required",
                "path": target, "next_step": "Explicitly ask for OCR on the selected file."}
    if operation == "transcribe_media" and not requests_project_transcription(latest):
        return {"status": "rejected", "operation": operation, "code": "transcription_request_required",
                "path": target, "next_step": "Explicitly ask to transcribe the selected recording."}
    try:
        activity = {"active_seconds": 300} if operation == "edit_video" or deriving_text else {}
        scope_args = {"search_scope": search_scope} if search_scope is not None else {}
        attach_task = getattr(request_data, "_project_warm_attach", None)
        if prefetch_only and operation == "read_text" and attach_task is not None:
            request_data._project_warm_attach = None
            if attach_task.done() and not attach_task.cancelled() and attach_task.exception() is None:
                prepared = attach_task.result()
                if prepared is not None:
                    scope_args["prepared_attach"] = prepared
        if operation == "update_file":
            prepared = take_named_update_attach(request_data, dispatch_focus, operation_arguments)
            if prepared is not None:
                # The service rechecks the live record, lease and lifetime before reuse.
                scope_args["prepared_attach"] = prepared
        handle = await service.ensure_ready(user_id=user_id, chat_id=chat_id, project_id=project_id,
                                            team_id=team_id,
                                            target_path=target if isinstance(target, str) else None,
                                            trace_id=operation_id, **activity, **scope_args)
    except ProjectSandboxUnavailable as exc:
        cause = exc.__cause__
        logger.warning("%s Project sandbox unavailable: %s (%s)", log_prefix, exc.reason,
                       getattr(cause, "detail", None) or getattr(cause, "code", None) or "no detail")
        return None
    except (ProjectSandboxError, HTTPException) as exc:
        logger.warning("%s Project sandbox setup failed: %s", log_prefix,
                       getattr(exc, "code", None) or getattr(exc, "status_code", "error"))
        return None
    started = time.monotonic()
    try:
        if operation == "load_media":
            from backend.apps.ai.processing.project_media_loading import load_project_media
            result = await load_project_media(
                client=handle.client, path=target, user_id=user_id, project_id=project_id, team_id=team_id,
                directus=directus_service, secrets_manager=secrets_manager, head_loader=head_loader,
            )
            answer = {"result": result}
        elif operation == "edit_video":
            from backend.core.api.app.services.project_media_writeback import edit_project_video

            result = await edit_project_video(
                handle=handle, arguments=operation_arguments, user_id=user_id, chat_id=chat_id,
                project_id=project_id, team_id=team_id, directus=directus_service, cache=cache_service,
                secrets_manager=secrets_manager, head_loader=head_loader,
            )
            # The sealed link is durable. Refresh it in the warm sandbox without
            # loading the new binary body.
            try:
                await service._sync_in(user_id, project_id, team_id, handle.client, result["path"], operation_id)
            except (ProjectSandboxError, ProjectSandboxUnavailable, HTTPException) as exc:
                logger.info("%s Project video link will refresh on reopening (%s)", log_prefix, type(exc).__name__)
            answer = {"result": result}
        elif deriving_text:
            from backend.apps.ai.processing.project_media_loading import load_project_media

            policy = await ProjectWriteAuthorizationService(directus_service, cache_service)._current_write_decision(
                user_id=user_id, chat_id=chat_id, project_id=project_id, team_id=team_id,
            )
            if policy["write_mode"] != "apply_and_show":
                raise ProjectSandboxError("extracted_text_needs_project_write_permission")
            options = {}
            if operation == "ocr_file":
                page = operation_arguments.get("page", 1)
                language = operation_arguments.get("language", "eng")
                if type(page) is not int or not 1 <= page <= 2000 or language not in ("eng", "deu"):
                    raise ProjectSandboxError("invalid_ocr_options")
                options = {"page": page, "language": language}
                endpoint, timeout, allowed_types = "/v1/ocr-file", 35, frozenset({"image", "pdf"})
            else:
                endpoint, timeout, allowed_types = "/v1/transcribe-file", 125, frozenset({"audio", "video"})
            loaded = await load_project_media(
                client=handle.client, path=target, user_id=user_id, project_id=project_id, team_id=team_id,
                directus=directus_service, secrets_manager=secrets_manager, head_loader=head_loader,
                allowed_types=allowed_types,
            )
            answer = await handle.client.call(
                endpoint, {
                    "path": target, "operation_id": operation_id, **options,
                    "revision": loaded.get("revision"), "embed_id": loaded.get("embed_id"),
                },
                timeout=timeout,
            )
        else:
            if search_scope is not None and search_scope.folder is not None:
                operation_arguments = {**operation_arguments, "path": search_scope.folder}
            answer = await handle.client.call(
                "/v1/op", {"operation": operation, "arguments": {**operation_arguments, "operation_id": operation_id}},
                timeout=300.0,
            )
    except (ProjectSandboxError, ProjectWriteAuthorizationError, HTTPException) as exc:
        code = exc.code if isinstance(exc, (ProjectSandboxError, ProjectWriteAuthorizationError)) else "media_storage_unavailable"
        logger.warning("%s Project sandbox operation failed: %s", log_prefix, code)
        if operation == "edit_video":
            return {"status": "rejected", "operation_id": operation_id, "operation": operation,
                    "path": operation_arguments.get("output_path"), "code": code,
                    "next_step": "Check the selected clip paths, cuts and Project write permissions, then retry."}
        if operation == "ocr_file":
            return {"status": "rejected", "operation_id": operation_id, "operation": operation,
                    "path": target, "code": code,
                    "next_step": "Check the image or PDF path, page and Project write permissions, then retry."}
        if operation == "transcribe_media":
            return {"status": "rejected", "operation_id": operation_id, "operation": operation,
                    "path": target, "code": code,
                    "next_step": "Check Project write permissions and use an audio or video file up to three minutes."}
        return {"status": "rejected", "operation_id": operation_id, "operation": operation,
                "reason": "Project sandbox operation failed.", "code": code}
    log_project_edit_stage(operation_id, "apply" if operation == "update_file" else operation, started)
    result = answer.get("result") if isinstance(answer.get("result"), dict) else {}
    write_back = None
    revisions = answer.get("revisions") or []
    if revisions:
        started = time.monotonic()
        outcome = await commit_revisions(
            handle, revisions, user_id=user_id, chat_id=chat_id, project_id=project_id, team_id=team_id,
            operation_id=operation_id, directus_service=directus_service, cache_service=cache_service,
            head_loader=head_loader)
        write_back = outcome.summary()
        log_project_edit_stage(operation_id, "writeback", started)
    await service.touch(user_id=user_id, chat_id=chat_id, project_id=project_id, trace_id=operation_id)
    envelope = {**result, "operation_id": operation_id, "operation": operation,
                "status": result.get("status", "completed")}
    if search_scope is not None and search_scope.folder is not None:
        envelope["scope"] = search_scope.folder
    if write_back is not None:
        envelope["write_back"] = write_back
        if outcome.conflicts or outcome.rejected:
            envelope["status"] = "partial" if outcome.committed or outcome.merged else "rejected"
    if operation == "update_file" and envelope["status"] == "rejected" and isinstance(target, str):
        envelope["path"] = target
        if envelope.get("code") in {"invalid_patch", "stale_base", "patch_does_not_apply"} or write_back is not None:
            envelope["next_step"] = "Read the current file revision and retry the patch with its latest context."
    activation_id = dispatch_focus.get("activation_id")
    if handle.has_deferred_files and not prefetch_only and isinstance(activation_id, str) and activation_id:
        from backend.core.api.app.tasks.celery_config import app

        try:
            await asyncio.to_thread(app.send_task, "project_sandbox.hydrate_remaining", kwargs={
                "user_id": user_id, "chat_id": chat_id, "project_id": project_id,
                "sandbox_id": handle.sandbox_id, "activation_id": activation_id,
            }, queue="persistence", expires=60, retry=False)
        except (OperationalError, OSError) as exc:
            logger.info("%s Could not queue Project background hydration (%s)", log_prefix, type(exc).__name__)
    return envelope
