# backend/core/api/app/services/directus/usage.py
#
# This module contains the DirectusService methods for interacting with the
# 'usage' collection in Directus.

import logging
import asyncio
import json
import re
from typing import Dict, Any, Optional, List
from datetime import datetime, timedelta

from backend.core.api.app.utils.encryption import EncryptionService
from backend.core.api.app.services.llm_usage_receipt import validate_public_llm_usage_receipt

logger = logging.getLogger(__name__)

MONTHLY_SUMMARY_IDENTIFIER_KEYS = {
    "chat": "chat_id",
    "app": "app_id",
    "api_key": "api_key_hash",
}
DUPLICATE_WRITE_MARKERS = (
    "duplicate key",
    "unique constraint",
    "violates unique",
    "already exists",
)


def _summary_int(value: Any) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def _summary_order_value(value: Any) -> tuple[int, str]:
    if isinstance(value, (int, float)):
        return int(value), str(value)
    if isinstance(value, str):
        try:
            return int(value), value
        except ValueError:
            return 0, value
    return 0, ""


def _summary_identifier(value: Any) -> Optional[str]:
    if not isinstance(value, str):
        return None
    stripped = value.strip()
    return stripped or None


def aggregate_usage_rows_by_root(rows: List[Dict[str, Any]]) -> Dict[str, Dict[str, Any]]:
    """Group attributable usage by root while retaining immutable raw row identity."""
    grouped: Dict[str, Dict[str, Any]] = {}
    for row in rows:
        root_chat_id = _summary_identifier(row.get("root_chat_id"))
        key = root_chat_id or "unmatched_legacy"
        entry = dict(row)
        if root_chat_id:
            entry["root_chat_id"] = root_chat_id
            entry["actual_chat_id"] = (
                _summary_identifier(row.get("actual_chat_id"))
                or _summary_identifier(row.get("chat_id"))
            )
        bucket = grouped.setdefault(key, {
            "root_chat_id": root_chat_id,
            "total_credits": 0,
            "entries": [],
        })
        bucket["total_credits"] += _summary_int(row.get("credits"))
        bucket["entries"].append(entry)
    return grouped


def _coalesce_summary_rows(
    rows: Optional[List[Dict[str, Any]]],
    *,
    user_id_hash: str,
    identifier_key: str,
    period_key: str,
) -> List[Dict[str, Any]]:
    grouped: Dict[tuple[str, str], Dict[str, Any]] = {}

    for row in rows or []:
        if row.get("user_id_hash") != user_id_hash:
            continue
        identifier = _summary_identifier(row.get(identifier_key))
        period = _summary_identifier(row.get(period_key))
        if not identifier or not period:
            continue

        key = (identifier, period)
        credits = _summary_int(row.get("total_credits"))
        entry_count = _summary_int(row.get("entry_count"))
        if key not in grouped:
            merged = dict(row)
            merged[identifier_key] = identifier
            merged[period_key] = period
            merged["total_credits"] = credits
            merged["entry_count"] = entry_count
            grouped[key] = merged
            continue

        existing = grouped[key]
        total_credits = _summary_int(existing.get("total_credits")) + credits
        total_count = _summary_int(existing.get("entry_count")) + entry_count
        is_archived = bool(existing.get("is_archived")) or bool(row.get("is_archived"))
        archive_s3_key = existing.get("archive_s3_key") or row.get("archive_s3_key")

        if _summary_order_value(row.get("updated_at")) >= _summary_order_value(existing.get("updated_at")):
            existing.update(row)
            existing[identifier_key] = identifier
            existing[period_key] = period

        existing["total_credits"] = total_credits
        existing["entry_count"] = total_count
        if "is_archived" in existing or "is_archived" in row:
            existing["is_archived"] = is_archived
        if archive_s3_key:
            existing["archive_s3_key"] = archive_s3_key

    return sorted(
        grouped.values(),
        key=lambda item: (str(item.get(period_key) or ""), _summary_order_value(item.get("updated_at"))),
        reverse=True,
    )


def _coalesce_daily_overview_days(days: Any) -> List[Dict[str, Any]]:
    if not isinstance(days, list):
        return []

    coalesced_days: List[Dict[str, Any]] = []
    for day in days:
        if not isinstance(day, dict):
            continue
        date = day.get("date")
        if not isinstance(date, str) or not date.strip():
            continue

        items_by_key: Dict[tuple[str, str], Dict[str, Any]] = {}
        for item in day.get("items") or []:
            if not isinstance(item, dict):
                continue
            item_type = item.get("type")
            identifier_key = "chat_id" if item_type == "chat" else "api_key_hash" if item_type == "api_key" else None
            if not identifier_key:
                continue
            identifier = _summary_identifier(item.get(identifier_key))
            if not identifier:
                continue

            key = (item_type, identifier)
            credits = _summary_int(item.get("total_credits"))
            entry_count = _summary_int(item.get("entry_count"))
            if key not in items_by_key:
                merged = dict(item)
                merged[identifier_key] = identifier
                merged["total_credits"] = credits
                merged["entry_count"] = entry_count
                items_by_key[key] = merged
                continue

            existing = items_by_key[key]
            total_credits = _summary_int(existing.get("total_credits")) + credits
            total_count = _summary_int(existing.get("entry_count")) + entry_count
            if _summary_order_value(item.get("updated_at")) >= _summary_order_value(existing.get("updated_at")):
                existing.update(item)
                existing[identifier_key] = identifier
            existing["total_credits"] = total_credits
            existing["entry_count"] = total_count

        items = sorted(
            items_by_key.values(),
            key=lambda item: _summary_order_value(item.get("updated_at")),
            reverse=True,
        )
        coalesced_day = dict(day)
        coalesced_day["items"] = items
        coalesced_day["total_credits"] = sum(_summary_int(item.get("total_credits")) for item in items)
        coalesced_days.append(coalesced_day)

    return sorted(coalesced_days, key=lambda day: day["date"], reverse=True)


def _looks_like_duplicate_write(result: Any) -> bool:
    try:
        message = json.dumps(result, default=str).lower()
    except TypeError:
        message = str(result).lower()
    return any(marker in message for marker in DUPLICATE_WRITE_MARKERS)


def _api_device_summary_identifier(device_hash: str) -> str:
    if device_hash.startswith("apple-"):
        return device_hash
    return f"cli:{device_hash}"

