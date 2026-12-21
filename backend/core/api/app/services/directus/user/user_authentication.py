import httpx
import logging
from typing import Dict, Any, Optional, Tuple
import json

from backend.core.api.app.services.directus.user.session_revocation import (
    revoke_account_credentials, revoke_refresh_credential,
)
from backend.core.api.app.services.directus.user.user_lookup import hash_username
from backend.core.api.app.services.credential_verification import typed_lookup_method, typed_lookup_wrapper
from backend.core.api.app.services.password_v2 import (
    has_password_v2_record, password_v2_record, verify_challenge_proof,
)

logger = logging.getLogger(__name__)

# Maximum number of suffixes to try when resolving a username collision
# during hashed_username backfill (e.g. "alice1", "alice2", ... "alice99")
MAX_USERNAME_COLLISION_RETRIES = 99


async def _backfill_hashed_username(
    self,
    user_id: str,
    plaintext_username: str,
    vault_key_id: str,
    user_data: Dict[str, Any],
) -> None:
    """
    One-time backfill for legacy users who have no hashed_username yet.

    Called during login after the encrypted username has been decrypted.
    If the computed hash already belongs to a different user (collision),
    we append an incrementing numeric suffix ("alice1", "alice2", ...)
    until an available username is found, then update both
    encrypted_username and hashed_username in Directus.

    This function is fire-and-forget: failures are logged but never
    block the login flow.

    Args:
        self: DirectusService instance (bound method pattern)
        user_id: The ID of the user being logged in
        plaintext_username: The decrypted username
        vault_key_id: The user's Vault transit key ID (for re-encryption)
        user_data: Mutable login response dict — updated in-place if the
                   username is changed due to a collision
    """
    try:
        hashed = hash_username(plaintext_username)

        # Check if the hash is already claimed by a different user
        existing = await self.get_user_by_hashed_username(
            hashed, exclude_user_id=user_id
        )

        if not existing:
            # No collision — just store the hash
            await self.update_user(user_id, {"hashed_username": hashed})
            logger.info(
                f"Backfilled hashed_username for user {user_id}"
            )
            return

        # ── Collision: try username + numeric suffix ──────────────
        logger.warning(
            f"Username collision during backfill for user {user_id}; "
            f"attempting auto-rename"
        )

        for suffix in range(1, MAX_USERNAME_COLLISION_RETRIES + 1):
            candidate = f"{plaintext_username}{suffix}"

            # Candidate must still pass format rules (max 20 chars)
            if len(candidate) > 20:
                logger.error(
                    f"Cannot resolve username collision for user {user_id}: "
                    f"all suffix candidates exceed 20-char limit"
                )
                return

            candidate_hash = hash_username(candidate)
            conflict = await self.get_user_by_hashed_username(
                candidate_hash, exclude_user_id=user_id
            )

            if not conflict:
                # Found an available candidate — re-encrypt and persist
                encrypted_candidate, _ = (
                    await self.encryption_service.encrypt_with_user_key(
                        candidate, vault_key_id
                    )
                )
                await self.update_user(user_id, {
                    "encrypted_username": encrypted_candidate,
                    "hashed_username": candidate_hash,
                })

                # Update the in-flight login response so the frontend
                # sees the new username immediately
                user_data["username"] = candidate

                logger.info(
                    f"Resolved username collision for user {user_id}: "
                    f"auto-renamed to '{candidate}'"
                )
                return

        # Exhausted all suffix attempts
        logger.error(
            f"Could not resolve username collision for user {user_id} "
            f"after {MAX_USERNAME_COLLISION_RETRIES} attempts"
        )

    except Exception as e:
        # Never block login because of a backfill failure
        logger.error(
            f"hashed_username backfill failed for user {user_id}: {e}",
            exc_info=True,
        )

