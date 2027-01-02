# backend/core/api/app/services/directus/project_methods.py
#
# Directus access helpers for Projects V1. Projects are client-encrypted
# workspaces: the backend only sees hashed ids and opaque encrypted metadata.

import functools
import hashlib
import logging
import re
import uuid
from typing import Any, Dict, List, Optional

from backend.core.api.app.services.project_warm_rights_epoch import bump_project_rights
from backend.shared.python_utils.encrypted_slug_metadata import (
    DuplicateObjectSlugError,
    is_slug_unique_violation,
    validate_encrypted_slug_metadata,
)

logger = logging.getLogger(__name__)
SHA256_HEX_RE = re.compile(r"^[0-9a-f]{64}$")
PROJECT_KEY_WRAPPER_TYPES = {"master", "chat", "project", "plan", "team"}


PROJECT_FIELDS = (
    "id,project_id,hashed_user_id,hashed_team_id,created_by_user_hash,encrypted_project_key,encrypted_name,"
    "encrypted_slug,slug_lookup_hash,encrypted_description,encrypted_icon,encrypted_color,encrypted_category,"
    "encrypted_presentation_state,pinned,archived,"
    "is_private,is_shared,version,created_at,updated_at,last_opened_at,item_count"
)
FOLDER_FIELDS = (
    "id,folder_id,hashed_project_id,hashed_parent_folder_id,hashed_user_id,hashed_team_id,created_by_user_hash,"
    "encrypted_name,encrypted_sort_key,created_at,updated_at,position"
)
ITEM_FIELDS = (
    "id,project_item_id,hashed_project_id,hashed_folder_id,hashed_user_id,hashed_team_id,attached_by_user_hash,"
    "item_type,target_id_hash,target_id_encrypted,encrypted_display_name,"
    "encrypted_note,encrypted_metadata,deleted_target_state,created_at,updated_at,position"
)
SOURCE_FIELDS = (
    "id,source_id,hashed_project_id,hashed_user_id,hashed_team_id,attached_by_user_hash,source_type,"
    "encrypted_display_name,encrypted_metadata,capabilities,status,host_device_hash,"
    "created_at,updated_at,last_indexed_at"
)
PROJECT_SETTINGS_FIELDS = (
    "id,hashed_project_id,hashed_user_id,hashed_team_id,updated_by_user_hash,write_mode,auto_selection,focus_activation_policy,default_focus_id_hash,"
    "encrypted_settings,updated_at"
)
PROJECT_KEY_WRAPPER_FIELDS = (
    "id,hashed_project_id,hashed_user_id,key_type,hashed_chat_id,hashed_plan_id,"
    "hashed_team_id,team_key_epoch,encrypted_project_key,wrapper_version,created_at,expires_at"
)


