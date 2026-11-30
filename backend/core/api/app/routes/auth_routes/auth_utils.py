from fastapi import Request, Response, HTTPException, status
import logging
import regex
import hashlib
import os
import uuid
from datetime import datetime, timezone
from typing import Any, Tuple, Optional
from urllib.parse import urlparse

logger = logging.getLogger(__name__)

ACCOUNT_CONTACT_EMAIL_COLLECTION = "account_contact_emails"
ACCOUNT_LIFECYCLE_EMAIL_PURPOSE = "account_lifecycle"
ACCOUNT_CONTACT_EMAIL_UUID_NAMESPACE = uuid.UUID("7f330c19-7aa0-5403-89ca-d97578fb8110")
GIFT_CARD_CODE_REGEX = regex.compile(
    r"^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$",
    regex.IGNORECASE,
)


def _account_contact_email_id(user_id: str) -> str:
    return str(uuid.uuid5(ACCOUNT_CONTACT_EMAIL_UUID_NAMESPACE, user_id))


def _normalize_directus_datetime(value: Any) -> Any:
    if isinstance(value, (int, float)):
        return datetime.fromtimestamp(value, timezone.utc).isoformat()
    if isinstance(value, str) and value.isdigit():
        return datetime.fromtimestamp(int(value), timezone.utc).isoformat()
    return value


async def has_pending_signup_gift_card(
    directus_service: Any,
    pending_gift_card_code: Optional[str],
) -> bool:
    """Return true only when signup provided a currently redeemable gift-card code."""
    code = (pending_gift_card_code or "").strip().upper()
    if not code or not GIFT_CARD_CODE_REGEX.match(code):
        return False

    try:
        return bool(await directus_service.get_gift_card_by_code(code))
    except Exception as exc:
        logger.error("Failed to validate pending signup gift card %s: %s", code, exc, exc_info=True)
        return True


async def store_account_lifecycle_contact_email(
    directus_service: Any,
    encryption_service: Any,
    *,
    user_id: str,
    hashed_email: str,
    email: str,
    verified_at: Any,
) -> bool:
    """Store the verified account email under a server-side Vault key for lifecycle notices."""
    if not user_id or not hashed_email or not email or not verified_at:
        logger.warning("Skipping account lifecycle contact email storage due to missing input")
        return False

    contact_id = _account_contact_email_id(user_id)
    encrypted_email = await encryption_service.encrypt_account_contact_email(email)
    now = datetime.now(timezone.utc).isoformat()
    verified_at_value = _normalize_directus_datetime(verified_at)
    payload = {
        "id": contact_id,
        "user_id": user_id,
        "hashed_email": hashed_email,
        "encrypted_email_address": encrypted_email,
        "purpose": ACCOUNT_LIFECYCLE_EMAIL_PURPOSE,
        "source": "signup",
        "verified_at": verified_at_value,
        "metadata": {
            "signup_version": 1,
            "stored_at": now,
        },
    }

    try:
        existing_rows = await directus_service.get_items(
            ACCOUNT_CONTACT_EMAIL_COLLECTION,
            {
                "filter": {"id": {"_eq": contact_id}},
                "fields": "id,user_id",
                "limit": 1,
            },
            admin_required=True,
        )
    except Exception as exc:
        logger.warning(
            "Could not preflight account lifecycle contact email for user %s: %s",
            user_id[:8],
            exc,
        )
        existing_rows = []

    if existing_rows:
        updated = await directus_service.update_item(
            ACCOUNT_CONTACT_EMAIL_COLLECTION,
            contact_id,
            payload,
            admin_required=True,
        )
        if updated:
            logger.info("Updated account lifecycle contact email for user %s", user_id[:8])
            return await _provision_verified_notification_email(
                directus_service, encryption_service, user_id=user_id, email=email,
            )
        logger.error("Failed to update account lifecycle contact email for user %s", user_id[:8])
        return False

    # A parallel store for the same signup can win the insert; the unique
    # hashed_email conflict is expected and resolved by the update below.
    success, result = await directus_service.create_item(
        ACCOUNT_CONTACT_EMAIL_COLLECTION,
        payload,
        admin_required=True,
        expected_unique_conflict_field="hashed_email",
    )
    if success:
        logger.info("Stored account lifecycle contact email for user %s", user_id[:8])
        return await _provision_verified_notification_email(
            directus_service, encryption_service, user_id=user_id, email=email,
        )

    if isinstance(result, dict) and result.get("status_code") == 400 and "unique" in result.get("text", "").lower():
        updated = await directus_service.update_item(
            ACCOUNT_CONTACT_EMAIL_COLLECTION,
            contact_id,
            payload,
            admin_required=True,
        )
        if updated:
            logger.info("Account lifecycle contact email already existed and was updated for user %s", user_id[:8])
            return await _provision_verified_notification_email(
                directus_service, encryption_service, user_id=user_id, email=email,
            )

    logger.error("Failed to store account lifecycle contact email for user %s: %s", user_id[:8], result)
    return False


