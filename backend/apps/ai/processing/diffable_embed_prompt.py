"""Find whether the reply prompt can reference an existing editable artifact."""

from __future__ import annotations

import asyncio
import hashlib
import logging
import re
from functools import lru_cache
from pathlib import Path
from typing import TYPE_CHECKING, Any, Optional

import yaml

if TYPE_CHECKING:
    from backend.apps.ai.skills.ask_skill import AskSkillRequest
    from backend.core.api.app.services.cache import CacheService
    from backend.core.api.app.services.directus.directus import DirectusService

logger = logging.getLogger(__name__)


_FALLBACK_DIFF_EDITABLE_EMBED_TYPES = frozenset({
    "code",
    "code-code",
    "document",
    "docs-doc",
    "deck",
    "slides-deck",
    "template",
    "slides-template",
    "email",
    "mail",
    "mail-email",
    "mermaid",
    "diagrams-mermaid",
    "diagram_html",
    "diagrams-html",
    "mindmap",
    "mindmaps-mindmap",
    "pcb_schematic",
    "schematic",
    "electronics-pcb-schematic",
    "sheet",
    "task",
    "tasks-task",
})
_TYPE_MARKER_RE = re.compile(
    r'(?:(?:"type"|"embed_type")\s*:\s*"([^"\n]+)"|\b(?:type|embed_type)\s*:\s*([A-Za-z0-9_-]+))',
    re.IGNORECASE,
)


def _message_content(message: Any) -> Optional[str]:
    content = message.content if hasattr(message, "content") else (
        message.get("content") if isinstance(message, dict) else None
    )
    return content if isinstance(content, str) else None


def _metadata_value(item: Any, field_name: str) -> Any:
    if isinstance(item, dict):
        return item.get(field_name)
    return getattr(item, field_name, None)


def _add_embed_type_identifier(diffable_types: set[str], value: Any) -> None:
    if isinstance(value, str) and value.strip():
        diffable_types.add(value.strip().lower())


def _diffable_embed_types_from_apps_metadata(apps_metadata: Any) -> set[str]:
    diffable_types: set[str] = set()
    if not isinstance(apps_metadata, dict):
        return diffable_types

    for app_metadata in apps_metadata.values():
        for embed_type_def in _metadata_value(app_metadata, "embed_types") or []:
            content_catalog = _metadata_value(embed_type_def, "content_catalog") or {}
            if not isinstance(content_catalog, dict):
                continue
            if not content_catalog.get("enabled") or not content_catalog.get("diff_editable"):
                continue
            _add_embed_type_identifier(diffable_types, _metadata_value(embed_type_def, "id"))
            _add_embed_type_identifier(diffable_types, _metadata_value(embed_type_def, "backend_type"))
            _add_embed_type_identifier(diffable_types, _metadata_value(embed_type_def, "frontend_type"))
            _add_embed_type_identifier(diffable_types, content_catalog.get("content_type_id"))
    return diffable_types


@lru_cache(maxsize=1)
def _diffable_embed_types_from_shared_config() -> set[str]:
    diffable_types: set[str] = set()
    shared_config_path = Path("/shared/config/embed_types.yml")
    if not shared_config_path.exists():
        shared_config_path = Path(__file__).resolve().parents[4] / "shared/config/embed_types.yml"
    try:
        shared_config = yaml.safe_load(shared_config_path.read_text(encoding="utf-8")) or {}
    except Exception as exc:
        logger.warning(f"[DIFF_PROMPT] Could not read shared embed type metadata: {exc}", exc_info=True)
        return diffable_types

    for embed_type_def in shared_config.get("embed_types", []):
        content_catalog = embed_type_def.get("content_catalog") or {}
        if not content_catalog.get("enabled") or not content_catalog.get("diff_editable"):
            continue
        _add_embed_type_identifier(diffable_types, embed_type_def.get("id"))
        _add_embed_type_identifier(diffable_types, embed_type_def.get("backend_type"))
        _add_embed_type_identifier(diffable_types, embed_type_def.get("frontend_type"))
        _add_embed_type_identifier(diffable_types, content_catalog.get("content_type_id"))
    return diffable_types


async def _get_diffable_embed_types(
    cache_service: Optional[CacheService],
    log_prefix: str,
) -> set[str]:
    diffable_types = set(_FALLBACK_DIFF_EDITABLE_EMBED_TYPES)
    diffable_types.update(_diffable_embed_types_from_shared_config())
    get_discovered_apps_metadata = getattr(cache_service, "get_discovered_apps_metadata", None)
    if not callable(get_discovered_apps_metadata):
        return diffable_types

    try:
        apps_metadata = await get_discovered_apps_metadata()
    except Exception as exc:
        logger.warning(
            f"{log_prefix} [DIFF_PROMPT] Could not read app metadata for "
            f"diff-editable embed types: {exc}",
            exc_info=True,
        )
        return diffable_types

    diffable_types.update(_diffable_embed_types_from_apps_metadata(apps_metadata))
    return diffable_types


