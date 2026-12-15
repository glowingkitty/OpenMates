"""
Shared dependencies for authentication routes.
This file contains functions that provide services to all auth-related endpoints,
including retrieving the currently authenticated user.
"""
from __future__ import annotations

from backend.core.api.app.utils.session_principal_consistency import (
    require_expected_owner_before_refresh, require_expected_principal,
)

import hashlib
import logging
import time
from fastapi import Request, Response, HTTPException, Depends, Cookie
from typing import Any, Dict, Optional, TYPE_CHECKING

from backend.core.api.app.middleware.session_cookie_publication import (
    queue_rotated_session_cookie, set_refresh_cookie as _set_refresh_cookie,
)
from backend.core.api.app.services.cache_config import ACCESS_TOKEN_TTL_SECONDS
from backend.shared.python_utils import read_callers
from backend.core.api.app.utils.session_refresh import refresh_session_token, complete_refresh_rotation, resolve_session_credential
from backend.core.api.app.services.session_security_state import (
    LedgerReads,
    ensure_legacy_session_state,
)
from backend.core.api.app.routes.auth_routes.auth_common import preserve_rotated_session_metadata
from backend.core.api.app.utils.directus_cookies import extract_directus_refresh_token

from backend.core.api.app.models.user import User
from backend.shared.python_utils.image_safety.account_suspension import (
    AccountSuspendedError,
    raise_if_suspended,
)

if TYPE_CHECKING:
    from backend.core.api.app.services.cache import CacheService
    from backend.core.api.app.services.directus import DirectusService

logger = logging.getLogger(__name__)

API_KEY_ALLOWED_METADATA_SUFFIX = "/metadata"
API_KEY_APP_ROUTE_PREFIX = "/v1/apps/"
API_KEY_SCOPED_PRODUCT_PREFIXES = {
    "/v1/user-tasks": ("tasks", "task"),
    "/v1/user-plans": ("plans", "plan"),
    "/v1/projects": ("projects", "project"),
}
ACCOUNT_EXPORT_API_KEY_SCOPE_GROUP = "account"
ACCOUNT_EXPORT_API_KEY_SCOPE = "account:export"
WORKFLOW_EXECUTION_PATH_PARTS = ("/run", "/steps/", "/runs/", "/input")


def _set_auth_state(request: Request | None, auth_info: dict[str, Any]) -> None:
    if request is None:
        return
    require_expected_principal(request, auth_info.get("user_id"))
    request.state.auth_info = auth_info
    request.state.auth_source = auth_info.get("auth_source")
    request.state.api_key_metadata = auth_info.get("api_key_metadata")


async def _set_session_auth_state(
    request: Request | None,
    cache_service: CacheService,
    user_id: str,
    refresh_token: str | None,
) -> None:
    if request is None or not refresh_token:
        return
    token_hash = hashlib.sha256(refresh_token.encode()).hexdigest()
    token_map = await cache_service.get(f"user_tokens:{user_id}") or {}
    metadata = token_map.get(token_hash) if isinstance(token_map, dict) else None
    _set_auth_state(
        request,
        {
            "auth_source": "session",
            "user_id": user_id,
            "device_hash": metadata.get("device_hash") if isinstance(metadata, dict) else None,
            "connection_hash": metadata.get("connection_hash") if isinstance(metadata, dict) else None,
        },
    )


def _workflow_scope_for_request(method: str, path: str) -> str:
    method_upper = method.upper()
    if method_upper == "GET":
        return "workflow:read"
    if method_upper == "POST" and path.rstrip("/") in {"/v1/workflows", "/v1/workflows/file-import"}:
        return "workflow:create"
    if method_upper == "DELETE" and "/runs/" in path:
        return "workflow:write"
    if method_upper == "POST" and "/steps/" in path and path.endswith("/preview"):
        return "workflow:read"
    if any(part in path for part in WORKFLOW_EXECUTION_PATH_PARTS):
        return "workflow:execute"
    return "workflow:write"


def _sdk_product_scope_for_request(method: str, path: str, prefix: str) -> str:
    method_upper = method.upper()
    if method_upper == "GET":
        return "read"
    if method_upper == "POST" and path.rstrip("/") == prefix:
        return "create"
    return "write"


