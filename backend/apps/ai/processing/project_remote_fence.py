"""Run a closed Project fence over the existing authenticated machine job lane."""

from __future__ import annotations

import asyncio
import time
import uuid
from typing import Any

from backend.core.api.app.services.project_file_operation_service import (
    ProjectFileOperationError,
    ProjectFileOperationService,
)
from backend.core.api.app.services.project_write_authorization_service import (
    ProjectWriteAuthorizationService,
)

_INLINE_WAIT_SECONDS = 12.0
_POLL_INTERVAL_SECONDS = 0.2
_FOCUS_FIELDS = ("project_id", "team_id", "focus_id_hash", "activation_id")


async def run_remote_fence_operation(
    request_data: Any, focus: dict[str, Any], operation: str, arguments: dict[str, Any], *,
    cache_service: Any, directus_service: Any,
) -> dict[str, Any]:
    """Route to the exact Focus and machine. A delayed write is explicitly pending."""
    if operation not in {"read_text", "create_file", "update_file"}:
        return {"status": "rejected", "code": "unsupported_operation"}
    user_id, chat_id = request_data.user_id, request_data.chat_id
    source_id = focus["source_id"]
    active = await ProjectWriteAuthorizationService(directus_service, cache_service).get_active_focus(
        user_id=user_id, chat_id=chat_id,
    )
    if (not active or not focus.get("activation_id") or not focus.get("focus_id_hash")
            or any(active.get(field) != focus.get(field) for field in _FOCUS_FIELDS)):
        return {"status": "rejected", "code": "project_focus_changed"}
    source = await directus_service.project.get_source(
        str(active["project_id"]), user_id, source_id, team_id=active.get("team_id"),
    )
    capability = "read" if operation == "read_text" else "write_request"
    if not source or source.get("status") == "revoked" or capability not in (source.get("capabilities") or ()):
        return {"status": "rejected", "code": "source_unavailable"}

    # Same daemon, claim, encrypted relay, approval and proposal-digest gates
    # as a model-requested file operation. The stream receives metadata only.
    operations = ProjectFileOperationService(cache_service)
    operation_id = str(uuid.uuid4())
    try:
        await operations.create_operation(
            user_id=user_id, chat_id=chat_id, project_focus={**active, "source_id": source_id},
            operation=operation, arguments=arguments,
            continuation_task_id=f"project-fence:{operation_id}",
            message_id=request_data.message_id, operation_id=operation_id,
        )
        until = time.monotonic() + _INLINE_WAIT_SECONDS
        while True:
            job = await operations.get_job(user_id=user_id, operation_id=operation_id)
            if job["state"] == "COMPLETED":
                return {"status": job["result_status"], "expected_base": job.get("fence_expected_base"),
                        "code": job.get("fence_error_code")}
            if job["state"] == "AWAITING_APPROVAL":
                return {"status": "pending", "code": "approval_required"}
            if job.get("last_wait_reason") == "source_offline":
                return {"status": "pending", "code": "source_offline"}
            remaining = until - time.monotonic()
            if remaining <= 0:
                return {"status": "pending", "code": "machine_result_pending"}
            await asyncio.sleep(min(remaining, _POLL_INTERVAL_SECONDS))
    except ProjectFileOperationError as error:
        return {"status": "rejected", "code": error.code}
