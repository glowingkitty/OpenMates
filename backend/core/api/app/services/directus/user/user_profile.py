import logging
import json
import httpx
from typing import Dict, Any, Optional, Tuple, List # Added List import

from backend.core.api.app.services.notification_email_preferences import saved_quiet_hours_preferences

logger = logging.getLogger(__name__)

async def get_user_profile(self, user_id: str) -> Tuple[bool, Optional[Dict[str, Any]], str]:
    """
    Get a complete user profile with all decrypted fields in a single request
    - Makes a single API call to get user data
    - Decrypts appropriate fields (username, credits, profile image, etc.)
    - Keeps sensitive data encrypted (email, settings)
    - Caches the result for future use
    - Returns (success, user_profile, message)
    """
    try:
        # Check cache first
        cache_key = f"user_profile:{user_id}"
        cached_profile = await self.cache.get(cache_key)
        
        if cached_profile:
            # Validate the cached profile has all fields required for auth flows.
            # vault_key_id + username = basic profile integrity.
            # hashed_email is required, while the master-key email envelope is
            # nullable for legacy password accounts. Its key must still be present:
            # partial writers can omit it, but a full Directus profile records
            # an explicit null when that is the durable value.
            _required = (
                cached_profile.get("vault_key_id")
                and cached_profile.get("username")
                and cached_profile.get("hashed_email")
                and "encrypted_email_with_master_key" in cached_profile
            )
            if _required:
                logger.info(f"Using cached user profile for user {user_id}")
                return True, cached_profile, "Profile retrieved from cache"
            else:
                _missing = [
                    f for f in ("vault_key_id", "username", "encrypted_email_with_master_key", "hashed_email")
                    if (f not in cached_profile if f == "encrypted_email_with_master_key"
                        else not cached_profile.get(f))
                ]
                logger.warning(
                    f"Cached user profile for {user_id} is missing {_missing} "
                    "(stale/incomplete cache entry). Evicting and re-fetching from Directus."
                )
                try:
                    await self.cache.delete(cache_key)
                except Exception as evict_err:
                    logger.warning(f"Failed to evict stale profile cache for {user_id}: {evict_err}")
        
        # Not in cache, fetch from Directus
        logger.info(f"Fetching user profile for user {user_id} from Directus")
        url = f"{self.base_url}/users/{user_id}?fields=*"
        response = await self._make_api_request("GET", url)
        
        if response.status_code != 200:
            error_msg = f"Failed to retrieve user: {response.status_code}"
            logger.warning(error_msg)
            return False, None, error_msg
            
        user_data = response.json().get("data", {})
        
        vault_key_id = user_data.get("vault_key_id")
        logger.info("Found vault_key_id")
        
        if not vault_key_id:
            logger.error("No vault_key_id found in user data")
            return False, None, "User has no encryption key"
            
        # Determine TFA status based on raw data BEFORE creating cached profile
        # Check if the secret field exists and is not null/empty
        tfa_enabled_status = bool(user_data.get("encrypted_tfa_secret"))
        logger.info(f"Determined tfa_enabled status for user {user_id}: {tfa_enabled_status}")
        
        # Create a profile object with both encrypted and decrypted data
        profile = {
            "id": user_id,
            "user_id": user_id,
            "account_id": user_data.get("account_id"),  # Include account_id for invoice generation
            "tfa_enabled": tfa_enabled_status, # Add the determined status here
            "is_admin": user_data.get("is_admin", False),
            "debug_logging_opted_in": user_data.get("debug_logging_opted_in", False),
            "last_opened": user_data.get("last_opened"),
            "status": user_data.get("status"),
            "role": user_data.get("role"),
            "last_access": user_data.get("last_access"),
            "vault_key_id": vault_key_id,
            "vault_key_version": user_data.get("vault_key_version"),
            "language": user_data.get("language", "en"),
            "darkmode": user_data.get("darkmode", False),
            "ui_font": user_data.get("ui_font", "lexend"),
            "timezone": user_data.get("timezone"),  # IANA timezone (e.g., 'Europe/Berlin'), auto-detected from browser
            "default_ai_model_simple": user_data.get("default_ai_model_simple"),
            "default_ai_model_complex": user_data.get("default_ai_model_complex"),
            "default_ai_model_most_demanding": user_data.get("default_ai_model_most_demanding"),
            "default_ai_model_voice_call": user_data.get("default_ai_model_voice_call"),
            "default_app_skill_models": user_data.get("default_app_skill_models") or {},
            "follow_up_suggestions_enabled": user_data.get("follow_up_suggestions_enabled", True),
            "recommendations_enabled": user_data.get("recommendations_enabled", True),
            # Furry Mode is disabled until any furry art is made by human artists.
            "tfa_last_used": user_data.get("tfa_last_used"),  # Include 2FA last used timestamp
            "consent_privacy_and_apps_default_settings": user_data.get("consent_privacy_and_apps_default_settings"),
            "consent_mates_default_settings": user_data.get("consent_mates_default_settings"),
            
            # Include lookup_hashes array for authentication methods
            "lookup_hashes": user_data.get("lookup_hashes", []),
            
            # Email-related fields for passkey login and authentication
            "hashed_email": user_data.get("hashed_email"),  # SHA256(email) for user lookup
            # Temporary test accounts are left out of usage stats (billing, messages)
            "is_test_account": user_data.get("is_test_account") is True,
            "user_email_salt": user_data.get("user_email_salt"),  # Plaintext salt for email encryption key derivation
            
            # Keep sensitive data encrypted (don't decrypt these)
            "encrypted_email_address": user_data.get("encrypted_email_address"),
            "encrypted_settings": user_data.get("encrypted_settings"),
            # Server-only billing projection pairs the decrypted cache balance
            # with the exact durable ciphertext used by Directus CAS.
            "encrypted_credit_balance": user_data.get("encrypted_credit_balance"),
            # Ensure devices key exists even if encrypted field is missing
            "devices": {},
            
            # Monthly subscription fields (cleartext fields, not sensitive)
            "stripe_customer_id": user_data.get("stripe_customer_id"),
            "stripe_subscription_id": user_data.get("stripe_subscription_id"),
            "subscription_status": user_data.get("subscription_status"),
            "subscription_credits": user_data.get("subscription_credits"),
            "subscription_currency": user_data.get("subscription_currency"),
            "next_billing_date": user_data.get("next_billing_date"),
            
            # Keep encrypted payment method ID encrypted
            "encrypted_payment_method_id": user_data.get("encrypted_payment_method_id"),
            
            # Email notification fields (encrypted_notification_email is vault-encrypted,
            # must be decrypted at point of use with the user's vault key)
            "email_notifications_enabled": user_data.get("email_notifications_enabled", False),
            "email_notification_preferences": user_data.get("email_notification_preferences", {}),
            "email_notification_preference_choices": user_data.get("email_notification_preference_choices", {}),
            "encrypted_notification_email": user_data.get("encrypted_notification_email"),

            # Backup reminder fields — used by daily_notification_dispatcher to determine eligibility.
            # last_export_at: set when user downloads a full data export ZIP.
            # backup_reminder_dismissed_at: set when user dismisses an in-app or email reminder (snooze).
            # backup_reminder_interval_days: user-configurable cadence (default 30 days).
            "last_export_at": user_data.get("last_export_at"),
            "backup_reminder_dismissed_at": user_data.get("backup_reminder_dismissed_at"),
            "backup_reminder_interval_days": user_data.get("backup_reminder_interval_days", 30),
            
            # Low balance auto top-up fields (cleartext configuration fields)
            "auto_topup_low_balance_enabled": user_data.get("auto_topup_low_balance_enabled", False),
            "auto_topup_low_balance_threshold": user_data.get("auto_topup_low_balance_threshold"),
            "auto_topup_low_balance_amount": user_data.get("auto_topup_low_balance_amount"),
            "auto_topup_low_balance_currency": user_data.get("auto_topup_low_balance_currency"),
            
            # Keep encrypted timestamp encrypted
            "encrypted_auto_topup_last_triggered": user_data.get("encrypted_auto_topup_last_triggered"),

            # Keep encrypted email for auto top-up encrypted (server-side vault encryption,
            # decrypted at point of use in billing_service._get_decrypted_email())
            "encrypted_email_auto_topup": user_data.get("encrypted_email_auto_topup"),
        }

        # Preserve the distinction between an explicit durable null (valid for
        # legacy password accounts) and a response from a schema that omitted
        # the column. A missing source column cannot certify cache completeness.
        if "encrypted_email_with_master_key" in user_data:
            profile["encrypted_email_with_master_key"] = user_data["encrypted_email_with_master_key"]

        # Only for users who saved quiet hours, so nothing changes for everybody else.
        quiet_hours_preferences = saved_quiet_hours_preferences(user_data.get("push_notification_preferences"))
        if quiet_hours_preferences:
            profile["push_notification_preferences"] = quiet_hours_preferences

        # Expose profile_image_s3_key in the profile dict so the internal
        # process_profile_image endpoint can read it for old-object cleanup.
        # (It is not sensitive — it's just an S3 key, not an AES key.)
        profile["profile_image_s3_key"] = user_data.get("profile_image_s3_key")

        # Profile image URL resolution:
        #   All profile images are stored as AES-256-GCM encrypted blobs in the private
        #   S3 bucket. Users with a profile_image_s3_key get the authenticated proxy URL.
        #   Users without a profile image get no profile_image_url (frontend shows placeholder).
        _new_s3_key = user_data.get("profile_image_s3_key")
        if _new_s3_key:
            profile["profile_image_url"] = f"/v1/users/{user_id}/profile-image"
            logger.info(
                f"[UserProfile] User {user_id[:8]}... has encrypted profile image; "
                f"setting profile_image_url to proxy URL"
            )

        # Decrypt fields that are safe to cache and commonly needed (DO NOT decrypt tfa_secret here)
        try:
            # Add debug logs for each decryption attempt
            # Add gifted_credits_for_signup to the list of fields to decrypt
            # List of fields to decrypt
            fields_to_decrypt = [
                ("username", "encrypted_username"),
                ("credits", "encrypted_credit_balance"),
                ("tfa_app_name", "encrypted_tfa_app_name"),
                ("gifted_credits_for_signup", "encrypted_gifted_credits_for_signup"),
                ("invoice_counter", "encrypted_invoice_counter")
            ]

            for field, encrypted_field in fields_to_decrypt:
                # Check if the encrypted field exists in the raw data fetched from Directus
                if encrypted_field in user_data and user_data[encrypted_field]:
                    try:
                        decrypted_value = await self.encryption_service.decrypt_with_user_key(
                            user_data[encrypted_field], vault_key_id
                        )

                        if decrypted_value:
                            if field == "devices":
                                try:
                                    profile[field] = json.loads(decrypted_value)
                                except json.JSONDecodeError:
                                     logger.error(f"Could not parse decrypted devices JSON for user {user_id}")
                                     profile[field] = {} # Default to empty dict
                            # Handle numeric fields as integers
                            elif field in ["credits", "gifted_credits_for_signup", "invoice_counter"]:
                                try:
                                    profile[field] = int(decrypted_value)
                                except (ValueError, TypeError):
                                    logger.error(f"Could not convert decrypted {field} '{decrypted_value}' to int for user {user_id}")
                                    profile[field] = 0 # Default to 0 if conversion fails
                            else:
                                profile[field] = decrypted_value
                        # If decryption results in None/empty, handle appropriately
                        elif field == "invoice_counter":
                             logger.info(f"Decrypted invoice_counter is None or empty for user {user_id}. Setting to 0.")
                             profile[field] = 0
                        elif field == "username":
                            # CRITICAL: Username decryption returned None/empty - this is a critical error
                            logger.error(f"CRITICAL: Username decryption returned None/empty for user {user_id}. Encrypted field exists but decryption failed.")
                            # Don't set username - let validation catch this later
                        # For other optional fields, silently skip if decryption returns None

                    except Exception as e:
                        logger.error(f"Error decrypting {field} for user {user_id}: {str(e)}", exc_info=True)
                        # CRITICAL: If username decryption fails, this is a critical error
                        if field == "username":
                            logger.error(f"CRITICAL: Username decryption exception for user {user_id}. This indicates a data integrity or encryption key issue.")
                            # Don't set username - let validation catch this later
                        # Ensure default value for invoice_counter if decryption fails
                        elif field == "invoice_counter":
                            logger.warning(f"Setting invoice_counter to 0 for user {user_id} due to decryption error.")
                            profile[field] = 0
                # If encrypted field doesn't exist or is empty, handle appropriately
                elif field == "invoice_counter":
                     logger.info(f"encrypted_invoice_counter not found or empty for user {user_id}. Setting invoice_counter to 0.")
                     profile[field] = 0
                elif field == "username":
                    # CRITICAL: encrypted_username is missing - this is a critical error
                    logger.error(f"CRITICAL: encrypted_username field is missing or empty for user {user_id}. This indicates a data integrity issue.")
                    # Don't set username - let validation catch this later

        except Exception as e:
            logger.error(f"General error during user data decryption for user {user_id}: {str(e)}", exc_info=True)
            # Ensure invoice_counter has a default if a broader error occurred before it was processed
            if "invoice_counter" not in profile:
                 profile["invoice_counter"] = 0

        # Ensure invoice_counter definitely exists in profile after all attempts, default to 0
        # This is a final safety net, though the logic above should handle most cases.
        if "invoice_counter" not in profile:
            logger.warning(f"Invoice counter still missing for user {user_id} after decryption block. Setting to 0.")
            profile["invoice_counter"] = 0

        # CRITICAL: Validate that required fields are present - fail fast if they're missing
        # username is required for User model - if it's missing, something is broken
        if "username" not in profile or not profile.get("username"):
            error_msg = f"CRITICAL: Username is missing or empty for user {user_id} after decryption. This indicates a data integrity issue."
            logger.error(error_msg)
            logger.error(f"User data available: encrypted_username present={bool(user_data.get('encrypted_username'))}, vault_key_id={bool(vault_key_id)}")
            return False, None, error_msg
        
        # vault_key_id should already be validated earlier, but double-check
        if "vault_key_id" not in profile or not profile.get("vault_key_id"):
            error_msg = f"CRITICAL: vault_key_id is missing for user {user_id} after profile creation. This indicates a data integrity issue."
            logger.error(error_msg)
            return False, None, error_msg

        # Cache the profile
        await self.cache.set(cache_key, profile, ttl=self.cache_ttl)

        return True, profile, "User profile retrieved successfully"
            
    except Exception as e:
        error_msg = f"Error getting user profile: {str(e)}"
        logger.error(error_msg, exc_info=True)
        return False, None, error_msg