def _has_approved_api_key_device(api_key_info: dict[str, Any]) -> bool:
    return bool(api_key_info.get("device_hash"))


def _enforce_api_key_route_policy(request: Request | None, api_key_info: dict[str, Any]) -> None:
    if request is None:
        return

    path = request.url.path
    for prefix, scope_config in API_KEY_SCOPED_PRODUCT_PREFIXES.items():
        if not (path == prefix or path.startswith(f"{prefix}/")):
            continue
        if not path.endswith(API_KEY_ALLOWED_METADATA_SUFFIX):
            if _has_approved_api_key_device(api_key_info):
                from backend.core.api.app.services.api_key_authorization import ApiKeyAuthorizationService, ApiKeyScopeError

                group, scope_prefix = scope_config
                required_scope = f"{scope_prefix}:{_sdk_product_scope_for_request(request.method, path, prefix)}"
                try:
                    ApiKeyAuthorizationService().require_scope(
                        api_key_info.get("api_key_metadata") or {},
                        group,
                        required_scope,
                    )
                except ApiKeyScopeError as exc:
                    raise HTTPException(
                        status_code=403,
                        detail={"error": "missing_scope", "missing_scope": exc.missing_scope},
                    ) from exc
                return
            raise HTTPException(
                status_code=403,
                detail={"error": "developer_api_access_not_classified"},
            )
        return

    if path == "/v1/workflows" or path.startswith("/v1/workflows/"):
        from backend.core.api.app.services.api_key_authorization import ApiKeyAuthorizationService, ApiKeyScopeError

        required_scope = _workflow_scope_for_request(request.method, path)
        try:
            ApiKeyAuthorizationService().require_scope(
                api_key_info.get("api_key_metadata") or {},
                "workflows",
                required_scope,
            )
        except ApiKeyScopeError as exc:
            raise HTTPException(
                status_code=403,
                detail={"error": "missing_scope", "missing_scope": exc.missing_scope},
            ) from exc
        return

    if path == "/v1/account-imports" or path.startswith("/v1/account-imports/"):
        if not _has_approved_api_key_device(api_key_info):
            raise HTTPException(
                status_code=403,
                detail={"error": "developer_api_access_not_classified"},
            )
        from backend.core.api.app.services.api_key_authorization import ApiKeyAuthorizationService, ApiKeyScopeError

        try:
            ApiKeyAuthorizationService().require_scope(
                api_key_info.get("api_key_metadata") or {},
                "account",
                "account:import",
            )
        except ApiKeyScopeError as exc:
            raise HTTPException(
                status_code=403,
                detail={"error": "missing_scope", "missing_scope": exc.missing_scope},
            ) from exc
        return

    if path == "/v1/account-exports" or path.startswith("/v1/account-exports/"):
        if not _has_approved_api_key_device(api_key_info):
            raise HTTPException(
                status_code=403,
                detail={"error": "developer_api_access_not_classified"},
            )
        from backend.core.api.app.services.api_key_authorization import ApiKeyAuthorizationService, ApiKeyScopeError

        try:
            ApiKeyAuthorizationService().require_scope(
                api_key_info.get("api_key_metadata") or {},
                ACCOUNT_EXPORT_API_KEY_SCOPE_GROUP,
                ACCOUNT_EXPORT_API_KEY_SCOPE,
            )
        except ApiKeyScopeError as exc:
            raise HTTPException(
                status_code=403,
                detail={"error": "missing_scope", "missing_scope": exc.missing_scope},
            ) from exc
        return

    if path.startswith(API_KEY_APP_ROUTE_PREFIX):
        return
    raise HTTPException(
        status_code=403,
        detail={"error": "developer_api_access_not_classified"},
    )

# All functions now accept Request and fetch services from backend.core.api.app.state
# (Keep existing service getters)

def get_directus_service(request: Request):
    """Get the Directus service instance from app state."""
    return request.app.state.directus_service

def get_cache_service(request: Request):
    """Get the Cache service instance from app state."""
    return request.app.state.cache_service

def get_metrics_service(request: Request):
    """Get the Metrics service instance from app state."""
    return request.app.state.metrics_service
    
def get_encryption_service(request: Request):
    """Get the Encryption service instance from app state."""
    return request.app.state.encryption_service

def get_compliance_service(request: Request):
    """Get the Compliance service instance from app state."""
    return request.app.state.compliance_service