def hash_id(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def _is_sha256_hex(value: str | None) -> bool:
    return bool(value and SHA256_HEX_RE.fullmatch(value))


def _is_valid_uuid(value: str) -> bool:
    try:
        uuid.UUID(value)
        return True
    except (ValueError, TypeError, AttributeError):
        return False


def _validate_project_key_wrapper(wrapper: dict[str, Any]) -> bool:
    key_type = wrapper.get("key_type")
    if key_type not in PROJECT_KEY_WRAPPER_TYPES:
        logger.error("Rejected project key wrapper with invalid key_type")
        return False
    if not wrapper.get("encrypted_project_key"):
        logger.error("Rejected project key wrapper without encrypted key material")
        return False

    hashed_chat_id = wrapper.get("hashed_chat_id")
    hashed_plan_id = wrapper.get("hashed_plan_id")
    hashed_team_id = wrapper.get("hashed_team_id")
    team_key_epoch = wrapper.get("team_key_epoch")
    if hashed_chat_id is not None and not _is_sha256_hex(hashed_chat_id):
        return False
    if hashed_plan_id is not None and not _is_sha256_hex(hashed_plan_id):
        return False
    if hashed_team_id is not None and not _is_sha256_hex(hashed_team_id):
        return False
    if key_type in {"master", "project"} and any(value is not None for value in (hashed_chat_id, hashed_plan_id, hashed_team_id)):
        return False
    if key_type == "chat" and (hashed_chat_id is None or hashed_plan_id is not None or hashed_team_id is not None):
        return False
    if key_type == "plan" and (hashed_plan_id is None or hashed_chat_id is not None or hashed_team_id is not None):
        return False
    if key_type == "team":
        if hashed_team_id is None or hashed_chat_id is not None or hashed_plan_id is not None:
            return False
        if not isinstance(team_key_epoch, int) or team_key_epoch < 1:
            return False
    return True


def _owner_params(user_id: str, team_id: str | None) -> dict[str, Any]:
    if team_id:
        return {"filter[hashed_team_id][_eq]": hash_id(team_id)}
    return {
        "filter[hashed_user_id][_eq]": hash_id(user_id),
        "filter[hashed_team_id][_null]": True,
    }


def _owner_filter(user_id: str, team_id: str | None) -> dict[str, Any]:
    if team_id:
        return {"hashed_team_id": {"_eq": hash_id(team_id)}}
    return {
        "hashed_user_id": {"_eq": hash_id(user_id)},
        "hashed_team_id": {"_null": True},
    }


def _slug_lookup_filter(user_id: str, team_id: str | None, slug_lookup_hash: str, exclude_row_id: str | None = None) -> dict[str, Any]:
    terms: list[dict[str, Any]] = [{"slug_lookup_hash": {"_eq": slug_lookup_hash}}]
    if team_id:
        terms.extend([
            {"hashed_team_id": {"_eq": hash_id(team_id)}},
            {"hashed_user_id": {"_null": True}},
        ])
    else:
        terms.extend([
            {"hashed_user_id": {"_eq": hash_id(user_id)}},
            {"hashed_team_id": {"_null": True}},
        ])
    if exclude_row_id:
        terms.append({"id": {"_neq": exclude_row_id}})
    return {"_and": terms}


def _owner_record(user_id: str, team_id: str | None) -> dict[str, Any]:
    return {
        "hashed_user_id": None if team_id else hash_id(user_id),
        "hashed_team_id": hash_id(team_id) if team_id else None,
    }


def _revokes_warm_rights(method):
    """Invalidate warm Project sessions after any write that may change Project rights.

    Runs in ``finally`` so a partially applied write also invalidates. The
    Project id is always the first argument after ``self``.
    """
    @functools.wraps(method)
    async def wrapper(self, project_id, *args, **kwargs):
        try:
            return await method(self, project_id, *args, **kwargs)
        finally:
            await bump_project_rights(getattr(self.directus_service, "cache", None), project_id)
    return wrapper


class ProjectMoveError(RuntimeError):
    """Raised when a Personal Project cannot move atomically into a Team."""


class ProjectMethods:
    def __init__(self, directus_service):
        self.directus_service = directus_service

    async def list_projects(self, user_id: str, include_archived: bool = False, team_id: str | None = None) -> List[Dict[str, Any]]:
        params: Dict[str, Any] = {
            "fields": PROJECT_FIELDS,
            "sort": "-pinned,-last_opened_at,-updated_at",
            "limit": -1,
        }
        params.update(_owner_params(user_id, team_id))
        if not include_archived:
            params["filter[archived][_neq]"] = True

        response = await self.directus_service.get_items("projects", params=params, no_cache=True)
        return response if isinstance(response, list) else []

    async def get_routing_candidate_project_ids(
        self, project_ids: list[str], user_id: str, team_id: str | None = None,
    ) -> set[str]:
        """Fresh, owner-scoped identity read for the bounded routing candidates."""
        if len(project_ids) > 40:
            raise ValueError("Project routing candidates must be at most 40")
        if any(not isinstance(project_id, str) or not _is_valid_uuid(project_id)
               for project_id in project_ids):
            raise ValueError("Invalid Project routing candidate ID")
        if len(set(project_ids)) != len(project_ids):
            raise ValueError("Project routing candidates must be unique")
        if not project_ids:
            return set()
        params = {
            "filter[project_id][_in]": ",".join(project_ids),
            "filter[archived][_neq]": True,
            "fields": "project_id",
            "limit": len(project_ids),
        }
        params.update(_owner_params(user_id, team_id))
        rows = await self.directus_service.get_items(
            "projects", params=params, no_cache=True, raise_on_error=True,
        )
        if not isinstance(rows, list):
            raise RuntimeError("Failed to read Project routing candidates")
        requested = set(project_ids)
        return {project_id for row in rows if isinstance(row, dict)
                for project_id in [row.get("project_id")]
                if isinstance(project_id, str) and project_id in requested}

    async def get_project(self, project_id: str, user_id: str, team_id: str | None = None) -> Optional[Dict[str, Any]]:
        params = {
            "filter[project_id][_eq]": project_id,
            "fields": PROJECT_FIELDS,
            "limit": 1,
        }
        params.update(_owner_params(user_id, team_id))
        response = await self.directus_service.get_items("projects", params=params, no_cache=True)
        if response and isinstance(response, list):
            return response[0]
        return None

    async def create_project(
        self,
        user_id: str,
        payload: Dict[str, Any],
        team_id: str | None = None,
    ) -> Optional[Dict[str, Any]]:
        key_wrappers = payload.pop("key_wrappers", []) or []
        validate_encrypted_slug_metadata(payload, record_label="Project")
        now = payload.get("created_at") or payload.get("updated_at")
        record = {
            **payload,
            **_owner_record(user_id, team_id),
            "created_by_user_hash": hash_id(user_id),
            "pinned": payload.get("pinned", False),
            "archived": payload.get("archived", False),
            "is_private": payload.get("is_private", True),
            "is_shared": payload.get("is_shared", False),
            "version": 1,
            "created_at": now,
            "updated_at": payload.get("updated_at", now),
            "last_opened_at": payload.get("last_opened_at", now),
            "item_count": payload.get("item_count", 0),
        }
        await self._ensure_slug_lookup_available(record.get("slug_lookup_hash"), user_id, team_id=team_id)
        if key_wrappers and not all(_validate_project_key_wrapper(wrapper) for wrapper in key_wrappers):
            return None
        for wrapper in key_wrappers:
            if wrapper.get("hashed_chat_id"):
                from backend.core.api.app.services.chat_recovery_service import ChatRecoveryService
                await ChatRecoveryService(self.directus_service).execute("update_call_cleanup_candidate", {
                    "protocol_version": 1, "hashed_user_id": hash_id(user_id),
                    "hashed_chat_id": wrapper["hashed_chat_id"], "mode": "disqualify",
                })
        success, data = await self.directus_service.create_item("projects", record)
        if not success:
            if is_slug_unique_violation(data):
                raise DuplicateObjectSlugError("Project slug already exists in this workspace")
            logger.error("Failed to create project: %s", data)
            return None
        created_wrappers: list[dict[str, Any]] = []
        for wrapper in key_wrappers:
            created_wrapper = await self.create_project_key_wrapper(
                user_id,
                payload["project_id"],
                wrapper,
                team_id=team_id,
            )
            if not created_wrapper:
                for created in created_wrappers:
                    wrapper_id = created.get("id")
                    if wrapper_id:
                        await self.directus_service.delete_item("project_key_wrappers", wrapper_id)
                row_id = data.get("id") if isinstance(data, dict) else None
                if row_id:
                    await self.directus_service.delete_item("projects", row_id)
                return None
            created_wrappers.append(created_wrapper)
        return data

    async def create_project_key_wrapper(
        self,
        user_id: str,
        project_id: str,
        wrapper: Dict[str, Any],
        team_id: str | None = None,
    ) -> Optional[Dict[str, Any]]:
        if not _validate_project_key_wrapper(wrapper):
            return None
        if wrapper.get("hashed_chat_id"):
            from backend.core.api.app.services.chat_recovery_service import ChatRecoveryService
            await ChatRecoveryService(self.directus_service).execute("update_call_cleanup_candidate", {
                "protocol_version": 1, "hashed_user_id": hash_id(user_id),
                "hashed_chat_id": wrapper["hashed_chat_id"], "mode": "disqualify",
            })
        record = {
            "hashed_project_id": hash_id(project_id),
            "hashed_user_id": None if team_id else hash_id(user_id),
            "key_type": wrapper.get("key_type"),
            "hashed_chat_id": wrapper.get("hashed_chat_id"),
            "hashed_plan_id": wrapper.get("hashed_plan_id"),
            "hashed_team_id": wrapper.get("hashed_team_id"),
            "team_key_epoch": wrapper.get("team_key_epoch"),
            "encrypted_project_key": wrapper.get("encrypted_project_key"),
            "wrapper_version": wrapper.get("wrapper_version", 1),
            "created_at": wrapper.get("created_at"),
            "expires_at": wrapper.get("expires_at"),
        }
        success, data = await self.directus_service.create_item("project_key_wrappers", record)
        if not success:
            logger.error("Failed to create project key wrapper: %s", data)
            return None
        return data

    async def list_project_key_wrappers(
        self,
        user_id: str,
        project_id: str,
        team_id: str | None = None,
        *, strict: bool = False,
    ) -> List[Dict[str, Any]]:
        params = {
            "filter[hashed_project_id][_eq]": hash_id(project_id),
            "fields": PROJECT_KEY_WRAPPER_FIELDS,
            # A stable order keeps the send inventory revision equal across reads.
            "sort": "created_at,id",
            "limit": 50,
        }
        params.update(_owner_params(user_id, team_id))
        response = await self.directus_service.get_items(
            "project_key_wrappers", params=params, no_cache=True, **({"raise_on_error": True} if strict else {}),
        )
        if strict and not isinstance(response, list):
            raise RuntimeError("Project key wrappers unavailable")
        return response if isinstance(response, list) else []

    async def list_key_wrappers_for_projects(
        self,
        user_id: str,
        project_ids: list[str],
        team_id: str | None = None,
    ) -> dict[str, List[Dict[str, Any]]]:
        """Owner-scoped wrappers of many Projects, read in chunks instead of one query per Project.

        Each Project keeps the single-Project read's order and 50-row cap, so the
        send inventory revision computed from them is unchanged.
        """
        by_hash = {hash_id(project_id): project_id for project_id in project_ids}
        grouped: dict[str, List[Dict[str, Any]]] = {project_id: [] for project_id in project_ids}
        hashes = list(by_hash)
        for start in range(0, len(hashes), 40):
            chunk = hashes[start:start + 40]
            params = {
                "filter[hashed_project_id][_in]": ",".join(chunk),
                "fields": PROJECT_KEY_WRAPPER_FIELDS,
                "sort": "created_at,id",
                "limit": 50 * len(chunk),
            }
            params.update(_owner_params(user_id, team_id))
            rows = await self.directus_service.get_items(
                "project_key_wrappers", params=params, no_cache=True, raise_on_error=True,
            )
            if not isinstance(rows, list):
                raise RuntimeError("Project key wrappers unavailable")
            for row in rows:
                project_id = by_hash.get(row.get("hashed_project_id")) if isinstance(row, dict) else None
                if project_id is not None and len(grouped[project_id]) < 50:
                    grouped[project_id].append(row)
        return grouped

    @_revokes_warm_rights
    async def update_project(
        self,
        project_id: str,
        user_id: str,
        patch: Dict[str, Any],
        team_id: str | None = None,
    ) -> Optional[Dict[str, Any]]:
        existing = await self.get_project(project_id, user_id, team_id=team_id)
        if not existing:
            return None
        update = dict(patch)
        validate_encrypted_slug_metadata(update, record_label="Project")
        await self._ensure_slug_lookup_available(update.get("slug_lookup_hash"), user_id, team_id=team_id, exclude_row_id=existing.get("id"))
        update["version"] = int(existing.get("version") or 1) + 1
        updated = await self.directus_service.update_item("projects", existing["id"], update)
        if not updated and is_slug_unique_violation(getattr(self.directus_service, "last_update_error", None)):
            raise DuplicateObjectSlugError("Project slug already exists in this workspace")
        return updated

    async def _ensure_slug_lookup_available(
        self,
        slug_lookup_hash: str | None,
        user_id: str,
        *,
        team_id: str | None = None,
        exclude_row_id: str | None = None,
    ) -> None:
        if not slug_lookup_hash:
            return
        params = {
            "filter": _slug_lookup_filter(user_id, team_id, slug_lookup_hash, exclude_row_id=exclude_row_id),
            "fields": "id",
            "limit": 1,
        }
        rows = await self.directus_service.get_items("projects", params=params, no_cache=True)
        if rows and isinstance(rows, list):
            raise DuplicateObjectSlugError("Project slug already exists in this workspace")

    async def list_sources(
        self,
        project_id: str,
        user_id: str,
        team_id: str | None = None,
    ) -> List[Dict[str, Any]]:
        params = {
            "filter[hashed_project_id][_eq]": hash_id(project_id),
            "fields": SOURCE_FIELDS,
            "sort": "created_at",
            "limit": -1,
        }
        params.update(_owner_params(user_id, team_id))
        response = await self.directus_service.get_items("project_sources", params=params, no_cache=True)
        if not isinstance(response, list):
            raise RuntimeError("Failed to list Project sources")
        return response

    async def get_source(
        self,
        project_id: str,
        user_id: str,
        source_id: str,
        team_id: str | None = None,
    ) -> Optional[Dict[str, Any]]:
        params = {
            "filter[hashed_project_id][_eq]": hash_id(project_id),
            "filter[source_id][_eq]": source_id,
            "fields": SOURCE_FIELDS,
            "limit": 1,
        }
        params.update(_owner_params(user_id, team_id))
        rows = await self.directus_service.get_items("project_sources", params=params, no_cache=True)
        return rows[0] if isinstance(rows, list) and rows else None

    @_revokes_warm_rights
    async def create_source(
        self,
        project_id: str,
        user_id: str,
        payload: Dict[str, Any],
        team_id: str | None = None,
    ) -> Optional[Dict[str, Any]]:
        record = {
            "source_id": payload["source_id"],
            "hashed_project_id": hash_id(project_id),
            **_owner_record(user_id, team_id),
            "attached_by_user_hash": hash_id(user_id),
            "source_type": payload["source_type"],
            "encrypted_display_name": payload["encrypted_display_name"],
            "encrypted_metadata": payload["encrypted_metadata"],
            "capabilities": payload.get("capabilities", []),
            "status": payload.get("status", "connected"),
            "host_device_hash": payload.get("host_device_hash"),
            "created_at": payload["created_at"],
            "updated_at": payload["updated_at"],
            "last_indexed_at": payload.get("last_indexed_at"),
        }
        success, data = await self.directus_service.create_item("project_sources", record)
        if not success:
            logger.error("Failed to create project source: %s", data)
            return None
        return data

    @_revokes_warm_rights
    async def delete_source(
        self,
        project_id: str,
        user_id: str,
        source_id: str,
        team_id: str | None = None,
    ) -> bool:
        source = await self.get_source(project_id, user_id, source_id, team_id=team_id)
        if not source:
            return False
        return bool(await self.directus_service.delete_item("project_sources", source["id"]))

    @_revokes_warm_rights
    async def update_source_capabilities(
        self,
        project_id: str,
        user_id: str,
        source_id: str,
        *,
        capabilities: List[str],
        updated_at: int,
        team_id: str | None = None,
    ) -> Optional[Dict[str, Any]]:
        """Refresh only trusted source capabilities without replacing ciphertext or identity."""
        allowed = {"read", "search", "import", "write_request", "run_command", "create_source", "agent"}
        normalized = list(dict.fromkeys(capabilities))
        if not normalized or len(normalized) != len(capabilities) or not set(normalized).issubset(allowed):
            return None
        source = await self.get_source(project_id, user_id, source_id, team_id=team_id)
        if not source or source.get("status") == "revoked":
            return None
        success = await self.directus_service.update_item(
            "project_sources",
            source["id"],
            {"capabilities": normalized, "updated_at": updated_at},
        )
        if not success:
            return None
        return {
            **source,
            "capabilities": normalized,
            "updated_at": updated_at,
        }

    async def list_creation_pending_sources(
        self, user_id: str, host_device_hash: str
    ) -> List[Dict[str, Any]]:
        """Placeholders created by this user and addressed to one host device."""
        params = {
            "filter[attached_by_user_hash][_eq]": hash_id(user_id),
            "filter[host_device_hash][_eq]": host_device_hash,
            "filter[status][_eq]": "creation_pending",
            "fields": SOURCE_FIELDS + ",hashed_project_id,hashed_team_id",
            "sort": "created_at",
            "limit": 50,
        }
        rows = await self.directus_service.get_items("project_sources", params=params, no_cache=True)
        if not isinstance(rows, list):
            raise RuntimeError("Failed to list creation-pending Project sources")
        return rows

    @_revokes_warm_rights
    async def complete_source_creation(
        self,
        project_id: str,
        user_id: str,
        source_id: str,
        *,
        source_type: str,
        encrypted_display_name: str,
        encrypted_metadata: str,
        capabilities: List[str],
        updated_at: int,
        team_id: str | None = None,
    ) -> Optional[Dict[str, Any]]:
        """Turn a creation_pending placeholder into an ordinary (offline) source."""
        source = await self.get_source(project_id, user_id, source_id, team_id=team_id)
        if not source or source.get("status") != "creation_pending":
            return None
        changes = {
            "source_type": source_type,
            "encrypted_display_name": encrypted_display_name,
            "encrypted_metadata": encrypted_metadata,
            "capabilities": capabilities,
            "status": "offline",
            "host_device_hash": None,
            "updated_at": updated_at,
        }
        if not await self.directus_service.update_item("project_sources", source["id"], changes):
            return None
        return {**source, **changes}

    async def mark_team_member_sources_offline(
        self,
        team_id: str,
        member_user_id: str,
        *,
        updated_at: int,
    ) -> int:
        """Retain a removed member's Team sources while disabling future hosting."""
        rows = await self.directus_service.get_items(
            "project_sources",
            params={
                "filter[hashed_team_id][_eq]": hash_id(team_id),
                "filter[attached_by_user_hash][_eq]": hash_id(member_user_id),
                "fields": "id",
                "limit": -1,
            },
            no_cache=True,
        )
        if not isinstance(rows, list):
            raise RuntimeError("Failed to list removed Team member sources")
        for row in rows:
            if not await self.directus_service.update_item(
                "project_sources",
                row["id"],
                {"status": "offline", "updated_at": updated_at},
            ):
                raise RuntimeError("Failed to mark removed Team member source offline")
        return len(rows)

    async def mark_team_sources_offline(self, team_id: str, *, updated_at: int) -> int:
        """Retain a deleted Team's sources while disabling all future hosting."""
        rows = await self.directus_service.get_items(
            "project_sources",
            params={
                "filter[hashed_team_id][_eq]": hash_id(team_id),
                "fields": "id",
                "limit": -1,
            },
            no_cache=True,
        )
        if not isinstance(rows, list):
            raise RuntimeError("Failed to list Team sources")
        for row in rows:
            if not await self.directus_service.update_item(
                "project_sources",
                row["id"],
                {"status": "offline", "updated_at": updated_at},
            ):
                raise RuntimeError("Failed to mark Team source offline")
        return len(rows)

    async def get_project_settings(
        self,
        project_id: str,
        user_id: str,
        team_id: str | None = None,
    ) -> Optional[Dict[str, Any]]:
        params = {
            "filter[hashed_project_id][_eq]": hash_id(project_id),
            "fields": PROJECT_SETTINGS_FIELDS,
            "limit": 1,
        }
        params.update(_owner_params(user_id, team_id))
        rows = await self.directus_service.get_items("project_settings", params=params, no_cache=True)
        if rows and isinstance(rows, list):
            return rows[0]
        return None

    async def get_project_settings_for_projects(
        self,
        project_ids: list[str],
        user_id: str,
        team_id: str | None = None,
    ) -> dict[str, dict[str, Any]]:
        """Read only owner-scoped focus routing preferences for at most 40 Projects."""
        if len(project_ids) > 40:
            raise ValueError("Too many Project settings requested")
        project_by_hash = {hash_id(project_id): project_id for project_id in project_ids}
        if not project_by_hash:
            return {}
        params = {
            "filter[hashed_project_id][_in]": ",".join(project_by_hash),
            "fields": "hashed_project_id,auto_selection,focus_activation_policy",
            "limit": len(project_by_hash),
        }
        params.update(_owner_params(user_id, team_id))
        rows = await self.directus_service.get_items("project_settings", params=params, no_cache=True, raise_on_error=True)
        if not isinstance(rows, list):
            raise RuntimeError("Failed to read Project focus preferences")
        return {
            project_by_hash[row["hashed_project_id"]]: {
                "auto_selection": row.get("auto_selection"),
                "focus_activation_policy": row.get("focus_activation_policy"),
            }
            for row in rows if isinstance(row, dict) and row.get("hashed_project_id") in project_by_hash
        }

    @_revokes_warm_rights
    async def upsert_project_settings(
        self,
        project_id: str,
        user_id: str,
        payload: Dict[str, Any],
        team_id: str | None = None,
        *,
        allow_deferred_write_mode: bool = False,
    ) -> Optional[Dict[str, Any]]:
        existing = await self.get_project_settings(project_id, user_id, team_id=team_id)
        if "write_mode" in payload and payload["write_mode"] not in {"apply_and_show", "always_ask"} and not (
            allow_deferred_write_mode and not existing and payload["write_mode"] is None
        ):
            logger.error("Rejected unsupported Project write mode")
            return None
        record = {
            "hashed_project_id": hash_id(project_id),
            **_owner_record(user_id, team_id),
            "updated_by_user_hash": hash_id(user_id),
            "updated_at": payload["updated_at"],
        }
        if "write_mode" in payload:
            record["write_mode"] = payload["write_mode"]
        elif existing:
            record["write_mode"] = existing.get("write_mode")
        if "auto_selection" in payload and type(payload["auto_selection"]) is not bool:
            return None
        record["auto_selection"] = payload.get("auto_selection", (existing or {}).get("auto_selection", True)) is not False
        policy = payload.get("focus_activation_policy", (existing or {}).get("focus_activation_policy") or "delayed")
        if policy not in {"delayed", "immediate", "approval"}:
            return None
        record["focus_activation_policy"] = policy
        if "default_focus_id" in payload:
            canonical_focus_id = str(uuid.UUID(str(payload["default_focus_id"])))
            record["default_focus_id_hash"] = hash_id(canonical_focus_id)
        elif "default_focus_id_hash" in payload:
            record["default_focus_id_hash"] = payload["default_focus_id_hash"]
        elif existing and existing.get("default_focus_id_hash"):
            record["default_focus_id_hash"] = existing["default_focus_id_hash"]
        if "encrypted_settings" in payload:
            record["encrypted_settings"] = payload["encrypted_settings"]
        elif existing:
            record["encrypted_settings"] = existing.get("encrypted_settings")
        if existing:
            return await self.directus_service.update_item("project_settings", existing["id"], record)

        if (
            (record.get("write_mode") not in {"apply_and_show", "always_ask"} and not (
                allow_deferred_write_mode and record.get("write_mode") is None
            ))
            or not _is_sha256_hex(record.get("default_focus_id_hash"))
            or not record.get("encrypted_settings")
        ):
            logger.error("Rejected incomplete initial Project settings")
            return None

        success, data = await self.directus_service.create_item("project_settings", record)
        if not success:
            logger.error("Failed to create project settings: %s", data)
            return None
        return data

    @_revokes_warm_rights
    async def delete_project(
        self,
        project_id: str,
        user_id: str,
        team_id: str | None = None,
    ) -> bool:
        existing = await self.get_project(project_id, user_id, team_id=team_id)
        if not existing:
            return False

        hashed_project_id = hash_id(project_id)
        await self.delete_project_items_by_project_hash(hashed_project_id, user_id, team_id=team_id)
        await self.delete_project_folders_by_project_hash(hashed_project_id, user_id, team_id=team_id)
        owner_filter = {"hashed_project_id": {"_eq": hashed_project_id}, **_owner_filter(user_id, team_id)}
        for collection in ("project_sources", "project_settings", "project_commits", "project_item_operations"):
            await self.directus_service.delete_items(collection, owner_filter)
        await self.directus_service.delete_items(
            "project_key_wrappers",
            {"hashed_project_id": {"_eq": hashed_project_id}},
        )
        return await self.directus_service.delete_item("projects", existing["id"])

    @_revokes_warm_rights
    async def move_project_to_team(
        self,
        project_id: str,
        user_id: str,
        team_id: str,
        wrapper: Dict[str, Any],
        *,
        encrypted_slug: str | None = None,
        slug_lookup_hash: str | None = None,
        moved_at: int | None = None,
    ) -> Dict[str, Any]:
        project = await self.get_project(project_id, user_id)
        if not project:
            raise ProjectMoveError("Project not found in Personal context")
        expected_team_hash = hash_id(team_id)
        if (
            not _validate_project_key_wrapper(wrapper)
            or wrapper.get("key_type") != "team"
            or wrapper.get("hashed_team_id") != expected_team_hash
            or not isinstance(wrapper.get("team_key_epoch"), int)
            or wrapper.get("team_key_epoch") < 1
        ):
            raise ProjectMoveError("A matching Team Project key wrapper with a valid key epoch is required")
        if project.get("encrypted_slug") or project.get("slug_lookup_hash"):
            validate_encrypted_slug_metadata(
                {"encrypted_slug": encrypted_slug, "slug_lookup_hash": slug_lookup_hash},
                record_label="Project move",
            )
            if not encrypted_slug or not slug_lookup_hash:
                raise ProjectMoveError("Moving a slugged Project requires team-scoped encrypted slug metadata")
            await self._ensure_slug_lookup_available(slug_lookup_hash, user_id, team_id=team_id, exclude_row_id=project.get("id"))

        hashed_project_id = hash_id(project_id)
        actor_hash = hash_id(user_id)
        actor_fields = {
            "project_folders": "created_by_user_hash",
            "project_items": "attached_by_user_hash",
            "project_sources": "attached_by_user_hash",
            "project_settings": "updated_by_user_hash",
            "project_commits": "created_by_user_hash",
            "project_item_operations": "actor_user_hash",
        }
        child_rows: list[tuple[str, str, dict[str, Any]]] = []
        for collection, actor_field in actor_fields.items():
            rows = await self.directus_service.get_items(
                collection,
                params={
                    "filter[hashed_project_id][_eq]": hashed_project_id,
                    "fields": f"id,hashed_user_id,hashed_team_id,{actor_field}",
                    "limit": -1,
                },
                no_cache=True,
            )
            if not isinstance(rows, list):
                raise ProjectMoveError("Failed to preflight Project child rows")
            if any(
                row.get("hashed_user_id") != actor_hash
                or row.get("hashed_team_id") is not None
                or not row.get(actor_field)
                for row in rows
            ):
                raise ProjectMoveError("Project child ownership does not match Personal context")
            child_rows.extend((collection, actor_field, row) for row in rows)

        created_wrapper = await self.create_project_key_wrapper(
            user_id,
            project_id,
            wrapper,
            team_id=team_id,
        )
        if not created_wrapper or not created_wrapper.get("id"):
            raise ProjectMoveError("Failed to persist Team Project key wrapper")

        moved_children: list[tuple[str, str, dict[str, Any]]] = []
        parent_update_attempted = False
        try:
            for collection, actor_field, row in child_rows:
                moved_children.append((collection, actor_field, row))
                updated = await self.directus_service.update_item(
                    collection,
                    row["id"],
                    {
                        "hashed_user_id": None,
                        "hashed_team_id": expected_team_hash,
                        actor_field: row.get(actor_field) or actor_hash,
                    },
                )
                if not updated and is_slug_unique_violation(getattr(self.directus_service, "last_update_error", None)):
                    raise DuplicateObjectSlugError("Project slug already exists in this workspace")
                if not updated:
                    raise ProjectMoveError("Failed to move Project child rows")

            parent_update_attempted = True
            parent_patch = {
                "hashed_user_id": None,
                "hashed_team_id": expected_team_hash,
                "created_by_user_hash": project.get("created_by_user_hash") or actor_hash,
                "updated_at": moved_at if moved_at is not None else project.get("updated_at"),
            }
            if encrypted_slug and slug_lookup_hash:
                parent_patch["encrypted_slug"] = encrypted_slug
                parent_patch["slug_lookup_hash"] = slug_lookup_hash
            updated_project = await self.directus_service.update_item(
                "projects",
                project["id"],
                parent_patch,
            )
            if not updated_project and is_slug_unique_violation(getattr(self.directus_service, "last_update_error", None)):
                raise DuplicateObjectSlugError("Project slug already exists in this workspace")
            if not updated_project:
                raise ProjectMoveError("Failed to move Project owner context")
            return updated_project
        except Exception as exc:
            rollback_failed = False
            if parent_update_attempted:
                restored_project = await self.directus_service.update_item(
                    "projects",
                    project["id"],
                    {
                        "hashed_user_id": project.get("hashed_user_id"),
                        "hashed_team_id": project.get("hashed_team_id"),
                        "created_by_user_hash": project.get("created_by_user_hash"),
                        "encrypted_slug": project.get("encrypted_slug"),
                        "slug_lookup_hash": project.get("slug_lookup_hash"),
                        "updated_at": project.get("updated_at"),
                    },
                )
                rollback_failed = not bool(restored_project)
            for collection, actor_field, row in reversed(moved_children):
                restored = await self.directus_service.update_item(
                    collection,
                    row["id"],
                    {
                        "hashed_user_id": row.get("hashed_user_id"),
                        "hashed_team_id": row.get("hashed_team_id"),
                        actor_field: row.get(actor_field),
                    },
                )
                rollback_failed = rollback_failed or not bool(restored)
            wrapper_deleted = await self.directus_service.delete_item(
                "project_key_wrappers",
                created_wrapper["id"],
            )
            if rollback_failed or not wrapper_deleted:
                raise ProjectMoveError("Project move failed and rollback was incomplete") from exc
            if isinstance(exc, ProjectMoveError):
                raise
            raise ProjectMoveError("Project move failed before parent mutation") from exc

    async def list_folders(
        self, project_id: str, user_id: str, team_id: str | None = None, *, strict: bool = False,
    ) -> List[Dict[str, Any]]:
        params = {
            "filter[hashed_project_id][_eq]": hash_id(project_id),
            "fields": FOLDER_FIELDS,
            "sort": "position,created_at",
            "limit": -1,
        }
        params.update(_owner_params(user_id, team_id))
        response = await self.directus_service.get_items(
            "project_folders", params=params, no_cache=True, **({"raise_on_error": True} if strict else {}),
        )
        if strict and not isinstance(response, list):
            raise RuntimeError("Project folders unavailable")
        return response if isinstance(response, list) else []

    async def create_folder(
        self,
        user_id: str,
        payload: Dict[str, Any],
        team_id: str | None = None,
    ) -> Optional[Dict[str, Any]]:
        record = {
            **payload,
            **_owner_record(user_id, team_id),
            "created_by_user_hash": hash_id(user_id),
        }
        success, data = await self.directus_service.create_item("project_folders", record)
        if not success:
            logger.error("Failed to create project folder: %s", data)
            return None
        return data

    async def folder_exists(
        self,
        project_id: str,
        folder_id: str,
        user_id: str,
        team_id: str | None = None,
    ) -> bool:
        params = {
            "filter[hashed_project_id][_eq]": hash_id(project_id),
            "filter[folder_id][_eq]": folder_id,
            "fields": "id",
            "limit": 1,
        }
        params.update(_owner_params(user_id, team_id))
        response = await self.directus_service.get_items("project_folders", params=params, no_cache=True)
        return bool(response and isinstance(response, list))

    async def delete_project_folders_by_project_hash(
        self,
        hashed_project_id: str,
        user_id: str,
        team_id: str | None = None,
    ) -> int:
        return await self.directus_service.delete_items(
            "project_folders",
            {"hashed_project_id": {"_eq": hashed_project_id}, **_owner_filter(user_id, team_id)},
        )

    async def has_hosted_file(self, project_id: str, user_id: str, team_id: str | None = None) -> bool:
        """Check whether an authorized scope has a live stored file to prewarm for."""
        rows = await self.directus_service.get_items("project_items", {
            "filter[hashed_project_id][_eq]": hash_id(project_id),
            "filter[item_type][_in]": "embed,upload",
            "filter[deleted_target_state][_null]": True,
            "fields": "id",
            "limit": 1,
            **_owner_params(user_id, team_id),
        }, no_cache=True)
        return isinstance(rows, list) and bool(rows)

    async def list_items(
        self, project_id: str, user_id: str, team_id: str | None = None, *,
        item_type: str | None = None, strict: bool = False,
    ) -> List[Dict[str, Any]]:
        params = {
            "filter[hashed_project_id][_eq]": hash_id(project_id),
            "fields": ITEM_FIELDS,
            "sort": "position,created_at",
            "limit": -1,
        }
        params.update(_owner_params(user_id, team_id))
        if item_type is not None:
            params["filter[item_type][_eq]"] = item_type
        response = await self.directus_service.get_items(
            "project_items", params=params, no_cache=True, **({"raise_on_error": True} if strict else {}),
        )
        if strict and not isinstance(response, list):
            raise RuntimeError("Project items unavailable")
        return response if isinstance(response, list) else []

    async def get_item(
        self, project_id: str, project_item_id: str, user_id: str, team_id: str | None = None,
    ) -> Optional[Dict[str, Any]]:
        params = {
            "filter[hashed_project_id][_eq]": hash_id(project_id),
            "filter[project_item_id][_eq]": project_item_id,
            "fields": ITEM_FIELDS,
            "limit": 1,
        }
        params.update(_owner_params(user_id, team_id))
        response = await self.directus_service.get_items("project_items", params=params, no_cache=True)
        return response[0] if isinstance(response, list) and response else None

    async def move_item_to_folder(
        self, item: Dict[str, Any], folder_id: str | None, updated_at: int,
    ) -> Optional[Dict[str, Any]]:
        return await self.directus_service.update_item(
            "project_items", item["id"],
            {"hashed_folder_id": hash_id(folder_id) if folder_id else None, "updated_at": updated_at},
        )

    async def update_item_metadata(self, item: Dict[str, Any], patch: Dict[str, Any], *, conditional: bool = False) -> Optional[Dict[str, Any]]:
        """Patch encrypted metadata without moving the item unless explicitly requested."""
        if not set(patch).issubset({"encrypted_metadata", "updated_at", "hashed_folder_id"}):
            return None
        if conditional:
            return await self.directus_service.update_item_if_version(
                "project_items", item["id"], patch, int(item.get("updated_at") or 0), version_field="updated_at",
                extra_filters={key: item.get(key) for key in (
                    "encrypted_metadata", "encrypted_note", "target_id_hash", "deleted_target_state",
                )},
            )
        return await self.directus_service.update_item("project_items", item["id"], patch)

    async def create_item(
        self,
        user_id: str,
        payload: Dict[str, Any],
        team_id: str | None = None,
    ) -> Optional[Dict[str, Any]]:
        if payload.get("item_type") == "chat":
            from backend.core.api.app.services.chat_recovery_service import ChatRecoveryService
            await ChatRecoveryService(self.directus_service).execute("update_call_cleanup_candidate", {
                "protocol_version": 1, "hashed_user_id": hash_id(user_id),
                "hashed_chat_id": payload.get("target_id_hash"), "mode": "disqualify",
            })
        record = {
            **payload,
            **_owner_record(user_id, team_id),
            "attached_by_user_hash": hash_id(user_id),
        }
        success, data = await self.directus_service.create_item("project_items", record)
        if not success:
            logger.error("Failed to create project item: %s", data)
            return None
        await self.increment_project_item_count(payload.get("hashed_project_id"), 1, user_id, team_id=team_id)
        return data

    async def delete_item_for_project_target(
        self,
        project_id: str,
        item_type: str,
        target_id: str,
        user_id: str,
        team_id: str | None = None,
    ) -> int:
        hashed_project_id = hash_id(project_id)
        deleted = await self.directus_service.delete_items(
            "project_items",
            {
                "hashed_project_id": {"_eq": hashed_project_id},
                "target_id_hash": {"_eq": hash_id(target_id)},
                "item_type": {"_eq": item_type},
                **_owner_filter(user_id, team_id),
            },
        )
        if deleted:
            await self.increment_project_item_count(hashed_project_id, -deleted, user_id, team_id=team_id)
        return deleted

    async def delete_project_items_by_project_hash(
        self,
        hashed_project_id: str,
        user_id: str,
        team_id: str | None = None,
    ) -> int:
        return await self.directus_service.delete_items(
            "project_items",
            {
                "hashed_project_id": {"_eq": hashed_project_id},
                **_owner_filter(user_id, team_id),
            },
        )

    async def remove_items_for_target_hashes(
        self,
        target_hashes: List[str],
        item_type: str,
        user_id: str,
    ) -> int:
        if not target_hashes:
            return 0
        hashed_user_id = hash_id(user_id)
        filters = {
            "target_id_hash": {"_in": target_hashes},
            "item_type": {"_eq": item_type},
            "hashed_user_id": {"_eq": hashed_user_id},
            "hashed_team_id": {"_null": True},
        }
        params = {
            "filter[target_id_hash][_in]": ",".join(target_hashes),
            "filter[item_type][_eq]": item_type,
            "filter[hashed_user_id][_eq]": hashed_user_id,
            "filter[hashed_team_id][_null]": True,
            "fields": "hashed_project_id",
            "limit": -1,
        }
        rows = await self.directus_service.get_items("project_items", params=params, no_cache=True)
        deleted = await self.directus_service.delete_items(
            "project_items",
            filters,
        )
        if deleted and rows and isinstance(rows, list):
            project_counts: Dict[str, int] = {}
            for row in rows:
                hashed_project_id = row.get("hashed_project_id")
                if hashed_project_id:
                    project_counts[hashed_project_id] = (
                        project_counts.get(hashed_project_id, 0) + 1
                    )
            for hashed_project_id, count in project_counts.items():
                await self.increment_project_item_count(hashed_project_id, -count)
        return deleted

    async def get_project_embed_reference_counts(self, embed_ids: List[str], user_id: str) -> Dict[str, int]:
        if not embed_ids:
            return {}
        embed_hashes = {hash_id(embed_id): embed_id for embed_id in embed_ids if embed_id}
        if not embed_hashes:
            return {}

        params = {
            "filter[item_type][_eq]": "embed",
            "filter[target_id_hash][_in]": ",".join(embed_hashes.keys()),
            "filter[hashed_user_id][_eq]": hash_id(user_id),
            "filter[hashed_team_id][_null]": True,
            "fields": "target_id_hash,hashed_project_id",
            "limit": -1,
        }
        response = await self.directus_service.get_items("project_items", params=params, no_cache=True)
        counts: Dict[str, set[str]] = {embed_id: set() for embed_id in embed_hashes.values()}
        if response and isinstance(response, list):
            for row in response:
                target_hash = row.get("target_id_hash")
                project_hash = row.get("hashed_project_id")
                embed_id = embed_hashes.get(target_hash)
                if embed_id and project_hash:
                    counts.setdefault(embed_id, set()).add(project_hash)
        return {embed_id: len(project_hashes) for embed_id, project_hashes in counts.items()}

    async def count_items_by_project_hash(self, user_id: str, team_id: str | None = None) -> dict[str, int]:
        """Counts the owner's Project items per ``hashed_project_id`` in one grouped query.

        The list route reports these counts as ``item_count``: the stored column
        cannot be kept in step, because item writes only know the Project hash and
        Projects have no hashed id to find their row by (TASK-1807).
        """
        params: dict[str, Any] = {
            "aggregate[count]": "id",
            "groupBy": ["hashed_project_id"],
            "limit": -1,
            **_owner_params(user_id, team_id),
        }
        rows = await self.directus_service.get_items("project_items", params=params, no_cache=True, raise_on_error=True)
        if not isinstance(rows, list):
            raise RuntimeError("Project item counts unavailable")
        counts: dict[str, int] = {}
        for row in rows:
            hashed_project_id = row.get("hashed_project_id")
            raw = row.get("count")
            if isinstance(raw, dict):
                raw = raw.get("id")
            if not hashed_project_id or raw is None:
                raise RuntimeError("Project item count row is malformed")
            counts[str(hashed_project_id)] = int(raw)
        return counts

    async def increment_project_item_count(
        self,
        hashed_project_id: Optional[str],
        delta: int,
        user_id: str | None = None,
        team_id: str | None = None,
    ) -> None:
        if not hashed_project_id:
            return
        params = {
            "filter[hashed_project_id][_eq]": hashed_project_id,
            "fields": "id,item_count",
            "limit": 1,
        }
        if user_id is not None:
            params.update(_owner_params(user_id, team_id))
        rows = await self.directus_service.get_items("projects", params=params, no_cache=True)
        if not rows or not isinstance(rows, list):
            return
        project = rows[0]
        count = max(0, int(project.get("item_count") or 0) + delta)
        await self.directus_service.update_item("projects", project["id"], {"item_count": count})