# --- New functions to fetch sensitive TFA data directly ---

async def get_decrypted_tfa_secret(self, user_id: str) -> Optional[str]:
    """
    Fetches ONLY the encrypted TFA secret for a user directly from Directus,
    decrypts it, and returns the plain secret. Bypasses cache entirely.
    Returns None if secret not found, not enabled, or decryption fails.
    """
    try:
        logger.info(f"Fetching encrypted TFA secret directly for user {user_id}")
        # Explicitly import httpx here if not already available globally in the file context
        # import httpx # Assuming httpx is available or imported elsewhere
        url = f"{self.base_url}/users/{user_id}?fields=encrypted_tfa_secret,vault_key_id"
        # Use the service's internal method for making requests
        response = await self._make_api_request("GET", url) 

        if response.status_code != 200:
            logger.warning(f"Failed to retrieve user TFA data: {response.status_code} for user {user_id}")
            return None

        user_data = response.json().get("data", {})
        encrypted_secret = user_data.get("encrypted_tfa_secret")
        vault_key_id = user_data.get("vault_key_id")

        if not encrypted_secret:
            logger.info(f"No encrypted_tfa_secret found for user {user_id} (likely not enabled).")
            return None
        if not vault_key_id:
            logger.error(f"No vault_key_id found for user {user_id} when fetching TFA secret.")
            return None

        # Decrypt the secret using the service's encryption instance
        decrypted_secret = await self.encryption_service.decrypt_with_user_key(
            encrypted_secret, vault_key_id
        )

        if not decrypted_secret:
            logger.error(f"Failed to decrypt TFA secret for user {user_id}.")
            return None

        logger.info(f"Successfully fetched and decrypted TFA secret for user {user_id}")
        return decrypted_secret

    except Exception as e:
        logger.error(f"Error getting/decrypting TFA secret for user {user_id}: {str(e)}", exc_info=True)
        return None

