import logging
import json
import base64
import hashlib
import time
from datetime import datetime
from typing import Dict, Any, Optional, Tuple, List # Add List import


def hash_username(username: str) -> str:
    """
    Produce a stable, case-insensitive SHA-256 hash (base64) of a username.

    The username is lower-cased before hashing so that "Alice" and "alice"
    resolve to the same hash, making uniqueness checks case-insensitive.
    This mirrors the hashed_email approach used for email uniqueness.

    Args:
        username: The plaintext username (not yet normalised by the caller).

    Returns:
        Base64-encoded SHA-256 hash string suitable for storage in hashed_username.
    """
    normalised = username.lower().strip()
    username_bytes = normalised.encode("utf-8")
    digest = hashlib.sha256(username_bytes).digest()
    return base64.b64encode(digest).decode("utf-8")


logger = logging.getLogger(__name__)

async def get_total_users_count(self, exclude_test_accounts: bool = False) -> int:
    """
    Get the total count of registered users
    Returns the count as an integer. With ``exclude_test_accounts`` users
    labelled ``is_test_account`` are left out (server stats).
    """
    try:
        url = f"{self.base_url}/users"
        params = {
            "limit": 1,
            "meta": "filter_count"
        }
        if exclude_test_accounts:
            params["filter"] = json.dumps({"is_test_account": {"_neq": True}})
        
        response = await self._make_api_request("GET", url, params=params)
        
        if response.status_code == 200:
            data = response.json()
            meta = data.get("meta", {})
            filter_count = meta.get("filter_count")
            logger.debug(f"Total users count: {filter_count}")
            
            if filter_count is not None:
                return int(filter_count)
            else:
                logger.error("Filter count not returned by Directus API")
                return 0
        else:
            error_msg = f"Failed to get user count: {response.status_code} - {response.text}"
            logger.error(error_msg)
            return 0
            
    except Exception as e:
        error_msg = f"Error getting user count: {str(e)}"
        logger.error(error_msg, exc_info=True)
        return 0

async def get_active_users_since(self, timestamp: int) -> int:
    """
    Get the count of users who have logged in since the given timestamp
    Returns the count as an integer
    
    Args:
        timestamp: Unix timestamp to check users against
    """
    try:
        # Convert the Unix timestamp to ISO-8601 format
        iso_date = datetime.fromtimestamp(timestamp).isoformat()
        
        url = f"{self.base_url}/users"
        params = {
            "limit": 1,
            "meta": "filter_count",
            "filter": json.dumps({
                "_and": [
                    {"last_access": {"_gte": iso_date}},
                    # Test accounts never count as active users.
                    {"is_test_account": {"_neq": True}},
                ]
            })
        }
        
        response = await self._make_api_request("GET", url, params=params)
        
        if response.status_code == 200:
            data = response.json()
            meta = data.get("meta", {})
            filter_count = meta.get("filter_count")
            
            if filter_count is not None:
                return int(filter_count)
            else:
                logger.error("Filter count not returned by Directus API")
                return 0
        else:
            error_msg = f"Failed to get active users: {response.status_code} - {response.text}"
            logger.error(error_msg)
            return 0
            
    except Exception as e:
        logger.error(f"Error getting active users: {str(e)}")
        return 0

