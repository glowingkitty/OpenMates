"""Internal-only runtime IPC for API-owned memory-only summary ciphertexts.

Not a public/developer API and never added to Caddy's public allowlist. The
existing internal service credential, live chat ownership and current AI task
binding are mandatory. No paid inference runs here. Request/response contents
must never be attached to logs, traces, jobs, storage or snapshots.
"""

from __future__ import annotations

import hashlib
import time
from dataclasses import asdict, replace

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from backend.core.api.app.services.direct_chat_access import is_direct_chat, require_direct_chat_access
from backend.core.api.app.utils.internal_auth import VerifiedInternalRequest
from backend.shared.python_utils.recent_work_summary_cache import (
    recent_work_summary_cache, transient_context_handoff_store,
)

router = APIRouter(prefix="/internal/recent-work", tags=["Internal Services"],
                   dependencies=[VerifiedInternalRequest], include_in_schema=False)


class _TurnBinding(BaseModel):
    model_config = ConfigDict(extra="forbid")
    owner_id: str = Field(min_length=1, max_length=100)
    current_chat_id: str = Field(min_length=1, max_length=100)
    task_id: str = Field(min_length=1, max_length=100)


class _SummaryWrite(_TurnBinding):
    project_id: str | None = Field(default=None, max_length=100)
    revision: str = Field(min_length=1, max_length=100)
    text: str = Field(min_length=1, max_length=4_000, repr=False)
    active: bool = False
    assistant_completed_at: float | None = None
    completion_ticket: str | None = Field(default=None, max_length=100, repr=False)


class _SummaryActive(_TurnBinding):
    turn_id: str = Field(min_length=1, max_length=100)
    summary: str | None = Field(default=None, max_length=4000, repr=False)
    summary_version: int | None = Field(default=None, ge=0)
    active_goal: str | None = Field(default=None, max_length=4000, repr=False)


class _CompletionMint(_TurnBinding):
    turn_id: str = Field(min_length=1, max_length=100)
    revision: str = Field(min_length=1, max_length=100)


class _SummaryRead(_TurnBinding):
    # Older workers supply a fresh ID shortlist. New workers let the API inspect
    # its own memory-only owner index and authorize each candidate here.
    authorized_chat_ids: list[str] | None = Field(default=None, max_length=128)
    current_project_id: str | None = Field(default=None, max_length=100)
    project_scope_only: bool = False


async def _parse(request: Request, model: type[BaseModel], *, max_bytes: int = 64_000) -> BaseModel:
    # Ordinary FastAPI 422 responses echo invalid input, potentially including a
    # summary. Keep all validation errors content-free, including middleware logs.
    try:
        body = await request.body()
        if len(body) > max_bytes:
            raise ValueError("oversized")
        return model.model_validate_json(body)
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid recent-work request") from None


async def _live_chat_scopes(directus, owner_id: str, chat_ids: list[str],
                            *, verify_direct: bool = True) -> dict[str, tuple[str | None, bool]]:
    """Return fresh accessible chat scopes: (Team hash or Personal, direct)."""
    if not chat_ids:
        return {}
    rows = await directus.get_items("chats", params={
        "filter[id][_in]": ",".join(chat_ids),
        "fields": "id,hashed_user_id,hashed_team_id,chat_visibility,participant_user_hashes,"
                  "participant_key_envelopes,encrypted_chat_key",
        "limit": len(chat_ids),
    }, no_cache=True, admin_required=True)
    if not isinstance(rows, list):
        return {}
    owner_hash = hashlib.sha256(owner_id.encode()).hexdigest()
    team_hashes = {row.get("hashed_team_id") for row in rows if isinstance(row, dict)
                   and row.get("hashed_team_id") and not is_direct_chat(row)}
    active_teams: set[str] = set()
    if team_hashes:
        memberships = await directus.get_items("team_memberships", params={
            "filter[hashed_user_id][_eq]": owner_hash,
            "filter[hashed_team_id][_in]": ",".join(team_hashes),
            "filter[status][_eq]": "active", "fields": "hashed_team_id", "limit": len(team_hashes),
        }, no_cache=True, admin_required=True)
        teams = await directus.get_items("teams", params={
            "filter[hashed_team_id][_in]": ",".join(team_hashes),
            "filter[status][_eq]": "active", "fields": "hashed_team_id", "limit": len(team_hashes),
        }, no_cache=True, admin_required=True)
        if isinstance(memberships, list) and isinstance(teams, list):
            member_hashes = {row.get("hashed_team_id") for row in memberships if isinstance(row, dict)}
            live_hashes = {row.get("hashed_team_id") for row in teams if isinstance(row, dict)}
            active_teams = team_hashes & member_hashes & live_hashes
    scopes = {}
    for row in rows:
        if not isinstance(row, dict) or not row.get("id"):
            continue
        chat_id = str(row["id"])
        team_hash = row.get("hashed_team_id")
        if is_direct_chat(row):
            if verify_direct:
                try:
                    await require_direct_chat_access(directus, row, owner_id)
                except (PermissionError, ValueError):
                    continue
            scopes[chat_id] = (team_hash, True)
        elif team_hash is None and row.get("hashed_user_id") == owner_hash:
            scopes[chat_id] = (None, False)
        elif isinstance(team_hash, str) and team_hash in active_teams:
            scopes[chat_id] = (team_hash, False)
    return scopes


