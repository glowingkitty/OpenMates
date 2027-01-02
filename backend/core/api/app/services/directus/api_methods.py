import logging
import asyncio
import httpx
from fastapi import HTTPException

from backend.core.api.app.services.directus import account_profile_routing, items_gateway_routing

logger = logging.getLogger(__name__)

# Connection-level errors that indicate CMS is temporarily unreachable.
# These get exponential backoff with more retries than token refresh errors.
_CONNECTION_ERRORS = (httpx.ConnectError, httpx.ConnectTimeout)
_READ_ONLY_METHODS = frozenset({"GET", "HEAD", "OPTIONS", "SEARCH"})
_TRANSIENT_READ_STATUSES = frozenset({502, 503, 504})

_PLAINTEXT_PRIVATE_FIELDS_BY_COLLECTION = {
    "chats": frozenset({
        "active_focus_id",
        "category",
        "chat_summary",
        "chat_tags",
        "draft",
        "follow_up_request_suggestions",
        "icon",
        "settings_memories_suggestions",
        "share_cta_text",
        "summary",
        "title",
        "top_recommended_apps_for_chat",
        "user_id",
    }),
    "messages": frozenset({
        "assistant_category",
        "category",
        "content",
        "model_name",
        "pii_mappings",
        "sender_name",
        "thinking",
        "thinking_content",
        "thinking_signature",
        "thinking_tokens",
        "user_id",
    }),
}


def _plaintext_private_field_violation(collection: str, payload: dict) -> dict | None:
    """Return a fail-closed Directus write violation for private plaintext fields."""
    if not isinstance(payload, dict):
        return None

    private_fields = _PLAINTEXT_PRIVATE_FIELDS_BY_COLLECTION.get(collection)
    if not private_fields:
        return None

    rejected_fields = sorted(
        field for field in private_fields
        if field in payload and payload.get(field) is not None
    )
    if not rejected_fields:
        return None

    return {
        "error": "plaintext_private_fields_forbidden",
        "collection": collection,
        "fields": rejected_fields,
        "message": (
            f"Refusing Directus {collection} write with plaintext private fields: "
            f"{', '.join(rejected_fields)}. Use client-encrypted encrypted_* fields."
        ),
    }

async def _make_api_request(self, method, url, headers=None, *, account_profile_write=False, **kwargs):
    """Make an API request with token refresh and connection retry capability.

    Token errors (401) retry up to max_retries (3) with 1s delay.
    Connection errors (DNS failure, connect timeout, refused) retry up to 5 times
    with exponential backoff (1s, 2s, 4s, 8s, 16s) to survive CMS restarts.
    """
    # Keep caller-owned headers intact across retries, including explicit credentials.
    headers = dict(headers or {})
    caller_authorization = any(key.lower() == "authorization" for key in headers)
    max_connection_retries = 5
    total_retries = max(self.max_retries, max_connection_retries)
    connection_failures = 0

    # Rust workloads use their own client and credential.
    origin = getattr(self, "base_url", None)
    gateway = None
    if account_profile_write and method.upper() == "PATCH":
        gateway = account_profile_routing.resolve(
            getattr(self, "_account_profile_client", None), url, origin, kwargs.get("json"),
            security_client=getattr(self, "_account_security_client", None),
            settings_client=getattr(self, "_account_settings_client", None),
            billing_client=getattr(self, "_account_billing_client", None),
            safety_client=getattr(self, "_account_safety_client", None),
            credentials_client=getattr(self, "_account_credentials_client", None),
        )
        if gateway is None and isinstance(kwargs.get("json"), dict):
            # Field names only (never values): inventory of account writes still on the CMS.
            logger.info("Account update stays on CMS for fields: %s", ",".join(sorted(kwargs["json"])))
    if gateway is None:
        gateway = items_gateway_routing.resolve(method, url, origin)
    if gateway is not None:
        request_client, url = gateway
        headers = {key: value for key, value in headers.items() if key.lower() != "authorization"}
        caller_authorization = True
    else:
        request_client = self._client

    for attempt in range(total_retries):
        if attempt > 0:
            logger.info(f"Retry attempt {attempt} for {method} {url}")

        if not caller_authorization and "Authorization" not in headers:
            # Get a fresh token if this is a retry. Callers that explicitly pass
            # an Authorization header (for admin-token operations) keep it.
            token = await self.ensure_auth_token(force_refresh=(attempt > 0))
            if not token:
                raise HTTPException(status_code=500, detail="Failed to authenticate with CMS")

            headers["Authorization"] = f"Bearer {token}"

        try:
            # Define timeout per attempt (consistent with update_user)
            request_timeout = 3.0
            # Use the shared client from self._client
            response = await request_client.request(
                method,
                url,
                headers=headers,
                timeout=request_timeout,  # Add explicit timeout here
                **kwargs
            )

            if response.status_code == 401 and "TOKEN_EXPIRED" in response.text:
                if attempt < total_retries - 1:
                    logger.warning("Token expired, will refresh and retry")
                    await self.clear_tokens()
                    if not caller_authorization:
                        headers.pop("Authorization", None)
                    continue

            # Directus sheds load with SERVICE_UNAVAILABLE/503. Reads may be
            # replayed safely; writes may already have committed upstream.
            if method.upper() in _READ_ONLY_METHODS and response.status_code in _TRANSIENT_READ_STATUSES:
                connection_failures += 1
                if connection_failures < max_connection_retries and attempt < total_retries - 1:
                    backoff = min(2 ** connection_failures, 16)
                    logger.warning("CMS read returned HTTP %s. Retrying in %ss (%s/%s)...",
                                   response.status_code, backoff, connection_failures, max_connection_retries)
                    await asyncio.sleep(backoff)
                    continue

            return response

        except _CONNECTION_ERRORS as e:
            connection_failures += 1
            if connection_failures < max_connection_retries:
                backoff = min(2 ** connection_failures, 16)
                logger.warning(
                    "CMS connection failed (%s). Retrying in %ss (%s/%s)...",
                    type(e).__name__,
                    backoff,
                    connection_failures,
                    max_connection_retries,
                )
                await asyncio.sleep(backoff)
            else:
                logger.error(f"CMS unreachable after {max_connection_retries} connection retries: {e}")
                raise e
        except httpx.TransportError as e:
            if method.upper() not in _READ_ONLY_METHODS:
                logger.warning(
                    "CMS mutation transport failed (%s); not retrying without an idempotency guarantee",
                    type(e).__name__,
                )
                raise
            connection_failures += 1
            if connection_failures < max_connection_retries:
                backoff = min(2 ** connection_failures, 16)
                logger.warning(
                    "CMS read transport failed (%s). Retrying in %ss (%s/%s)...",
                    type(e).__name__,
                    backoff,
                    connection_failures,
                    max_connection_retries,
                )
                await asyncio.sleep(backoff)
            else:
                logger.error("CMS read transport failed after %s retries (%s)", max_connection_retries, type(e).__name__)
                raise
        except Exception as e:
            if method.upper() not in _READ_ONLY_METHODS:
                logger.warning(
                    "CMS mutation request failed (%s); not retrying without an idempotency guarantee",
                    type(e).__name__,
                )
                raise
            if attempt < self.max_retries - 1:
                logger.warning("CMS read request failed (%s). Retrying...", type(e).__name__)
                await asyncio.sleep(1)
            else:
                raise e

    raise HTTPException(status_code=500, detail="Maximum retry attempts reached")