async def _provision_verified_notification_email(
    directus_service: Any, encryption_service: Any, *, user_id: str, email: str,
) -> bool:
    """Supply legacy mail workers with the just-verified account address."""
    user = await directus_service.get_user_fields_direct(user_id, ["vault_key_id"])
    key_id = user.get("vault_key_id") if isinstance(user, dict) else None
    if not key_id:
        logger.warning("Cannot provision notification email without account key for user %s", user_id[:8])
        return False
    encrypted, _version = await encryption_service.encrypt_with_user_key(email, key_id)
    if not encrypted:
        return False
    return bool(await directus_service.update_user(user_id, {"encrypted_notification_email": encrypted}))

async def verify_allowed_origin(request: Request):
    """
    Security dependency to verify the request originates from an allowed origin.
    This prevents direct API access to auth endpoints that should only be used by the frontend.
    """
    origin = request.headers.get("origin")
    allowed_origins = request.app.state.allowed_origins
    
    if not origin or origin not in allowed_origins:
        _raise_disallowed_origin(request, origin, allowed_origins)
    
    return True


async def verify_auth_client(request: Request):
    """
    Verify auth client access for login endpoints used by browsers and native iOS.

    Browser requests keep the strict Origin allowlist behavior. Missing-Origin
    requests are accepted only when they identify as the native iOS app; these
    headers classify the client and are not treated as authentication.
    """
    origin = request.headers.get("origin")
    allowed_origins = request.app.state.allowed_origins

    if origin:
        if origin not in allowed_origins:
            _raise_disallowed_origin(request, origin, allowed_origins)
        return True

    if _is_native_ios_client(request):
        return True

    _raise_disallowed_origin(request, origin, allowed_origins)


def _is_native_ios_client(request: Request) -> bool:
    user_agent = request.headers.get("user-agent", "")
    client = request.headers.get("x-openmates-client", "")
    bundle_id = request.headers.get("x-openmates-bundle-id", "")
    expected_bundle_id = os.getenv("OPENMATES_IOS_BUNDLE_ID", "").strip()

    if not user_agent.startswith("OpenMates-Apple/"):
        return False
    if client != "ios":
        return False
    if expected_bundle_id and bundle_id != expected_bundle_id:
        return False

    return True


def _raise_disallowed_origin(request: Request, origin: Optional[str], allowed_origins) -> None:
    # Log detailed error information for debugging
    logger.error(
        f"🚨 CORS BLOCKED: Unauthorized origin access\n"
        f"   Endpoint: {request.url.path}\n"
        f"   Origin: {origin or '(MISSING)'}\n"
        f"   Allowed Origins: {', '.join(allowed_origins) if allowed_origins else '(NONE CONFIGURED)'}\n"
        f"   Method: {request.method}\n"
        f"   ⚠️  This usually means FRONTEND_URLS/PRODUCTION_URL is missing the origin URL"
    )
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail=(
            f"Access denied: Origin '{origin or '(missing)'}' is not in the allowed origins list. "
            f"Please check that FRONTEND_URLS (dev) or PRODUCTION_URL (prod) includes this origin."
        )
    )

