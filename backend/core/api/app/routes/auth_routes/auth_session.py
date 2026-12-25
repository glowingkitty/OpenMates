from backend.core.api.app.utils.session_principal_consistency import OWNER_CONSISTENCY_CAPABILITIES
import asyncio
from fastapi import HTTPException, APIRouter, Depends, Request, Response, Cookie
import logging
import time
import hashlib
from typing import Optional # Added Dict, Any
from backend.core.api.app.schemas.auth import PersonalMemoriesSnapshot, PersonalMemoryRow, SessionResponse
from backend.core.api.app.services.directus import DirectusService
from backend.core.api.app.services.cache import CacheService
# Import new fingerprinting and risk assessment functions
# generate_device_fingerprint, DeviceFingerprint, should_require_2fa are already imported correctly
from backend.core.api.app.utils.device_fingerprint import (
    generate_device_fingerprint_hash, generate_legacy_device_fingerprint_hash,
    _extract_client_ip, truncate_ip, derive_device_name
)
from backend.core.api.app.routes.auth_routes.auth_dependencies import get_directus_service, get_cache_service
from backend.core.api.app.routes.auth_routes.auth_common import (
    get_session_security_country,
    preserve_rotated_session_metadata,
    read_ai_preferences_for_auth,
    session_country_changed,
    set_session_security_country,
    verify_authenticated_user,
)
from backend.core.api.app.routes.auth_routes.auth_utils import get_cookie_domain
from backend.core.api.app.utils.directus_cookies import extract_directus_refresh_token, normalize_directus_cookie
from backend.core.api.app.schemas.user import UserResponse
from backend.core.api.app.services.notification_email_preferences import saved_quiet_hours_preferences
from backend.core.api.app.services.cache_config import ACCESS_TOKEN_TTL_SECONDS, TOKEN_REFRESH_THRESHOLD_SECONDS
from backend.core.api.app.utils.session_refresh import refresh_session_token, complete_refresh_rotation
from backend.core.api.app.services.compliance import ComplianceService
from backend.core.api.app.services.free_testing_credits_service import FreeTestingCreditsService
from backend.core.api.app.utils.invite_code import get_signup_requirements
from backend.core.api.app.utils.ws_token import create_ws_token
from backend.core.api.app.services.session_security_state import (
    get_session_state_cached,
    set_session_risk_pending,
)
from backend.core.api.app.services.password_v2 import has_password_v2_record
from backend.core.api.app.services.personal_privacy_snapshot import read_personal_privacy_snapshot

router = APIRouter()
logger = logging.getLogger(__name__)


def session_resume_path(last_opened: Optional[str]) -> Optional[str]:
    """Where a signed-in client resumes after a page load.

    The signup wizard ends when the account is created, but new accounts keep a
    `/signup/...` resume path until a chat is opened. Login already treats that
    path as stale; the session check must too, or a reload right after signup
    reopens the finished wizard with nothing left to load.
    """
    if isinstance(last_opened, str) and last_opened.startswith(("/signup/", "#signup/")):
        return "/chat/new"
    return last_opened


def _has_password_wrapper(encryption_keys: list[dict]) -> bool:
    return any(
        method == "password" or (
            isinstance(method, str) and method.startswith("password_v2_")
        )
        for item in encryption_keys
        if isinstance(item, dict)
        for method in [item.get("login_method")]
    )


async def _has_free_testing_credits_grant(
    user_id: str,
    directus_service: DirectusService,
    cache_service: CacheService,
) -> bool:
    try:
        service = FreeTestingCreditsService(
            directus_service=directus_service,
            cache_service=cache_service,
            encryption_service=None,
        )
        return await service.has_grant_for_user(user_id)
    except Exception as exc:
        logger.error("Failed to load Free testing grant marker for user %s: %s", user_id[:8], exc, exc_info=True)
        return False


_PERSONAL_MEMORY_FIELDS = (
    "id", "app_id", "item_type", "item_key", "encrypted_item_json",
    "item_version", "created_at", "updated_at",
)


