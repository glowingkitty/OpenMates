# backend/core/api/app/routes/projects.py
#
# Authenticated Projects V1 API. All user-facing metadata is already encrypted
# by the client; the API only stores hashed identifiers and opaque ciphertexts.

import hashlib
import logging
import time
import uuid
from functools import lru_cache
from typing import Annotated, Any, Dict, List, Literal, Optional

import httpx
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field, model_validator
from starlette.concurrency import run_in_threadpool

from backend.apps.ai.processing.project_presentation import PresentationSuggestRequest, suggest_project_presentation
from backend.apps.ai.processing.workspace_ask_planner import WorkspaceAskPlanningError, run_chat_project_title, run_project_ask_pipeline
from backend.core.api.app.models.user import User
from backend.core.api.app.routes.auth_routes.auth_dependencies import get_current_user, get_current_user_or_api_key
from backend.core.api.app.services.feature_availability_guards import ensure_projects_enabled
from backend.core.api.app.services.feature_availability_service import (
    PLATFORM_FEATURES,
    FeatureAvailabilityService,
)
from backend.core.api.app.services.data_layer_client import create_client
from backend.core.api.app.services.directus import DirectusService
from backend.core.api.app.services.directus.project_methods import ProjectMoveError
from backend.core.api.app.services.directus.team_methods import TeamPermissionError
from backend.core.api.app.services.directus.user.device_management import _normalize_device_list
from backend.core.api.app.services.limiter import limiter
from backend.core.api.app.services.project_remote_access_service import (
    ProjectRemoteAccessError,
    ProjectRemoteAccessService,
    resolve_root_chat_id,
    CREATE_SOURCE_CAPABILITY,
    CREATE_SOURCE_OPERATION,
    SINGLE_USE_OPERATIONS,
    WRITE_OPERATIONS,
    USER_FILE_OPERATIONS,
    AGENT_CAPABILITY,
    AGENT_OPERATIONS,
)
from backend.core.api.app.services.project_write_authorization_service import (
    ProjectWriteAuthorizationError,
    ProjectWriteAuthorizationService,
)
from backend.core.api.app.services.personal_send_context_snapshot import (
    fresh_personal_project_candidates,
    personal_focus_inventory_revision,
    personal_focus_inventory_part_digests,
    read_personal_focus_inventory,
    safe_project_focus_projection,
    serialize_project_settings,
)
from backend.core.api.app.services.workflow_service import DirectusWorkflowRepository, WorkflowNotFoundError, WorkflowService
from backend.core.api.app.services.workspace_change_history_service import WorkspaceChangeHistoryService, build_history_commands, s3_workspace_history_archive_io
from backend.shared.python_utils.chat_orchestration_safety import timeline_switch_on
from backend.shared.python_utils.encrypted_slug_metadata import DuplicateObjectSlugError
from backend.core.api.app.services.project_context_selection_service import ProjectContextSelectionRequest

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/v1/projects", tags=["Projects"], dependencies=[Depends(ensure_projects_enabled)])

PROJECT_SOURCE_ID_MAX_LENGTH = 128
PROJECT_SOURCE_CIPHERTEXT_MAX_LENGTH = 128_000
PROJECT_SOURCE_CAPABILITIES_MAX_COUNT = 8
LOCAL_AGENTS_FEATURE = "platform:local-agents"
TEAM_READ_ROLES = {"owner", "admin", "member", "viewer"}
TEAM_MUTATE_ROLES = {"owner", "admin", "member"}
TEAM_ADMIN_ROLES = {"owner", "admin"}
TEAM_PROJECT_HISTORY_UNSUPPORTED = "TEAM_PROJECT_HISTORY_UNSUPPORTED"
TEAM_SOURCE_SAFE_FIELDS = {
    "source_id",
    "source_type",
    "encrypted_display_name",
    "encrypted_metadata",
    "capabilities",
    "status",
    "created_at",
    "updated_at",
    "last_indexed_at",
}


def _project_mutation_permissions(role: str | None) -> Dict[str, bool]:
    can_mutate = role is None or role in TEAM_MUTATE_ROLES
    can_admin = role is None or role in TEAM_ADMIN_ROLES
    return {
        "create": can_mutate,
        "update": can_mutate,
        "archive": can_mutate,
        "delete": can_admin,
        "settings": can_admin,
        "manage_any_items": can_admin,
        "manage_any_sources": can_admin,
        "manage_own_items": can_mutate,
        "manage_own_sources": can_mutate,
    }


async def _project_client_projection(
    directus_service: DirectusService,
    project: Dict[str, Any],
    user_id: str,
    team_id: str | None,
    role: str | None,
) -> Dict[str, Any]:
    wrappers = await directus_service.project.list_project_key_wrappers(user_id, project["project_id"], team_id=team_id)
    return {
        **project,
        "key_wrappers": wrappers,
        "mutation_permissions": _project_mutation_permissions(role),
    }


def get_directus_service(request: Request) -> DirectusService:
    if not hasattr(request.app.state, "directus_service"):
        logger.error("DirectusService not found in app.state")
        raise HTTPException(status_code=500, detail="Internal configuration error")
    return request.app.state.directus_service


def get_workspace_history_service(request: Request) -> WorkspaceChangeHistoryService:
    s3_service = getattr(request.app.state, "s3_service", None)
    if s3_service is not None:
        archive_writer, archive_reader = s3_workspace_history_archive_io(s3_service)
        return WorkspaceChangeHistoryService(request.app.state.directus_service, archive_writer=archive_writer, archive_reader=archive_reader)
    return WorkspaceChangeHistoryService(request.app.state.directus_service)


