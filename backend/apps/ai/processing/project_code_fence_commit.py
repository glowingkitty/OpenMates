"""Files the assistant writes in a cloud Project chat are normal code embeds that ARE the Project files.

The model writes a new file as a normal code fence with its Project path
(```tsx:web-app/src/App.tsx) and an edit as ```diff:web-app/src/App.tsx. The
fence streams and is stored as a normal chat code embed; when it closes, the
same content is committed through the chat's Project sandbox (the one write
path of hosted Project files, so later commands of the turn see it). The reply
keeps the chat code embed: the sandbox holds only the Project key, so the
committed file embed is readable in Project views, not through the chat key.

Plan: docs/plans/project-files-as-chat-code-embeds/plan.yml.
"""

from __future__ import annotations

import difflib
import json
import logging
import re
from uuid import UUID
from typing import Any
from backend.shared.python_utils import turn_timeline

logger = logging.getLogger(__name__)

_PATH_SEGMENT = re.compile(r"^[A-Za-z0-9._@+-][A-Za-z0-9._@+ -]*$")
# A model-written inline reference to a Project file of this turn: [label](embed:web-app/src/App.tsx#L3).
_INLINE_PATH_LINK = re.compile(r"\]\(embed:([^)\s#]+)(#[^)\s]*)?\)")


def hosted_project_focus(request_data: Any) -> dict[str, Any] | None:
    """The chat's active cloud Project focus, or None (no focus, or a machine-folder source)."""
    focus = getattr(request_data, "active_project_focus", None)
    if not isinstance(focus, dict) or not focus.get("project_id") or focus.get("source_id"):
        return None
    return {"project_id": str(focus["project_id"]), "team_id": focus.get("team_id")}


def fence_project_focus(request_data: Any) -> dict[str, Any] | None:
    """Bind the turn's fences to its original hosted or machine Focus."""
    if not getattr(request_data, "project_code_fences", False):
        return None
    source_id = getattr(request_data, "project_fence_source_id", None)
    if source_id:
        focus = getattr(request_data, "active_project_focus", None)
        if isinstance(focus, dict) and focus.get("project_id"):
            return {**focus, "source_id": source_id}
        return None
    return hosted_project_focus(request_data)


async def project_code_fence_mode(request_data: Any, sources: list[dict[str, Any]] | None, directus_service: Any) -> bool:
    """Select the bound machine when present, or a consented cloud sandbox."""
    from backend.apps.ai.processing.project_file_tools import default_operation_source_id
    from backend.apps.ai.processing.project_sandbox_gate import sandbox_applies_to_project, turn_consent_reads
    from backend.core.api.app.utils.config_manager import ConfigManager

    focus = getattr(request_data, "active_project_focus", None) or {}
    source_id = focus.get("source_id") or default_operation_source_id(sources or [], "write_request")
    request_data.project_fence_source_id = None
    if source_id:
        flags = ConfigManager().get_backend_config().get("feature_flags") or {}
        if flags.get("project_machine_code_fences") is not True:
            return False
        if not any(source.get("source_id") == source_id and "write_request" in source.get("capabilities", ())
                   for source in sources or []):
            return False
        request_data.project_fence_source_id = source_id
        return True
    return await sandbox_applies_to_project(
        user_id=request_data.user_id, focus=hosted_project_focus(request_data),
        directus_service=directus_service, turn_reads=turn_consent_reads(request_data),
    )


def project_file_path(filename: Any) -> str | None:
    """A fence filename that names a Project file (relative and normalized)."""
    if not isinstance(filename, str):
        return None
    path = filename.strip()
    parts = path.split("/")
    if (len(path) > 1024 or path.startswith("/") or "\\" in path
            or any(part in {"", ".", ".."} or not _PATH_SEGMENT.match(part) for part in parts)):
        return None
    return path


def _committed_embed_id(envelope: dict[str, Any] | None) -> str | None:
    if not isinstance(envelope, dict) or envelope.get("status") not in (None, "completed"):
        return None
    embed_id = envelope.get("embed_id")
    return embed_id if isinstance(embed_id, str) and embed_id else None


# Sandbox operations that change a Project file.
_WRITE_OPERATIONS = frozenset({"create_file", "update_file"})


