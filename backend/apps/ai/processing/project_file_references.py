"""Reference-only chat previews of authorized Project file results.

Read contents and search snippets remain transient model context. Durable cards
contain only locations of existing hosted embeds or live remote source files.
"""

from __future__ import annotations

from typing import Any

_ACTIONABLE_READ_FAILURES = {
    "source_offline": "reconnect",
    "protocol_timeout": "reconnect",
    "file_not_found": "verify_path",
    "stale_base": "retry_revision",
    "media_not_loaded": "load_media",
}


def _valid_revision_hash(value: Any) -> str | None:
    """Only a full SHA-256 fingerprint may cross the durable boundary."""
    return value if isinstance(value, str) and len(value) == 64 and all(c in "0123456789abcdef" for c in value) else None


def _relative_location(value: Any) -> str | None:
    if (not isinstance(value, str) or not value or len(value) > 4096
            or value.startswith(("/", "\\")) or "\\" in value
            or any(part in {"", ".", ".."} for part in value.split("/"))):
        return None
    return value


def _match_count(value: Any) -> int | None:
    return value if type(value) is int and 0 <= value <= 1_000_000_000 else None


def _document_location(value: Any) -> dict[str, Any] | None:
    if not isinstance(value, dict):
        return None
    kind = value.get("kind")
    if kind == "cell":
        fields = ("row", "column")
    elif kind in ("page", "paragraph", "slide"):
        fields = ("number",)
    else:
        return None
    if any(type(value.get(field)) is not int or not 1 <= value[field] <= 1_000_000 for field in fields):
        return None
    return {"kind": kind, **{field: value[field] for field in fields}}