def hash_id(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


async def _require_project_role(
    directus_service: DirectusService,
    team_id: str | None,
    user_id: str,
    allowed_roles: set[str],
) -> dict[str, Any] | None:
    if not team_id:
        return None
    try:
        return await directus_service.team.require_team_role(team_id, user_id, allowed_roles)
    except TeamPermissionError as exc:
        raise HTTPException(status_code=403, detail="TEAM_PERMISSION_DENIED") from exc


def _require_team_project_wrapper(payload: dict[str, Any], team_id: str | None) -> None:
    wrappers = payload.get("key_wrappers") or []
    if not team_id:
        if any(wrapper.get("key_type") == "team" for wrapper in wrappers):
            raise HTTPException(status_code=400, detail="PROJECT_KEY_WRAPPER_CONTEXT_MISMATCH")
        return
    expected_team_hash = hash_id(team_id)
    if not wrappers or not all(
        wrapper.get("key_type") == "team"
        and wrapper.get("hashed_team_id") == expected_team_hash
        and isinstance(wrapper.get("team_key_epoch"), int)
        and wrapper.get("team_key_epoch") >= 1
        for wrapper in wrappers
    ):
        raise HTTPException(status_code=400, detail="TEAM_PROJECT_KEY_WRAPPER_REQUIRED")


class ProjectKeyWrapperRequest(BaseModel):
    key_type: Literal["master", "chat", "project", "plan", "team"]
    hashed_chat_id: Optional[str] = None
    hashed_plan_id: Optional[str] = None
    hashed_team_id: Optional[str] = None
    team_key_epoch: Optional[int] = Field(default=None, ge=1)
    encrypted_project_key: str = Field(min_length=1)
    wrapper_version: int = Field(default=1, ge=1)
    created_at: Optional[int] = None
    expires_at: Optional[int] = None


async def _record_project_history(
    history_service: WorkspaceChangeHistoryService,
    user_id: str,
    *,
    source: str = "web",
    action_type: str,
    entries: list[dict[str, Any]],
    redacted_summary: str,
) -> dict[str, Any]:
    history = await history_service.record_change_set(
        user_id=user_id,
        source=source,
        namespace="projects",
        action_type=action_type,
        entries=entries,
        redacted_summary=redacted_summary,
    )
    return {**history, **build_history_commands(history["change_set"]["change_set_id"], history["entries"])}


def _project_ask_fallback(message: str) -> Dict[str, Any]:
    return {
        "outcome": "fallback_to_chat",
        "applied": False,
        "fallback_to_chat": True,
        "fallback_message": message,
        "change_set_id": None,
        "summary": message,
        "changed_entries": [],
        "undo_all_command": None,
        "undo_entry_commands": [],
        "warnings": [],
    }


def _project_ask_applied_response(*, summary: str, history: dict[str, Any], extra: dict[str, Any]) -> Dict[str, Any]:
    return {
        "outcome": "applied",
        "applied": True,
        "fallback_to_chat": False,
        "fallback_message": None,
        "change_set_id": history["change_set"]["change_set_id"],
        "summary": summary,
        "changed_entries": history["entries"],
        "undo_all_command": history["undo_all_command"],
        "undo_entry_commands": history["undo_entry_commands"],
        "warnings": [],
        "history": history,
        **extra,
    }


def _project_ask_operation_for_patch(patch: dict[str, Any]) -> str:
    archive_only_fields = {"archived", "updated_at", "version"}
    return "archive" if patch and set(patch) <= archive_only_fields and patch.get("archived") is True else "update"


class ProjectCreateRequest(BaseModel):
    project_id: str
    encrypted_project_key: Optional[str] = None
    encrypted_name: str
    encrypted_slug: Optional[str] = Field(default=None, min_length=1)
    slug_lookup_hash: Optional[str] = Field(default=None, pattern="^[0-9a-f]{64}$")
    encrypted_description: Optional[str] = None
    encrypted_icon: Optional[str] = None
    encrypted_color: Optional[str] = None
    encrypted_category: Optional[str] = Field(default=None, max_length=4_000)
    encrypted_presentation_state: Optional[str] = Field(default=None, max_length=8_000)
    pinned: bool = False
    created_at: int
    updated_at: int
    last_opened_at: int
    key_wrappers: List[ProjectKeyWrapperRequest] = Field(default_factory=list)
    write_mode: Optional[Literal["apply_and_show", "always_ask"]]
    chat_organization_only: bool = False
    default_focus_id: str = Field(min_length=36, max_length=36)
    encrypted_settings: str = Field(min_length=1, max_length=350_000)

    @model_validator(mode="after")
    def require_encrypted_project_key(self) -> "ProjectCreateRequest":
        if self.write_mode is None and not self.chat_organization_only:
            raise ValueError("Choose a write policy before enabling Project file work")
        if not self.encrypted_project_key and not self.key_wrappers:
            raise ValueError("encrypted_project_key or key_wrappers is required")
        try:
            uuid.UUID(self.default_focus_id)
        except ValueError as exc:
            raise ValueError("default_focus_id must be a UUID") from exc
        return self


class ProjectUpdateRequest(BaseModel):
    encrypted_name: Optional[str] = None
    encrypted_slug: Optional[str] = Field(default=None, min_length=1)
    slug_lookup_hash: Optional[str] = Field(default=None, pattern="^[0-9a-f]{64}$")
    encrypted_description: Optional[str] = None
    encrypted_icon: Optional[str] = None
    encrypted_color: Optional[str] = None
    encrypted_category: Optional[str] = Field(default=None, max_length=4_000)
    encrypted_presentation_state: Optional[str] = Field(default=None, max_length=8_000)
    pinned: Optional[bool] = None
    archived: Optional[bool] = None
    updated_at: Optional[int] = None
    last_opened_at: Optional[int] = None
    version: Optional[int] = None


class ProjectRestoreRequest(BaseModel):
    entry_id: str = Field(min_length=1)
    state: Literal["before", "after"] = "after"


class ProjectAskPlanRequest(BaseModel):
    instruction: str = Field(min_length=1, max_length=20_000)
    chat_titles: Optional[List[Annotated[str, Field(max_length=200)]]] = Field(default=None, min_length=1, max_length=8)


class ProjectAskUpdateRequest(BaseModel):
    project_id: str = Field(min_length=1)
    patch: ProjectUpdateRequest


class ProjectAskDeleteRequest(BaseModel):
    project_id: str = Field(min_length=1)
    version: int | None = None


class ProjectAskRequest(BaseModel):
    instruction: str = Field(min_length=1, max_length=20_000)
    encrypted_create: ProjectCreateRequest | None = None
    encrypted_update: ProjectAskUpdateRequest | None = None
    encrypted_updates: list[ProjectAskUpdateRequest] | None = None
    exact_delete: ProjectAskDeleteRequest | None = None
    exact_deletes: list[ProjectAskDeleteRequest] | None = None


class ProjectMoveRequest(BaseModel):
    team_id: str
    confirmed: bool
    moved_at: int | None = None
    encrypted_slug: str | None = Field(default=None, min_length=1)
    slug_lookup_hash: str | None = Field(default=None, pattern="^[0-9a-f]{64}$")
    team_project_key_wrapper: ProjectKeyWrapperRequest

    @model_validator(mode="after")
    def require_matching_team_wrapper(self) -> "ProjectMoveRequest":
        wrapper = self.team_project_key_wrapper
        if (
            wrapper.key_type != "team"
            or wrapper.hashed_team_id != hash_id(self.team_id)
            or wrapper.team_key_epoch is None
            or wrapper.team_key_epoch < 1
            or wrapper.created_at is None
        ):
            raise ValueError("A matching Team Project key wrapper with a valid key epoch is required")
        return self


class FolderCreateRequest(BaseModel):
    folder_id: str
    parent_folder_id: Optional[str] = None
    encrypted_name: str
    encrypted_sort_key: Optional[str] = None
    created_at: int
    updated_at: int
    position: int = 0


class ProjectItemCreateRequest(BaseModel):
    project_item_id: str
    folder_id: Optional[str] = None
    item_type: str = Field(pattern="^(embed|chat|upload|workflow)$")
    target_id: str
    target_id_encrypted: str
    encrypted_display_name: Optional[str] = None
    encrypted_note: Optional[str] = None
    encrypted_metadata: Optional[str] = None
    created_at: int
    updated_at: int
    position: int = 0


class ProjectItemMoveRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    folder_id: Optional[str] = None
    encrypted_metadata: Optional[str] = Field(default=None, min_length=1, max_length=350_000)
    expected_item_revision: Optional[str] = Field(default=None, pattern="^[a-f0-9]{64}$")
    updated_at: int = Field(ge=1)

    @model_validator(mode="after")
    def validate_item_update(self):
        if not self.model_fields_set.intersection({"folder_id", "encrypted_metadata"}):
            raise ValueError("Provide folder_id or encrypted_metadata")
        if "encrypted_metadata" in self.model_fields_set and self.encrypted_metadata is None:
            raise ValueError("encrypted_metadata cannot be cleared")
        return self


class ProjectEmbedKeyRequest(BaseModel):
    hashed_embed_id: str
    key_type: str = Field(pattern="^(master|chat|project)$")
    hashed_chat_id: Optional[str] = None
    hashed_project_id: Optional[str] = None
    encrypted_embed_key: str
    created_at: int


class ProjectUploadEmbedRequest(BaseModel):
    embed: Dict[str, Any]
    embed_keys: List[ProjectEmbedKeyRequest]
    item: ProjectItemCreateRequest


class ProjectSourceCreateRequest(BaseModel):
    # Omitted in placeholder mode (``create_on_host_device``): the backend generates it.
    source_id: Optional[str] = Field(default=None, min_length=1, max_length=PROJECT_SOURCE_ID_MAX_LENGTH)
    # Placeholder mode: stable device hash of the connected host device that will
    # create a new folder + Git repository for this Project.
    create_on_host_device: Optional[str] = Field(default=None, pattern="^[a-f0-9]{64}$")
    source_type: Literal[
        "local_folder",
        "local_git_repository",
        "remote_folder",
        "remote_git_repository",
    ]
    encrypted_display_name: str = Field(max_length=PROJECT_SOURCE_CIPHERTEXT_MAX_LENGTH)
    encrypted_metadata: str = Field(max_length=PROJECT_SOURCE_CIPHERTEXT_MAX_LENGTH)
    capabilities: List[Literal["read", "search", "import", "write_request", "run_command", "agent"]] = Field(
        default_factory=list,
        max_length=PROJECT_SOURCE_CAPABILITIES_MAX_COUNT,
    )
    status: Literal["connected", "offline", "permission_required", "revoked"] = "connected"
    created_at: int
    updated_at: int
    last_indexed_at: Optional[int] = None

    @model_validator(mode="after")
    def validate_creation_mode(self) -> "ProjectSourceCreateRequest":
        if self.create_on_host_device is None:
            if not self.source_id:
                raise ValueError("source_id is required")
            return self
        if self.source_id or self.capabilities or self.last_indexed_at is not None:
            raise ValueError("Placeholder sources take no source_id, capabilities or index time")
        return self


class ProjectSourceCreationCompleteRequest(BaseModel):
    """Host-side completion of a placeholder after its folder was created."""

    model_config = ConfigDict(extra="forbid")

    source_type: Literal["local_folder", "local_git_repository"]
    encrypted_display_name: str = Field(min_length=1, max_length=PROJECT_SOURCE_CIPHERTEXT_MAX_LENGTH)
    encrypted_metadata: str = Field(min_length=1, max_length=PROJECT_SOURCE_CIPHERTEXT_MAX_LENGTH)
    capabilities: List[Literal["read", "search", "import", "write_request", "run_command"]] = Field(
        min_length=1, max_length=PROJECT_SOURCE_CAPABILITIES_MAX_COUNT,
    )
    updated_at: int

    @model_validator(mode="after")
    def validate_unique_capabilities(self) -> "ProjectSourceCreationCompleteRequest":
        if len(self.capabilities) != len(set(self.capabilities)):
            raise ValueError("Project source capabilities must be unique")
        return self


class ProjectSourceCapabilitiesUpdateRequest(BaseModel):
    capabilities: List[Literal["read", "search", "import", "write_request", "run_command", "agent"]] = Field(
        min_length=1,
        max_length=PROJECT_SOURCE_CAPABILITIES_MAX_COUNT,
    )
    updated_at: int

    @model_validator(mode="after")
    def validate_unique_capabilities(self) -> "ProjectSourceCapabilitiesUpdateRequest":
        if len(self.capabilities) != len(set(self.capabilities)):
            raise ValueError("Project source capabilities must be unique")
        return self


class ProjectRemoteAccessRequestCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    request_id: str = Field(min_length=1, max_length=128)
    requesting_client_id: str = Field(min_length=1, max_length=128)
    operation: Literal["list", "search", "read_text", "read_image_chunk", "read_file_chunk", "create_file", "update_file", "run_command", "git_status", "git_commit", "git_land", "create_source", "copy_entries", "move_entries", "agent_command", "agent_events"]
    key_epoch: int = Field(ge=1)
    encrypted_envelope: str = Field(min_length=1, max_length=350_000)
    chat_id: str | None = Field(default=None, min_length=1, max_length=128)
    operation_id: str | None = Field(default=None, min_length=1, max_length=128)
    proposal_digest: str | None = Field(default=None, pattern="^[a-f0-9]{64}$")
    user_initiated: bool = False

    @model_validator(mode="after")
    def require_write_context(self):
        if self.operation in WRITE_OPERATIONS and not (self.chat_id and self.operation_id and self.proposal_digest):
            raise ValueError("Project writes require an originating chat and committed proposal")
        if self.operation in USER_FILE_OPERATIONS and (not self.user_initiated or self.chat_id or self.operation_id or self.proposal_digest):
            raise ValueError("File transfers require an explicit user action without chat-write context")
        if self.operation in AGENT_OPERATIONS and (not self.user_initiated or self.operation_id or self.proposal_digest):
            raise ValueError("Agent operations require an explicit user action without write context")
        return self


class ProjectRemoteWriteAuthorizeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source_session_id: str = Field(min_length=1, max_length=128)


class DeletePrecheckRequest(BaseModel):
    chat_id: str


class DeletePrecheckResponse(BaseModel):
    requires_decision: bool
    protected_embed_ids: List[str]
    project_reference_counts: Dict[str, int]


class ProjectSettingsUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    write_mode: Optional[Literal["apply_and_show", "always_ask"]] = None
    auto_selection: bool | None = None
    focus_activation_policy: Optional[Literal["delayed", "immediate", "approval"]] = None
    default_focus_id: Optional[str] = Field(default=None, min_length=36, max_length=36)
    encrypted_settings: Optional[str] = Field(default=None, min_length=1, max_length=350_000)
    updated_at: Optional[int] = None

    @model_validator(mode="after")
    def validate_update(self):
        supplied = self.model_fields_set - {"updated_at"}
        if not supplied:
            raise ValueError("At least one Project setting must be supplied")
        if "auto_selection" in supplied and self.auto_selection is None:
            raise ValueError("auto_selection cannot be cleared")
        if "focus_activation_policy" in supplied and self.focus_activation_policy is None:
            raise ValueError("focus_activation_policy cannot be cleared")
        if "encrypted_settings" in self.model_fields_set and self.encrypted_settings is None:
            raise ValueError("encrypted_settings cannot be cleared")
        if self.default_focus_id is not None and "encrypted_settings" not in self.model_fields_set:
            raise ValueError("Changing the default focus requires encrypted_settings")
        if self.default_focus_id is not None:
            try:
                uuid.UUID(self.default_focus_id)
            except ValueError as exc:
                raise ValueError("default_focus_id must be a UUID") from exc
        return self


class ProjectFocusActivateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    chat_id: str = Field(min_length=1, max_length=128)
    focus_id: str = Field(min_length=36, max_length=36)
    instruction: str = Field(min_length=1, max_length=128_000)
    activation_request_id: str | None = Field(default=None, min_length=36, max_length=36)


class ProjectFocusDeactivateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    chat_id: str = Field(min_length=1, max_length=128)


class ProjectFocusCountdownRequest(ProjectFocusDeactivateRequest):
    activation_request_id: str = Field(min_length=36, max_length=36)
    approved: bool = False


class ProjectWriteApprovalRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    chat_id: str = Field(min_length=1, max_length=128)
    operation_id: str = Field(min_length=1, max_length=128)
    proposal_digest: str = Field(pattern="^[a-f0-9]{64}$")


@router.post("/presentation/suggest")
@limiter.limit("20/minute")
async def suggest_project_presentation_route(
    request: Request,
    body: PresentationSuggestRequest,
    current_user: User = Depends(get_current_user),
) -> Dict[str, Any]:
    """Propose a Project tile description, icon and category (TASK-1807).

    First-party client surface only: session auth (no API keys), owner-agnostic
    because it reads and stores nothing; the client sends transient plaintext
    from a Project it already decrypted (Specification title and summary, or
    name, item names and chat titles for the one-time backfill) and encrypts the
    answer itself. One small model call, no credits charged (like ``/ask/plan``),
    and no plaintext in logs.
    """
    del current_user
    secrets_manager = getattr(request.app.state, "secrets_manager", None)
    if secrets_manager is None:
        raise HTTPException(status_code=503, detail="Workspace ask inference is not configured")
    try:
        proposal = await suggest_project_presentation(body, secrets_manager)
    except WorkspaceAskPlanningError as exc:
        logger.warning("Project presentation suggestion failed purpose=%s (%s)", body.purpose, type(exc).__name__)
        raise HTTPException(status_code=502, detail="Project presentation suggestion failed") from exc
    return {"presentation": proposal.model_dump()}



def _raise_project_authorization_error(exc: ProjectWriteAuthorizationError) -> None:
    raise HTTPException(status_code=exc.status_code, detail=exc.code) from exc


@lru_cache(maxsize=1)
def _chat_links_reader():
    """One pooled client of the Rust data service, or None while its switch is off."""
    return create_client("OPENMATES_PROJECT_CHAT_LINKS_BACKEND", "OPENMATES_DATA_PROJECT_CHAT_LINKS_TOKEN")


@router.get("/chat-links")
@limiter.limit("60/minute")
async def list_project_chat_links(
    request: Request,
    team_id: str | None = None,
    cursor: str | None = Query(default=None, max_length=129),
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
) -> Dict[str, Any]:
    """Which chat belongs to which Project, for one owner: blind hash pairs, paged.

    First-party client surface only (session auth, no API keys), off unless the timeline
    switch covers the account (404). Scoping and paging live in the Rust data service; this
    adapter only checks login and Team role. 503 means the read failed, never "no links".
    """
    config_manager = getattr(request.app.state, "config_manager", None)
    if not timeline_switch_on(config_manager, current_user.id, "timeline_project_chat_links"):
        raise HTTPException(status_code=404, detail="FEATURE_DISABLED")
    await _require_project_role(directus_service, team_id, current_user.id, TEAM_READ_ROLES)
    reader = _chat_links_reader()
    if reader is None:
        raise HTTPException(status_code=503, detail="PROJECT_CHAT_LINKS_UNAVAILABLE")
    scope = f"team:{hash_id(team_id)}" if team_id else f"personal:{hash_id(current_user.id)}"
    try:
        response = await reader.post("/internal/v1/project-chat-links", json={"scope": scope, "cursor": cursor})
    except httpx.HTTPError as exc:
        logger.error("Project chat links read failed (%s)", type(exc).__name__)
        raise HTTPException(status_code=503, detail="PROJECT_CHAT_LINKS_UNAVAILABLE") from exc
    if response.status_code == 400 and response.json().get("error") == "invalid_cursor":
        raise HTTPException(status_code=400, detail="INVALID_CURSOR")
    status = response.status_code
    if status != 200:
        logger.error("Project chat links read failed status=%s", status)
        raise HTTPException(status_code=503, detail="PROJECT_CHAT_LINKS_UNAVAILABLE")
    return response.json()


@router.get("/routing-directory")
@limiter.limit("60/minute")
async def get_personal_project_routing_directory(
    request: Request,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
) -> Dict[str, Any]:
    """First-party Personal routing ciphertext from fresh owner-scoped reads.

    The session dependency rejects API keys. No Team selector is accepted; the
    shared snapshot helper rejects Team or mismatched-owner rows before output.
    """
    return {"project_candidates": await fresh_personal_project_candidates(
        directus_service, current_user.id,
    )}


@router.get("")
@limiter.limit("60/minute")
async def list_projects(
    request: Request,
    include_archived: bool = False,
    team_id: str | None = None,
    current_user: User = Depends(get_current_user_or_api_key),
    directus_service: DirectusService = Depends(get_directus_service),
) -> Dict[str, Any]:
    membership = await _require_project_role(directus_service, team_id, current_user.id, TEAM_READ_ROLES)
    cache_service = getattr(request.app.state, "cache_service", None)
    if not include_archived and cache_service is not None:
        from backend.core.api.app.services.encrypted_discovery_index import list_encrypted_project_discovery
        projects = await list_encrypted_project_discovery(
            cache=cache_service, directus=directus_service,
            user_id=current_user.id, team_id=team_id,
        )
    else:
        projects = await directus_service.project.list_projects(current_user.id, include_archived=include_archived, team_id=team_id)
    # The stored item_count never moves (item writes cannot find the Project row), so the
    # list reports the real count; the client's one-time tile backfill needs it (TASK-1807).
    item_counts = await directus_service.project.count_items_by_project_hash(current_user.id, team_id)
    for project in projects:
        project["item_count"] = item_counts.get(hash_id(str(project.get("project_id") or "")), 0)
    role = str(membership.get("role")) if membership else None
    # One owner-scoped wrapper read for the whole list instead of one per Project:
    # the web send path reads this list on every message (TASK-9482).
    wrappers = await directus_service.project.list_key_wrappers_for_projects(
        current_user.id, [str(project["project_id"]) for project in projects], team_id=team_id,
    )
    permissions = _project_mutation_permissions(role)
    return {"projects": [
        {**project, "key_wrappers": wrappers[str(project["project_id"])], "mutation_permissions": permissions}
        for project in projects
    ]}


@router.post("")
@limiter.limit("30/minute")
async def create_project(
    request: Request,
    body: ProjectCreateRequest,
    team_id: str | None = None,
    current_user: User = Depends(get_current_user_or_api_key),
    directus_service: DirectusService = Depends(get_directus_service),
    history_service: WorkspaceChangeHistoryService = Depends(get_workspace_history_service),
) -> Dict[str, Any]:
    await _require_project_role(directus_service, team_id, current_user.id, TEAM_MUTATE_ROLES)
    payload = body.model_dump()
    chat_organization_only = payload.pop("chat_organization_only")
    settings_payload = {
        "write_mode": payload.pop("write_mode"),
        "default_focus_id": payload.pop("default_focus_id"),
        "encrypted_settings": payload.pop("encrypted_settings"),
        "updated_at": body.updated_at,
    }
    _require_team_project_wrapper(payload, team_id)
    try:
        created = await directus_service.project.create_project(current_user.id, payload, team_id=team_id)
    except DuplicateObjectSlugError as exc:
        raise HTTPException(status_code=409, detail="PROJECT_SLUG_CONFLICT") from exc
    if not created:
        raise HTTPException(status_code=500, detail="Failed to create project")
    settings = await directus_service.project.upsert_project_settings(
        created["project_id"],
        current_user.id,
        settings_payload,
        team_id=team_id,
        **({"allow_deferred_write_mode": True} if chat_organization_only else {}),
    )
    if not settings:
        rolled_back = await directus_service.project.delete_project(
            created["project_id"],
            current_user.id,
            team_id=team_id,
        )
        if not rolled_back:
            logger.error("Project settings setup failed and Project rollback was incomplete")
        raise HTTPException(status_code=500, detail="Failed to create Project settings")
    history = await _record_project_history(
        history_service,
        current_user.id,
        action_type="create",
        entries=[{"object_type": "project", "object_id": created["project_id"], "operation": "create", "after": created}],
        redacted_summary="Created 1 project",
    )
    return {"project": created, "settings": serialize_project_settings(settings), "history": history}


@router.post("/ask/plan")
@limiter.limit("20/minute")
async def plan_project_ask_route(
    request: Request,
    body: ProjectAskPlanRequest,
    current_user: User = Depends(get_current_user),
) -> Dict[str, Any]:
    del current_user
    secrets_manager = getattr(request.app.state, "secrets_manager", None)
    if secrets_manager is None:
        raise HTTPException(status_code=503, detail="Workspace ask inference is not configured")
    try:
        result = await run_chat_project_title(body.chat_titles, secrets_manager) if body.chat_titles is not None else await run_project_ask_pipeline(body.instruction, secrets_manager)
        return {"proposed_project": result.proposal.model_dump(), "inference_used": True, "processing": result.processing}
    except WorkspaceAskPlanningError as exc:
        raise HTTPException(status_code=502, detail=f"Workspace ask inference failed: {exc}") from exc


@router.post("/ask")
@limiter.limit("20/minute")
async def ask_projects(
    request: Request,
    body: ProjectAskRequest,
    team_id: str | None = None,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
    history_service: WorkspaceChangeHistoryService = Depends(get_workspace_history_service),
) -> Dict[str, Any]:
    encrypted_updates = body.encrypted_updates or ([body.encrypted_update] if body.encrypted_update is not None else [])
    exact_deletes = body.exact_deletes or ([body.exact_delete] if body.exact_delete is not None else [])
    operation_count = sum(bool(items) for items in (([body.encrypted_create] if body.encrypted_create is not None else []), encrypted_updates, exact_deletes))
    if operation_count != 1:
        return _project_ask_fallback("Open or mention an exact project before asking for project edits, archives, or deletes.")
    allowed_roles = TEAM_ADMIN_ROLES if exact_deletes else TEAM_MUTATE_ROLES
    await _require_project_role(directus_service, team_id, current_user.id, allowed_roles)
    projects: list[dict[str, Any]] = []
    entries: list[dict[str, Any]] = []
    action_type = "ask_create"
    summary = ""
    if body.encrypted_create is not None:
        create_payload = body.encrypted_create.model_dump()
        create_payload.pop("chat_organization_only", None)
        _require_team_project_wrapper(create_payload, team_id)
        try:
            created = await directus_service.project.create_project(current_user.id, create_payload, team_id=team_id)
        except DuplicateObjectSlugError as exc:
            raise HTTPException(status_code=409, detail="PROJECT_SLUG_CONFLICT") from exc
        if not created:
            raise HTTPException(status_code=500, detail="Failed to create project")
        projects.append(created)
        entries.append({"object_type": "project", "object_id": created["project_id"], "operation": "create", "after": created})
        summary = "Created 1 project."
    for encrypted_update in encrypted_updates:
        patch = encrypted_update.patch.model_dump(exclude_unset=True)
        before = await directus_service.project.get_project(encrypted_update.project_id, current_user.id, team_id=team_id)
        try:
            updated = await directus_service.project.update_project(encrypted_update.project_id, current_user.id, patch, team_id=team_id)
        except DuplicateObjectSlugError as exc:
            raise HTTPException(status_code=409, detail="PROJECT_SLUG_CONFLICT") from exc
        if not updated:
            raise HTTPException(status_code=404, detail="Project not found")
        projects.append(updated)
        entries.append({
            "object_type": "project",
            "object_id": encrypted_update.project_id,
            "operation": _project_ask_operation_for_patch(patch),
            "before": before,
            "after": updated,
        })
    for exact_delete in exact_deletes:
        before = await directus_service.project.get_project(exact_delete.project_id, current_user.id, team_id=team_id)
        if not before:
            raise HTTPException(status_code=404, detail="Project not found")
        await _revoke_project_sources(
            request,
            directus_service,
            current_user.id,
            exact_delete.project_id,
            team_id=team_id,
        )
        deleted = await directus_service.project.delete_project(exact_delete.project_id, current_user.id, team_id=team_id)
        if not deleted:
            raise HTTPException(status_code=404, detail="Project not found")
        entries.append({"object_type": "project", "object_id": exact_delete.project_id, "operation": "delete", "before": before})
    if encrypted_updates:
        action_type = "ask_update"
        summary = f"Updated {len(encrypted_updates)} project(s)."
    elif exact_deletes:
        action_type = "ask_delete"
        summary = f"Deleted {len(exact_deletes)} project(s)."
    history = await _record_project_history(
        history_service,
        current_user.id,
        source="ai_ask",
        action_type=action_type,
        entries=entries,
        redacted_summary=f"{summary[:-1]} from ask" if summary.endswith(".") else f"{summary} from ask",
    )
    return _project_ask_applied_response(
        summary=summary,
        history=history,
        extra={
            "project": projects[0] if len(projects) == 1 else None,
            "projects": projects,
            "deleted_project_ids": [exact_delete.project_id for exact_delete in exact_deletes],
        },
    )


@router.get("/{project_id}")
@limiter.limit("60/minute")
async def get_project(
    request: Request,
    project_id: str,
    team_id: str | None = None,
    current_user: User = Depends(get_current_user_or_api_key),
    directus_service: DirectusService = Depends(get_directus_service),
) -> Dict[str, Any]:
    membership = await _require_project_role(directus_service, team_id, current_user.id, TEAM_READ_ROLES)
    project = await directus_service.project.get_project(project_id, current_user.id, team_id=team_id)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    folders, items = await _load_project_children(project_id, current_user.id, directus_service, team_id=team_id)
    role = str(membership.get("role")) if membership else None
    return {
        "project": await _project_client_projection(directus_service, project, current_user.id, team_id, role),
        "folders": folders,
        "items": items,
    }


@router.post("/{project_id}/move")
@limiter.limit("20/minute")
async def move_project_to_team(
    request: Request,
    project_id: str,
    body: ProjectMoveRequest,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
) -> Dict[str, Any]:
    if not body.confirmed:
        raise HTTPException(status_code=409, detail="PROJECT_MOVE_CONFIRMATION_REQUIRED")
    await _require_project_role(directus_service, body.team_id, current_user.id, TEAM_MUTATE_ROLES)
    try:
        project = await directus_service.project.move_project_to_team(
            project_id,
            current_user.id,
            body.team_id,
            body.team_project_key_wrapper.model_dump(),
            encrypted_slug=body.encrypted_slug,
            slug_lookup_hash=body.slug_lookup_hash,
            moved_at=body.moved_at,
        )
    except DuplicateObjectSlugError as exc:
        raise HTTPException(status_code=409, detail="PROJECT_SLUG_CONFLICT") from exc
    except ProjectMoveError as exc:
        raise HTTPException(status_code=409, detail="PROJECT_MOVE_FAILED") from exc
    return {"project": project}


@router.get("/{project_id}/history")
@limiter.limit("60/minute")
async def list_project_history(
    request: Request,
    project_id: str,
    limit: int = 50,
    team_id: str | None = None,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
    history_service: WorkspaceChangeHistoryService = Depends(get_workspace_history_service),
) -> Dict[str, Any]:
    del request
    await _require_project_role(directus_service, team_id, current_user.id, TEAM_READ_ROLES)
    if team_id:
        raise HTTPException(status_code=409, detail=TEAM_PROJECT_HISTORY_UNSUPPORTED)
    if not await directus_service.project.get_project(project_id, current_user.id, team_id=team_id):
        raise HTTPException(status_code=404, detail="Project not found")
    entries = await history_service.list_object_history(current_user.id, object_type="project", object_id=project_id, limit=limit)
    return {"entries": entries}


@router.post("/{project_id}/restore")
@limiter.limit("20/minute")
async def restore_project_from_history(
    request: Request,
    project_id: str,
    body: ProjectRestoreRequest,
    team_id: str | None = None,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
    history_service: WorkspaceChangeHistoryService = Depends(get_workspace_history_service),
) -> Dict[str, Any]:
    del request
    await _require_project_role(directus_service, team_id, current_user.id, TEAM_MUTATE_ROLES)
    if team_id:
        raise HTTPException(status_code=409, detail=TEAM_PROJECT_HISTORY_UNSUPPORTED)
    if not await directus_service.project.get_project(project_id, current_user.id, team_id=team_id):
        raise HTTPException(status_code=404, detail="Project not found")
    try:
        result = await history_service.restore_object_to_entry(
            user_id=current_user.id,
            object_type="project",
            object_id=project_id,
            entry_id=body.entry_id,
            state=body.state,
            source="cli",
        )
        return {"project": result.get("object"), "history": result}
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.patch("/{project_id}")
@limiter.limit("30/minute")
async def update_project(
    request: Request,
    project_id: str,
    body: ProjectUpdateRequest,
    team_id: str | None = None,
    current_user: User = Depends(get_current_user_or_api_key),
    directus_service: DirectusService = Depends(get_directus_service),
    history_service: WorkspaceChangeHistoryService = Depends(get_workspace_history_service),
) -> Dict[str, Any]:
    await _require_project_role(directus_service, team_id, current_user.id, TEAM_MUTATE_ROLES)
    patch = body.model_dump(exclude_unset=True)
    before = await directus_service.project.get_project(project_id, current_user.id, team_id=team_id)
    try:
        updated = await directus_service.project.update_project(project_id, current_user.id, patch, team_id=team_id)
    except DuplicateObjectSlugError as exc:
        raise HTTPException(status_code=409, detail="PROJECT_SLUG_CONFLICT") from exc
    if not updated:
        raise HTTPException(status_code=404, detail="Project not found")
    history = await _record_project_history(
        history_service,
        current_user.id,
        action_type="update",
        entries=[{"object_type": "project", "object_id": project_id, "operation": "update", "before": before, "after": updated}],
        redacted_summary="Updated 1 project",
    )
    return {"project": updated, "history": history}


@router.get("/source-creations/machines")
@limiter.limit("30/minute")
async def list_project_creation_machines(
    request: Request,
    team_id: str | None = None,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
) -> Dict[str, Any]:
    """First-party device presence for project creation, scoped to the signed-in member."""
    await _require_project_role(directus_service, team_id, current_user.id, TEAM_MUTATE_ROLES)
    service = ProjectRemoteAccessService(request.app.state.cache_service)
    machines = await service.creation_machines(user_id=current_user.id, team_id=team_id, now=int(time.time()))
    return {"machines": machines}


@router.get("/source-creations/pending")
@limiter.limit("60/minute")
async def list_pending_source_creations(
    request: Request,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
) -> Dict[str, Any]:
    """First-party host surface: placeholders addressed to the calling device.

    Rows carry ``hashed_project_id`` (and ``hashed_team_id`` for Team Projects);
    the host maps them to Projects it knows. No plaintext Project identity or
    filesystem data is stored or returned.
    """
    device_hash = await _authenticated_request_device_hash(request, current_user.id)
    rows = await directus_service.project.list_creation_pending_sources(current_user.id, device_hash)
    return {"sources": rows}


@router.post("/{project_id}/sources/{source_id}/complete-creation")
@limiter.limit("30/minute")
async def complete_project_source_creation(
    request: Request,
    project_id: str,
    source_id: str,
    body: ProjectSourceCreationCompleteRequest,
    team_id: str | None = None,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
) -> Dict[str, Any]:
    """First-party host surface: upgrade a placeholder after the folder exists.

    Only the device the placeholder is bound to may complete it. The source
    becomes an ordinary offline source; the host then registers its bindings
    over the normal remote-access WebSocket registration.
    """
    await _require_project_role(directus_service, team_id, current_user.id, TEAM_MUTATE_ROLES)
    device_hash = await _authenticated_request_device_hash(request, current_user.id)
    project = await directus_service.project.get_project(project_id, current_user.id, team_id=team_id)
    source = await directus_service.project.get_source(project_id, current_user.id, source_id, team_id=team_id)
    if not project or not source:
        raise HTTPException(status_code=404, detail="Source not found")
    if source.get("status") != "creation_pending":
        raise HTTPException(status_code=409, detail="SOURCE_NOT_CREATION_PENDING")
    if (
        source.get("attached_by_user_hash") != hash_id(current_user.id)
        or source.get("host_device_hash") != device_hash
    ):
        raise HTTPException(status_code=403, detail="SOURCE_HOST_DEVICE_MISMATCH")
    updated = await directus_service.project.complete_source_creation(
        project_id, current_user.id, source_id,
        source_type=body.source_type,
        encrypted_display_name=body.encrypted_display_name,
        encrypted_metadata=body.encrypted_metadata,
        capabilities=list(body.capabilities),
        updated_at=body.updated_at,
        team_id=team_id,
    )
    if not updated:
        raise HTTPException(status_code=409, detail="SOURCE_NOT_CREATION_PENDING")
    await ProjectRemoteAccessService(request.app.state.cache_service).record_machine_source_creation(
        user_id=current_user.id, project_id=project_id, source_id=source_id, device_hash=device_hash,
    )
    return {"source": updated}


async def _require_connected_device(directus_service: DirectusService, user_id: str, device_hash: str) -> None:
    profile = await directus_service.get_user_fields_direct(
        user_id, ["id", "connected_devices"], no_cache=True,
    )
    known = _normalize_device_list(profile.get("connected_devices")) if isinstance(profile, dict) else []
    if device_hash not in {row.get("hash") for row in known}:
        raise HTTPException(status_code=403, detail="HOST_DEVICE_NOT_CONNECTED")


@router.get("/{project_id}/sources")
@limiter.limit("60/minute")
async def list_project_sources(
    request: Request,
    project_id: str,
    team_id: str | None = None,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
) -> Dict[str, Any]:
    membership = await _require_project_role(directus_service, team_id, current_user.id, TEAM_READ_ROLES)
    project = await directus_service.project.get_project(project_id, current_user.id, team_id=team_id)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    sources = await directus_service.project.list_sources(project_id, current_user.id, team_id=team_id)
    service = ProjectRemoteAccessService(request.app.state.cache_service)
    now = int(time.time())
    live_sources: List[Dict[str, Any]] = []
    for source in sources:
        status_value = "offline"
        binding: Dict[str, Any] = {}
        if source.get("status") == "revoked":
            status_value = "revoked"
        else:
            try:
                binding = await service.get_active_binding(
                    current_user.id,
                    project_id,
                    str(source.get("source_id") or ""),
                    team_id=team_id,
                    now=now,
                )
                status_value = "connected"
            except ProjectRemoteAccessError:
                pass
            if source.get("status") == "creation_pending":
                # Placeholders register like any source; the client needs the live
                # binding to route create_source, but the row stays pending.
                status_value = "creation_pending"
        if membership:
            safe_source = {key: value for key, value in source.items() if key in TEAM_SOURCE_SAFE_FIELDS}
            safe_source["status"] = status_value
            safe_source["ownership_label"] = (
                "attached_by_you"
                if source.get("attached_by_user_hash") == hash_id(current_user.id)
                else "team_source"
            )
            live_sources.append(safe_source)
        else:
            live_sources.append(
                {
                    **source,
                    "status": status_value,
                    "source_session_id": binding.get("source_session_id"),
                    "key_epoch": binding.get("key_epoch"),
                    "host_device_hash": (
                        binding.get("stable_device_fingerprint_hash")
                        or source.get("host_device_hash")
                    ),
                }
            )
    return {"sources": live_sources}


def _require_local_agents(request: Request, team_id: str | None) -> None:
    """Agents on the user's own computer: behind a switch, personal Projects only."""

    config_manager = getattr(request.app.state, "config_manager", None)
    config = config_manager.get_backend_config() if config_manager else {}
    if not FeatureAvailabilityService(PLATFORM_FEATURES, config).is_enabled(LOCAL_AGENTS_FEATURE):
        raise HTTPException(status_code=403, detail="LOCAL_AGENTS_DISABLED")
    if team_id:
        raise HTTPException(status_code=403, detail="LOCAL_AGENTS_PERSONAL_ONLY")


@router.post("/{project_id}/sources")
@limiter.limit("30/minute")
async def create_project_source(
    request: Request,
    project_id: str,
    body: ProjectSourceCreateRequest,
    team_id: str | None = None,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
) -> Dict[str, Any]:
    if AGENT_CAPABILITY in body.capabilities:
        _require_local_agents(request, team_id)
    await _require_project_role(directus_service, team_id, current_user.id, TEAM_MUTATE_ROLES)
    project = await directus_service.project.get_project(project_id, current_user.id, team_id=team_id)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    settings = await directus_service.project.get_project_settings(project_id, current_user.id, team_id=team_id)
    if not settings or settings.get("write_mode") not in {
        "apply_and_show",
        "always_ask",
        "auto_approve_safe_writes",
    }:
        raise HTTPException(status_code=409, detail="PROJECT_WRITE_MODE_REQUIRED")
    payload = body.model_dump()
    if body.create_on_host_device:
        await _require_connected_device(directus_service, current_user.id, body.create_on_host_device)
        payload.update(
            source_id=f"src_{uuid.uuid4().hex}",
            source_type="local_folder",
            capabilities=[CREATE_SOURCE_CAPABILITY],
            status="creation_pending",
            host_device_hash=body.create_on_host_device,
        )
    source = await directus_service.project.create_source(
        project_id,
        current_user.id,
        payload,
        team_id=team_id,
    )
    if not source:
        raise HTTPException(status_code=500, detail="Failed to create project source")
    return {"source": source}


@router.delete("/{project_id}/sources/{source_id}")
@limiter.limit("20/minute")
async def delete_project_source(
    request: Request,
    project_id: str,
    source_id: str,
    confirmation_source_id: str | None = Query(None),
    team_id: str | None = None,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
) -> Dict[str, Any]:
    if confirmation_source_id is None:
        raise HTTPException(status_code=409, detail="SOURCE_REMOVAL_CONFIRMATION_REQUIRED")
    if confirmation_source_id != source_id:
        raise HTTPException(status_code=409, detail="SOURCE_REMOVAL_CONFIRMATION_MISMATCH")
    membership = await _require_project_role(directus_service, team_id, current_user.id, TEAM_MUTATE_ROLES)
    project = await directus_service.project.get_project(project_id, current_user.id, team_id=team_id)
    source = await directus_service.project.get_source(
        project_id,
        current_user.id,
        source_id,
        team_id=team_id,
    )
    if not project or not source:
        raise HTTPException(status_code=404, detail="Source not found")
    if membership and membership.get("role") == "member" and source.get("attached_by_user_hash") != hash_id(current_user.id):
        raise HTTPException(status_code=403, detail="TEAM_PERMISSION_DENIED")

    service = ProjectRemoteAccessService(request.app.state.cache_service)
    await service.revoke_source(
        user_id=current_user.id,
        project_id=project_id,
        source_id=source_id,
        team_id=team_id,
    )
    if not await directus_service.project.delete_source(
        project_id,
        current_user.id,
        source_id,
        team_id=team_id,
    ):
        raise HTTPException(status_code=404, detail="Source not found")
    return {"deleted": True}


@router.patch("/{project_id}/sources/{source_id}")
@limiter.limit("30/minute")
async def update_project_source_capabilities(
    request: Request,
    project_id: str,
    source_id: str,
    body: ProjectSourceCapabilitiesUpdateRequest,
    team_id: str | None = None,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
) -> Dict[str, Any]:
    if AGENT_CAPABILITY in body.capabilities:
        _require_local_agents(request, team_id)
    membership = await _require_project_role(
        directus_service, team_id, current_user.id, TEAM_MUTATE_ROLES
    )
    project = await directus_service.project.get_project(
        project_id, current_user.id, team_id=team_id
    )
    source = await directus_service.project.get_source(
        project_id, current_user.id, source_id, team_id=team_id
    )
    if not project or not source or source.get("status") == "revoked":
        raise HTTPException(status_code=404, detail="Source not found")
    if source.get("status") == "creation_pending":
        raise HTTPException(status_code=409, detail="SOURCE_CREATION_PENDING")
    if (
        membership
        and membership.get("role") == "member"
        and source.get("attached_by_user_hash") != hash_id(current_user.id)
    ):
        raise HTTPException(status_code=403, detail="TEAM_PERMISSION_DENIED")
    updated = await directus_service.project.update_source_capabilities(
        project_id,
        current_user.id,
        source_id,
        capabilities=body.capabilities,
        updated_at=body.updated_at,
        team_id=team_id,
    )
    if not updated:
        raise HTTPException(status_code=404, detail="Source not found")
    return {"source": updated}


@router.post("/{project_id}/sources/{source_id}/requests", status_code=202)
# This coarse IP limit must accommodate the service's separate per-user budgets:
# 60 ordinary requests and 256 file chunks per minute. Multiple authenticated
# users may also share an IP; the service enforces the tighter user limits.
@limiter.limit("1000/minute")
async def create_project_remote_access_request(
    project_id: str,
    source_id: str,
    body: ProjectRemoteAccessRequestCreate,
    request: Request,
    team_id: str | None = None,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
) -> Dict[str, Any]:
    """Create an opaque request on the first-party encrypted bridge."""

    if body.operation in AGENT_OPERATIONS:
        _require_local_agents(request, team_id)
    await _require_project_role(
        directus_service, team_id, current_user.id,
        TEAM_MUTATE_ROLES if body.operation in WRITE_OPERATIONS | USER_FILE_OPERATIONS else TEAM_READ_ROLES,
    )
    project = await directus_service.project.get_project(project_id, current_user.id, team_id=team_id)
    source = await directus_service.project.get_source(
        project_id, current_user.id, source_id, team_id=team_id
    )
    if not project or not source:
        raise HTTPException(status_code=404, detail="Source not found")
    if source.get("status") == "revoked":
        raise HTTPException(status_code=409, detail="SOURCE_REVOKED")
    if (source.get("status") == "creation_pending") != (body.operation == CREATE_SOURCE_OPERATION):
        raise HTTPException(
            status_code=409,
            detail="SOURCE_CREATION_PENDING" if source.get("status") == "creation_pending"
            else "SOURCE_NOT_CREATION_PENDING",
        )
    service = ProjectRemoteAccessService(request.app.state.cache_service)
    requester_device_hash = await _authenticated_request_device_hash(request, current_user.id)
    if body.operation in WRITE_OPERATIONS:
        try:
            await ProjectWriteAuthorizationService(
                directus_service, request.app.state.cache_service,
            ).require_write_authorization(
                requester_user_id=current_user.id, chat_id=body.chat_id,
                project_id=project_id, operation_id=body.operation_id,
                proposal_digest=body.proposal_digest, team_id=team_id,
                single_use=body.operation in SINGLE_USE_OPERATIONS,
            )
        except ProjectWriteAuthorizationError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.code) from exc

    async def validate_team_host(host_user_id: str) -> bool:
        try:
            await directus_service.team.require_team_role(team_id, host_user_id, TEAM_READ_ROLES)
        except TeamPermissionError:
            return False
        return True

    async def mark_team_host_offline(host_user_id: str) -> None:
        await directus_service.project.mark_team_member_sources_offline(
            team_id,
            host_user_id,
            updated_at=int(time.time()),
        )

    try:
        workspace_chat_id = (
            await resolve_root_chat_id(directus_service, current_user.id, body.chat_id, team_id)
            if body.chat_id else None
        )
        return await service.create_request(
            user_id=current_user.id,
            team_id=team_id,
            project_id=project_id,
            source_id=source_id,
            request_id=body.request_id,
            requesting_client_id=body.requesting_client_id,
            requesting_device_fingerprint_hash=requester_device_hash,
            operation=body.operation,
            key_epoch=body.key_epoch,
            encrypted_envelope=body.encrypted_envelope,
            now=int(time.time()),
            validate_team_host=validate_team_host if team_id else None,
            mark_team_host_offline=mark_team_host_offline if team_id else None,
            chat_id=body.chat_id,
            operation_id=body.operation_id,
            proposal_digest=body.proposal_digest,
            user_initiated=body.user_initiated,
            workspace_chat_id=workspace_chat_id,
        )
    except ProjectRemoteAccessError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.code) from exc


