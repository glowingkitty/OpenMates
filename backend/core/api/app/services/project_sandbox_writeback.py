"""Commit ciphertext revisions built by a hosted Project sandbox, never over a newer revision."""

from __future__ import annotations

import asyncio
import base64
import binascii
import json
import logging
import time
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Optional

from fastapi import HTTPException
from redis.exceptions import RedisError

from backend.apps.ai.assistant_live_changes import live_collaboration_enabled
from backend.core.api.app.services.live_items.relay import publish_project_editor_event
from backend.core.api.app.services.embed_version_transaction_service import (
    EmbedVersionTransactionError,
    EmbedVersionTransactionService,
)
from backend.core.api.app.services.project_sandbox_service import ProjectSandboxHandle, log_project_edit_stage
from backend.core.api.app.services.project_write_authorization_service import (
    ProjectWriteAuthorizationError,
    ProjectWriteAuthorizationService,
)
from backend.shared.providers.e2b_project_sandbox import ProjectSandboxError
from backend.core.api.app.utils.config_manager import ConfigManager

logger = logging.getLogger(__name__)

MAX_MERGE_ATTEMPTS = 3
COMMITTED_EVENT = "send_embed_revision_committed"
PENDING_PREVIEW_EVENT = "embed_assistant_project_preview"
RESOLVED_PREVIEW_EVENT = "embed_assistant_project_preview_resolved"
MAX_PREVIEW_CIPHERTEXT_CHARS = 128 * 1024
Publisher = Callable[[str, dict], Awaitable[None]]
HeadLoader = Callable[..., Awaitable[dict]]


@dataclass
class WritebackResult:
    """Outcome of committing the revisions of one sandbox operation (paths and codes only, no content)."""

    committed: list[str] = field(default_factory=list)
    merged: list[str] = field(default_factory=list)
    conflicts: list[dict[str, str]] = field(default_factory=list)
    rejected: list[dict[str, str]] = field(default_factory=list)
    committed_merges: list[str] = field(default_factory=list)

    def summary(self) -> dict[str, Any]:
        return {"committed": self.committed, "merged": self.merged,
                "conflicts": self.conflicts, "rejected": self.rejected,
                **({"committed_merges": self.committed_merges} if self.committed_merges else {})}


def cache_event_publisher(cache_service: Any, user_id: str) -> Publisher:
    """Publish to the user's devices over the Redis fan-out that works from a Celery worker."""

    async def publish(event_type: str, payload: dict) -> None:
        redis = await cache_service.client
        if redis:
            await redis.publish(f"user_cache_events:{user_id}",
                                json.dumps({"event_type": event_type, "payload": payload}))

    return publish


ITEM_ACTIONS = {"delete": "delete", "move": "rename"}


def _own_digest(transaction: dict) -> str:
    """The sandbox's Project-key HMAC, passed through unchanged (never recomputed server-side)."""
    digest = transaction.get("proposal_digest")
    return digest if isinstance(digest, str) else ""


