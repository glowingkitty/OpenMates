"""Publish a sandbox-rendered Project video without bringing plaintext or a media key to the API."""
from __future__ import annotations

import base64
import binascii
import hashlib
import logging
import re
import uuid
from typing import Any

from fastapi import HTTPException

from backend.apps.ai.processing.project_media_loading import load_project_media
from backend.core.api.app.services.embed_version_transaction_service import (
    EmbedVersionTransactionError,
    EmbedVersionTransactionService,
)
from backend.core.api.app.services.project_sandbox_writeback import _after_commit, _authorize, cache_event_publisher
from backend.core.api.app.services.project_write_authorization_service import ProjectWriteAuthorizationService
from backend.core.api.app.services.s3 import S3UploadService
from backend.core.api.app.services.s3.config import get_bucket_name
from backend.shared.providers.e2b_project_sandbox import ProjectSandboxError

logger = logging.getLogger(__name__)
MAX_VIDEO_BYTES = 24 * 1024 * 1024
DIGEST = re.compile(r"[0-9a-f]{64}")
PROJECT_EMBED_ID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")


def _identity_hash(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _selected_clips(arguments: dict[str, Any]) -> tuple[str, list[dict[str, Any]]]:
    output = arguments.get("output_path")
    clips = arguments.get("clips")
    if (not isinstance(output, str) or not output.endswith(".mp4") or len(output) > 1024
            or not isinstance(clips, list) or not 2 <= len(clips) <= 6):
        raise ProjectSandboxError("invalid_video_request")
    selected = []
    for clip in clips:
        if not isinstance(clip, dict) or set(clip) - {"path", "start_seconds", "end_seconds"}:
            raise ProjectSandboxError("invalid_video_request")
        path = clip.get("path")
        if not isinstance(path, str) or not path or len(path) > 1024:
            raise ProjectSandboxError("invalid_video_request")
        for field in ("start_seconds", "end_seconds"):
            value = clip.get(field)
            if value is not None and (type(value) not in (float, int) or not 0 <= value <= 86400):
                raise ProjectSandboxError("invalid_video_range")
        selected.append(clip)
    return output, selected


def _sealed_result(answer: dict, *, output_path: str, op_id: str) -> tuple[dict, bytes, int]:
    size = answer.get("size_bytes")
    ciphertext = answer.get("ciphertext")
    revision = answer.get("revision")
    transaction = revision.get("transaction") if isinstance(revision, dict) else None
    if (type(size) is not int or not 0 < size <= MAX_VIDEO_BYTES
            or not isinstance(ciphertext, str) or len(ciphertext) > 4 * ((MAX_VIDEO_BYTES + 30) // 3)
            or not isinstance(transaction, dict) or transaction.get("operation_id") != op_id
            or transaction.get("expected_revision") != 0 or revision.get("kind") != "create"
            or revision.get("path") != output_path
            or not PROJECT_EMBED_ID.fullmatch(str(transaction.get("embed_id") or ""))
            or not DIGEST.fullmatch(str(transaction.get("proposal_digest") or ""))):
        raise ProjectSandboxError("invalid_video_output")
    try:
        encrypted = base64.b64decode(ciphertext, validate=True)
    except (ValueError, binascii.Error) as exc:
        raise ProjectSandboxError("invalid_video_output") from exc
    if len(encrypted) != size + 28:
        raise ProjectSandboxError("invalid_video_output")
    return transaction, encrypted, size


async def edit_project_video(
    *, handle: Any, arguments: dict[str, Any], user_id: str, chat_id: str, project_id: str,
    team_id: str | None, directus: Any, cache: Any, secrets_manager: Any, head_loader: Any = None,
    storage: Any = None,
) -> dict[str, Any]:
    """Load just the selected clips and commit an encrypted output and storage record atomically."""
    output, clips = _selected_clips(arguments)
    authorization = ProjectWriteAuthorizationService(directus, cache)
    policy = await authorization._current_write_decision(
        user_id=user_id, chat_id=chat_id, project_id=project_id, team_id=team_id,
    )
    if policy["write_mode"] != "apply_and_show":
        raise ProjectSandboxError("video_output_needs_project_write_permission")
    if storage is None:
        storage = S3UploadService(secrets_manager, directus_service=directus)
        await storage.initialize(configure_buckets=False)
    for path in dict.fromkeys(clip["path"] for clip in clips):
        loaded = await load_project_media(
            client=handle.client, path=path, user_id=user_id, project_id=project_id,
            team_id=team_id, directus=directus, secrets_manager=secrets_manager,
            head_loader=head_loader, storage=storage,
        )
        if loaded.get("media", {}).get("type") != "video":
            raise ProjectSandboxError("video_required")
    op_id = str(uuid.uuid4())
    object_key = f"project-outputs/{_identity_hash(user_id)}/{_identity_hash(project_id)}/{op_id}.enc"
    bucket = get_bucket_name("chatfiles", storage.environment)
    region = storage.region_name
    object_url = storage.get_s3_url(bucket, object_key, region=region)
    if not object_url.endswith("/" + object_key):
        raise ProjectSandboxError("video_storage_unavailable")
    base_url = object_url[:-len(object_key)].rstrip("/")
    answer = await handle.client.call("/v1/video-edit", {
        "clips": clips, "output_path": output, "operation_id": op_id,
        "object_key": object_key, "s3_base_url": base_url,
    }, timeout=255)
    transaction, encrypted, size = _sealed_result(answer, output_path=output, op_id=op_id)
    transaction = {**transaction, "project_id": project_id, "chat_id": chat_id, "team_id": team_id}
    await _authorize(authorization, user_id=user_id, chat_id=chat_id, project_id=project_id,
                     team_id=team_id, operation_id=op_id, digest=transaction["proposal_digest"])
    stored = await storage.upload_file("chatfiles", object_key, encrypted, "application/octet-stream", region=region)
    if stored.get("region") != region:
        await _discard_uncommitted(storage, object_key)
        raise ProjectSandboxError("video_storage_region_changed")
    transaction["sandbox_media"] = {
        "user_id": user_id, "object_key": object_key, "base_url": base_url, "region": region,
        "size_bytes": size, "ciphertext_sha256": hashlib.sha256(encrypted).hexdigest(),
    }
    transactions = EmbedVersionTransactionService(directus)
    try:
        receipt = await transactions.commit_sandbox_revision(transaction, user_id=user_id)
    except EmbedVersionTransactionError as exc:
        if exc.status_code < 500 and exc.code != "operation_payload_mismatch":
            await _discard_uncommitted(storage, object_key)
        raise ProjectSandboxError(exc.code) from exc
    if receipt.get("status") != "committed":
        await _discard_uncommitted(storage, object_key)
        raise ProjectSandboxError("video_output_path_conflict")
    await _after_commit(handle, cache_event_publisher(cache, user_id), output, transaction["embed_id"],
                        receipt["current_revision"], chat_id=chat_id, project_id=project_id,
                        operation_id=op_id, kind="create", tell_daemon=False)
    return {"path": output, "embed_id": transaction["embed_id"], "size_bytes": size,
            "duration_seconds": answer.get("duration_seconds")}


async def _discard_uncommitted(storage: Any, key: str) -> None:
    try:
        await storage.delete_file("chatfiles", key)
    except HTTPException as exc:
        logger.warning("Uncommitted Project video cleanup deferred (status %s)", exc.status_code)