@router.post("/{project_id}/sources/{source_id}/requests/{request_id}/authorize-write")
@limiter.limit("60/minute")
async def authorize_project_remote_write(
    project_id: str, source_id: str, request_id: str,
    body: ProjectRemoteWriteAuthorizeRequest, request: Request,
    team_id: str | None = None,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
) -> Dict[str, Any]:
    """First-party source-host precommit check; no new public/developer surface.

    Authenticated device/session routing resolves the original requester. Only
    opaque operation commitments are handled here, never filesystem plaintext.
    This guard does no inference and incurs no model credits.
    """
    await _require_project_role(directus_service, team_id, current_user.id, TEAM_MUTATE_ROLES)
    service = ProjectRemoteAccessService(request.app.state.cache_service)
    device_hash = await _authenticated_request_device_hash(request, current_user.id)
    try:
        delivery = await service.require_remote_write_request(
            host_user_id=current_user.id, project_id=project_id, source_id=source_id,
            source_session_id=body.source_session_id, request_id=request_id,
            stable_device_fingerprint_hash=device_hash, team_id=team_id, now=int(time.time()),
        )
        await ProjectWriteAuthorizationService(
            directus_service, request.app.state.cache_service,
        ).require_write_authorization(
            requester_user_id=delivery["requester_user_id"], chat_id=delivery["chat_id"],
            project_id=project_id, operation_id=delivery["operation_id"],
            proposal_digest=delivery["proposal_digest"], team_id=team_id,
            consume_approval=True, single_use=delivery["operation"] in SINGLE_USE_OPERATIONS,
        )
    except (ProjectRemoteAccessError, ProjectWriteAuthorizationError) as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.code) from exc
    scope = hashlib.sha256(
        f"{delivery['context_type']}:{delivery['context_id_hash']}:{delivery['requester_user_id']}:{delivery['chat_id']}".encode()
    ).hexdigest()
    return {"authorized": True, "operation_id": delivery["operation_id"], "authorization_scope": scope}