async def _live_owned_chat_ids(directus, owner_id: str, chat_ids: list[str]) -> set[str]:
    return set(await _live_chat_scopes(directus, owner_id, chat_ids))


async def _services_and_authority(request: Request, binding: _TurnBinding, *, completion_permit=None):
    state = request.app.state
    cache = getattr(state, "cache_service", None)
    directus = getattr(state, "directus_service", None)
    encryption = getattr(state, "encryption_service", None)
    if not all((cache, directus, encryption)):
        raise HTTPException(status_code=503, detail="Recent-work runtime unavailable")
    try:
        owned = await _live_owned_chat_ids(directus, binding.owner_id, [binding.current_chat_id])
        current = await cache.get_active_ai_task(binding.current_chat_id)
        vault_key_id = await cache.get_user_vault_key_id(binding.owner_id)
    except Exception:
        raise HTTPException(status_code=503, detail="Recent-work authority unavailable") from None
    if (binding.current_chat_id not in owned or not vault_key_id
            or completion_permit is None and current != binding.task_id):
        raise HTTPException(status_code=403, detail="Recent-work turn authority denied")
    return cache, directus, encryption, vault_key_id


class _ContextBinding(_TurnBinding):
    turn_id: str = Field(min_length=1, max_length=100)
    request_id: str = Field(min_length=1, max_length=100)


class _ContextSeal(_ContextBinding):
    fields: dict = Field(repr=False)


class _ContextOpen(_ContextBinding):
    reference: str = Field(min_length=1, max_length=100, repr=False)


async def _context_authority(request: Request, payload: _ContextBinding):
    from backend.apps.ai.tasks.async_skill_continuation import async_skill_latest_user_turn_key
    state = request.app.state
    cache, directus, encryption = state.cache_service, state.directus_service, state.encryption_service
    try:
        owned = await _live_owned_chat_ids(directus, payload.owner_id, [payload.current_chat_id])
        latest = await cache.get(async_skill_latest_user_turn_key(payload.owner_id, payload.current_chat_id))
        vault_key_id = await cache.get_user_vault_key_id(payload.owner_id)
    except Exception:
        raise HTTPException(status_code=503, detail="Transient context authority unavailable") from None
    if payload.current_chat_id not in owned or latest != payload.turn_id or not vault_key_id:
        raise HTTPException(status_code=403, detail="Transient context authority denied")
    return cache, directus, encryption, vault_key_id


