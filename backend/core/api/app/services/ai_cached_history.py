"""Build the AI inference history for a chat from the vault-encrypted AI cache.

Shared by the websocket message handler and the warm AI worker so both build
exactly the same history list. Needs only the cache, encryption and (for embed
resolution) directus services; it never touches a websocket or connection manager.
Message content is never logged.
"""

import json
import logging
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from backend.core.api.app.schemas.chat import AIHistoryMessage
from backend.shared.python_utils.agent_context_history import sanitize_agent_context_message
from backend.shared.python_utils.native_cache_history import canonical_content_sha256

logger = logging.getLogger(__name__)


@dataclass
class CachedAIHistory:
    """Result of loading the cached AI history for one chat."""

    history: List[AIHistoryMessage] = field(default_factory=list)
    cached_message_count: int = 0
    decryption_failures: int = 0
    # Resolved content of the current message when it was part of the cache
    # (None otherwise); callers must not resolve that message a second time.
    current_message_resolved: Optional[str] = None


async def load_cached_ai_history(
    *,
    cache_service: Any,
    encryption_service: Any,
    directus_service: Any,
    user_id: str,
    chat_id: str,
    user_vault_key_id: str,
    message_id: str,
    final_sender_name: str,
    seen_embed_refs: Dict[str, int],
    embed_file_path_index: Dict[str, str],
    reuse_atomic_first_message: bool = False,
    atomic_first_message_json: Optional[str] = None,
    atomic_first_message_plaintext: Optional[str] = None,
) -> CachedAIHistory:
    """Return the chronological AI history built from the AI cache.

    ``seen_embed_refs`` and ``embed_file_path_index`` are shared with the caller
    and updated in place. With ``reuse_atomic_first_message`` the single cached
    row is taken from ``atomic_first_message_json`` and its plaintext from
    ``atomic_first_message_plaintext`` instead of reading and decrypting the cache.
    """
    result = CachedAIHistory()
    message_history_for_ai = result.history
    _seen_embed_refs = seen_embed_refs
    _embed_file_path_index = embed_file_path_index
    content_to_encrypt_str = atomic_first_message_plaintext
    cache_fetch_start = time.time()
    cached_messages_str_list = (
        [atomic_first_message_json]
        if reuse_atomic_first_message
        else await cache_service.get_ai_messages_history(user_id, chat_id)
    )
    cache_fetch_time = time.time() - cache_fetch_start
    if reuse_atomic_first_message:
        logger.info(
            "[PERF] Reused atomic first Personal message for AI history in %.3fs "
            "for user_id=%s, chat_id=%s",
            cache_fetch_time, user_id, chat_id,
        )
    else:
        logger.info(f"[PERF] Cache fetch for AI history took {cache_fetch_time:.3f}s, found {len(cached_messages_str_list) if cached_messages_str_list else 0} messages for user_id={user_id}, chat_id={chat_id}")
    result.cached_message_count = len(cached_messages_str_list) if cached_messages_str_list else 0
    if not cached_messages_str_list:
        return result

    logger.info(f"Found {len(cached_messages_str_list)} encrypted messages in AI cache for chat {chat_id}. Loading in chronological order (oldest first).")
    decryption_failures = 0
    # CRITICAL: Cache stores newest first (LPUSH), so we reverse to get chronological order (oldest first)
    # This ensures message history is in the correct order for AI processing
    ordered_rows = list(reversed(cached_messages_str_list))
    # One Vault transit batch for the whole history instead of one round trip
    # per row: the per-row loop below then reads the prefetched plaintext.
    # A row whose batch result is missing is skipped and counted exactly as a
    # failed single decrypt was.
    prefetched_plaintexts: Dict[int, Optional[str]] = {}
    if not reuse_atomic_first_message:
        positions: List[int] = []
        ciphertexts: List[str] = []
        for position, row in enumerate(ordered_rows):
            try:
                row_ciphertext = json.loads(row).get("encrypted_content")
            except (ValueError, TypeError, AttributeError):
                continue  # The loop below reports the malformed row.
            if row_ciphertext:
                positions.append(position)
                ciphertexts.append(row_ciphertext)
        decrypt_start = time.time()
        plaintexts = await encryption_service.decrypt_many_with_user_key(ciphertexts, user_vault_key_id)
        prefetched_plaintexts = dict(zip(positions, plaintexts))
        logger.info(
            "[PERF] Batch-decrypted %d AI history rows in %.3fs for chat_id=%s",
            len(ciphertexts), time.time() - decrypt_start, chat_id,
        )
    for position, msg_str in enumerate(ordered_rows):
        try:
            msg_cache_data = json.loads(msg_str)

            # Decrypt content using encryption_key_user_server (Vault)
            encrypted_content = msg_cache_data.get("encrypted_content")
            if not encrypted_content:
                logger.debug("Cached message without a ciphertext body in chat %s, skipped for AI history", chat_id)
                continue

            try:
                # The atomic one-message row was just encrypted from
                # this sanitized plaintext in this request.
                decrypted_content = (
                    content_to_encrypt_str if reuse_atomic_first_message
                    else prefetched_plaintexts.get(position)
                )

                if not decrypted_content:
                    logger.warning(f"Failed to decrypt cached message content for chat {chat_id} (vault_key: {user_vault_key_id[:20]}...), skipping")
                    decryption_failures += 1
                    continue

            except Exception as e_decrypt:
                logger.warning(f"Error decrypting cached message for AI history in chat {chat_id} (vault_key: {user_vault_key_id[:20]}...): {e_decrypt}")
                decryption_failures += 1
                continue

            # Determine role and category for history messages
            history_role = msg_cache_data.get("role", "user" if msg_cache_data.get("sender_name") == final_sender_name else "assistant")
            history_category = msg_cache_data.get("category")
            cached_sender_name = msg_cache_data.get("sender_name", "user" if history_role == "user" else "assistant")

            # Ensure timestamp is an int
            history_timestamp_val: int
            try:
                history_timestamp_val = int(msg_cache_data.get("created_at"))
            except (ValueError, TypeError):
                logger.warning(f"Cached message for chat {chat_id} has non-integer or missing timestamp '{msg_cache_data.get('created_at')}'. Defaulting to current time.")
                history_timestamp_val = int(datetime.now(timezone.utc).timestamp())

            # CRITICAL: Resolve embed references in message content before adding to AI history
            # According to embeds architecture, messages contain embed references (JSON blocks)
            # that need to be replaced with actual embed content for LLM context
            canonical_content_digest = canonical_content_sha256(decrypted_content)
            decrypted_content = sanitize_agent_context_message({
                "role": history_role, "category": history_category, "content": decrypted_content,
            })["content"]
            resolved_content = decrypted_content
            try:
                from backend.core.api.app.services.embed_service import EmbedService
                embed_service = EmbedService(
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service
                )
                resolved_content, _msg_fp_index = await embed_service.resolve_embed_references_in_content(
                    content=decrypted_content,
                    user_vault_key_id=user_vault_key_id,
                    log_prefix=f"[Chat {chat_id}]",
                    seen_embed_refs=_seen_embed_refs,
                )
                _embed_file_path_index.update(_msg_fp_index)

                # If this history entry IS the current user message (matched by
                # message_id), record its already-resolved content so we can reuse
                # it below instead of resolving the same message a second time.
                # Re-resolving after the seen_embed_refs counter was already updated
                # would assign "(2)" suffixes to the same embed_refs, creating
                # duplicate file_path_index entries → duplicate LLM TOON blocks →
                # skills like images.view called once per duplicate entry.
                if msg_cache_data.get("id") == message_id:
                    result.current_message_resolved = resolved_content
                    logger.debug(
                        f"[Chat {chat_id}] Current message {message_id} was resolved "
                        f"as part of history — will reuse resolved content to avoid "
                        f"duplicate embed_ref suffixes."
                    )

                # Log if any embed references were found but not resolved
                if "```json" in decrypted_content and "```json" in resolved_content:
                    logger.debug(
                        f"[Chat {chat_id}] Some embed references may not have been resolved "
                        f"(embeds may be missing from cache). Original content length: {len(decrypted_content)}, "
                        f"resolved length: {len(resolved_content)}"
                    )
            except Exception as e_resolve:
                logger.error(
                    f"Failed to resolve embed references in message for chat {chat_id}: {e_resolve}. "
                    f"Using original content. This may cause LLM context issues.",
                    exc_info=True
                )
                # Continue with original content if resolution fails

            message_history_for_ai.append(
                AIHistoryMessage(
                    message_id=msg_cache_data.get("id") or msg_cache_data.get("message_id"),
                    role=history_role,
                    category=history_category,
                    sender_name=cached_sender_name,
                    content=resolved_content, # Resolved content with embeds replaced
                    created_at=history_timestamp_val,
                    encrypted_native_cache_context=(
                        msg_cache_data.get("encrypted_native_cache_context")
                        if history_role == "assistant" else None
                    ),
                    native_cache_canonical_content_sha256=canonical_content_digest,
                )
            )
        except json.JSONDecodeError:
            logger.warning(
                f"Could not parse cached message string for chat {chat_id} "
                f"(message_length={len(msg_str) if isinstance(msg_str, str) else 0})"
            )
        except Exception as e_hist_parse:
            logger.warning(f"Error processing cached message for AI history: {e_hist_parse}")

    result.decryption_failures = decryption_failures
    logger.info(
        "%s %s messages for AI history in chat %s (failures: %s/%s). "
        "Message roles: %s",
        "Reused" if reuse_atomic_first_message else "Successfully decrypted",
        len(message_history_for_ai), chat_id, decryption_failures,
        len(cached_messages_str_list),
        [msg.role for msg in message_history_for_ai],
    )
    return result