def build_project_file_reference_preview(
    *, context: dict[str, Any], completed_results: list[dict[str, Any]], result_status: str,
) -> dict[str, Any] | None:
    """Project an accepted file completion onto a bounded storage allowlist."""
    skill_id = context.get("skill_id")
    search_tools = {"project_search_files", "project_search_text"}
    if context.get("app_id") != "system" or skill_id not in search_tools | {"project_read_text"}:
        return None
    request = context.get("request_data") or {}
    focus = request.get("active_project_focus") or {}
    project_id = focus.get("project_id")
    if not isinstance(project_id, str) or not project_id:
        return None
    candidate = next((row for row in request.get("project_focus_candidates", [])
                      if row.get("project_id") == project_id), {})
    project_name = str(candidate.get("name") or "Project")[:160]
    arguments = context.get("tool_arguments") or {}
    query = str((arguments.get("query") or "") if skill_id in search_tools
                else arguments.get("path") or ", ".join(
                    p for p in arguments.get("paths") or [] if isinstance(p, str)) or "")[:640]
    search_target = ("files" if skill_id == "project_search_files" else "content") if skill_id in search_tools else None
    preview = {
        "project_id": project_id, "project_name": project_name, "query": query,
        "skill_id": "search" if search_target else "read",
        "results": [],
    }
    if search_target:
        preview["search_target"] = search_target
    if result_status in {"completed", "failed", "rejected", "waiting_for_executor"}:
        retry = next((_ACTIONABLE_READ_FAILURES[result["code"]] for result in completed_results
                      if result.get("status") in {"failed", "rejected", "waiting_for_executor", "conflict"}
                      and isinstance(result.get("code"), str) and result["code"] in _ACTIONABLE_READ_FAILURES), None)
    else:
        retry = None
    if result_status != "completed" and not retry:
        return None
    references: list[dict[str, Any]] = []
    matches_found = 0
    incomplete = False
    completed_search = False
    seen: set[tuple] = set()
    for result in completed_results:
        if result.get("status") != "completed":
            continue
        merged_files = result.get("files") if skill_id == "project_read_text" else None
        if isinstance(merged_files, list):
            # Multi-path read: one merged result, one row per requested file.
            rows = [row for row in merged_files if isinstance(row, dict) and row.get("status") == "completed"]
        else:
            rows = result.get("matches", []) if skill_id in search_tools else [result]
        if not isinstance(rows, list):
            continue
        if skill_id in search_tools:
            completed_search = True
            omitted = _match_count(result.get("omitted"))
            matches_found += len(rows) + (omitted or 0)
            incomplete |= result.get("truncated") is True
        source_id = result.get("source_id")
        for row in rows[:100]:
            if not isinstance(row, dict):
                continue
            # Remote read_text replies contain bytes/size, not a path. The
            # dispatched read path is authoritative even if a reply adds one.
            path = (row.get("path") if isinstance(merged_files, list) else arguments.get("path")) \
                if skill_id == "project_read_text" else row.get("path")
            path = _relative_location(path)
            if path is None:
                continue
            embed_id = row.get("embed_id")
            embed_id = embed_id if isinstance(embed_id, str) and 0 < len(embed_id) <= 128 else None
            source = source_id if isinstance(source_id, str) and 0 < len(source_id) <= 128 else None
            # A hosted file must point at the original saved embed; a remote
            # file must identify its executor-selected source, never a copy.
            if not source and not embed_id:
                continue
            line = row.get("line")
            line = line if isinstance(line, int) and not isinstance(line, bool) and line > 0 else None
            location = _document_location(row.get("location")) if skill_id == "project_search_text" else None
            identity = (path, source, embed_id, line, tuple(location.items()) if location else ())
            if identity in seen:
                continue
            seen.add(identity)
            reference: dict[str, Any] = {"project_id": project_id, "project_name": project_name, "path": path}
            if source:
                reference["source_id"] = source
            elif embed_id:
                reference["embed_id"] = embed_id
            if line:
                reference["line"] = line
            if location:
                reference["location"] = location
            revision_hash = _valid_revision_hash(row.get("expected_base"))
            if revision_hash:
                reference["expected_base"] = revision_hash
            if request.get("team_id"):
                reference["team_id"] = request["team_id"]
            references.append(reference)
    if not references:
        if retry:
            preview["operation_outcome"] = retry
        elif search_target and completed_search and matches_found == 0 and not incomplete:
            preview["operation_outcome"] = "no_matches"
        else:
            return None
        if scope := _relative_location(arguments.get("path")):
            preview["scope"] = scope
        return preview
    preview["results"] = references[:100]
    if search_target:
        # Put bounded diagnostics alongside the first encrypted reference so
        # older cards keep their shape and no file bytes are copied into chat.
        if (scope := _relative_location(arguments.get("path"))) is not None:
            references[0]["scope"] = scope
        references[0]["match_count"] = min(matches_found, 1_000_000_000)
        if incomplete:
            references[0]["match_count_lower_bound"] = True
    return preview