async def get_completed_signups_count(self) -> int:
    """
    Get the count of users who have completed signup and payment processing.
    
    This counts users where last_opened indicates they created or opened a chat:
    - last_opened starts with '/chat/<chat-id>'
    - last_opened is a UUID (chat ID format, indicating they opened a chat)
    
    This excludes:
    - Users still in signup flow (last_opened starts with '/signup/')
    - Users with null/empty last_opened
    - Users with static public-chat values
    
    This is more accurate than counting all registered users, as it excludes users who
    abandoned signup before creating any chat.
    
    Returns:
        The count of users who completed signup as an integer
    """
    import re
    
    try:
        # First, get all users with non-null last_opened that don't start with '/signup/'
        # We can't use regex in Directus filters, so we'll filter in Python
        url = f"{self.base_url}/users"
        params = {
            "limit": -1,  # Get all users (we'll filter in Python)
            "fields": "id,last_opened,is_admin,is_test_account",
            "filter": json.dumps({
                "_and": [
                    {
                        "last_opened": {
                            "_nnull": True  # last_opened is not null
                        }
                    },
                    {
                        "last_opened": {
                            "_nstarts_with": "/signup/"  # Does not start with '/signup/'
                        }
                    }
                ]
            })
        }
        
        response = await self._make_api_request("GET", url, params=params)
        
        if response.status_code == 200:
            data = response.json()
            users = data.get("data", [])
            
            # Filter users in Python to count only those who completed signup
            # Count users where last_opened is an actual chat id. `/chat/new`
            # only means the user reached the empty composer and should not
            # consume a public signup quota slot.
            uuid_pattern = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', re.IGNORECASE)
            chat_path_pattern = re.compile(r'^/chat/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', re.IGNORECASE)
            
            completed_count = 0
            for user in users:
                # Skip admin users
                if user.get("is_admin", False) or user.get("is_test_account") is True:
                    continue
                
                last_opened = user.get("last_opened")
                if not last_opened:
                    continue
                
                if chat_path_pattern.match(last_opened) or uuid_pattern.match(last_opened):
                    completed_count += 1
            
            logger.debug(f"Completed signups count: {completed_count}")
            return completed_count
        else:
            error_msg = f"Failed to get completed signups count: {response.status_code} - {response.text}"
            logger.error(error_msg)
            return 0
            
    except Exception as e:
        error_msg = f"Error getting completed signups count: {str(e)}"
        logger.error(error_msg, exc_info=True)
        return 0


async def get_user_by_hashed_email(self, hashed_email: str) -> Tuple[bool, Optional[Dict[str, Any]], str]:
    """
    Find a user by their hashed email address.
    Returns (success, user_data, message)
    """
    try:
        # Query Directus for a user with the matching hashed_email
        url = f"{self.base_url}/users"
        params = {"filter": json.dumps({"hashed_email": {"_eq": hashed_email}})}
        
        response = await self._make_api_request("GET", url, params=params)
        
        if response.status_code == 200:
            data = response.json()
            users = data.get("data", [])
            
            if users and len(users) > 0:
                logger.info("Found user with matching hashed email")
                user = users[0]
                return True, user, "User found"
            else:
                logger.info("No user found with matching hashed email")
                return False, None, "User not found"
        else:
            error_msg = f"Failed to query user by hashed email: {response.status_code} - {response.text}"
            logger.error(error_msg)
            return False, None, error_msg
            
    except Exception as e:
        error_msg = f"Error querying user by hashed email: {str(e)}"
        logger.error(error_msg, exc_info=True)
        return False, None, error_msg

async def get_user_by_hashed_username(
    self,
    hashed_username: str,
    exclude_user_id: Optional[str] = None,
) -> Tuple[bool, Optional[Dict[str, Any]], str]:
    """
    Find a user by their hashed username (server-wide uniqueness check).

    Used at signup and at username-change time to detect conflicts before
    writing a new username to the database.

    Args:
        hashed_username: Base64-encoded SHA-256 hash of the lowercased username
                         (produced by ``hash_username()`` in this module).
        exclude_user_id: When provided, any matching user with this ID is
                         ignored.  Used during a username-change request so
                         that keeping the *same* username does not trigger a
                         false conflict.

    Returns:
        (True, user_data, "User found")   — username is already taken.
        (False, None, "User not found")   — username is available.
        (False, None, <error_msg>)        — Directus query failed.
    """
    try:
        url = f"{self.base_url}/users"
        params = {"filter": json.dumps({"hashed_username": {"_eq": hashed_username}})}

        response = await self._make_api_request("GET", url, params=params)

        if response.status_code == 200:
            data = response.json()
            users = data.get("data", [])

            if not users:
                logger.debug("No user found with matching hashed_username")
                return False, None, "User not found"

            # Filter out the requesting user if we are checking during an update
            if exclude_user_id:
                users = [u for u in users if u.get("id") != exclude_user_id]

            if not users:
                # Only match was the current user — username is still available
                return False, None, "User not found"

            logger.info("Found user with matching hashed_username")
            return True, users[0], "User found"
        else:
            error_msg = f"Failed to query user by hashed_username: {response.status_code} - {response.text}"
            logger.error(error_msg)
            return False, None, error_msg

    except Exception as e:
        error_msg = f"Error querying user by hashed_username: {str(e)}"
        logger.error(error_msg, exc_info=True)
        return False, None, error_msg