@router.post("/{project_id}/sources/{source_id}/requests/{request_id}/authorize-transfer")
@limiter.limit("60/minute")
async def authorize_project_remote_transfer(
    project_id: str, source_id: str, request_id: str,
    body: ProjectRemoteWriteAuthorizeRequest, request: Request,
    team_id: str | None = None,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
) -> Dict[str, Any]:
    """Check current requester and source authority before a user file action.

    The relay stores no plaintext paths or file bytes. The host uses this
    endpoint both before and inside the source mutation lock.
    """
    await _require_project_role(directus_service, team_id, current_user.id, TEAM_MUTATE_ROLES)
    service = ProjectRemoteAccessService(request.app.state.cache_service)
    device_hash = await _authenticated_request_device_hash(request, current_user.id)
    try:
        delivery = await service.require_remote_user_file_request(
            host_user_id=current_user.id, project_id=project_id, source_id=source_id,
            source_session_id=body.source_session_id, request_id=request_id,
            stable_device_fingerprint_hash=device_hash, team_id=team_id, now=int(time.time()),
        )
        requester_id = delivery["requester_user_id"]
        await _require_project_role(directus_service, team_id, requester_id, TEAM_MUTATE_ROLES)
        project = await directus_service.project.get_project(project_id, requester_id, team_id=team_id)
        source = await directus_service.project.get_source(project_id, requester_id, source_id, team_id=team_id)
        if (not project or not source or source.get("status") == "revoked"
                or "write_request" not in set(source.get("capabilities") or [])):
            raise ProjectRemoteAccessError("source_capability_denied", status_code=403)
    except ProjectRemoteAccessError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.code) from exc
    return {"authorized": True, "operation": delivery["operation"]}