async def create_item(self, collection: str, payload: dict, admin_required: bool = False,
                      *, expected_unique_conflict_field: str | None = None):
    """
    Creates a new item in a specified Directus collection.

    Args:
        self: The DirectusService instance.
        collection: The name of the collection to create the item in.
        payload: A dictionary containing the item data to be created.
        admin_required: Whether to use admin authentication for this request.
            Use True for internal/analytics collections that require admin privileges.
        expected_unique_conflict_field: A unique field whose duplicate insert is
            handled by the caller's idempotent lookup. Other failures stay errors.

    Returns:
        A tuple (bool, dict): (True, created_item_data) on success,
                               (False, error_details) on failure.
    """
    violation = _plaintext_private_field_violation(collection, payload)
    if violation:
        logger.error(violation["message"])
        return False, violation

    url = f"{self.base_url}/items/{collection}"
    logger.info(f"Attempting to create item in collection '{collection}'")

    try:
        headers = {}
        if admin_required and not items_gateway_routing.routes_to_gateway_write("POST", url, self.base_url):
            # Use the shared cached admin-token path so service-only collection
            # writes do not fall back to a regular user token on login failure.
            token = await self.ensure_auth_token(admin_required=True)
            if not token:
                logger.error(f"Failed to get admin token for item creation in collection: {collection}")
                return False, {"error": "admin_auth_unavailable"}
            headers["Authorization"] = f"Bearer {token}"

        # Use the internal _make_api_request helper for the POST request
        response = await self._make_api_request("POST", url, headers=headers, json=payload)

        # Check if the request was successful (status code 2xx)
        if 200 <= response.status_code < 300:
            created_item = response.json().get("data")
            logger.info(f"Successfully created item in '{collection}'. ID: {created_item.get('id') if created_item else 'N/A'}")
            return True, created_item
        else:
            # Log error if creation failed
            error_details = {"status_code": response.status_code, "text": response.text}
            if response.status_code == 400 and expected_unique_conflict_field:
                errors = response.json().get("errors", [])
                if errors and all(
                    error.get("extensions", {}).get("code") == "RECORD_NOT_UNIQUE"
                    and error.get("extensions", {}).get("field") == expected_unique_conflict_field
                    and error.get("extensions", {}).get("collection") == collection
                    for error in errors
                ):
                    logger.info("Idempotent insert conflict in '%s'; caller will verify the existing row", collection)
                    return False, error_details
            logger.error(f"Failed to create item in '{collection}'. Status: {response.status_code}, Response: {response.text}")
            return False, error_details

    except Exception as e:
        # Log any exception during the process
        logger.error(f"Exception during item creation in '{collection}': {str(e)}", exc_info=True)
        return False, {"error": str(e)}


