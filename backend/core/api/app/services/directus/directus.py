import os
import hashlib
import time
import logging
import json
import httpx # Import httpx
import re
from copy import deepcopy
from datetime import datetime, timezone
from backend.core.api.app.services.cache import CacheService
from backend.core.api.app.utils.encryption import EncryptionService

from typing import List, Dict, Any, Optional

# Import method implementations
from backend.core.api.app.services.directus.auth_methods import (
    get_auth_lock, clear_tokens, validate_token, login_admin, ensure_auth_token
)
from backend.core.api.app.services.directus import items_gateway_routing
from backend.core.api.app.services.directus.api_methods import _make_api_request, create_item, create_items, delete_item, delete_items # Import delete methods
from backend.core.api.app.services.directus.invite_methods import get_invite_code, get_all_invite_codes, consume_invite_code
from backend.core.api.app.services.directus.gift_card_methods import (
    get_gift_card_by_code, 
    get_all_gift_cards, 
    redeem_gift_card,
    create_gift_card,
    record_gift_card_redemption,
    get_user_redeemed_gift_cards,
    get_user_purchased_gift_cards
)
from backend.core.api.app.services.directus.chat_methods import ChatMethods # Import ChatMethods class
from backend.core.api.app.services.directus.chat_key_wrapper_methods import ChatKeyWrapperMethods
from backend.core.api.app.services.directus.chat_model_preference_methods import (
    ChatModelPreferenceMethods,
    create_chat_preference_reader,
    create_chat_preference_writer,
)
from backend.core.api.app.services.chat_recovery_service import (
    create_chat_cleanup_writer,
    create_personal_chat_draft_writer,
)
# from backend.core.api.app.services.directus.app_memory_methods import AppMemoryMethods # Old import, replaced
from backend.core.api.app.services.directus.app_settings_and_memories_methods import AppSettingsAndMemoriesMethods # New import
from backend.core.api.app.services.directus.usage import UsageMethods # Corrected import
from backend.core.api.app.services.directus.analytics_methods import (
    AnalyticsMethods,
    create_analytics_reader,
    create_analytics_writer,
)
from backend.core.api.app.services.directus.app_analytics_rollup_methods import (
    AppAnalyticsRollupMethods,
    create_analytics_rollup_writer,
)
from backend.core.api.app.services.directus.embed_methods import EmbedMethods # Import EmbedMethods class
from backend.core.api.app.services.directus.project_methods import ProjectMethods
from backend.core.api.app.services.directus.project_commit_methods import ProjectCommitMethods
from backend.core.api.app.services.directus.team_methods import TeamMethods
from backend.core.api.app.services.directus.user_plan_methods import UserPlanMethods
from backend.core.api.app.services.directus.user_task_methods import UserTaskMethods
from backend.core.api.app.services.directus.admin_methods import AdminMethods # Import AdminMethods class
from backend.core.api.app.services.personal_privacy_snapshot import create_personal_privacy_snapshot_client
from backend.core.api.app.services.email_delivery_feedback import create_email_feedback_client
from backend.core.api.app.services.directus.account_profile_routing import (
    create_account_profile_client,
    create_account_security_client,
    create_account_settings_client,
    create_account_billing_client,
    create_account_safety_client,
    create_account_credentials_client,
    create_account_deletion_client,
)
from backend.core.api.app.services.directus.user.session_revocation import create_session_revocation_client

from backend.core.api.app.services.directus.health_event_methods import (
    HealthEventMethods,
    create_health_event_reader,
    create_health_event_writer,
)
from backend.core.api.app.services.directus.onboarding_usecase_methods import (
    OnboardingUsecaseMethods,
    create_onboarding_usecase_writer,
)
from backend.core.api.app.services.directus.user_daily_inspiration_methods import UserDailyInspirationMethods # Import UserDailyInspirationMethods class
from backend.core.api.app.services.directus.daily_inspiration_pool_methods import DailyInspirationPoolMethods  # Pool of cleartext inspirations for default selection
from backend.core.api.app.services.directus.daily_inspiration_defaults_methods import DailyInspirationDefaultsMethods  # Daily-selected top 3 per language
from backend.core.api.app.services.inspiration_data_client import (
    create_inspiration_audit_client,
    create_inspiration_counter_client,
    create_inspiration_data_client,
    create_inspiration_pool_writer,
    create_inspiration_write_client,
    create_user_inspirations_open_writer,
    create_user_inspirations_reader,
    create_user_inspirations_writer,
)
from backend.core.api.app.services.directus.reminder_methods import (
    ReminderMethods,
    create_reminder_owner_reader,
    create_reminder_owner_writer,
    create_reminder_system_reader,
    create_reminder_system_writer,
    create_reminder_writer,
)
from backend.core.api.app.services.directus.user_identity_methods import UserIdentityMethods, create_user_existence_reader
from backend.core.api.app.services.directus.upload_image_index_methods import (
    UploadImageIndexMethods,
    create_upload_image_index_reader,
)
from backend.core.api.app.services.directus.apple_iap_transaction_methods import AppleIAPTransactionMethods  # Apple IAP idempotency ledger
from backend.core.api.app.services.directus.user.user_creation import create_user
from backend.core.api.app.services.directus.user.user_authentication import login_user, login_user_with_lookup_hash, create_trusted_user_session, logout_user, logout_all_sessions, refresh_token
from backend.core.api.app.services.directus.user.user_lookup import get_user_by_hashed_email, get_user_by_hashed_username, hash_username, get_total_users_count, get_active_users_since, get_completed_signups_count, get_user_fields_direct, authenticate_user_by_lookup_hash, add_user_lookup_hash, get_user_by_subscription_id
from backend.core.api.app.services.directus.user.user_profile import get_user_profile, get_tfa_backup_code_hashes
from backend.core.api.app.services.directus.user.delete_user import delete_user
from backend.core.api.app.services.directus.user.update_user import update_user
# Import device management methods
from backend.core.api.app.services.directus.user.device_management import add_user_device_hash, get_user_device_hashes # Updated imports
# Import API key device management methods
from backend.core.api.app.services.directus.api_key_device_methods import (
    get_api_key_device_by_hash,
    get_api_key_device_by_id,
    create_api_key_device,
    update_api_key_device_last_access,
    get_api_key_devices,
    approve_api_key_device,
    revoke_api_key_device,
    get_pending_api_key_devices,
    update_api_key_device_name
)

logger = logging.getLogger(__name__)


DIRECTUS_GET_URL_MAX_BYTES = 4096
DIRECTUS_SEARCH_BODY_MAX_BYTES = 512 * 1024


def _directus_search_query(params: dict[str, Any]) -> dict[str, Any]:
    """Preserve GET bracket predicates in Directus's structured SEARCH body.

    Directus documents SEARCH as a GET replacement with ``{"query": ...}``.
    Unrecognized/contradictory shapes fail rather than dropping a scope filter.
    """
    query: dict[str, Any] = {}

    def merge(target, key, value):
        if key not in target:
            target[key] = deepcopy(value)
        elif isinstance(target[key], dict) and isinstance(value, dict):
            for child, item in value.items():
                merge(target[key], child, item)
        elif target[key] != value:
            raise ValueError("Conflicting Directus SEARCH query parameters")

    for key, value in params.items():
        if not isinstance(key, str) or not re.fullmatch(r"[^\[\]]+(?:\[[^\[\]]+\])*", key):
            raise ValueError("Unsupported Directus SEARCH query parameter shape")
        parts = re.findall(r"[^\[\]]+", key)
        if any(part in {"__proto__", "prototype", "constructor"} for part in parts):
            raise ValueError("Unsafe Directus SEARCH query parameter")
        if key == "filter" and isinstance(value, str):
            value = json.loads(value)
            if not isinstance(value, dict):
                raise ValueError("Directus SEARCH filter must be an object")
        target = query
        for part in parts[:-1]:
            if part not in target:
                target[part] = {}
            if not isinstance(target[part], dict):
                raise ValueError("Conflicting Directus SEARCH query parameters")
            target = target[part]
        merge(target, parts[-1], value)

    def normalize(value):
        if isinstance(value, dict):
            if value and all(key.isdecimal() for key in value):
                if sorted(int(key) for key in value) != list(range(len(value))):
                    raise ValueError("Sparse Directus SEARCH query array")
                return [normalize(value[str(index)]) for index in range(len(value))]
            return {
                key: item.split(",") if key in {"_in", "_nin"} and isinstance(item, str) else normalize(item)
                for key, item in value.items()
            }
        if isinstance(value, list):
            return [normalize(item) for item in value]
        return value

    return normalize(query)