@router.get("/{project_id}/sources/{source_id}/requests/{request_id}")
@limiter.limit("180/minute")
async def get_project_remote_access_request_result(
    project_id: str,
    source_id: str,
    request_id: str,
    requesting_client_id: str,
    request: Request,
    team_id: str | None = None,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
) -> Dict[str, Any]:
    """Return an opaque result only to its authenticated requesting client."""

    await _require_project_role(directus_service, team_id, current_user.id, TEAM_READ_ROLES)
    project = await directus_service.project.get_project(project_id, current_user.id, team_id=team_id)
    source = await directus_service.project.get_source(
        project_id, current_user.id, source_id, team_id=team_id
    )
    if not project or not source:
        raise HTTPException(status_code=404, detail="Source not found")
    service = ProjectRemoteAccessService(request.app.state.cache_service)
    requester_device_hash = await _authenticated_request_device_hash(request, current_user.id)
    try:
        return await service.get_request_result(
            user_id=current_user.id,
            team_id=team_id,
            project_id=project_id,
            source_id=source_id,
            request_id=request_id,
            requesting_client_id=requesting_client_id,
            requesting_device_fingerprint_hash=requester_device_hash,
            now=int(time.time()),
        )
    except ProjectRemoteAccessError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.code) from exc


async def _authenticated_request_device_hash(request: Request, user_id: str) -> str:
    """Resolve the stable authenticated device identity for source authorization."""
    auth_info = getattr(getattr(request, "state", None), "auth_info", None)
    device_hash = auth_info.get("device_hash") if isinstance(auth_info, dict) else None
    refresh_token = request.cookies.get("auth_refresh_token")
    if not device_hash and not refresh_token:
        raise HTTPException(status_code=401, detail="FIRST_PARTY_SESSION_REQUIRED")
    if not device_hash:
        assert refresh_token is not None
        token_hash = hashlib.sha256(refresh_token.encode()).hexdigest()
        token_map = await request.app.state.cache_service.get(f"user_tokens:{user_id}") or {}
        metadata = token_map.get(token_hash) if isinstance(token_map, dict) else None
        device_hash = metadata.get("device_hash") if isinstance(metadata, dict) else None
    if (
        not isinstance(device_hash, str)
        or len(device_hash) != 64
        or any(character not in "0123456789abcdef" for character in device_hash)
    ):
        raise HTTPException(status_code=409, detail="REQUESTER_DEVICE_IDENTITY_UNAVAILABLE")
    return device_hash


