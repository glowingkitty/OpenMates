# backend/core/api/app/routes/tasks_api.py
#
# External API endpoints for polling the status of long-running tasks.
# This router provides a unified endpoint for tracking asynchronous skill execution.
#
# Architecture:
# - Long-running skills (like image generation) return a task_id and embed_id
# - Clients poll this endpoint to check task status
# - When completed, the result includes embed_id and file metadata
# - Files are downloaded via GET /v1/embeds/{embed_id}/file endpoint
# - See docs/architecture/apps/images.md for full flow

import asyncio
import logging
import hashlib
from typing import Any, Dict, Optional
from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field
from celery.result import AsyncResult

from backend.core.api.app.tasks.celery_config import app as celery_app
from backend.core.api.app.services.limiter import api_key_or_remote_address, limiter
from backend.core.api.app.routes.apps_api import SessionOrApiKeyAuth

from backend.shared.python_utils.task_ownership import read_task_owner

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/v1/tasks", tags=["Tasks"])


def _hash_id(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def _extract_owner_hash(value: Any) -> str | None:
    if not isinstance(value, dict):
        return None

    for key in ("user_id_hash", "hashed_user_id"):
        owner_hash = value.get(key)
        if isinstance(owner_hash, str) and owner_hash:
            return owner_hash

    user_id = value.get("user_id")
    if isinstance(user_id, str) and user_id:
        return _hash_id(user_id)

    for key in ("result", "data", "metadata"):
        nested_owner_hash = _extract_owner_hash(value.get(key))
        if nested_owner_hash:
            return nested_owner_hash
    return None


def _assert_task_owner(result_payload: Any, user_info: Dict[str, Any]) -> None:
    owner_hash = _extract_owner_hash(result_payload)
    if not owner_hash:
        raise HTTPException(status_code=403, detail={"error": "task_owner_unverified"})
    if owner_hash != _hash_id(str(user_info.get("user_id") or "")):
        raise HTTPException(status_code=404, detail="Task not found")


class TaskStatusResponse(BaseModel):
    """
    Response model for task status polling.
    
    For tasks that generate files (like images), the result will include:
    - embed_id: The ID of the embed containing the file references
    - files: Metadata about available file formats
    
    Use GET /v1/embeds/{embed_id}/file?format=... to download files.
    """
    task_id: str = Field(..., description="The unique ID of the asynchronous task")
    status: str = Field(..., description="Current status of the task (pending, processing, completed, failed)")
    result: Optional[Any] = Field(None, description="The result of the task (only present when status is 'completed'). For image tasks, includes embed_id and file metadata.")
    error: Optional[str] = Field(None, description="Error details (only present when status is 'failed')")

@router.get("/{task_id}", response_model=TaskStatusResponse)
@limiter.limit("60/minute", key_func=api_key_or_remote_address)
async def get_task_status(
    task_id: str,
    request: Request,
    user_info: Dict[str, Any] = SessionOrApiKeyAuth,
    response_headers: Response = None,
):
    """
    Poll for the status and result of a long-running task.
    
    Requires API key authentication or an authenticated session cookie.
    Rate limited to 60 requests per minute per API key.
    
    This endpoint is used for tasks that return a task ID immediately, 
    such as image generation or video processing.
    """
    try:
        # Get task result using Celery's AsyncResult
        # We pass the celery_app instance to ensure it uses the correct result backend
        result = AsyncResult(task_id, app=celery_app)
        
        # Determine status string
        # Celery states: PENDING, STARTED, SUCCESS, FAILURE, REVOKED, RETRY
        # We map these to simpler strings for the public API
        raw_status = result.status
        owner_hash = await asyncio.to_thread(read_task_owner, task_id, celery_app.conf.broker_url)
        if owner_hash:
            _assert_task_owner({"user_id_hash": owner_hash}, user_info)
        if raw_status == 'SUCCESS':
            status_str = 'completed'
        elif raw_status == 'FAILURE':
            status_str = 'failed'
        elif raw_status == 'REVOKED':
            status_str = 'failed'
        elif raw_status == 'PENDING':
            status_str = 'pending'
        else:
            status_str = 'processing'
            
        response = TaskStatusResponse(
            task_id=task_id,
            status=status_str
        )
        
        # If task is completed, include the result
        if raw_status == 'SUCCESS':
            if not owner_hash:
                _assert_task_owner(result.result, user_info)
            response.result = result.result
            if isinstance(response.result, dict) and response.result.get('browse_session_id'):
                if response_headers is not None:
                    response_headers.headers['Cache-Control'] = 'no-store'
                    response_headers.headers['X-Content-Type-Options'] = 'nosniff'
                # Browse result bodies remain Vault-encrypted in their owner record;
                # the public task backend receives only these opaque identities.
                if user_info.get('api_key_hash') and not user_info.get('device_hash'):
                    raise HTTPException(403,detail='An approved first-party device is required for Browse.')
                from backend.core.api.app.services.api_key_authorization import ApiKeyAuthorizationService, ApiKeyScopeError
                try:
                    ApiKeyAuthorizationService().require_app_skill_scope(user_info.get('api_key_metadata') or {},'web','browse')
                except ApiKeyScopeError:
                    raise HTTPException(403,detail='This device cannot access Browse results.') from None
                from backend.core.api.app.services.web_browse_service import BrowseStore
                store=BrowseStore(request.app.state.directus_service,request.app.state.encryption_service,request.app.state.cache_service)
                payload=await store.load_result(response.result['browse_run_id'],str(user_info['user_id']))
                if payload.session_id!=response.result['browse_session_id']:
                    raise HTTPException(404,detail='Browser result not found.')
                response.result=payload.model_dump()
        elif raw_status == 'FAILURE' or raw_status == 'REVOKED':
            if not owner_hash:
                _assert_task_owner(result.result, user_info)
            # For failures, the 'result' property often contains the exception object
            # or a string representation of the error
            response.error = "Task execution failed. Use the task ID when contacting support."
        
        return response
        
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error checking status for task {task_id} (User: {user_info.get('user_id')}): {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Internal server error while checking task status")

# Note: The old download endpoint (/v1/tasks/{task_id}/download) has been removed.
# Files are now downloaded via GET /v1/embeds/{embed_id}/file endpoint.
# See docs/architecture/apps/images.md for the updated architecture.