async def _sandbox_op(request_data: Any, focus: dict[str, Any], operation: str, arguments: dict[str, Any],
                      *, cache_service: Any, directus_service: Any, log_prefix: str,
                      secrets_manager: Any = None) -> dict[str, Any] | None:
    if operation in _WRITE_OPERATIONS:
        from backend.apps.ai.processing import warm_edit_safety

        # Output streams before this turn's Jev verdict; nothing is written until it allows it.
        turn_timeline.mark("fence_write_verdict_wait")
        allowed = await warm_edit_safety.write_allowed(request_data)
        turn_timeline.mark("fence_write_verdict_done")
        if not allowed:
            logger.info("%s [PROJECT_FENCE] write refused: this turn's safety verdict withdrew the output",
                        log_prefix)
            return None
    if focus.get("source_id"):
        from backend.apps.ai.processing.project_remote_fence import run_remote_fence_operation

        return await run_remote_fence_operation(
            request_data, focus, operation, arguments, cache_service=cache_service,
            directus_service=directus_service,
        )

    from backend.apps.ai.processing.project_sandbox_executor import run_project_tool_in_sandbox

    return await run_project_tool_in_sandbox(
        request_data=request_data, operation=operation, operation_arguments=arguments,
        dispatch_focus=dict(focus), cache_service=cache_service, directus_service=directus_service,
        log_prefix=log_prefix, secrets_manager=secrets_manager,
    )


def whole_file_patch(path: str, before: str, after: str) -> str:
    """Unified diff replacing ``before`` with ``after``, exact for files without a final newline.

    difflib leaves a last row without its newline, which fuses with the next row (files created
    from fence bodies have none), so such rows get the standard no-newline marker instead.
    """
    rows = difflib.unified_diff(
        before.splitlines(keepends=True), after.splitlines(keepends=True),
        fromfile=f"a/{path}", tofile=f"b/{path}",
    )
    return "".join(row if row.endswith("\n") else f"{row}\n\\ No newline at end of file\n" for row in rows)


def _record_remote_pending(request_data: Any, path: str, envelope: dict[str, Any] | None) -> None:
    if (envelope or {}).get("status") != "pending":
        return
    pending = dict(getattr(request_data, "project_fence_pending", None) or {})
    pending[path] = str(envelope["code"])
    request_data.project_fence_pending = pending


# A machine Project turn runs as a chain of continuation tasks (one per file step or command);
# the task that ends the reply may have written nothing itself, so a write marks the turn.
_TURN_WRITTEN_TTL_SECONDS = 2 * 60 * 60


def _turn_written_key(request_data: Any) -> str | None:
    chat_id = getattr(request_data, "chat_id", None)
    message_id = getattr(request_data, "message_id", None)
    if not chat_id or not message_id:
        return None
    return f"project_fence_turn_written:{chat_id}:{message_id}"


async def _mark_written(request_data: Any, cache_service: Any) -> None:
    request_data.project_fence_written = True
    key = _turn_written_key(request_data)
    if cache_service is not None and key:
        await cache_service.set(key, True, ttl=_TURN_WRITTEN_TTL_SECONDS)


async def load_turn_project_write(request_data: Any, cache_service: Any) -> None:
    """Carry an earlier continuation's confirmed Project write of this turn into this task."""
    if getattr(request_data, "project_fence_written", False) or cache_service is None:
        return
    key = _turn_written_key(request_data)
    if key and await cache_service.get(key):
        request_data.project_fence_written = True


def append_project_fence_summary(text: str, request_data: Any) -> str:
    """Add the authoritative Project link and any machine work awaiting confirmation."""
    pending = getattr(request_data, "project_fence_pending", None) or {}
    if not pending and not getattr(request_data, "project_fence_written", False):
        return text
    focus = fence_project_focus(request_data)
    if not focus:
        return text
    try:
        project_id = str(UUID(str(focus["project_id"])))
    except (KeyError, ValueError):
        return text
    link = f"[Open Project](/#project-id={project_id})"
    if text.rstrip().endswith(link):
        return text
    lines = [text.rstrip()]
    for path, code in pending.items():
        next_step = (
            "approve the file change on the machine" if code == "approval_required"
            else "reconnect the Project machine" if code == "source_offline"
            else "check the file in the Project before retrying"
        )
        lines.append(f"`{path}` is waiting for the machine. To continue, {next_step}.")
    lines.append(link)
    return "\n\n".join(lines)


