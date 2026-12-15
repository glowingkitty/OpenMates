"""Clean and scan external text and imported chat messages for prompt injection."""

from __future__ import annotations

import logging
from typing import Any, List, Optional

import os
import yaml

from backend.core.api.app.utils.secrets_manager import SecretsManager
from backend.core.api.app.utils.text_sanitization import sanitize_text_for_ascii_smuggling
from backend.shared.providers.typesafe.client import DEFAULT_JEV_MODEL, DecisionProviderError
from backend.shared.providers.typesafe.models import DecisionResponse
from backend.shared.python_utils.prompt_injection_decisions import (
    BLOCK_THRESHOLD, PLACEHOLDER as PROMPT_INJECTION_PLACEHOLDER, SAFE_THRESHOLD,
    injection_probability, locate_injection_spans, redact_spans,
)

logger = logging.getLogger(__name__)
# Bound text and neighboring context within the decision provider's token budget.
MAX_CHUNK_CHARS = 4_000


class ImportSanitizationError(RuntimeError):
    """Retryable import scan infrastructure or result-validation failure."""


def _split_text_into_chunks(text: str, max_chars_per_chunk: int) -> List[str]:
    """
    Split text into chunks without breaking words.
    
    Uses efficient string methods (rfind) to find word boundaries.
    Attempts to split at word boundaries (whitespace) first, then falls back
    to character boundaries if necessary. This ensures we don't split in the
    middle of a word when chunking large text for prompt injection detection.
    
    Args:
        text: The text to split
        max_chars_per_chunk: Maximum characters per chunk
    
    Returns:
        List of text chunks
    """
    chunks = []
    current_pos = 0
    text_length = len(text)
    
    while current_pos < text_length:
        # Calculate the end position for this chunk
        chunk_end = min(current_pos + max_chars_per_chunk, text_length)
        
        # If this is the last chunk, take everything remaining
        if chunk_end >= text_length:
            chunks.append(text[current_pos:])
            break
        
        # Try to find a word boundary (whitespace) near the chunk end
        # Use rfind() for efficient backwards search (much faster than loop)
        # Search up to 10% of chunk size backwards to find a good break point
        search_back_limit = max(1, int(max_chars_per_chunk * 0.3))
        search_start = max(current_pos, chunk_end - search_back_limit)
        
        # Use rfind to efficiently find the last whitespace in the search range
        # rfind searches backwards from chunk_end, but we need to limit the search range
        # So we search in the substring from search_start to chunk_end
        search_text = text[search_start:chunk_end]
        # Find whitespace characters (space, tab, newline, etc.)
        # rfind returns the index relative to search_start, so we need to adjust
        # Try space first (most common), then other whitespace characters
        last_whitespace_in_search = search_text.rfind(' ')
        if last_whitespace_in_search == -1:
            # Try other whitespace characters
            for ws_char in ['\n', '\t', '\r']:
                pos = search_text.rfind(ws_char)
                if pos != -1 and (last_whitespace_in_search == -1 or pos > last_whitespace_in_search):
                    last_whitespace_in_search = pos
        
        # Adjust position to be relative to the full text
        if last_whitespace_in_search != -1:
            last_whitespace = search_start + last_whitespace_in_search
        else:
            last_whitespace = -1
        
        # If we found a whitespace, split there (inclusive of the whitespace)
        # Otherwise, split at the character boundary (may split a word, but better than nothing)
        if last_whitespace > current_pos:
            # Include the whitespace in the current chunk
            chunk_end = last_whitespace + 1
            chunks.append(text[current_pos:chunk_end])
            # Start next chunk after the whitespace
            current_pos = chunk_end
        else:
            # No whitespace found, split at character boundary
            # This might split a word, but it's better than not chunking at all
            chunks.append(text[current_pos:chunk_end])
            current_pos = chunk_end
    
    return chunks


def _load_llm_key_from_app_yml(llm_key: str) -> Optional[str]:
    """
    Load a named LLM model ID from the AI app's app.yml under
    skills[ask].skill_config.default_llms.<llm_key>.

    Args:
        llm_key: The key to look up, e.g. "content_sanitization_model" or
                 "chat_import_sanitization_model".

    Returns:
        Model ID string, or None if not found or loading fails.
    """
    current_file_dir = os.path.dirname(os.path.abspath(__file__))
    ai_app_dir = os.path.dirname(current_file_dir)
    app_yml_path = os.path.join(ai_app_dir, "app.yml")

    if not os.path.exists(app_yml_path):
        logger.error(f"AI app.yml not found at {app_yml_path}")
        return None

    try:
        with open(app_yml_path, 'r', encoding='utf-8') as f:
            app_config = yaml.safe_load(f)

        if not app_config:
            logger.error(f"AI app.yml is empty or malformed at {app_yml_path}")
            return None

        skills = app_config.get("skills", [])
        for skill in skills:
            if skill.get("id", "").strip() == "ask":
                skill_config = skill.get("skill_config", {})
                default_llms = skill_config.get("default_llms", {})
                model_id = default_llms.get(llm_key)
                if model_id:
                    model_id = model_id.strip() if isinstance(model_id, str) else None
                    if model_id:
                        logger.debug(f"Loaded {llm_key} from app.yml: {model_id}")
                        return model_id
                    else:
                        logger.error(f"{llm_key} is empty in app.yml at {app_yml_path}")
                        return None

        logger.error(f"{llm_key} not found in 'ask' skill config in app.yml at {app_yml_path}")
        return None

    except Exception as e:
        logger.error(f"Error loading {llm_key} from app.yml: {e}", exc_info=True)
        return None