@router.get("/{project_id}/settings")
@limiter.limit("60/minute")
async def get_project_settings(
    request: Request,
    project_id: str,
    team_id: str | None = None,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
) -> Dict[str, Any]:
    """First-party session read of owner/Team-scoped encrypted settings."""
    await _require_project_role(directus_service, team_id, current_user.id, TEAM_READ_ROLES)
    project = await directus_service.project.get_project(project_id, current_user.id, team_id=team_id)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")

    settings = await directus_service.project.get_project_settings(project_id, current_user.id, team_id=team_id)
    return {"settings": serialize_project_settings(settings)}


@router.patch("/{project_id}/settings")
@limiter.limit("30/minute")
async def update_project_settings(
    request: Request,
    project_id: str,
    body: ProjectSettingsUpdateRequest,
    team_id: str | None = None,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
) -> Dict[str, Any]:
    """First-party session mutation; no inference or credit-bearing work."""
    await _require_project_role(directus_service, team_id, current_user.id, TEAM_ADMIN_ROLES)
    project = await directus_service.project.get_project(project_id, current_user.id, team_id=team_id)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")

    existing = await directus_service.project.get_project_settings(
        project_id,
        current_user.id,
        team_id=team_id,
    )
    payload = body.model_dump(exclude_unset=True)
    payload.pop("updated_at", None)
    if not existing:
        missing = {
            field
            for field in ("write_mode", "default_focus_id", "encrypted_settings")
            if not payload.get(field)
        }
        if missing:
            raise HTTPException(status_code=409, detail="PROJECT_SETTINGS_SETUP_REQUIRED")
    payload["updated_at"] = int(time.time())

    settings = await directus_service.project.upsert_project_settings(
        project_id,
        current_user.id,
        payload,
        team_id=team_id,
    )
    if not settings:
        raise HTTPException(status_code=500, detail="Failed to update project settings")
    return {"settings": serialize_project_settings(settings)}


@router.post("/{project_id}/context/select")
@limiter.limit("10/minute")
async def select_project_context(
    request: Request, project_id: str, body: ProjectContextSelectionRequest,
    team_id: str | None = None, current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
) -> Dict[str, Any]:
    """First-party session metadata selection; absent from the public API allowlist.

    Fresh chat/owner/team/accepted Project checks precede and follow bounded Jev.
    Ten per-user calls/minute, at most 24 metadata candidates and four selections;
    existing credit headroom and usage settlement apply. No server file decryption.
    """
    from backend.core.api.app.services.project_context_selection_service import ProjectContextSelectionService
    from backend.core.api.app.services.workflow_authoring_billing import MeteredJevClient, WorkflowAuthoringBilling
    from backend.shared.providers.typesafe.client import JevDecisionClient
    service = getattr(request.app.state, "project_context_selection_service", None)
    if service is None:
        billing = WorkflowAuthoringBilling(user_id=current_user.id, session_id=str(uuid.uuid4()),
                                          app_id="ai", skill_id="project-context")
        service = ProjectContextSelectionService(directus=directus_service, cache=request.app.state.cache_service,
            jev=MeteredJevClient(JevDecisionClient(secrets_manager=request.app.state.secrets_manager), billing))
    try:
        selected = await service.select(user_id=current_user.id, project_id=project_id, team_id=team_id, body=body)
    except ProjectWriteAuthorizationError as exc:
        _raise_project_authorization_error(exc)
    return {"selected": selected}


@router.post("/{project_id}/focus/countdown")
@limiter.limit("30/minute")
async def confirm_project_focus_countdown(
    request: Request, project_id: str, body: ProjectFocusCountdownRequest,
    team_id: str | None = None, current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
) -> Dict[str, Any]:
    """First-party session: validate the live deadline before client private-data loading.

    This bounded, rate-limited transition performs no inference and grants no file
    authority. Caddy's first-party Projects boundary and all owner/team checks apply.
    """
    from backend.core.api.app.services.project_focus_request_service import ProjectFocusRequestService
    try:
        focus_requests = ProjectFocusRequestService(request.app.state.cache_service, directus_service)
        if body.approved:
            pending = await focus_requests.approve_pending(
                user_id=current_user.id, chat_id=body.chat_id,
                request_id=body.activation_request_id, project_id=project_id,
            )
        else:
            pending = await focus_requests.require_pending(
                user_id=current_user.id, chat_id=body.chat_id, request_id=body.activation_request_id,
                project_id=project_id, require_completed_countdown=True,
            )
        if pending.get("team_id") != team_id:
            raise ProjectWriteAuthorizationError("PROJECT_FOCUS_MISMATCH")
    except ProjectWriteAuthorizationError as exc:
        _raise_project_authorization_error(exc)
    return {"accepted": True, "request_id": body.activation_request_id}


@router.post("/{project_id}/focus/activate")
@limiter.limit("30/minute")
async def activate_project_focus(
    request: Request,
    project_id: str,
    body: ProjectFocusActivateRequest,
    background_tasks: BackgroundTasks,
    team_id: str | None = None,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
) -> Dict[str, Any]:
    """First-party session activation after DB chat and Project checks."""
    try:
        if body.activation_request_id:
            from backend.core.api.app.services.project_focus_request_service import ProjectFocusRequestService
            pending = await ProjectFocusRequestService(request.app.state.cache_service, directus_service).require_pending(
                user_id=current_user.id, chat_id=body.chat_id,
                request_id=body.activation_request_id, project_id=project_id,
                require_completed_countdown=True,
            )
            if pending.get("team_id") != team_id:
                raise ProjectWriteAuthorizationError("PROJECT_FOCUS_MISMATCH")
        binding = await ProjectWriteAuthorizationService(
            directus_service,
            request.app.state.cache_service,
        ).activate_focus(
            user_id=current_user.id,
            chat_id=body.chat_id,
            project_id=project_id,
            focus_id=body.focus_id,
            instruction=body.instruction,
            team_id=team_id,
            activation_request_id=body.activation_request_id,
        )
    except ProjectWriteAuthorizationError as exc:
        _raise_project_authorization_error(exc)
    from backend.core.api.app.services.project_sandbox_service import prewarm_focused_project

    from backend.core.api.app.services.project_warm_activation import request_warm_project_session

    background_tasks.add_task(
        prewarm_focused_project, user_id=current_user.id, chat_id=body.chat_id, focus=binding,
        cache_service=request.app.state.cache_service, directus_service=directus_service,
        secrets_manager=getattr(request.app.state, "secrets_manager", None),
    )
    # Warm the edit session too (key grant, file index, rights) so the first edit is fast.
    background_tasks.add_task(
        request_warm_project_session, request.app.state.cache_service,
        user_id=current_user.id, chat_id=body.chat_id, focus=binding,
    )
    return {"focus": safe_project_focus_projection(binding)}