async def commit_code_fence(
    request_data: Any, *, path: str, content: str, cache_service: Any, directus_service: Any, log_prefix: str,
    secrets_manager: Any = None,
) -> dict[str, Any] | None:
    """Create (or, when it exists, replace) a Project file from a closed code fence.

    Returns {"embed_id", "path", "created"} of the committed Project file embed, or None when the
    chat has no usable Project sandbox or the commit was refused (the fence then stays a chat embed).
    """
    focus = fence_project_focus(request_data)
    if focus is None:
        return None
    created = await _sandbox_op(request_data, focus, "create_file",
                                {"path": path, "expected_base": None, "content": content},
                                cache_service=cache_service, directus_service=directus_service,
                                log_prefix=log_prefix, secrets_manager=secrets_manager)
    if focus.get("source_id"):
        if (created or {}).get("status") == "completed":
            await _mark_written(request_data, cache_service)
            return {"embed_id": None, "path": path, "source_id": focus["source_id"], "created": True}
        _record_remote_pending(request_data, path, created)
        return None
    embed_id = _committed_embed_id(created)
    if embed_id:
        await _mark_written(request_data, cache_service)
        return {"embed_id": embed_id, "path": path, "created": True}
    if not isinstance(created, dict) or created.get("code") != "file_exists":
        logger.warning("%s [PROJECT_FENCE] create of a Project file was not committed: %s",
                       log_prefix, (created or {}).get("code") or "no sandbox")
        return None
    # The model rewrote an existing file in full: commit it as a whole-file update of that file.
    current = await _sandbox_op(request_data, focus, "read_text", {"path": path},
                                cache_service=cache_service, directus_service=directus_service,
                                log_prefix=log_prefix, secrets_manager=secrets_manager)
    if not isinstance(current, dict) or not isinstance(current.get("content"), str):
        logger.warning("%s [PROJECT_FENCE] existing Project file could not be read for replacement", log_prefix)
        return None
    if current["content"] == content and isinstance(current.get("embed_id"), str):
        return {"embed_id": current["embed_id"], "path": path, "created": False}
    # A closed fence's body has no final newline: keep the file's own final-newline state.
    if current["content"].endswith("\n") and content and not content.endswith("\n"):
        content += "\n"
    patch = whole_file_patch(path, current["content"], content)
    return await _update(request_data, focus, path, patch, current.get("expected_base"),
                         cache_service=cache_service, directus_service=directus_service, log_prefix=log_prefix,
                         secrets_manager=secrets_manager)


async def apply_project_diff_fence(
    request_data: Any, *, path: str, patch: str, cache_service: Any, directus_service: Any, log_prefix: str,
    secrets_manager: Any = None,
) -> dict[str, Any] | None:
    """Apply a ```diff:<Project path> fence to that Project file; None when it could not be applied."""
    focus = fence_project_focus(request_data)
    if focus is None:
        return None
    from backend.apps.ai.processing.project_fence_patch import canonical_fence_patch

    turn_timeline.mark("fence_diff_closed")
    patch = canonical_fence_patch(path, patch)
    known_base = (getattr(request_data, "project_fence_bases", None) or {}).get(path)
    if isinstance(known_base, str) and known_base:
        # The model wrote this diff against an authorized read of this exact revision
        # (a prefetched named edit): apply it only to that revision. A changed file is
        # refused by the sandbox's expected_base check instead of being re-read here.
        return await _update(request_data, focus, path, patch, known_base,
                             cache_service=cache_service, directus_service=directus_service, log_prefix=log_prefix,
                             secrets_manager=secrets_manager)
    current = await _sandbox_op(request_data, focus, "read_text", {"path": path},
                                cache_service=cache_service, directus_service=directus_service,
                                log_prefix=log_prefix, secrets_manager=secrets_manager)
    if not isinstance(current, dict) or not isinstance(current.get("expected_base"), str):
        _record_remote_pending(request_data, path, current)
        logger.warning(
            "%s [PROJECT_FENCE] diff target is not a readable Project file: status=%s code=%s has_base=%s",
            log_prefix, (current or {}).get("status"), (current or {}).get("code"),
            bool((current or {}).get("expected_base")),
        )
        return None
    return await _update(request_data, focus, path, patch, current["expected_base"],
                         cache_service=cache_service, directus_service=directus_service, log_prefix=log_prefix,
                         secrets_manager=secrets_manager)