async def _validate_context_projects(payload, fields, directus, cache):
    """A handoff cannot outlive live Project access or its authorized base Focus."""
    from backend.core.api.app.services.project_write_authorization_service import ProjectWriteAuthorizationService
    service = ProjectWriteAuthorizationService(directus, cache)
    project_fields = ("project_focus_catalog", "project_focus_documents", "project_context_documents")
    ids = {row.get("project_id") for key, values in fields.items()
           if key != "async_tool_history" and isinstance(values, list)
           for row in values if isinstance(row, dict) and row.get("project_id")}
    private_completion = fields.get("async_tool_completion")
    if private_completion is not None:
        if not isinstance(private_completion, dict):
            raise HTTPException(status_code=403, detail="Private tool result Project binding required")
        project_id = private_completion.get("project_id")
        if project_id is not None and (not isinstance(project_id, str) or not project_id):
            raise HTTPException(status_code=403, detail="Private tool result Project binding required")
        if project_id:
            ids.add(project_id)
        else:
            # Same-turn producer results for ordinary skills share the private
            # handoff, but have no Project binding. Legacy Project file results
            # still require their explicit active-Project authority.
            marker = fields.get("same_turn_checkpoint")
            metadata = private_completion.get("request_metadata") or {}
            marker_batch = marker.get("batch_id") if isinstance(marker, dict) else None
            early_batch = metadata.get("same_turn_batch_id") if isinstance(metadata, dict) else None
            batch_id = marker_batch or early_batch
            if (not isinstance(marker, dict) or not isinstance(batch_id, str)
                    or not 0 < len(batch_id) <= 128
                    or (marker_batch and early_batch and marker_batch != early_batch)
                    or (isinstance(private_completion.get("tool_name"), str)
                        and private_completion["tool_name"].startswith("project_"))):
                raise HTTPException(status_code=403, detail="Private tool result Project binding required")
    private_history = fields.get("async_tool_history")
    if private_history is not None:
        if (not isinstance(private_history, list)
                or any(not isinstance(entry, dict)
                       or not isinstance(entry.get("project_id"), str)
                       or not entry["project_id"] for entry in private_history)):
            raise HTTPException(status_code=403, detail="Private tool history Project binding required")
        for entry in private_history:
            ids.add(entry["project_id"])
    if not ids and not any(fields.get(key) for key in project_fields):
        return
    try:
        binding = await service.get_active_focus(user_id=payload.owner_id, chat_id=payload.current_chat_id)
        if (isinstance(private_completion, dict) and private_completion.get("project_id")
                and (not binding or binding.get("project_id") != private_completion["project_id"])):
            raise ValueError("Private tool result Project focus changed")
        if isinstance(private_history, list) and any(
            isinstance(entry, dict) and entry.get("project_id") != (binding or {}).get("project_id")
            for entry in private_history
        ):
            raise ValueError("Private tool history Project focus changed")
        if any(fields.get(key) for key in project_fields) and not binding:
            raise ValueError("Missing current Project")
        if binding:
            ids.add(binding["project_id"])
        if len(ids) > 20:
            raise ValueError("Project bound exceeded")
        for project_id in ids:
            await service._require_project_access(payload.owner_id, project_id,
                (binding or {}).get("team_id"), write=False)
        return (binding["project_id"], binding.get("activation_id", "")) if binding else None
    except Exception:
        raise HTTPException(status_code=403, detail="Transient context Project authority denied") from None


@router.post("/context/seal")
async def seal_context(request: Request) -> JSONResponse:
    payload = await _parse(request, _ContextSeal, max_bytes=256_000)
    _cache, _directus, encryption, key = await _context_authority(request, payload)
    try:
        project_binding = await _validate_context_projects(payload, payload.fields, _directus, _cache)
        reference = await transient_context_handoff_store.seal(
            owner_id=payload.owner_id, chat_id=payload.current_chat_id, turn_id=payload.turn_id,
            request_id=payload.request_id, fields=payload.fields, encryption=encryption, vault_key_id=key,
            project_binding=project_binding,
        )
        await _context_authority(request, payload)
    except HTTPException:
        transient_context_handoff_store.revoke(owner_id=payload.owner_id, chat_id=payload.current_chat_id)
        raise
    except Exception:
        raise HTTPException(status_code=503, detail="Transient context sealing unavailable") from None
    return JSONResponse({"reference": reference}, headers={"Cache-Control": "no-store"})