async def login_user(self, email: str, password: str) -> Tuple[bool, Optional[Dict[str, Any]], str]:
    """
    Authenticate a user with Directus
    - Converts real email to hash-based email for lookup
    - Gets access token from login
    - Uses access token to fetch user data
    - Returns (success, auth_data, message)
    """
    try:
        # Hash the email for login using the service method
        hashed_email = await self.encryption_service.hash_email(email)
        directus_email = f"{hashed_email[:64]}@example.com"

        # Step 1: Get access token via login
        async with httpx.AsyncClient() as client:
            login_response = await client.post(
                f"{self.base_url}/auth/login",
                json={
                    "email": directus_email,
                    "password": password,
                    "mode": "cookie"
                }
            )
        
        if login_response.status_code != 200:
            if login_response.status_code == 401:
                logger.info("Login failed. Credentials wrong.")
            else:
                logger.error(f"Login failed: {login_response.status_code} - {login_response.text}")
            return False, None, "Login failed. Credentials wrong."
            
        login_data = login_response.json().get("data", {})
        access_token = login_data.get("access_token")
        
        if not access_token:
            logger.error("No access token received from login")
            return False, None, "No access token received"

        logger.info("Got access token from login")

        # Step 2: Use access token to get user data
        async with httpx.AsyncClient() as client:
            user_response = await client.get(
                f"{self.base_url}/users/me",
                headers={"Authorization": f"Bearer {access_token}"}
            )
            
            if user_response.status_code != 200:
                logger.error(f"Failed to get user data: {user_response.status_code}")
                return False, None, "Failed to get user data"
                
            user_data = user_response.json().get("data", {})
            
            # Step 3: Decrypt user data if needed
            vault_key_id = user_data.get("vault_key_id")
            if vault_key_id:
                try:
                    # Decrypt username if present
                    if "encrypted_username" in user_data:
                        decrypted_username = await self.encryption_service.decrypt_with_user_key(
                            user_data["encrypted_username"], vault_key_id
                        )
                        if decrypted_username:
                            user_data["username"] = decrypted_username

                            # Backfill hashed_username for legacy users
                            # who signed up before the uniqueness feature
                            if not user_data.get("hashed_username"):
                                await _backfill_hashed_username(
                                    self,
                                    user_id=user_data.get("id", ""),
                                    plaintext_username=decrypted_username,
                                    vault_key_id=vault_key_id,
                                    user_data=user_data,
                                )
                        else:
                            # Log error, but don't set default. Let it propagate.
                            logger.error("Username decryption failed!")
                            # If username was present but failed decryption, remove it to avoid confusion?
                            # Or leave it as is (encrypted)? Let's leave it for now.

                    # Decrypt profile image URL if present
                    encrypted_profile_url = user_data.get("encrypted_profileimage_url")
                    if encrypted_profile_url:
                        decrypted_profile_url = await self.encryption_service.decrypt_with_user_key(
                            encrypted_profile_url, vault_key_id
                        )
                        if decrypted_profile_url:
                            user_data["profile_image_url"] = decrypted_profile_url
                        else:
                            logger.warning("Profile image URL decryption returned None. Setting to None.")
                            user_data["profile_image_url"] = None # Explicitly set to None on failure/empty
                    else:
                         # If no encrypted URL, ensure profile_image_url is None
                         user_data["profile_image_url"] = None

                    # Decrypt credit balance if present
                    encrypted_credits = user_data.get("encrypted_credit_balance")
                    if encrypted_credits:
                        decrypted_credits_str = await self.encryption_service.decrypt_with_user_key(
                            encrypted_credits, vault_key_id
                        )
                        if decrypted_credits_str:
                            try:
                                user_data["credits"] = int(float(decrypted_credits_str))
                            except ValueError:
                                # Log error, but don't set default. Let it propagate.
                                logger.error(f"Failed to convert decrypted credits '{decrypted_credits_str}' to int!")
                                # If credits were present but failed conversion, remove? Or leave encrypted? Leave for now.
                        else:
                            # Log error, but don't set default. Let it propagate.
                            logger.error("Credit balance decryption failed!")
                            # If credits were present but failed decryption, remove? Or leave encrypted? Leave for now.

                    # Decrypt tfa app name
                    encrypted_tfa_app_name = user_data.get("encrypted_tfa_app_name")
                    if encrypted_tfa_app_name:
                        decrypted_tfa_app_name = await self.encryption_service.decrypt_with_user_key(
                            encrypted_tfa_app_name, vault_key_id
                        )
                        if decrypted_tfa_app_name:
                            user_data["tfa_app_name"] = decrypted_tfa_app_name
                        else:
                            # Log error, but don't set default. Let it propagate.
                            logger.error("2FA app name decryption failed!")
                            # If tfa_app_name was present but failed decryption, remove? Or leave encrypted? Leave for now.

                    # Decrypt devices
                    encrypted_devices = user_data.get("encrypted_devices")
                    if encrypted_devices:
                        decrypted_devices = await self.encryption_service.decrypt_with_user_key(
                            encrypted_devices, vault_key_id
                        )
                        if decrypted_devices:
                            try:
                                user_data["devices"] = json.loads(decrypted_devices)
                            except json.JSONDecodeError as e:
                                # Log error, but don't set default. Let it propagate.
                                logger.error(f"Failed to decode decrypted devices JSON: {str(e)}")
                                # If devices were present but failed decryption, remove? Or leave encrypted? Leave for now.
                        else:
                            logger.error("Devices decryption failed!")

                    # Decrypt invoice counter
                    encrypted_invoice_counter = user_data.get("encrypted_invoice_counter")
                    if encrypted_invoice_counter:
                        decrypted_invoice_counter = await self.encryption_service.decrypt_with_user_key(
                            encrypted_invoice_counter, vault_key_id
                        )
                        if decrypted_invoice_counter:
                            try:
                                user_data["invoice_counter"] = int(decrypted_invoice_counter)
                            except ValueError:
                                # Log error, but don't set default. Let it propagate.
                                logger.error(f"Failed to convert decrypted invoice counter '{decrypted_invoice_counter}' to int!")
                                # If invoice counter was present but failed conversion, remove? Or leave encrypted? Leave for now.
                        else:
                            logger.error("Invoice counter decryption failed!")
                            # If invoice counter was present but failed decryption, remove? Or leave encrypted? Leave for now.

                except Exception as e:
                    # Log the overarching error, but avoid setting defaults here.
                    logger.error(f"Error during user data decryption block: {str(e)}")
                    # Ensure profile_image_url is None if the block failed before setting it
                    if "profile_image_url" not in user_data:
                         user_data["profile_image_url"] = None
            
            # Extract cookies for session management
            cookies_dict = {}
            try:
                for name, value in login_response.cookies.items():
                    cookies_dict[name] = value
            except Exception as e:
                logger.error(f"Error processing cookies: {str(e)}")
            
            return True, {
                "access_token": access_token,
                "user": user_data,
                "cookies": cookies_dict
            }, "Login successful"
            
    except Exception as e:
        error_msg = f"Error during login: {str(e)}"
        logger.error(error_msg, exc_info=True)
        return False, None, error_msg