async def publish_project_file_reference_preview(
    *, preview: dict[str, Any], request_data: Any, cache_service: Any, directus_service: Any,
    encryption_service: Any, user_vault_key_id: str | None, task_id: str, log_prefix: str,
    inline: bool = False,
) -> str | None:
    """Publish through the regular encrypted/recoverable embed pipeline.

    A remote or device read completes in a continuation; a hosted-sandbox read
    completes inline in the current stream (``inline=True``). Both publish the
    same reference-only card after the same superseded-turn recheck.
    """
    from backend.core.api.app.services.embed_service import EmbedService

    focus = request_data.active_project_focus or {}
    if ((not inline and not request_data.is_async_skill_continuation)
            or focus.get("project_id") != preview.get("project_id")
            or not cache_service or not directus_service or not user_vault_key_id):
        return None
    # Reapply the field allowlist at publication: no model/client-supplied
    # content, snippets, keys or nested arbitrary metadata. Revalidate the
    # revision marker separately so caller-supplied text cannot be published.
    allowed = {"project_id", "project_name", "path", "source_id", "embed_id", "line", "team_id"}
    results = []
    for row in preview.get("results", [])[:100]:
        if not isinstance(row, dict) or row.get("project_id") != focus["project_id"]:
            continue
        reference = {key: value for key, value in row.items() if key in allowed}
        if preview.get("search_target") == "content" and (location := _document_location(row.get("location"))):
            reference["location"] = location
        revision_hash = _valid_revision_hash(row.get("expected_base"))
        if revision_hash:
            reference["expected_base"] = revision_hash
        if not results and preview.get("skill_id") == "search":
            if (scope := _relative_location(row.get("scope"))) is not None:
                reference["scope"] = scope
            if (count := _match_count(row.get("match_count"))) is not None:
                reference["match_count"] = count
                if row.get("match_count_lower_bound") is True:
                    reference["match_count_lower_bound"] = True
        results.append(reference)
    outcome = preview.get("operation_outcome")
    if (preview.get("skill_id") not in {"search", "read"}
            or not results and (not isinstance(outcome, str)
                                or outcome not in {"no_matches", *_ACTIONABLE_READ_FAILURES.values()})):
        return None
    # Dispatch-time fencing cannot cover time spent queued in Celery. Recheck
    # the original user turn immediately before recoverable publication.
    from backend.apps.ai.tasks.async_skill_continuation import async_skill_latest_user_turn_key
    from backend.shared.python_utils.chat_recovery_context import RequiredRecoveryOutputError
    from backend.shared.python_utils.recent_work_summary_client import authoritative_context_turn_id

    current_turn = await cache_service.get(
        async_skill_latest_user_turn_key(request_data.user_id, request_data.chat_id),
    )
    if current_turn != authoritative_context_turn_id(request_data):
        raise RequiredRecoveryOutputError("Project file reference belongs to a superseded user turn")
    service = EmbedService(cache_service, directus_service, encryption_service)
    created = await service.create_embeds_from_skill_results(
        app_id="projects", skill_id=preview["skill_id"], results=results,
        chat_id=request_data.chat_id, message_id=request_data.message_id,
        user_id=request_data.user_id, user_id_hash=request_data.user_id_hash,
        user_vault_key_id=user_vault_key_id, task_id=task_id, log_prefix=log_prefix,
        request_metadata={
            "query": preview.get("query", ""),
            **({"project_reference_outcome": outcome, "project_name": str(preview.get("project_name") or "")[:160],
                "scope": _relative_location(preview.get("scope"))} if not results else {}),
            **({"search_target": preview["search_target"]}
               if preview.get("skill_id") == "search"
               and preview.get("search_target") in {"files", "content"} else {}),
        },
    )
    if not created:
        raise RuntimeError("Project file reference preview publication failed")
    return created["embed_reference"]


async def publish_inline_project_file_reference(
    *, request_data: Any, skill_id: str, operation_arguments: dict[str, Any], envelope: dict[str, Any],
    cache_service: Any, directus_service: Any, encryption_service: Any, user_vault_key_id: str | None,
    task_id: str, log_prefix: str,
) -> str | None:
    """Reference card for a read/search the hosted sandbox answered inline; None when it shows nothing."""
    request = {
        "active_project_focus": request_data.active_project_focus or {},
        "project_focus_candidates": list(getattr(request_data, "project_focus_candidates", None) or []),
        "team_id": getattr(request_data, "team_id", None),
    }
    if scope := _relative_location(envelope.get("scope")):
        operation_arguments = {**operation_arguments, "path": scope}
    preview = build_project_file_reference_preview(
        context={"app_id": "system", "skill_id": skill_id, "request_data": request,
                 "tool_arguments": operation_arguments},
        completed_results=[envelope], result_status="completed",
    )
    if not preview:
        return None
    return await publish_project_file_reference_preview(
        preview=preview, request_data=request_data, cache_service=cache_service,
        directus_service=directus_service, encryption_service=encryption_service,
        user_vault_key_id=user_vault_key_id, task_id=task_id, log_prefix=log_prefix, inline=True,
    )