async def get_tfa_backup_code_hashes(self, user_id: str) -> Optional[List[str]]:
    """
    Fetches ONLY the TFA backup code hashes for a user directly from Directus.
    Bypasses cache entirely. Parses the JSON string into a list.
    Returns None if field not found or error occurs. Returns empty list if field is empty/null.
    """
    try:
        logger.info(f"Fetching TFA backup code hashes directly for user {user_id}")
        # Explicitly import json here if not already available globally
        # import json # Assuming json is available or imported elsewhere
        url = f"{self.base_url}/users/{user_id}?fields=tfa_backup_codes_hashes"
        # Use the service's internal method for making requests
        response = await self._make_api_request("GET", url)

        if response.status_code != 200:
            logger.warning(f"Failed to retrieve user backup code hashes: {response.status_code} for user {user_id}")
            return None

        user_data = response.json().get("data", {})
        hashed_codes_raw = user_data.get("tfa_backup_codes_hashes")

        if hashed_codes_raw is None:
            logger.info(f"No tfa_backup_codes_hashes field found or field is null for user {user_id}.")
            return [] # Return empty list if field is null/missing

        hashed_codes = []
        if isinstance(hashed_codes_raw, str):
            if not hashed_codes_raw.strip(): # Handle empty string case
                 logger.info(f"tfa_backup_codes_hashes field is an empty string for user {user_id}.")
                 return []
            try:
                hashed_codes = json.loads(hashed_codes_raw)
                if not isinstance(hashed_codes, list):
                    logger.warning(f"Parsed tfa_backup_codes_hashes for user {user_id} is not a list, treating as empty.")
                    hashed_codes = []
            except json.JSONDecodeError:
                logger.error(f"Failed to parse tfa_backup_codes_hashes JSON string for user {user_id}: '{hashed_codes_raw}'")
                return None # Indicate parsing error
        elif isinstance(hashed_codes_raw, list):
             # Should not happen based on schema, but handle defensively
            hashed_codes = hashed_codes_raw
        else:
            logger.warning(f"Unexpected type for tfa_backup_codes_hashes for user {user_id}: {type(hashed_codes_raw)}")
            return None # Indicate unexpected data type

        logger.info(f"Successfully fetched {len(hashed_codes)} TFA backup code hashes for user {user_id}")
        return hashed_codes

    except Exception as e:
        logger.error(f"Error getting TFA backup code hashes for user {user_id}: {str(e)}", exc_info=True)
        return None