async def commit_revisions(
    handle: ProjectSandboxHandle, revisions: list[dict], *, user_id: str, chat_id: str, project_id: str,
    team_id: Optional[str], operation_id: str, directus_service: Any, cache_service: Any,
    connection_manager_publish: Optional[Publisher] = None, head_loader: Optional[HeadLoader] = None,
) -> WritebackResult:
    """Apply the revisions strictly in order; each is followed by ``/v1/committed`` before the next.

    After a failure, later revisions of the same path are skipped: they were built on the base that
    was not committed.
    """
    publish = connection_manager_publish or cache_event_publisher(cache_service, user_id)
    authorization = ProjectWriteAuthorizationService(directus_service, cache_service)
    transactions = EmbedVersionTransactionService(directus_service)
    result = WritebackResult()
    failed_paths: set[str] = set()
    for rev in revisions:
        path = str(rev.get("path") or "")
        embed_id = str(rev.get("embed_id") or "")
        kind = str(rev.get("kind") or "update")
        transaction = rev.get("transaction")
        if not path or not isinstance(transaction, dict) or (kind not in ITEM_ACTIONS and not embed_id):
            result.rejected.append({"path": path, "code": "invalid_revision"})
            continue
        if path in failed_paths:
            result.rejected.append({"path": path, "code": "skipped_after_failure"})
            continue
        before = len(result.rejected) + len(result.conflicts)
        common = dict(user_id=user_id, chat_id=chat_id, project_id=project_id, team_id=team_id,
                      operation_id=operation_id, authorization=authorization, publish=publish)
        if kind in ITEM_ACTIONS:
            await _apply_item_transaction(handle, rev, path, kind, dict(transaction), result,
                                          directus_service=directus_service, **common)
        else:
            await _commit_one(handle, rev, path, embed_id, kind, dict(transaction), result,
                              cache_service=cache_service,
                              directus_service=directus_service, transactions=transactions,
                              head_loader=head_loader, **common)
        if len(result.rejected) + len(result.conflicts) > before:
            failed_paths.add(path)
    return result


async def _authorize(authorization, *, user_id, chat_id, project_id, team_id, operation_id, digest) -> None:
    await authorization.authorize_sandbox_write(
        user_id=user_id, chat_id=chat_id, project_id=project_id, operation_id=operation_id,
        proposal_digest=digest, team_id=team_id)
    await authorization.consume_sandbox_write(
        user_id=user_id, chat_id=chat_id, project_id=project_id, operation_id=operation_id,
        proposal_digest=digest, team_id=team_id)


async def _apply_item_transaction(handle, rev, path, kind, transaction, result, *, user_id, chat_id,
                                  project_id, team_id, operation_id, directus_service, authorization,
                                  publish) -> None:
    """Delete or move: the Project-item rename/delete route logic, called directly with its checks."""
    from backend.core.api.app.routes.project_item_links import apply_item_link_operation

    action = transaction.get("action")
    body = transaction.get("body")
    item_id = transaction.get("item_id")
    digest = _own_digest(transaction)
    if action != ITEM_ACTIONS[kind] or not isinstance(body, dict) or not isinstance(item_id, str) or not digest:
        result.rejected.append({"path": path, "code": "invalid_revision"})
        return
    op_id = str(body.get("operation_id") or operation_id)
    try:
        await _authorize(authorization, user_id=user_id, chat_id=chat_id, project_id=project_id,
                         team_id=team_id, operation_id=op_id, digest=digest)
        await apply_item_link_operation(
            directus_service, action, project_id=project_id, project_item_id=item_id, body=body,
            user_id=user_id, team_id=team_id)
    except ProjectWriteAuthorizationError as exc:
        logger.warning("Sandbox write-back rejected: code=%s", exc.code)
        result.rejected.append({"path": path, "code": exc.code})
        return
    except HTTPException as exc:
        logger.warning("Sandbox %s rejected (status %s)", kind, exc.status_code)
        result.rejected.append({"path": path, "code": str(exc.detail)})
        return
    result.committed.append(path)
    await _after_commit(handle, publish, path, str(rev.get("embed_id") or ""), None, chat_id=chat_id,
                        project_id=project_id, operation_id=op_id, kind=kind, tell_daemon=False)


def _preview_frame(payload: dict) -> tuple[dict | None, str]:
    """Project only a bounded ciphertext head; the reason names the gate (content-free)."""
    head = payload.get("head")
    if not isinstance(head, dict) or not isinstance(head.get("encrypted_content"), str):
        return None, "no_head_ciphertext"
    encrypted = head["encrypted_content"]
    revision = payload.get("expected_revision")
    if type(revision) is not int or revision < 1:
        return None, "bad_revision"
    if len(encrypted) > MAX_PREVIEW_CIPHERTEXT_CHARS:
        return None, "too_big"
    try:
        # A Personal revision carries the existing AES-GCM combined ciphertext.
        # Keep malformed values away from an editor even when the commit rejects them.
        if len(base64.b64decode(encrypted, validate=True)) <= 28:
            return None, "ciphertext_too_short"
    except (ValueError, binascii.Error):
        return None, "bad_base64"
    return {
        "embed_id": payload["embed_id"], "project_id": payload["project_id"],
        "operation_id": payload["operation_id"], "base_revision": revision,
        "proposed_revision": revision + 1, "encrypted_content": encrypted,
    }, "emitted"


