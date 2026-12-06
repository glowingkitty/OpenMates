"""Admission to the persistent hosted Project sandbox for assistant tools."""

from __future__ import annotations

import asyncio
import logging
from typing import Any, Optional

from fastapi import HTTPException

from backend.core.api.app.services import e2b_upload_consent
from backend.core.api.app.services.directus.team_key_rotation_methods import TeamKeyRotationMethods
from backend.core.api.app.services.directus.team_methods import TeamPermissionError

logger = logging.getLogger(__name__)


def turn_consent_reads(request: Any) -> dict:
    """Consent reads shared by the setup steps of ONE turn (never kept across turns)."""
    reads = getattr(request, "_turn_consent_reads", None)
    if reads is None:
        reads = {}
        request._turn_consent_reads = reads
    return reads


async def _consent_decision(user_id: str, directus_service: Any, turn_reads: Optional[dict]) -> dict:
    """Read the stored decision; steps of one turn that pass `turn_reads` share one read."""
    if turn_reads is None:
        return await e2b_upload_consent.get_decision(user_id, directus_service)
    read = turn_reads.get(user_id)
    if read is None:
        read = asyncio.ensure_future(e2b_upload_consent.get_decision(user_id, directus_service))
        turn_reads[user_id] = read
    # Shielded: one waiting step being cancelled must not cancel the shared read.
    return await asyncio.shield(read)


async def sandbox_applies_to_project(
    *, user_id: str, focus: Optional[dict], directus_service: Any, log_prefix: str = "",
    turn_reads: Optional[dict] = None,
) -> bool:
    """Use the persistent sandbox only when its Project key can open stored revisions."""
    if not focus or not focus.get("project_id") or focus.get("source_id"):
        return False
    try:
        consent = await _consent_decision(user_id, directus_service, turn_reads)
    except HTTPException as exc:
        logger.warning("%s Sandbox command skipped: consent unavailable (status %s)", log_prefix, exc.status_code)
        return False
    if consent.get("decision") != "allowed":
        return False
    team_id = focus.get("team_id")
    if not team_id:
        return True
    try:
        return await TeamKeyRotationMethods(directus_service.team).allows_legacy_project_sandbox(team_id)
    except TeamPermissionError:
        logger.info("%s Project sandbox skipped: Team key state unavailable", log_prefix)
        return False