async def logout_user(self, refresh_token: str = None) -> Tuple[bool, str]:
    """
    Log out a user from Directus
    - Returns (success, message)
    """
    try:
        if not refresh_token:
            return False, "No refresh token provided"
        if (writer := getattr(self, "_session_revocation_client", None)) is not None:
            return await revoke_refresh_credential(writer, refresh_token)
            
        # Prepare logout payload
        logout_data = {"refresh_token": refresh_token}
        
        # Make request to Directus logout endpoint
        async with httpx.AsyncClient() as client:
            response = await client.post(
                f"{self.base_url}/auth/logout",
                json=logout_data
            )
        
        if response.status_code == 204:
            logger.info("Logout successful on Directus")
            return True, "Logout successful"
        else:
            error_msg = f"Logout failed: {response.status_code}: {response.text}"
            logger.warning(error_msg)
            return False, error_msg
            
    except Exception as e:
        error_msg = f"Error during logout: {str(e)}"
        logger.error(error_msg, exc_info=True)
        return False, error_msg

async def logout_all_sessions(self, user_id: str) -> Tuple[bool, str]:
    """
    Log out all sessions for a user by deleting all sessions from directus_sessions collection.
    
    Directus doesn't have a native /auth/logout/all endpoint, so we need to:
    1. Query all sessions for the user from directus_sessions collection
    2. Delete all those sessions using bulk delete
    
    - Returns (success, message)
    """
    try:
        if (writer := getattr(self, "_session_revocation_client", None)) is not None:
            return await revoke_account_credentials(writer, user_id)
        # Ensure we have admin token for accessing directus_sessions collection
        token = await self.ensure_auth_token(admin_required=True)
        if not token:
            return False, "Failed to get admin token"
        
        logger.info(f"Logging out all sessions for user {user_id}")
        
        # Query all sessions for this user from directus_sessions collection
        # The 'user' field in directus_sessions references the user ID (relation to directus_users)
        session_params = {
            "filter[user][_eq]": user_id,
            "fields": "id",
            "limit": -1  # Get all sessions
        }
        
        sessions = await self.get_items("directus_sessions", params=session_params)
        
        if not sessions:
            logger.info(f"No active sessions found for user {user_id}")
            return True, "No active sessions to logout"
        
        # Extract session IDs
        session_ids = [session.get("id") for session in sessions if session.get("id")]
        
        if not session_ids:
            logger.warning(f"Found {len(sessions)} sessions but none had valid IDs for user {user_id}")
            return False, "Failed to extract session IDs"
        
        logger.info(f"Found {len(session_ids)} active sessions to delete for user {user_id}")
        
        # Delete all sessions using bulk delete
        success = await self.bulk_delete_items("directus_sessions", session_ids)
        
        if success:
            logger.info(f"Successfully logged out all {len(session_ids)} sessions for user {user_id}")
            return True, f"All {len(session_ids)} sessions logged out"
        else:
            error_msg = f"Failed to delete sessions for user {user_id}"
            logger.warning(error_msg)
            return False, error_msg
            
    except Exception as e:
        error_msg = f"Error during logout all: {str(e)}"
        logger.error(error_msg, exc_info=True)
        return False, error_msg