@router.post("/context/open")
async def open_context(request: Request) -> JSONResponse:
    payload = await _parse(request, _ContextOpen)
    _cache, _directus, encryption, key = await _context_authority(request, payload)
    try:
        fields = await transient_context_handoff_store.open(payload.reference,
            owner_id=payload.owner_id, chat_id=payload.current_chat_id, turn_id=payload.turn_id,
            request_id=payload.request_id, encryption=encryption, vault_key_id=key,
        )
        await _context_authority(request, payload)
        if fields:
            binding = await _validate_context_projects(payload, fields, _directus, _cache)
            if binding != transient_context_handoff_store.project_binding(payload.reference):
                raise HTTPException(status_code=403, detail="Transient Project activation changed")
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=503, detail="Transient context loading unavailable") from None
    return JSONResponse({"fields": fields}, headers={"Cache-Control": "no-store"})


@router.post("/context/release")
async def release_context(request: Request) -> JSONResponse:
    """Release a completed same-turn handoff by its exact owner/turn/request binding."""
    payload = await _parse(request, _ContextOpen)
    state = request.app.state
    try:
        owned = await _live_owned_chat_ids(
            state.directus_service, payload.owner_id, [payload.current_chat_id],
        )
        if payload.current_chat_id not in owned:
            raise HTTPException(status_code=403, detail="Transient context authority denied")
        released = transient_context_handoff_store.release(
            payload.reference, owner_id=payload.owner_id,
            chat_id=payload.current_chat_id, turn_id=payload.turn_id,
            request_id=payload.request_id,
        )
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=503, detail="Transient context release unavailable") from None
    return JSONResponse({"released": released}, headers={"Cache-Control": "no-store"})


@router.post("/active")
async def mark_active_summary(request: Request) -> JSONResponse:
    from backend.apps.ai.tasks.async_skill_continuation import async_skill_latest_user_turn_key
    payload = await _parse(request, _SummaryActive)
    cache, directus, encryption, key = await _services_and_authority(request, payload)
    if await cache.get(async_skill_latest_user_turn_key(payload.owner_id, payload.current_chat_id)) != payload.turn_id:
        raise HTTPException(status_code=403, detail="Active summary turn authority denied")
    stored = recent_work_summary_cache.mark_active(owner_id=payload.owner_id, chat_id=payload.current_chat_id,
                                                  vault_key_id=key, task_id=payload.task_id)
    if not stored and ((payload.summary and payload.summary_version is not None) or payload.active_goal):
        from backend.core.api.app.services.project_write_authorization_service import ProjectWriteAuthorizationService
        binding = await ProjectWriteAuthorizationService(directus, cache).get_active_focus(
            user_id=payload.owner_id, chat_id=payload.current_chat_id)
        stored = await recent_work_summary_cache.put(owner_id=payload.owner_id, chat_id=payload.current_chat_id,
            project_id=(binding or {}).get("project_id"),
            revision=(f"{payload.task_id}:client-summary:{payload.summary_version}" if payload.summary and payload.summary_version is not None
                      else f"{payload.task_id}:active-goal:{payload.turn_id}"),
            text=(payload.summary if payload.summary and payload.summary_version is not None
                  else "Current active user request (no assistant completion): " + payload.active_goal),
            vault_key_id=key, encryption=encryption, authorized=True, active=True,
            assistant_completed_at=None, active_task_id=payload.task_id,
            source_kind=("authorized_client_chat_summary" if payload.summary and payload.summary_version is not None
                         else "authorized_active_request_goal"))
    # Revocation or a queued/new user turn during Vault I/O cannot retain an old active copy.
    if (await cache.get_active_ai_task(payload.current_chat_id) != payload.task_id
            or await cache.get(async_skill_latest_user_turn_key(payload.owner_id, payload.current_chat_id)) != payload.turn_id
            or payload.current_chat_id not in await _live_owned_chat_ids(directus, payload.owner_id, [payload.current_chat_id])):
        recent_work_summary_cache.revoke_chat(owner_id=payload.owner_id, chat_id=payload.current_chat_id)
        stored = False
    return JSONResponse({"stored": stored}, headers={"Cache-Control": "no-store"})


