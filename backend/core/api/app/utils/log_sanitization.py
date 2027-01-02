# backend/core/api/app/utils/log_sanitization.py
# Utility functions for sanitizing sensitive data in logs.
# This ensures that even in development mode, we don't log actual message content,
# chat tags, summaries, or other sensitive user data.

from typing import Dict, Any


# Fields that sanitize_request_data_for_logging describes itself.
_DESCRIBED_FIELDS = frozenset({
    "accepted_plan_context", "custom_rule_documents", "custom_memory_documents", "memory_catalog",
    "project_focus_catalog", "project_focus_documents", "project_context_documents", "related_task_candidates",
    "agentic_context_ref", "message_history", "chat_tags", "chat_summary", "follow_up_request_suggestions",
    "recommendations", "new_chat_request_suggestions", "app_settings_memories_metadata",
})
# Text fields that hold a fixed word of our own, never words of a person.
_PLAIN_TEXT_FIELDS = frozenset({"queue_mode", "live_mock_mode", "live_mock_group", "team_workspace_type"})


def _describe_value(name: str, value: Any) -> Any:
    """Keep numbers, switches and ids; of anything else say only how large it is."""
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, str):
        if name in _PLAIN_TEXT_FIELDS or name.endswith(("_id", "_hash")):
            return value
        return {"length": len(value)}
    if isinstance(value, (list, tuple, set, dict)):
        return {"count": len(value)}
    return "[REDACTED]"