class UsageMethods:
    def __init__(self, sdk, encryption_service: EncryptionService):
        self.sdk = sdk
        self.encryption_service = encryption_service
        self.collection = "usage"

    async def _invalidate_monthly_summary_cache(self, user_id_hash: str, summary_type: Optional[str], log_prefix: str) -> None:
        if not summary_type:
            return
        for months in [1, 2, 3]:
            cache_key = f"usage_summaries:{user_id_hash}:{summary_type}:{months}"
            await self.sdk.cache.delete(cache_key)
            logger.debug(f"{log_prefix} Invalidated cache: {cache_key}")

    async def _increment_existing_summary(
        self,
        collection: str,
        params: Dict[str, Any],
        credits_charged: int,
        log_prefix: str,
    ) -> bool:
        existing_summaries = await self.sdk.get_items(collection, params=params, no_cache=True)
        if not existing_summaries:
            return False

        summary = existing_summaries[0]
        summary_id = summary.get("id")
        if not summary_id:
            return False

        update_data = {
            "total_credits": _summary_int(summary.get("total_credits")) + credits_charged,
            "entry_count": _summary_int(summary.get("entry_count")) + 1,
            "updated_at": int(datetime.now().timestamp())
        }

        await self.sdk.update_item(collection, summary_id, update_data)
        logger.debug(f"{log_prefix} Updated {collection} summary {summary_id} (+{credits_charged} credits, +1 entry)")
        return True

    async def create_usage_entry(
        self,
        user_id_hash: str,
        app_id: str,
        skill_id: str,
        usage_type: str,
        timestamp: int,
        credits_charged: int,
        user_vault_key_id: str,
        model_used: Optional[str] = None,
        chat_id: Optional[str] = None,
        root_chat_id: Optional[str] = None,
        actual_chat_id: Optional[str] = None,
        root_turn_id: Optional[str] = None,
        orchestration_id: Optional[str] = None,
        depth: Optional[int] = None,
        charge_id: Optional[str] = None,
        operation_id: Optional[str] = None,
        message_id: Optional[str] = None,
        source: str = "chat",  # "chat", "api_key", "direct", "benchmark", or Workflow sources
        cost_system_prompt_credits: Optional[int] = None,
        cost_history_credits: Optional[int] = None,
        cost_response_credits: Optional[int] = None,
        actual_input_tokens: Optional[int] = None,
        actual_output_tokens: Optional[int] = None,
        user_input_tokens: Optional[int] = None,
        system_prompt_tokens: Optional[int] = None,
        api_key_hash: Optional[str] = None,  # SHA-256 hash of API key for tracking
        device_hash: Optional[str] = None,  # SHA-256 hash of device for tracking
        server_provider: Optional[str] = None,  # Server provider display name (e.g., "AWS Bedrock")
        server_region: Optional[str] = None,  # Server region (e.g., "EU", "US")
        code_run_filenames: Optional[List[str]] = None,  # Code Run file paths included in the sandbox request
        code_run_duration_seconds: Optional[float] = None,  # Total Code Run billable execution time
        duration_second: Optional[float] = None,  # Generic billable duration in seconds for non-Code-Run skills
        tool_inference_iterations: Optional[int] = None,  # Extra LLM calls from tool use (cleartext int)
        llm_usage_breakdown: Optional[Dict[str, Any]] = None,
        build_only: bool = False,
    ) -> Any:
        """
        Creates a new usage entry in Directus.
        Stores app_id, skill_id, chat_id, message_id in cleartext for performance and client-side matching.
        Only encrypts sensitive fields (credits, tokens, model).
        
        Args:
            user_id_hash: Hashed user ID for privacy
            app_id: ID of the app that was used (required, must not be empty, stored in cleartext)
            skill_id: ID of the skill that was executed (required, must not be empty, stored in cleartext)
            usage_type: Type of usage (e.g., "skill_execution", "api_call")
            timestamp: Unix timestamp in seconds
            credits_charged: Number of credits charged
            user_vault_key_id: ID of the user's vault key for encryption
            model_used: Optional model identifier (encrypted)
            chat_id: Optional chat ID (stored in cleartext for client-side matching, should be provided for chat-based usage)
            message_id: Optional message ID (stored in cleartext for client-side matching, should be provided for chat-based usage)
            source: Source of usage - "chat" (default), "api_key", "direct", "benchmark", "workflow", or "workflow_test"
            cost_system_prompt_credits: Optional system prompt credit cost
            cost_history_credits: Optional history credit cost
            cost_response_credits: Optional response credit cost
            actual_input_tokens: Optional TOTAL input token count (only saved for AI Ask skill)
            actual_output_tokens: Optional output token count (only saved for AI Ask skill)
            user_input_tokens: Optional user query input token count (only saved for AI Ask skill)
            system_prompt_tokens: Optional system prompt + history token count (only saved for AI Ask skill)
            api_key_hash: Optional SHA-256 hash of the API key that created this usage entry (for API key-based usage)
            device_hash: Optional SHA-256 hash of the device that created this usage entry (for API key-based usage)
            server_provider: Optional server provider display name (e.g., "AWS Bedrock", "Anthropic API"). Only for AI Ask skill.
            server_region: Optional server region (e.g., "EU", "US", "APAC"). Only for AI Ask skill.
            code_run_filenames: File paths included in a Code Run sandbox request. Only for Code Run.
            code_run_duration_seconds: Total Code Run billable execution duration in seconds. Only for Code Run.
            duration_second: Generic billable duration in seconds for skills such as Code image-to-HTML.
            tool_inference_iterations: Number of extra LLM calls triggered by tool use in this turn
                (0 or None = no tool calls). Stored as a cleartext integer for client-side display.
                Only populated for AI Ask skill.
        """
        log_prefix = f"DirectusService ({self.collection}):"
        logger.info(f"{log_prefix} Creating new usage entry for user '{user_id_hash}' (app_id='{app_id}', skill_id='{skill_id}').")

        try:
            # Validate required fields - app_id and skill_id must be non-empty
            if not app_id or not isinstance(app_id, str) or not app_id.strip():
                logger.error(f"{log_prefix} Invalid app_id provided: '{app_id}'. Cannot create usage entry.")
                return None
            
            if not skill_id or not isinstance(skill_id, str) or not skill_id.strip():
                logger.error(f"{log_prefix} Invalid skill_id provided: '{skill_id}'. Cannot create usage entry.")
                return None
            
            # Normalize app_id and skill_id by stripping whitespace
            app_id = app_id.strip()
            skill_id = skill_id.strip()
            
            # Normalize source (default to "chat" if invalid)
            if source not in ["chat", "api_key", "direct", "benchmark", "workflow", "workflow_test"]:
                logger.warning(f"{log_prefix} Invalid source '{source}', defaulting to 'chat'")
                source = "chat"
            
            # Normalize chat_id and message_id (strip if provided)
            normalized_chat_id = chat_id.strip() if chat_id and isinstance(chat_id, str) and chat_id.strip() else None
            normalized_message_id = message_id.strip() if message_id and isinstance(message_id, str) and message_id.strip() else None
            normalized_root_chat_id = root_chat_id.strip() if root_chat_id and isinstance(root_chat_id, str) and root_chat_id.strip() else None
            summary_chat_id = normalized_root_chat_id or normalized_chat_id
            
            # Validate: If source is "chat", chat_id should be provided
            if source == "chat" and not normalized_chat_id:
                logger.warning(f"{log_prefix} Source is 'chat' but chat_id is missing. Entry will be created without chat_id.")
            
            # Encryption key is the user vault key for usage entries
            encryption_key_id = user_vault_key_id

            # Encrypt model_used if provided (sensitive field)
            encrypted_model_used = None
            if model_used:
                encrypted_model_used_tuple = await self.encryption_service.encrypt_with_user_key(
                    key_id=encryption_key_id, plaintext=model_used
                )
                encrypted_model_used = encrypted_model_used_tuple[0] if encrypted_model_used_tuple else None

            # Save token fields for skills whose billing directly depends on provider token usage.
            should_save_tokens = (app_id, skill_id) in {
                ("ai", "ask"), ("code", "image_to_html"), ("workflows", "create-or-modify"),
                # Memory suggestion drafts are token-billed post-processor calls.
                ("ai", "memory_update_preview"), ("ai", "memory_create_draft"),
            }
            
            if actual_input_tokens is not None or actual_output_tokens is not None:
                if not should_save_tokens:
                    logger.warning(
                        f"{log_prefix} Tokens provided for non-AI-Ask skill (app_id='{app_id}', skill_id='{skill_id}'). "
                        f"Tokens will not be saved. Only token-billed skills should have tokens."
                    )
                    actual_input_tokens = None
                    actual_output_tokens = None

            # Encrypt credit and token fields (only tokens if AI Ask skill)
            encrypted_credits_costs_total_tuple = await self.encryption_service.encrypt_with_user_key(
                key_id=encryption_key_id, plaintext=str(credits_charged)
            )
            encrypted_llm_usage_breakdown = None
            if llm_usage_breakdown is not None:
                validate_public_llm_usage_receipt(llm_usage_breakdown)
                encrypted_receipt = await self.encryption_service.encrypt_with_user_key(
                    key_id=encryption_key_id,
                    plaintext=json.dumps(llm_usage_breakdown, separators=(",", ":"), sort_keys=True),
                )
                encrypted_llm_usage_breakdown = encrypted_receipt[0] if encrypted_receipt else None
                if not encrypted_llm_usage_breakdown:
                    raise ValueError("Failed to encrypt LLM usage breakdown")
            
            # Encrypt detailed credit costs if provided
            encrypted_credits_costs_system_prompt = None
            if cost_system_prompt_credits is not None:
                res = await self.encryption_service.encrypt_with_user_key(
                    key_id=encryption_key_id, plaintext=str(cost_system_prompt_credits)
                )
                encrypted_credits_costs_system_prompt = res[0] if res else None

            encrypted_credits_costs_history = None
            if cost_history_credits is not None:
                res = await self.encryption_service.encrypt_with_user_key(
                    key_id=encryption_key_id, plaintext=str(cost_history_credits)
                )
                encrypted_credits_costs_history = res[0] if res else None

            encrypted_credits_costs_response = None
            if cost_response_credits is not None:
                res = await self.encryption_service.encrypt_with_user_key(
                    key_id=encryption_key_id, plaintext=str(cost_response_credits)
                )
                encrypted_credits_costs_response = res[0] if res else None

            encrypted_input_tokens = None
            encrypted_output_tokens = None
            encrypted_user_input_tokens = None
            encrypted_system_prompt_tokens = None

            # Encrypt server provider and region for ALL skills (not gated to AI Ask)
            # This allows non-AI skills (web search, images, maps, etc.) to also display
            # provider and region info in the usage detail view.
            encrypted_server_provider = None
            encrypted_server_region = None
            if server_provider:
                res = await self.encryption_service.encrypt_with_user_key(
                    key_id=encryption_key_id, plaintext=server_provider
                )
                encrypted_server_provider = res[0] if res else None
            
            if server_region:
                res = await self.encryption_service.encrypt_with_user_key(
                    key_id=encryption_key_id, plaintext=server_region
                )
                encrypted_server_region = res[0] if res else None

            encrypted_code_run_filenames = None
            if code_run_filenames:
                cleaned_filenames = [name for name in code_run_filenames if isinstance(name, str) and name.strip()]
                if cleaned_filenames:
                    res = await self.encryption_service.encrypt_with_user_key(
                        key_id=encryption_key_id,
                        plaintext=json.dumps(cleaned_filenames, separators=(",", ":")),
                    )
                    encrypted_code_run_filenames = res[0] if res else None

            encrypted_code_run_duration_seconds = None
            billable_duration_second = code_run_duration_seconds if code_run_duration_seconds is not None else duration_second
            if billable_duration_second is not None:
                res = await self.encryption_service.encrypt_with_user_key(
                    key_id=encryption_key_id, plaintext=str(round(float(billable_duration_second), 3))
                )
                encrypted_code_run_duration_seconds = res[0] if res else None

            if should_save_tokens:
                if actual_input_tokens is not None:
                    encrypted_input_tokens_tuple = await self.encryption_service.encrypt_with_user_key(
                        key_id=encryption_key_id, plaintext=str(actual_input_tokens)
                    )
                    encrypted_input_tokens = encrypted_input_tokens_tuple[0] if encrypted_input_tokens_tuple else None
                
                if actual_output_tokens is not None:
                    encrypted_output_tokens_tuple = await self.encryption_service.encrypt_with_user_key(
                        key_id=encryption_key_id, plaintext=str(actual_output_tokens)
                    )
                    encrypted_output_tokens = encrypted_output_tokens_tuple[0] if encrypted_output_tokens_tuple else None

                if user_input_tokens is not None:
                    res = await self.encryption_service.encrypt_with_user_key(
                        key_id=encryption_key_id, plaintext=str(user_input_tokens)
                    )
                    encrypted_user_input_tokens = res[0] if res else None

                if system_prompt_tokens is not None:
                    res = await self.encryption_service.encrypt_with_user_key(
                        key_id=encryption_key_id, plaintext=str(system_prompt_tokens)
                    )
                    encrypted_system_prompt_tokens = res[0] if res else None

            encrypted_credits_costs_total = encrypted_credits_costs_total_tuple[0] if encrypted_credits_costs_total_tuple else None

            if not encrypted_credits_costs_total:
                logger.error(f"{log_prefix} Failed to encrypt total credits. Aborting usage entry creation.")
                return None

            # Build payload with cleartext app_id, skill_id, chat_id, message_id for performance and client-side matching
            payload = {
                "user_id_hash": user_id_hash,
                "app_id": app_id,  # Cleartext - not personally identifiable
                "skill_id": skill_id,  # Cleartext - not personally identifiable
                "type": usage_type,
                "source": source,
                "created_at": timestamp,
                "updated_at": timestamp,
                "encrypted_credits_costs_total": encrypted_credits_costs_total,
            }
            
            # Add optional cleartext fields (for client-side matching with IndexedDB)
            if normalized_chat_id:
                payload["chat_id"] = normalized_chat_id
            if normalized_root_chat_id:
                payload["root_chat_id"] = normalized_root_chat_id
            if actual_chat_id or normalized_chat_id:
                payload["actual_chat_id"] = actual_chat_id or normalized_chat_id
            if root_turn_id:
                payload["root_turn_id"] = root_turn_id
            if orchestration_id:
                payload["orchestration_id"] = orchestration_id
            if depth is not None:
                payload["depth"] = depth
            if charge_id:
                payload["charge_id"] = charge_id
            if operation_id:
                payload["operation_id"] = operation_id
            if normalized_message_id:
                payload["message_id"] = normalized_message_id
            
            # Add optional API key and device tracking fields (for API key-based usage)
            if api_key_hash:
                payload["api_key_hash"] = api_key_hash
            if device_hash:
                payload["device_hash"] = device_hash
            
            # Add optional encrypted fields
            if encrypted_model_used:
                payload["encrypted_model_used"] = encrypted_model_used
            if encrypted_llm_usage_breakdown:
                payload["encrypted_llm_usage_breakdown"] = encrypted_llm_usage_breakdown
            if encrypted_input_tokens:
                payload["encrypted_input_tokens"] = encrypted_input_tokens
            if encrypted_output_tokens:
                payload["encrypted_output_tokens"] = encrypted_output_tokens
            if encrypted_user_input_tokens:
                payload["encrypted_user_input_tokens"] = encrypted_user_input_tokens
            if encrypted_system_prompt_tokens:
                payload["encrypted_system_prompt_tokens"] = encrypted_system_prompt_tokens
            
            if encrypted_credits_costs_system_prompt:
                payload["encrypted_credits_costs_system_prompt"] = encrypted_credits_costs_system_prompt
            if encrypted_credits_costs_history:
                payload["encrypted_credits_costs_history"] = encrypted_credits_costs_history
            if encrypted_credits_costs_response:
                payload["encrypted_credits_costs_response"] = encrypted_credits_costs_response
            if encrypted_server_provider:
                payload["encrypted_server_provider"] = encrypted_server_provider
            if encrypted_server_region:
                payload["encrypted_server_region"] = encrypted_server_region
            if encrypted_code_run_filenames:
                payload["encrypted_code_run_filenames"] = encrypted_code_run_filenames
            if encrypted_code_run_duration_seconds:
                payload["encrypted_code_run_duration_seconds"] = encrypted_code_run_duration_seconds

            # Store tool_inference_iterations as a cleartext integer when present.
            # This lets the client display "X app skill iterations" in the usage detail view
            # without needing to decrypt anything.  Only present for AI Ask skill.
            if should_save_tokens and tool_inference_iterations is not None and isinstance(tool_inference_iterations, int):
                payload["tool_inference_iterations"] = tool_inference_iterations

            if build_only:
                return payload

            success, response_data = await self.sdk.create_item(self.collection, payload)
            
            if success and response_data and response_data.get("id"):
                entry_id = response_data["id"]
                logger.info(f"{log_prefix} Successfully created usage entry with ID: {entry_id}")
                
                # Update monthly summaries incrementally (fire-and-forget, non-blocking)
                # This ensures summaries are always up-to-date for fast queries
                try:
                    await self._update_monthly_summaries(
                        user_id_hash=user_id_hash,
                        timestamp=timestamp,
                        credits_charged=credits_charged,
                        chat_id=summary_chat_id,
                        app_id=app_id,
                        api_key_hash=api_key_hash,
                        device_hash=device_hash
                    )
                except Exception as e_summary:
                    # Log error but don't fail usage entry creation
                    logger.error(f"{log_prefix} Error updating monthly summaries: {e_summary}", exc_info=True)
                
                # Update daily summaries incrementally (fire-and-forget, non-blocking)
                # Daily summaries power the Overview tab in usage settings
                try:
                    await self._update_daily_summaries(
                        user_id_hash=user_id_hash,
                        timestamp=timestamp,
                        credits_charged=credits_charged,
                        chat_id=summary_chat_id,
                        app_id=app_id,
                        api_key_hash=api_key_hash,
                        device_hash=device_hash
                    )
                except Exception as e_daily:
                    # Log error but don't fail usage entry creation
                    logger.error(f"{log_prefix} Error updating daily summaries: {e_daily}", exc_info=True)

                # Mark private overview rollups stale after the authoritative raw row exists.
                # Rebuild happens on-demand or through reconciliation so billing writes stay reliable.
                try:
                    from backend.core.api.app.services.usage_overview_service import UsageOverviewService

                    overview_service = UsageOverviewService(self.sdk, self.encryption_service)
                    await overview_service.mark_entry_periods_stale(
                        user_id_hash=user_id_hash,
                        timestamp=timestamp,
                    )
                except Exception as e_overview:
                    logger.error(f"{log_prefix} Error marking usage overview rollups stale: {e_overview}", exc_info=True)
                
                return entry_id
            else:
                logger.error(f"{log_prefix} Failed to create usage entry. Response: {response_data}")
                return None

        except Exception as e:
            logger.error(f"{log_prefix} Error creating usage entry: {e}", exc_info=True)
            return None

    async def update_summaries_for_committed_entry(
        self,
        *,
        user_id_hash: str,
        timestamp: int,
        credits_charged: int,
        chat_id: Optional[str],
        app_id: str,
        api_key_hash: Optional[str],
        device_hash: Optional[str],
    ) -> None:
        """Update projections after a raw usage row commits with its balance transaction."""
        try:
            await self._update_monthly_summaries(
                user_id_hash=user_id_hash,
                timestamp=timestamp,
                credits_charged=credits_charged,
                chat_id=chat_id,
                app_id=app_id,
                api_key_hash=api_key_hash,
                device_hash=device_hash,
            )
        except Exception as exc:
            logger.error("Error updating monthly summaries after committed usage: %s", exc, exc_info=True)
        try:
            await self._update_daily_summaries(
                user_id_hash=user_id_hash,
                timestamp=timestamp,
                credits_charged=credits_charged,
                chat_id=chat_id,
                app_id=app_id,
                api_key_hash=api_key_hash,
                device_hash=device_hash,
            )
        except Exception as exc:
            logger.error("Error updating daily summaries after committed usage: %s", exc, exc_info=True)

    async def _update_monthly_summaries(
        self,
        user_id_hash: str,
        timestamp: int,
        credits_charged: int,
        chat_id: Optional[str],
        app_id: str,
        api_key_hash: Optional[str],
        device_hash: Optional[str] = None
    ):
        """
        Update monthly summaries incrementally when a usage entry is created.
        This method updates or creates summary records for chats, apps, and API keys.
        
        Args:
            user_id_hash: Hashed user identifier
            timestamp: Unix timestamp in seconds
            credits_charged: Number of credits charged
            chat_id: Optional chat ID (for chat summaries)
            app_id: App identifier (for app summaries)
            api_key_hash: Optional API key hash (for API key summaries)
            device_hash: Optional device hash (for CLI usage tracking)
        """
        log_prefix = "DirectusService (usage summaries):"
        
        try:
            # Convert timestamp to year_month format (YYYY-MM)
            dt = datetime.fromtimestamp(timestamp)
            year_month = dt.strftime("%Y-%m")
            
            # Update chat summary if chat_id is provided and it's not an API request
            # API requests with chat_id should only show up under API usage, not chat usage
            if chat_id and not api_key_hash:
                await self._update_summary(
                    collection="usage_monthly_chat_summaries",
                    user_id_hash=user_id_hash,
                    identifier_key="chat_id",
                    identifier_value=chat_id,
                    year_month=year_month,
                    credits_charged=credits_charged,
                    log_prefix=log_prefix,
                    summary_type="chat"
                )
            
            # Update app summary (always, since app_id is required)
            await self._update_summary(
                collection="usage_monthly_app_summaries",
                user_id_hash=user_id_hash,
                identifier_key="app_id",
                identifier_value=app_id,
                year_month=year_month,
                credits_charged=credits_charged,
                log_prefix=log_prefix,
                summary_type="app"
            )
            
            # Update API key summary if api_key_hash is provided
            if api_key_hash:
                await self._update_summary(
                    collection="usage_monthly_api_key_summaries",
                    user_id_hash=user_id_hash,
                    identifier_key="api_key_hash",
                    identifier_value=api_key_hash,
                    year_month=year_month,
                    credits_charged=credits_charged,
                    log_prefix=log_prefix,
                    summary_type="api_key"
                )

            # Session-auth device tracking: when neither API key nor chat is present
            # but a device_hash exists (CLI or native Apple app-skill calls), create
            # a synthetic API/devices summary identifier.
            if device_hash and not api_key_hash and not chat_id:
                await self._update_summary(
                    collection="usage_monthly_api_key_summaries",
                    user_id_hash=user_id_hash,
                    identifier_key="api_key_hash",
                    identifier_value=_api_device_summary_identifier(device_hash),
                    year_month=year_month,
                    credits_charged=credits_charged,
                    log_prefix=log_prefix,
                    summary_type="api_key"
                )
            
        except Exception as e:
            logger.error(f"{log_prefix} Error updating monthly summaries: {e}", exc_info=True)
            # Don't raise - this is a non-critical operation
    
    async def _update_summary(
        self,
        collection: str,
        user_id_hash: str,
        identifier_key: str,
        identifier_value: str,
        year_month: str,
        credits_charged: int,
        log_prefix: str,
        summary_type: Optional[str] = None  # Optional summary type for cache invalidation
    ):
        """
        Update or create a monthly summary record.
        
        Args:
            collection: Name of the summary collection
            user_id_hash: Hashed user identifier
            identifier_key: Key name for the identifier (e.g., "chat_id", "app_id", "api_key_hash")
            identifier_value: Value of the identifier
            year_month: Month identifier in format "YYYY-MM"
            credits_charged: Number of credits to add
            log_prefix: Logging prefix
        """
        try:
            params = {
                "filter": {
                    "user_id_hash": {"_eq": user_id_hash},
                    identifier_key: {"_eq": identifier_value},
                    "year_month": {"_eq": year_month}
                },
                "fields": "id,total_credits,entry_count",
                "limit": 1
            }

            if await self._increment_existing_summary(collection, params, credits_charged, log_prefix):
                await self._invalidate_monthly_summary_cache(user_id_hash, summary_type, log_prefix)
                return

            current_timestamp = int(datetime.now().timestamp())
            create_data = {
                "user_id_hash": user_id_hash,
                identifier_key: identifier_value,
                "year_month": year_month,
                "total_credits": credits_charged,
                "entry_count": 1,
                "is_archived": False,
                "archive_s3_key": None,
                "created_at": current_timestamp,
                "updated_at": current_timestamp
            }

            try:
                success, result = await self.sdk.create_item(collection, create_data)
            except Exception as create_error:
                if _looks_like_duplicate_write(create_error) and await self._increment_existing_summary(collection, params, credits_charged, log_prefix):
                    await self._invalidate_monthly_summary_cache(user_id_hash, summary_type, log_prefix)
                    return
                raise
            if success and result:
                logger.debug(f"{log_prefix} Created new {collection} summary for {identifier_key}={identifier_value}, month={year_month}")
                await self._invalidate_monthly_summary_cache(user_id_hash, summary_type, log_prefix)
                return

            if _looks_like_duplicate_write(result) and await self._increment_existing_summary(collection, params, credits_charged, log_prefix):
                await self._invalidate_monthly_summary_cache(user_id_hash, summary_type, log_prefix)
                return

            logger.warning(f"{log_prefix} Failed to create {collection} summary: {result}")

        except Exception as e:
            logger.error(f"{log_prefix} Error updating {collection} summary: {e}", exc_info=True)
            # Don't raise - this is a non-critical operation

    async def _update_daily_summaries(
        self,
        user_id_hash: str,
        timestamp: int,
        credits_charged: int,
        chat_id: Optional[str],
        app_id: str,
        api_key_hash: Optional[str],
        device_hash: Optional[str] = None
    ):
        """
        Update daily summaries incrementally when a usage entry is created.
        Mirrors the monthly summary pattern but groups by date (YYYY-MM-DD).
        Daily summaries power the Overview tab in the usage settings page.
        
        Args:
            user_id_hash: Hashed user identifier
            timestamp: Unix timestamp in seconds
            credits_charged: Number of credits charged
            chat_id: Optional chat ID (for chat summaries)
            app_id: App identifier (for app summaries)
            api_key_hash: Optional API key hash (for API key summaries)
            device_hash: Optional device hash (for CLI usage tracking)
        """
        log_prefix = "DirectusService (daily summaries):"
        
        try:
            # Convert timestamp to date format (YYYY-MM-DD)
            dt = datetime.fromtimestamp(timestamp)
            date_str = dt.strftime("%Y-%m-%d")
            
            # Update chat daily summary if chat_id is provided and it's not an API request
            if chat_id and not api_key_hash:
                await self._update_daily_summary(
                    collection="usage_daily_chat_summaries",
                    user_id_hash=user_id_hash,
                    identifier_key="chat_id",
                    identifier_value=chat_id,
                    date_str=date_str,
                    credits_charged=credits_charged,
                    log_prefix=log_prefix
                )
            
            # Update app daily summary (always, since app_id is required)
            await self._update_daily_summary(
                collection="usage_daily_app_summaries",
                user_id_hash=user_id_hash,
                identifier_key="app_id",
                identifier_value=app_id,
                date_str=date_str,
                credits_charged=credits_charged,
                log_prefix=log_prefix
            )
            
            # Update API key daily summary if api_key_hash is provided
            if api_key_hash:
                await self._update_daily_summary(
                    collection="usage_daily_api_key_summaries",
                    user_id_hash=user_id_hash,
                    identifier_key="api_key_hash",
                    identifier_value=api_key_hash,
                    date_str=date_str,
                    credits_charged=credits_charged,
                    log_prefix=log_prefix
                )

            # Update device daily summary for session-auth direct calls (no api_key, no chat).
            # Uses a synthetic identifier so CLI/Apple usage appears in the API/devices tab.
            if device_hash and not api_key_hash and not chat_id:
                await self._update_daily_summary(
                    collection="usage_daily_api_key_summaries",
                    user_id_hash=user_id_hash,
                    identifier_key="api_key_hash",
                    identifier_value=_api_device_summary_identifier(device_hash),
                    date_str=date_str,
                    credits_charged=credits_charged,
                    log_prefix=log_prefix
                )
            
            # Invalidate daily overview cache
            # Clear common day ranges so the overview tab refreshes
            for days in [7, 14, 30]:
                cache_key = f"usage_daily_overview:{user_id_hash}:{days}"
                await self.sdk.cache.delete(cache_key)
                
        except Exception as e:
            logger.error(f"{log_prefix} Error updating daily summaries: {e}", exc_info=True)
            # Don't raise - this is a non-critical operation
    
    async def _update_daily_summary(
        self,
        collection: str,
        user_id_hash: str,
        identifier_key: str,
        identifier_value: str,
        date_str: str,
        credits_charged: int,
        log_prefix: str
    ):
        """
        Update or create a daily summary record.
        Similar to _update_summary but uses 'date' (YYYY-MM-DD) instead of 'year_month'.
        Daily tables don't have is_archived/archive_s3_key fields.
        
        Args:
            collection: Name of the daily summary collection
            user_id_hash: Hashed user identifier
            identifier_key: Key name for the identifier (e.g., "chat_id", "app_id", "api_key_hash")
            identifier_value: Value of the identifier
            date_str: Date in format "YYYY-MM-DD"
            credits_charged: Number of credits to add
            log_prefix: Logging prefix
        """
        try:
            params = {
                "filter": {
                    "user_id_hash": {"_eq": user_id_hash},
                    identifier_key: {"_eq": identifier_value},
                    "date": {"_eq": date_str}
                },
                "fields": "id,total_credits,entry_count",
                "limit": 1
            }

            if await self._increment_existing_summary(collection, params, credits_charged, log_prefix):
                return

            current_timestamp = int(datetime.now().timestamp())
            create_data = {
                "user_id_hash": user_id_hash,
                identifier_key: identifier_value,
                "date": date_str,
                "total_credits": credits_charged,
                "entry_count": 1,
                "created_at": current_timestamp,
                "updated_at": current_timestamp
            }

            try:
                success, result = await self.sdk.create_item(collection, create_data)
            except Exception as create_error:
                if _looks_like_duplicate_write(create_error) and await self._increment_existing_summary(collection, params, credits_charged, log_prefix):
                    return
                raise
            if success and result:
                logger.debug(f"{log_prefix} Created new {collection} for {identifier_key}={identifier_value}, date={date_str}")
                return

            if _looks_like_duplicate_write(result) and await self._increment_existing_summary(collection, params, credits_charged, log_prefix):
                return

            logger.warning(f"{log_prefix} Failed to create {collection}: {result}")

        except Exception as e:
            logger.error(f"{log_prefix} Error updating {collection}: {e}", exc_info=True)
            # Don't raise - this is a non-critical operation
    
    async def get_daily_overview(
        self,
        user_id_hash: str,
        days: int = 7
    ) -> List[Dict[str, Any]]:
        """
        Fetch daily usage overview combining chat and API key daily summary tables.
        Returns a list of day objects, each containing chat and API key usage items
        for that day (no app breakdown - apps overlap with chats). Used by the
        Overview tab in usage settings.
        
        Args:
            user_id_hash: Hashed user identifier
            days: Number of days to fetch (default: 7)
            
        Returns:
            List of day objects: [{date: "2026-02-11", total_credits: 450, items: [...]}]
            Sorted by date descending (most recent first).
            Items are only 'chat' and 'api_key' types (no 'app' items).
        """
        log_prefix = "DirectusService (daily overview):"
        logger.info(f"{log_prefix} Fetching daily overview for user '{user_id_hash}', last {days} days")
        
        try:
            # Check cache first
            cache_key = f"usage_daily_overview:{user_id_hash}:{days}"
            cached = await self.sdk.cache.get(cache_key)
            if cached:
                logger.debug(f"{log_prefix} Cache HIT for daily overview")
                return _coalesce_daily_overview_days(cached)
            
            # Calculate list of date strings for the requested days
            from datetime import timedelta
            dates = []
            for i in range(days):
                day_date = datetime.now() - timedelta(days=i)
                dates.append(day_date.strftime("%Y-%m-%d"))
            
            # Query chat and API key daily summary tables in parallel
            # App summaries are excluded because app credits overlap with chat credits
            # (every chat message also creates an app summary entry)
            common_filter = {
                "user_id_hash": {"_eq": user_id_hash},
                "date": {"_in": dates}
            }
            
            chat_params = {
                "filter": common_filter,
                "fields": "id,user_id_hash,chat_id,date,total_credits,entry_count,updated_at",
                "sort": ["-date"],
                "limit": -1
            }
            api_key_params = {
                "filter": common_filter,
                "fields": "id,user_id_hash,api_key_hash,date,total_credits,entry_count,updated_at",
                "sort": ["-date"],
                "limit": -1
            }
            
            # Fetch both in parallel for performance
            import asyncio
            chat_summaries, api_key_summaries = await asyncio.gather(
                self.sdk.get_items("usage_daily_chat_summaries", params=chat_params, no_cache=True),
                self.sdk.get_items("usage_daily_api_key_summaries", params=api_key_params, no_cache=True),
            )

            chat_summaries = _coalesce_summary_rows(
                chat_summaries,
                user_id_hash=user_id_hash,
                identifier_key="chat_id",
                period_key="date",
            )
            api_key_summaries = _coalesce_summary_rows(
                api_key_summaries,
                user_id_hash=user_id_hash,
                identifier_key="api_key_hash",
                period_key="date",
            )

            # Combine all items grouped by date
            # Structure: {date: {items: [...], total_credits: N}}
            days_map: Dict[str, Dict[str, Any]] = {}
            
            # Collect unique chat_ids to batch-fetch metadata
            unique_chat_ids = set()
            for summary in (chat_summaries or []):
                chat_id = summary.get("chat_id")
                if chat_id:
                    unique_chat_ids.add(chat_id)
            
            # Batch-fetch chat metadata from the chats collection
            # This provides encrypted_title, encrypted_category, encrypted_icon, encrypted_chat_key
            # so clients can display chat info even for chats not synced to IndexedDB.
            # Chats that don't exist anymore (hard-deleted) will be flagged as is_deleted=True.
            chat_metadata_map: Dict[str, Dict[str, Any]] = {}
            chat_metadata_fetch_succeeded = False
            valid_uuid_chat_ids: list = []  # Defined outside try block for use in is_deleted logic
            if unique_chat_ids:
                try:
                    # Filter out non-UUID chat_ids before querying the chats collection.
                    # The chats.id column is of type UUID in PostgreSQL, so passing non-UUID
                    # values (e.g., SHA-256 hashes from legacy/corrupt data) in a _in filter
                    # causes a Postgres 500 error that silently returns [] from Directus,
                    # which incorrectly flags ALL chats as deleted.
                    uuid_pattern = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', re.IGNORECASE)
                    valid_uuid_chat_ids = [cid for cid in unique_chat_ids if uuid_pattern.match(cid)]
                    non_uuid_chat_ids = unique_chat_ids - set(valid_uuid_chat_ids)
                    
                    if non_uuid_chat_ids:
                        logger.warning(f"{log_prefix} Skipping {len(non_uuid_chat_ids)} non-UUID chat_ids in metadata query: {list(non_uuid_chat_ids)[:3]}...")
                    
                    chat_fields = "id,encrypted_title,encrypted_category,encrypted_icon,encrypted_chat_key"
                    
                    if valid_uuid_chat_ids:
                        chat_filter = {
                            "id": {"_in": valid_uuid_chat_ids}
                        }
                        # Use admin_required=True because the chats collection may have
                        # row-level permissions that restrict access by user ownership
                        chat_records = await self.sdk.get_items("chats", params={
                            "filter": chat_filter,
                            "fields": chat_fields,
                            "limit": -1
                        }, no_cache=True, admin_required=True)
                    else:
                        chat_records = []
                    
                    for chat in (chat_records or []):
                        chat_id = chat.get("id")
                        if chat_id:
                            chat_metadata_map[chat_id] = {
                                "encrypted_title": chat.get("encrypted_title"),
                                "encrypted_category": chat.get("encrypted_category"),
                                "encrypted_icon": chat.get("encrypted_icon"),
                                "encrypted_chat_key": chat.get("encrypted_chat_key"),
                            }
                    
                    chat_metadata_fetch_succeeded = True
                    logger.info(f"{log_prefix} Fetched metadata for {len(chat_metadata_map)}/{len(valid_uuid_chat_ids)} chats (skipped {len(non_uuid_chat_ids)} non-UUID)")
                except Exception as meta_err:
                    logger.warning(f"{log_prefix} Failed to fetch chat metadata: {meta_err}")
                    # Non-fatal: continue without metadata enrichment
                    # chat_metadata_fetch_succeeded stays False so we don't wrongly mark chats as deleted
            
            # Process chat summaries
            for summary in (chat_summaries or []):
                date = summary.get("date")
                if not date:
                    continue
                if date not in days_map:
                    days_map[date] = {"date": date, "total_credits": 0, "items": []}
                credits = summary.get("total_credits", 0)
                chat_id = summary.get("chat_id")
                
                # Build the chat item with metadata enrichment
                chat_item: Dict[str, Any] = {
                    "type": "chat",
                    "chat_id": chat_id,
                    "api_key_hash": None,
                    "total_credits": credits,
                    "entry_count": summary.get("entry_count", 0),
                    "updated_at": summary.get("updated_at"),
                }
                
                # Enrich with chat metadata (encrypted fields for client decryption)
                if chat_id and chat_id in chat_metadata_map:
                    meta = chat_metadata_map[chat_id]
                    chat_item["encrypted_title"] = meta.get("encrypted_title")
                    chat_item["encrypted_category"] = meta.get("encrypted_category")
                    chat_item["encrypted_icon"] = meta.get("encrypted_icon")
                    chat_item["encrypted_chat_key"] = meta.get("encrypted_chat_key")
                    chat_item["is_deleted"] = False
                elif chat_id and chat_metadata_fetch_succeeded and chat_id in set(valid_uuid_chat_ids):
                    # Chat not found in Directus despite a successful query - it was hard-deleted
                    # Only set is_deleted=True when:
                    # 1. The metadata fetch succeeded (to avoid false positives from query failures)
                    # 2. The chat_id is a valid UUID (non-UUID chat_ids were never in the chats table)
                    chat_item["is_deleted"] = True
                
                days_map[date]["items"].append(chat_item)
                days_map[date]["total_credits"] += credits
            
            # Process API key summaries
            for summary in (api_key_summaries or []):
                date = summary.get("date")
                if not date:
                    continue
                if date not in days_map:
                    days_map[date] = {"date": date, "total_credits": 0, "items": []}
                credits = summary.get("total_credits", 0)
                days_map[date]["items"].append({
                    "type": "api_key",
                    "chat_id": None,
                    "api_key_hash": summary.get("api_key_hash"),
                    "total_credits": credits,
                    "entry_count": summary.get("entry_count", 0),
                    "updated_at": summary.get("updated_at"),
                })
                days_map[date]["total_credits"] += credits
            
            # Sort items within each day by updated_at descending (most recently updated first)
            for day_data in days_map.values():
                day_data["items"].sort(key=lambda x: _summary_order_value(x.get("updated_at")), reverse=True)
            
            # Convert to sorted list (most recent date first)
            result = sorted(days_map.values(), key=lambda x: x["date"], reverse=True)
            
            # Also include empty days in the response so the frontend knows which days exist
            # (This helps the frontend distinguish "no data" from "not loaded")
            existing_dates = set(days_map.keys())
            for date in dates:
                if date not in existing_dates:
                    result.append({"date": date, "total_credits": 0, "items": []})
            
            # Re-sort after adding empty days
            result.sort(key=lambda x: x["date"], reverse=True)
            
            # Cache for 5 minutes
            if result:
                await self.sdk.cache.set(cache_key, result, ttl=300)
                logger.debug(f"{log_prefix} Cached daily overview ({len(result)} days)")
            
            logger.info(f"{log_prefix} Returning {len(result)} days for daily overview")
            return result
            
        except Exception as e:
            logger.error(f"{log_prefix} Error fetching daily overview: {e}", exc_info=True)
            return []

    async def get_reconciled_daily_overview(
        self,
        user_id_hash: str,
        user_vault_key_id: str,
        days: int = 7,
    ) -> List[Dict[str, Any]]:
        """Rebuild visible chat totals from authoritative rows when Usage is opened."""
        overview = await self.get_daily_overview(user_id_hash=user_id_hash, days=days)
        if not overview:
            return overview

        oldest_day = (
            datetime.now().replace(hour=0, minute=0, second=0, microsecond=0)
            - timedelta(days=days - 1)
        )
        raw_entries = await self.sdk.get_items(
            self.collection,
            params={
                "filter": {
                    "user_id_hash": {"_eq": user_id_hash},
                    "source": {"_eq": "chat"},
                    "created_at": {"_gte": int(oldest_day.timestamp())},
                },
                "fields": "id,user_id_hash,source,chat_id,root_chat_id,created_at,updated_at,encrypted_credits_costs_total",
                "sort": ["-created_at"],
                "limit": -1,
            },
            no_cache=True,
        )
        scoped_entries = [
            entry for entry in (raw_entries or [])
            if entry.get("user_id_hash") == user_id_hash and entry.get("source", "chat") == "chat"
        ]
        if not scoped_entries:
            return overview

        encrypted_credits = [entry.get("encrypted_credits_costs_total") for entry in scoped_entries]
        if any(not value for value in encrypted_credits):
            logger.warning("Usage reconciliation skipped because a raw row has no encrypted credit total")
            return overview

        decrypted_credits = await asyncio.gather(
            *[
                self.encryption_service.decrypt_with_user_key(value, user_vault_key_id)
                for value in encrypted_credits
            ],
            return_exceptions=True,
        )
        if any(isinstance(value, Exception) or value is None for value in decrypted_credits):
            logger.warning("Usage reconciliation skipped because a raw credit total could not be decrypted")
            return overview

        chat_totals: Dict[tuple[str, str], Dict[str, int]] = {}
        for entry, decrypted in zip(scoped_entries, decrypted_credits):
            chat_id = _summary_identifier(entry.get("root_chat_id")) or _summary_identifier(entry.get("chat_id"))
            created_at = _summary_int(entry.get("created_at"))
            if not chat_id or created_at <= 0:
                continue
            date = datetime.fromtimestamp(created_at).strftime("%Y-%m-%d")
            key = (date, chat_id)
            bucket = chat_totals.setdefault(key, {"total_credits": 0, "entry_count": 0, "updated_at": 0})
            bucket["total_credits"] += _summary_int(decrypted)
            bucket["entry_count"] += 1
            bucket["updated_at"] = max(bucket["updated_at"], _summary_int(entry.get("updated_at")))

        reconciled: List[Dict[str, Any]] = []
        for day in overview:
            date = day.get("date")
            existing_chat_items = {
                item.get("chat_id"): item
                for item in day.get("items") or []
                if item.get("type") == "chat" and item.get("chat_id")
            }
            items = [dict(item) for item in day.get("items") or [] if item.get("type") != "chat"]
            for (entry_date, chat_id), totals in chat_totals.items():
                if entry_date != date:
                    continue
                item = dict(existing_chat_items.get(chat_id) or {
                    "type": "chat",
                    "chat_id": chat_id,
                    "api_key_hash": None,
                })
                item.update(totals)
                items.append(item)
            items.sort(key=lambda item: _summary_order_value(item.get("updated_at")), reverse=True)
            reconciled.append({
                **day,
                "items": items,
                "total_credits": sum(_summary_int(item.get("total_credits")) for item in items),
            })
        return reconciled

    async def get_user_usage_entries(
        self,
        user_id_hash: str,
        user_vault_key_id: str,
        limit: Optional[int] = None,
        offset: Optional[int] = None,
        sort: Optional[str] = None
    ) -> List[Dict[str, Any]]:
        """
        Fetches usage entries for a user and decrypts encrypted fields.
        
        Args:
            user_id_hash: Hashed user ID to filter usage entries
            user_vault_key_id: User's vault key ID for decryption
            limit: Optional limit for pagination
            offset: Optional offset for pagination
            sort: Optional sort field (e.g., "-created_at" for descending)
            
        Returns:
            List of decrypted usage entries
        """
        log_prefix = f"DirectusService ({self.collection}):"
        logger.info(f"{log_prefix} Fetching usage entries for user '{user_id_hash}'")
        
        try:
            # Fetch the requested page in deterministic newest-first order. Usage
            # history is user-facing billing evidence; fetching an arbitrary
            # unsorted subset can hide fresh charges even when the usage row exists.
            requested_sort = sort or "-created_at"
            fetch_limit = min(limit or 100, 1000)
            params = {
                "filter": {
                    "user_id_hash": {
                        "_eq": user_id_hash
                    }
                },
                "fields": "*",
                "limit": fetch_limit,
                "sort": [requested_sort],
            }

            if offset is not None:
                params["offset"] = offset

            # Fetch usage entries from Directus using the SDK's get_items method
            server_paginated = True
            try:
                entries = await self.sdk.get_items(self.collection, params=params, no_cache=True)
            except Exception as sort_error:
                logger.warning(
                    "%s Sorted usage query failed; falling back to client-side sorting: %s",
                    log_prefix,
                    sort_error,
                    exc_info=True,
                )
                fallback_limit = min(max((limit or 100) + (offset or 0), 100), 1000)
                fallback_params = {
                    "filter": params["filter"],
                    "fields": "*",
                    "limit": fallback_limit,
                }
                entries = await self.sdk.get_items(self.collection, params=fallback_params, no_cache=True)
                server_paginated = False
            
            if not entries:
                logger.info(f"{log_prefix} No usage entries found for user '{user_id_hash}'")
                return []
            
            # Process entries: Use cleartext fields directly, decrypt only encrypted fields
            # OPTIMIZATION: Decrypt all encrypted fields in parallel using asyncio.gather() to reduce latency
            async def process_entry(entry: Dict[str, Any]) -> Optional[Dict[str, Any]]:
                """Process a single usage entry: use cleartext fields, decrypt encrypted fields in parallel"""
                try:
                    # Use cleartext fields directly (no backward compatibility)
                    processed_entry = {
                        "id": entry.get("id"),
                        "type": entry.get("type"),
                        "source": entry.get("source", "chat"),
                        "created_at": entry.get("created_at"),
                        "updated_at": entry.get("updated_at"),
                        "app_id": entry.get("app_id"),  # Cleartext - always available for new entries
                        "skill_id": entry.get("skill_id"),  # Cleartext - always available for new entries
                        "chat_id": entry.get("chat_id"),  # Cleartext - for client-side matching
                        "message_id": entry.get("message_id"),  # Cleartext - for client-side matching
                        "api_key_hash": entry.get("api_key_hash"),  # Cleartext - API key hash for tracking (nullable)
                        "device_hash": entry.get("device_hash"),  # Cleartext - device hash for tracking (nullable)
                        # Cleartext int - extra LLM calls triggered by tool use (0/null = no tool calls)
                        "tool_inference_iterations": entry.get("tool_inference_iterations"),
                    }
                    
                    # Collect all decryption tasks for encrypted fields only
                    decrypt_tasks = {}
                    
                    # Decrypt encrypted fields (credits, tokens, model)
                    encrypted_model_used = entry.get("encrypted_model_used")
                    if encrypted_model_used:
                        decrypt_tasks["model_used"] = self.encryption_service.decrypt_with_user_key(
                            encrypted_model_used, user_vault_key_id
                        )
                    encrypted_receipt = entry.get("encrypted_llm_usage_breakdown")
                    if encrypted_receipt:
                        decrypt_tasks["llm_usage_breakdown"] = self.encryption_service.decrypt_with_user_key(
                            encrypted_receipt, user_vault_key_id
                        )
                    
                    encrypted_credits = entry.get("encrypted_credits_costs_total")
                    if encrypted_credits:
                        decrypt_tasks["credits"] = self.encryption_service.decrypt_with_user_key(
                            encrypted_credits, user_vault_key_id
                        )
                    
                    encrypted_input_tokens = entry.get("encrypted_input_tokens")
                    if encrypted_input_tokens:
                        decrypt_tasks["input_tokens"] = self.encryption_service.decrypt_with_user_key(
                            encrypted_input_tokens, user_vault_key_id
                        )
                    
                    encrypted_output_tokens = entry.get("encrypted_output_tokens")
                    if encrypted_output_tokens:
                        decrypt_tasks["output_tokens"] = self.encryption_service.decrypt_with_user_key(
                            encrypted_output_tokens, user_vault_key_id
                        )

                    encrypted_user_input_tokens = entry.get("encrypted_user_input_tokens")
                    if encrypted_user_input_tokens:
                        decrypt_tasks["user_input_tokens"] = self.encryption_service.decrypt_with_user_key(
                            encrypted_user_input_tokens, user_vault_key_id
                        )

                    encrypted_system_prompt_tokens = entry.get("encrypted_system_prompt_tokens")
                    if encrypted_system_prompt_tokens:
                        decrypt_tasks["system_prompt_tokens"] = self.encryption_service.decrypt_with_user_key(
                            encrypted_system_prompt_tokens, user_vault_key_id
                        )
                    
                    encrypted_credits_system_prompt = entry.get("encrypted_credits_costs_system_prompt")
                    if encrypted_credits_system_prompt:
                        decrypt_tasks["credits_system_prompt"] = self.encryption_service.decrypt_with_user_key(
                            encrypted_credits_system_prompt, user_vault_key_id
                        )

                    encrypted_credits_history = entry.get("encrypted_credits_costs_history")
                    if encrypted_credits_history:
                        decrypt_tasks["credits_history"] = self.encryption_service.decrypt_with_user_key(
                            encrypted_credits_history, user_vault_key_id
                        )

                    encrypted_credits_response = entry.get("encrypted_credits_costs_response")
                    if encrypted_credits_response:
                        decrypt_tasks["credits_response"] = self.encryption_service.decrypt_with_user_key(
                            encrypted_credits_response, user_vault_key_id
                        )

                    encrypted_server_provider = entry.get("encrypted_server_provider")
                    if encrypted_server_provider:
                        decrypt_tasks["server_provider"] = self.encryption_service.decrypt_with_user_key(
                            encrypted_server_provider, user_vault_key_id
                        )

                    encrypted_server_region = entry.get("encrypted_server_region")
                    if encrypted_server_region:
                        decrypt_tasks["server_region"] = self.encryption_service.decrypt_with_user_key(
                            encrypted_server_region, user_vault_key_id
                        )

                    encrypted_code_run_filenames = entry.get("encrypted_code_run_filenames")
                    if encrypted_code_run_filenames:
                        decrypt_tasks["code_run_filenames"] = self.encryption_service.decrypt_with_user_key(
                            encrypted_code_run_filenames, user_vault_key_id
                        )

                    encrypted_code_run_duration_seconds = entry.get("encrypted_code_run_duration_seconds")
                    if encrypted_code_run_duration_seconds:
                        decrypt_tasks["code_run_duration_seconds"] = self.encryption_service.decrypt_with_user_key(
                            encrypted_code_run_duration_seconds, user_vault_key_id
                        )
                    
                    # Execute all decryptions in parallel for this entry
                    if decrypt_tasks:
                        results = await asyncio.gather(*decrypt_tasks.values(), return_exceptions=True)
                        
                        # Process results
                        for i, (field_name, result) in enumerate(zip(decrypt_tasks.keys(), results)):
                            if isinstance(result, Exception):
                                logger.warning(f"{log_prefix} Failed to decrypt {field_name} for entry {entry.get('id')}: {result}")
                                continue
                            
                            if result:
                                if field_name == "credits":
                                    try:
                                        processed_entry["credits"] = int(result)
                                    except ValueError:
                                        logger.warning(f"{log_prefix} Invalid credits value: {result}")
                                        processed_entry["credits"] = 0
                                elif field_name in ["input_tokens", "output_tokens", "user_input_tokens", "system_prompt_tokens"]:
                                    try:
                                        processed_entry[field_name] = int(result) if result else None
                                    except ValueError:
                                        processed_entry[field_name] = None
                                elif field_name in ["credits_system_prompt", "credits_history", "credits_response"]:
                                    try:
                                        processed_entry[field_name] = int(result) if result else 0
                                    except ValueError:
                                        processed_entry[field_name] = 0
                                elif field_name == "code_run_filenames":
                                    try:
                                        parsed_filenames = json.loads(result)
                                        if isinstance(parsed_filenames, list):
                                            processed_entry[field_name] = [name for name in parsed_filenames if isinstance(name, str)]
                                    except (TypeError, ValueError):
                                        processed_entry[field_name] = []
                                elif field_name == "llm_usage_breakdown":
                                    try:
                                        receipt = json.loads(result)
                                        if isinstance(receipt, dict):
                                            processed_entry[field_name] = receipt
                                    except (TypeError, ValueError):
                                        logger.warning("%s Invalid LLM usage receipt for entry %s", log_prefix, entry.get("id"))
                                elif field_name == "code_run_duration_seconds":
                                    try:
                                        processed_entry[field_name] = float(result)
                                    except (TypeError, ValueError):
                                        processed_entry[field_name] = None
                                else:
                                    processed_entry[field_name] = result
                    
                    # Ensure credits is always set (default to 0 if missing)
                    if "credits" not in processed_entry:
                        processed_entry["credits"] = 0
                    
                    return processed_entry
                    
                except Exception as e:
                    logger.error(f"{log_prefix} Error decrypting usage entry {entry.get('id')}: {e}", exc_info=True)
                    return None
            
            # Process all entries in parallel (each entry's encrypted fields are decrypted in parallel)
            processing_results = await asyncio.gather(
                *[process_entry(entry) for entry in entries],
                return_exceptions=True
            )
            
            # Filter out None results (failed processing)
            processed_entries = [
                result for result in processing_results
                if result is not None and not isinstance(result, Exception)
            ]
            
            logger.debug(f"{log_prefix} Processed {len(processed_entries)}/{len(entries)} entries successfully")
            
            # Sort client-side by created_at descending (newest first)
            # This avoids Directus permission issues with sort parameter
            processed_entries.sort(key=lambda x: x.get("created_at", 0), reverse=True)
            
            # Apply pagination only on the fallback path. The primary query already
            # uses Directus limit/offset after server-side sorting.
            if not server_paginated and (limit or offset):
                start_idx = offset or 0
                end_idx = start_idx + (limit or len(processed_entries))
                processed_entries = processed_entries[start_idx:end_idx]
            
            logger.info(f"{log_prefix} Successfully fetched and processed {len(processed_entries)} usage entries (sorted and paginated client-side)")
            return processed_entries
            
        except Exception as e:
            logger.error(f"{log_prefix} Error fetching usage entries: {e}", exc_info=True)
            return []
    
    async def get_monthly_summaries(
        self,
        user_id_hash: str,
        summary_type: str,  # "chat", "app", or "api_key"
        months: int = 3
    ) -> List[Dict[str, Any]]:
        """
        Fetch monthly usage summaries for a user.
        Uses cache for the last 3 months to ensure max performance and reliable data.
        
        Args:
            user_id_hash: Hashed user identifier
            summary_type: Type of summary ("chat", "app", or "api_key")
            months: Number of months to fetch (default: 3)
            
        Returns:
            List of summary records grouped by month
        """
        log_prefix = "DirectusService (usage summaries):"
        logger.info(f"{log_prefix} Fetching {summary_type} summaries for user '{user_id_hash}', last {months} months")
        
        try:
            collection_name = f"usage_monthly_{summary_type}_summaries"
            
            # Calculate list of year_month strings for the requested months
            from datetime import datetime, timedelta
            year_months = []
            for i in range(months):
                month_date = datetime.now() - timedelta(days=i * 30)
                year_month = month_date.strftime("%Y-%m")
                year_months.append(year_month)
            
            # Check cache first (for last 3 months)
            cache_key = f"usage_summaries:{user_id_hash}:{summary_type}:{months}"
            if months <= 3:
                cached_summaries = await self.sdk.cache.get(cache_key)
                if cached_summaries:
                    logger.debug(f"{log_prefix} Cache HIT for {summary_type} summaries")
                    return _coalesce_summary_rows(
                        cached_summaries,
                        user_id_hash=user_id_hash,
                        identifier_key=MONTHLY_SUMMARY_IDENTIFIER_KEYS[summary_type],
                        period_key="year_month",
                    )
            
            # Query summaries using _in operator with list of year_month strings
            params = {
                "filter": {
                    "user_id_hash": {"_eq": user_id_hash},
                    "year_month": {"_in": year_months}
                },
                "fields": "*",
                "sort": ["-year_month"],  # Newest first
                "limit": -1
            }
            
            summaries = await self.sdk.get_items(collection_name, params=params, no_cache=True)
            summaries = _coalesce_summary_rows(
                summaries,
                user_id_hash=user_id_hash,
                identifier_key=MONTHLY_SUMMARY_IDENTIFIER_KEYS[summary_type],
                period_key="year_month",
            )
            
            # Cache the last 3 months for future requests
            if months <= 3 and summaries:
                # Cache for 5 minutes to balance freshness and performance
                # Update cache when summaries are updated in _update_summary
                await self.sdk.cache.set(cache_key, summaries, ttl=300)
                logger.debug(f"{log_prefix} Cached {len(summaries)} {summary_type} summaries")
            
            logger.info(f"{log_prefix} Found {len(summaries)} {summary_type} summaries for user '{user_id_hash}'")
            return summaries
            
        except Exception as e:
            logger.error(f"{log_prefix} Error fetching {summary_type} summaries: {e}", exc_info=True)
            return []
    
    async def get_usage_entries_for_summary(
        self,
        user_id_hash: str,
        user_vault_key_id: str,
        summary_type: str,  # "chat", "app", or "api_key"
        identifier: str,  # chat_id, app_id, or api_key_hash
        year_month: str  # "YYYY-MM"
    ) -> List[Dict[str, Any]]:
        """
        Fetch usage entries for a specific summary (chat/app/api_key) in a specific month.
        Checks if archived and loads from appropriate source.
        
        Args:
            user_id_hash: Hashed user identifier
            user_vault_key_id: User's vault key ID for decryption
            summary_type: Type of summary ("chat", "app", or "api_key")
            identifier: Identifier value (chat_id, app_id, or api_key_hash)
            year_month: Month identifier in format "YYYY-MM"
            
        Returns:
            List of decrypted usage entries
        """
        log_prefix = "DirectusService (usage details):"
        logger.info(f"{log_prefix} Fetching {summary_type} usage entries for '{identifier}', month '{year_month}'")
        
        try:
            collection_name = f"usage_monthly_{summary_type}_summaries"
            identifier_key = {
                "chat": "chat_id",
                "app": "app_id",
                "api_key": "api_key_hash"
            }[summary_type]
            
            # Find summary record to check if archived
            params = {
                "filter": {
                    "user_id_hash": {"_eq": user_id_hash},
                    identifier_key: {"_eq": identifier},
                    "year_month": {"_eq": year_month}
                },
                "fields": f"id,user_id_hash,{identifier_key},year_month,total_credits,entry_count,is_archived,archive_s3_key,updated_at",
                "limit": -1
            }
            
            summaries = await self.sdk.get_items(collection_name, params=params, no_cache=True)
            summaries = _coalesce_summary_rows(
                summaries,
                user_id_hash=user_id_hash,
                identifier_key=identifier_key,
                period_key="year_month",
            )
            
            if not summaries:
                logger.warning(f"{log_prefix} No summary found for {summary_type} '{identifier}', month '{year_month}'")
                return []
            
            summary = summaries[0]
            is_archived = summary.get("is_archived", False)
            
            if is_archived:
                # Load from archive (this will be handled by the API endpoint using archive service)
                logger.info(f"{log_prefix} Summary is archived, will load from S3")
                return []  # Return empty, API endpoint will handle archive retrieval
            else:
                # Load from Directus usage collection
                # Parse year_month to get timestamp range
                year, month = map(int, year_month.split("-"))
                start_date = datetime(year, month, 1)
                if month == 12:
                    end_date = datetime(year + 1, 1, 1)
                else:
                    end_date = datetime(year, month + 1, 1)
                
                start_timestamp = int(start_date.timestamp())
                end_timestamp = int(end_date.timestamp())
                
                # Build filter based on summary type
                filter_dict = {
                    "user_id_hash": {"_eq": user_id_hash},
                    "created_at": {
                        "_gte": start_timestamp,
                        "_lt": end_timestamp
                    }
                }
                
                if summary_type == "chat":
                    filter_dict["_or"] = [
                        {"root_chat_id": {"_eq": identifier}},
                        {
                            "_and": [
                                {"root_chat_id": {"_null": True}},
                                {"chat_id": {"_eq": identifier}},
                            ]
                        },
                    ]
                    # Only include entries where source is 'chat' (web app usage)
                    # This excludes API requests that might be associated with this chat
                    filter_dict["source"] = {"_eq": "chat"}
                elif summary_type == "app":
                    filter_dict["app_id"] = {"_eq": identifier}
                elif summary_type == "api_key":
                    # Session-auth device entries use synthetic identifiers in summary tables,
                    # but raw usage rows store api_key_hash=None and device_hash=<hash>.
                    # Extract the stored device_hash and filter on that column instead.
                    if identifier.startswith("cli:"):
                        device_hash = identifier[4:]  # strip "cli:" prefix
                        filter_dict["device_hash"] = {"_eq": device_hash}
                    elif identifier.startswith("apple-"):
                        filter_dict["device_hash"] = {"_eq": identifier}
                    else:
                        filter_dict["api_key_hash"] = {"_eq": identifier}
                
                params = {
                    "filter": filter_dict,
                    "fields": "*",
                    "sort": ["-created_at"],
                    "limit": -1
                }
                
                entries = await self.sdk.get_items("usage", params=params, no_cache=True)
                
                # Decrypt entries (same logic as get_user_usage_entries)
                # For now, return raw entries - API endpoint will handle decryption
                # Actually, we should decrypt here for consistency
                return await self._decrypt_usage_entries(entries, user_vault_key_id)
                
        except Exception as e:
            logger.error(f"{log_prefix} Error fetching usage entries for summary: {e}", exc_info=True)
            return []
    
    async def get_all_chat_entries(
        self,
        user_id_hash: str,
        user_vault_key_id: str,
        chat_id: str,
        limit: int = 100,
        *,
        strict: bool = False,
    ) -> List[Dict[str, Any]]:
        """
        Fetch all usage entries for a specific chat across all time (no month filter).
        Used by the overview detail view to show all skill uses for a chat.
        
        Args:
            user_id_hash: Hashed user identifier
            user_vault_key_id: User's vault key ID for decryption
            chat_id: The chat ID to fetch entries for
            limit: Maximum number of entries to return (default 100)
            
        Returns:
            List of decrypted usage entries, sorted by created_at descending
        """
        log_prefix = "DirectusService (chat entries):"
        logger.info(f"{log_prefix} Fetching all entries for chat '{chat_id}', user '{user_id_hash}'")
        
        try:
            # Query usage collection for all entries matching this chat
            filter_dict = {
                "user_id_hash": {"_eq": user_id_hash},
                "_or": [
                    {"root_chat_id": {"_eq": chat_id}},
                    {
                        "_and": [
                            {"root_chat_id": {"_null": True}},
                            {"chat_id": {"_eq": chat_id}},
                        ]
                    },
                ],
                "source": {"_eq": "chat"}
            }
            
            params = {
                "filter": filter_dict,
                "fields": "*",
                "sort": ["-created_at", "-id"],
                "limit": limit
            }
            
            entries = await self.sdk.get_items("usage", params=params, no_cache=True)
            
            if not entries:
                logger.info(f"{log_prefix} No entries found for chat '{chat_id}'")
                return []
            
            # Decrypt all entries
            decrypted = await self._decrypt_usage_entries(entries, user_vault_key_id)
            logger.info(f"{log_prefix} Returning {len(decrypted)} entries for chat '{chat_id}'")
            return decrypted
            
        except Exception as e:
            logger.error(f"{log_prefix} Error fetching chat entries: {e}", exc_info=True)
            if strict:
                raise
            return []

    async def get_archived_chat_months(self, user_id_hash: str, chat_id: str) -> list[str]:
        """Find this owner's archived usage months for one chat."""
        rows = await self.sdk.get_items(
            "usage_monthly_chat_summaries",
            params={
                "filter": {
                    "user_id_hash": {"_eq": user_id_hash},
                    "chat_id": {"_eq": chat_id},
                    "is_archived": {"_eq": True},
                },
                "fields": "year_month",
                "limit": -1,
            },
            no_cache=True,
        )
        return sorted({row["year_month"] for row in rows})

    async def get_chat_total_credits(
        self,
        user_id_hash: str,
        chat_id: str
    ) -> int:
        """
        Get the total credits used for a specific chat across all months.
        Uses the usage_monthly_chat_summaries table which stores total_credits
        in cleartext, so no decryption is needed. Very fast.
        
        Args:
            user_id_hash: Hashed user identifier
            chat_id: The chat ID to look up
            
        Returns:
            Total credits used for this chat (sum across all months)
        """
        log_prefix = "DirectusService (usage chat total):"
        logger.debug(f"{log_prefix} Getting total credits for chat '{chat_id}'")
        
        try:
            params = {
                "filter": {
                    "user_id_hash": {"_eq": user_id_hash},
                    "chat_id": {"_eq": chat_id}
                },
                "fields": "id,user_id_hash,chat_id,year_month,total_credits,entry_count,updated_at,is_archived,archive_s3_key",
                "limit": -1
            }
            
            summaries = await self.sdk.get_items(
                "usage_monthly_chat_summaries", params=params, no_cache=True
            )
            summaries = _coalesce_summary_rows(
                summaries,
                user_id_hash=user_id_hash,
                identifier_key="chat_id",
                period_key="year_month",
            )
            
            total = sum(s.get("total_credits", 0) for s in summaries)
            logger.debug(f"{log_prefix} Chat '{chat_id}' total credits: {total} (from {len(summaries)} month(s))")
            return total
            
        except Exception as e:
            logger.error(f"{log_prefix} Error getting chat total credits: {e}", exc_info=True)
            return 0

    async def get_message_credits(
        self,
        user_id_hash: str,
        message_id: str,
        user_vault_key_id: str
    ) -> Optional[int]:
        """
        Get the credits charged for a specific message.
        Queries the usage collection by message_id and decrypts the credits field.
        Typically returns a single entry since each message generates one usage record.
        
        Args:
            user_id_hash: Hashed user identifier
            message_id: The message ID to look up
            user_vault_key_id: User's vault key ID for decryption
            
        Returns:
            Credits charged for this message, or None if not found
        """
        log_prefix = "DirectusService (usage message):"
        logger.debug(f"{log_prefix} Getting credits for message '{message_id}'")
        
        try:
            params = {
                "filter": {
                    "user_id_hash": {"_eq": user_id_hash},
                    "message_id": {"_eq": message_id}
                },
                "fields": "encrypted_credits_costs_total",
                "limit": 1
            }
            
            entries = await self.sdk.get_items("usage", params=params, no_cache=True)
            
            if not entries:
                logger.debug(f"{log_prefix} No usage entry found for message '{message_id}'")
                return None
            
            encrypted_credits = entries[0].get("encrypted_credits_costs_total")
            if not encrypted_credits:
                logger.debug(f"{log_prefix} No encrypted credits for message '{message_id}'")
                return 0
            
            decrypted = await self.encryption_service.decrypt_with_user_key(
                encrypted_credits, user_vault_key_id
            )
            
            try:
                credits = int(decrypted)
            except (ValueError, TypeError):
                credits = 0
            
            logger.debug(f"{log_prefix} Message '{message_id}' credits: {credits}")
            return credits
            
        except Exception as e:
            logger.error(f"{log_prefix} Error getting message credits: {e}", exc_info=True)
            return None

    async def _decrypt_usage_entries(
        self,
        entries: List[Dict[str, Any]],
        user_vault_key_id: str
    ) -> List[Dict[str, Any]]:
        """
        Decrypt usage entries (helper method).
        Similar to get_user_usage_entries but for already-fetched entries.
        """
        log_prefix = "DirectusService (usage):"
        
        async def process_entry(entry: Dict[str, Any]) -> Optional[Dict[str, Any]]:
            try:
                processed_entry = {
                    "id": entry.get("id"),
                    "type": entry.get("type"),
                    "source": entry.get("source", "chat"),
                    "created_at": entry.get("created_at"),
                    "updated_at": entry.get("updated_at"),
                    "app_id": entry.get("app_id"),
                    "skill_id": entry.get("skill_id"),
                    "chat_id": entry.get("chat_id"),
                    "message_id": entry.get("message_id"),
                    "api_key_hash": entry.get("api_key_hash"),
                    "device_hash": entry.get("device_hash"),
                    # Cleartext integer — number of extra LLM iterations triggered by tool use.
                    # 0 or null = no tool calls occurred.  Only present for AI Ask skill.
                    "tool_inference_iterations": entry.get("tool_inference_iterations"),
                }
                
                decrypt_tasks = {}
                
                encrypted_model_used = entry.get("encrypted_model_used")
                if encrypted_model_used:
                    decrypt_tasks["model_used"] = self.encryption_service.decrypt_with_user_key(
                        encrypted_model_used, user_vault_key_id
                    )
                encrypted_receipt = entry.get("encrypted_llm_usage_breakdown")
                if encrypted_receipt:
                    decrypt_tasks["llm_usage_breakdown"] = self.encryption_service.decrypt_with_user_key(
                        encrypted_receipt, user_vault_key_id
                    )
                
                encrypted_credits = entry.get("encrypted_credits_costs_total")
                if encrypted_credits:
                    decrypt_tasks["credits"] = self.encryption_service.decrypt_with_user_key(
                        encrypted_credits, user_vault_key_id
                    )
                
                encrypted_input_tokens = entry.get("encrypted_input_tokens")
                if encrypted_input_tokens:
                    decrypt_tasks["input_tokens"] = self.encryption_service.decrypt_with_user_key(
                        encrypted_input_tokens, user_vault_key_id
                    )
                
                encrypted_output_tokens = entry.get("encrypted_output_tokens")
                if encrypted_output_tokens:
                    decrypt_tasks["output_tokens"] = self.encryption_service.decrypt_with_user_key(
                        encrypted_output_tokens, user_vault_key_id
                    )

                encrypted_user_input_tokens = entry.get("encrypted_user_input_tokens")
                if encrypted_user_input_tokens:
                    decrypt_tasks["user_input_tokens"] = self.encryption_service.decrypt_with_user_key(
                        encrypted_user_input_tokens, user_vault_key_id
                    )

                encrypted_system_prompt_tokens = entry.get("encrypted_system_prompt_tokens")
                if encrypted_system_prompt_tokens:
                    decrypt_tasks["system_prompt_tokens"] = self.encryption_service.decrypt_with_user_key(
                        encrypted_system_prompt_tokens, user_vault_key_id
                    )
                
                encrypted_credits_system_prompt = entry.get("encrypted_credits_costs_system_prompt")
                if encrypted_credits_system_prompt:
                    decrypt_tasks["credits_system_prompt"] = self.encryption_service.decrypt_with_user_key(
                        encrypted_credits_system_prompt, user_vault_key_id
                    )

                encrypted_credits_history = entry.get("encrypted_credits_costs_history")
                if encrypted_credits_history:
                    decrypt_tasks["credits_history"] = self.encryption_service.decrypt_with_user_key(
                        encrypted_credits_history, user_vault_key_id
                    )

                encrypted_credits_response = entry.get("encrypted_credits_costs_response")
                if encrypted_credits_response:
                    decrypt_tasks["credits_response"] = self.encryption_service.decrypt_with_user_key(
                        encrypted_credits_response, user_vault_key_id
                    )

                encrypted_server_provider = entry.get("encrypted_server_provider")
                if encrypted_server_provider:
                    decrypt_tasks["server_provider"] = self.encryption_service.decrypt_with_user_key(
                        encrypted_server_provider, user_vault_key_id
                    )

                encrypted_server_region = entry.get("encrypted_server_region")
                if encrypted_server_region:
                    decrypt_tasks["server_region"] = self.encryption_service.decrypt_with_user_key(
                        encrypted_server_region, user_vault_key_id
                    )

                encrypted_code_run_filenames = entry.get("encrypted_code_run_filenames")
                if encrypted_code_run_filenames:
                    decrypt_tasks["code_run_filenames"] = self.encryption_service.decrypt_with_user_key(
                        encrypted_code_run_filenames, user_vault_key_id
                    )

                encrypted_code_run_duration_seconds = entry.get("encrypted_code_run_duration_seconds")
                if encrypted_code_run_duration_seconds:
                    decrypt_tasks["code_run_duration_seconds"] = self.encryption_service.decrypt_with_user_key(
                        encrypted_code_run_duration_seconds, user_vault_key_id
                    )
                
                if decrypt_tasks:
                    results = await asyncio.gather(*decrypt_tasks.values(), return_exceptions=True)
                    
                    for i, (field_name, result) in enumerate(zip(decrypt_tasks.keys(), results)):
                        if isinstance(result, Exception):
                            logger.warning(f"{log_prefix} Failed to decrypt {field_name}: {result}")
                            continue
                        
                        if result:
                            if field_name == "credits":
                                try:
                                    processed_entry["credits"] = int(result)
                                except ValueError:
                                    processed_entry["credits"] = 0
                            elif field_name in ["input_tokens", "output_tokens", "user_input_tokens", "system_prompt_tokens"]:
                                try:
                                    processed_entry[field_name] = int(result) if result else None
                                except ValueError:
                                    processed_entry[field_name] = None
                            elif field_name in ["credits_system_prompt", "credits_history", "credits_response"]:
                                try:
                                    processed_entry[field_name] = int(result) if result else 0
                                except ValueError:
                                    processed_entry[field_name] = 0
                            elif field_name == "code_run_filenames":
                                try:
                                    parsed_filenames = json.loads(result)
                                    if isinstance(parsed_filenames, list):
                                        processed_entry[field_name] = [name for name in parsed_filenames if isinstance(name, str)]
                                except (TypeError, ValueError):
                                    processed_entry[field_name] = []
                            elif field_name == "llm_usage_breakdown":
                                try:
                                    receipt = json.loads(result)
                                    if isinstance(receipt, dict):
                                        processed_entry[field_name] = receipt
                                except (TypeError, ValueError):
                                    logger.warning("%s Invalid LLM usage receipt for entry %s", log_prefix, entry.get("id"))
                            elif field_name == "code_run_duration_seconds":
                                try:
                                    processed_entry[field_name] = float(result)
                                except (TypeError, ValueError):
                                    processed_entry[field_name] = None
                            else:
                                # String fields: model_used, server_provider, server_region
                                processed_entry[field_name] = result
                
                if "credits" not in processed_entry:
                    processed_entry["credits"] = 0
                
                return processed_entry
                
            except Exception as e:
                logger.error(f"{log_prefix} Error decrypting entry: {e}", exc_info=True)
                return None
        
        processing_results = await asyncio.gather(
            *[process_entry(entry) for entry in entries],
            return_exceptions=True
        )
        
        processed_entries = [
            result for result in processing_results
            if result is not None and not isinstance(result, Exception)
        ]
        
        return processed_entries