@router.get("/focus/current")
# Clients re-read this binding before every Project authority check (several times per
# send and per save), and the limit is per IP, so clients sharing one address hit 60/min.
@limiter.limit("300/minute")
async def get_current_project_focus(
    request: Request,
    background_tasks: BackgroundTasks,
    chat_id: str = Query(..., min_length=1, max_length=128),
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
    include_inventory: bool = False,
    inventory_revision: Annotated[str | None, Query(pattern=r"^[0-9a-f]{64}$")] = None,
) -> Dict[str, Any]:
    """First-party session read of current Focus and optional encrypted Personal inventory.

    Clients read this when they open a chat, so an active Personal focus also
    starts a debounced background warm-up of its edit session (never awaited here).
    """
    from backend.core.api.app.services.project_warm_activation import request_warm_project_session

    authorization = ProjectWriteAuthorizationService(directus_service, request.app.state.cache_service)
    user_id = current_user.id
    if not (include_inventory or inventory_revision):
        binding = await authorization.get_active_focus(user_id=user_id, chat_id=chat_id)
        if binding:
            background_tasks.add_task(request_warm_project_session, request.app.state.cache_service,
                                      user_id=user_id, chat_id=chat_id, focus=binding)
        return {"focus": safe_project_focus_projection(binding) if binding else None}
    authorized = await authorization.get_active_focus_with_project(user_id=user_id, chat_id=chat_id)
    if not authorized:
        return {"focus": None}
    binding, project, settings = authorized
    background_tasks.add_task(request_warm_project_session, request.app.state.cache_service,
                              user_id=user_id, chat_id=chat_id, focus=binding)
    focus = safe_project_focus_projection(binding)
    inventory = await read_personal_focus_inventory(directus_service, user_id, focus, project, settings)
    if inventory is None:
        return {"focus": focus}
    revision = personal_focus_inventory_revision(user_id, chat_id, focus, inventory)
    logger.info("Personal inventory read mode=%s revision=%s parts=%s",
                "verify" if inventory_revision else "prepare", revision[:8],
                personal_focus_inventory_part_digests(focus, inventory))
    if inventory_revision:
        return {"focus": focus, "inventory_revision": revision} if inventory_revision == revision else {"focus": focus}
    inventory["project"]["mutation_permissions"] = _project_mutation_permissions(None)
    return {"focus": focus, "inventory_revision": revision, "inventory": inventory}


@router.post("/focus/deactivate")
@limiter.limit("30/minute")
async def deactivate_project_focus(
    request: Request,
    body: ProjectFocusDeactivateRequest,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
) -> Dict[str, Any]:
    """Clear this authenticated user's current-chat focus authority."""
    try:
        await ProjectWriteAuthorizationService(
            directus_service,
            request.app.state.cache_service,
        ).deactivate_focus(user_id=current_user.id, chat_id=body.chat_id)
    except ProjectWriteAuthorizationError as exc:
        _raise_project_authorization_error(exc)
    return {"deactivated": True}


@router.post("/{project_id}/write-approvals")
@limiter.limit("30/minute")
async def approve_project_write(
    request: Request,
    project_id: str,
    body: ProjectWriteApprovalRequest,
    team_id: str | None = None,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
) -> Dict[str, Any]:
    """Bind first-party explicit approval to one immutable proposal."""
    try:
        approval = await ProjectWriteAuthorizationService(
            directus_service,
            request.app.state.cache_service,
        ).approve_write(
            user_id=current_user.id,
            chat_id=body.chat_id,
            project_id=project_id,
            operation_id=body.operation_id,
            proposal_digest=body.proposal_digest,
            team_id=team_id,
        )
    except ProjectWriteAuthorizationError as exc:
        _raise_project_authorization_error(exc)
    return {
        "approval": {
            "approved": True,
            "operation_id": approval["operation_id"],
            "proposal_digest": approval["proposal_digest"],
            "approved_at": approval["approved_at"],
        }
    }