async def _read_fresh_personal_settings(directus_service: DirectusService, user_id: str) -> dict:
    """Read raw Directus fields so absent ciphertext cannot become known-null."""
    url = (
        f"{directus_service.base_url}/users/{user_id}"
        f"?fields=id,encrypted_settings&_ts={time.time_ns()}"
    )
    response = await directus_service._make_api_request(
        "GET", url, headers={"Cache-Control": "no-store"},
    )
    if response.status_code != 200:
        raise ValueError("Personal settings source unavailable")
    payload = response.json()
    profile = payload.get("data") if isinstance(payload, dict) else None
    if (not isinstance(profile, dict) or profile.get("id") != user_id
        or "encrypted_settings" not in profile):
        raise ValueError("Personal settings source incomplete")
    return profile


async def _load_fresh_personal_memories(directus_service: DirectusService, user_id: str, *, durable_snapshot: bool = True) -> PersonalMemoriesSnapshot:
    """Read the current owner's encrypted Personal snapshot after session admission."""
    try:
        consistent = await read_personal_privacy_snapshot(directus_service, user_id) if durable_snapshot else None
        if consistent is not None:
            return PersonalMemoriesSnapshot.model_validate(consistent["personal_memories"])
    except Exception as error:
        # A failed or malformed durable snapshot must never trigger the legacy
        # full read or admit partial data.
        logger.warning("Personal memory snapshot read unavailable (error_type=%s)", type(error).__name__)
        raise HTTPException(status_code=503, detail="Personal memory snapshot temporarily unavailable") from None
    hashed_user_id = hashlib.sha256(user_id.encode()).hexdigest()
    profile_result, rows_result = await asyncio.gather(
        _read_fresh_personal_settings(directus_service, user_id),
        directus_service.get_items(
            "user_app_settings_and_memories",
            params={
                "filter": {
                    "hashed_user_id": {"_eq": hashed_user_id},
                    "hashed_team_id": {"_null": True},
                },
                # Scope columns are fetched only for fail-closed validation;
                # neither owner hashes nor Team metadata enter the response.
                "fields": ",".join((*_PERSONAL_MEMORY_FIELDS, "hashed_user_id", "hashed_team_id")),
                "limit": -1,
                "sort": "-updated_at",
            },
            no_cache=True,
            raise_on_error=True,
        ),
        return_exceptions=True,
    )

    if isinstance(profile_result, BaseException) or isinstance(rows_result, BaseException):
        logger.warning("Personal memory snapshot read unavailable")
        raise HTTPException(status_code=503, detail="Personal memory snapshot temporarily unavailable")
    if not isinstance(profile_result, dict) or profile_result.get("id") != user_id:
        raise HTTPException(status_code=503, detail="Personal memory snapshot temporarily unavailable")
    encrypted_settings = profile_result.get("encrypted_settings")
    if encrypted_settings is not None and not isinstance(encrypted_settings, str):
        raise HTTPException(status_code=503, detail="Personal memory snapshot temporarily unavailable")
    if not isinstance(rows_result, list):
        raise HTTPException(status_code=503, detail="Personal memory snapshot temporarily unavailable")

    try:
        memories = []
        for row in rows_result:
            if (not isinstance(row, dict)
                or row.get("hashed_user_id") != hashed_user_id
                or row.get("hashed_team_id") is not None):
                raise ValueError("Personal memory scope mismatch")
            memories.append(PersonalMemoryRow.model_validate({field: row.get(field) for field in _PERSONAL_MEMORY_FIELDS}))
        return PersonalMemoriesSnapshot(encrypted_settings=encrypted_settings, memories=memories)
    except Exception:
        logger.warning("Personal memory snapshot invalid")
        raise HTTPException(status_code=503, detail="Personal memory snapshot temporarily unavailable") from None