async def refresh_token(self, refresh_token: str) -> Tuple[bool, Optional[Dict[str, Any]], str]:
    """
    Refreshes the token with Directus and returns both cookies and response data.
    Returns (success, {"cookies": {...}, "data": {...}}, message)
    The response data may contain access_token in the JSON body.
    """
    from backend.core.api.app.services.directus.account_session_refresh_client import (
        native_refresh_client,
        refresh_with_rust,
    )
    from backend.core.api.app.utils.session_refresh import SessionRefreshUnavailable

    try:
        if (native_client := native_refresh_client()) is not None:
            return await refresh_with_rust(native_client, refresh_token)
        async with httpx.AsyncClient(timeout=2.0) as client:
            response = await client.post(
                f"{self.base_url}/auth/refresh",
                json={"refresh_token": refresh_token, "mode": "cookie"},
                cookies={"directus_refresh_token": refresh_token}
            )
            
            if response.status_code == 200:
                logger.info("Token refresh successful")
                # Parse JSON response body (may contain access_token)
                response_data = {}
                try:
                    json_data = response.json()
                    if "data" in json_data:
                        response_data = json_data["data"]
                    else:
                        response_data = json_data
                except Exception as e:
                    logger.debug(f"Could not parse JSON response body: {e}")
                
                # Return both cookies and response data
                return True, {
                    "cookies": dict(response.cookies),
                    "data": response_data
                }, "Token refreshed"
                
            if response.status_code == 429 or response.status_code >= 500:
                raise SessionRefreshUnavailable()

            # 401 = expired/revoked refresh token. This is an expected user
            # state (session aged out, user signed out from another device,
            # browser cookie cleared, etc.) — not a code bug. Both callers
            # already convert this into an HTTP 401 response and the frontend
            # redirects to login. Log at INFO so the error stream stays clean.
            if response.status_code == 401:
                logger.info("Token refresh rejected by Directus (401) — refresh token expired or revoked")
            else:
                logger.error(f"Token refresh failed: {response.status_code}")
            return False, None, "Token refresh failed"
            
    except SessionRefreshUnavailable:
        raise
    except Exception as error:
        # Timeouts and transport failures are not proof of invalid credentials.
        logger.warning("Directus session refresh temporarily unavailable")
        raise SessionRefreshUnavailable() from error

