import asyncio
import logging
import os
import json
from typing import List, Dict, Any, Optional, Union
import hashlib
import base64
import binascii
import secrets
from backend.core.api.app.services.data_layer_client import create_client
from backend.core.api.app.services.stats_account_label import is_test_account_hash
from backend.core.api.app.services.direct_chat_access import (
    DIRECT_FIELDS,
    filter_direct_chat_metadata,
    is_direct_chat,
    validate_direct_chat_metadata,
)

from backend.shared.python_utils.encrypted_slug_metadata import (
    DuplicateObjectSlugError,
    is_slug_unique_violation,
    validate_encrypted_slug_metadata,
)

# Forward declaration for type hinting DirectusService
if False: # TYPE_CHECKING
    from .directus import DirectusService

logger = logging.getLogger(__name__)
_VAULT_CIPHERTEXT_PREFIX = "vault:v1:"
_MIN_CLIENT_ENCRYPTED_PAYLOAD_BYTES = 29


def _enqueue_assistant_speech_deletion(chat_id: str, user_id: str, message_id: str) -> None:
    """Send the cancellation identity to the audio worker after tombstoning its segments."""
    from backend.core.api.app.tasks.celery_config import app

    app.send_task(
        "apps.audio.tasks.assistant_speech_delete",
        kwargs={"arguments": {"user_id": user_id, "chat_id": chat_id, "assistant_message_id": message_id}},
        queue="app_music",
    )


def _encrypted_chat_field_names(payload: Dict[str, Any]) -> list[str]:
    return [
        key
        for key in payload
        if key.startswith("encrypted_") or key.startswith("shared_encrypted_")
    ]


def _validate_no_vault_ciphertext_for_chat_fields(record_label: str, payload: Dict[str, Any]) -> None:
    """Reject server-side Vault ciphertext on Directus chat/message encrypted fields."""
    for field in _encrypted_chat_field_names(payload):
        value = payload.get(field)
        if isinstance(value, str) and value.startswith(_VAULT_CIPHERTEXT_PREFIX):
            raise ValueError(
                f"{record_label} field {field} must be client-side encrypted; "
                "Vault ciphertext is not allowed in Directus chats/messages."
            )