# First-party cookie/device session surface. The optional Personal Memory batch
# uses this route's existing rate limit, fresh session/risk/rotation admission and
# exact authenticated owner; it grants no developer API-key or Team access and
# invokes no paid work. Batch values remain client ciphertext.
@router.post("/session", response_model=SessionResponse)
async def get_session(
    request: Request,
    response: Response,
    directus_service: DirectusService = Depends(get_directus_service),
    cache_service: CacheService = Depends(get_cache_service),
    refresh_token: Optional[str] = Cookie(None, alias="auth_refresh_token", include_in_schema=False)  # Hidden from API docs - internal use only
):
    """
    Validate session using cache and perform risk assessment based on device fingerprint,
    including optional client-side signals.
    Triggers 2FA re-auth if risk score is high.

    First-party cookie session surface: durable authority is bound to the
    authenticated user. Pending verification permits challenge discovery only,
    without granting WebSocket access or changing sibling session authority.
    """
    try:
        request_started = time.perf_counter()
        logger.info("Processing POST /session")

        try:
            require_invite_code, _, _ = await get_signup_requirements(directus_service, cache_service)
        except Exception as e:
            logger.error(f"Error checking signup requirements: {e}")
            require_invite_code = True


        # Step 1: Verify basic authentication (token validity) without device check
        # Save the original cookie token so we can detect if the fallback rotated it
        original_cookie_token = refresh_token
        is_auth, user_data, refresh_token, auth_status = await verify_authenticated_user(
            request, cache_service, directus_service, require_known_device=False # Device check replaced by risk assessment
        )

        # Handle authentication failures (invalid/expired token, etc.)
        if not is_auth or not user_data:
            logger.info(f"Session validation failed (basic auth): {auth_status or 'Unknown reason'}")
            # Log session expiry/failure as compliance event
            ComplianceService.log_auth_event_safe(
                event_type="session_expired",
                user_id=None,
                device_fingerprint="unknown",
                location="",
                status="failed",
                details={"reason": auth_status or "unknown"}
            )
            return SessionResponse(
                success=False, 
                message="Not logged in", 
                token_refresh_needed=False,
                require_invite_code=require_invite_code  # Include the invite code requirement
            )
        
        # Step 1b: If the fallback in verify_authenticated_user rotated the token,
        # the browser still has the old cookie. We must set the new cookie immediately
        # so subsequent requests use the valid token.
        fallback_rotated_token = (refresh_token != original_cookie_token) and refresh_token is not None
        if fallback_rotated_token:
            logger.info("Fallback rotated token for user — setting new cookie")
            stay_logged_in_for_cookie = user_data.get("stay_logged_in", False)
            cookie_max_age_fallback = 2592000 if stay_logged_in_for_cookie else cache_service.SESSION_TTL
            cookie_domain = get_cookie_domain(request)
            cookie_params = {
                "key": "auth_refresh_token",
                "value": refresh_token,
                "httponly": True,
                "secure": True,
                "samesite": "lax",
                "max_age": cookie_max_age_fallback,
                "path": "/"
            }
            if cookie_domain:
                cookie_params["domain"] = cookie_domain
            response.set_cookie(**cookie_params)

        # --- Authentication successful, proceed with risk assessment ---
        user_id = user_data.get("user_id")
        if not user_id:
             logger.error("User ID missing from cached data after successful basic auth.")
             return SessionResponse(
                success=False, 
                message="Internal server error", 
                token_refresh_needed=False,
                require_invite_code=require_invite_code  # Include the invite code requirement
             )

        # Step 2: Generate current fingerprint hash and detailed geo data
        
        # Extract session_id from the request body
        try:
            body = await request.json()
            session_id = body.get("session_id")
            include_personal_memories = body.get("include_personal_memories") is True
        except Exception:
            session_id = None # Fallback if body is not JSON or session_id is missing
            include_personal_memories = False
            
        if not session_id:
             # A client request without session_id (old or stale client): a request
             # problem, not a server fault, so it is a warning rather than an error.
             logger.warning("session_id missing from /session request body. Cannot generate device hash.")
             return SessionResponse(
                success=False, 
                message="Internal server error - session_id is missing", 
                token_refresh_needed=False,
                require_invite_code=require_invite_code
             )

        device_hash, connection_hash, os_name, country_code, city, region, latitude, longitude = generate_device_fingerprint_hash(request, user_id, session_id)
        client_ip = _extract_client_ip(request.headers, request.client.host if request.client else None)

        # Basic auth intentionally permits pending risk so clients can discover
        # the challenge. The durable ledger remains authoritative even if this
        # request has returned to a previously trusted device or country.
        # These four reads are independent. Finish all of them before making a
        # risk decision, and raise a ledger failure before using another result.
        reads_started = time.perf_counter()
        read_durations_ms: dict[str, float] = {}

        async def timed_read(name: str, operation):
            started = time.perf_counter()
            try:
                return await operation
            finally:
                read_durations_ms[name] = (time.perf_counter() - started) * 1000

        security_state, known_device_hashes, previous_country, has_free_testing_credits_grant = await asyncio.gather(
            timed_read("ledger", get_session_state_cached(
                directus_service, cache_service,
                hashlib.sha256(refresh_token.encode()).hexdigest(),
                user_id=user_id,
            )),
            timed_read("devices", directus_service.get_user_device_hashes(user_id)),
            timed_read("country", get_session_security_country(cache_service, user_id, refresh_token)),
            timed_read("grant", _has_free_testing_credits_grant(user_id, directus_service, cache_service)),
            return_exceptions=True,
        )
        parallel_reads_ms = (time.perf_counter() - reads_started) * 1000
        logger.info(
            "Auth session reads timing: ledger_ms=%.1f devices_ms=%.1f country_ms=%.1f grant_ms=%.1f parallel_ms=%.1f",
            read_durations_ms["ledger"], read_durations_ms["devices"],
            read_durations_ms["country"], read_durations_ms["grant"], parallel_reads_ms,
        )
        # The durable read is the authorization fence. In particular, a stale
        # device/profile cache must not turn a revoked session into success.
        for result in (security_state, known_device_hashes, previous_country, has_free_testing_credits_grant):
            if isinstance(result, BaseException):
                raise result
        risk_pending = bool(security_state and security_state.get("risk_pending"))

        # Step 3: Check if this device hash is already known for the user
        # Accept the old location-coupled hash during migration. A successful
        # session writes the stable replacement below, so this compatibility
        # path naturally disappears per device without forcing a logout.
        legacy_device_hash = generate_legacy_device_fingerprint_hash(
            os_name, country_code, user_id
        )
        is_new_device_hash = (
            device_hash not in known_device_hashes
            and legacy_device_hash not in known_device_hashes
        )
        logger.info(f"Session: Device hash {device_hash[:8]}... is new: {is_new_device_hash} for user {user_id[:6]}...")

        # Step 3b: Check for sudden country change within this logical session.
        # This detects suspicious location changes (e.g., VPN switch, session hijacking)
        # even when the device hash is already known from a previous session.
        is_country_change = session_country_changed(previous_country, country_code)
        if is_country_change:
            logger.warning(
                f"[SECURITY] Country change detected for session owned by user {user_id[:6]}...: "
                f"{previous_country} -> {country_code}. Triggering session-local re-authentication."
            )

        # Step 4: Perform re-auth check if it's a new device OR a suspicious country change
        # Three scenarios require re-authentication:
        # 1. New device hash + 2FA (OTP) enabled -> require OTP code
        # 2. New device hash + passkeys configured -> require passkey assertion
        # 3. Country change detected (even for known devices) -> require passkey/2FA to prevent session hijacking
        # This prevents account takeover via stolen session cookies from a different location
        re_auth_reason = None
        if is_country_change:
            re_auth_reason = "location_change"
        elif is_new_device_hash:
            re_auth_reason = "new_device"
        elif risk_pending:
            re_auth_reason = "session_verification"

        if risk_pending or is_new_device_hash or is_country_change:
            tfa_enabled = user_data.get("tfa_enabled", False)
            
            if tfa_enabled:
                logger.warning(f"Re-auth triggered for user {user_id[:6]} (reason: {re_auth_reason}, 2FA enabled).")
                # Return minimal user info needed for the re-auth screen
                minimal_user_info = UserResponse(
                    id=user_id,
                    account_id=user_data.get("account_id"),
                    username=user_data.get("username"), # Send username if available
                    is_admin=user_data.get("is_admin", False),
                    credits=user_data.get("credits", 0),
                    profile_image_url=user_data.get("profile_image_url"),
                    tfa_app_name=user_data.get("tfa_app_name"),
                    tfa_enabled=True, # Explicitly true as we are triggering 2FA
                    last_opened=session_resume_path(user_data.get("last_opened")),
                    consent_privacy_and_apps_default_settings=bool(user_data.get("consent_privacy_and_apps_default_settings")),
                    consent_mates_default_settings=bool(user_data.get("consent_mates_default_settings")),
                    language=user_data.get("language", 'en'),
                    darkmode=user_data.get("darkmode", False),
                    ui_font=user_data.get("ui_font", "lexend"),
                    invoice_counter=user_data.get("invoice_counter", 0),
                    # Low balance auto top-up fields (use defaults for minimal user info)
                    # Use bool() to convert None to False, as .get() only uses default when key doesn't exist, not when value is None
                    auto_topup_low_balance_enabled=bool(user_data.get("auto_topup_low_balance_enabled", False)),
                    auto_topup_low_balance_threshold=user_data.get("auto_topup_low_balance_threshold"),
                    auto_topup_low_balance_amount=user_data.get("auto_topup_low_balance_amount"),
                    auto_topup_low_balance_currency=user_data.get("auto_topup_low_balance_currency"),
                    has_accepted_refund_policy=bool(user_data.get("consent_withdrawal_waiver_timestamp"))
                )
                if not risk_pending:
                    await set_session_risk_pending(directus_service, cache_service, refresh_token, user_id, True)
                return SessionResponse(
                    success=False, # Indicate session is not fully valid *yet*
                    message="Device verification required",
                    re_auth_required="2fa",
                    re_auth_reason=re_auth_reason, # "new_device" or "location_change"
                    user=minimal_user_info, # Send user info for the verification screen
                    require_invite_code=require_invite_code
                )
            
            # Check if user has passkeys configured (passkey-only users without OTP 2FA)
            # This ensures passkey users also re-authenticate on new devices to prevent account takeover
            try:
                has_passkeys = False
                hashed_user_id = hashlib.sha256(user_id.encode()).hexdigest()
                passkeys = await directus_service.get_user_passkeys(hashed_user_id)
                has_passkeys = len(passkeys) > 0 if passkeys else False
            except Exception as e:
                logger.error(f"Error checking passkeys for user {user_id[:6]}: {e}", exc_info=True)
                # An outage must not make a risk-challenged session look like an
                # account with no enrolled factor.
                raise HTTPException(status_code=503, detail="Authentication methods temporarily unavailable") from e
            
            if has_passkeys:
                logger.warning(f"Re-auth triggered for user {user_id[:6]} (reason: {re_auth_reason}, passkeys configured).")
                try:
                    encryption_keys = await directus_service.get_items(
                        "encryption_keys",
                        {
                            "filter[hashed_user_id][_eq]": hashed_user_id,
                            "fields": "login_method",
                        },
                        raise_on_error=True,
                    )
                    password_fallback_available = _has_password_wrapper(encryption_keys)
                    password_credential_version = None
                    if password_fallback_available:
                        password_fields = await directus_service.get_user_fields_direct(
                            user_id, ["credential_lookup_hashes"],
                        )
                        if not isinstance(password_fields, dict):
                            raise RuntimeError("Password credential state unavailable")
                        password_credential_version = (2 if has_password_v2_record(
                            password_fields.get("credential_lookup_hashes")) else 1)
                except Exception as exc:
                    logger.error("Could not load password fallback capability for risk challenge: %s", type(exc).__name__)
                    password_fallback_available = False
                    password_credential_version = None
                minimal_user_info = UserResponse(
                    id=user_id,
                    account_id=user_data.get("account_id"),
                    username=user_data.get("username"),
                    is_admin=user_data.get("is_admin", False),
                    credits=user_data.get("credits", 0),
                    profile_image_url=user_data.get("profile_image_url"),
                    tfa_app_name=user_data.get("tfa_app_name"),
                    tfa_enabled=False, # Passkey user may not have OTP 2FA
                    last_opened=session_resume_path(user_data.get("last_opened")),
                    consent_privacy_and_apps_default_settings=bool(user_data.get("consent_privacy_and_apps_default_settings")),
                    consent_mates_default_settings=bool(user_data.get("consent_mates_default_settings")),
                    language=user_data.get("language", 'en'),
                    darkmode=user_data.get("darkmode", False),
                    ui_font=user_data.get("ui_font", "lexend"),
                    invoice_counter=user_data.get("invoice_counter", 0),
                    auto_topup_low_balance_enabled=bool(user_data.get("auto_topup_low_balance_enabled", False)),
                    auto_topup_low_balance_threshold=user_data.get("auto_topup_low_balance_threshold"),
                    auto_topup_low_balance_amount=user_data.get("auto_topup_low_balance_amount"),
                    auto_topup_low_balance_currency=user_data.get("auto_topup_low_balance_currency"),
                    has_accepted_refund_policy=bool(user_data.get("consent_withdrawal_waiver_timestamp"))
                )
                if not risk_pending:
                    await set_session_risk_pending(directus_service, cache_service, refresh_token, user_id, True)
                return SessionResponse(
                    success=False, # Indicate session is not fully valid *yet*
                    message="Passkey verification required",
                    re_auth_required="passkey",
                    re_auth_reason=re_auth_reason, # "new_device" or "location_change"
                    password_fallback_available=password_fallback_available,
                    password_credential_version=password_credential_version,
                    user=minimal_user_info, # Send user info for the verification screen
                    require_invite_code=require_invite_code
                )
            
            if risk_pending:
                # Removing a factor cannot approve an outstanding challenge.
                return SessionResponse(
                    success=False,
                    message="Session verification required",
                    re_auth_reason=re_auth_reason,
                    require_invite_code=require_invite_code,
                )
            logger.debug(f"User {user_id[:6]} does not require re-auth (no 2FA and no passkeys).")
        else:
             logger.debug(f"User {user_id[:6]} does not require re-auth (device already known, no country change).")


        # --- Risk assessment passed (or 2FA not enabled), proceed with session validation ---
        logger.debug(f"Device check passed for user {user_id[:6]}. Proceeding with session validation.")

        # Step 5: Update device records in Directus and cache (if it was a new device, it will be added)
        current_time = int(time.time())
        try:
            # This function now handles the caching and storing of the new format.
            logger.debug(f"Triggering update to device record in Directus for user {user_id[:6]}...")
            await directus_service.add_user_device_hash(user_id, device_hash)

        except Exception as e:
            # Log the error but don't let it interrupt the user's session validation.
            logger.error(f"Failed during device record update process for user {user_id}: {e}", exc_info=True)

        # Step 5b: Persist the baseline only for this refresh-token chain after
        # all risk checks pass. Sibling sessions retain their own baselines.
        try:
            await set_session_security_country(
                cache_service,
                user_id,
                refresh_token,
                country_code,
                stay_logged_in=bool(user_data.get("stay_logged_in", False)),
            )
        except Exception as e:
            logger.error(
                f"Failed to update session security country for user {user_id}: {e}",
                exc_info=True,
            )

        # Step 6: Update last online timestamp
        try:
            await directus_service.update_user(user_id, {"last_online_timestamp": str(current_time)})
        except Exception as e:
            logger.error(f"Failed to update last_online_timestamp in Directus for user {user_id}: {e}")
        # Update cache
        update_success = await cache_service.update_user(user_id, {"last_online_timestamp": current_time})
        if update_success:
            user_data['last_online_timestamp'] = current_time # Update local dict
        else:
             logger.warning(f"Failed to update last_online_timestamp in cache for user {user_id}")

        # Step 7: Check token expiry
        # token_expiry is set during login (finalize_login_session) and after each refresh.
        # If it's missing (legacy sessions before this fix), default to 0 so the first
        # /session call triggers a single refresh that sets token_expiry going forward.
        token_expiry = user_data.get("token_expiry", 0)
        expires_soon = (token_expiry - current_time) < TOKEN_REFRESH_THRESHOLD_SECONDS
        logger.debug(f"Token expiry check for user {user_id[:6]}: token_expiry={token_expiry}, current_time={current_time}, diff={token_expiry - current_time}s, threshold={TOKEN_REFRESH_THRESHOLD_SECONDS}s, expires_soon={expires_soon}")

        # Step 8: If token expires soon, refresh it
        if expires_soon:
            logger.info(f"Token expires soon for user_id={user_id}, refreshing...")
            success, auth_data, _ = await refresh_session_token(cache_service, directus_service, refresh_token)

            if success and auth_data.get("cookies"):
                new_refresh_token = extract_directus_refresh_token(auth_data["cookies"]) or refresh_token
                stay_logged_in, cache_ttl = await preserve_rotated_session_metadata(
                    cache_service,
                    user_id=user_id,
                    old_refresh_token=refresh_token,
                    new_refresh_token=new_refresh_token,
                    user_data=user_data,
                )
                logger.info(f"Retrieved stay_logged_in={stay_logged_in} from cache for user {user_id[:6]}... (key present: {'stay_logged_in' in user_data})")
                # Calculate cookie max_age based on stay_logged_in preference
                # 30 days = 2592000 seconds (for mobile Safari compatibility)
                # 24 hours = 86400 seconds (default SESSION_TTL)
                cookie_max_age = cache_ttl
                logger.info(f"Refreshing cookies with max_age={cookie_max_age} seconds ({'30 days' if stay_logged_in else '24 hours'})")
                
                # Determine cookie domain for cross-subdomain authentication
                # Returns None for localhost (development), ".domain.com" for production subdomains
                cookie_domain = get_cookie_domain(request)
                if cookie_domain:
                    logger.info(f"Refreshing cookies with domain={cookie_domain} for cross-subdomain authentication")
                
                for name, value in auth_data["cookies"].items():
                    cookie_name = normalize_directus_cookie(name)

                    # Build cookie parameters
                    # - Secure=True requires HTTPS (both dev and prod use HTTPS)
                    # - SameSite=Lax works for same-site subdomains (app.domain.com <-> api.domain.com)
                    # - IMPORTANT: secure must match auth_logout.py delete_cookie calls
                    cookie_params = {
                        "key": cookie_name,
                        "value": value,
                        "httponly": True,
                        "secure": True,
                        "samesite": "lax",
                        "max_age": cookie_max_age,
                        "path": "/"
                    }

                    # Only set domain parameter for cross-subdomain scenarios
                    # This enables cookie sharing between app.domain.com and api.domain.com
                    if cookie_domain:
                        cookie_params["domain"] = cookie_domain

                    response.set_cookie(**cookie_params)

                # Update cache with new token, keeping existing user data.
                # token_expiry prevents the next /session call from immediately rotating again.
                user_data["token_expiry"] = current_time + ACCESS_TOKEN_TTL_SECONDS
                await cache_service.set_user(user_data, refresh_token=new_refresh_token, ttl=cache_ttl)
                await complete_refresh_rotation(
                    cache_service, old_refresh_token=refresh_token,
                    new_refresh_token=new_refresh_token, user_id=user_id,
                )
                # Update refresh_token variable so Step 9 uses the NEW token, not the old rotated one.
                refresh_token = new_refresh_token
                logger.info(f"Token refreshed successfully for user_id={user_id} with stay_logged_in={stay_logged_in}, cache_ttl={cache_ttl}s")
                ComplianceService.log_auth_event_safe(
                    event_type="token_refresh_success",
                    user_id=user_id,
                    device_fingerprint="session",
                    location="",
                    status="success",
                    details={"cache_ttl": cache_ttl}
                )
            else:
                logger.error(f"Failed to refresh token for user_id={user_id}")
                ComplianceService.log_auth_event_safe(
                    event_type="token_refresh_failed",
                    user_id=user_id,
                    device_fingerprint="session",
                    location="",
                    status="failed",
                    details={"reason": "directus_refresh_failed"}
                )
                # If refresh fails, treat session as invalid
                return SessionResponse(success=False, message="Session expired", token_refresh_needed=True, require_invite_code=require_invite_code)
        
        # Step 9: Ensure user data is properly cached with token association
        # This is critical for WebSocket authentication to work
        # Use extended TTL if stay_logged_in is True
        # Get stay_logged_in from user_data (may have been set during token refresh above)
        stay_logged_in = user_data.get("stay_logged_in", False)
        cache_ttl = 2592000 if stay_logged_in else cache_service.SESSION_TTL
        logger.info(f"Ensuring user data is properly cached with token for user {user_id[:6]}... (stay_logged_in={stay_logged_in}, TTL: {cache_ttl}s)")
        # Ensure stay_logged_in is in user_data before caching
        if "stay_logged_in" not in user_data:
            user_data["stay_logged_in"] = stay_logged_in
            logger.warning(f"stay_logged_in was missing from user_data for user {user_id[:6]}..., setting to default: {stay_logged_in}")
        await cache_service.set_user(user_data, refresh_token=refresh_token, ttl=cache_ttl)
        
        # Step 10: Compute session device info for Active Sessions feature
        # The client uses this to encrypt and register session metadata if not yet done.
        current_token_hash = hashlib.sha256(refresh_token.encode()).hexdigest() if refresh_token else None
        session_device_info_data = None
        session_meta_already_registered = False
        if current_token_hash:
            user_tokens_key = f"user_tokens:{user_id}"
            user_tokens_map = await cache_service.get(user_tokens_key) or {}
            current_meta = user_tokens_map.get(current_token_hash)
            if isinstance(current_meta, dict) and current_meta.get("encrypted_meta"):
                session_meta_already_registered = True
            elif not session_meta_already_registered:
                # Provide plaintext device info for the client to encrypt
                user_agent_str = request.headers.get("User-Agent", "unknown")
                session_device_info_data = {
                    "device_name": derive_device_name(user_agent_str),
                    "ip_truncated": truncate_ip(client_ip),
                    "country_code": country_code if country_code and country_code not in ("Local", "Unknown", None) else None,
                    "city": city,
                }

        personal_memories = (
            await _load_fresh_personal_memories(directus_service, user_id)
            if include_personal_memories else None
        )

        session_response = SessionResponse(
            success=True,
            message="Session valid",
            user=UserResponse( # Map from user_data dictionary
                id=user_id,
                account_id=user_data.get("account_id"),
                username=user_data.get("username"),
                is_admin=user_data.get("is_admin", False),
                credits=user_data.get("credits", 0),
                profile_image_url=user_data.get("profile_image_url"),
                last_opened=session_resume_path(user_data.get("last_opened")),
                tfa_app_name=user_data.get("tfa_app_name"),
                tfa_enabled=user_data.get("tfa_enabled", False),
                consent_privacy_and_apps_default_settings=bool(user_data.get("consent_privacy_and_apps_default_settings")),
                consent_mates_default_settings=bool(user_data.get("consent_mates_default_settings")),
                language=user_data.get("language", 'en'),
                darkmode=user_data.get("darkmode", False),
                ui_font=user_data.get("ui_font", "lexend"),
                # Native apps derive their push registration from this flag; an
                # omitted field read as "off" and turned every device preview off.
                push_notification_enabled=bool(user_data.get("push_notification_enabled", False)),
                push_notification_preferences=saved_quiet_hours_preferences(user_data.get("push_notification_preferences")),
                **await read_ai_preferences_for_auth(directus_service, user_id, user_data),
                invoice_counter=user_data.get("invoice_counter", 0),
                credential_version=user_data.get("credential_version"),
                encrypted_settings=user_data.get("encrypted_settings"),
                # Low balance auto top-up fields
                # Use bool() to convert None to False, as .get() only uses default when key doesn't exist, not when value is None
                    auto_topup_low_balance_enabled=bool(user_data.get("auto_topup_low_balance_enabled", False)),
                    auto_topup_low_balance_threshold=user_data.get("auto_topup_low_balance_threshold"),
                    auto_topup_low_balance_amount=user_data.get("auto_topup_low_balance_amount"),
                    auto_topup_low_balance_currency=user_data.get("auto_topup_low_balance_currency"),
                    has_accepted_refund_policy=bool(user_data.get("consent_withdrawal_waiver_timestamp")),
                    has_free_testing_credits_grant=has_free_testing_credits_grant,
            ),
            token_refresh_needed=False,
            require_invite_code=require_invite_code,
            # SECURITY: Short-lived HMAC ws_token instead of the raw refresh_token.
            # Prevents XSS from stealing the full session token via the response body.
            client_security_capabilities=list(OWNER_CONSISTENCY_CAPABILITIES),
            ws_token=create_ws_token(refresh_token) if refresh_token else None,
            session_device_info=session_device_info_data,
            session_meta_registered=session_meta_already_registered,
            personal_memories=personal_memories,
        )
        logger.info("Auth session response timing: total_ms=%.1f", (time.perf_counter() - request_started) * 1000)
        logger.info(f"Session valid for user_id={user_id}. Returning user data.")
        return session_response

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Session check error: {str(e)}", exc_info=True)
        return SessionResponse(success=False, message="Session error", token_refresh_needed=False, require_invite_code=require_invite_code)
