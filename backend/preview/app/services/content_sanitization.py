"""Clean untrusted preview metadata and scan it with typed decision models."""

from __future__ import annotations

import logging
from typing import Any

from backend.shared.providers.typesafe.client import DecisionProviderError
from backend.shared.python_utils.prompt_injection_decisions import (
    BLOCK_THRESHOLD, SAFE_THRESHOLD, injection_probability, locate_injection_spans, redact_spans,
)

from ..config import settings
from .text_sanitization import sanitize_text_for_ascii_smuggling

logger = logging.getLogger(__name__)


async def sanitize_metadata_fields(
    metadata: dict[str, Any], text_fields: list[str], log_prefix: str = "",
) -> dict[str, Any]:
    """Sanitize text fields without modifying the input metadata."""
    cleaned = metadata.copy()
    units = []
    for field in dict.fromkeys(text_fields):
        text = metadata.get(field)
        if isinstance(text, str) and text.strip():
            cleaned[field], _ = sanitize_text_for_ascii_smuggling(text, log_prefix=log_prefix)
            if cleaned[field].strip():
                units.append({"id": field, "text": cleaned[field]})
    if not units or not settings.enable_llm_sanitization:
        return cleaned

    try:
        probability = await injection_probability(
            units, secrets_manager=None, task_id="preview_metadata", enable_test_fixtures=False,
        )
        if probability <= SAFE_THRESHOLD:
            return cleaned
        spans, uncertain = await locate_injection_spans(
            units, secrets_manager=None, task_id="preview_metadata", enable_test_fixtures=False,
        )
    except DecisionProviderError as exc:
        logger.warning("%s Preview metadata safety unavailable: %s", log_prefix, type(exc).__name__)
        return cleaned

    if probability >= BLOCK_THRESHOLD and not spans and not uncertain:
        uncertain = {unit["id"] for unit in units}
    for field, ranges in spans.items():
        cleaned[field] = redact_spans(cleaned[field], ranges)
    for field in uncertain:
        cleaned[field] = ""
    return cleaned


async def sanitize_metadata_text(text: str, log_prefix: str = "") -> str | None:
    """Sanitize one metadata field."""
    result = await sanitize_metadata_fields({"text": text}, ["text"], log_prefix)
    return result["text"] or None


async def sanitize_metadata_dict(
    metadata: dict[str, Any], text_fields: list[str], log_prefix: str = "",
) -> dict[str, Any]:
    """Compatibility entry point for callers that sanitize a metadata dictionary."""
    return await sanitize_metadata_fields(metadata, text_fields, log_prefix)