def get_email_template_service(request: Request):
    """Get the Email Template service instance from app state."""
    return request.app.state.email_template_service

def get_secrets_manager(request: Request):
    """Get the Secrets Manager instance from app state."""
    return request.app.state.secrets_manager


# --- Moved from settings.py ---
def refuse_suspended_account(user: Optional[Dict[str, Any]]) -> None:
    """Refuse API use of a safety-suspended account with its own localized 403.

    Reads the user record the caller already holds (the cached user, or the
    profile just loaded from Directus on a cache miss), so a cache miss can
    never let a suspended account through.
    """
    try:
        raise_if_suspended(user)
    except AccountSuspendedError as exc:
        raise HTTPException(status_code=403, detail=exc.detail()) from exc

async def get_current_user(
    directus_service: DirectusService = Depends(get_directus_service),
    cache_service: CacheService = Depends(get_cache_service),
    refresh_token: Optional[str] = Cookie(None, alias="auth_refresh_token", include_in_schema=False),  # Hidden from API docs - internal use only
    response: Response = None,
    request: Request = None,
) -> User:
    """
    Retrieves the current authenticated user based on the refresh token cookie.
    Checks cache first, then validates token and fetches profile if needed.
    Caches the user data on successful retrieval.
    Raises HTTPException(401) if not authenticated or token is invalid.
    """
    if not refresh_token:
        raise HTTPException(status_code=401, detail="Not authenticated: Missing token")
    if request is not None:
        # Development only: which routes authenticate how often (route template, no values).
        read_callers.count_route("rest_auth", request.scope)
    original_refresh_token = refresh_token
    # One durable ledger read serves this request's rotation and session checks.
    ledger_reads = LedgerReads()
    refresh_token = await resolve_session_credential(
        cache_service, directus_service, refresh_token,
        allow_risk=bool(request and getattr(request.state, "allow_session_risk", False)),
        reads=ledger_reads,
    )
    
    if request is not None:
        request.state.auth_refresh_token = refresh_token

    cache_ttl: Optional[int] = None

    # Check cache first using the enhanced cache service method
    cached_data = await cache_service.get_user_by_token(refresh_token)

    if cached_data:
        # Validate required fields before creating User object.
        # If any are missing, evict the corrupt cache entry and fall through
        # to the DB lookup below instead of returning a hard 500 error.
        cached_user_id = cached_data.get("user_id")
        cached_username = cached_data.get("username")
        cached_vault_key_id = cached_data.get("vault_key_id")

        if not cached_user_id or not cached_username or not cached_vault_key_id:
            missing = [f for f, v in [("user_id", cached_user_id), ("username", cached_username), ("vault_key_id", cached_vault_key_id)] if not v]
            logger.warning(f"Corrupt cached session data (missing: {missing}) — falling through to DB lookup")
            cached_data = None
        else:
            # Owner assertion precedes every cache, ledger and cookie effect.
            require_expected_principal(request, cached_user_id)
            refuse_suspended_account(cached_data)
            await directus_service.admin.repair_cached_admin_status(cached_user_id, cached_data)
            await ensure_legacy_session_state(
                directus_service, cache_service, refresh_token, cached_user_id,
                reads=ledger_reads,
            )
            if refresh_token != original_refresh_token and response is not None:
                _, grace_cache_ttl = await preserve_rotated_session_metadata(
                    cache_service, user_id=cached_user_id,
                    old_refresh_token=original_refresh_token,
                    new_refresh_token=refresh_token, user_data=cached_data,
                )
                _set_refresh_cookie(response, request, refresh_token, grace_cache_ttl)
            # Ensure all fields expected by the User model are present, providing defaults if necessary
            await _set_session_auth_state(request, cache_service, cached_user_id, refresh_token)
            await queue_rotated_session_cookie(request, cache_service, refresh_token, cached_data)
            return User(
                id=cached_user_id,
                username=cached_username,
                is_admin=cached_data.get("is_admin") or False,
                credits=cached_data.get("credits", 0),
                profile_image_url=cached_data.get("profile_image_url"),
                tfa_app_name=cached_data.get("tfa_app_name"),
                last_opened=cached_data.get("last_opened"),
                vault_key_id=cached_vault_key_id,
                consent_privacy_and_apps_default_settings=cached_data.get("consent_privacy_and_apps_default_settings"),
                consent_mates_default_settings=cached_data.get("consent_mates_default_settings"),
                language=cached_data.get("language", 'en'),
                darkmode=cached_data.get("darkmode") or False,
                gifted_credits_for_signup=cached_data.get("gifted_credits_for_signup"),
                encrypted_email_address=cached_data.get("encrypted_email_address"),
                encrypted_key=cached_data.get("encrypted_key"),
                salt=cached_data.get("salt"),
                user_email_salt=cached_data.get("user_email_salt"),
                lookup_hashes=cached_data.get("lookup_hashes"),
                account_id=cached_data.get("account_id"),
                invoice_counter=cached_data.get("invoice_counter"),
                encrypted_payment_method_id=cached_data.get("encrypted_payment_method_id"),
                stripe_customer_id=cached_data.get("stripe_customer_id"),
                stripe_subscription_id=cached_data.get("stripe_subscription_id"),
                subscription_status=cached_data.get("subscription_status"),
                subscription_credits=cached_data.get("subscription_credits"),
                subscription_currency=cached_data.get("subscription_currency"),
                next_billing_date=cached_data.get("next_billing_date"),
                subscription_billing_day_preference=cached_data.get("subscription_billing_day_preference"),
                auto_topup_low_balance_enabled=cached_data.get("auto_topup_low_balance_enabled") or False,
                auto_topup_low_balance_threshold=cached_data.get("auto_topup_low_balance_threshold"),
                auto_topup_low_balance_amount=cached_data.get("auto_topup_low_balance_amount"),
                auto_topup_low_balance_currency=cached_data.get("auto_topup_low_balance_currency"),
                encrypted_auto_topup_last_triggered=cached_data.get("encrypted_auto_topup_last_triggered")
            )
    
    # If no cache hit, refresh token with Directus and rebuild cache.
    # The cookie contains a refresh token (not an access token), so we must call
    # /auth/refresh first to get a valid access token for /users/me.
    logger.info("No session data in cache for token — attempting refresh with Directus")

    # A mismatched owner assertion must not rotate the refresh token.
    await require_expected_owner_before_refresh(request, directus_service, refresh_token)
    refresh_success, auth_data, refresh_message = await refresh_session_token(cache_service, directus_service, refresh_token)
    if not refresh_success or not auth_data:
        logger.info(f"Token refresh failed: {refresh_message}")
        raise HTTPException(status_code=401, detail="Invalid or expired token")

    # Extract the access token from the refresh response
    response_data = auth_data.get("data", {})
    cookies = auth_data.get("cookies", {})

    access_token = response_data.get("access_token")
    if not access_token:
        for cookie_name in ("directus_access_token", "access_token"):
            if cookie_name in cookies:
                access_token = cookies[cookie_name]
                break

    if not access_token:
        logger.warning("Token refresh succeeded but no access token in response")
        raise HTTPException(status_code=401, detail="Invalid or expired token")

    # Use the access token to get user data from /users/me
    success, token_data = await directus_service.validate_token(access_token)
    if not success or not token_data:
        logger.warning("Failed to validate access token from refresh response")
        raise HTTPException(status_code=401, detail="Invalid or expired token")

    user_id = token_data.get("id")
    if not user_id:
        raise HTTPException(status_code=401, detail="Invalid token data: Missing user ID")
    require_expected_principal(request, user_id)

    # Fetch complete user profile
    success, user_data, profile_message = await directus_service.get_user_profile(user_id)
    if not success or not user_data:
        logger.error(f"Failed to fetch user profile for user {user_id}: {profile_message}")
        raise HTTPException(status_code=500, detail=f"Could not fetch user data: {profile_message}")

    refuse_suspended_account(user_data)
    await directus_service.admin.repair_cached_admin_status(user_id, user_data)

    # Rebuild the cache so subsequent requests don't need another refresh
    if "user_id" not in user_data and "id" in user_data:
        user_data["user_id"] = user_data["id"]
    old_refresh_token = refresh_token
    new_refresh_token = extract_directus_refresh_token(cookies) or refresh_token
    user_data["token_expiry"] = int(time.time()) + ACCESS_TOKEN_TTL_SECONDS
    _, cache_ttl = await preserve_rotated_session_metadata(
        cache_service,
        user_id=user_id,
        old_refresh_token=refresh_token,
        new_refresh_token=new_refresh_token,
        user_data=user_data,
    )
    if response is not None and new_refresh_token != refresh_token:
        _set_refresh_cookie(response, request, new_refresh_token, cache_ttl)

    refresh_token = new_refresh_token
    if request is not None:
        request.state.auth_refresh_token = refresh_token
    logger.info(f"Cache rebuilt for user {user_id[:6]}... via get_current_user fallback")

    # CRITICAL: Validate required fields before creating User object - fail fast if missing
    # These fields are required by the User model and must not be None
    profile_username = user_data.get("username")
    profile_vault_key_id = user_data.get("vault_key_id")
    
    if not profile_username:
        logger.error(f"CRITICAL: username is missing from user profile for user {user_id}")
        logger.error(f"Profile data keys: {list(user_data.keys())}")
        raise HTTPException(status_code=500, detail="User data incomplete: missing username. This indicates a data integrity issue.")
    
    if not profile_vault_key_id:
        logger.error(f"CRITICAL: vault_key_id is missing from user profile for user {user_id}")
        logger.error(f"Profile data keys: {list(user_data.keys())}")
        raise HTTPException(status_code=500, detail="User data incomplete: missing encryption key. This indicates a data integrity issue.")

    # Create User object from profile data
    # The get_user_profile function now returns decrypted fields directly
    user = User(
        id=user_id,
        username=profile_username,
        # Handle None values for boolean fields - default to False if None
        is_admin=user_data.get("is_admin") or False,
        credits=user_data.get("credits", 0),
        profile_image_url=user_data.get("profile_image_url"),
        last_opened=user_data.get("last_opened"),
        vault_key_id=profile_vault_key_id,
        tfa_app_name=user_data.get("tfa_app_name"),
        consent_privacy_and_apps_default_settings=user_data.get("consent_privacy_and_apps_default_settings"),
        consent_mates_default_settings=user_data.get("consent_mates_default_settings"),
        language=user_data.get("language", 'en'),
        darkmode=user_data.get("darkmode") or False,
        gifted_credits_for_signup=user_data.get("gifted_credits_for_signup"), # Include new field
        encrypted_email_address=user_data.get("encrypted_email_address"),
        invoice_counter=user_data.get("invoice_counter", 0),
        encrypted_key=user_data.get("encrypted_key"),
        salt=user_data.get("salt"),
        user_email_salt=user_data.get("user_email_salt"),
        lookup_hashes=user_data.get("lookup_hashes"),
        account_id=user_data.get("account_id"),
        # Monthly subscription fields
        encrypted_payment_method_id=user_data.get("encrypted_payment_method_id"),
        stripe_customer_id=user_data.get("stripe_customer_id"),
        stripe_subscription_id=user_data.get("stripe_subscription_id"),
        subscription_status=user_data.get("subscription_status"),
        subscription_credits=user_data.get("subscription_credits"),
        subscription_currency=user_data.get("subscription_currency"),
        next_billing_date=user_data.get("next_billing_date"),
        subscription_billing_day_preference=user_data.get("subscription_billing_day_preference"),
        # Low balance auto top-up fields
        # Handle None values explicitly - if field is None in DB, default to False
        auto_topup_low_balance_enabled=user_data.get("auto_topup_low_balance_enabled") or False,
        auto_topup_low_balance_threshold=user_data.get("auto_topup_low_balance_threshold"),
        auto_topup_low_balance_amount=user_data.get("auto_topup_low_balance_amount"),
        auto_topup_low_balance_currency=user_data.get("auto_topup_low_balance_currency"),
        encrypted_auto_topup_last_triggered=user_data.get("encrypted_auto_topup_last_triggered")
    )
    
    # Cache the user data for future requests using the enhanced cache service method
    # Prepare standardized user data for cache (match structure used elsewhere)
    user_data_for_cache = {
        "user_id": user.id,
        "username": user.username,
        "is_admin": user.is_admin,
        "credits": user.credits,
        "profile_image_url": user.profile_image_url,
        "tfa_app_name": user.tfa_app_name,
        "last_opened": user.last_opened,
        "vault_key_id": user.vault_key_id,
        "consent_privacy_and_apps_default_settings": user.consent_privacy_and_apps_default_settings,
        "consent_mates_default_settings": user.consent_mates_default_settings,
        # Determine tfa_enabled based on whether encrypted_tfa_secret exists in the raw user_data fetched by get_user_profile
        # This requires get_user_profile to potentially return the raw data or tfa_enabled status
        # Assuming get_user_profile adds 'tfa_enabled' based on its logic:
        "tfa_enabled": user_data.get("tfa_enabled", False),
        "language": user.language,
        "darkmode": user.darkmode,
        "gifted_credits_for_signup": user.gifted_credits_for_signup, # Include new field
        "encrypted_email_address": user.encrypted_email_address,
        "invoice_counter": user.invoice_counter,
        "encrypted_key": user_data.get("encrypted_key"),
        "salt": user_data.get("salt"),
        "user_email_salt": user_data.get("user_email_salt"),
        "lookup_hashes": user_data.get("lookup_hashes"),
        "account_id": user_data.get("account_id"),
        # Monthly subscription fields
        "encrypted_payment_method_id": user.encrypted_payment_method_id,
        "stripe_customer_id": user.stripe_customer_id,
        "stripe_subscription_id": user.stripe_subscription_id,
        "subscription_status": user.subscription_status,
        "subscription_credits": user.subscription_credits,
        "subscription_currency": user.subscription_currency,
        "next_billing_date": user.next_billing_date,
        "subscription_billing_day_preference": user.subscription_billing_day_preference,
        # Low balance auto top-up fields
        "auto_topup_low_balance_enabled": user.auto_topup_low_balance_enabled,
        "auto_topup_low_balance_threshold": user.auto_topup_low_balance_threshold,
        "auto_topup_low_balance_amount": user.auto_topup_low_balance_amount,
        "auto_topup_low_balance_currency": user.auto_topup_low_balance_currency,
        "encrypted_auto_topup_last_triggered": user.encrypted_auto_topup_last_triggered
    }
    if user_data.get("stay_logged_in") is not None:
        user_data_for_cache["stay_logged_in"] = bool(user_data.get("stay_logged_in"))
    if user_data.get("token_expiry") is not None:
        user_data_for_cache["token_expiry"] = user_data.get("token_expiry")
    # Remove gifted_credits_for_signup if it's None before caching
    if not user_data_for_cache.get("gifted_credits_for_signup"):
        user_data_for_cache.pop("gifted_credits_for_signup", None)

    await cache_service.set_user(user_data_for_cache, refresh_token=refresh_token, ttl=cache_ttl)
    await complete_refresh_rotation(
        cache_service, old_refresh_token=old_refresh_token,
        new_refresh_token=refresh_token, user_id=user.id,
    )
    await ensure_legacy_session_state(directus_service, cache_service, refresh_token, user.id)
    await _set_session_auth_state(request, cache_service, user.id, refresh_token)
    await queue_rotated_session_cookie(request, cache_service, refresh_token, user_data, ttl=cache_ttl)

    return user