def _conditional_update_field_matches(field: str, expected: Any, persisted: Any) -> bool:
    if persisted == expected:
        return True
    if not field.endswith(("_at", "_until")):
        return False
    if not isinstance(expected, (str, datetime)) or not isinstance(persisted, (str, datetime)):
        return False
    try:
        expected_at = expected if isinstance(expected, datetime) else datetime.fromisoformat(expected.replace("Z", "+00:00"))
        persisted_at = persisted if isinstance(persisted, datetime) else datetime.fromisoformat(persisted.replace("Z", "+00:00"))
    except ValueError:
        return False
    # Directus stores datetime fields as UTC with second precision. A fallback
    # read can acknowledge that representation while version/state fields must
    # still match exactly, preserving the conditional update's concurrency guard.
    expected_at = expected_at.replace(tzinfo=timezone.utc) if expected_at.tzinfo is None else expected_at.astimezone(timezone.utc)
    persisted_at = persisted_at.replace(tzinfo=timezone.utc) if persisted_at.tzinfo is None else persisted_at.astimezone(timezone.utc)
    return expected_at.replace(microsecond=0) == persisted_at.replace(microsecond=0)


class DirectusService:
    """
    Service for interacting with Directus CMS API
    """
    
    def __init__(self, cache_service: CacheService = None, encryption_service: EncryptionService = None): # Added encryption_service parameter
        self.base_url = os.getenv("CMS_URL", "http://cms:8055")
        self.token = os.getenv("DIRECTUS_TOKEN")
        self.admin_email = os.getenv("DATABASE_ADMIN_EMAIL")
        self.admin_password = os.getenv("DATABASE_ADMIN_PASSWORD")
        self.auth_token = None
        self.admin_token = None
        self._auth_lock = None
        self.max_retries = int(os.getenv("DIRECTUS_MAX_RETRIES", "3"))
        
        self._owns_cache_service = cache_service is None
        self.cache = cache_service or CacheService()
        self.cache_ttl = int(os.getenv("DIRECTUS_CACHE_TTL", "3600"))
        # Directus' default ACCESS_TOKEN_TTL is 15 minutes. Cache admin tokens a
        # little shorter so refreshes happen before Directus starts returning 401s.
        self.token_ttl = int(os.getenv("DIRECTUS_TOKEN_TTL", "840"))
        # Use injected encryption_service or create one if not provided (though it should be provided from main.py)
        self.encryption_service = encryption_service or EncryptionService()
        self._client = httpx.AsyncClient() # Initialize the client
        
        if self.token:
            masked_token = self.token[:4] + "..." + self.token[-4:] if len(self.token) > 8 else "****"
            logger.info(f"DirectusService initialized with URL: {self.base_url}, Token: {masked_token}")
        else:
            logger.warning("DirectusService initialized WITHOUT a token! Will try to authenticate with admin credentials.")

        # Initialize method groups
        self.app_settings_and_memories = AppSettingsAndMemoriesMethods(self) # New combined methods
        self.usage = UsageMethods(self, self.encryption_service)
        self._analytics_reader = create_analytics_reader()
        self._analytics_writer = create_analytics_writer()
        self.analytics = AnalyticsMethods(self, self._analytics_reader, self._analytics_writer)
        self._analytics_rollup_writer = create_analytics_rollup_writer()
        self.analytics_rollup = AppAnalyticsRollupMethods(self, self._analytics_rollup_writer)
        self.chat = ChatMethods(self) # Initialize ChatMethods
        self.chat_key_wrapper = ChatKeyWrapperMethods(self) # Initialize chat key wrapper migration/read helpers
        self._chat_preference_reader = create_chat_preference_reader()
        self._chat_preference_writer = create_chat_preference_writer()
        self._chat_cleanup_writer = create_chat_cleanup_writer()
        self._personal_chat_draft_writer = create_personal_chat_draft_writer()
        self.chat_model_preference = ChatModelPreferenceMethods(
            self, self._chat_preference_reader, self._chat_preference_writer,
        )
        self.embed = EmbedMethods(self) # Initialize EmbedMethods
        self.project = ProjectMethods(self) # Initialize ProjectMethods
        self.project_commit = ProjectCommitMethods(self) # Native Project commits (append-only snapshots)
        self.team = TeamMethods(self) # Initialize Teams V1 team/membership methods
        self.user_plan = UserPlanMethods(self) # Initialize Plans V1 user-facing plan methods
        self.user_task = UserTaskMethods(self) # Initialize Tasks V1 user-facing task methods
        self.admin = AdminMethods(self) # Initialize AdminMethods
        self._personal_privacy_snapshot_client = create_personal_privacy_snapshot_client()
        self._email_feedback_client = create_email_feedback_client()
        self._account_profile_client = create_account_profile_client()
        self._account_security_client = create_account_security_client()
        self._account_settings_client = create_account_settings_client()
        self._account_billing_client = create_account_billing_client()
        self._account_safety_client = create_account_safety_client()
        self._account_credentials_client = create_account_credentials_client()
        self._account_deletion_client = create_account_deletion_client()
        self._session_revocation_client = create_session_revocation_client()
        self._health_event_reader = create_health_event_reader()
        self._health_event_writer = create_health_event_writer()
        self.health_event = HealthEventMethods(self, self._health_event_reader, self._health_event_writer)
        self._onboarding_usecase_writer = create_onboarding_usecase_writer()
        self.onboarding_usecases = OnboardingUsecaseMethods(self, self._onboarding_usecase_writer)

        self._user_inspirations_reader = create_user_inspirations_reader()
        self._user_inspirations_open_writer = create_user_inspirations_open_writer()
        self._user_inspirations_writer = create_user_inspirations_writer()
        self.user_daily_inspiration = UserDailyInspirationMethods(
            self, self._user_inspirations_reader, self._user_inspirations_open_writer,
            self._user_inspirations_writer,
        )
        self._inspiration_data_client = create_inspiration_data_client()
        self._inspiration_write_client = create_inspiration_write_client()
        self._inspiration_audit_client = create_inspiration_audit_client()
        self._inspiration_counter_client = create_inspiration_counter_client()
        self._inspiration_pool_writer = create_inspiration_pool_writer()
        self.inspiration_pool = DailyInspirationPoolMethods(
            self, self._inspiration_data_client, self._inspiration_audit_client,
            self._inspiration_counter_client, self._inspiration_pool_writer,
        )
        self.inspiration_defaults = DailyInspirationDefaultsMethods(
            self, self._inspiration_data_client, self._inspiration_write_client, self._inspiration_audit_client,
        )
        self._reminder_owner_reader = create_reminder_owner_reader()
        self._reminder_system_reader = create_reminder_system_reader()
        self._reminder_writer = create_reminder_writer()
        self._reminder_owner_writer = create_reminder_owner_writer()
        self._reminder_system_writer = create_reminder_system_writer()
        self.reminder = ReminderMethods(
            self, self._reminder_owner_reader, self._reminder_system_reader, self._reminder_writer,
            self._reminder_owner_writer,
            self._reminder_system_writer,
        )
        self._user_existence_reader = create_user_existence_reader()
        self.user_identity = UserIdentityMethods(self, self._user_existence_reader)
        self._upload_image_index_reader = create_upload_image_index_reader()
        self.upload_image_index = UploadImageIndexMethods(self, self._upload_image_index_reader)
        self.apple_iap_transactions = AppleIAPTransactionMethods(self)  # Durable Apple IAP fulfillment ledger
        
        # Initialize server stats service
        from backend.core.api.app.services.server_stats_service import ServerStatsService
        self.stats = ServerStatsService(self.cache, self)

    async def close(self):
        """Close the httpx client."""
        if self._inspiration_data_client is not None:
            await self._inspiration_data_client.aclose()
        if self._inspiration_write_client is not None:
            await self._inspiration_write_client.aclose()
        if self._inspiration_audit_client is not None:
            await self._inspiration_audit_client.aclose()
        if self._inspiration_counter_client is not None:
            await self._inspiration_counter_client.aclose()
        if self._inspiration_pool_writer is not None:
            await self._inspiration_pool_writer.aclose()
        if self._user_inspirations_reader is not None:
            await self._user_inspirations_reader.aclose()
        if self._user_inspirations_open_writer is not None:
            await self._user_inspirations_open_writer.aclose()
        if self._user_inspirations_writer is not None:
            await self._user_inspirations_writer.aclose()
        if self._health_event_reader is not None:
            await self._health_event_reader.aclose()
        if self._health_event_writer is not None:
            await self._health_event_writer.aclose()
        if self._onboarding_usecase_writer is not None:
            await self._onboarding_usecase_writer.aclose()
        if self._analytics_reader is not None:
            await self._analytics_reader.aclose()
        if self._analytics_writer is not None:
            await self._analytics_writer.aclose()
        if self._analytics_rollup_writer is not None:
            await self._analytics_rollup_writer.aclose()
        if self._reminder_owner_reader is not None:
            await self._reminder_owner_reader.aclose()
        if self._reminder_system_reader is not None:
            await self._reminder_system_reader.aclose()
        if self._reminder_writer is not None:
            await self._reminder_writer.aclose()
        if self._reminder_owner_writer is not None:
            await self._reminder_owner_writer.aclose()
        if self._reminder_system_writer is not None:
            await self._reminder_system_writer.aclose()
        if self._user_existence_reader is not None:
            await self._user_existence_reader.aclose()
        if self._chat_preference_reader is not None:
            await self._chat_preference_reader.aclose()
        if self._chat_preference_writer is not None:
            await self._chat_preference_writer.aclose()
        if self._chat_cleanup_writer is not None:
            await self._chat_cleanup_writer.aclose()
        if self._personal_chat_draft_writer is not None:
            await self._personal_chat_draft_writer.aclose()
        if self._personal_privacy_snapshot_client is not None:
            await self._personal_privacy_snapshot_client.aclose()
        if self._email_feedback_client is not None:
            await self._email_feedback_client.aclose()
        if self._account_profile_client is not None:
            await self._account_profile_client.aclose()
        if self._account_security_client is not None:
            await self._account_security_client.aclose()
        if self._account_settings_client is not None:
            await self._account_settings_client.aclose()
        if self._account_billing_client is not None:
            await self._account_billing_client.aclose()
        if self._account_safety_client is not None:
            await self._account_safety_client.aclose()
        if self._account_credentials_client is not None:
            await self._account_credentials_client.aclose()
        if self._account_deletion_client is not None:
            await self._account_deletion_client.aclose()
        if self._session_revocation_client is not None:
            await self._session_revocation_client.aclose()
        if self._upload_image_index_reader is not None:
            await self._upload_image_index_reader.aclose()
        await self._client.aclose()
        logger.info("DirectusService httpx client closed.")
        if self._owns_cache_service and self.cache is not None:
            await self.cache.close()

    async def get_items(
        self,
        collection,
        params=None,
        no_cache=True,
        return_none_on_403: bool = False,
        admin_required: bool = False,
        raise_on_error: bool = False,
    ):
        """
        Fetch items from a Directus collection with optional query params.
        Returns the list of items directly.
        
        For sensitive collections like 'directus_users', ensures admin token is used.
        """
        # System collections are accessed directly, not via /items/
        # mapping directus_users -> /users, directus_roles -> /roles, etc.
        if collection.startswith('directus_'):
            system_path = collection.replace('directus_', '')
            url = f"{self.base_url}/{system_path}"
        elif collection == 'users':
            url = f"{self.base_url}/users"
        else:
            url = f"{self.base_url}/items/{collection}"
        
        # For sensitive collections like directus_users, ensure we use admin token
        # user_passkeys contains user_id which requires admin permissions
        # usage collection contains encrypted user data and requires admin permissions
        # directus_sessions is a system collection that requires admin permissions
        sensitive_collections = ['users', 'directus_users', 'directus_roles', 'directus_permissions', 'user_passkeys', 'usage', 'usage_period_rollups', 'directus_sessions']
        
        # GET and SEARCH route identically, so one check covers both transports.
        if items_gateway_routing.routes_to_gateway("GET", url, self.base_url):
            # The Rust items gateway has its own service token; no Directus login.
            headers = {}
        elif admin_required or collection in sensitive_collections:
            # Ensure we have a valid admin token for sensitive collections
            admin_token = await self.ensure_auth_token(admin_required=True)
            if not admin_token:
                # This is critical because callers explicitly requested admin access.
                logger.error(f"Failed to get admin token for collection: {collection}")
                if raise_on_error:
                    raise RuntimeError(f"Directus admin authentication failed for {collection}")
                return []
            headers = {"Authorization": f"Bearer {admin_token}"}
            logger.info(f"Using admin token for collection: {collection}")
        else:
            # Let _make_api_request attach and refresh the regular API token.
            # Passing self.token here would make a stale token look caller-owned
            # and bypass the refresh path.
            headers = {}
        
        # Optionally bypass Directus cache using no-store
        if no_cache:
            headers["Cache-Control"] = "no-store" # Use no-store as per docs for CACHE_SKIP_ALLOWED
            # Ensure params is a dictionary to add our cache-busting timestamp
            current_params = dict(params or {})
            current_params["_ts"] = str(time.time_ns()) # Timestamp for cache busting
            # The "cache!=clear" parameter is not standard; Cache-Control header is preferred.
        else:
            current_params = dict(params or {}) # Make a copy to avoid modifying original

        # Mixed nested and bracket predicates must stay conjunctive. Sending a
        # JSON filter alongside filter[...] otherwise risks parser collisions.
        if "filter" in current_params and any(key.startswith("filter[") for key in current_params):
            combined_filter = _directus_search_query(current_params)["filter"]
            current_params = {key: value for key, value in current_params.items() if not key.startswith("filter[")}
            current_params["filter"] = combined_filter
        
        # Directus requires complex query parameters (filter, sort, etc.) to be JSON-encoded
        # httpx doesn't automatically JSON-encode nested dicts, so we need to do it manually
        if "filter" in current_params and isinstance(current_params["filter"], dict):
            current_params["filter"] = json.dumps(current_params["filter"])
        
        # Directus accepts sort as a string for single field sorting
        # For multiple fields, Directus expects comma-separated string or multiple sort[] parameters
        # Never JSON-encode sort as an array - Directus doesn't handle that format in query strings
        if "sort" in current_params:
            # Ensure sort is always a string, never a list or other type
            if isinstance(current_params["sort"], list):
                # Convert list to comma-separated string (Directus format for multiple sorts)
                current_params["sort"] = ",".join(str(s) for s in current_params["sort"])
            else:
                # Ensure it's a string (convert if needed)
                current_params["sort"] = str(current_params["sort"])
            logger.debug(f"Directus get_items sort parameter: '{current_params['sort']}' (type: {type(current_params['sort']).__name__})")
        
        # _make_api_request returns an httpx.Response object.
        # Measure encoded parameters without constructing an httpx.URL: httpx
        # itself rejects huge query components before a SEARCH can be selected.
        encoded_url_bytes = len(url.encode("utf-8")) + 1 + len(str(httpx.QueryParams(current_params)).encode("utf-8"))
        if encoded_url_bytes > DIRECTUS_GET_URL_MAX_BYTES:
            # Official API reference: SEARCH is the read-only GET alternative
            # for filters that exceed URL/header limits. Keep scope in the body.
            body = {"query": _directus_search_query(current_params)}
            body_size = len(json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
            if body_size > DIRECTUS_SEARCH_BODY_MAX_BYTES:
                raise RuntimeError("Directus SEARCH query exceeds bounded request size")
            response_obj = await self._make_api_request("SEARCH", url, headers=headers, json=body)
        else:
            response_obj = await self._make_api_request("GET", url, headers=headers, params=current_params)

        if response_obj is None:
            logger.error(f"Directus get_items for '{collection}': _make_api_request returned None.")
            if raise_on_error:
                raise RuntimeError(f"Directus request returned no response for {collection}")
            return []

        try:
            if 200 <= response_obj.status_code < 300:
                response_json = response_obj.json() # Parse JSON from the response object
                if response_json and isinstance(response_json, dict) and "data" in response_json:
                    if isinstance(response_json["data"], list):
                        return response_json["data"]  # Return the list of items
                    else:
                        logger.error(f"Directus get_items for '{collection}': 'data' field is not a list. Response JSON: {response_json}")
                        if raise_on_error:
                            raise RuntimeError(f"Directus returned invalid data for {collection}")
                        return []
                elif response_json and isinstance(response_json, list): # If API directly returns a list
                    return response_json
                else:
                    logger.warning(f"Directus get_items for '{collection}': Unexpected JSON structure. Response JSON: {response_json}")
                    if raise_on_error:
                        raise RuntimeError(f"Directus returned an invalid response for {collection}")
                    return []
            elif response_obj.status_code == 403:
                # Log detailed error for 403 Forbidden
                try:
                    error_json = response_obj.json()
                    error_detail = error_json.get("errors", [{}])[0].get("message", "Unknown permission error")
                    logger.error(f"Directus get_items for '{collection}': Permission denied (403). Error: {error_detail}. Params: {current_params}")
                    # Log the actual URL that was requested for debugging
                    logger.error(f"Directus get_items for '{collection}': Request URL would be: {url}?{chr(38).join(f'{k}={v}' for k, v in current_params.items())}")
                except Exception:
                    logger.error(f"Directus get_items for '{collection}': Permission denied (403). Response text: {response_obj.text[:500]}")
                # Returning None here allows callers to detect permission errors and retry with safer field sets.
                if return_none_on_403:
                    return None
                if raise_on_error:
                    raise RuntimeError(f"Directus denied access to {collection}")
                return []
            else:
                logger.warning(f"Directus get_items for '{collection}' failed with status {response_obj.status_code}. Response text: {response_obj.text[:200]}")
                if raise_on_error:
                    raise RuntimeError(f"Directus request failed for {collection}")
                return []
        except Exception as e: # Catch JSONDecodeError or other parsing issues
            logger.error(f"Directus get_items for '{collection}': Error parsing JSON response. Status: {response_obj.status_code}, Error: {e}, Response text: {response_obj.text[:200]}", exc_info=True)
            if raise_on_error:
                raise
            return []

    # Item creation method
    create_item = create_item # Assign the imported method
    create_items = create_items

    async def create_encryption_key(self, hashed_user_id: str, login_method: str, encrypted_key: str, salt: str, key_iv: Optional[str] = None) -> bool:
        """
        Creates a new record in the encryption_keys collection.
        """
        payload = {
            "hashed_user_id": hashed_user_id,
            "login_method": login_method,
            "encrypted_key": encrypted_key,
            "salt": salt,
        }
        if key_iv:
            payload["key_iv"] = key_iv
        try:
            success, created_item = await self.create_item("encryption_keys", payload)
            if success and created_item:
                logger.info(f"Successfully created encryption key for hashed_user_id: {hashed_user_id}")
                return True
            else:
                logger.error(f"Failed to create encryption key for hashed_user_id: {hashed_user_id} - no item returned.")
                return False
        except Exception as e:
            logger.error(f"Exception creating encryption key for hashed_user_id: {hashed_user_id}: {e}", exc_info=True)
            return False

    async def get_encryption_key(self, hashed_user_id: str, login_method: str) -> Optional[Dict[str, str]]:
        """
        Retrieves the encrypted key, salt, and IV for a user and login method.
        """
        params = {
            "filter[hashed_user_id][_eq]": hashed_user_id,
            "filter[login_method][_eq]": login_method,
            "fields": "encrypted_key,salt,key_iv",
            "limit": 1
        }
        try:
            items = await self.get_items("encryption_keys", params)
            if items:
                return items[0]
            return None
        except Exception as e:
            logger.error(f"Exception getting encryption key for hashed_user_id: {hashed_user_id}: {e}", exc_info=True)
            return None

    async def delete_encryption_key(self, hashed_user_id: str, login_method: str) -> bool:
        """
        Deletes an encryption key record by hashed_user_id and login_method.
        
        Args:
            hashed_user_id: SHA256 hash of the user's UUID
            login_method: The login method (e.g., 'api_key_{key_hash}', 'passkey_{credential_id_hash}')
            
        Returns:
            True if deleted successfully, False otherwise
        """
        try:
            # First find the encryption key record
            encryption_key = await self.get_encryption_key(hashed_user_id, login_method)
            if not encryption_key:
                logger.warning(f"Encryption key not found for deletion: hashed_user_id={hashed_user_id[:8]}..., login_method={login_method}")
                return False
            
            # Get the record ID (Directus auto-generates IDs, we need to query by fields to get ID)
            params = {
                "filter[hashed_user_id][_eq]": hashed_user_id,
                "filter[login_method][_eq]": login_method,
                "fields": "id",
                "limit": 1
            }
            items = await self.get_items("encryption_keys", params)
            if not items or len(items) == 0:
                logger.warning(f"Encryption key record not found for deletion: hashed_user_id={hashed_user_id[:8]}..., login_method={login_method}")
                return False
            
            encryption_key_id = items[0].get("id")
            if not encryption_key_id:
                logger.error(f"Encryption key record missing ID: hashed_user_id={hashed_user_id[:8]}..., login_method={login_method}")
                return False
            
            # Delete the encryption key record
            success = await self.delete_item("encryption_keys", encryption_key_id)
            if success:
                logger.info(f"Successfully deleted encryption key for hashed_user_id={hashed_user_id[:8]}..., login_method={login_method}")
            return success
        except Exception as e:
            logger.error(f"Exception deleting encryption key for hashed_user_id={hashed_user_id[:8]}..., login_method={login_method}: {e}", exc_info=True)
            return False

    async def get_any_passkey_encryption_key(self, hashed_user_id: str) -> Optional[Dict[str, str]]:
        """
        Retrieves ANY valid passkey encryption key for a user.
        Used when we know the user authenticated via passkey but don't have the specific credential ID hash.
        """
        params = {
            "filter[hashed_user_id][_eq]": hashed_user_id,
            "filter[login_method][_starts_with]": "passkey_",
            "fields": "encrypted_key,salt,key_iv",
            "limit": 1
        }
        try:
            items = await self.get_items("encryption_keys", params)
            if items:
                return items[0]
            return None
        except Exception as e:
            logger.error(f"Exception getting any passkey encryption key for hashed_user_id: {hashed_user_id}: {e}", exc_info=True)
            return None

    # Passkey management methods
    async def create_passkey(
        self,
        hashed_user_id: str,
        user_id: str,
        credential_id: str,
        public_key_cose_b64: str,
        aaguid: str,
        public_key_jwk: Optional[Dict[str, Any]] = None,
        encrypted_device_name: Optional[str] = None
    ) -> bool:
        """
        Creates a new passkey record in the user_passkeys collection.
        
        Args:
            hashed_user_id: SHA256 hash of the user's UUID (for privacy-preserving lookups)
            user_id: Direct reference to user_id for efficient lookups
            credential_id: Base64-encoded credential ID from WebAuthn
            public_key_cose_b64: Public key in COSE format (base64-encoded CBOR bytes) - REQUIRED for py_webauthn
            aaguid: Authenticator Attestation Globally Unique Identifier
            public_key_jwk: Public key in JWK format (optional, for backward compatibility)
            encrypted_device_name: Optional encrypted user-friendly device name
            
        Returns:
            True if passkey was created successfully, False otherwise
        """
        # Get current Unix timestamp (integer) for all timestamp fields
        # registered_at, created_at, and updated_at will all be the same value
        # since the passkey is being registered/created right now
        current_timestamp = int(time.time())
        
        payload = {
            "hashed_user_id": hashed_user_id,
            "user_id": user_id,
            "credential_id": credential_id,
            "public_key_cose": public_key_cose_b64,
            "aaguid": aaguid,
            "sign_count": 0,
            "usage_count": 0,
            "registered_at": current_timestamp,
            "created_at": current_timestamp,
            "updated_at": current_timestamp,
        }
        if public_key_jwk:
            payload["public_key_jwk"] = public_key_jwk
        if encrypted_device_name:
            payload["encrypted_device_name"] = encrypted_device_name
        
        try:
            created_item = await self.create_item("user_passkeys", payload)
            if created_item:
                logger.info(f"Successfully created passkey for hashed_user_id: {hashed_user_id[:8]}...")
                return True
            else:
                logger.error(f"Failed to create passkey for hashed_user_id: {hashed_user_id[:8]}... - no item returned.")
                return False
        except Exception as e:
            logger.error(f"Exception creating passkey for hashed_user_id: {hashed_user_id[:8]}...: {e}", exc_info=True)
            return False

    async def get_passkey_by_credential_id(self, credential_id: str) -> Optional[Dict[str, Any]]:
        """
        Retrieves a passkey by its credential ID.
        
        Args:
            credential_id: Base64-encoded credential ID
            
        Returns:
            Passkey record if found, None otherwise (includes hashed_user_id and user_id)
        """
        params = {
            "filter[credential_id][_eq]": credential_id,
            "fields": "id,hashed_user_id,user_id,credential_id,public_key_cose,public_key_jwk,aaguid,sign_count,encrypted_device_name,registered_at,last_used_at",
            "limit": 1
        }
        try:
            items = await self.get_items("user_passkeys", params)
            if items:
                return items[0]
            return None
        except Exception as e:
            logger.error(f"Exception getting passkey by credential_id: {e}", exc_info=True)
            return None

    async def update_passkey_sign_count(
        self,
        passkey_id: str,
        new_sign_count: int
    ) -> bool:
        """
        Updates the sign_count, usage_count, and last_used_at timestamp for a passkey.
        
        sign_count comes from the WebAuthn authenticator (many authenticators always return 0,
        so it's only useful for clone detection, not for tracking actual usage).
        usage_count is our own counter that reliably tracks how many times the passkey was used.
        
        Args:
            passkey_id: The passkey record ID
            new_sign_count: The new sign count value from the authenticator
            
        Returns:
            True if update was successful, False otherwise
        """
        # Use Unix timestamp (integer) for consistency with create_passkey
        # Directus will convert this to ISO format when returning via API
        current_timestamp = int(time.time())
        
        # First, get current usage_count to increment it
        try:
            current_passkey = await self.get_item("user_passkeys", passkey_id, {"fields": "usage_count"})
            current_usage_count = current_passkey.get("usage_count", 0) if current_passkey else 0
        except Exception:
            current_usage_count = 0
        
        update_data = {
            "sign_count": new_sign_count,
            "usage_count": current_usage_count + 1,
            "last_used_at": current_timestamp
        }
        try:
            updated_item = await self.update_item("user_passkeys", passkey_id, update_data)
            if updated_item:
                logger.info(f"Successfully updated sign_count for passkey {passkey_id[:6]}... to {new_sign_count}")
                return True
            else:
                logger.error(f"Failed to update sign_count for passkey {passkey_id[:6]}...")
                return False
        except Exception as e:
            logger.error(f"Exception updating passkey sign_count: {e}", exc_info=True)
            return False

    async def update_passkey_device_name(
        self,
        passkey_id: str,
        encrypted_device_name: str
    ) -> bool:
        """
        Updates the encrypted device name for a passkey.
        
        Args:
            passkey_id: The passkey record ID
            encrypted_device_name: The new encrypted device name
            
        Returns:
            True if update was successful, False otherwise
        """
        update_data = {
            "encrypted_device_name": encrypted_device_name
        }
        try:
            updated_item = await self.update_item("user_passkeys", passkey_id, update_data)
            if updated_item:
                logger.info(f"Successfully updated device name for passkey {passkey_id[:6]}...")
                return True
            else:
                logger.error(f"Failed to update device name for passkey {passkey_id[:6]}...")
                return False
        except Exception as e:
            logger.error(f"Exception updating passkey device name: {e}", exc_info=True)
            return False

    async def delete_passkey(self, passkey_id: str) -> bool:
        """
        Deletes a passkey record.
        
        Args:
            passkey_id: The passkey record ID
            
        Returns:
            True if deletion was successful, False otherwise
        """
        try:
            success = await self.delete_item("user_passkeys", passkey_id)
            if success:
                logger.info(f"Successfully deleted passkey {passkey_id[:6]}...")
                return True
            else:
                logger.error(f"Failed to delete passkey {passkey_id[:6]}...")
                return False
        except Exception as e:
            logger.error(f"Exception deleting passkey: {e}", exc_info=True)
            return False

    async def get_user_passkeys(self, hashed_user_id: str) -> List[Dict[str, Any]]:
        """
        Retrieves all passkeys for a user by hashed_user_id.
        
        Args:
            hashed_user_id: SHA256 hash of the user's UUID
            
        Returns:
            List of passkey records (includes encrypted_device_name)
        """
        params = {
            "filter[hashed_user_id][_eq]": hashed_user_id,
            "fields": "id,credential_id,encrypted_device_name,registered_at,last_used_at,sign_count,usage_count",
            "sort": "-last_used_at"  # Most recently used first
        }
        try:
            items = await self.get_items("user_passkeys", params)
            return items if items else []
        except Exception as e:
            logger.error(f"Exception getting user passkeys for hashed_user_id {hashed_user_id[:8]}...: {e}", exc_info=True)
            return []

    async def get_user_passkeys_by_user_id(self, user_id: str) -> List[Dict[str, Any]]:
        """
        Retrieves all passkeys for a user by user_id (UUID).
        Queries directly by user_id field for efficient lookups.
        Only returns essential fields needed for the settings UI.
        
        Args:
            user_id: The user's UUID
            
        Returns:
            List of passkey records with only essential fields:
            - id (for rename/delete operations)
            - encrypted_device_name (for display, client decrypts)
            - registered_at (registration timestamp)
            - last_used_at (last usage timestamp)
            - sign_count (WebAuthn authenticator counter, for clone detection)
            - usage_count (application-level usage counter for display)
        """
        params = {
            "filter[user_id][_eq]": user_id,
            "fields": "id,encrypted_device_name,registered_at,last_used_at,sign_count,usage_count",
            "sort": "-last_used_at"  # Most recently used first
        }
        try:
            items = await self.get_items("user_passkeys", params)
            return items if items else []
        except Exception as e:
            logger.error(f"Exception getting user passkeys for user_id {user_id[:8]}...: {e}", exc_info=True)
            return []

    async def get_user_id_from_hashed_user_id(self, hashed_user_id: str) -> Optional[str]:
        """
        Gets user_id from hashed_user_id by querying user_passkeys table.
        This is a reverse lookup - finds which user has this hashed_user_id.
        
        This is used for resident credential (passwordless) passkey login where we only have
        the credential_id and need to find the user.
        
        Args:
            hashed_user_id: SHA256 hash of the user's UUID
            
        Returns:
            user_id if found, None otherwise
            
        Note: This implementation queries user_passkeys table by indexed hashed_user_id field,
        which is much more efficient than batch-querying all users.
        """
        logger.debug(f"Attempting to get user_id from hashed_user_id: {hashed_user_id[:8]}...")
        try:
            # Query user_passkeys table with indexed hashed_user_id field (single query!)
            params = {
                "filter[hashed_user_id][_eq]": hashed_user_id,
                "fields": "user_id",  # Get user_id directly
                "limit": 1
            }
            passkeys = await self.get_items("user_passkeys", params=params, no_cache=True)
            
            if passkeys and len(passkeys) > 0:
                user_id = passkeys[0].get("user_id")
                if user_id:
                    logger.debug(f"Found user_id {user_id[:6]}... for hashed_user_id {hashed_user_id[:8]}...")
                    return user_id
                else:
                    logger.warning(f"user_passkeys record found but user_id is missing for hashed_user_id: {hashed_user_id[:8]}...")
                    return None
            else:
                logger.warning(f"No passkey found for hashed_user_id: {hashed_user_id[:8]}...")
                return None
        except Exception as e:
            logger.error(f"Exception getting user_id from hashed_user_id {hashed_user_id[:8]}...: {e}", exc_info=True)
            return None

    # =========================================================================
    # Account Recovery Helper Methods
    # =========================================================================
    
    async def get_encryption_keys_by_user(self, hashed_user_id: str) -> List[Dict[str, Any]]:
        """
        Retrieves all encryption keys for a user by hashed_user_id.
        Used during account recovery to check what login methods exist.
        
        Args:
            hashed_user_id: SHA256 hash of the user's UUID
            
        Returns:
            List of encryption key records with login_method info
        """
        params = {
            "filter[hashed_user_id][_eq]": hashed_user_id,
            "fields": "id,login_method,salt"
        }
        try:
            items = await self.get_items("encryption_keys", params)
            return items if items else []
        except Exception as e:
            logger.error(f"Exception getting encryption keys for hashed_user_id {hashed_user_id[:8]}...: {e}", exc_info=True)
            return []
    
    async def delete_encryption_keys_by_user(self, hashed_user_id: str) -> bool:
        """
        Deletes ALL encryption keys for a user.
        Used during full account reset to clear old login methods.
        
        Args:
            hashed_user_id: SHA256 hash of the user's UUID
            
        Returns:
            True if all deletions successful, False if any failed
        """
        try:
            # Get all encryption keys for this user
            encryption_keys = await self.get_encryption_keys_by_user(hashed_user_id)
            
            if not encryption_keys:
                logger.info(f"No encryption keys found to delete for hashed_user_id: {hashed_user_id[:8]}...")
                return True
            
            # Delete each encryption key
            success_count = 0
            for key in encryption_keys:
                key_id = key.get("id")
                if key_id:
                    try:
                        deleted = await self.delete_item("encryption_keys", key_id)
                        if deleted:
                            success_count += 1
                            logger.debug(f"Deleted encryption key {key_id} for hashed_user_id: {hashed_user_id[:8]}...")
                    except Exception as e:
                        logger.error(f"Failed to delete encryption key {key_id}: {e}")
            
            logger.info(f"Deleted {success_count}/{len(encryption_keys)} encryption keys for hashed_user_id: {hashed_user_id[:8]}...")
            return success_count == len(encryption_keys)
            
        except Exception as e:
            logger.error(f"Exception deleting encryption keys for hashed_user_id {hashed_user_id[:8]}...: {e}", exc_info=True)
            return False
    
    async def delete_all_passkeys_by_user(self, hashed_user_id: str) -> bool:
        """
        Deletes ALL passkeys for a user.
        Used during full account reset to clear old passkey credentials.
        
        Args:
            hashed_user_id: SHA256 hash of the user's UUID
            
        Returns:
            True if all deletions successful, False if any failed
        """
        try:
            # Get all passkeys for this user
            passkeys = await self.get_user_passkeys(hashed_user_id)
            
            if not passkeys:
                logger.info(f"No passkeys found to delete for hashed_user_id: {hashed_user_id[:8]}...")
                return True
            
            # Delete each passkey
            success_count = 0
            for passkey in passkeys:
                passkey_id = passkey.get("id")
                if passkey_id:
                    try:
                        deleted = await self.delete_item("user_passkeys", passkey_id)
                        if deleted:
                            success_count += 1
                            logger.debug(f"Deleted passkey {passkey_id} for hashed_user_id: {hashed_user_id[:8]}...")
                    except Exception as e:
                        logger.error(f"Failed to delete passkey {passkey_id}: {e}")
            
            logger.info(f"Deleted {success_count}/{len(passkeys)} passkeys for hashed_user_id: {hashed_user_id[:8]}...")
            return success_count == len(passkeys)
            
        except Exception as e:
            logger.error(f"Exception deleting passkeys for hashed_user_id {hashed_user_id[:8]}...: {e}", exc_info=True)
            return False

    async def get_user_api_keys_by_user_id(self, user_id: str) -> List[Dict[str, Any]]:
        """
        Retrieves all API keys for a user by user_id (UUID).
        Queries directly by user_id field for efficient lookups.
        
        Args:
            user_id: The user's UUID
            
        Returns:
            List of API key records with fields:
            - id (for delete operations)
            - key_hash (for validation)
            - encrypted_key_prefix (client decrypts for display)
            - encrypted_name (client decrypts for display)
            - full_access, scopes, credit_limit (authorization metadata)
            - expires_at (expiration timestamp)
            - last_used_at (last usage timestamp)
            - created_at (creation timestamp)
        """
        import hashlib

        hashed_user_id = hashlib.sha256(user_id.encode()).hexdigest()
        params = {
            "filter": {
                "_or": [
                    {"hashed_user_id": {"_eq": hashed_user_id}},
                    {"user_id": {"_eq": user_id}},
                ]
            },
            "fields": "id,key_hash,credential_version,encrypted_key_prefix,encrypted_name,full_access,scopes,credit_limit,expires_at,last_used_at,created_at",
            "sort": "-created_at"  # Most recently created first
        }
        try:
            items = await self.get_items("api_keys", params, admin_required=True, no_cache=True)
            return items if items else []
        except Exception as e:
            logger.error(f"Exception getting user API keys for user_id {user_id[:8]}...: {e}", exc_info=True)
            return []

    async def get_api_key_by_hash(self, key_hash: str) -> Optional[Dict[str, Any]]:
        """
        Retrieves an API key by its hash (for authentication).
        
        Args:
            key_hash: SHA-256 hash of the API key
            
        Returns:
            API key record if found, None otherwise
        """
        params = {
            "filter[key_hash][_eq]": key_hash,
            "fields": "id,user_id,hashed_user_id,key_hash,credential_version,encrypted_name,full_access,scopes,credit_limit,resource_key_grants,expires_at,last_used_at",
            "limit": 1
        }
        try:
            items = await self.get_items("api_keys", params, admin_required=True, no_cache=True)
            if items:
                return items[0]
            return None
        except Exception as e:
            logger.error(f"Exception getting API key by hash: {e}", exc_info=True)
            return None

    async def revoke_user_api_keys(self, user_id: str) -> bool:
        """Revoke all API bearers and their optional client-side key wrappers.

        Used for destructive account recovery. A failed bearer deletion is a
        hard failure because an old client must not retain online access.
        """
        hashed_user_id = hashlib.sha256(user_id.encode()).hexdigest()
        try:
            keys = await self.get_items(
                "api_keys",
                {
                    "filter": {"_or": [
                        {"hashed_user_id": {"_eq": hashed_user_id}},
                        {"user_id": {"_eq": user_id}},
                    ]},
                    "fields": "id,key_hash",
                    "limit": -1,
                },
                no_cache=True,
                admin_required=True,
                raise_on_error=True,
            )
            if not isinstance(keys, list):
                return False
            for key in keys:
                key_id = key.get("id")
                if not key_id or not await self.delete_api_key(key_id):
                    return False
                key_hash = key.get("key_hash")
                if key_hash:
                    await self.delete_encryption_key(hashed_user_id, f"api_key_{key_hash}")
            return True
        except Exception:
            logger.exception("Failed to revoke all API keys during destructive recovery")
            return False

    async def create_api_key(
        self,
        user_id: str,
        hashed_user_id: str,
        key_hash: str,
        encrypted_key_prefix: str,
        encrypted_name: str,
        credential_version: int = 2,
        full_access: bool = True,
        scopes: Optional[Dict[str, Any]] = None,
        credit_limit: Optional[Dict[str, Any]] = None,
        resource_key_grants: Optional[List[Dict[str, Any]]] = None,
        expires_at: Optional[str] = None
    ) -> Optional[Dict[str, Any]]:
        """
        Creates a new API key record in the api_keys collection.
        
        Args:
            user_id: The user's UUID
            hashed_user_id: SHA256 hash of user_id
            key_hash: SHA-256 hash of the bearer component
            encrypted_key_prefix: Client-side encrypted key prefix
            encrypted_name: Client-side encrypted API key name
            full_access: Whether the key can use all supported API-key scopes
            scopes: Optional server-readable scope metadata
            credit_limit: Optional single-period credit cap metadata
            expires_at: Optional expiration timestamp (ISO format)
            
        Returns:
            Created API key record if successful, None otherwise
        """
        # Set created_at and updated_at timestamps (ISO format for Directus timestamp fields)
        from datetime import datetime, timezone
        current_timestamp = datetime.now(timezone.utc).isoformat()
        
        payload = {
            "user_id": user_id,
            "hashed_user_id": hashed_user_id,
            "key_hash": key_hash,
            "credential_version": credential_version,
            "encrypted_key_prefix": encrypted_key_prefix,
            "encrypted_name": encrypted_name,
            "full_access": full_access,
            "scopes": scopes or {},
            "credit_limit": credit_limit,
            "resource_key_grants": resource_key_grants or [],
            "created_at": current_timestamp,
            "updated_at": current_timestamp,
        }
        if expires_at:
            payload["expires_at"] = expires_at
        
        try:
            success, created_item = await self.create_item("api_keys", payload, admin_required=True)
            if success and created_item:
                logger.info(f"Successfully created API key for user {user_id}")
                return created_item
            else:
                logger.error(f"Failed to create API key for user {user_id} - no item returned.")
                return None
        except Exception as e:
            logger.error(f"Exception creating API key for user {user_id}: {e}", exc_info=True)
            return None

    async def delete_api_key(self, api_key_id: str) -> bool:
        """
        Deletes an API key by its ID.
        
        Args:
            api_key_id: The API key record ID
            
        Returns:
            True if deleted successfully, False otherwise
        """
        try:
            success = await self.delete_item("api_keys", api_key_id, admin_required=True)
            if success:
                logger.info(f"Successfully deleted API key {api_key_id}")
            return success
        except Exception as e:
            logger.error(f"Exception deleting API key {api_key_id}: {e}", exc_info=True)
            return False

    async def update_api_key_last_used(self, key_hash: str, last_used_at: Optional[str] = None) -> bool:
        """
        Updates the last_used_at timestamp for an API key.
        
        Args:
            key_hash: SHA-256 hash of the API key
            last_used_at: Optional ISO timestamp to set; defaults to current UTC time
            
        Returns:
            True if updated successfully, False otherwise
        """
        try:
            # First get the API key to find its ID
            api_key = await self.get_api_key_by_hash(key_hash)
            if not api_key:
                logger.warning(f"API key not found for hash update: {key_hash[:16]}...")
                return False
            
            api_key_id = api_key.get("id")
            if not api_key_id:
                logger.error(f"API key record missing ID: {key_hash[:16]}...")
                return False
            
            # Use provided timestamp or generate current UTC time
            timestamp = last_used_at or datetime.now(timezone.utc).isoformat()
            update_data = {"last_used_at": timestamp}
            updated = await self._update_item("api_keys", api_key_id, update_data, admin_required=True)
            if updated:
                logger.debug(f"Updated api_key {api_key_id} last_used_at -> {timestamp}")
            else:
                logger.warning(f"Failed to update last_used_at for api_key {api_key_id}")
            return updated is not None
        except Exception as e:
            logger.error(f"Exception updating API key last_used_at for hash {key_hash[:16]}...: {e}", exc_info=True)
            return False

    # -----------------------------------------------------------------------
    # Webhook key management (incoming webhooks)
    # Pattern mirrors API key methods above.
    # -----------------------------------------------------------------------

    async def get_webhook_by_key_hash(self, key_hash: str) -> Optional[Dict[str, Any]]:
        """
        Retrieves a webhook record by its key hash (for authentication).

        Args:
            key_hash: SHA-256 hash of the webhook key

        Returns:
            Webhook record if found, None otherwise
        """
        params = {
            "filter[key_hash][_eq]": key_hash,
            "fields": "id,user_id,hashed_user_id,key_hash,encrypted_name,direction,"
                      "permissions,require_confirmation,is_active,expires_at,last_used_at,"
                      "message_template,rate_limit_count,rate_limit_period",
            "limit": 1
        }
        try:
            items = await self.get_items("webhooks", params)
            if items:
                return items[0]
            return None
        except Exception as e:
            logger.error(f"Exception getting webhook by hash: {e}", exc_info=True)
            return None

    async def get_user_webhooks_by_user_id(self, user_id: str) -> List[Dict[str, Any]]:
        """
        Retrieves all webhook keys for a user by user_id.

        Args:
            user_id: The user's UUID

        Returns:
            List of webhook records
        """
        params = {
            "filter[user_id][_eq]": user_id,
            "fields": "id,key_hash,encrypted_key_prefix,encrypted_name,direction,"
                      "permissions,require_confirmation,is_active,expires_at,last_used_at,created_at,"
                      "message_template,rate_limit_count,rate_limit_period",
            "sort": "-created_at"
        }
        try:
            items = await self.get_items("webhooks", params)
            return items if items else []
        except Exception as e:
            logger.error(f"Exception getting user webhooks for user_id {user_id[:8]}...: {e}", exc_info=True)
            return []

    async def create_webhook(
        self,
        user_id: str,
        hashed_user_id: str,
        key_hash: str,
        encrypted_key_prefix: str,
        encrypted_name: str,
        direction: str = "incoming",
        permissions: Optional[List[str]] = None,
        require_confirmation: bool = False,
        message_template: str = "{{payload}}",
        rate_limit_count: Optional[int] = 3,
        rate_limit_period: str = "hour",
        expires_at: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        """
        Creates a new webhook record in the webhooks collection.

        Args:
            user_id: The user's UUID
            hashed_user_id: SHA256 hash of user_id
            key_hash: SHA-256 hash of the full webhook key
            encrypted_key_prefix: Client-side encrypted key prefix
            encrypted_name: Client-side encrypted webhook name
            direction: "incoming" or "outgoing" (default: "incoming")
            permissions: List of allowed actions (default: ["trigger_chat"])
            require_confirmation: Whether user must approve each incoming chat
            message_template: Jinja2 template rendered with incoming body as
                `payload`. Default "{{payload}}" dumps the whole JSON body.
            rate_limit_count: Max invocations per rate_limit_period. None means
                unlimited (skip rate-limit check). Default: 3.
            rate_limit_period: One of "minute" | "hour" | "day" | "week".
                Default: "hour".
            expires_at: Optional expiration timestamp (ISO format)

        Returns:
            Created webhook record if successful, None otherwise
        """
        current_timestamp = datetime.now(timezone.utc).isoformat()

        payload = {
            "user_id": user_id,
            "hashed_user_id": hashed_user_id,
            "key_hash": key_hash,
            "encrypted_key_prefix": encrypted_key_prefix,
            "encrypted_name": encrypted_name,
            "direction": direction,
            "permissions": permissions or ["trigger_chat"],
            "require_confirmation": require_confirmation,
            "message_template": message_template,
            "rate_limit_count": rate_limit_count,
            "rate_limit_period": rate_limit_period,
            "is_active": True,
            "created_at": current_timestamp,
            "updated_at": current_timestamp,
        }
        if expires_at:
            payload["expires_at"] = expires_at

        try:
            success, created_item = await self.create_item("webhooks", payload)
            if success and created_item:
                logger.info(f"Successfully created webhook for user {user_id}")
                return created_item
            else:
                logger.error(f"Failed to create webhook for user {user_id} - no item returned.")
                return None
        except Exception as e:
            logger.error(f"Exception creating webhook for user {user_id}: {e}", exc_info=True)
            return None

    async def delete_webhook(self, webhook_id: str) -> bool:
        """
        Deletes a webhook by its ID.

        Args:
            webhook_id: The webhook record ID

        Returns:
            True if deleted successfully, False otherwise
        """
        try:
            success = await self.delete_item("webhooks", webhook_id)
            if success:
                logger.info(f"Successfully deleted webhook {webhook_id}")
            return success
        except Exception as e:
            logger.error(f"Exception deleting webhook {webhook_id}: {e}", exc_info=True)
            return False

    async def update_webhook_last_used(self, key_hash: str, last_used_at: Optional[str] = None) -> bool:
        """
        Updates the last_used_at timestamp for a webhook.

        Args:
            key_hash: SHA-256 hash of the webhook key
            last_used_at: Optional ISO timestamp; defaults to current UTC time

        Returns:
            True if updated successfully, False otherwise
        """
        try:
            webhook = await self.get_webhook_by_key_hash(key_hash)
            if not webhook:
                logger.warning(f"Webhook not found for hash update: {key_hash[:16]}...")
                return False

            webhook_id = webhook.get("id")
            if not webhook_id:
                logger.error(f"Webhook record missing ID: {key_hash[:16]}...")
                return False

            timestamp = last_used_at or datetime.now(timezone.utc).isoformat()
            update_data = {"last_used_at": timestamp, "updated_at": timestamp}
            updated = await self._update_item("webhooks", webhook_id, update_data)
            if updated:
                logger.debug(f"Updated webhook {webhook_id} last_used_at -> {timestamp}")
            else:
                logger.warning(f"Failed to update last_used_at for webhook {webhook_id}")
            return updated is not None
        except Exception as e:
            logger.error(f"Exception updating webhook last_used_at for hash {key_hash[:16]}...: {e}", exc_info=True)
            return False

    async def update_webhook(self, webhook_id: str, data: Dict[str, Any]) -> bool:
        """
        Updates a webhook record with arbitrary fields.

        Args:
            webhook_id: The webhook record ID
            data: Dict of fields to update

        Returns:
            True if updated successfully, False otherwise
        """
        try:
            data["updated_at"] = datetime.now(timezone.utc).isoformat()
            updated = await self._update_item("webhooks", webhook_id, data)
            if updated:
                logger.debug(f"Updated webhook {webhook_id}: {list(data.keys())}")
            return updated is not None
        except Exception as e:
            logger.error(f"Exception updating webhook {webhook_id}: {e}", exc_info=True)
            return False

    async def _update_item(self, collection: str, item_id: str, data: Dict[str, Any], params: Optional[Dict] = None, admin_required: bool = False) -> Optional[Dict]:
        """
        Internal helper to update an item in a Directus collection by its ID.
        Handles authentication and retries.
        """
        self.last_update_error = None
        # System collections are accessed directly, not via /items/
        if collection.startswith('directus_'):
            system_path = collection.replace('directus_', '')
            url = f"{self.base_url}/{system_path}/{item_id}"
        elif collection == 'users':
            url = f"{self.base_url}/users/{item_id}"
        else:
            url = f"{self.base_url}/items/{collection}/{item_id}"

        # For sensitive collections or when explicitly requested, use admin token
        sensitive_collections = ['users', 'directus_users', 'directus_roles', 'directus_permissions', 'user_passkeys', 'usage', 'usage_period_rollups', 'directus_sessions', 'demo_chats']
        headers = {}
        if (admin_required or collection in sensitive_collections) and not items_gateway_routing.routes_to_gateway_write(
            "PATCH", url, self.base_url,
        ):
            # Ensure we have a valid admin token for sensitive collections
            admin_token = await self.ensure_auth_token(admin_required=True)
            if not admin_token:
                logger.error(f"Failed to get admin token for updating item in collection: {collection}")
                return None
            headers = {"Authorization": f"Bearer {admin_token}"}
            logger.info(f"Using admin token for updating item in collection: {collection}")

        response_obj = await self._make_api_request(
            "PATCH", url, headers=headers, json=data, params=params
        )

        # _make_api_request returns httpx.Response object or None on error
        if response_obj is None:
            logger.error(f"Failed to update item {item_id} in collection {collection} - request returned None")
            return None
            
        try:
            if 200 <= response_obj.status_code < 300:
                # Handle 204 No Content - success with no response body
                if response_obj.status_code == 204:
                    logger.info(f"Successfully updated item {item_id} in collection {collection} (204 No Content)")
                    return {"success": True}  # Return success indicator instead of None
                
                response_json = response_obj.json()
                if response_json and isinstance(response_json, dict) and 'data' in response_json:
                    logger.info(f"Successfully updated item {item_id} in collection {collection}")
                    return response_json.get('data')  # Return the updated item data
                else:
                    logger.warning(f"Update item response for {collection}/{item_id} has unexpected JSON format: {response_json}")
                    return response_json  # Return raw JSON if format is unexpected
            else:
                self.last_update_error = {"status_code": response_obj.status_code, "text": response_obj.text}
                logger.error(f"Failed to update item {item_id} in collection {collection}. Status: {response_obj.status_code}, Response: {response_obj.text[:200]}")
                return None
        except Exception as e:
            self.last_update_error = {"error": str(e)}
            logger.error(f"Error parsing update response for {collection}/{item_id}: {e}. Status: {response_obj.status_code}, Response: {response_obj.text[:200]}", exc_info=True)
            return None

    async def update_item_if_version(
        self,
        collection: str,
        item_id: str,
        data: Dict[str, Any],
        expected_version: int,
        *,
        version_field: str = "version",
        extra_filters: Dict[str, Any] | None = None,
        owner_hash_field: str | None = None,
        owner_hash: str | None = None,
        admin_required: bool = False,
    ) -> Optional[Dict]:
        """Update one item only when its stored version still matches."""
        self.last_update_error = None
        url = f"{self.base_url}/items/{collection}"
        filters = [("id", "_eq", item_id), (version_field, "_eq", expected_version)]
        if owner_hash_field and owner_hash:
            filters.append((owner_hash_field, "_eq", owner_hash))
        for field, value in (extra_filters or {}).items():
            filters.append((field, "_null", True) if value is None else (field, "_eq", value))

        routed = items_gateway_routing.routes_to_gateway_write("PATCH", url, self.base_url)
        headers = {}
        body: Dict[str, Any]
        params: Dict[str, Any]
        if routed:
            # The mutation's query selects and locks the row before writing. Its
            # response projection cannot filter by the pre-update version.
            body = {"query": {"filter": {"_and": [
                {field: {operator: value}} for field, operator, value in filters
            ]}, "limit": 1}, "data": data}
            params = {"fields": "*"}
        else:
            body = {"keys": [item_id], "data": data}
            params = {
                **{f"filter[{field}][{operator}]": value for field, operator, value in filters},
                "limit": 1,
                "fields": "*",
            }
            if admin_required:
                admin_token = await self.ensure_auth_token(admin_required=True)
                if not admin_token:
                    logger.error("Failed to authenticate conditional update in collection %s", collection)
                    return None
                headers = {"Authorization": f"Bearer {admin_token}"}

        response_obj = await self._make_api_request("PATCH", url, headers=headers, json=body, params=params)
        if response_obj is None:
            self.last_update_error = {"error": "request returned no response"}
            logger.error("Conditional update for %s/%s returned no response", collection, item_id)
            return None
        if not 200 <= response_obj.status_code < 300:
            self.last_update_error = {"status_code": response_obj.status_code, "text": response_obj.text}
            logger.warning("Conditional update for %s/%s failed with HTTP %s", collection, item_id, response_obj.status_code)
            return None
        response_json = response_obj.json()
        data_value = response_json.get("data") if isinstance(response_json, dict) else None
        if isinstance(data_value, list) and data_value:
            return data_value[0]
        if isinstance(data_value, dict) and data_value:
            return data_value
        if routed:
            self.last_update_error = {"error": "conditional update found no matching row"}
            return None
        rows = await self.get_items(
            collection,
            params={
                "filter[id][_eq]": item_id,
                "fields": "*",
                "limit": 1,
                **(
                    {f"filter[{owner_hash_field}][_eq]": owner_hash}
                    if owner_hash_field and owner_hash
                    else {}
                ),
            },
            no_cache=True,
            admin_required=admin_required,
        )
        candidate = rows[0] if isinstance(rows, list) and rows else None
        if candidate and all(
            candidate.get(field) == value
            if field == version_field
            else _conditional_update_field_matches(field, value, candidate.get(field))
            for field, value in data.items()
        ):
            return candidate
        self.last_update_error = {"error": "conditional update response omitted the updated row"}
        return None

    # Assign the internal helper to the class
    update_item = _update_item

    # Bind create_item from api_methods
    create_item = create_item

    async def _delete_item(self, collection: str, item_id: str, params: Optional[Dict] = None) -> bool:
        """
        Internal helper to delete an item from a Directus collection by its ID.
        Handles authentication and retries.
        Returns True if deletion was successful (204 No Content), False otherwise.
        """
        # System collections are accessed directly, not via /items/
        if collection.startswith('directus_'):
            system_path = collection.replace('directus_', '')
            url = f"{self.base_url}/{system_path}/{item_id}"
        elif collection == 'users':
            url = f"{self.base_url}/users/{item_id}"
        else:
            url = f"{self.base_url}/items/{collection}/{item_id}"
        
        response_obj = await self._make_api_request(
            "DELETE", url, params=params
        )

        if response_obj is not None:
            if response_obj.status_code == 204: # No Content
                logger.info(f"Successfully deleted item {item_id} from collection {collection}")
                return True
            else:
                logger.error(f"Failed to delete item {item_id} from collection {collection}. Status: {response_obj.status_code}, Response: {response_obj.text[:200]}")
                return False
        else:
            # _make_api_request already logs errors if it returns None
            logger.error(f"API request to delete item {item_id} in collection {collection} failed (request layer).")
            return False

    # Assign the API methods to the class
    delete_item = delete_item
    delete_items = delete_items

    async def bulk_delete_items(self, collection: str, item_ids: List[str], params: Optional[Dict] = None) -> bool:
        """
        Bulk delete multiple items from a Directus collection in a single HTTP request.
        This is more efficient than deleting items one by one.
        
        Args:
            collection: The name of the Directus collection
            item_ids: List of item IDs to delete
            params: Optional query parameters
            
        Returns:
            True if all items were successfully deleted, False otherwise
        """
        if not item_ids:
            logger.warning(f"bulk_delete_items called with empty item_ids list for collection {collection}")
            return True  # Nothing to delete is considered success
        
        url = f"{self.base_url}/items/{collection}"
        
        headers = {}
        routed = items_gateway_routing.resolve("DELETE", url, self.base_url)
        if routed is not None:
            client, url = routed
        else:
            token = await self.ensure_auth_token()
            if not token:
                logger.error("Failed to authenticate bulk deletion")
                return False
            client = self._client
            headers["Authorization"] = f"Bearer {token}"

        try:
            response_obj = await client.request(
                "DELETE",
                url,
                json={"keys": item_ids},
                headers=headers,
                params=params,
                timeout=3.0
            )
            
            if response_obj.status_code == 204:  # No Content - success
                logger.info(f"Successfully bulk deleted {len(item_ids)} items from collection {collection}")
                return True
            else:
                logger.error("Bulk deletion of %s items from %s returned HTTP %s",
                             len(item_ids), collection, response_obj.status_code)
                return False
        except (httpx.HTTPError, ValueError) as error:
            logger.error("Bulk deletion of %s items from %s failed (%s)",
                         len(item_ids), collection, type(error).__name__)
            return False

    # Authentication methods
    get_auth_lock = get_auth_lock
    clear_tokens = clear_tokens
    validate_token = validate_token
    login_admin = login_admin
    ensure_auth_token = ensure_auth_token
    
    # API request method
    _make_api_request = _make_api_request

    # Invite code methods
    get_invite_code = get_invite_code
    get_all_invite_codes = get_all_invite_codes
    consume_invite_code = consume_invite_code # Assign the imported method
    
    # Gift card methods
    get_gift_card_by_code = get_gift_card_by_code
    get_all_gift_cards = get_all_gift_cards
    redeem_gift_card = redeem_gift_card
    create_gift_card = create_gift_card
    record_gift_card_redemption = record_gift_card_redemption
    get_user_redeemed_gift_cards = get_user_redeemed_gift_cards
    get_user_purchased_gift_cards = get_user_purchased_gift_cards
    
    # User management methods
    create_user = create_user
    login_user = login_user
    login_user_with_lookup_hash = login_user_with_lookup_hash
    create_trusted_user_session = create_trusted_user_session
    logout_user = logout_user
    logout_all_sessions = logout_all_sessions
    get_user_by_hashed_email = get_user_by_hashed_email
    get_user_by_hashed_username = get_user_by_hashed_username
    hash_username = hash_username
    refresh_token = refresh_token
    get_total_users_count = get_total_users_count
    get_completed_signups_count = get_completed_signups_count
    get_active_users_since = get_active_users_since
    delete_user = delete_user
    update_user = update_user
    
    # User profile methods - get_user_profile is the main one now
    get_user_profile = get_user_profile
    get_tfa_backup_code_hashes = get_tfa_backup_code_hashes
    
    # User lookup methods
    get_user_fields_direct = get_user_fields_direct
    get_encryption_key = get_encryption_key
    authenticate_user_by_lookup_hash = authenticate_user_by_lookup_hash
    add_user_lookup_hash = add_user_lookup_hash
    get_user_by_subscription_id = get_user_by_subscription_id

    # Device management methods
    add_user_device_hash = add_user_device_hash # Updated
    get_user_device_hashes = get_user_device_hashes # Updated
    
    # API key device management methods
    get_api_key_device_by_hash = get_api_key_device_by_hash
    get_api_key_device_by_id = get_api_key_device_by_id
    create_api_key_device = create_api_key_device
    update_api_key_device_last_access = update_api_key_device_last_access
    get_api_key_devices = get_api_key_devices
    approve_api_key_device = approve_api_key_device
    revoke_api_key_device = revoke_api_key_device
    get_pending_api_key_devices = get_pending_api_key_devices
    update_api_key_device_name = update_api_key_device_name

    # Chat methods are accessed via self.chat.method_name
    # e.g., await self.chat.get_chat_metadata(chat_id)

    # App Memories methods are accessed via self.app_settings_and_memories.method_name
    # Example: await self.app_settings_and_memories.get_user_app_item_raw(user_id_hash, app_id, item_key)