@router.post("/completion")
async def mint_completion(request: Request) -> JSONResponse:
    payload = await _parse(request, _CompletionMint)
    cache, *_ = await _services_and_authority(request, payload)
    from backend.apps.ai.tasks.async_skill_continuation import async_skill_latest_user_turn_key
    if await cache.get(async_skill_latest_user_turn_key(payload.owner_id, payload.current_chat_id)) != payload.turn_id:
        return JSONResponse({"ticket": None}, headers={"Cache-Control": "no-store"})
    ticket = recent_work_summary_cache.mint_completion_permit(
        owner_id=payload.owner_id, chat_id=payload.current_chat_id,
        task_id=payload.task_id, revision=payload.revision, turn_id=payload.turn_id,
    )
    return JSONResponse({"ticket": ticket}, headers={"Cache-Control": "no-store"})


@router.post("/write")
async def write_summary(request: Request) -> JSONResponse:
    payload = await _parse(request, _SummaryWrite)
    permit = recent_work_summary_cache.completion_permit(
        payload.completion_ticket, owner_id=payload.owner_id, chat_id=payload.current_chat_id,
        task_id=payload.task_id, revision=payload.revision,
    ) if payload.completion_ticket else None
    if payload.completion_ticket and permit is None:
        return JSONResponse({"stored": False}, headers={"Cache-Control": "no-store"})
    cache, directus, encryption, vault_key_id = await _services_and_authority(request, payload, completion_permit=permit)
    try:
        stored = await recent_work_summary_cache.put(
            owner_id=payload.owner_id, chat_id=payload.current_chat_id,
            project_id=payload.project_id, revision=payload.revision, text=payload.text,
            vault_key_id=vault_key_id, encryption=encryption, authorized=True,
            active=False if permit else payload.active,
            assistant_completed_at=permit.assistant_completed_at if permit else payload.assistant_completed_at,
            source_updated_at=permit.assistant_completed_at if permit else None,
        )
        # Turn takeover during Vault I/O invalidates the write as well as reads.
        still_owned = await _live_owned_chat_ids(directus, payload.owner_id, [payload.current_chat_id])
        still_permitted = recent_work_summary_cache.completion_permit(
            payload.completion_ticket, owner_id=payload.owner_id, chat_id=payload.current_chat_id,
            task_id=payload.task_id, revision=payload.revision,
        ) is permit if permit else await cache.get_active_ai_task(payload.current_chat_id) == payload.task_id
        if not still_permitted or payload.current_chat_id not in still_owned:
            recent_work_summary_cache.discard_revision(owner_id=payload.owner_id, chat_id=payload.current_chat_id,
                                                       revision=payload.revision)
            stored = False
        if permit:
            recent_work_summary_cache.consume_completion_permit(payload.completion_ticket)
    except Exception:
        raise HTTPException(status_code=503, detail="Recent-work write unavailable") from None
    return JSONResponse({"stored": stored}, headers={"Cache-Control": "no-store"})