def _load_prompt_injection_decision_model() -> str:
    """The bounded model used by existing safety integrations."""
    return DEFAULT_JEV_MODEL


async def _scan_chunks(
    content: str, *, task_id: str, secrets_manager: Optional[SecretsManager], importing: bool,
    usage: list[dict[str, Any]],
) -> str:
    def record_usage(response: DecisionResponse) -> None:
        model_id = response.model
        if not model_id.startswith("typesafe/"):
            model_id = "typesafe/jev-1.13" if model_id.startswith("jev-1.13") else DEFAULT_JEV_MODEL
        usage.append({
            "model_id": model_id,
            "input_tokens": response.usage.input_tokens,
            "output_tokens": response.usage.output_tokens,
        })

    parts: list[str] = []
    offset = 0
    for index, chunk in enumerate(_split_text_into_chunks(content, MAX_CHUNK_CHARS)):
        end = offset + len(chunk)
        unit = {
            "id": "message",
            "text": chunk,
            "context_before": content[max(0, offset - 300):offset],
            "context_after": content[end:end + 300],
        }
        offset = end
        chunk_task_id = f"{task_id}_chunk_{index}"
        probability = await injection_probability(
            [unit], secrets_manager=secrets_manager, task_id=chunk_task_id, record_usage=record_usage,
        )
        if probability <= SAFE_THRESHOLD:
            parts.append(chunk)
            continue
        if not importing and probability >= BLOCK_THRESHOLD:
            return ""
        spans, uncertain = await locate_injection_spans(
            [unit], secrets_manager=secrets_manager, task_id=chunk_task_id, record_usage=record_usage,
        )
        if uncertain or not spans.get("message"):
            if not importing:
                return ""
            if probability >= BLOCK_THRESHOLD:
                parts.append(PROMPT_INJECTION_PLACEHOLDER)
                continue
            raise ImportSanitizationError("Import scanner could not safely isolate an injection")
        parts.append(redact_spans(chunk, spans["message"]))
    return "".join(parts)


async def sanitize_external_content(
    content: str,
    content_type: str = "text",
    task_id: str = "sanitization",
    secrets_manager: Optional[SecretsManager] = None,
    cache_service: Optional[Any] = None,
) -> str:
    """Remove hidden Unicode and withhold external text when it cannot be scanned safely."""
    if content_type == "image":
        return ""
    if not isinstance(content, str):
        return str(content) if content else ""
    if not content.strip():
        return content
    clean, _ = sanitize_text_for_ascii_smuggling(content, log_prefix=f"[{task_id}][EXTERNAL] ")
    try:
        return await _scan_chunks(clean, task_id=task_id, secrets_manager=secrets_manager,
                                  importing=False, usage=[])
    except DecisionProviderError as exc:
        logger.warning("[%s] External content scan failed: %s", task_id, type(exc).__name__)
        return ""


async def sanitize_message_for_import(
    content: str,
    task_id: str = "import_sanitization",
    secrets_manager: Optional[SecretsManager] = None,
    cache_service: Optional[Any] = None,
    return_metadata: bool = False,
) -> Any:
    """Scan an imported message and report settled typed decision usage for billing."""
    if not isinstance(content, str):
        content = str(content) if content else ""
    if not content.strip():
        return content
    clean, _ = sanitize_text_for_ascii_smuggling(content, log_prefix=f"[{task_id}][IMPORT] ")
    calls: list[dict[str, Any]] = []
    try:
        result = await _scan_chunks(
            clean, task_id=task_id, secrets_manager=secrets_manager, importing=True, usage=calls,
        ) if clean.strip() else PROMPT_INJECTION_PLACEHOLDER
    except DecisionProviderError as exc:
        raise ImportSanitizationError("Import prompt-injection provider unavailable") from exc
    if not return_metadata:
        return result
    return {
        "content": result,
        "usage": {
            "model_id": DEFAULT_JEV_MODEL,
            "input_tokens": sum(call["input_tokens"] for call in calls),
            "output_tokens": sum(call["output_tokens"] for call in calls),
            "calls": calls,
        },
    }