async def login_user_with_lookup_hash(
    self, hashed_email: str, lookup_hash: str | None, *, credential_version: int = 1,
    challenge_id: str | None = None, password_proof: str | None = None,
    session_id: str | None = None, cache_service=None, login_method: str | None = None,
) -> Tuple[bool, Optional[Dict[str, Any]], str]:
    """
    Authenticate a user with Directus using hashed_email and lookup_hash
    - First verifies the lookup_hash is valid for the user with the given hashed_email
    - Then logs in the user using the directus_email and a hash of that email as password
    - Returns (success, auth_data, message)
    """
    try:
        # First, verify the lookup_hash is valid for the user
        # IMPORTANT: must request lookup_hashes explicitly — it's a custom field not in Directus defaults
        url = f"{self.base_url}/users"
        params = {
            "filter": json.dumps({"hashed_email": {"_eq": hashed_email}}),
            "fields": "id,lookup_hashes,credential_lookup_hashes,vault_key_id",
        }
        
        response = await self._make_api_request("GET", url, params=params)
        
        if response.status_code != 200:
            error_msg = f"Failed to query user by hashed email: {response.status_code} - {response.text}"
            logger.error(error_msg)
            return False, None, error_msg
            
        data = response.json()
        users = data.get("data", [])
        
        if not users or len(users) == 0:
            logger.info("No user found with matching hashed email")
            return False, None, "login.email_or_password_wrong"
            
        user = users[0]

        user_id = user.get("id")
        lookup_hashes = user.get("lookup_hashes", [])
        if isinstance(lookup_hashes, str):
            try:
                lookup_hashes = json.loads(lookup_hashes)
            except ValueError:
                lookup_hashes = []
        if not isinstance(lookup_hashes, list):
            lookup_hashes = []
        
        typed_credential = user.get("credential_lookup_hashes")
        if credential_version == 2:
            record = password_v2_record(typed_credential)
            # A staged v2 verifier only proves the proposed replacement. Until
            # explicit migration confirmation retires v1, ordinary login must
            # continue through the still-active v1 password credential.
            if not record or record.get("pending_v1_lookup_hash") or not cache_service or not await verify_challenge_proof(
                cache_service, self.encryption_service, challenge_id=challenge_id,
                password_proof=password_proof, hashed_email=hashed_email,
                session_id=session_id, purpose="login", record=typed_credential,
                vault_key_id=user.get("vault_key_id"),
            ):
                return False, None, "login.email_or_password_wrong"
            verified_lookup_method = "password"
            verified_wrapper_method = record["wrapper_method"]
        elif credential_version == 1:
            # A v2 password account cannot fall back to a retained v1 password
            # hash. Recovery and passkey records keep their existing verifier.
            if not isinstance(lookup_hash, str) or lookup_hash not in lookup_hashes:
                return False, None, "login.email_or_password_wrong"
            verified_lookup_method = typed_lookup_method(typed_credential, lookup_hash)
            pending_v1 = password_v2_record(typed_credential)
            if (pending_v1 and login_method in {None, "password"}
                    and pending_v1.get("pending_v1_lookup_hash") == lookup_hash):
                verified_lookup_method = "password"
                verified_wrapper_method = pending_v1.get("pending_v1_wrapper_method")
            else:
                verified_wrapper_method = (typed_lookup_wrapper(typed_credential, verified_lookup_method, lookup_hash)
                                           if verified_lookup_method else None)
            if has_password_v2_record(typed_credential) and (
                (login_method not in {"passkey", "recovery_key"} and not (
                    pending_v1 and pending_v1.get("pending_v1_lookup_hash") == lookup_hash
                )) or (verified_lookup_method == "password" and not (
                    pending_v1 and pending_v1.get("pending_v1_lookup_hash") == lookup_hash
                ))
            ):
                return False, None, "login.email_or_password_wrong"
        else:
            return False, None, "login.email_or_password_wrong"
        typed_records = user.get("credential_lookup_hashes")
        if isinstance(typed_records, str):
            if not typed_records.strip():
                typed_records = None
            else:
                try:
                    typed_records = json.loads(typed_records)
                except ValueError:
                    typed_records = False
        # A missing record is an old account; a malformed record is not a
        # license to relabel a mixed lookup hash as a recovery credential.
        legacy_recovery_allowed = typed_records is None or (
            isinstance(typed_records, dict) and "recovery_key" not in typed_records
        )
            
        logger.info(f"Lookup hash verified for user {user_id}")
        
        # Now log in the user using directus_email and a hash of that email as password
        # Construct the Directus email format from hashed_email
        directus_email = f"{hashed_email[:64]}@example.com"
        # Use a hash of the directus_email as the password for Directus authentication
        directus_password = await self.encryption_service.hash_email(directus_email)
        
        async with httpx.AsyncClient() as client:
            session_response = await client.post(
                f"{self.base_url}/auth/login",
                json={
                    "email": directus_email,
                    "password": directus_password,
                    "mode": "cookie"
                }
            )
            
            if session_response.status_code != 200:
                logger.error(f"Failed to create session for user {user_id}: {session_response.status_code} - {session_response.text}")
                return False, None, "Failed to create session"
                
            session_data = session_response.json().get("data", {})
            access_token = session_data.get("access_token")
            
            if not access_token:
                logger.error("No access token received from session creation")
                return False, None, "No access token received"
                
            logger.info(f"Created session for user {user_id}")
            
            # Step 2: Use access token to get full user data (like in login_user)
            async with httpx.AsyncClient() as client:
                user_response = await client.get(
                    f"{self.base_url}/users/me",
                    headers={"Authorization": f"Bearer {access_token}"}
                )
                
                if user_response.status_code != 200:
                    logger.error(f"Failed to get user data: {user_response.status_code}")
                    return False, None, "Failed to get user data"
                    
                user_data = user_response.json().get("data", {})
                
                # Step 3: Decrypt user data if needed (like in login_user)
                # IMPORTANT: Preserve encrypted_email_address for caching and later use
                vault_key_id = user_data.get("vault_key_id")
                if vault_key_id:
                    try:
                        # Decrypt username if present
                        if "encrypted_username" in user_data:
                            decrypted_username = await self.encryption_service.decrypt_with_user_key(
                                user_data["encrypted_username"], vault_key_id
                            )
                            if decrypted_username:
                                user_data["username"] = decrypted_username

                                # Backfill hashed_username for legacy users
                                # who signed up before the uniqueness feature
                                if not user_data.get("hashed_username"):
                                    await _backfill_hashed_username(
                                        self,
                                        user_id=user_data.get("id", ""),
                                        plaintext_username=decrypted_username,
                                        vault_key_id=vault_key_id,
                                        user_data=user_data,
                                    )
                            else:
                                logger.error("Username decryption failed!")

                        # Decrypt profile image URL if present
                        encrypted_profile_url = user_data.get("encrypted_profileimage_url")
                        if encrypted_profile_url:
                            decrypted_profile_url = await self.encryption_service.decrypt_with_user_key(
                                encrypted_profile_url, vault_key_id
                            )
                            if decrypted_profile_url:
                                user_data["profile_image_url"] = decrypted_profile_url
                            else:
                                logger.warning("Profile image URL decryption returned None. Setting to None.")
                                user_data["profile_image_url"] = None
                        else:
                            user_data["profile_image_url"] = None

                        # Decrypt credit balance if present
                        encrypted_credits = user_data.get("encrypted_credit_balance")
                        if encrypted_credits:
                            decrypted_credits_str = await self.encryption_service.decrypt_with_user_key(
                                encrypted_credits, vault_key_id
                            )
                            if decrypted_credits_str:
                                try:
                                    user_data["credits"] = int(float(decrypted_credits_str))
                                except ValueError:
                                    logger.error(f"Failed to convert decrypted credits '{decrypted_credits_str}' to int!")
                            else:
                                logger.error("Credit balance decryption failed!")

                        # Decrypt tfa app name
                        encrypted_tfa_app_name = user_data.get("encrypted_tfa_app_name")
                        if encrypted_tfa_app_name:
                            decrypted_tfa_app_name = await self.encryption_service.decrypt_with_user_key(
                                encrypted_tfa_app_name, vault_key_id
                            )
                            if decrypted_tfa_app_name:
                                user_data["tfa_app_name"] = decrypted_tfa_app_name
                            else:
                                logger.error("2FA app name decryption failed!")

                        # Decrypt devices
                        encrypted_devices = user_data.get("encrypted_devices")
                        if encrypted_devices:
                            decrypted_devices = await self.encryption_service.decrypt_with_user_key(
                                encrypted_devices, vault_key_id
                            )
                            if decrypted_devices:
                                try:
                                    user_data["devices"] = json.loads(decrypted_devices)
                                except json.JSONDecodeError as e:
                                    logger.error(f"Failed to decode decrypted devices JSON: {str(e)}")
                            else:
                                logger.error("Devices decryption failed!")

                        # Decrypt invoice counter
                        encrypted_invoice_counter = user_data.get("encrypted_invoice_counter")
                        if encrypted_invoice_counter:
                            decrypted_invoice_counter = await self.encryption_service.decrypt_with_user_key(
                                encrypted_invoice_counter, vault_key_id
                            )
                            if decrypted_invoice_counter:
                                try:
                                    user_data["invoice_counter"] = int(decrypted_invoice_counter)
                                except ValueError:
                                    logger.error(f"Failed to convert decrypted invoice counter '{decrypted_invoice_counter}' to int!")
                            else:
                                logger.error("Invoice counter decryption failed!")

                    except Exception as e:
                        logger.error(f"Error during user data decryption block: {str(e)}")
                        if "profile_image_url" not in user_data:
                            user_data["profile_image_url"] = None
            
            # Extract cookies for session management
            cookies_dict = {}
            try:
                for name, value in session_response.cookies.items():
                    cookies_dict[name] = value
            except Exception as e:
                logger.error(f"Error processing cookies: {str(e)}")
                
            # Return the user data and cookies (use decrypted user_data instead of original user)
            return True, {
                "access_token": access_token,
                "user": user_data,
                "cookies": cookies_dict,
                # Internal result only; never serialized to a client. A legacy
                # mixed-list hit has no method-specific authority.
                "verified_lookup_method": verified_lookup_method,
                "verified_wrapper_method": verified_wrapper_method,
                "verified_credential_version": credential_version,
                "password_v2_present": has_password_v2_record(typed_credential),
                "password_migration_pending": bool(
                    credential_version == 2 and password_v2_record(typed_credential)
                    and password_v2_record(typed_credential).get("pending_v1_lookup_hash")
                ),
                "legacy_recovery_allowed": legacy_recovery_allowed,
            }, "Authentication successful"
            
    except Exception as e:
        error_msg = f"Error during login with lookup hash: {str(e)}"
        logger.error(error_msg, exc_info=True)
        return False, None, error_msg