def _validate_client_encrypted_message_content(message_id: str, encrypted_content: str) -> None:
    if not encrypted_content:
        raise ValueError(
            f"Message {message_id} is missing client-encrypted base64 content."
        )

    if encrypted_content.startswith(_VAULT_CIPHERTEXT_PREFIX):
        raise ValueError(
            f"Message {message_id} encrypted_content must be client-side encrypted; "
            "Vault ciphertext is not allowed in Directus messages."
        )

    try:
        decoded_bytes = base64.b64decode(encrypted_content, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError(
            f"Message {message_id} encrypted_content must be client-encrypted base64."
        ) from exc

    if len(decoded_bytes) < _MIN_CLIENT_ENCRYPTED_PAYLOAD_BYTES:
        raise ValueError(
            f"Message {message_id} client-encrypted base64 content is too short."
        )

# Define metadata fields to fetch (exclude large content fields)
# NOTE: user_id is NOT included here to avoid permission issues on public share endpoints
# Use hashed_user_id for ownership verification instead
CHAT_METADATA_FIELDS = "id,hashed_user_id,hashed_team_id,chat_visibility,participant_user_hashes,participant_key_envelopes,encrypted_title,title_is_manual,encrypted_slug,slug_lookup_hash,created_at,updated_at,messages_v,archived_message_count,title_v,metadata_v,last_edited_overall_timestamp,unread_count,encrypted_chat_summary,encrypted_share_cta_text,encrypted_chat_tags,encrypted_follow_up_request_suggestions,encrypted_suggested_followup_message,encrypted_top_recommended_apps_for_chat,encrypted_recommendations,encrypted_active_focus_id,encrypted_focus_phase_state,encrypted_wellbeing_scores,encrypted_auto_speak_response,encrypted_chat_key,encrypted_icon,encrypted_category,encrypted_shared_short_url,is_private,is_shared,share_pii,share_highlights,shared_encrypted_title,shared_encrypted_summary,shared_encrypted_share_cta_text,shared_encrypted_category,shared_encrypted_icon,shared_encrypted_image_bubbles,pinned,parent_id,creator_chat_id,is_sub_chat,budget_limit,budget_spent"
CHAT_METADATA_FIELDS_WITHOUT_OPTIONAL_SHARE_FLAGS = "id,hashed_user_id,hashed_team_id,chat_visibility,participant_user_hashes,participant_key_envelopes,encrypted_title,title_is_manual,encrypted_slug,slug_lookup_hash,created_at,updated_at,messages_v,title_v,metadata_v,last_edited_overall_timestamp,unread_count,encrypted_chat_summary,encrypted_share_cta_text,encrypted_chat_tags,encrypted_follow_up_request_suggestions,encrypted_suggested_followup_message,encrypted_top_recommended_apps_for_chat,encrypted_recommendations,encrypted_active_focus_id,encrypted_focus_phase_state,encrypted_wellbeing_scores,encrypted_auto_speak_response,encrypted_chat_key,encrypted_icon,encrypted_category,encrypted_shared_short_url,is_private,is_shared,shared_encrypted_title,shared_encrypted_summary,shared_encrypted_share_cta_text,shared_encrypted_category,shared_encrypted_icon,shared_encrypted_image_bubbles,pinned,parent_id,creator_chat_id,is_sub_chat,budget_limit,budget_spent"
CHAT_METADATA_FIELDS_WITHOUT_METADATA_VERSION = ",".join(
    field for field in CHAT_METADATA_FIELDS.split(",") if field != "metadata_v"
)
CHAT_METADATA_FIELDS_WITHOUT_METADATA_VERSION_OR_OPTIONAL_SHARE_FLAGS = ",".join(
    field
    for field in CHAT_METADATA_FIELDS_WITHOUT_OPTIONAL_SHARE_FLAGS.split(",")
    if field != "metadata_v"
)
CHAT_LIST_ITEM_FIELDS = "id,hashed_team_id,chat_visibility,participant_user_hashes,participant_key_envelopes,encrypted_title,encrypted_slug,slug_lookup_hash,messages_v,title_v,metadata_v,unread_count,encrypted_chat_summary,encrypted_share_cta_text,encrypted_chat_tags,encrypted_auto_speak_response,encrypted_chat_key,encrypted_icon,encrypted_category,encrypted_shared_short_url,is_shared,is_private,share_pii,share_highlights,pinned,parent_id,creator_chat_id,is_sub_chat,budget_limit,budget_spent"

# Fallback field sets for when encrypted fields are not accessible due to permissions
CHAT_METADATA_FIELDS_FALLBACK = "id,hashed_user_id,hashed_team_id,chat_visibility,participant_user_hashes,participant_key_envelopes,encrypted_title,encrypted_slug,slug_lookup_hash,created_at,updated_at,messages_v,title_v,last_edited_overall_timestamp,unread_count,parent_id,creator_chat_id,is_sub_chat,budget_limit,budget_spent"
CHAT_LIST_ITEM_FIELDS_FALLBACK = "id,encrypted_title,encrypted_slug,slug_lookup_hash,unread_count,parent_id,creator_chat_id,is_sub_chat,budget_limit,budget_spent"
# The fields an access check reads from a fresh chat row: owner, Team, version and
# sub-chat parent. All are in CHAT_METADATA_FIELDS_FALLBACK, so they are readable
# wherever the full metadata read succeeds.
CHAT_ACCESS_FIELDS = "id,hashed_user_id,hashed_team_id,messages_v,is_sub_chat,parent_id"
CHAT_METADATA_FIELD_SETS = (
    CHAT_METADATA_FIELDS,
    CHAT_METADATA_FIELDS.replace(",title_is_manual", ""),
    CHAT_METADATA_FIELDS_WITHOUT_METADATA_VERSION,
    CHAT_METADATA_FIELDS_WITHOUT_OPTIONAL_SHARE_FLAGS,
    CHAT_METADATA_FIELDS_WITHOUT_METADATA_VERSION_OR_OPTIONAL_SHARE_FLAGS,
    CHAT_METADATA_FIELDS_FALLBACK,
)


# Fields required for get_core_chats_for_cache_warming from 'chats' collection
# NOTE: user_id is NOT stored in Directus (privacy by design - only hashed_user_id exists)
# The sync handler sets user_id from the authenticated user context since all synced chats belong to them
CORE_CHAT_FIELDS_FOR_WARMING = (
    "id,"
    "hashed_user_id,"
    "hashed_team_id,chat_visibility,participant_user_hashes,participant_key_envelopes,"
    "encrypted_title,"
    "encrypted_slug,"
    "slug_lookup_hash,"
    "encrypted_chat_key,"
    "created_at,"
    "updated_at,"
    "title_v,"
    "metadata_v,"
    "messages_v,"
    "archived_message_count,"
    "unread_count,"
    "encrypted_chat_summary,"
    "encrypted_share_cta_text,"
    "encrypted_chat_tags,"
    "encrypted_follow_up_request_suggestions,encrypted_suggested_followup_message,"
    "encrypted_top_recommended_apps_for_chat,"
    "encrypted_recommendations,"
    "encrypted_active_focus_id,"
    "encrypted_focus_phase_state,encrypted_wellbeing_scores,"
    "encrypted_auto_speak_response,"
    "encrypted_icon,"
    "encrypted_category,"
    "encrypted_shared_short_url,"
    "last_edited_overall_timestamp,"
    "pinned,"
    "is_shared,"  # CRITICAL: Include sharing fields so SettingsShared.svelte can filter shared chats after reload
    "is_private,"  # CRITICAL: Include sharing fields so SettingsShared.svelte can filter shared chats after reload
    "share_pii,"
    "share_highlights,"
    "parent_id,"
    "creator_chat_id,"
    "is_sub_chat,"
    "budget_limit,"
    "budget_spent"
)

# Fields required for get_full_chat_details_for_cache_warming from 'chats' collection
# NOTE: user_id is NOT stored in Directus (privacy by design - only hashed_user_id exists)
# The sync handler sets user_id from the authenticated user context since all synced chats belong to them
CHAT_FIELDS_FOR_FULL_WARMING = (
    "id,"
    "hashed_user_id,"
    "encrypted_title,"
    "encrypted_slug,"
    "slug_lookup_hash,"
    "encrypted_chat_key,"  # Needed for decryption
    "created_at,"
    "updated_at,"
    "title_v,"
    "metadata_v,"
    "messages_v,"
    "unread_count,"
    "encrypted_chat_summary,"
    "encrypted_share_cta_text,"
    "encrypted_chat_tags,"
    "encrypted_follow_up_request_suggestions,encrypted_suggested_followup_message,"
    "encrypted_top_recommended_apps_for_chat,"
    "encrypted_recommendations,"
    "encrypted_active_focus_id,"
    "encrypted_focus_phase_state,encrypted_wellbeing_scores,"
    "encrypted_auto_speak_response,"
    "encrypted_icon,"
    "encrypted_category,"
    "encrypted_shared_short_url,"
    "last_edited_overall_timestamp,"
    "pinned,"
    "is_shared,"  # CRITICAL: Include sharing fields so SettingsShared.svelte can filter shared chats after reload
    "is_private,"  # CRITICAL: Include sharing fields so SettingsShared.svelte can filter shared chats after reload
    "share_pii,"
    "share_highlights,"
    "parent_id,"
    "creator_chat_id,"
    "is_sub_chat,"
    "budget_limit,"
    "budget_spent"
)

# Fields for the new 'drafts' collection
DRAFT_FIELDS_FOR_WARMING = (
    "id," # draft_id
    "chat_id,"
    "hashed_user_id,"
    "encrypted_content,"
    "version,"
    "updated_at"
)

# Fields for messages based on backend/core/directus/schemas/messages.yml
MESSAGE_ALL_FIELDS = (
    "id,"
    "hashed_user_id,"
    "client_message_id,"
    "chat_id,"
    "encrypted_content,"
    "role," # Added role
    "encrypted_sender_name," # Added encrypted sender name
    "encrypted_category," # Added encrypted category
    "encrypted_model_name," # Added encrypted model name
    "encrypted_thinking_content," # Added encrypted thinking content (assistant only)
    "encrypted_thinking_signature," # Added encrypted thinking signature (assistant only)
    "has_thinking," # Added thinking metadata flag
    "thinking_token_count," # Added thinking token count
    "encrypted_pii_mappings," # Encrypted PII placeholder-to-original mappings (user messages only)
    "queue_revision,"
    "queue_dispatch_status,queue_dispatch_task_id,queue_dispatch_mode,queue_pause_reason,"
    "user_message_id," # ID of the user message that triggered this system message (system messages only)
    # "sender_name," # Removed as per user feedback and to avoid permission issues
    "created_at"
)

# Fallback message fields for environments where thinking metadata fields are not permitted.
# This avoids hard failures during login sync if Directus roles have not been updated yet.
MESSAGE_FIELDS_NO_THINKING = (
    "id,"
    "hashed_user_id,"
    "client_message_id,"
    "chat_id,"
    "encrypted_content,"
    "role,"
    "encrypted_sender_name,"
    "encrypted_category,"
    "encrypted_model_name,"
    "created_at"
)

# Minimal fields for basic message existence checks (avoids permission issues with encrypted fields)
MESSAGE_BASIC_FIELDS = (
    "id,"
    "chat_id,"
    "created_at"
)

class ChatMethods:
    def __init__(self, directus_service_instance: 'DirectusService'):
        self.directus_service = directus_service_instance
        # encryption_service and cache can be accessed via self.directus_service if needed

    async def get_chat_activity_candidates(self, user_id: str, team_id: str | None = None) -> List[Dict[str, Any]]:
        """Minimal owned IDs and ancestry for a client activity census; no ciphertext."""
        params = {"fields": "id,parent_id,is_sub_chat,hashed_team_id,chat_visibility,participant_user_hashes,participant_key_envelopes,encrypted_chat_key", "limit": -1}
        if team_id:
            params["filter[hashed_team_id][_eq]"] = hashlib.sha256(team_id.encode()).hexdigest()
        else:
            params["filter[hashed_user_id][_eq]"] = hashlib.sha256(user_id.encode()).hexdigest()
            params["filter[hashed_team_id][_null]"] = True
        rows = await self.directus_service.get_items("chats", params=params, admin_required=True, no_cache=True)
        if not isinstance(rows, list):
            raise RuntimeError("Chat activity metadata unavailable")
        return await filter_direct_chat_metadata(self.directus_service, rows, user_id, team_id)

    async def get_user_chat_count(self, user_id: str, team_id: str | None = None) -> int:
        """
        Returns the total number of chats for a user from Directus.
        Uses aggregate count query for efficiency (no row data transferred).
        """
        hashed_user_id = hashlib.sha256(user_id.encode()).hexdigest()
        params = {
            'aggregate[count]': '*',
        }
        if team_id:
            params['filter[hashed_team_id][_eq]'] = hashlib.sha256(team_id.encode()).hexdigest()
        else:
            params['filter[hashed_user_id][_eq]'] = hashed_user_id
            params['filter[hashed_team_id][_null]'] = True
        try:
            if team_id:
                # Team-wide aggregate counts include private direct chats. Count
                # only the caller's visible records for pagination and activity.
                return len(await self.get_chat_activity_candidates(user_id, team_id))
            response = await self.directus_service.get_items('chats', params=params, no_cache=True, admin_required=True)
            if response and isinstance(response, list) and len(response) > 0:
                count = response[0].get('count', 0)
                return int(count)
            return 0
        except Exception as e:
            logger.error(f"Error getting chat count for user {user_id[:8]}...: {e}", exc_info=True)
            return 0

    async def get_chat_list_item_data_from_db(self, chat_id: str) -> Optional[Dict[str, Any]]:
        """
        Fetches the specific fields required for a chat list item directly from Directus.
        This is a fallback for when cache is inconsistent.
        """
        logger.info(f"DB Fallback: Fetching chat list item data for chat_id: {chat_id}")
        params = {
            'filter[id][_eq]': chat_id,
            'fields': CHAT_LIST_ITEM_FIELDS,
            'limit': 1
        }
        try:
            response = await self.directus_service.get_items('chats', params=params, no_cache=True)
            if response and isinstance(response, list) and len(response) > 0:
                # This legacy personal sync fallback has no caller identity for
                # participant projection. Never return a direct chat's wrapper map.
                if is_direct_chat(response[0]):
                    return None
                logger.info(f"DB Fallback: Successfully fetched list item data for chat {chat_id}")
                return response[0]
            else:
                logger.warning(f"DB Fallback: Chat list item data not found for chat_id: {chat_id}")
                return None
        except Exception as e:
            logger.error(f"DB Fallback: Error fetching chat list item data for {chat_id}: {e}", exc_info=True)
            return None

    async def get_chat_metadata(
        self, chat_id: str, admin_required: bool = False, fields: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        """
        Fetches metadata for a specific chat from Directus, excluding content.
        
        Args:
            chat_id: The chat ID (must be a valid UUID format for Directus queries)
            fields: Read only these fields (one attempt) instead of the full
                metadata field sets; for checks that need a few fields of a fresh row.
            
        Returns:
            Chat metadata dict if found, None otherwise
        """
        from backend.shared.python_utils import read_callers

        read_callers.count("chat_metadata")
        # Validate chat_id is a UUID format before querying Directus
        # Static public-chat IDs are not stored in Directus.
        import re
        uuid_pattern = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', re.IGNORECASE)
        if not uuid_pattern.match(chat_id):
            logger.debug(f"Skipping Directus query for non-UUID chat_id: {chat_id} (likely a demo/placeholder chat)")
            return None
        
        logger.info(f"Fetching chat metadata for chat_id: {chat_id}")
        base_params = {
            'filter[id][_eq]': chat_id,
            'limit': 1
        }
        try:
            response = None
            for field_set in ((fields,) if fields else CHAT_METADATA_FIELD_SETS):
                params = dict(base_params)
                params['fields'] = field_set
                response = await self.directus_service.get_items(
                    'chats',
                    params=params,
                    no_cache=True,
                    return_none_on_403=True,
                    admin_required=admin_required,
                )
                if response is not None:
                    break
            if response and isinstance(response, list) and len(response) > 0:
                logger.info(f"Successfully fetched metadata for chat {chat_id}")
                return response[0]
            else:
                logger.warning(f"Chat metadata not found for chat_id: {chat_id}")
                return None
        except Exception as e:
            logger.error(f"Error fetching chat metadata for {chat_id}: {e}", exc_info=True)
            return None

    async def get_chats_metadata_batch(
        self,
        chat_ids: List[str],
        admin_required: bool = False,
        concurrency: int = 4,
    ) -> Dict[str, Dict[str, Any]]:
        """
        Fetches metadata for multiple chats using a Directus JSON _in filter.

        Returns a dict mapping chat_id -> metadata dict in input order. Missing
        chats are omitted. Chunks are read concurrently (bounded by
        ``concurrency``) so a 100-chat startup fence costs one round trip per
        wave instead of four sequential reads. A field-level 403 on any chunk
        retries the whole set with the next, narrower field set.
        """
        import re
        uuid_pattern = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', re.IGNORECASE)
        valid_ids = list(dict.fromkeys(
            cid for cid in chat_ids if isinstance(cid, str) and uuid_pattern.match(cid)
        ))
        if not valid_ids:
            return {}

        logger.info(f"Batch fetching chat metadata for {len(valid_ids)} chats")
        chunk_size = 25
        chunks = [valid_ids[index:index + chunk_size] for index in range(0, len(valid_ids), chunk_size)]
        semaphore = asyncio.Semaphore(max(1, concurrency))

        async def fetch_chunk(chunk: List[str], fields: str) -> Any:
            async with semaphore:
                return await self.directus_service.get_items(
                    'chats',
                    params={
                        'filter': {'id': {'_in': chunk}},
                        'fields': fields,
                        'limit': len(chunk)
                    },
                    no_cache=True,
                    return_none_on_403=True,
                    admin_required=admin_required,
                )

        try:
            for fields in CHAT_METADATA_FIELD_SETS:
                # Settle every chunk before inspecting results so no read is left
                # running unobserved when one chunk fails.
                responses = await asyncio.gather(
                    *(fetch_chunk(chunk, fields) for chunk in chunks),
                    return_exceptions=True,
                )
                for response in responses:
                    if isinstance(response, BaseException):
                        raise response
                if any(response is None for response in responses):
                    continue

                rows_by_id: Dict[str, Dict[str, Any]] = {}
                for response in responses:
                    if isinstance(response, list):
                        rows_by_id.update({item['id']: item for item in response if 'id' in item})
                result = {chat_id: rows_by_id[chat_id] for chat_id in valid_ids if chat_id in rows_by_id}
                logger.info(f"Batch fetched metadata for {len(result)}/{len(valid_ids)} chats")
                return result

            return {}
        except Exception as e:
            logger.error(f"Error batch fetching chat metadata for {len(valid_ids)} chats: {e}", exc_info=True)
            return {}

    async def check_chat_ownership(
        self, chat_id: str, user_id: str,
        *, authoritative_metadata: Optional[Dict[str, Any]] = None,
    ) -> bool:
        """
        Checks if a user owns a chat by comparing hashed_user_id.
        Optimized to use cache first, falling back to Directus only if necessary.
        
        Args:
            chat_id: The chat ID to check
            user_id: The user ID to verify ownership
            
        Returns:
            True if the user owns the chat, False otherwise
        """
        try:
            if authoritative_metadata is not None:
                # Only a fresh Directus row fetched for this exact chat in the
                # same request may replace the ownership read. A mismatched row
                # fails closed instead of granting access or consulting cache.
                if authoritative_metadata.get('id') != chat_id:
                    return False
                authoritative = authoritative_metadata
            else:
                authoritative = await self.get_chat_metadata(chat_id, admin_required=True)
            if authoritative is None:
                return False
            if is_direct_chat(authoritative):
                return False
            if authoritative_metadata is not None:
                # This fresh Directus row is stronger than a possibly stale
                # sorted-set membership. Require its persisted owner hash.
                return authoritative.get('hashed_user_id') == hashlib.sha256(user_id.encode()).hexdigest()
            # 1. Try cache first (most efficient)
            # If the chat_id is in the user's sorted set, they definitely own it.
            cache_exists = await self.directus_service.cache.check_chat_exists_for_user(user_id, chat_id)
            if cache_exists:
                logger.debug(f"Ownership check CACHE HIT for chat {chat_id}, user {user_id}: True")
                return True
            
            # 2. If not in cache, check whether the cache is primed for logging.
            # A primed-but-missing cache is still a cache miss for newly-created
            # chats because persistence can win the race before the chat-list
            # cache is updated. Always fall back to Directus before rejecting.
            is_primed = await self.directus_service.cache.is_user_cache_primed(user_id)
            if is_primed:
                logger.debug(f"Ownership check CACHE MISS (primed but missing) for chat {chat_id}, user {user_id}. Falling back to DB.")
            
            # 3. Cache miss or not primed: Fallback to Directus (DB hit)
            logger.info(f"Ownership check CACHE MISS for chat {chat_id}, user {user_id}. Falling back to DB.")
            # The direct-chat guard already fetched this exact chat from
            # Directus in this call. Reuse that fresh row for the owner check.
            chat_metadata = authoritative
            if not chat_metadata:
                logger.warning(f"Chat {chat_id} not found when checking ownership for user {user_id}")
                return False
            if is_direct_chat(chat_metadata):
                return False  # Direct chat creator/admin status grants no access.
            
            # Get hashed_user_id from chat metadata
            chat_hashed_user_id = chat_metadata.get('hashed_user_id')
            if not chat_hashed_user_id:
                logger.warning(f"Chat {chat_id} has no hashed_user_id field")
                return False
            
            # Hash the provided user_id and compare
            user_hashed_id = hashlib.sha256(user_id.encode()).hexdigest()
            is_owner = chat_hashed_user_id == user_hashed_id
            
            logger.debug(f"Ownership check (DB fallback) for chat {chat_id}, user {user_id}: {is_owner}")
            return is_owner
            
        except Exception as e:
            logger.error(f"Error checking chat ownership for chat {chat_id}, user {user_id}: {e}", exc_info=True)
            return False

    async def get_user_chats_metadata(
        self,
        user_id: str,
        limit: int = 100,
        offset: int = 0,
        sort: str = "-pinned,-updated_at",
        admin_required: bool = False,
        team_id: str | None = None,
    ) -> List[Dict[str, Any]]:
        """
        Fetches metadata for all chats belonging to a user from Directus, excluding content.
        Uses hashed_user_id for filtering (privacy by design - raw user_id is never stored in Directus).
        """
        logger.info(f"Fetching chat metadata list for user_id: {user_id}, limit: {limit}, offset: {offset}")
        # Hash the user_id for privacy-preserving lookup
        hashed_user_id = hashlib.sha256(user_id.encode()).hexdigest()
        params = {
            'fields': CHAT_METADATA_FIELDS,
            'limit': limit,
            'offset': offset,
            'sort': sort
        }
        if team_id:
            params['filter[hashed_team_id][_eq]'] = hashlib.sha256(team_id.encode()).hexdigest()
            params['limit'] = -1
            params['offset'] = 0
        else:
            params['filter[hashed_user_id][_eq]'] = hashed_user_id
            params['filter[hashed_team_id][_null]'] = True
        try:
            response = await self.directus_service.get_items(
                'chats',
                params=params,
                admin_required=admin_required,
            )
            if response and isinstance(response, list):
                logger.info(f"Successfully fetched {len(response)} chat metadata items for user {user_id}")
                visible = await filter_direct_chat_metadata(self.directus_service, response, user_id, team_id)
                return visible[offset:offset + limit] if team_id else visible
            else:
                logger.warning(f"No chat metadata found or unexpected response for user_id: {user_id}")
                return []
        except Exception as e:
            logger.error(f"Error fetching user chats metadata for {user_id}: {e}", exc_info=True)
            return []

    async def update_chat_metadata(self, chat_id: str, data: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """
        Updates metadata for a specific chat in Directus.
        Requires 'basedOnVersion' in the data payload for optimistic concurrency control.
        Increments the '_version' field on successful update.
        """
        _validate_no_vault_ciphertext_for_chat_fields(f"Chat {chat_id}", data)
        validate_encrypted_slug_metadata(data, record_label="Chat")
        logger.info(
            f"Attempting to update chat metadata for chat_id: {chat_id} "
            f"with field_keys={sorted(data.keys()) if isinstance(data, dict) else []}"
        )
        based_on_version = data.pop('basedOnVersion', None)
        if based_on_version is None:
            logger.error(f"Update rejected for chat {chat_id}: 'basedOnVersion' is missing.")
            return None

        try:
            current_metadata = await self.get_chat_metadata(chat_id) # Use self.get_chat_metadata
            if not current_metadata:
                logger.error(f"Update rejected for chat {chat_id}: Chat not found.")
                return None
            if is_direct_chat(current_metadata) or any(field in data for field in DIRECT_FIELDS):
                # Direct identity/key material is immutable; ordinary metadata
                # updates cannot convert the chat or replace its participants.
                return None
            current_version = current_metadata.get('_version')
            if current_version is None:
                 logger.error(f"Update rejected for chat {chat_id}: Server version (_version) is missing.")
                 return None
            if based_on_version != current_version:
                logger.error(f"Version conflict for chat {chat_id}. Client: {based_on_version}, Server: {current_version}")
                return None
            await self._ensure_chat_slug_lookup_available(
                data.get('slug_lookup_hash'),
                hashed_user_id=current_metadata.get('hashed_user_id'),
                hashed_team_id=current_metadata.get('hashed_team_id'),
                exclude_chat_id=chat_id,
            )

            update_payload = data.copy()
            update_payload['_version'] = current_version + 1
            allowed_update_fields = {f for f in CHAT_METADATA_FIELDS.split(',') if f not in ['id', 'user_id', 'created_at']}
            update_payload = {k: v for k, v in update_payload.items() if k in allowed_update_fields or k == '_version'}

            updated_item_data = await self.directus_service.update_item('chats', chat_id, update_payload)
            if updated_item_data:
                logger.info(f"Successfully updated chat metadata for {chat_id}. New version: {updated_item_data.get('_version')}")
                return updated_item_data
            else:
                if is_slug_unique_violation(getattr(self.directus_service, "last_update_error", None)):
                    raise DuplicateObjectSlugError("Chat slug already exists in this workspace")
                logger.error(f"Failed to update chat metadata for {chat_id} after version check.")
                return None
        except Exception as e:
            logger.error(f"Error updating chat metadata for {chat_id}: {e}", exc_info=True)
            return None

    async def create_chat_in_directus(self, chat_metadata: Dict[str, Any]) -> tuple[Optional[Dict[str, Any]], bool]:
        """
        Create a chat record in Directus using an upsert pattern.
        
        Tries to INSERT first. On duplicate key (race condition where another task already
        created the chat), falls back to PATCH with any non-empty fields from the payload.
        This eliminates the "duplicate key violates unique constraint" errors from the DB logs
        and ensures metadata from the second task (e.g., encrypted_chat_key) is not lost.
        
        Returns:
            tuple[Optional[Dict], bool]: 
                - (created_data, False) on success (created)
                - (updated_data, True) if chat already existed and was updated (upsert fallback)
                - (None, True) if chat already exists but update was unnecessary
                - (None, False) on other failures
        """
        chat_id_val = chat_metadata.get('id')
        if is_direct_chat(chat_metadata):
            validate_direct_chat_metadata(chat_metadata)
        elif any(field in chat_metadata for field in ("participant_user_hashes", "participant_key_envelopes")):
            raise ValueError("Participant fields require a direct chat")
        _validate_no_vault_ciphertext_for_chat_fields(f"Chat {chat_id_val or 'unknown'}", chat_metadata)
        validate_encrypted_slug_metadata(chat_metadata, record_label="Chat")
        await self._ensure_chat_slug_lookup_available(
            chat_metadata.get('slug_lookup_hash'),
            hashed_user_id=chat_metadata.get('hashed_user_id'),
            hashed_team_id=chat_metadata.get('hashed_team_id'),
            exclude_chat_id=chat_id_val,
        )
        try:
            logger.info(f"Creating chat in Directus: {chat_id_val}")
            success, result_data = await self.directus_service.create_item('chats', chat_metadata)
            if success and result_data:
                logger.info(f"Chat created in Directus: {result_data.get('id')}")
                await self._ensure_chat_key_wrapper_from_metadata(result_data)
                if chat_id_val:
                    await self.directus_service.cache.delete(f"chat:{chat_id_val}:metadata")
                
                # Update Global Stats (Incremental)
                try:
                    if not await is_test_account_hash(
                        self.directus_service.cache, chat_metadata.get("hashed_user_id")
                    ):
                        await self.directus_service.cache.increment_stat("chats_created")
                except Exception as stats_err:
                    logger.error(f"Error updating global stats after chat creation: {stats_err}")
                    
                return result_data, False
            else:
                if is_slug_unique_violation(result_data):
                    raise DuplicateObjectSlugError("Chat slug already exists in this workspace")
                # Check if this is a duplicate key error (race condition - chat was created by another task)
                # This happens when two tasks check "chat exists?" -> both get False -> both try to create
                # Directus may return the error in different formats depending on the DB driver:
                #   - Directus-wrapped: "RECORD_NOT_UNIQUE" in the error text
                #   - Raw PostgreSQL: "duplicate key value violates unique constraint" in the error text
                is_duplicate = False
                if isinstance(result_data, dict):
                    error_text = result_data.get('text', '')
                    error_text_lower = error_text.lower()
                    if (
                        'RECORD_NOT_UNIQUE' in error_text
                        or 'duplicate key' in error_text_lower
                        or 'has to be unique' in error_text_lower
                    ):
                        is_duplicate = True
                
                if is_duplicate and chat_id_val:
                    existing_metadata = await self.get_chat_metadata(chat_id_val, admin_required=True)
                    if is_direct_chat(existing_metadata) or is_direct_chat(chat_metadata):
                        # A conflicting create cannot replace a direct chat's
                        # participants, wrappers, or workspace identity.
                        return None, True
                    # UPSERT FALLBACK: Chat already exists — update it with any meaningful fields
                    # from the payload that the existing record might be missing.
                    # Exclude 'id' and 'created_at' since those are immutable.
                    fields_to_update = {
                        k: v for k, v in chat_metadata.items()
                        if k not in ('id', 'created_at') and v is not None and v != '' and v != 0
                    }

                    # IMMUTABILITY GUARD: encrypted_chat_key must never be overwritten once set.
                    # Without this, a concurrent task from another device can replace the original
                    # key, making all previously encrypted messages permanently undecryptable.
                    # See: docs/architecture/encryption-key-immutability
                    if 'encrypted_chat_key' in fields_to_update:
                        try:
                            existing = await self.directus_service.get_items('chats', params={
                                'filter[id][_eq]': chat_id_val,
                                'fields': 'encrypted_chat_key',
                                'limit': 1
                            }, admin_required=True)
                            if existing and existing[0].get('encrypted_chat_key'):
                                existing_key = existing[0]['encrypted_chat_key']
                                incoming_key = fields_to_update.get('encrypted_chat_key')
                                if incoming_key == existing_key:
                                    # Keys match — metadata was encrypted with the correct key.
                                    # Just skip the redundant key write, allow metadata through.
                                    # This is the normal case when persist_new_chat_message and
                                    # persist_encrypted_chat_metadata race to create the same chat.
                                    fields_to_update.pop('encrypted_chat_key', None)
                                    logger.debug(
                                        f"[CHAT_KEY_MATCH] Upsert for chat {chat_id_val}: "
                                        f"incoming key matches existing. Allowing metadata fields."
                                    )
                                else:
                                    # Different key — block key AND metadata encrypted with wrong key
                                    logger.warning(
                                        f"[CHAT_KEY_IMMUTABLE] Upsert for chat {chat_id_val}: "
                                        f"existing encrypted_chat_key found with DIFFERENT incoming key. "
                                        f"Blocking overwrite to preserve message decryptability."
                                    )
                                    fields_to_update.pop('encrypted_chat_key', None)
                                    # Also block metadata encrypted with the wrong key
                                    rejected = []
                                    for field in ('encrypted_title', 'encrypted_icon', 'encrypted_category'):
                                        if field in fields_to_update:
                                            rejected.append(field)
                                            fields_to_update.pop(field)
                                    if rejected:
                                        logger.warning(
                                            f"[CHAT_KEY_IMMUTABLE] Also blocked metadata fields "
                                            f"encrypted with rejected key: {rejected}"
                                        )
                        except Exception as key_check_err:
                            logger.error(
                                f"Failed to check existing chat key for {chat_id_val}: {key_check_err}. "
                                f"Removing encrypted_chat_key from upsert as safety measure."
                            )
                            fields_to_update.pop('encrypted_chat_key', None)

                    if fields_to_update:
                        logger.info(
                            f"Chat {chat_id_val} already exists (race condition). "
                            f"Upserting with fields: {list(fields_to_update.keys())}"
                        )
                        try:
                            updated_data = await self.directus_service.update_item(
                                'chats', chat_id_val, fields_to_update
                            )
                            if updated_data:
                                await self._ensure_chat_key_wrapper_from_metadata(updated_data)
                                await self.directus_service.cache.delete(f"chat:{chat_id_val}:metadata")
                                return updated_data, True
                        except Exception as update_err:
                            logger.warning(
                                f"Upsert fallback update failed for chat {chat_id_val}: {update_err}. "
                                f"Chat exists, proceeding with message creation."
                            )
                    else:
                        logger.info(
                            f"Chat {chat_id_val} already exists (race condition). "
                            f"No additional fields to update. Proceeding with message creation."
                        )
                    
                    return None, True
                
                if not is_duplicate:
                    logger.error(f"Failed to create chat in Directus for {chat_id_val}. Details: {result_data}")
                
                return None, is_duplicate
        except DuplicateObjectSlugError:
            raise
        except Exception as e:
            logger.error(f"Error creating chat in Directus: {e}", exc_info=True)
            return None, False

    async def _ensure_chat_slug_lookup_available(
        self,
        slug_lookup_hash: str | None,
        *,
        hashed_user_id: str | None,
        hashed_team_id: str | None,
        exclude_chat_id: str | None = None,
    ) -> None:
        if not slug_lookup_hash:
            return
        terms: list[dict[str, Any]] = [{"slug_lookup_hash": {"_eq": slug_lookup_hash}}]
        if hashed_team_id:
            terms.extend([
                {"hashed_team_id": {"_eq": hashed_team_id}},
                {"hashed_user_id": {"_null": True}},
            ])
        elif hashed_user_id:
            terms.extend([
                {"hashed_user_id": {"_eq": hashed_user_id}},
                {"hashed_team_id": {"_null": True}},
            ])
        else:
            raise ValueError("Chat slug lookup requires owner or team scope")
        if exclude_chat_id:
            terms.append({"id": {"_neq": exclude_chat_id}})
        rows = await self.directus_service.get_items(
            'chats',
            params={"filter": {"_and": terms}, "fields": "id", "limit": 1},
            no_cache=True,
            admin_required=True,
        )
        if rows and isinstance(rows, list):
            raise DuplicateObjectSlugError("Chat slug already exists in this workspace")

    async def _ensure_chat_key_wrapper_from_metadata(self, chat_metadata: Dict[str, Any]) -> None:
        if is_direct_chat(chat_metadata):
            return  # No Team-wide key wrapper exists for a direct chat.
        encrypted_chat_key = chat_metadata.get("encrypted_chat_key")
        chat_id = chat_metadata.get("id")
        hashed_user_id = chat_metadata.get("hashed_user_id")
        hashed_team_id = chat_metadata.get("hashed_team_id")
        if not chat_id or not encrypted_chat_key or (not hashed_team_id and not hashed_user_id):
            return
        try:
            if hashed_team_id:
                await self.directus_service.chat_key_wrapper.ensure_team_wrapper_for_chat(
                    chat_id=str(chat_id),
                    hashed_team_id=str(hashed_team_id),
                    encrypted_chat_key=str(encrypted_chat_key),
                    team_key_epoch=int(chat_metadata.get("team_key_epoch") or 1),
                )
            else:
                await self.directus_service.chat_key_wrapper.ensure_master_wrapper_for_chat(
                    chat_id=str(chat_id),
                    hashed_user_id=str(hashed_user_id),
                    encrypted_chat_key=str(encrypted_chat_key),
                )
        except Exception as wrapper_error:
            logger.warning(
                "Failed to ensure chat key wrapper for chat %s: %s",
                chat_id,
                wrapper_error,
                exc_info=True,
            )

    async def message_exists_by_client_message_id(self, client_message_id: str) -> bool:
        """
        Check if a message with the given client_message_id already exists in Directus.
        
        This is used for idempotency checking to prevent duplicate messages from being created
        due to race conditions (e.g., duplicate requests from cached webapp on mobile devices).
        
        Args:
            client_message_id: The client-generated unique message identifier
            
        Returns:
            True if message already exists, False otherwise
        """
        try:
            # CRITICAL FIX: Use get_items instead of fetch_items (which doesn't exist)
            # get_items returns a list directly, not a (success, result) tuple
            result = await self.directus_service.get_items(
                collection='messages',
                params={
                    "filter": {"client_message_id": {"_eq": client_message_id}},
                    "limit": 1,
                    "fields": ["id", "client_message_id"]  # Only fetch minimal fields
                }
            )
            
            if result and len(result) > 0:
                # Message already exists
                logger.info(
                    f"[IDEMPOTENCY_CHECK] Message with client_message_id={client_message_id} "
                    f"already exists in Directus (id: {result[0].get('id')})"
                )
                return True
            
            return False
            
        except Exception as e:
            logger.error(
                f"[IDEMPOTENCY_CHECK] Error checking for existing message {client_message_id}: {e}",
                exc_info=True
            )
            # On error, return False to allow message creation to proceed
            # (the unique constraint will catch duplicates if this check failed)
            return False

    async def create_message_in_directus(self, message_data: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """
        Create a message record in Directus.
        Validates that encrypted_content is valid base64 before storing.
        
        CRITICAL: This method MUST ONLY accept client-encrypted messages (encrypted with chat-specific key).
        Vault-encrypted messages should NEVER reach this point - they violate zero-knowledge architecture.
        """
        chat_id_val = message_data.get('chat_id')
        # Check both 'id' and 'message_id' for the client-side ID
        message_id = message_data.get("id") or message_data.get("message_id")
        encrypted_content = message_data.get("encrypted_content")
        role = message_data.get("role", "user")
        _validate_no_vault_ciphertext_for_chat_fields(f"Message {message_id}", message_data)
        _validate_client_encrypted_message_content(str(message_id), str(encrypted_content or ""))

        try:
            # IDEMPOTENCY FIX: Generate a deterministic UUID for the Primary Key 'id' field
            # based on the client_message_id. This ensures that even if the unique constraint 
            # on client_message_id is missing in the database, the Primary Key constraint 
            # will prevent duplicate messages.
            import uuid
            # Use namespace UUID for deterministic generation
            NAMESPACE_OPENMATES_MESSAGE = uuid.UUID('6ba7b810-9dad-11d1-80b4-00c04fd430c8') # DNS namespace as base
            deterministic_id = str(uuid.uuid5(NAMESPACE_OPENMATES_MESSAGE, message_id))

            logger.info(f"Attempting to create message in Directus for chat: {chat_id_val}, role: {role}, id: {deterministic_id}")
            payload_to_directus = {
                "id": deterministic_id, # Deterministic PK to prevent duplicates
                "client_message_id": message_id,
                "chat_id": chat_id_val,
                "hashed_user_id": message_data.get("hashed_user_id"),
                "role": role,
                "encrypted_sender_name": message_data.get("encrypted_sender_name"),
                "encrypted_category": message_data.get("encrypted_category"),
                "encrypted_model_name": message_data.get("encrypted_model_name"),
                "encrypted_thinking_content": message_data.get("encrypted_thinking_content"),
                "encrypted_thinking_signature": message_data.get("encrypted_thinking_signature"),
                "has_thinking": message_data.get("has_thinking"),
                "thinking_token_count": message_data.get("thinking_token_count"),
                "encrypted_pii_mappings": message_data.get("encrypted_pii_mappings"),
                "user_message_id": message_data.get("user_message_id"),  # Links system message to triggering user message
                "encrypted_content": encrypted_content,
                "queue_revision": message_data.get("queue_revision", 1),
                "created_at": message_data.get("created_at"),
            }
            payload_to_directus = {k: v for k, v in payload_to_directus.items() if v is not None}
            success, result_data = await self.directus_service.create_item('messages', payload_to_directus)
            
            if success and result_data:
                logger.info(f"✅ Message created in Directus. Directus ID: {result_data.get('id')}, Client Message ID: {result_data.get('client_message_id')}")
                if chat_id_val:
                    await self.directus_service.cache.delete(f"chat:{chat_id_val}:messages")
                
                # Update Global Stats (Incremental)
                try:
                    if not await is_test_account_hash(
                        self.directus_service.cache, message_data.get("hashed_user_id")
                    ):
                        await self.directus_service.cache.increment_stat("messages_sent")
                except Exception as stats_err:
                    logger.error(f"Error updating global stats after message creation: {stats_err}")
                    
                return result_data
            else:
                # Check for duplicate key error (RECORD_NOT_UNIQUE or raw PostgreSQL duplicate key)
                is_duplicate_msg = False
                if isinstance(result_data, dict):
                    error_text = str(result_data.get('text', ''))
                    if 'RECORD_NOT_UNIQUE' in error_text or 'duplicate key' in error_text.lower():
                        is_duplicate_msg = True
                
                if is_duplicate_msg:
                    logger.info(
                        f"Message {message_id} already exists in Directus (duplicate key). "
                        f"Treating as success for chat {chat_id_val}."
                    )
                    # Return a dict with the ID to indicate "success" (already exists)
                    return {"id": deterministic_id, "client_message_id": message_id}
                
                logger.error(f"Failed to create message in Directus for chat {chat_id_val}. Details: {result_data}")
                return None
        except Exception as e:
            logger.error(f"Error creating message in Directus: {e}", exc_info=True)
            return None

    async def revise_queued_message_ciphertext(
        self, chat_id: str, user_id: str, message_id: str,
        encrypted_content: Optional[str], encrypted_pii_mappings: Optional[str],
        expected_revision: int, *, queue_mode: str = "follow_up",
        hashed_team_id: Optional[str] = None, stage_token: Optional[str] = None,
        recovery_preflight_id: Optional[str] = None,
        recovery_task_id: Optional[str] = None,
        expected_inference_commitment: Optional[str] = None,
        next_inference_commitment: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Stage client ciphertext without exposing it to sync before queue CAS."""
        if encrypted_content is not None:
            _validate_client_encrypted_message_content(message_id, encrypted_content)
        if encrypted_pii_mappings is not None:
            _validate_client_encrypted_message_content(message_id, encrypted_pii_mappings)
        if queue_mode not in {"steer", "follow_up"}:
            raise ValueError("Invalid queued message mode")
        if type(expected_revision) is not int or expected_revision < 1:
            raise ValueError("Invalid queued message revision")
        if stage_token is None:
            stage_token = secrets.token_hex(16)
        return await self._queued_revision_transaction(
            "revise_queued_message_ciphertext", chat_id, user_id, message_id,
            expected_revision, stage_token, hashed_team_id=hashed_team_id,
            encrypted_content=encrypted_content,
            encrypted_pii_mappings=encrypted_pii_mappings,
            queue_mode=queue_mode,
            recovery_preflight_id=recovery_preflight_id,
            recovery_task_id=recovery_task_id,
            expected_inference_commitment=expected_inference_commitment,
            next_inference_commitment=next_inference_commitment,
        )

    async def restore_queued_message_ciphertext(
        self, chat_id: str, user_id: str, message_id: str,
        expected_revision: int, stage_token: str, *,
        hashed_team_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Discard unpublished bytes after a failed Redis CAS."""
        return await self._queued_revision_transaction(
            "abort_queued_message_revision", chat_id, user_id, message_id,
            expected_revision, stage_token, hashed_team_id=hashed_team_id,
        )

    async def commit_queued_message_revision(
        self, chat_id: str, user_id: str, message_id: str,
        expected_revision: int, stage_token: str, *,
        hashed_team_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Publish staged bytes after the exact Redis queue CAS succeeds."""
        return await self._queued_revision_transaction(
            "commit_queued_message_revision", chat_id, user_id, message_id,
            expected_revision, stage_token, hashed_team_id=hashed_team_id,
        )

    async def _queued_revision_transaction(
        self, operation: str, chat_id: str, user_id: str, message_id: str,
        expected_revision: int, stage_token: str, *,
        hashed_team_id: Optional[str], **extra: Any,
    ) -> Dict[str, Any]:
        if type(expected_revision) is not int or expected_revision < 1:
            raise ValueError("Invalid queued message revision")
        if not isinstance(stage_token, str) or len(stage_token) != 32 or any(
            character not in "0123456789abcdef" for character in stage_token
        ):
            raise ValueError("Invalid queued message stage token")
        from backend.core.api.app.services.chat_recovery_service import (
            ChatRecoveryProtocolError, ChatRecoveryService,
        )

        body = {
            "protocol_version": 1,
            "chat_id": chat_id,
            "message_id": message_id,
            "hashed_user_id": hashlib.sha256(user_id.encode("utf-8")).hexdigest(),
            "hashed_team_id": hashed_team_id,
            "expected_revision": expected_revision,
            "stage_token": stage_token,
            **extra,
        }
        try:
            result = await ChatRecoveryService(self.directus_service).execute(
                operation, body,
            )
        except ChatRecoveryProtocolError as exc:
            logger.warning("Queued ciphertext revision rejected: code=%s", exc.code)
            return {"status": "error", "code": exc.code}
        except Exception:
            logger.exception("Queued ciphertext revision transaction failed")
            return {"status": "error"}
        if result.get("status") == "updated":
            try:
                await self.directus_service.cache.delete(f"chat:{chat_id}:messages")
            except Exception:
                logger.warning("Could not invalidate message read cache for queued revision %s", message_id)
        return result

    async def mark_queued_message_started(
        self, chat_id: str, user_id: str, message_id: str,
        queue_revision: int, task_id: str, mode: str, *,
        hashed_team_id: Optional[str] = None,
        recovery_preflight_id: Optional[str] = None,
        recovery_task_id: Optional[str] = None,
        expected_inference_commitment: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Durably admit one queued user message to its AI run exactly once."""
        if mode not in {"steer", "follow_up"}:
            raise ValueError("Invalid queued dispatch mode")
        if not isinstance(queue_revision, int) or queue_revision < 1:
            raise ValueError("Invalid queued message revision")
        from backend.core.api.app.services.chat_recovery_service import (
            ChatRecoveryProtocolError, ChatRecoveryService,
        )
        try:
            result = await ChatRecoveryService(self.directus_service).execute(
                "mark_queued_message_started", {
                    "protocol_version": 1,
                    "chat_id": chat_id,
                    "message_id": message_id,
                    "hashed_user_id": hashlib.sha256(user_id.encode("utf-8")).hexdigest(),
                    "hashed_team_id": hashed_team_id,
                    "queue_revision": queue_revision,
                    "task_id": task_id,
                    "mode": mode,
                    "recovery_preflight_id": recovery_preflight_id,
                    "recovery_task_id": recovery_task_id,
                    "expected_inference_commitment": expected_inference_commitment,
                },
            )
        except ChatRecoveryProtocolError as exc:
            logger.warning("Queued dispatch persistence rejected: code=%s", exc.code)
            return {"status": "error", "code": exc.code}
        except Exception:
            logger.exception("Queued dispatch persistence failed")
            return {"status": "error"}
        if result.get("status") == "started":
            try:
                await self.directus_service.cache.delete(f"chat:{chat_id}:messages")
            except Exception:
                logger.warning("Could not invalidate queued dispatch message cache %s", message_id)
        return result

    async def mark_queued_message_pending(
        self, chat_id: str, user_id: str, message_id: str,
        queue_revision: int, queue_mode: str, *,
        hashed_team_id: Optional[str] = None,
        recovery_preflight_id: Optional[str] = None,
        recovery_task_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Persist the initial queued state when the asynchronous message row exists."""
        if queue_mode not in {"steer", "follow_up"}:
            raise ValueError("Invalid queued message mode")
        if type(queue_revision) is not int or queue_revision < 1:
            raise ValueError("Invalid queued message revision")
        from backend.core.api.app.services.chat_recovery_service import ChatRecoveryService

        try:
            result = await ChatRecoveryService(self.directus_service).execute(
                "mark_queued_message_pending", {
                    "protocol_version": 1,
                    "chat_id": chat_id,
                    "message_id": message_id,
                    "hashed_user_id": hashlib.sha256(user_id.encode("utf-8")).hexdigest(),
                    "hashed_team_id": hashed_team_id,
                    "queue_revision": queue_revision,
                    "queue_mode": queue_mode,
                    "recovery_preflight_id": recovery_preflight_id,
                    "recovery_task_id": recovery_task_id,
                },
            )
        except Exception:
            logger.exception("Initial queued status persistence failed for %s", message_id)
            return {"status": "error"}
        if result.get("status") == "queued":
            try:
                await self.directus_service.cache.delete(f"chat:{chat_id}:messages")
            except Exception:
                logger.warning("Could not invalidate queued status message cache %s", message_id)
        return result

    async def get_queued_revision_state(
        self, chat_id: str, user_id: str, message_id: str, *,
        hashed_team_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Read bounded owner-scoped revision metadata for Redis crash recovery."""
        from backend.core.api.app.services.chat_recovery_service import ChatRecoveryService

        try:
            return await ChatRecoveryService(self.directus_service).execute(
                "get_queued_revision_state", {
                    "protocol_version": 1,
                    "chat_id": chat_id,
                    "message_id": message_id,
                    "hashed_user_id": hashlib.sha256(user_id.encode("utf-8")).hexdigest(),
                    "hashed_team_id": hashed_team_id,
                },
            )
        except Exception:
            logger.exception("Queued revision state lookup failed for %s", message_id)
            return {"status": "error"}

    async def mark_queued_message_paused(
        self, chat_id: str, user_id: str, message_id: str,
        queue_revision: int, reason: str, *,
        hashed_team_id: Optional[str] = None,
        queue_mode: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Mark an accepted but undispatchable same-ID user turn as durably paused."""
        if type(queue_revision) is not int or queue_revision < 1:
            raise ValueError("Invalid queued message revision")
        if reason not in {"queue_lost", "dispatch_failed", "queued_status_unavailable"}:
            raise ValueError("Invalid queued pause reason")
        if queue_mode is not None and queue_mode not in {"steer", "follow_up"}:
            raise ValueError("Invalid queued message mode")
        from backend.core.api.app.services.chat_recovery_service import ChatRecoveryService

        try:
            result = await ChatRecoveryService(self.directus_service).execute(
                "mark_queued_message_paused", {
                    "protocol_version": 1,
                    "chat_id": chat_id,
                    "message_id": message_id,
                    "hashed_user_id": hashlib.sha256(user_id.encode("utf-8")).hexdigest(),
                    "hashed_team_id": hashed_team_id,
                    "queue_revision": queue_revision,
                    "reason": reason,
                    "queue_mode": queue_mode,
                },
            )
        except Exception:
            logger.exception("Failed to pause queued message %s", message_id)
            return {"status": "error"}
        if result.get("status") in {"paused", "already_paused"}:
            try:
                await self.directus_service.cache.delete(f"chat:{chat_id}:messages")
                await self.directus_service.cache.mark_sync_message_paused(
                    user_id, chat_id, message_id, queue_revision,
                    result.get("reason") or reason, result["messages_v"],
                    queue_mode=result.get("queue_mode"),
                )
            except Exception:
                logger.warning("Could not refresh sync cache for paused queued message %s", message_id)
                try:
                    await self.directus_service.cache.delete_sync_messages_history(user_id, chat_id)
                except Exception:
                    pass
        return result

    async def pause_consumed_steers_for_task(
        self, chat_id: str, user_id: str, task_id: str, *,
        hashed_team_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Pause exact consumed steering receipts after their active AI task fails."""
        from backend.core.api.app.services.chat_recovery_service import ChatRecoveryService

        try:
            result = await ChatRecoveryService(self.directus_service).execute(
                "pause_consumed_steers_for_task", {
                    "protocol_version": 1,
                    "chat_id": chat_id,
                    "hashed_user_id": hashlib.sha256(user_id.encode("utf-8")).hexdigest(),
                    "hashed_team_id": hashed_team_id,
                    "task_id": task_id,
                },
            )
        except Exception:
            logger.exception("Failed to pause consumed steering receipts for chat %s", chat_id)
            return {"status": "error", "messages": []}
        if result.get("status") in {"paused", "already_paused"}:
            try:
                await self.directus_service.cache.delete(f"chat:{chat_id}:messages")
                await self.directus_service.cache.delete_sync_messages_history(user_id, chat_id)
            except Exception:
                logger.warning("Could not invalidate sync cache for consumed steer pause in chat %s", chat_id)
        return result

    async def list_pending_queued_messages(
        self, chat_id: str, user_id: str, *,
        hashed_team_id: Optional[str] = None, limit: int = 100,
    ) -> Dict[str, Any]:
        """Return bounded owner-scoped queued/paused metadata, never ciphertext."""
        if type(limit) is not int or limit < 1 or limit > 100:
            raise ValueError("Invalid queued snapshot limit")
        from backend.core.api.app.services.chat_recovery_service import ChatRecoveryService

        try:
            return await ChatRecoveryService(self.directus_service).execute(
                "list_pending_queued_messages", {
                    "protocol_version": 1,
                    "chat_id": chat_id,
                    "hashed_user_id": hashlib.sha256(user_id.encode("utf-8")).hexdigest(),
                    "hashed_team_id": hashed_team_id,
                    "limit": limit,
                },
            )
        except Exception:
            logger.exception("Failed to list durable queued messages for chat %s", chat_id)
            return {"status": "error"}

    async def release_inference_outbox(
        self, preflight_id: str, inference_task_id: str,
        outbox_id: str, user_id: str,
    ) -> Dict[str, Any]:
        """Release an initially held epoch-one outbox only for a fresh direct dispatch."""
        from backend.core.api.app.services.chat_recovery_service import ChatRecoveryService

        try:
            return await ChatRecoveryService(self.directus_service).execute(
                "release_inference_outbox", {
                    "protocol_version": 1,
                    "preflight_id": preflight_id,
                    "inference_task_id": inference_task_id,
                    "outbox_id": outbox_id,
                    "hashed_user_id": hashlib.sha256(user_id.encode("utf-8")).hexdigest(),
                },
            )
        except Exception:
            logger.exception("Failed to release held inference outbox %s", outbox_id)
            return {"status": "error"}

    async def get_sealed_job_receipt(
        self, chat_id: str, user_id: str, inference_task_id: str,
        assistant_message_id: str, *, hashed_team_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Read an authorized metadata-only sealed predecessor proof."""
        from backend.core.api.app.services.chat_recovery_service import ChatRecoveryService

        try:
            return await ChatRecoveryService(self.directus_service).execute(
                "get_sealed_job_receipt", {
                    "protocol_version": 1,
                    "chat_id": chat_id,
                    "hashed_user_id": hashlib.sha256(user_id.encode("utf-8")).hexdigest(),
                    "hashed_team_id": hashed_team_id,
                    "inference_task_id": inference_task_id,
                    "assistant_message_id": assistant_message_id,
                },
            )
        except Exception:
            logger.exception("Failed to read sealed predecessor receipt %s", inference_task_id)
            return {"status": "error"}

    async def advance_user_message_version(
        self, chat_id: str, user_id_hash: str, message_id: str,
        messages_v: int, timestamp: int, *, hashed_team_id: Optional[str] = None,
    ) -> bool:
        """Keep delayed initial persistence from lowering a queued edit's version."""
        from backend.core.api.app.services.chat_recovery_service import ChatRecoveryService

        try:
            result = await ChatRecoveryService(self.directus_service).execute(
                "advance_user_message_version", {
                    "protocol_version": 1,
                    "chat_id": chat_id,
                    "message_id": message_id,
                    "hashed_user_id": user_id_hash,
                    "hashed_team_id": hashed_team_id,
                    "messages_v": messages_v,
                    "timestamp": timestamp,
                },
            )
            return result.get("status") == "updated"
        except Exception:
            logger.exception("Failed to advance persisted user message version %s", message_id)
            return False

    async def restore_queued_message_pending(
        self, chat_id: str, user_id: str, message_id: str,
        queue_revision: int, task_id: str, mode: str, *,
        hashed_team_id: Optional[str] = None,
        recovery_preflight_id: Optional[str] = None,
        recovery_task_id: Optional[str] = None,
        expected_inference_commitment: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Undo a started receipt only when the exact Redis claim did not occur."""
        from backend.core.api.app.services.chat_recovery_service import ChatRecoveryService

        try:
            result = await ChatRecoveryService(self.directus_service).execute(
                "restore_queued_message_pending", {
                    "protocol_version": 1,
                    "chat_id": chat_id,
                    "message_id": message_id,
                    "hashed_user_id": hashlib.sha256(user_id.encode("utf-8")).hexdigest(),
                    "hashed_team_id": hashed_team_id,
                    "queue_revision": queue_revision,
                    "task_id": task_id,
                    "mode": mode,
                    "recovery_preflight_id": recovery_preflight_id,
                    "recovery_task_id": recovery_task_id,
                    "expected_inference_commitment": expected_inference_commitment,
                },
            )
            if result.get("status") == "restored":
                try:
                    await self.directus_service.cache.delete(f"chat:{chat_id}:messages")
                except Exception:
                    logger.warning("Could not invalidate restored queued message cache %s", message_id)
            return result
        except Exception:
            logger.exception("Failed to restore queued pending receipt %s", message_id)
            return {"status": "error"}

    async def update_chat_fields_in_directus(self, chat_id: str, fields_to_update: Dict[str, Any]) -> bool:
        """
        Updates specific fields for a chat item in Directus.
        """
        _validate_no_vault_ciphertext_for_chat_fields(f"Chat {chat_id}", fields_to_update)
        if any(field in fields_to_update for field in DIRECT_FIELDS):
            return False
        existing = await self.get_chat_metadata(chat_id, admin_required=True)
        if not isinstance(existing, dict):
            return False
        if is_direct_chat(existing):
            # Only message/accounting state may pass through the generic
            # persistence queue. Direct titles and all key/scope/share fields
            # are set through the dedicated creation protocol.
            direct_state_fields = {
                "messages_v", "last_edited_overall_timestamp", "last_message_timestamp",
                "updated_at", "unread_count", "budget_spent", "archived_message_count",
            }
            if set(fields_to_update) - direct_state_fields:
                return False
        logger.info(f"Updating chat fields for chat_id: {chat_id} with data: {list(fields_to_update.keys())}")
        try:
            updated_item_data = await self.directus_service.update_item(
                collection='chats',
                item_id=chat_id,
                data=fields_to_update
            )
            if updated_item_data:
                logger.info(f"Successfully updated fields for chat {chat_id} in Directus.")
                return True
            else:
                logger.warning(f"Update operation for chat {chat_id} returned no data, assuming update failed or no changes made.")
                return False
        except Exception as e:
            logger.error(f"Error updating chat fields for {chat_id} in Directus: {e}", exc_info=True)
            return False

    async def get_all_messages_for_chat(
        self,
        chat_id: str,
        decrypt_content: bool = False
    ) -> Optional[List[Union[str, Dict[str, Any]]]]:
        """Explicit complete-history compatibility read with bounded SQL batches.

        Interactive and startup paths use message windows. This method retains
        the legacy complete response without asking Directus for limit=-1.
        Cold-aware callers additionally merge the indexed archive pages.
        """
        result: List[Union[str, Dict[str, Any]]] = []
        cursor = None
        fields = MESSAGE_ALL_FIELDS
        while True:
            message_filter = self._cursor_after_filter(chat_id, cursor[0], cursor[1]) if cursor else {'chat_id': {'_eq': chat_id}}
            params = {'filter': message_filter, 'fields': fields,
                      'sort': ['created_at', 'client_message_id', 'id'], 'limit': 20}
            rows = await self.directus_service.get_items('messages', params=params, admin_required=True,
                                                        return_none_on_403=True, raise_on_error=True)
            if rows is None and fields != MESSAGE_FIELDS_NO_THINKING:
                fields = MESSAGE_FIELDS_NO_THINKING
                continue
            if not isinstance(rows, list):
                raise RuntimeError('COMPLETE_MESSAGE_HISTORY_UNAVAILABLE')
            if not rows:
                return result
            for row in self._normalize_message_window_rows(rows):
                result.append(json.dumps(row))
            last = rows[-1]
            next_cursor = (int(last['created_at']), str(last['message_id']))
            if cursor is not None and next_cursor <= cursor:
                raise RuntimeError('COMPLETE_MESSAGE_HISTORY_CURSOR_DID_NOT_ADVANCE')
            cursor = next_cursor
            if len(rows) < 20:
                return result

    async def check_messages_exist_for_chat(self, chat_id: str) -> bool:
        """
        Check if any messages exist for a chat without requesting encrypted fields.
        This avoids permission issues with encrypted_sender_name and encrypted_category.
        """
        try:
            params = {
                'filter[chat_id][_eq]': chat_id,
                'fields': MESSAGE_BASIC_FIELDS,
                'limit': 1  # We only need to know if at least one exists
            }
            messages_from_db = await self.directus_service.get_items('messages', params=params)
            return bool(messages_from_db and len(messages_from_db) > 0)
        except Exception as e:
            logger.warning(f"Error checking if messages exist for chat {chat_id}: {e}")
            return False

    async def get_message_count_for_chat(self, chat_id: str) -> Optional[int]:
        """
        Get the count of messages for a chat.
        
        Uses a filtered Directus aggregate so long chats never transfer one ID
        per message, then adds the persisted count of archived messages.
        
        Used for client-side validation to detect data inconsistencies where
        version numbers match but message counts don't (indicating missing messages).
        
        Args:
            chat_id: The chat ID to count messages for
            
        Returns:
            The number of messages in the chat, or None if an error occurs
        """
        breakdown = await self.get_message_count_breakdown_for_chat(chat_id)
        return sum(breakdown) if breakdown is not None else None

    async def get_message_count_breakdown_for_chat(self, chat_id: str) -> Optional[tuple[int, int]]:
        """Return hot aggregate and pruned archive count without ID materialization."""
        try:
            params = {
                'filter[chat_id][_eq]': chat_id,
                'aggregate[count]': '*',
            }
            # CRITICAL: Must use admin_required=True here to match the permissions used in
            # get_messages_for_chats(). Without this, the count query may return fewer messages
            # than the fetch query (e.g. thinking metadata fields require elevated permissions),
            # causing the client to perpetually detect "DATA INCONSISTENCY DETECTED".
            aggregate = await self.directus_service.get_items(
                'messages',
                params=params,
                admin_required=True,
                no_cache=True,
                raise_on_error=True,
            )
            if not isinstance(aggregate, list) or len(aggregate) != 1:
                raise ValueError('Canonical message count aggregate unavailable')
            hot_count = int(aggregate[0]['count'])
            if hot_count < 0:
                raise ValueError('Canonical message count aggregate is negative')
            chat_rows = await self.directus_service.get_items(
                'chats',
                params={
                    'filter[id][_eq]': chat_id,
                    'fields': 'archived_message_count',
                    'limit': 1,
                },
                admin_required=True,
                no_cache=True,
                raise_on_error=True,
            )
            if not isinstance(chat_rows, list) or len(chat_rows) != 1:
                raise ValueError('Chat archive count unavailable')
            if 'archived_message_count' not in chat_rows[0]:
                raise ValueError('Chat archive count field unavailable')
            archived_count = int(chat_rows[0]['archived_message_count'] or 0)
            if archived_count < 0:
                raise ValueError('Chat archive count is negative')
            logger.debug("Message count for chat %s: hot=%s archived=%s", chat_id, hot_count, archived_count)
            return hot_count, archived_count
        except Exception as e:
            logger.warning(f"Error getting message count for chat {chat_id}: {e}")
            return None

    async def get_messages_for_chats(
        self,
        chat_ids: List[str],
        decrypt_content: bool = False
    ) -> Dict[str, List[Union[str, Dict[str, Any]]]]:
        """
        Fetches all messages for a given list of chat_ids from Directus.
        Orders messages by creation date.
        Returns a dictionary mapping chat_id to its list of messages.
        
        CRITICAL: These messages MUST be encrypted with client chat keys only (zero-knowledge).
        Vault-encrypted messages should NEVER be in Directus.
        """
        if not chat_ids:
            return {}
        logger.info(f"Fetching all messages for {len(chat_ids)} chats, decrypt: {decrypt_content}")
        params = {
            'filter[chat_id][_in]': ','.join(chat_ids),
            'fields': MESSAGE_ALL_FIELDS,
            'sort': 'created_at',
            'limit': -1
        }
        try:
            # First attempt includes thinking metadata fields. If Directus denies those fields,
            # retry with a reduced field set to unblock login sync.
            messages_from_db = await self.directus_service.get_items(
                'messages',
                params=params,
                return_none_on_403=True,
                # Messages include thinking metadata fields that require elevated permissions.
                # Using admin token here ensures sync has access to the full message payload.
                admin_required=True
            )
            if messages_from_db is None:
                logger.warning(
                    "Directus denied message thinking fields (403) even with admin access. "
                    "Retrying message fetch without thinking metadata to keep sync alive."
                )
                fallback_params = {
                    'filter[chat_id][_in]': ','.join(chat_ids),
                    'fields': MESSAGE_FIELDS_NO_THINKING,
                    'sort': 'created_at',
                    'limit': -1
                }
                messages_from_db = await self.directus_service.get_items(
                    'messages',
                    params=fallback_params,
                    admin_required=True
                )
            if not messages_from_db or not isinstance(messages_from_db, list):
                logger.info(f"No messages found for chat_ids: {chat_ids}")
                return {}

            logger.info(f"Successfully fetched {len(messages_from_db)} total messages for {len(chat_ids)} chats from DB.")
            
            messages_by_chat: Dict[str, List[Dict[str, Any]]] = {chat_id: [] for chat_id in chat_ids}
            for msg in messages_from_db:
                # CRITICAL: Use 'client_message_id' as 'message_id' to match client-side expectations
                # The 'client_message_id' is the client-generated ID (format: {chat_id_suffix}-{uuid})
                # which is used for matching user_message_id in app settings/memories system messages.
                # Fall back to 'id' (Directus UUID) only if client_message_id is not available.
                msg['message_id'] = msg.get('client_message_id') or msg.get('id')
                messages_by_chat[msg['chat_id']].append(msg)

            processed_messages_by_chat: Dict[str, List[Union[str, Dict[str, Any]]]] = {}

            if decrypt_content:
                # Note: Server-side decryption removed - chat encryption now happens client-side
                # Messages are returned encrypted and must be decrypted on the client
                logger.warning("Server-side decryption requested but no longer supported. Messages returned encrypted.")
                for chat_id, messages in messages_by_chat.items():
                    processed_messages_by_chat[chat_id] = [json.dumps(msg) for msg in messages]
                return processed_messages_by_chat
            else:
                for chat_id, messages in messages_by_chat.items():
                    # CRITICAL: Validate that these messages are client-encrypted (not vault-encrypted)
                    # Vault-encrypted messages would cause decryption failures on the client side
                    for msg in messages:
                        encrypted_content = msg.get('encrypted_content', '')
                        if encrypted_content:
                            try:
                                import base64
                                decoded = base64.b64decode(encrypted_content, validate=True)
                                # Log first message encryption check per chat for debugging
                                if msg == messages[0]:
                                    logger.debug(
                                        f"[ENCRYPTION_VALIDATION] Chat {chat_id} message {msg['message_id']}: "
                                        f"encrypted_content is valid base64 ({len(decoded)} bytes decrypted)"
                                    )
                            except Exception as e:
                                logger.error(
                                    f"[ENCRYPTION_VALIDATION] ❌ CRITICAL: Message {msg['message_id']} in chat {chat_id} "
                                    f"has invalid base64 encrypted_content! This indicates encryption corruption or vault-encrypted content in Directus. "
                                    f"Error: {e}"
                                )
                    processed_messages_by_chat[chat_id] = [json.dumps(msg) for msg in messages]
                return processed_messages_by_chat
        except Exception as e:
            logger.error(f"Error fetching messages for chats {chat_ids}: {e}", exc_info=True)
            return {}

    async def get_messages_for_chat_before_timestamp(
        self,
        chat_id: str,
        before_timestamp: int,
        before_message_id: Optional[str] = None,
        limit: int = 100,
    ) -> List[str]:
        """Fetch encrypted old messages for UI-only compressed-history expansion."""
        message_filter: Dict[str, Any]
        if before_message_id:
            message_filter = {
                'chat_id': {'_eq': chat_id},
                '_or': [
                    {'created_at': {'_lt': before_timestamp}},
                    {
                        'created_at': {'_eq': before_timestamp},
                        'client_message_id': {'_lt': before_message_id},
                    },
                    {
                        'created_at': {'_eq': before_timestamp},
                        'client_message_id': {'_null': True},
                        'id': {'_lt': before_message_id},
                    },
                ],
            }
        else:
            message_filter = {
                'chat_id': {'_eq': chat_id},
                'created_at': {'_lte': before_timestamp},
            }
        params = {
            'filter': message_filter,
            'fields': MESSAGE_ALL_FIELDS,
            'sort': ['-created_at', '-client_message_id', '-id'],
            'limit': limit,
        }
        try:
            messages_from_db = await self.directus_service.get_items(
                'messages',
                params=params,
                admin_required=True,
            )
            if not messages_from_db:
                return []
            messages_from_db.reverse()
            for msg in messages_from_db:
                msg['message_id'] = msg.get('client_message_id') or msg.get('id')
            return [json.dumps(msg) for msg in messages_from_db]
        except Exception as e:
            logger.error(
                f"Error fetching old messages for chat {chat_id} before {before_timestamp}: {e}",
                exc_info=True,
            )
            return []

    @staticmethod
    def _normalize_message_window_rows(messages: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        for msg in messages:
            msg['message_id'] = msg.get('client_message_id') or msg.get('id')
        return messages

    @staticmethod
    def _message_cursor(message: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        message_id = message.get('message_id') or message.get('client_message_id') or message.get('id')
        created_at = message.get('created_at')
        if message_id is None or created_at is None:
            return None
        try:
            created_at = int(created_at)
        except (TypeError, ValueError):
            return None
        return {"created_at": created_at, "message_id": str(message_id)}

    @staticmethod
    def _cursor_before_filter(chat_id: str, timestamp: int, message_id: Optional[str] = None) -> Dict[str, Any]:
        if not message_id:
            return {'chat_id': {'_eq': chat_id}, 'created_at': {'_lte': timestamp}}
        return {
            'chat_id': {'_eq': chat_id},
            '_or': [
                {'created_at': {'_lt': timestamp}},
                {'created_at': {'_eq': timestamp}, 'client_message_id': {'_lt': message_id}},
                {'created_at': {'_eq': timestamp}, 'client_message_id': {'_null': True}, 'id': {'_lt': message_id}},
            ],
        }

    @staticmethod
    def _cursor_after_filter(chat_id: str, timestamp: int, message_id: Optional[str] = None) -> Dict[str, Any]:
        if not message_id:
            return {'chat_id': {'_eq': chat_id}, 'created_at': {'_gt': timestamp}}
        return {
            'chat_id': {'_eq': chat_id},
            '_or': [
                {'created_at': {'_gt': timestamp}},
                {'created_at': {'_eq': timestamp}, 'client_message_id': {'_gt': message_id}},
                {'created_at': {'_eq': timestamp}, 'client_message_id': {'_null': True}, 'id': {'_gt': message_id}},
            ],
        }

    @staticmethod
    def _apply_lower_bound(message_filter: Dict[str, Any], lower_bound_timestamp: Optional[int]) -> Dict[str, Any]:
        if not lower_bound_timestamp:
            return message_filter
        return {
            '_and': [
                message_filter,
                {'created_at': {'_gt': lower_bound_timestamp}},
            ],
        }

    def _message_window_client(self):
        """Private Rust window reader when OPENMATES_CHAT_MESSAGE_WINDOW_BACKEND=rust, else None."""
        if not hasattr(self, '_message_window_rust'):
            self._message_window_rust = create_client(
                'OPENMATES_CHAT_MESSAGE_WINDOW_BACKEND', 'OPENMATES_DATA_CHAT_MESSAGE_WINDOW_TOKEN')
        return self._message_window_rust

    async def _fetch_message_window_rows(
        self,
        chat_id: str,
        *,
        direction: str,
        limit: int,
        cursor_timestamp: Optional[int] = None,
        cursor_message_id: Optional[str] = None,
        lower_bound_timestamp: Optional[int] = None,
        metadata_only: bool = False,
    ) -> List[Dict[str, Any]]:
        """Read a fixed, bounded projection through the internal SQL endpoint.

        Callers retain the current owner/Team authorization before this read.
        Directus item filters do not permit inequalities on string message IDs.
        """
        request = {'operation': 'hot_message_timeline' if metadata_only else 'hot_message_window', 'data': {
            'chat_id': chat_id, 'direction': direction, 'limit': limit,
            'cursor_timestamp': cursor_timestamp, 'cursor_message_id': cursor_message_id,
            'lower_bound_timestamp': lower_bound_timestamp or None,
        }}
        client = self._message_window_client()
        if client is not None:
            # Rust workload: same request and response shape; a failure is never retried on Directus.
            response = await client.post('/internal/v1/chat-message-window/read', json=request)
        else:
            token = os.environ.get('INTERNAL_API_SHARED_TOKEN')
            if not token:
                raise RuntimeError('INTERNAL_API_SHARED_TOKEN_REQUIRED')
            response = await self.directus_service._make_api_request(
                'POST', f"{self.directus_service.base_url.rstrip('/')}/chat-archive-transaction",
                headers={'X-Internal-Service-Token': token}, json=request,
            )
        payload = response.json()
        data = payload.get('data') if isinstance(payload, dict) else None
        rows = data.get('messages') if isinstance(data, dict) else None
        if (response.status_code != 200 or not isinstance(rows, list) or len(rows) > limit
                or any(not isinstance(row, dict) or row.get('chat_id') != chat_id for row in rows)):
            raise RuntimeError('Canonical message window unavailable')
        return self._normalize_message_window_rows(rows)

    async def get_message_timeline_metadata(
        self, chat_id: str, *, before_timestamp: Optional[int] = None,
        before_message_id: Optional[str] = None, limit: int = 201,
    ) -> List[Dict[str, Any]]:
        """Read only identity/turn metadata, including tied and legacy IDs.

        The internal reader fixes its SQL projection and limit; clients cannot
        select ciphertext fields. The API authorizes the chat before calling.
        """
        return await self._fetch_message_window_rows(
            chat_id, direction='latest' if before_timestamp is None else 'before',
            limit=max(1, min(int(limit), 201)), cursor_timestamp=before_timestamp,
            cursor_message_id=before_message_id if before_timestamp is not None else None,
            metadata_only=True,
        )

    async def get_message_window_for_chat(
        self,
        chat_id: str,
        direction: str = "latest",
        limit: int = 30,
        before_timestamp: Optional[int] = None,
        before_message_id: Optional[str] = None,
        after_timestamp: Optional[int] = None,
        after_message_id: Optional[str] = None,
        anchor_message_id: Optional[str] = None,
        lower_bound_timestamp: Optional[int] = None,
    ) -> Dict[str, Any]:
        """Fetch a bounded encrypted chat message window without changing full-sync semantics."""
        safe_limit = max(1, min(int(limit or 30), 100))
        direction = direction if direction in {"latest", "before", "after", "around"} else "latest"

        if direction == "after":
            if after_timestamp is None:
                return self._message_window_result([], True, False, anchor_found=False)
            rows = await self._fetch_message_window_rows(
                chat_id, direction="after", limit=safe_limit + 1,
                cursor_timestamp=int(after_timestamp), cursor_message_id=after_message_id,
            )
            has_more_after = len(rows) > safe_limit
            if has_more_after:
                rows = rows[:safe_limit]
            return self._message_window_result(rows, True, has_more_after)

        if direction == "around":
            anchor = await self.get_message_for_chat_by_client_id(chat_id, anchor_message_id) if anchor_message_id else None
            if not anchor:
                return self._message_window_result([], False, False, anchor_found=False)
            anchor_timestamp = int(anchor.get('created_at') or 0)
            if lower_bound_timestamp and anchor_timestamp <= lower_bound_timestamp:
                return self._message_window_result([], False, False, anchor_found=False)
            anchor_id = anchor.get('message_id') or anchor.get('client_message_id') or anchor.get('id')
            before_limit = max(0, (safe_limit - 1) // 2)
            after_limit = max(0, safe_limit - 1 - before_limit)
            before_rows = await self._fetch_message_window_rows(
                chat_id, direction="before", limit=before_limit + 1,
                cursor_timestamp=anchor_timestamp, cursor_message_id=str(anchor_id) if anchor_id else None,
                lower_bound_timestamp=lower_bound_timestamp,
            ) if before_limit > 0 else []
            after_rows = await self._fetch_message_window_rows(
                chat_id, direction="after", limit=after_limit + 1,
                cursor_timestamp=anchor_timestamp, cursor_message_id=str(anchor_id) if anchor_id else None,
            ) if after_limit > 0 else []
            has_more_before = len(before_rows) > before_limit
            has_more_after = len(after_rows) > after_limit
            if has_more_before:
                before_rows = before_rows[:before_limit]
            if has_more_after:
                after_rows = after_rows[:after_limit]
            before_rows.reverse()
            return self._message_window_result([*before_rows, anchor, *after_rows], has_more_before, has_more_after, anchor_found=True)

        if direction == "before":
            if before_timestamp is None:
                return self._message_window_result([], False, True, anchor_found=False)
            rows = await self._fetch_message_window_rows(
                chat_id, direction="before", limit=safe_limit + 1,
                cursor_timestamp=int(before_timestamp), cursor_message_id=before_message_id,
                lower_bound_timestamp=lower_bound_timestamp,
            )
            has_more_before = len(rows) > safe_limit
            if has_more_before:
                rows = rows[:safe_limit]
            rows.reverse()
            return self._message_window_result(rows, has_more_before, True)

        rows = await self._fetch_message_window_rows(
            chat_id, direction="latest", limit=safe_limit + 1,
            lower_bound_timestamp=lower_bound_timestamp,
        )
        has_more_before = len(rows) > safe_limit
        if has_more_before:
            rows = rows[:safe_limit]
        rows.reverse()
        return self._message_window_result(rows, has_more_before, False)

    def _message_window_result(
        self,
        rows: List[Dict[str, Any]],
        has_more_before: bool,
        has_more_after: bool,
        anchor_found: bool = True,
    ) -> Dict[str, Any]:
        return {
            "messages": [json.dumps(row) for row in rows],
            "has_more_before": has_more_before,
            "has_more_after": has_more_after,
            "start_cursor": self._message_cursor(rows[0]) if rows else None,
            "end_cursor": self._message_cursor(rows[-1]) if rows else None,
            "anchor_found": anchor_found,
        }

    async def get_message_for_chat_by_client_id(
        self,
        chat_id: str,
        message_id: str,
    ) -> Optional[Dict[str, Any]]:
        """Fetch one encrypted message row by client or Directus id within a chat."""
        for id_field in ('client_message_id', 'id'):
            try:
                rows = await self.directus_service.get_items(
                    'messages',
                    params={
                        'filter': {
                            'chat_id': {'_eq': chat_id},
                            id_field: {'_eq': message_id},
                        },
                        'fields': MESSAGE_ALL_FIELDS,
                        'limit': 1,
                    },
                    admin_required=True,
                )
                if rows:
                    row = rows[0]
                    row['message_id'] = row.get('client_message_id') or row.get('id')
                    return row
            except Exception as e:
                logger.error(
                    f"Error fetching message {message_id} for chat {chat_id} by {id_field}: {e}",
                    exc_info=True,
                )
                return None
        return None

    async def get_all_user_drafts(self, user_id: str) -> Dict[str, Dict[str, Any]]:
        """
        Fetches all of a user's drafts from the 'drafts' collection.
        Returns a dictionary mapping chat_id to the draft details.
        """
        logger.info(f"Fetching all drafts for user_id: {user_id}")
        params = {
            'filter[hashed_user_id][_eq]': hashlib.sha256(user_id.encode()).hexdigest(),
            'fields': DRAFT_FIELDS_FOR_WARMING,
            'limit': -1
        }
        try:
            response = await self.directus_service.get_items('drafts', params=params)
            if response and isinstance(response, list):
                logger.info(f"Successfully fetched {len(response)} drafts for user {user_id}")
                return {item['chat_id']: item for item in response}
            else:
                logger.info(f"No drafts found for user {user_id}")
                return {}
        except Exception as e:
            logger.error(f"Error fetching all drafts for user {user_id}: {e}", exc_info=True)
            return {}

    async def _get_user_draft_for_chat(self, user_id: str, chat_id: str) -> Optional[Dict[str, Any]]:
        """
        Fetches a specific user's draft for a specific chat from the 'drafts' collection.
        """
        logger.info(f"Fetching draft for user_id: {user_id}, chat_id: {chat_id}")
        params = {
            'filter[chat_id][_eq]': chat_id,
            'filter[hashed_user_id][_eq]': hashlib.sha256(user_id.encode()).hexdigest(),
            'fields': DRAFT_FIELDS_FOR_WARMING,
            'limit': 1
        }
        try:
            response = await self.directus_service.get_items('drafts', params=params)
            if response and isinstance(response, list) and len(response) > 0:
                logger.info(f"Successfully fetched draft for user {user_id}, chat {chat_id}")
                return response[0]
            else:
                logger.info(f"No draft found for user {user_id}, chat {chat_id}")
                return None
        except Exception as e:
            logger.error(f"Error fetching draft for user {user_id}, chat {chat_id}: {e}", exc_info=True)
            return None

    async def get_full_chat_and_user_draft_details_for_cache_warming(
        self, user_id: str, chat_id: str
    ) -> Optional[Dict[str, Any]]:
        """
        Fetches comprehensive details for a specific chat for cache warming.
        """
        logger.info(f"Fetching full chat and user draft details for cache warming, user_id: {user_id}, chat_id: {chat_id}")
        chat_params = {
            'filter[id][_eq]': chat_id,
            'fields': CHAT_FIELDS_FOR_FULL_WARMING,
            'limit': 1
        }
        try:
            chat_data_list = await self.directus_service.get_items('chats', params=chat_params)
            if not (chat_data_list and isinstance(chat_data_list, list) and len(chat_data_list) > 0):
                logger.warning(f"Chat not found for full cache warming: {chat_id}")
                return None
            
            chat_details = chat_data_list[0]
            messages_map = await self.get_messages_for_chats([chat_id])
            messages_list_json = messages_map.get(chat_id, [])
            chat_details["messages"] = messages_list_json if messages_list_json is not None else []
            
            user_draft_details = await self._get_user_draft_for_chat(user_id, chat_id)
            
            result = {
                "chat_details": chat_details,
                "user_encrypted_draft_content": user_draft_details.get("encrypted_content") if user_draft_details else None,
                "user_draft_version_db": user_draft_details.get("version", 0) if user_draft_details else 0
            }
            logger.info(f"Successfully fetched full details for chat {chat_id} and user draft for user {user_id}.")
            return result
        except Exception as e:
            logger.error(f"Error fetching full chat and user draft details for {chat_id}, user {user_id}: {e}", exc_info=True)
            return None

    async def get_core_chats_and_user_drafts_for_cache_warming(
        self, user_id: str, limit: int = 1000, offset: int = 0, team_id: str | None = None
    ) -> List[Dict[str, Any]]:
        """
        Fetches core data for multiple chats and all user drafts in a batched manner.
        Supports pagination via offset parameter for loading older chats on demand.
        """
        logger.info(f"Fetching core chats and user drafts for cache warming for user_id: {user_id}, limit: {limit}, offset: {offset}")
        chat_params = {
            'fields': CORE_CHAT_FIELDS_FOR_WARMING,
            'sort': '-pinned,-last_edited_overall_timestamp',
            'limit': limit,
            'offset': offset
        }
        if team_id:
            chat_params['filter[hashed_team_id][_eq]'] = hashlib.sha256(team_id.encode()).hexdigest()
            chat_params['limit'] = -1
            chat_params['offset'] = 0
        else:
            chat_params['filter[hashed_user_id][_eq]'] = hashlib.sha256(user_id.encode()).hexdigest()
            chat_params['filter[hashed_team_id][_null]'] = True
        results_list = []
        try:
            # 1. Fetch all core chat metadata in one request
            core_chats_list = await self.directus_service.get_items('chats', params=chat_params, admin_required=True)
            if not core_chats_list or not isinstance(core_chats_list, list):
                logger.warning(f"No core chats found for user_id: {user_id} for cache warming.")
                return []
            core_chats_list = await filter_direct_chat_metadata(
                self.directus_service, core_chats_list, user_id, team_id,
            )
            if team_id:
                core_chats_list = core_chats_list[offset:offset + limit]
            logger.info(f"Successfully fetched {len(core_chats_list)} core chat items for user {user_id}.")

            # 2. Fetch all user drafts in one request
            all_user_drafts = await self.get_all_user_drafts(user_id)
            logger.info(f"Fetched {len(all_user_drafts)} drafts for user {user_id}.")

            # 3. Combine the data in memory
            for chat_data in core_chats_list:
                chat_id = chat_data["id"]
                user_draft_details = all_user_drafts.get(chat_id)
                results_list.append({
                    "chat_details": chat_data,
                    "user_encrypted_draft_content": user_draft_details.get("encrypted_content") if user_draft_details else None,
                    "user_draft_version_db": user_draft_details.get("version", 0) if user_draft_details else 0
                })
            
            logger.info(f"Processed {len(results_list)} chats with their user-specific drafts for user {user_id}.")
            return results_list
        except Exception as e:
            logger.error(f"Error fetching core chats and user drafts for user {user_id}: {e}", exc_info=True)
            return []

    async def get_user_draft_from_directus(self, hashed_user_id: str, chat_id: str) -> Optional[Dict[str, Any]]:
        """
        Fetches a specific user's draft for a specific chat from 'drafts' collection.
        """
        logger.info(f"Fetching Directus draft for hashed_user_id: {hashed_user_id}, chat_id: {chat_id}")
        params = {
            'filter[chat_id][_eq]': chat_id,
            'filter[hashed_user_id][_eq]': hashed_user_id,
            'fields': DRAFT_FIELDS_FOR_WARMING,
            'limit': 1
        }
        try:
            response = await self.directus_service.get_items('drafts', params=params)
            if response and isinstance(response, list) and len(response) > 0:
                logger.info(f"Successfully fetched Directus draft for user {hashed_user_id}, chat {chat_id}")
                return response[0]
            else:
                logger.info(f"No Directus draft found for user {hashed_user_id}, chat {chat_id}")
                return None
        except Exception as e:
            logger.error(f"Error fetching Directus draft for user {hashed_user_id}, chat {chat_id}: {e}", exc_info=True)
            return None

    async def get_new_chat_suggestions_for_user(self, hashed_user_id: str, limit: int = 50) -> List[Dict[str, Any]]:
        """
        Fetches the last N new chat suggestions for a user from 'new_chat_suggestions' collection.
        Returns list ordered by created_at descending (newest first).
        
        NOTE: We don't sort by created_at because Directus role permissions may not allow sorting.
        Instead, we rely on the database index and fetch limit. The client shuffles suggestions
        to provide variety in display order.
        """
        logger.info(f"Fetching new chat suggestions for user {hashed_user_id}, limit: {limit}")
        params = {
            'filter[hashed_user_id][_eq]': hashed_user_id,
            'fields': 'id,chat_id,encrypted_suggestion,created_at',
            # Removed sort to avoid Directus permissions error - client shuffles anyway
            'limit': limit
        }
        try:
            suggestions = await self.directus_service.get_items('new_chat_suggestions', params=params)
            if suggestions and isinstance(suggestions, list):
                logger.info(f"Successfully fetched {len(suggestions)} new chat suggestions for user {hashed_user_id}")
                return suggestions
            else:
                logger.info(f"No new chat suggestions found for user {hashed_user_id}")
                return []
        except Exception as e:
            logger.error(f"Error fetching new chat suggestions for user {hashed_user_id}: {e}", exc_info=True)
            return []

    async def create_user_draft_in_directus(self, draft_data: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """
        Creates a new user draft record in the 'drafts' collection.
        """
        chat_id_val = draft_data.get("chat_id")
        hashed_user_id_val = draft_data.get("hashed_user_id")
        logger.info(f"Creating Directus draft for user {hashed_user_id_val}, chat {chat_id_val}")
        try:
            success, result_data = await self.directus_service.create_item('drafts', draft_data)
            if success and result_data:
                draft_id = result_data.get('id')
                logger.info(f"Successfully created Directus draft ID {draft_id} for user {hashed_user_id_val}, chat {chat_id_val}")
                return result_data
            else:
                logger.error(f"Failed to create Directus draft for user {hashed_user_id_val}, chat {chat_id_val}. Details: {result_data}")
                return None
        except Exception as e:
            logger.error(f"Exception during Directus draft creation for user {hashed_user_id_val}, chat {chat_id_val}: {e}", exc_info=True)
            return None

    async def update_user_draft_in_directus(self, draft_id: str, fields_to_update: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """
        Updates an existing user draft record in the 'drafts' collection.
        """
        logger.info(f"Updating Directus draft ID {draft_id} with fields: {list(fields_to_update.keys())}")
        try:
            updated_draft = await self.directus_service.update_item(
                collection='drafts',
                item_id=draft_id,
                data=fields_to_update
            )
            if updated_draft:
                logger.info(f"Successfully updated Directus draft ID {draft_id}.")
                return updated_draft
            else:
                logger.error(f"Failed to update Directus draft ID {draft_id}. Response was empty or indicated failure.")
                return None
        except Exception as e:
            logger.error(f"Error updating Directus draft ID {draft_id}: {e}", exc_info=True)
            return None

    async def delete_all_drafts_for_chat(self, chat_id: str) -> bool:
        """
        Deletes ALL draft items for a specific chat_id from the 'drafts' collection using bulk delete.
        This is more efficient than deleting items one by one.
        """
        logger.info(f"Attempting to delete all drafts for chat_id: {chat_id} from Directus.")
        try:
            # Query for all drafts belonging to this chat
            draft_params = {
                'filter[chat_id][_eq]': chat_id,
                'fields': 'id',
                'limit': -1
            }
            drafts_to_delete_list = await self.directus_service.get_items('drafts', params=draft_params)
            if not drafts_to_delete_list:
                logger.info(f"No drafts found for chat_id: {chat_id}. Nothing to delete.")
                return True

            # Extract draft IDs
            draft_ids = [draft_item['id'] for draft_item in drafts_to_delete_list if draft_item.get('id')]
            
            if not draft_ids:
                logger.error(f"Found {len(drafts_to_delete_list)} drafts for chat_id: {chat_id} but none had valid IDs.")
                return False
            
            logger.info(f"Found {len(draft_ids)} drafts to delete for chat_id: {chat_id}. Using bulk delete.")
            
            # Use bulk delete for efficiency
            success = await self.directus_service.bulk_delete_items(collection='drafts', item_ids=draft_ids)
            
            if success:
                logger.info(f"Successfully deleted all {len(draft_ids)} drafts for chat_id: {chat_id}.")
            else:
                logger.warning(f"Bulk delete failed for drafts of chat_id: {chat_id}.")
            
            return success
        except Exception as e:
            logger.error(f"Error deleting all drafts for chat_id: {chat_id}: {e}", exc_info=True)
            return False

    async def delete_all_messages_for_chat(self, chat_id: str) -> bool:
        """
        Deletes ALL message items for a specific chat_id from the 'messages' collection using bulk delete.
        This is more efficient than deleting items one by one.
        """
        logger.info(f"Attempting to delete all messages for chat_id: {chat_id} from Directus.")
        try:
            await self.cleanup_assistant_speech_for_chat(chat_id)
            # Query for all messages belonging to this chat
            message_params = {
                'filter[chat_id][_eq]': chat_id,
                'fields': 'id',
                'limit': -1  # Get all messages for this chat
            }
            messages_to_delete_list = await self.directus_service.get_items('messages', params=message_params)
            if not messages_to_delete_list:
                logger.info(f"No messages found for chat_id: {chat_id}. Nothing to delete.")
                return True

            # Extract message IDs
            message_ids = [message_item['id'] for message_item in messages_to_delete_list if message_item.get('id')]
            
            if not message_ids:
                logger.error(f"Found {len(messages_to_delete_list)} messages for chat_id: {chat_id} but none had valid IDs.")
                return False
            
            logger.info(f"Found {len(message_ids)} messages to delete for chat_id: {chat_id}. Using bulk delete.")
            
            # Use bulk delete for efficiency
            success = await self.directus_service.bulk_delete_items(collection='messages', item_ids=message_ids)
            
            if success:
                logger.info(f"Successfully deleted all {len(message_ids)} messages for chat_id: {chat_id}.")
            else:
                logger.warning(f"Bulk delete failed for messages of chat_id: {chat_id}.")
            
            return success
        except Exception as e:
            logger.error(f"Error deleting all messages for chat_id: {chat_id}: {e}", exc_info=True)
            return False

    async def delete_message_by_client_id(self, chat_id: str, client_message_id: str) -> bool:
        """
        Deletes a single message from the 'messages' collection by its client_message_id.
        Verifies the message belongs to the specified chat_id for safety.
        """
        logger.info(f"Attempting to delete message with client_message_id: {client_message_id} from chat: {chat_id}")
        try:
            await self.cleanup_assistant_speech_for_message(chat_id, client_message_id)
            # Query for the message by client_message_id AND chat_id (safety check)
            message_params = {
                'filter[client_message_id][_eq]': client_message_id,
                'filter[chat_id][_eq]': chat_id,
                'fields': 'id',
                'limit': 1
            }
            messages = await self.directus_service.get_items('messages', params=message_params)
            if not messages:
                logger.info(f"No message found with client_message_id: {client_message_id} in chat: {chat_id}. Nothing to delete.")
                return True  # Treat as success - message doesn't exist

            directus_id = messages[0].get('id')
            if not directus_id:
                logger.error(f"Found message with client_message_id: {client_message_id} but it has no Directus ID.")
                return False

            success = await self.directus_service.delete_item(collection='messages', item_id=directus_id)
            if success:
                logger.info(f"Successfully deleted message {client_message_id} (Directus ID: {directus_id}) from chat {chat_id}.")
            else:
                logger.warning(f"Failed to delete message {client_message_id} (Directus ID: {directus_id}) from chat {chat_id}.")
            return success
        except Exception as e:
            logger.error(f"Error deleting message {client_message_id} from chat {chat_id}: {e}", exc_info=True)
            return False

    async def persist_delete_chat(self, chat_id: str, *, hashed_user_id: str | None = None) -> bool:
        """
        Deletes a chat item from the 'chats' collection.
        NOTE: This method ONLY deletes the chat record itself.
        Messages and drafts should be deleted separately before calling this method.
        """
        logger.info(f"Attempting to delete chat {chat_id} from Directus.")
        try:
            from backend.core.api.app.services.chat_deletion_fence import require_chat_deletion_fence

            await require_chat_deletion_fence(
                self.directus_service, chat_id, hashed_user_id=hashed_user_id,
            )
            await self.cleanup_assistant_speech_for_chat(chat_id)
            success = await self.directus_service.delete_item(collection='chats', item_id=chat_id)
            if success:
                logger.info(f"Successfully deleted chat {chat_id} from Directus.")
                return True
            else:
                logger.warning(f"Failed to delete chat {chat_id}. It might not exist or an API error occurred.")
                return False
        except Exception as e:
            logger.error(f"Error deleting chat {chat_id} from Directus: {e}", exc_info=True)
            return False

    async def cleanup_assistant_speech_for_chat(self, chat_id: str) -> None:
        """Tombstone and enqueue speech cleanup before any chat-content deletion."""
        await self._cleanup_assistant_speech(chat_id)

    async def cleanup_assistant_speech_for_message(self, chat_id: str, assistant_message_id: str) -> None:
        """Tombstone and enqueue speech cleanup before one message is deleted."""
        await self._cleanup_assistant_speech(chat_id, assistant_message_id=assistant_message_id)

    async def _cleanup_assistant_speech(self, chat_id: str, *, assistant_message_id: str | None = None) -> None:
        params: Dict[str, Any] = {
            "filter[chat_id][_eq]": chat_id,
            "fields": "user_id,assistant_message_id",
            "limit": -1,
        }
        if assistant_message_id:
            params["filter[assistant_message_id][_eq]"] = assistant_message_id
        identities = set()
        # Segments remain discoverable even if an interrupted publication has no
        # manifest. Empty manifests still need cleanup after cancellation.
        for collection in ("assistant_speech_manifests", "assistant_speech_segments"):
            rows = await self.directus_service.get_items(collection, params=params, no_cache=True, raise_on_error=True)
            if not isinstance(rows, list):
                raise RuntimeError("Assistant speech cleanup inventory unavailable")
            for row in rows:
                user_id, message_id = row.get("user_id"), row.get("assistant_message_id")
                if not user_id or not message_id:
                    raise RuntimeError("Assistant speech cleanup owner identity unavailable")
                identities.add((str(user_id), str(message_id)))
        for user_id, message_id in sorted(identities):
            # Do not gate dispatch on a status change: broker failure can leave
            # cancelled rows that the next deletion attempt must dispatch again.
            rows = await self.directus_service.get_items(
                "assistant_speech_segments", params={
                    "filter[user_id][_eq]": user_id, "filter[chat_id][_eq]": chat_id,
                    "filter[assistant_message_id][_eq]": message_id, "limit": -1,
                }, no_cache=True, raise_on_error=True,
            )
            if not isinstance(rows, list):
                raise RuntimeError("Assistant speech cancellation inventory unavailable")
            for row in rows:
                if row.get("status") != "cancelled":
                    row_id = row.get("id") or row.get("segment_id")
                    if not row_id or not await self.directus_service.update_item(
                        "assistant_speech_segments", str(row_id), {"status": "cancelled"},
                    ):
                        raise RuntimeError("Assistant speech cancellation failed")
            _enqueue_assistant_speech_deletion(chat_id, user_id, message_id)

    async def update_chat_read_status(self, chat_id: str, unread_count: int) -> bool:
        """
        Updates the read status (unread count) for a chat in Directus.
        This is used for immediate updates when user marks chat as read.
        """
        logger.info(f"Updating read status for chat {chat_id}: unread_count = {unread_count}")
        try:
            # INTENTIONALLY not updating updated_at here.
            # updated_at is used as a fallback tiebreaker in chat sorting — bumping it
            # when marking a chat as read would cause old chats to silently jump to the
            # top of the list on the next cache warming / sync cycle.
            # Read status is a view-tracking concern and must not affect sort order.
            update_data = {
                "unread_count": unread_count,
            }
            
            success = await self.directus_service.update_item('chats', chat_id, update_data)
            if success:
                logger.info(f"Successfully updated read status for chat {chat_id}")
                return True
            else:
                logger.error(f"Failed to update read status for chat {chat_id}")
                return False
        except Exception as e:
            logger.error(f"Error updating read status for chat {chat_id}: {e}", exc_info=True)
            return False
