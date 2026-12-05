"""Fresh, owner-scoped Personal Project routing metadata for one send socket."""

from __future__ import annotations

import asyncio
import hashlib
import json
from typing import Any

from backend.core.api.app.services.directus.project_methods import _owner_params, hash_id
from backend.core.api.app.services.project_focus_request_service import project_focus_activation_policy

PROJECT_CANDIDATE_LIMIT = 40
_PROJECT_FIELDS = (
    "project_id,hashed_user_id,hashed_team_id,archived,"
    "encrypted_project_key,encrypted_name,encrypted_description"
)


async def fresh_personal_project_candidates(directus: Any, user_id: str) -> list[dict[str, Any]]:
    """Read only current Personal routing rows; never expose disabled Projects."""
    if not isinstance(user_id, str) or not user_id:
        raise ValueError("Personal owner required")
    params: dict[str, Any] = {
        "fields": _PROJECT_FIELDS,
        "sort": "-pinned,-last_opened_at,-updated_at",
        "limit": PROJECT_CANDIDATE_LIMIT,
        "filter[archived][_neq]": True,
    }
    params.update(_owner_params(user_id, None))
    rows = await directus.get_items("projects", params=params, no_cache=True, raise_on_error=True)
    if not isinstance(rows, list) or len(rows) > PROJECT_CANDIDATE_LIMIT:
        raise RuntimeError("Personal Project directory unavailable")
    owner_hash = hash_id(user_id)
    seen: set[str] = set()
    for row in rows:
        if (not isinstance(row, dict) or row.get("hashed_user_id") != owner_hash
                or row.get("hashed_team_id") is not None or row.get("archived") is True
                or not isinstance(row.get("project_id"), str) or not row["project_id"]
                or row["project_id"] in seen
                or not isinstance(row.get("encrypted_project_key"), str)
                or not row["encrypted_project_key"]
                or not isinstance(row.get("encrypted_name"), str)
                or not row["encrypted_name"]
                or row.get("encrypted_description") is not None
                and not isinstance(row["encrypted_description"], str)):
            raise RuntimeError("Personal Project directory invalid")
        seen.add(row["project_id"])
    settings = await directus.project.get_project_settings_for_projects(
        [row["project_id"] for row in rows], user_id, team_id=None,
    )
    if not isinstance(settings, dict):
        raise RuntimeError("Personal Project settings unavailable")
    return [
        {
            "project_id": row["project_id"],
            "encrypted_project_key": row["encrypted_project_key"],
            "encrypted_name": row["encrypted_name"],
            "encrypted_description": row.get("encrypted_description"),
            "auto_selection": True,
            "focus_activation_policy": project_focus_activation_policy(settings.get(row["project_id"])),
        }
        for row in rows
        if not isinstance(settings.get(row["project_id"]), dict)
        or settings[row["project_id"]].get("auto_selection") is not False
    ]


def personal_focus_inventory_revision(
    owner: str, chat_id: str, focus: dict[str, Any], inventory: dict[str, Any],
) -> str:
    """Version the authorized ciphertext inventory, with the exact chat and Focus scope.

    Opening a Project changes its activity timestamp but leaves its send context intact.
    The revision is a freshness check and grants no read or write authority.
    """
    project = {key: value for key, value in inventory["project"].items() if key != "last_opened_at"}
    encoded = json.dumps(
        [owner, chat_id, focus, {**inventory, "project": project}],
        sort_keys=True, separators=(",", ":"), ensure_ascii=False,
    )
    return hashlib.sha256(encoded.encode()).hexdigest()


def personal_focus_inventory_part_digests(focus: dict[str, Any], inventory: dict[str, Any]) -> str:
    """Short digests of each revision input, so a log shows which part moved between reads.

    Digests of ciphertext and metadata only; they reveal nothing the revision does not.
    """
    project = {key: value for key, value in inventory["project"].items()
               if key not in {"last_opened_at", "key_wrappers"}}
    parts = {
        "focus": focus,
        "project": project,
        "wrappers": inventory["project"].get("key_wrappers"),
        "folders": inventory.get("folders"),
        "items": inventory.get("items"),
        "settings": inventory.get("settings"),
    }
    return " ".join(
        f"{name}={hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()).hexdigest()[:8]}"
        for name, value in parts.items()
    )


def serialize_project_settings(settings: dict[str, Any] | None) -> dict[str, Any]:
    """Publish the client-facing encrypted settings and policy fields."""
    if not settings:
        return {
            "write_mode": None,
            "auto_selection": True,
            "focus_activation_policy": "delayed",
            "selection_required": True,
            "default_focus_id_hash": None,
            "encrypted_settings": None,
            "updated_at": None,
        }
    stored_mode = settings.get("write_mode")
    write_mode = "apply_and_show" if stored_mode == "auto_approve_safe_writes" else stored_mode
    if write_mode not in {"apply_and_show", "always_ask"}:
        write_mode = None
    return {
        "write_mode": write_mode,
        "auto_selection": settings.get("auto_selection") is not False,
        "focus_activation_policy": settings.get("focus_activation_policy") if settings.get("focus_activation_policy") in {"delayed", "immediate", "approval"} else "delayed",
        "selection_required": write_mode is None,
        "default_focus_id_hash": settings.get("default_focus_id_hash"),
        "encrypted_settings": settings.get("encrypted_settings"),
        "updated_at": settings.get("updated_at"),
    }


def safe_project_focus_projection(binding: dict[str, Any]) -> dict[str, Any]:
    """Project the live binding without its instruction or internal identifiers."""
    return {
        "active": True,
        "project_id": binding["project_id"],
        "focus_id": binding["focus_id"],
        "activation_id": binding["activation_id"],
        "specialist_focus_id": binding.get("specialist_focus_id"),
        **({"specialist_focus_ids": binding["specialist_focus_ids"]} if binding.get("specialist_focus_ids") else {}),
        "team_id": binding.get("team_id"),
        "activated_at": binding["activated_at"],
    }


async def read_personal_focus_inventory(
    directus: Any, user_id: str, focus: dict[str, Any], project: dict[str, Any], settings: dict[str, Any],
) -> dict[str, Any] | None:
    """Collect encrypted rows for an already authorized Personal Focus."""
    if focus["team_id"] is not None or project.get("archived") or not settings.get("encrypted_settings"):
        return None
    project_id = focus["project_id"]
    projects = directus.project
    folders, items, wrappers = await asyncio.gather(
        projects.list_folders(project_id, user_id, strict=True),
        projects.list_items(project_id, user_id, strict=True),
        projects.list_project_key_wrappers(user_id, project_id, strict=True),
    )
    return {
        "project": {**project, "key_wrappers": wrappers},
        "folders": folders,
        "items": items,
        "settings": serialize_project_settings(settings),
    }