async def get_current_user_optional(
    directus_service: DirectusService = Depends(get_directus_service),
    cache_service: CacheService = Depends(get_cache_service),
    refresh_token: Optional[str] = Cookie(None, alias="auth_refresh_token", include_in_schema=False),
    response: Response = None,
    request: Request = None,
) -> Optional[User]:
    """
    Optional variant of get_current_user.
    Returns None when no valid session is present instead of raising 401.
    """
    try:
        return await get_current_user(directus_service, cache_service, refresh_token, response, request)
    except HTTPException as e:
        if e.status_code == 401:
            return None
        raise


async def get_current_user_or_api_key(
    request: Request,
    response: Response,
    directus_service: DirectusService = Depends(get_directus_service),
    cache_service: CacheService = Depends(get_cache_service),
    refresh_token: Optional[str] = Cookie(None, alias="auth_refresh_token", include_in_schema=False)  # Hidden from API docs - internal use only
) -> User:
    """
    Unified authentication dependency that supports both session and API key authentication.
    
    Tries session authentication first (via cookie), then falls back to API key authentication
    (via Authorization header) if session auth fails or is not available.
    
    Returns:
        User object if authenticated via either method
        
    Raises:
        HTTPException(401): If neither authentication method succeeds
    """
    # Try session authentication first
    if refresh_token:
        try:
            user = await get_current_user(
                directus_service=directus_service,
                cache_service=cache_service,
                refresh_token=refresh_token,
                response=response,
                request=request,
            )
            _set_auth_state(request, {"auth_source": "session", "user_id": user.id})
            return user
        except HTTPException as error:
            if error.status_code != 401:
                raise
            # Invalid session may fall back to an explicitly supplied API key.
            pass
    
    # Try API key authentication
    auth_header = request.headers.get("Authorization")
    if auth_header and auth_header.startswith("Bearer "):
        try:
            from backend.core.api.app.utils.api_key_auth import (
                ApiKeyNotFoundError,
                DeviceNotApprovedError,
                get_api_key_auth_service,
            )
            api_key_auth_service = get_api_key_auth_service(request)
            api_key = auth_header[7:]  # Remove "Bearer " prefix
            
            user_info = await api_key_auth_service.authenticate_api_key(api_key, request=request)
            user_info = {**user_info, "auth_source": "api_key"}
            _enforce_api_key_route_policy(request, user_info)
            _set_auth_state(request, user_info)
            user_id = user_info.get("user_id")
            
            if user_id:
                # Fetch user profile to create User object
                success, user_data, profile_message = await directus_service.get_user_profile(user_id)
                if success and user_data:
                    # Create User object from profile data (same as get_current_user)
                    profile_username = user_data.get("username")
                    profile_vault_key_id = user_data.get("vault_key_id")
                    
                    if not profile_username or not profile_vault_key_id:
                        raise HTTPException(status_code=500, detail="User data incomplete")

                    await directus_service.admin.repair_cached_admin_status(user_id, user_data)

                    return User(
                        id=user_id,
                        username=profile_username,
                        is_admin=user_data.get("is_admin") or False,
                        credits=user_data.get("credits", 0),
                        profile_image_url=user_data.get("profile_image_url"),
                        last_opened=user_data.get("last_opened"),
                        vault_key_id=profile_vault_key_id,
                        tfa_app_name=user_data.get("tfa_app_name"),
                        consent_privacy_and_apps_default_settings=user_data.get("consent_privacy_and_apps_default_settings"),
                        consent_mates_default_settings=user_data.get("consent_mates_default_settings"),
                        language=user_data.get("language", 'en'),
                        darkmode=user_data.get("darkmode") or False,
                        gifted_credits_for_signup=user_data.get("gifted_credits_for_signup"),
                        encrypted_email_address=user_data.get("encrypted_email_address"),
                        invoice_counter=user_data.get("invoice_counter", 0),
                        encrypted_key=user_data.get("encrypted_key"),
                        salt=user_data.get("salt"),
                        user_email_salt=user_data.get("user_email_salt"),
                        lookup_hashes=user_data.get("lookup_hashes"),
                        account_id=user_data.get("account_id"),
                        encrypted_payment_method_id=user_data.get("encrypted_payment_method_id"),
                        stripe_customer_id=user_data.get("stripe_customer_id"),
                        stripe_subscription_id=user_data.get("stripe_subscription_id"),
                        subscription_status=user_data.get("subscription_status"),
                        subscription_credits=user_data.get("subscription_credits"),
                        subscription_currency=user_data.get("subscription_currency"),
                        next_billing_date=user_data.get("next_billing_date"),
                        auto_topup_low_balance_enabled=user_data.get("auto_topup_low_balance_enabled") or False,
                        auto_topup_low_balance_threshold=user_data.get("auto_topup_low_balance_threshold"),
                        auto_topup_low_balance_amount=user_data.get("auto_topup_low_balance_amount"),
                        auto_topup_low_balance_currency=user_data.get("auto_topup_low_balance_currency"),
                        encrypted_auto_topup_last_triggered=user_data.get("encrypted_auto_topup_last_triggered")
                    )
        except DeviceNotApprovedError as e:
            raise HTTPException(status_code=403, detail=str(e))
        except ApiKeyNotFoundError:
            pass
        except HTTPException:
            raise
        except Exception as e:
            logger.debug(f"API key authentication error: {e}")
            # Continue to raise 401 below
    
    # Neither authentication method succeeded
    raise HTTPException(status_code=401, detail="Not authenticated: Missing or invalid token/API key")