@router.post("/read")
async def read_summaries(request: Request) -> JSONResponse:
    payload = await _parse(request, _SummaryRead)
    cache, directus, encryption, vault_key_id = await _services_and_authority(request, payload)

    async def current_project_activation() -> str | None:
        from backend.core.api.app.services.project_write_authorization_service import ProjectWriteAuthorizationService

        binding = await ProjectWriteAuthorizationService(directus, cache).get_active_focus(
            user_id=payload.owner_id, chat_id=payload.current_chat_id,
        )
        if binding and binding.get("project_id") == payload.current_project_id:
            return binding.get("activation_id")
        return None

    try:
        activation = await current_project_activation() if payload.project_scope_only and payload.current_project_id else None
        if payload.project_scope_only and not activation:
            return JSONResponse({"summaries": []}, headers={"Cache-Control": "no-store"})
        sources = (recent_work_summary_cache.candidates(
            owner_id=payload.owner_id, authorized_chat_ids=payload.authorized_chat_ids,
        ) if payload.authorized_chat_ids is not None else recent_work_summary_cache.owner_candidates(
            owner_id=payload.owner_id,
        ))
        sources = [source for source in sources if source.chat_id != payload.current_chat_id
                   and (not payload.project_scope_only or source.project_id == payload.current_project_id)]
        sources.sort(key=lambda source: (
            source.project_id != payload.current_project_id if payload.current_project_id else True,
            -source.source_updated_at,
        ))
        # The underlying cache has at most 512 entries globally. Bound even a
        # replacement cache and authorize in batches so revoked leading sources
        # cannot displace useful cross-Project references before the final cap.
        sources = sources[:512]
        current_scopes = await _live_chat_scopes(directus, payload.owner_id, [payload.current_chat_id])
        if payload.current_chat_id not in current_scopes:
            raise HTTPException(status_code=403, detail="Recent-work turn authority denied")
        current_team = current_scopes[payload.current_chat_id][0]
        summaries = []
        for offset in range(0, len(sources), 64):
            if len(summaries) >= 24:
                break
            batch = sources[offset:offset + 64]
            scopes = await _live_chat_scopes(directus, payload.owner_id,
                                             [source.chat_id for source in batch], verify_direct=False)
            owned = {chat_id for chat_id, scope in scopes.items() if scope == (current_team, False)}
            live_tasks = await cache.get_active_ai_tasks([source.chat_id for source in batch if source.chat_id in owned])
            for source in batch:
                if len(summaries) >= 24:
                    break
                if source.chat_id not in scopes:
                    recent_work_summary_cache.revoke_chat(owner_id=payload.owner_id, chat_id=source.chat_id)
                    continue
                if source.chat_id not in owned:
                    continue
                active = source.active and source.chat_id in live_tasks and (source.active_task_id is None or live_tasks[source.chat_id] == source.active_task_id)
                recent_completion = (source.assistant_completed_at is not None
                                     and 0 <= time.time() - source.assistant_completed_at < 30 * 60)
                if not active and not recent_completion:
                    continue
                summary = await recent_work_summary_cache.get(
                    owner_id=payload.owner_id, chat_id=source.chat_id, authorized_chat_ids=owned,
                    vault_key_id=vault_key_id, encryption=encryption,
                )
                if summary is not None and summary.source.revision == source.revision:
                    summaries.append({"source": asdict(replace(summary.source, active=active)), "text": summary.text})
        still_scopes = await _live_chat_scopes(
            directus, payload.owner_id, [payload.current_chat_id] + [item["source"]["chat_id"] for item in summaries],
        )
        current_scope = still_scopes.get(payload.current_chat_id)
        scoped_sources = {item["source"]["chat_id"] for item in summaries
                          if current_scope is not None
                          and still_scopes.get(item["source"]["chat_id"]) == (current_scope[0], False)}
        for item in summaries:
            if item["source"]["chat_id"] not in still_scopes:
                recent_work_summary_cache.revoke_chat(owner_id=payload.owner_id, chat_id=item["source"]["chat_id"])
        still_active = await cache.get_active_ai_tasks([
            item["source"]["chat_id"] for item in summaries if item["source"]["active"] and item["source"]["chat_id"] in scoped_sources
        ])
        current_revisions = {source.chat_id: source.revision for source in
                             recent_work_summary_cache.owner_candidates(owner_id=payload.owner_id)}
        summaries = [item for item in summaries if item["source"]["chat_id"] in scoped_sources
                     and current_revisions.get(item["source"]["chat_id"]) == item["source"]["revision"]
                     and item["source"]["expires_at"] > time.time()
                     and (not item["source"]["active"] or (
                         item["source"]["chat_id"] in still_active and (
                             item["source"]["active_task_id"] is None
                             or still_active[item["source"]["chat_id"]] == item["source"]["active_task_id"])))
                     and (item["source"]["active"] or (
                         item["source"]["assistant_completed_at"] is not None
                         and 0 <= time.time() - item["source"]["assistant_completed_at"] < 30 * 60))]
        if (await cache.get_active_ai_task(payload.current_chat_id) != payload.task_id
                or current_scope is None):
            raise HTTPException(status_code=403, detail="Recent-work turn authority denied")
        if activation and await current_project_activation() != activation:
            summaries = []
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=503, detail="Recent-work read unavailable") from None
    return JSONResponse({"summaries": summaries}, headers={"Cache-Control": "no-store"})