def _log_preview(trace_id: str, outcome: str) -> None:
    """One content-free line per preview decision: no text, keys or ciphertext."""
    logger.info("[project_edit] trace=%s preview=%s", trace_id, outcome)


async def _publish_preview(cache_service: Any, user_id: str, event: str, payload: dict) -> None:
    """A missing live preview cannot stop the authoritative commit."""
    try:
        async with asyncio.timeout(.1):
            await publish_project_editor_event(cache_service, user_id, event, payload)
    except (TimeoutError, RedisError) as exc:
        logger.info("Project editor preview delivery failed (%s)", type(exc).__name__)


async def _commit_with_pending_preview(
    transactions: EmbedVersionTransactionService, payload: dict, *,
    user_id: str, cache_service: Any, preview: dict | None,
) -> dict:
    """Resolve the ephemeral preview independently of the durable transaction outcome."""
    if preview is not None:
        await _publish_preview(cache_service, user_id, PENDING_PREVIEW_EVENT, preview)
    outcome = None
    started = time.monotonic()
    try:
        outcome = await transactions.commit_sandbox_revision(payload, user_id=user_id)
        log_project_edit_stage(payload["operation_id"], "durable_transaction", started)
        return outcome
    except EmbedVersionTransactionError:
        outcome = {"status": "failed"}
        raise
    finally:
        if preview is not None:
            resolved = {key: preview[key] for key in ("embed_id", "project_id", "operation_id")}
            if outcome is None:
                resolved["status"] = "unconfirmed"
            elif outcome.get("status") == "committed":
                resolved.update(status="saved", current_revision=outcome["current_revision"])
            else:
                resolved["status"] = "superseded" if outcome.get("status") == "conflict" else "failed"
            await _publish_preview(cache_service, user_id, RESOLVED_PREVIEW_EVENT, resolved)