def sanitize_request_data_for_logging(request_data: Dict[str, Any]) -> Dict[str, Any]:
    """
    Sanitize request data for logging by replacing sensitive content with metadata.
    
    Instead of logging actual message content, chat tags, summaries, etc., 
    this function returns a sanitized version showing only:
    - Count of messages
    - Length per message (without content)
    - Count of tags
    - Length of summary (without content)
    
    Args:
        request_data: The original request data dictionary
        
    Returns:
        A sanitized dictionary suitable for logging
    """
    sanitized = request_data.copy()
    for field in ("accepted_plan_context", "custom_rule_documents", "custom_memory_documents", "memory_catalog", "project_focus_catalog", "project_focus_documents",
                  "project_context_documents", "related_task_candidates", "agentic_context_ref"):
        if field in sanitized:
            sanitized[field] = "[Transient context redacted]"

    
    # Sanitize message_history: replace with metadata (count and lengths)
    if "message_history" in sanitized and isinstance(sanitized["message_history"], list):
        message_metadata = []
        for msg in sanitized["message_history"]:
            if isinstance(msg, dict):
                msg_meta = {
                    "role": msg.get("role", "unknown"),
                    "category": msg.get("category"),
                    "created_at": msg.get("created_at"),
                    "content_length": len(str(msg.get("content", ""))) if msg.get("content") else 0
                }
                message_metadata.append(msg_meta)
            else:
                # Handle Pydantic models or other objects
                msg_dict = msg if isinstance(msg, dict) else (msg.dict() if hasattr(msg, "dict") else {})
                msg_meta = {
                    "role": msg_dict.get("role", "unknown"),
                    "category": msg_dict.get("category"),
                    "created_at": msg_dict.get("created_at"),
                    "content_length": len(str(msg_dict.get("content", ""))) if msg_dict.get("content") else 0
                }
                message_metadata.append(msg_meta)
        
        sanitized["message_history"] = {
            "count": len(sanitized["message_history"]),
            "messages": message_metadata
        }
    elif sanitized.get("message_history") is not None:
        sanitized["message_history"] = "[REDACTED]"

    # Sanitize chat_tags: replace with count only
    if "chat_tags" in sanitized:
        if isinstance(sanitized["chat_tags"], list):
            sanitized["chat_tags"] = {
                "count": len(sanitized["chat_tags"]),
                "tags": "[REDACTED_CONTENT]"  # Don't show actual tag content
            }
        else:
            sanitized["chat_tags"] = "[REDACTED]"
    
    # Sanitize chat_summary: replace with length only
    if "chat_summary" in sanitized:
        summary = sanitized["chat_summary"]
        if isinstance(summary, str):
            sanitized["chat_summary"] = {
                "length": len(summary),
                "content": "[REDACTED_CONTENT]"  # Don't show actual summary content
            }
        else:
            sanitized["chat_summary"] = "[REDACTED]"
    
    # Sanitize follow_up_request_suggestions: replace with count and lengths
    if "follow_up_request_suggestions" in sanitized:
        if isinstance(sanitized["follow_up_request_suggestions"], list):
            suggestions_metadata = [
                {"length": len(str(s))} for s in sanitized["follow_up_request_suggestions"]
            ]
            sanitized["follow_up_request_suggestions"] = {
                "count": len(sanitized["follow_up_request_suggestions"]),
                "suggestions": suggestions_metadata,
                "content": "[REDACTED_CONTENT]"  # Don't show actual suggestion content
            }
        else:
            sanitized["follow_up_request_suggestions"] = "[REDACTED]"
    
    # recommendations carry memory/workflow titles and summaries: keep only count and kinds
    if "recommendations" in sanitized:
        recommendations = sanitized["recommendations"]
        sanitized["recommendations"] = (
            [{"kind": item.get("kind"), "content": "[REDACTED_CONTENT]"} for item in recommendations if isinstance(item, dict)]
            if isinstance(recommendations, list) else None
        )

    # Sanitize new_chat_request_suggestions: replace with count and lengths
    if "new_chat_request_suggestions" in sanitized:
        if isinstance(sanitized["new_chat_request_suggestions"], list):
            suggestions_metadata = [
                {"length": len(str(s))} for s in sanitized["new_chat_request_suggestions"]
            ]
            sanitized["new_chat_request_suggestions"] = {
                "count": len(sanitized["new_chat_request_suggestions"]),
                "suggestions": suggestions_metadata,
                "content": "[REDACTED_CONTENT]"  # Don't show actual suggestion content
            }
        else:
            sanitized["new_chat_request_suggestions"] = "[REDACTED]"

    # Sanitize app_settings_memories_metadata: keep count only
    if "app_settings_memories_metadata" in sanitized:
        metadata_keys = sanitized["app_settings_memories_metadata"]
        if isinstance(metadata_keys, list):
            sanitized["app_settings_memories_metadata"] = {
                "count": len(metadata_keys),
                "keys": "[REDACTED_CONTENT]",
            }
        else:
            sanitized["app_settings_memories_metadata"] = "[REDACTED]"

    # Every other field, also one added later, is described and never printed as it is.
    return {
        name: value if name in _DESCRIBED_FIELDS else _describe_value(name, value)
        for name, value in sanitized.items()
    }


def sanitize_response_snippet_for_logging(response: str, max_length: int = 100) -> str:
    """
    Sanitize a response snippet for logging by showing only length and a placeholder.
    
    Args:
        response: The original response string
        max_length: Maximum length to show in the snippet (not used, kept for compatibility)
        
    Returns:
        A sanitized string showing only metadata
    """
    return f"[Response length: {len(response)} chars, content: REDACTED]"


def sanitize_preprocessing_result_for_logging(result: Dict[str, Any]) -> Dict[str, Any]:
    """
    Sanitize preprocessing result for logging.
    
    Args:
        result: The preprocessing result dictionary
        
    Returns:
        A sanitized dictionary suitable for logging
    """
    sanitized = result.copy()
    
    # Sanitize chat_summary if present
    if "chat_summary" in sanitized:
        summary = sanitized["chat_summary"]
        if isinstance(summary, str):
            sanitized["chat_summary"] = {"length": len(summary), "content": "[REDACTED_CONTENT]"}
        else:
            sanitized["chat_summary"] = "[REDACTED]"
    
    # Sanitize chat_tags if present
    if "chat_tags" in sanitized:
        if isinstance(sanitized["chat_tags"], list):
            sanitized["chat_tags"] = {"count": len(sanitized["chat_tags"]), "content": "[REDACTED_CONTENT]"}
        else:
            sanitized["chat_tags"] = "[REDACTED]"
    
    return sanitized