@router.delete("/{project_id}")
@limiter.limit("20/minute")
async def delete_project(
    request: Request,
    project_id: str,
    confirmation_project_id: str | None = Query(None),
    team_id: str | None = None,
    current_user: User = Depends(get_current_user_or_api_key),
    directus_service: DirectusService = Depends(get_directus_service),
    history_service: WorkspaceChangeHistoryService = Depends(get_workspace_history_service),
) -> Dict[str, Any]:
    if confirmation_project_id is None:
        raise HTTPException(status_code=409, detail="PROJECT_DELETION_CONFIRMATION_REQUIRED")
    if confirmation_project_id != project_id:
        raise HTTPException(status_code=409, detail="PROJECT_DELETION_CONFIRMATION_MISMATCH")
    await _require_project_role(directus_service, team_id, current_user.id, TEAM_ADMIN_ROLES)
    before = await directus_service.project.get_project(project_id, current_user.id, team_id=team_id)
    if not before:
        raise HTTPException(status_code=404, detail="Project not found")
    await _revoke_project_sources(request, directus_service, current_user.id, project_id, team_id=team_id)
    deleted = await directus_service.project.delete_project(project_id, current_user.id, team_id=team_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Project not found")
    history = await _record_project_history(
        history_service,
        current_user.id,
        action_type="delete",
        entries=[{"object_type": "project", "object_id": project_id, "operation": "delete", "before": before}],
        redacted_summary="Deleted 1 project",
    )
    return {"deleted": True, "history": history}


async def _revoke_project_sources(
    request: Request,
    directus_service: DirectusService,
    user_id: str,
    project_id: str,
    *,
    team_id: str | None,
) -> None:
    sources = await directus_service.project.list_sources(project_id, user_id, team_id=team_id)
    service = ProjectRemoteAccessService(request.app.state.cache_service)
    for source in sources:
        source_id = str(source.get("source_id") or "")
        if source_id:
            await service.revoke_source(
                user_id=user_id,
                project_id=project_id,
                source_id=source_id,
                team_id=team_id,
            )


@router.post("/{project_id}/folders")
@limiter.limit("30/minute")
async def create_folder(
    request: Request,
    project_id: str,
    body: FolderCreateRequest,
    team_id: str | None = None,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
) -> Dict[str, Any]:
    await _require_project_role(directus_service, team_id, current_user.id, TEAM_MUTATE_ROLES)
    project = await directus_service.project.get_project(project_id, current_user.id, team_id=team_id)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    payload = body.model_dump()
    parent_folder_id = payload.pop("parent_folder_id", None)
    if parent_folder_id and not await directus_service.project.folder_exists(
        project_id,
        parent_folder_id,
        current_user.id,
        team_id=team_id,
    ):
        raise HTTPException(status_code=400, detail="Parent folder not found in project")
    payload["hashed_project_id"] = hash_id(project_id)
    payload["hashed_parent_folder_id"] = hash_id(parent_folder_id) if parent_folder_id else None
    folder = await directus_service.project.create_folder(current_user.id, payload, team_id=team_id)
    if not folder:
        raise HTTPException(status_code=500, detail="Failed to create folder")
    return {"folder": folder}


@router.post("/{project_id}/items")
@limiter.limit("60/minute")
async def create_item(
    request: Request,
    project_id: str,
    body: ProjectItemCreateRequest,
    team_id: str | None = None,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
) -> Dict[str, Any]:
    await _require_project_role(directus_service, team_id, current_user.id, TEAM_MUTATE_ROLES)
    project = await directus_service.project.get_project(project_id, current_user.id, team_id=team_id)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    payload = body.model_dump()
    folder_id = payload.pop("folder_id", None)
    target_id = payload.pop("target_id")
    if folder_id and not await directus_service.project.folder_exists(
        project_id,
        folder_id,
        current_user.id,
        team_id=team_id,
    ):
        raise HTTPException(status_code=400, detail="Folder not found in project")
    await _validate_project_target(payload["item_type"], target_id, current_user.id, directus_service, team_id=team_id)
    payload["hashed_project_id"] = hash_id(project_id)
    payload["hashed_folder_id"] = hash_id(folder_id) if folder_id else None
    payload["target_id_hash"] = hash_id(target_id)
    item = await directus_service.project.create_item(current_user.id, payload, team_id=team_id)
    if not item:
        raise HTTPException(status_code=500, detail="Failed to add project item")
    return {"item": item}


@router.delete("/{project_id}/items")
@limiter.limit("60/minute")
async def delete_item(
    request: Request,
    project_id: str,
    item_type: Literal["embed", "chat", "workflow"] = Query(...),
    target_id: str = Query(..., min_length=1),
    team_id: str | None = None,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
) -> Dict[str, Any]:
    membership = await _require_project_role(directus_service, team_id, current_user.id, TEAM_MUTATE_ROLES)
    project = await directus_service.project.get_project(project_id, current_user.id, team_id=team_id)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    if membership and membership.get("role") == "member":
        matching_items = [
            item
            for item in await directus_service.project.list_items(project_id, current_user.id, team_id=team_id)
            if item.get("item_type") == item_type and item.get("target_id_hash") == hash_id(target_id)
        ]
        if any(item.get("attached_by_user_hash") != hash_id(current_user.id) for item in matching_items):
            raise HTTPException(status_code=403, detail="TEAM_PERMISSION_DENIED")
    deleted = await directus_service.project.delete_item_for_project_target(
        project_id,
        item_type,
        target_id,
        current_user.id,
        team_id=team_id,
    )
    return {"deleted": deleted > 0, "deleted_count": deleted}


@router.patch("/{project_id}/items/{project_item_id}")
@limiter.limit("60/minute")
async def move_item_to_folder(
    request: Request,
    project_id: str,
    project_item_id: str,
    body: ProjectItemMoveRequest,
    team_id: str | None = None,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
) -> Dict[str, Any]:
    """First-party encrypted item mutation; owner/team roles, 60/minute, no inference."""
    membership = await _require_project_role(directus_service, team_id, current_user.id, TEAM_MUTATE_ROLES)
    project = await directus_service.project.get_project(project_id, current_user.id, team_id=team_id)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    item = await directus_service.project.get_item(project_id, project_item_id, current_user.id, team_id=team_id)
    if not item:
        raise HTTPException(status_code=404, detail="Project item not found")
    if body.expected_item_revision:
        from backend.core.api.app.services.project_recommendation_service import project_item_revision
        if project_item_revision(item) != body.expected_item_revision:
            raise HTTPException(status_code=409, detail="PROJECT_ITEM_REVISION_STALE")
    if membership and membership.get("role") == "member" and item.get("attached_by_user_hash") != hash_id(current_user.id):
        raise HTTPException(status_code=403, detail="TEAM_PERMISSION_DENIED")
    if body.folder_id and not await directus_service.project.folder_exists(
        project_id, body.folder_id, current_user.id, team_id=team_id,
    ):
        raise HTTPException(status_code=400, detail="Folder not found in project")
    if "encrypted_metadata" in body.model_fields_set:
        patch = {"encrypted_metadata": body.encrypted_metadata, "updated_at": body.updated_at}
        if "folder_id" in body.model_fields_set:
            patch["hashed_folder_id"] = hash_id(body.folder_id) if body.folder_id else None
        moved = await directus_service.project.update_item_metadata(item, patch, conditional=body.expected_item_revision is not None)
    else:
        moved = await directus_service.project.move_item_to_folder(item, body.folder_id, body.updated_at)
    if not moved:
        if body.expected_item_revision:
            current = await directus_service.project.get_item(project_id, project_item_id, current_user.id, team_id=team_id)
            if not current or project_item_revision(current) != body.expected_item_revision:
                raise HTTPException(status_code=409, detail="PROJECT_ITEM_REVISION_STALE")
        raise HTTPException(status_code=500, detail="Failed to move project item")
    return {"item": moved}


@router.post("/{project_id}/upload-embed")
@limiter.limit("30/minute")
async def create_project_upload_embed(
    request: Request,
    project_id: str,
    body: ProjectUploadEmbedRequest,
    team_id: str | None = None,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
) -> Dict[str, Any]:
    await _require_project_role(directus_service, team_id, current_user.id, TEAM_MUTATE_ROLES)
    project = await directus_service.project.get_project(project_id, current_user.id, team_id=team_id)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")

    embed_payload = dict(body.embed)
    embed_id = embed_payload.get("embed_id")
    if not embed_id:
        raise HTTPException(status_code=400, detail="embed.embed_id is required")
    if body.item.target_id != embed_id:
        raise HTTPException(status_code=400, detail="Project item target must match upload embed")
    if body.item.folder_id and not await directus_service.project.folder_exists(
        project_id,
        body.item.folder_id,
        current_user.id,
        team_id=team_id,
    ):
        raise HTTPException(status_code=400, detail="Folder not found in project")
    _validate_project_upload_keys(body.embed_keys, embed_id, project_id)

    embed_payload["hashed_user_id"] = hash_id(current_user.id)
    embed_payload.setdefault("status", "finished")
    embed_payload.setdefault("created_at", body.item.created_at)
    embed_payload.setdefault("updated_at", body.item.updated_at)
    embed_payload.setdefault("encryption_mode", "client")
    embed_payload.setdefault("is_private", True)
    embed_payload.setdefault("is_shared", False)
    if embed_payload.get("version_number") is None:
        embed_payload["version_number"] = 1

    created_embed = await directus_service.embed.create_embed(embed_payload)
    if not created_embed:
        raise HTTPException(status_code=500, detail="Failed to create upload embed")

    created_key_ids: List[str] = []
    for key in body.embed_keys:
        key_payload = key.model_dump()
        key_payload["hashed_user_id"] = hash_id(current_user.id)
        created_key = await directus_service.embed.create_embed_key(key_payload)
        if not created_key:
            await _cleanup_failed_upload_embed(directus_service, created_embed, created_key_ids)
            raise HTTPException(status_code=500, detail="Failed to create upload embed key")
        key_id = created_key.get("id")
        if key_id:
            created_key_ids.append(key_id)

    item_payload = body.item.model_dump()
    folder_id = item_payload.pop("folder_id", None)
    target_id = item_payload.pop("target_id")
    item_payload["hashed_project_id"] = hash_id(project_id)
    item_payload["hashed_folder_id"] = hash_id(folder_id) if folder_id else None
    item_payload["target_id_hash"] = hash_id(target_id)
    item = await directus_service.project.create_item(current_user.id, item_payload, team_id=team_id)
    if not item:
        await _cleanup_failed_upload_embed(directus_service, created_embed, created_key_ids)
        raise HTTPException(status_code=500, detail="Failed to add upload to project")
    return {"embed": created_embed, "item": item}


@router.get("/{project_id}/items")
@limiter.limit("60/minute")
async def list_items(
    request: Request,
    project_id: str,
    team_id: str | None = None,
    chat_only: bool = False,
    discovery_only: bool = False,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
) -> Dict[str, Any]:
    await _require_project_role(directus_service, team_id, current_user.id, TEAM_READ_ROLES)
    project = await directus_service.project.get_project(project_id, current_user.id, team_id=team_id)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    if discovery_only:
        from backend.core.api.app.services.encrypted_discovery_index import list_project_focus_discovery
        return {"items": await list_project_focus_discovery(
            cache=getattr(request.app.state, "cache_service", None), directus=directus_service,
            user_id=current_user.id, team_id=team_id, project_id=project_id,
        )}
    if chat_only:
        folders = await directus_service.project.list_folders(project_id, current_user.id, team_id=team_id)
        items = await directus_service.project.list_items(project_id, current_user.id, team_id=team_id, item_type="chat")
    else:
        folders, items = await _load_project_children(project_id, current_user.id, directus_service, team_id=team_id)
    return {"folders": folders, "items": items}


@router.post("/deletion-precheck/chat")
@limiter.limit("60/minute")
async def chat_delete_precheck(
    request: Request,
    body: DeletePrecheckRequest,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
) -> DeletePrecheckResponse:
    is_owner = await directus_service.chat.check_chat_ownership(body.chat_id, current_user.id)
    if not is_owner:
        chat_metadata = await directus_service.chat.get_chat_metadata(body.chat_id)
        if chat_metadata:
            raise HTTPException(status_code=403, detail="You do not have permission to delete this chat")

    hashed_chat_id = hash_id(body.chat_id)
    params = {
        "filter[hashed_chat_id][_eq]": hashed_chat_id,
        "fields": "embed_id",
        "limit": -1,
    }
    rows = await directus_service.get_items("embeds", params=params, no_cache=True)
    embed_ids = [row.get("embed_id") for row in rows or [] if row.get("embed_id")]
    counts = await directus_service.project.get_project_embed_reference_counts(embed_ids, current_user.id)
    protected = [embed_id for embed_id, count in counts.items() if count > 0]
    return DeletePrecheckResponse(
        requires_decision=bool(protected),
        protected_embed_ids=protected,
        project_reference_counts={embed_id: counts[embed_id] for embed_id in protected},
    )


async def _load_project_children(
    project_id: str,
    user_id: str,
    directus_service: DirectusService,
    team_id: str | None = None,
) -> tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    folders = await directus_service.project.list_folders(project_id, user_id, team_id=team_id)
    items = await directus_service.project.list_items(project_id, user_id, team_id=team_id)
    return folders, items


async def _validate_project_target(
    item_type: str,
    target_id: str,
    user_id: str,
    directus_service: DirectusService,
    team_id: str | None = None,
) -> None:
    if item_type == "chat":
        chat = await directus_service.chat.get_chat_metadata(target_id, admin_required=True)
        if not chat or chat.get("hashed_team_id") != (hash_id(team_id) if team_id else None):
            raise HTTPException(status_code=404, detail="Chat not found")
        if not team_id and not await directus_service.chat.check_chat_ownership(target_id, user_id):
            raise HTTPException(status_code=404, detail="Chat not found")
        return
    if item_type == "embed":
        embed = await directus_service.embed.get_embed_by_id(target_id)
        if not embed or embed.get("hashed_user_id") != hash_id(user_id):
            raise HTTPException(status_code=404, detail="Embed not found")
        return
    if item_type == "upload":
        # Upload links may use either the Directus row id or its public embed id.
        # Resolve both without an owner filter so an identity collision cannot
        # make a foreign row look like an unambiguous owned target.
        try:
            uploads = await directus_service.get_items(
                "upload_files",
                params={
                    "filter": {"_or": [{"id": {"_eq": target_id}}, {"embed_id": {"_eq": target_id}}]},
                    "fields": "id,embed_id,user_id",
                    "limit": 2,
                },
                no_cache=True,
                admin_required=True,
                raise_on_error=True,
            )
        except Exception as exc:
            raise HTTPException(status_code=503, detail="Upload lookup unavailable") from exc
        if not isinstance(uploads, list):
            raise HTTPException(status_code=503, detail="Upload lookup unavailable")
        if len(uploads) != 1 or not isinstance(uploads[0], dict):
            raise HTTPException(status_code=404, detail="Upload not found")
        upload = uploads[0]
        if upload.get("user_id") != user_id or target_id not in (upload.get("id"), upload.get("embed_id")):
            raise HTTPException(status_code=404, detail="Upload not found")
        return
    if item_type == "workflow":
        try:
            await run_in_threadpool(
                WorkflowService(DirectusWorkflowRepository()).get_workflow,
                target_id,
                user_id,
                team_id=team_id,
            )
        except WorkflowNotFoundError as exc:
            raise HTTPException(status_code=404, detail="Workflow not found") from exc


def _validate_project_upload_keys(
    embed_keys: List[ProjectEmbedKeyRequest],
    embed_id: str,
    project_id: str,
) -> None:
    expected_embed_hash = hash_id(embed_id)
    expected_project_hash = hash_id(project_id)
    key_types = {key.key_type for key in embed_keys}
    if key_types != {"master", "project"} or len(embed_keys) != 2:
        raise HTTPException(status_code=400, detail="Upload embeds require master and project key wrappers")
    for key in embed_keys:
        if key.hashed_embed_id != expected_embed_hash:
            raise HTTPException(status_code=400, detail="Embed key wrapper does not match upload embed")
        if key.key_type == "project" and key.hashed_project_id != expected_project_hash:
            raise HTTPException(status_code=400, detail="Project embed key wrapper does not match project")
        if key.key_type == "master" and key.hashed_project_id:
            raise HTTPException(status_code=400, detail="Master embed key wrapper must not include a project id")


async def _cleanup_failed_upload_embed(
    directus_service: DirectusService,
    created_embed: Dict[str, Any],
    created_key_ids: List[str],
) -> None:
    for key_id in created_key_ids:
        try:
            await directus_service.delete_item("embed_keys", key_id)
        except Exception as cleanup_error:
            logger.warning(
                "Failed to clean up project upload embed key %s: %s",
                key_id,
                cleanup_error,
            )
    embed_directus_id = created_embed.get("id")
    if embed_directus_id:
        try:
            await directus_service.delete_item("embeds", embed_directus_id)
        except Exception as cleanup_error:
            logger.warning(
                "Failed to clean up project upload embed %s: %s",
                embed_directus_id,
                cleanup_error,
            )