async def authenticate_user_by_lookup_hash(self, hashed_email: str, lookup_hash: str) -> Tuple[bool, Optional[Dict[str, Any]], str]:
    """
    Authenticate a user by first finding them with hashed_email and then checking if the lookup_hash is in their lookup_hashes array.
    This is more efficient than separate calls as it combines the lookup and verification in one operation.
    
    Returns (success, user_data, message)
    """
    try:
        # Query Directus for a user with the matching hashed_email
        url = f"{self.base_url}/users"
        params = {"filter": json.dumps({"hashed_email": {"_eq": hashed_email}})}
        
        response = await self._make_api_request("GET", url, params=params)
        
        if response.status_code == 200:
            data = response.json()
            users = data.get("data", [])
            
            if not users or len(users) == 0:
                logger.info("No user found with matching hashed email")
                return False, None, "login.email_or_password_wrong"
                
            user = users[0]
            user_id = user.get("id")
            lookup_hashes = user.get("lookup_hashes", [])
            
            # Check if the provided lookup_hash is in the user's lookup_hashes array
            if lookup_hash in lookup_hashes:
                logger.info(f"Lookup hash verified for user {user_id}")
                return True, user, "Authentication successful"
            else:
                logger.warning(f"Invalid lookup hash for user {user_id}")
                return False, None, "login.email_or_password_wrong"
        else:
            error_msg = f"Failed to query user by hashed email: {response.status_code} - {response.text}"
            logger.error(error_msg)
            return False, None, error_msg
            
    except Exception as e:
        error_msg = f"Error authenticating user: {str(e)}"
        logger.error(error_msg, exc_info=True)
        return False, None, error_msg

async def verify_user_lookup_hash(self, user_id: str, lookup_hash: str) -> Tuple[bool, str]:
    """
    Verify if the provided lookup_hash is in the user's lookup_hashes array.
    Returns (success, message)
    """
    try:
        # Get the user's lookup_hashes
        url = f"{self.base_url}/users/{user_id}"
        params = {"fields": ["lookup_hashes"]}
        
        response = await self._make_api_request("GET", url, params=params)
        
        if response.status_code == 200:
            user_data = response.json().get("data", {})
            lookup_hashes = user_data.get("lookup_hashes", [])
            
            if lookup_hash in lookup_hashes:
                return True, "Lookup hash verified"
            else:
                return False, "Invalid lookup hash"
        else:
            error_msg = f"Failed to get user lookup hashes: {response.status_code} - {response.text}"
            logger.error(error_msg)
            return False, error_msg
            
    except Exception as e:
        error_msg = f"Error verifying user lookup hash: {str(e)}"
        logger.error(error_msg, exc_info=True)
        return False, error_msg

async def add_user_lookup_hash(self, user_id: str, lookup_hash: str) -> Tuple[bool, str]:
    """
    Add a lookup hash to the user's lookup_hashes array.
    Returns (success, message)
    """
    try:
        # First get the current lookup_hashes
        url = f"{self.base_url}/users/{user_id}"
        params = {"fields": ["lookup_hashes"]}
        
        response = await self._make_api_request("GET", url, params=params)
        
        if response.status_code != 200:
            error_msg = f"Failed to get user lookup hashes: {response.status_code} - {response.text}"
            logger.error(error_msg)
            return False, error_msg
            
        user_data = response.json().get("data", {})
        lookup_hashes = user_data.get("lookup_hashes", [])
        
        # Check if the hash already exists
        if lookup_hash in lookup_hashes:
            return True, "Lookup hash already exists"
            
        # Add the new hash
        lookup_hashes.append(lookup_hash)
        
        # Update the user
        update_url = f"{self.base_url}/users/{user_id}"
        update_data = {"lookup_hashes": lookup_hashes}
        
        update_response = await self._make_api_request(
            "PATCH", update_url, json=update_data, account_profile_write=True,
        )
        
        if update_response.status_code in (200, 204):
            return True, "Lookup hash added successfully"
        else:
            error_msg = f"Failed to update user lookup hashes: {update_response.status_code} - {update_response.text}"
            logger.error(error_msg)
            return False, error_msg
            
    except Exception as e:
        error_msg = f"Error adding user lookup hash: {str(e)}"
        logger.error(error_msg, exc_info=True)
        return False, error_msg