async def create_items(self, collection: str, payloads: list[dict]) -> tuple[bool, list | dict]:
    """Create several items of one collection in a single Directus request.

    Directus inserts an array body in one transaction, so either every record
    is stored or none is. Each record passes the same plaintext-field guard as
    ``create_item``. Returns ``(True, created_items)`` or ``(False, details)``.
    """
    for payload in payloads:
        violation = _plaintext_private_field_violation(collection, payload)
        if violation:
            logger.error(violation["message"])
            return False, violation
    response = await self._make_api_request("POST", f"{self.base_url}/items/{collection}", json=payloads)
    if 200 <= response.status_code < 300:
        return True, response.json().get("data") or []
    logger.error("Failed to create %d items in '%s'. Status: %s", len(payloads), collection, response.status_code)
    return False, {"status_code": response.status_code}


async def delete_item(self, collection: str, item_id: str, admin_required: bool = False):
    """
    Delete a single item from a Directus collection by ID.
    
    Args:
        collection: The name of the collection
        item_id: The ID of the item to delete
        admin_required: Whether admin authentication is required
        
    Returns:
        bool: True if deletion succeeded, False otherwise
    """
    url = f"{self.base_url}/items/{collection}/{item_id}"
    
    try:
        # No explicit credential: _make_api_request uses the shared cached admin
        # token (refreshing it on expiry) or the Rust gateway's own service token.
        # A login here cost ~500 ms of Directus argon2 on every call.
        headers = {}

        response = await self._make_api_request("DELETE", url, headers=headers)
        
        if 200 <= response.status_code < 300:
            logger.info(f"Successfully deleted item {item_id} from '{collection}'")
            return True
        else:
            logger.error(f"Failed to delete item {item_id} from '{collection}'. Status: {response.status_code}, Response: {response.text}")
            return False
            
    except Exception as e:
        logger.error(f"Exception during item deletion from '{collection}': {str(e)}", exc_info=True)
        return False


async def delete_items(self, collection: str, filter_dict: dict, admin_required: bool = False):
    """
    Batch delete items from a Directus collection using a filter.
    
    Directus does not support filter-based DELETE requests directly.
    This method first fetches item IDs matching the filter, then batch deletes them
    using DELETE /items/:collection with an array of IDs in the request body.

    Args:
        collection: The name of the collection
        filter_dict: Filter dictionary (e.g., {"demo_chat_id": {"_eq": "uuid"}})
        admin_required: Whether admin authentication is required

    Returns:
        int: Number of items deleted
    """
    import json

    url = f"{self.base_url}/items/{collection}"

    try:
        # No explicit credential: _make_api_request uses the shared cached admin
        # token (refreshing it on expiry) or the Rust gateway's own service token.
        # A login here cost ~500 ms of Directus argon2 on every sweep.
        headers = {}

        # Step 1: Fetch IDs of items matching the filter
        fetch_params = {
            "filter": json.dumps(filter_dict),
            "fields": "id",
            "limit": -1  # Fetch all matching items
        }

        fetch_response = await self._make_api_request("GET", url, headers=headers, params=fetch_params)

        if not (200 <= fetch_response.status_code < 300):
            logger.error(f"Failed to fetch items for batch delete from '{collection}'. Status: {fetch_response.status_code}, Response: {fetch_response.text}")
            return 0

        items = fetch_response.json().get("data", [])
        if not items:
            logger.info(f"No items found in '{collection}' matching filter {filter_dict}, nothing to delete")
            return 0

        item_ids = [item["id"] for item in items if "id" in item]
        if not item_ids:
            logger.info(f"No valid IDs found in '{collection}' matching filter {filter_dict}")
            return 0

        logger.info(f"Found {len(item_ids)} items in '{collection}' to delete")

        # Step 2: Delete each item individually
        # NOTE: httpx's AsyncClient.delete() does not support request bodies (json/content),
        # so we cannot use Directus batch delete (DELETE with JSON array body).
        # Instead, we delete items one by one using the single-item delete endpoint.
        deleted_count = 0
        for item_id in item_ids:
            delete_url = f"{url}/{item_id}"
            delete_response = await self._make_api_request("DELETE", delete_url, headers=headers)

            if 200 <= delete_response.status_code < 300:
                deleted_count += 1
            else:
                logger.error(f"Failed to delete item {item_id} from '{collection}'. Status: {delete_response.status_code}")

        logger.info(f"Successfully deleted {deleted_count}/{len(item_ids)} items from '{collection}' with filter {filter_dict}")
        return deleted_count

    except Exception as e:
        logger.error(f"Exception during batch deletion from '{collection}': {str(e)}", exc_info=True)
        return 0