async def get_user_profile_by_token(self, access_token: str) -> Tuple[bool, Optional[Dict[str, Any]], str]:
    """
    Get user profile using an access token
    """
    try:
        logger.info("[Debug] Getting user profile with access token")
        
        # Make request to Directus /users/me endpoint
        url = f"{self.base_url}/users/me"
        headers = {"Authorization": f"Bearer {access_token}"}
        
        async with httpx.AsyncClient() as client:
            response = await client.get(url, headers=headers)
            
        if response.status_code != 200:
            logger.error(f"[Debug] Failed to get user profile: {response.status_code}")
            return False, None, "Failed to get user profile"
            
        user_data = response.json().get("data", {})
        logger.info("[Debug] Got raw user data from Directus")
        
        # Get the user's vault key ID for decryption
        vault_key_id = user_data.get("vault_key_id")
        if not vault_key_id:
            logger.error("[Debug] No vault key ID found")
            return False, None, "No encryption key found"
            
        # Decrypt necessary fields
        try:
            if "encrypted_username" in user_data:
                username = await self.encryption_service.decrypt_with_user_key(
                    user_data["encrypted_username"],
                    vault_key_id
                )
                user_data["username"] = username
                logger.info(f"[Debug] Decrypted username: {bool(username)}")
        except Exception as e:
            logger.error(f"[Debug] Error decrypting fields: {e}")
            
        return True, user_data, "Profile retrieved successfully"
            
    except Exception as e:
        logger.error(f"Error getting user profile: {str(e)}")
        return False, None, str(e)