def _message_has_diffable_type_marker(content: str, diffable_embed_types: set[str]) -> bool:
    for match in _TYPE_MARKER_RE.finditer(content):
        marker_value = match.group(1) or match.group(2)
        if isinstance(marker_value, str) and marker_value.lower() in diffable_embed_types:
            return True
    return False


def _embed_data_has_diffable_type(embed_data: Any, diffable_embed_types: set[str]) -> bool:
    if not isinstance(embed_data, dict):
        return False

    for field_name in (
        "type",
        "embed_type",
        "backend_type",
        "frontend_type",
        "content_type_id",
    ):
        embed_type = embed_data.get(field_name)
        if isinstance(embed_type, str) and embed_type.lower() in diffable_embed_types:
            return True
    return False


async def _has_diffable_embeds_in_cache(
    request_data: AskSkillRequest,
    cache_service: Optional[CacheService],
    diffable_embed_types: set[str],
    log_prefix: str,
) -> bool:
    if not cache_service or not getattr(request_data, "chat_id", None):
        return False

    get_chat_embed_ids = getattr(cache_service, "get_chat_embed_ids", None)
    get_embed_from_cache = getattr(cache_service, "get_embed_from_cache", None)
    if not callable(get_chat_embed_ids) or not callable(get_embed_from_cache):
        return False

    try:
        embed_ids = await get_chat_embed_ids(request_data.chat_id)
    except Exception as exc:
        logger.warning(f"{log_prefix} [DIFF_PROMPT] Could not read chat embed index from cache: {exc}", exc_info=True)
        return False

    for embed_id in embed_ids or []:
        try:
            embed_data = await get_embed_from_cache(str(embed_id))
        except Exception as exc:
            logger.warning(f"{log_prefix} [DIFF_PROMPT] Could not read cached embed {embed_id}: {exc}", exc_info=True)
            continue
        if _embed_data_has_diffable_type(embed_data, diffable_embed_types):
            return True

    return False


async def _has_diffable_embeds_in_directus(
    request_data: AskSkillRequest,
    directus_service: Optional[DirectusService],
    diffable_embed_types: set[str],
    log_prefix: str,
) -> bool:
    if not directus_service or not getattr(request_data, "chat_id", None):
        return False

    embed_methods = getattr(directus_service, "embed", None)
    get_embeds_by_hashed_chat_id = getattr(embed_methods, "get_embeds_by_hashed_chat_id", None)
    if not callable(get_embeds_by_hashed_chat_id):
        return False

    hashed_chat_id = hashlib.sha256(request_data.chat_id.encode()).hexdigest()
    try:
        embeds = await get_embeds_by_hashed_chat_id(hashed_chat_id)
    except Exception as exc:
        logger.warning(f"{log_prefix} [DIFF_PROMPT] Could not read chat embeds from Directus: {exc}", exc_info=True)
        return False

    for embed_data in embeds or []:
        # Persisted embed types are encrypted, but editable file-backed artifacts
        # retain file_path metadata. Use this only as a DB fallback when prompt
        # history and Redis did not expose a direct type signal.
        if _embed_data_has_diffable_type(embed_data, diffable_embed_types) or embed_data.get("file_path"):
            return True

    return False


async def _has_diffable_embeds_for_prompt(
    request_data: AskSkillRequest,
    cache_service: Optional[CacheService] = None,
    directus_service: Optional[DirectusService] = None,
    log_prefix: str = "",
) -> bool:
    """Return True when the LLM can target an existing artifact with a diff fence."""
    diffable_embed_types = await _get_diffable_embed_types(cache_service, log_prefix)
    for message in request_data.message_history:
        content = _message_content(message)
        if content and _message_has_diffable_type_marker(content, diffable_embed_types):
            return True

    # Resolved history can expose only the server-side ref index to this stage.
    # The stream consumer already uses the same index to resolve diff:<embed_ref>.
    if getattr(request_data, "embed_file_path_index", None):
        return True

    if (
        getattr(request_data, "recovery_task_id", None)
        and not request_data.chat_has_title
        and len(request_data.message_history) == 1
        and not any((request_data.team_id, request_data.is_incognito, request_data.is_anonymous,
                     request_data.is_external, request_data.voice_mode))
    ):
        # A first turn usually misses Redis. Check both indexes together while
        # history and the resolved reference index still take precedence.
        cached, persisted = await asyncio.gather(
            _has_diffable_embeds_in_cache(request_data, cache_service, diffable_embed_types, log_prefix),
            _has_diffable_embeds_in_directus(request_data, directus_service, diffable_embed_types, log_prefix),
        )
        return cached or persisted

    if await _has_diffable_embeds_in_cache(request_data, cache_service, diffable_embed_types, log_prefix):
        return True

    return await _has_diffable_embeds_in_directus(request_data, directus_service, diffable_embed_types, log_prefix)