async def _update(request_data: Any, focus: dict[str, Any], path: str, patch: str, expected_base: Any,
                  *, cache_service: Any, directus_service: Any, log_prefix: str,
                  secrets_manager: Any = None) -> dict[str, Any] | None:
    updated = await _sandbox_op(request_data, focus, "update_file",
                                {"path": path, "expected_base": expected_base, "patch": patch},
                                cache_service=cache_service, directus_service=directus_service,
                                log_prefix=log_prefix, secrets_manager=secrets_manager)
    turn_timeline.mark("fence_update_done")
    if focus.get("source_id"):
        if (updated or {}).get("status") == "completed":
            await _mark_written(request_data, cache_service)
            return {"embed_id": None, "path": path, "source_id": focus["source_id"], "created": False}
        _record_remote_pending(request_data, path, updated)
        logger.warning("%s [PROJECT_FENCE] machine diff was not applied: status=%s code=%s",
                       log_prefix, (updated or {}).get("status"), (updated or {}).get("code"))
        return None
    embed_id = _committed_embed_id(updated)
    if not embed_id:
        logger.warning("%s [PROJECT_FENCE] update of a Project file was not committed: %s",
                       log_prefix, (updated or {}).get("code") or "no sandbox")
        return None
    await _mark_written(request_data, cache_service)
    return {"embed_id": embed_id, "path": path, "created": False}


def remember_shown_file(request_data: Any, path: str, embed_id: str | None) -> None:
    """Record the chat code embed that shows a Project file in this reply (inline links point at it)."""
    if not embed_id:
        return
    shown = dict(getattr(request_data, "project_fence_files", None) or {})
    shown[path] = embed_id
    request_data.project_fence_files = shown


def link_project_file_references(text: str, files: dict[str, str] | None) -> str:
    """Rewrite [label](embed:<Project path>) to the chat code embed that shows that file in this reply."""
    if not files or "](embed:" not in text:
        return text

    def replace(match: re.Match[str]) -> str:
        embed_id = files.get(match.group(1))
        return f"](embed:{embed_id}{match.group(2) or ''})" if embed_id else match.group(0)

    return _INLINE_PATH_LINK.sub(replace, text)


def project_file_reference(embed_reference: str, path: str, language: str, created: bool | None = None) -> str:
    """Add the Project-file marker to a code embed reference (metadata only, older clients ignore it).

    A diff fence is a change; a whole-file fence is new unless the commit replaced an existing file.
    The client folds more than five such embeds of one reply into one folder card.
    """
    reference = json.loads(embed_reference)
    reference["project_path"] = path
    reference["project_change"] = "changed" if language.lower() == "diff" or created is False else "new"
    return json.dumps(reference)


def streamed_code_reference_fence(request_data: Any, embed_reference: str, filename: str | None, language: str | None) -> str:
    """The json fence that replaces an opening code fence in the stream, marked when it writes a Project file."""
    path = project_file_path(filename) if filename and fence_project_focus(request_data) else None
    reference = project_file_reference(embed_reference, path, language or "") if path else embed_reference
    return f"```json\n{reference}\n```\n\n"


def mark_streamed_project_change(chunks: list[str], embed_id: str, path: str, language: str) -> bool:
    """Rewrite an already-streamed reference of a Project file that replaced an existing file to "changed"."""
    old = json.dumps({"type": "code", "embed_id": embed_id, "project_path": path, "project_change": "new"})
    new = project_file_reference(json.dumps({"type": "code", "embed_id": embed_id}), path, language, created=False)
    for index in range(len(chunks) - 1, -1, -1):
        if old in chunks[index]:
            chunks[index] = chunks[index].replace(old, new, 1)
            return True
    return False