async def create_trusted_user_session(self, user_id: str) -> Tuple[bool, Optional[Dict[str, Any]], str]:
    """Mint a Directus session after a separate server-verified authorization.

    This is intentionally not exposed as a route. Pairing calls it only after
    consuming a receiver-bound, one-time grant. It never reads or returns a
    password/passkey/recovery lookup hash.
    """
    try:
        fields = await self.get_user_fields_direct(user_id, ["hashed_email"])
        hashed_email = fields.get("hashed_email") if fields else None
        # Account email hashes are Base64(SHA-256), normally 44 characters.
        if not isinstance(hashed_email, str) or len(hashed_email) < 32:
            return False, None, "Account login identity unavailable"
        directus_email = f"{hashed_email[:64]}@example.com"
        directus_password = await self.encryption_service.hash_email(directus_email)
        async with httpx.AsyncClient() as client:
            login_response = await client.post(
                f"{self.base_url}/auth/login",
                json={"email": directus_email, "password": directus_password, "mode": "cookie"},
            )
        if login_response.status_code != 200:
            return False, None, "Directus session creation failed"
        access_token = login_response.json().get("data", {}).get("access_token")
        if not access_token:
            return False, None, "Directus access token unavailable"
        valid, token_user = await self.validate_token(access_token)
        if not valid or not token_user or token_user.get("id") != user_id:
            return False, None, "Directus session identity mismatch"
        profile_ok, profile, _ = await self.get_user_profile(user_id)
        if not profile_ok or not profile:
            return False, None, "Account profile unavailable"
        profile["id"] = user_id
        cookies = dict(login_response.cookies.items())
        return True, {"access_token": access_token, "user": profile, "cookies": cookies}, "Session created"
    except Exception:
        logger.exception("Trusted user session creation failed")
        return False, None, "Directus session creation failed"