async def get_user_fields_direct(self, user_id: str, fields: List[str], *, no_cache: bool = False) -> Optional[Dict[str, Any]]:
    """
    Fetches specific fields for a user directly from Directus, bypassing cache.

    Args:
        user_id: The ID of the user to fetch.
        fields: A list of field names to retrieve (e.g., ["encrypted_credit_balance", "vault_key_id"]).
        no_cache: Also bypass Directus HTTP caching for dispatch-time eligibility.

    Returns:
        A dictionary containing the requested fields and their values,
        or None if the user is not found or an error occurs.
        Returns field value as None if the field itself doesn't exist for the user.
    """
    if not user_id or not fields:
        logger.warning("get_user_fields_direct called with invalid user_id or empty fields list.")
        return None

    try:
        # Ensure 'id' is always included if not present, as it's often useful context
        if 'id' not in fields:
            fields_to_fetch = ['id'] + fields
        else:
            fields_to_fetch = fields
            
        fields_query = ",".join(fields_to_fetch)
        logger.info(f"Fetching direct fields '{fields_query}' for user {user_id}")
        url = f"{self.base_url}/users/{user_id}?fields={fields_query}"
        request_options = {}
        if no_cache:
            url += f"&_ts={time.time_ns()}"
            request_options["headers"] = {"Cache-Control": "no-store"}
        response = await self._make_api_request("GET", url, **request_options)

        if response.status_code == 404:
            logger.warning(f"User {user_id} not found when fetching direct fields.")
            return None
        elif response.status_code != 200:
            logger.error(f"Failed to retrieve direct fields for user {user_id}: {response.status_code} - {response.text}")
            return None

        user_data = response.json().get("data", {})
        
        # Ensure all originally requested fields are in the result dict, even if null
        # Exclude the 'id' we might have added internally unless it was originally requested
        result_data = {field: user_data.get(field) for field in fields}
        
        logger.info(f"Successfully fetched direct fields for user {user_id}.")
        return result_data

    except Exception as e:
        logger.error(f"Error in get_user_fields_direct for user {user_id}: {str(e)}", exc_info=True)
        return None

async def get_user_by_subscription_id(self, subscription_id: str) -> Optional[Dict[str, Any]]:
    """
    Find a user by their Stripe subscription ID.
    
    Args:
        subscription_id: The Stripe subscription ID
        
    Returns:
        User data dictionary or None if not found
    """
    try:
        logger.info(f"Looking up user by subscription_id: {subscription_id}")
        
        # Query Directus for user with this subscription_id
        url = f"{self.base_url}/users"
        params = {
            "filter[stripe_subscription_id][_eq]": subscription_id,
            "limit": 1
        }
        
        response = await self._make_api_request("GET", url, params=params)
        
        if response.status_code != 200:
            logger.error(f"Failed to query user by subscription_id: {response.status_code} - {response.text}")
            return None
        
        data = response.json().get("data", [])
        
        if not data:
            logger.warning(f"No user found with subscription_id: {subscription_id}")
            return None
        
        user_data = data[0]
        logger.info(f"Found user {user_data.get('id')} for subscription_id: {subscription_id}")
        return user_data
        
    except Exception as e:
        logger.error(f"Error finding user by subscription_id {subscription_id}: {str(e)}", exc_info=True)
        return None