def get_cookie_domain(request: Request) -> Optional[str]:
    """
    Intelligently determine the cookie domain for cross-subdomain authentication.
    
    This function enables secure cookie sharing between frontend and backend subdomains
    while maintaining compatibility with local development environments.
    
    Logic:
    1. Check for manual override via COOKIE_DOMAIN environment variable
    2. Extract parent domain from Origin header if present
    3. Fall back to extracting from allowed origins in app config
    4. Skip domain parameter for localhost/127.0.0.1 (development mode)
    5. Return parent domain with leading dot for production subdomains
    
    Examples:
    - localhost:5173 → None (same-origin cookies work fine)
    - openmates.org → ".openmates.org" (enables cross-subdomain sharing)
    - app.dev.openmates.org → ".openmates.org" (handles nested subdomains)
    
    Returns:
        Optional[str]: Cookie domain string (e.g., ".openmates.org") or None for localhost
    """
    # 1. Check for manual override (useful for special deployment scenarios)
    manual_domain = os.getenv("COOKIE_DOMAIN")
    if manual_domain:
        logger.info(f"Using manually configured COOKIE_DOMAIN: {manual_domain}")
        return manual_domain
    
    # 2. Try to extract domain from Origin header (most reliable for current request)
    origin = request.headers.get("origin")
    if origin:
        parsed_origin = urlparse(origin)
        hostname = parsed_origin.hostname
        
        if hostname:
            # Skip domain parameter for localhost and IP addresses
            if hostname in ["localhost", "127.0.0.1"] or hostname.startswith("192.168."):
                logger.debug(f"Detected localhost/local IP ({hostname}), skipping cookie domain")
                return None
            
            # Extract parent domain for production subdomains
            # e.g., "openmates.org" → "openmates.org"
            # e.g., "app.dev.openmates.org" → "openmates.org"
            parts = hostname.split(".")
            if len(parts) >= 2:
                # Get the last two parts (domain.tld)
                parent_domain = ".".join(parts[-2:])
                cookie_domain = f".{parent_domain}"
                logger.debug(f"Extracted cookie domain from Origin: {cookie_domain} (origin: {origin})")
                return cookie_domain
    
    # 3. Fallback: Extract from allowed_origins in app config
    if hasattr(request.app.state, "allowed_origins"):
        allowed_origins = request.app.state.allowed_origins
        for allowed_origin in allowed_origins:
            parsed = urlparse(allowed_origin)
            hostname = parsed.hostname
            
            if hostname and hostname not in ["localhost", "127.0.0.1"]:
                parts = hostname.split(".")
                if len(parts) >= 2:
                    parent_domain = ".".join(parts[-2:])
                    cookie_domain = f".{parent_domain}"
                    logger.debug(f"Extracted cookie domain from allowed_origins: {cookie_domain}")
                    return cookie_domain
    
    # 4. No domain detected - will use default same-origin behavior
    logger.debug("No specific cookie domain detected, using default same-origin cookies")
    return None


def clear_auth_cookie(response: Response, request: Request, name: str) -> None:
    """Expire an auth cookie both host-only and on the shared login domain.

    Login sets the cookies with ``Domain=.<site>`` (``get_cookie_domain``); a
    deletion without that domain leaves the login cookie in the browser, and a
    signed-out guest call then carries it and is refused (30 Nov).
    """
    response.delete_cookie(key=name, httponly=True, secure=True, samesite="lax", path="/")
    domain = get_cookie_domain(request)
    if domain:
        response.delete_cookie(key=name, httponly=True, secure=True, samesite="lax", path="/", domain=domain)


def validate_username(username: str) -> Tuple[bool, str]:
    """Validate username according to our requirements with international character support"""
    if not username:
        return False, "Username is required"
    
    if len(username) < 3:
        return False, "Username must be at least 3 characters"
    
    if len(username) > 20:
        return False, "Username cannot be longer than 20 characters"
    
    # Check for at least one letter (including international letters)
    if not regex.search(r'\p{L}', username):
        return False, "Username must contain at least one letter"
    
    # Allow letters (including international), numbers, dots, and underscores
    if not regex.fullmatch(r'[\p{L}\p{M}0-9._]+', username):
        return False, "Username can only contain letters, numbers, dots, and underscores"
    
    return True, ""

def validate_password(password: str) -> Tuple[bool, str]:
    """Validate password according to our requirements with international character support"""
    if not password:
        return False, "Password is required"
    
    if len(password) < 8:
        return False, "Password must be at least 8 characters"
    
    if len(password) > 60:
        return False, "Password cannot be longer than 60 characters"
    
    # Check for at least one letter (including international letters)
    if not regex.search(r'\p{L}', password):
        return False, "Password must contain at least one letter"
    
    # Check for at least one number
    if not regex.search(r'[0-9]', password):
        return False, "Password must contain at least one number"
    
    # Check for at least one special character (anything not a letter or number)
    if not regex.search(r'[^\p{L}\p{N}]', password):
        return False, "Password must contain at least one special character"
    
    return True, ""

def get_token_hash(token: str) -> str:
    """Create a SHA-256 hash of a token for secure storage"""
    return hashlib.sha256(token.encode()).hexdigest()