async def _commit_one(handle, rev, path, embed_id, kind, transaction, result, *, user_id, chat_id,
                      project_id, team_id, operation_id, directus_service, authorization, transactions, cache_service,
                      publish, head_loader) -> None:
    merged = False
    for _attempt in range(MAX_MERGE_ATTEMPTS):
        digest = _own_digest(transaction)
        if not digest:
            result.rejected.append({"path": path, "code": "invalid_revision"})
            return
        op_id = str(transaction.get("operation_id") or operation_id)
        payload = {**transaction, "operation_id": op_id, "embed_id": embed_id, "project_id": project_id,
                   "chat_id": chat_id, "proposal_digest": digest}
        if team_id:
            payload["team_id"] = team_id
        else:
            payload.pop("team_id", None)
        try:
            started = time.monotonic()
            await _authorize(authorization, user_id=user_id, chat_id=chat_id, project_id=project_id,
                             team_id=team_id, operation_id=op_id, digest=digest)
            log_project_edit_stage(op_id, "write_authorization", started)
            config = ConfigManager() if kind == "update" else None
            live_edit = config is not None and live_collaboration_enabled(config)
            preview = None
            if not live_edit:
                _log_preview(op_id, "skipped:not_live_edit")
            else:
                await publish_project_editor_event(cache_service, user_id, "embed_assistant_editing", {
                    "embed_id": embed_id, "scope": [], "mate_name": "Assistant",
                })
                flags = config.get_backend_config().get("feature_flags") or {}
                if team_id:
                    _log_preview(op_id, "skipped:team_project")
                elif merged:
                    _log_preview(op_id, "skipped:merged")
                elif flags.get("project_pending_save_preview") is not True:
                    _log_preview(op_id, "skipped:flag_off")
                else:
                    preview, reason = _preview_frame(payload)
                    _log_preview(op_id, reason if preview else f"skipped:{reason}")
            outcome = await _commit_with_pending_preview(
                transactions, payload, user_id=user_id, cache_service=cache_service, preview=preview,
            )
        except (ProjectWriteAuthorizationError, EmbedVersionTransactionError) as exc:
            logger.warning("Sandbox write-back rejected: code=%s", exc.code)
            result.rejected.append({"path": path, "code": exc.code})
            return
        if outcome.get("status") == "committed":
            if live_edit and not outcome.get("idempotent"):
                await publish_project_editor_event(cache_service, user_id, "embed_assistant_project_commit", {
                    "embed_id": embed_id, "project_id": project_id, "operation_id": op_id,
                    "current_revision": outcome["current_revision"],
                })
            if merged:
                result.merged.append(path)
                # Unlike a no-op merge, this has a durable transaction receipt.
                result.committed_merges.append(path)
            else:
                result.committed.append(path)
            await _after_commit(handle, publish, path, embed_id, outcome.get("current_revision"),
                                chat_id=chat_id, project_id=project_id, operation_id=op_id,
                                kind="update" if merged else kind)
            return
        # Stale base: another device committed first. Merge on top of its head, never over it.
        head = await _load_head(head_loader, directus_service, user_id, project_id, embed_id, team_id)
        if head is None:
            result.rejected.append({"path": path, "code": "head_unavailable"})
            return
        try:
            answer = await handle.client.call("/v1/merge", {"path": path, "head": head})
        except ProjectSandboxError as exc:
            result.rejected.append({"path": path, "code": f"merge_{exc.code}"})
            return
        if answer.get("status") == "merged":
            merged = True
            revision = answer.get("revision")
            if not isinstance(revision, dict):
                # The local file simply took the other device's head: nothing to commit.
                result.merged.append(path)
                return
            transaction = dict(revision.get("transaction") or {})
            continue
        result.conflicts.append({"path": path, "conflict_text": str(answer.get("conflict_text") or "")})
        return
    result.rejected.append({"path": path, "code": "merge_retries_exhausted"})

async def _load_head(head_loader, directus_service, user_id, project_id, embed_id, team_id):
    loader = head_loader
    if loader is None:
        from backend.core.api.app.routes.embeds_api import build_project_embed_head as loader
    try:
        return await loader(directus_service=directus_service, user_id=user_id, project_id=project_id,
                            embed_id=embed_id, team_id=team_id)
    except HTTPException as exc:
        logger.warning("Sandbox write-back could not load the newer head (status %s)", exc.status_code)
        return None


async def _after_commit(handle, publish, path, embed_id, version, *, chat_id, project_id, operation_id,
                        kind, tell_daemon: bool = True) -> None:
    # Storage has already committed. Let the client show the verified revision while
    # the sandbox updates its next-edit base. The receipt contains no file content.
    try:
        started = time.monotonic()
        await publish(COMMITTED_EVENT, {
            "embed_id": embed_id, "current_revision": version, "operation_id": operation_id,
            "chat_id": chat_id, "project_id": project_id, "kind": kind, "source": "project_sandbox"})
        log_project_edit_stage(operation_id, "client_publish", started)
    finally:
        if tell_daemon and version is not None:
            started = time.monotonic()
            try:
                await handle.client.call("/v1/committed",
                                         {"path": path, "embed_id": embed_id, "version_number": version})
            except ProjectSandboxError as exc:
                logger.warning("Sandbox daemon did not take the committed base: %s", exc.code)
            log_project_edit_stage(operation_id, "daemon_ack", started)
