from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel
import logging
import os
import yaml
import time
import re
import json
from typing import Dict, Any, Optional, List
from pathlib import Path

from backend.core.api.app.services.payment.payment_service import PaymentService
from backend.core.api.app.services.directus import DirectusService
from backend.core.api.app.services.stats_account_label import is_test_account_user, remember_test_account
from backend.core.api.app.services.directus.gift_card_methods import (
    GiftCardIdentityMismatchError,
    GiftCardEmailRequiredError,
    GiftCardRestrictionConfigurationError,
    _enforce_gift_card_identity,
)
from backend.core.api.app.services.cache import CacheService
from backend.core.api.app.utils.encryption import EncryptionService
from backend.core.api.app.utils.payment_environment import (
    EU_REVENUE_CACHE_KEY, EU_REVENUE_CACHE_TTL, EU_REVENUE_THRESHOLD_EUR_CENTS,
    should_enforce_eu_revenue_threshold,
)
from backend.core.api.app.utils.secrets_manager import SecretsManager
from backend.core.api.app.models.user import User
from backend.core.api.app.routes.auth_routes.auth_dependencies import (
    get_current_user,
    get_current_user_optional,
)
from backend.core.api.app.tasks.celery_config import app # Import the Celery app
from backend.core.api.app.routes.websockets import manager
from backend.core.api.app.services.compliance import ComplianceService
from backend.core.api.app.utils.device_fingerprint import _extract_client_ip, get_geo_data_from_ip
from backend.core.api.app.utils.geo_utils import is_eu_stripe_country, is_eu_vat_country
from backend.core.api.app.routes.auth_routes.auth_dependencies import get_compliance_service
from backend.core.api.app.services.s3.service import S3UploadService
from backend.core.api.app.services.s3.config import get_bucket_name
from backend.core.api.app.services.limiter import limiter
from backend.core.api.app.services.payment_tier_service import PaymentTierService
from backend.core.api.app.services.billing_profile_service import BillingProfileService
from backend.core.api.app.schemas.billing_address import BuyerAddress, BuyerAddressRequest
from backend.core.api.app.services.referral_service import ReferralService
from backend.core.api.app.services.purchase_settlement_ledger import (
    begin_purchase_settlement,
    cancel_purchase_settlement,
    complete_purchase_settlement,
    get_purchase_settlement,
)
from backend.core.api.app.utils.server_mode import validate_request_domain
from backend.core.api.app.utils.bank_transfer_references import (
    bank_transfer_reference_lookup_variants,
    generate_bank_transfer_reference,
)
from backend.shared.python_utils.invoice_ciphertext_versions import (
    select_latest_invoice_ciphertext,
)
from fastapi.responses import StreamingResponse
import hashlib
from datetime import datetime, timezone, timedelta

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/v1/payments", tags=["Payments"])

def get_secrets_manager(request: Request) -> SecretsManager:
    return request.app.state.secrets_manager

def get_payment_service(request: Request) -> PaymentService:
    if not hasattr(request.app.state, 'payment_service'):
        logger.error("PaymentService not found in application state.")
        raise HTTPException(status_code=503, detail="Payment service unavailable")
    return request.app.state.payment_service

def get_directus_service(request: Request) -> DirectusService:
    return request.app.state.directus_service

def get_cache_service(request: Request) -> CacheService:
    return request.app.state.cache_service

def get_encryption_service(request: Request) -> EncryptionService:
    return request.app.state.encryption_service

def get_s3_service(request: Request) -> S3UploadService:
    return request.app.state.s3_service

def get_payment_tier_service(request: Request) -> PaymentTierService:
    """Get PaymentTierService instance."""
    cache_service = get_cache_service(request)
    directus_service = get_directus_service(request)
    encryption_service = get_encryption_service(request)
    return PaymentTierService(
        cache_service=cache_service,
        directus_service=directus_service,
        encryption_service=encryption_service
    )

def is_production() -> bool:
    return os.getenv("SERVER_ENVIRONMENT", "development") == "production"


def _require_official_cloud(request: Request) -> None:
    _, is_self_hosted, _ = validate_request_domain(request)
    if is_self_hosted:
        raise HTTPException(
            status_code=404,
            detail="Feature not available on this server edition",
        )


def _is_official_cloud_request(request: Request) -> bool:
    _, is_self_hosted, _ = validate_request_domain(request)
    return not is_self_hosted

class PaymentConfigResponse(BaseModel):
    provider: str
    public_key: str
    environment: str
    bank_transfer_available: bool = False
    # True = user is in EU27 → regular Stripe (PaymentIntents, no VAT)
    # False = non-EU → Stripe Managed Payments (Checkout Session, VAT included)
    is_eu: bool = True
    use_managed_payments: bool = False

# EU VAT OSS safety threshold — block EU payments once crossed to avoid
# accidental VAT liability. 9,900 EUR triggers the block (10k is the hard limit).
PAID_SIGNUP_COMPLETION_LAST_OPENED = "/chat/new"
BANK_TRANSFER_PARTIAL_EXTENSION_DAYS = 7
BANK_TRANSFER_AMOUNT_NOTICE_TASK = (
    "app.tasks.email_tasks.bank_transfer_amount_notice_email_task."
    "send_bank_transfer_amount_notice"
)
BANK_TRANSFER_DUPLICATE_REFERENCE_EMAIL_TASK = (
    "app.tasks.email_tasks.bank_transfer_duplicate_reference_email_task."
    "send_bank_transfer_duplicate_reference"
)
BANK_TRANSFER_PROCESSING_ALERT_KEY_PREFIX = "bank_transfer:processing_alert"
BANK_TRANSFER_PROCESSING_ALERT_TTL_SECONDS = 24 * 60 * 60


def _paid_signup_completion_update_payload(
    *, marks_test_account: bool = False, **extra_fields: Any
) -> Dict[str, Any]:
    """Fields that make any successful paid credit source durable for cleanup.

    ``marks_test_account`` (gift cards only) also labels the account as a test
    account; the flag is only ever set here, never cleared.
    """
    if marks_test_account:
        extra_fields["is_test_account"] = True
    return {
        **extra_fields,
        "last_opened": PAID_SIGNUP_COMPLETION_LAST_OPENED,
        "signup_completed": True,
    }


async def _current_credit_balance_for_response(
    user_id: str,
    *,
    cache_service: CacheService,
    directus_service: DirectusService,
    encryption_service: EncryptionService,
) -> int:
    user_cache = await cache_service.get_user_by_id(user_id) or {}
    cached_credits = user_cache.get("credits")
    if cached_credits is not None:
        return int(cached_credits)

    user_fields = await directus_service.get_user_fields_direct(
        user_id,
        ["encrypted_credit_balance", "vault_key_id"],
    )
    if not user_fields or not user_fields.get("encrypted_credit_balance") or not user_fields.get("vault_key_id"):
        logger.error(f"Could not read current credit balance for processed payment user {user_id}")
        raise HTTPException(status_code=500, detail="Could not read current balance")
    decrypted_credits = await encryption_service.decrypt_with_user_key(
        user_fields["encrypted_credit_balance"],
        user_fields["vault_key_id"],
    )
    return int(decrypted_credits)


_PAYMENT_SETTLEMENT_USER_FIELDS = [
    "vault_key_id",
    "encrypted_credit_balance",
    "stripe_customer_id",
    "last_opened",
    "country_code",
]


def _has_payment_settlement_balance_projection(user_data: Optional[Dict[str, Any]]) -> bool:
    return (
        isinstance(user_data, dict)
        and bool(user_data.get("vault_key_id"))
        and user_data.get("credits") is not None
    )


async def _get_payment_settlement_user_data(
    user_id: str,
    *,
    cache_service: CacheService,
    directus_service: DirectusService,
    encryption_service: EncryptionService,
) -> Dict[str, Any]:
    user_data = await cache_service.get_user_by_id(user_id)
    if _has_payment_settlement_balance_projection(user_data):
        return user_data

    logger.warning(
        "Payment settlement user cache miss or partial profile for user %s; fetching direct fields from Directus.",
        user_id,
    )
    direct_fields = await directus_service.get_user_fields_direct(
        user_id,
        _PAYMENT_SETTLEMENT_USER_FIELDS,
    )
    if (
        not direct_fields
        or not direct_fields.get("vault_key_id")
        or not direct_fields.get("encrypted_credit_balance")
    ):
        logger.error("Payment settlement user profile unavailable for user %s", user_id)
        raise HTTPException(status_code=500, detail="User data temporarily unavailable")

    decrypted_credits = await encryption_service.decrypt_with_user_key(
        direct_fields["encrypted_credit_balance"],
        direct_fields["vault_key_id"],
    )
    try:
        current_credits = int(float(decrypted_credits))
    except (TypeError, ValueError) as exc:
        logger.error(
            "Payment settlement credit balance is invalid for user %s: %s",
            user_id,
            exc,
        )
        raise HTTPException(status_code=500, detail="Could not read current balance") from exc

    refreshed_user_data = dict(user_data or {})
    refreshed_user_data.update(
        {
            "vault_key_id": direct_fields["vault_key_id"],
            "credits": current_credits,
            "encrypted_credit_balance": direct_fields["encrypted_credit_balance"],
        }
    )
    for optional_field in ("stripe_customer_id", "last_opened", "country_code"):
        if direct_fields.get(optional_field) is not None:
            refreshed_user_data[optional_field] = direct_fields[optional_field]

    cache_success = await cache_service.set_user(refreshed_user_data, user_id=user_id)
    if not cache_success:
        logger.warning("Could not refresh payment settlement user cache for user %s", user_id)
    return refreshed_user_data

class CreateOrderRequest(BaseModel):
    currency: str
    credits_amount: int
    email_encryption_key: Optional[str] = None
    # Optional explicit provider override ("stripe" or "managed")
    provider: Optional[str] = None
    # Required for Stripe Embedded Checkout — the page Stripe redirects to after payment
    return_url: Optional[str] = None
    buyer_address: Optional[BuyerAddress] = None

class CreateSupportOrderRequest(BaseModel):
    currency: str
    amount: int  # Amount in the smallest currency unit (e.g., cents)
    support_email: str  # Email for supporter contributions (always provided by client)
    email_encryption_key: Optional[str] = None  # Deprecated for support payments (kept for backward compatibility)
    is_recurring: bool = False

class CreateOrderResponse(BaseModel):
    provider: str
    client_secret: Optional[str] = None  # For Stripe embedded checkout
    order_id: str
    checkout_url: Optional[str] = None  # Unused; kept for backwards-compatibility
    customer_portal_url: Optional[str] = None  # For Stripe supporter subscriptions
    hosted_invoice_url: Optional[str] = None  # For Stripe supporter subscriptions fallback
    invoice_pdf: Optional[str] = None  # For Stripe supporter subscriptions fallback
    # True = non-EU order — frontend should mount Stripe Embedded Checkout (Managed Payments)
    # False = EU order — frontend should use existing Stripe Elements (PaymentIntent)
    use_checkout: bool = False

class OrderStatusRequest(BaseModel):
    order_id: str

class OrderStatusResponse(BaseModel):
    order_id: str
    state: str
    current_credits: Optional[int] = None

class SavePaymentMethodRequest(BaseModel):
    payment_intent_id: str

class CreateSubscriptionRequest(BaseModel):
    credits_amount: int
    currency: str
    billing_day_preference: Optional[str] = 'anniversary'  # 'anniversary' or 'first_of_month'
    # Required for Stripe Embedded Checkout — the page Stripe redirects to after checkout
    return_url: Optional[str] = None

class CreateSubscriptionResponse(BaseModel):
    # Checkout Session fields (Managed Payments flow)
    order_id: Optional[str] = None
    client_secret: Optional[str] = None
    # Legacy fields kept for any older clients still reading them
    subscription_id: Optional[str] = None
    status: Optional[str] = None
    next_billing_date: Optional[str] = None

class RedeemGiftCardRequest(BaseModel):
    code: str
    # Optional client-provided email encryption key. Required only when the
    # redeemed gift card is restricted to a specific email domain (see OPE-76).
    # Unrestricted cards ignore this field, so existing clients remain compatible.
    email_encryption_key: Optional[str] = None

class RedeemGiftCardResponse(BaseModel):
    success: bool
    credits_added: int
    current_credits: int
    message: str

class InvoiceResponse(BaseModel):
    id: str
    order_id: Optional[str] = None
    date: str
    amount: str
    credits_purchased: int
    filename: str
    is_gift_card: bool = False  # Whether this invoice is for a gift card purchase
    refunded_at: Optional[str] = None  # ISO timestamp when refund was processed (null if not refunded)
    refund_status: Optional[str] = None  # Status of refund: 'none', 'pending', 'completed', 'failed'
    currency: Optional[str] = None  # ISO currency code lowercase (e.g. "usd", "eur"). Null for legacy invoices.
    provider: Optional[str] = None  # Payment provider/mode, e.g. stripe or stripe_managed.
    bank_transfer_reference: Optional[str] = None  # User-facing OM reference for SEPA bank transfers.
    transaction_status: Optional[str] = None  # pending / completed for bank-transfer rows.
    document_status: Optional[str] = None  # ready / pending_bank_transfer / generating.

class InvoicesListResponse(BaseModel):
    invoices: List[InvoiceResponse]

class SubscriptionDetailsResponse(BaseModel):
    subscription_id: str
    status: str
    credits_amount: int
    bonus_credits: int
    currency: str
    price: int
    next_billing_date: Optional[str] = None
    cancel_at_period_end: bool
    billing_day_preference: Optional[str] = None

class GetSubscriptionResponse(BaseModel):
    has_subscription: bool
    subscription: Optional[SubscriptionDetailsResponse] = None

class HasPaymentMethodResponse(BaseModel):
    has_payment_method: bool

class CancelSubscriptionResponse(BaseModel):
    subscription_id: str
    status: str

class UpdateBillingDayPreferenceRequest(BaseModel):
    billing_day_preference: str  # 'anniversary' or 'first_of_month'

class UpdateBillingDayPreferenceResponse(BaseModel):
    billing_day_preference: str
    next_billing_date: Optional[str] = None

class BuyGiftCardRequest(BaseModel):
    credits_amount: int
    currency: str
    email_encryption_key: Optional[str] = None
    payment_method_id: Optional[str] = None  # Optional saved payment method ID
    # Optional explicit provider override ("stripe" or "managed") — mirrors CreateOrderRequest
    provider: Optional[str] = None
    buyer_address: Optional[BuyerAddress] = None

class BuyGiftCardResponse(BaseModel):
    provider: str
    client_secret: Optional[str] = None  # For Stripe
    order_id: str
    checkout_url: Optional[str] = None  # Unused; kept for backwards-compatibility

class RedeemedGiftCardResponse(BaseModel):
    gift_card_code: str
    credits_value: int
    redeemed_at: str

class RedeemedGiftCardsListResponse(BaseModel):
    redeemed_cards: List[RedeemedGiftCardResponse]

class PurchasedGiftCardResponse(BaseModel):
    gift_card_code: str
    credits_value: int
    purchased_at: str
    redeemed: bool  # True if the card has been redeemed (shouldn't happen, but check anyway)

class PurchasedGiftCardsListResponse(BaseModel):
    purchased_cards: List[PurchasedGiftCardResponse]
    cancel_at_period_end: bool

class RefundRequest(BaseModel):
    invoice_id: str
    email_encryption_key: Optional[str] = None  # Client-provided key for zero-knowledge email decryption

class RefundResponse(BaseModel):
    success: bool
    message: str
    refund_amount: Optional[float] = None
    unused_credits: Optional[int] = None
    total_credits: Optional[int] = None

class PaymentMethodCard(BaseModel):
    brand: str
    last4: str
    exp_month: int
    exp_year: int
    country: Optional[str] = None

class PaymentMethodInfo(BaseModel):
    id: str
    type: str
    card: PaymentMethodCard
    created: int

class ListPaymentMethodsResponse(BaseModel):
    payment_methods: List[PaymentMethodInfo]

class ProcessPaymentWithSavedMethodRequest(BaseModel):
    payment_method_id: str
    credits_amount: int
    currency: str
    email_encryption_key: Optional[str] = None
    buyer_address: Optional[BuyerAddress] = None

class ProcessPaymentWithSavedMethodResponse(BaseModel):
    success: bool
    order_id: str
    client_secret: Optional[str] = None
    message: Optional[str] = None

class AppleVerifyTransactionRequest(BaseModel):
    transaction_id: str
    original_transaction_id: str
    product_id: str
    credits: int
    environment: str  # "Production" or "Sandbox"
    signed_date: Optional[str] = None
    storefront: Optional[str] = None

class AppleVerifyTransactionResponse(BaseModel):
    success: bool
    credits_added: int = 0
    current_credits: float = 0
    message: str = ""

PRICING_CONFIG_PATH = Path("/shared/config/pricing.yml")
PRICING_TIERS = []
try:
    with open(PRICING_CONFIG_PATH, 'r') as f:
        pricing_data = yaml.safe_load(f)
        PRICING_TIERS = pricing_data.get('pricingTiers', [])
        logger.info(f"Successfully loaded {len(PRICING_TIERS)} pricing tiers from {PRICING_CONFIG_PATH}")
except FileNotFoundError:
    logger.error(f"Pricing configuration file not found at {PRICING_CONFIG_PATH}")
except yaml.YAMLError as e:
    logger.error(f"Error parsing pricing configuration file {PRICING_CONFIG_PATH}: {e}")
except Exception as e:
    logger.error(f"Unexpected error loading pricing configuration: {e}")

def get_price_for_credits(credits_amount: int, currency: str) -> Optional[int]:
    """
    Get the price for a credit amount in the smallest currency unit (cents).

    Only EUR and USD are supported for Stripe (EU users). Non-EU users pay via
    Stripe Managed Payments which handles local currency conversion as Merchant of Record.

    Args:
        credits_amount: Number of credits
        currency: Currency code (EUR, USD)

    Returns:
        Price in cents (smallest unit), or None if not found
    """
    currency_lower = currency.lower()
    for tier in PRICING_TIERS:
        if tier.get('credits') == credits_amount:
            price_in_currency = tier.get('price', {}).get(currency_lower)
            if price_in_currency is not None:
                # EUR and USD use cents (multiply by 100)
                return int(price_in_currency * 100)
            else:
                logger.warning(f"Currency '{currency}' not found in price tier for {credits_amount} credits.")
                return None
    logger.warning(f"No pricing tier found for {credits_amount} credits.")
    return None


async def _send_referral_reward_notifications(
    *,
    referral_reward_result,
    referred_user_id: str,
    directus_service: DirectusService,
    encryption_service: EncryptionService,
) -> None:
    """Notify both sides after referral promotional credits are awarded."""
    if not referral_reward_result or not referral_reward_result.awarded:
        return

    try:
        await manager.broadcast_to_user_specific_event(
            user_id=referred_user_id,
            event_name="user_notification",
            payload={
                "notification_type": "success",
                "message": f"Your referral reward was applied. You got {referral_reward_result.referred_bonus} free credits.",
                "duration": 15000,
                "dedupe_key": f"referral_reward_referred:{referred_user_id}",
            },
        )
    except Exception as exc:
        logger.error("Failed to send referred-user referral notification: %s", exc, exc_info=True)

    referrer_user_id = referral_reward_result.referrer_user_id
    if not referrer_user_id:
        return

    try:
        referrer_email = None
        contact_rows = await directus_service.get_items(
            "account_contact_emails",
            {
                "filter": {"user_id": {"_eq": referrer_user_id}},
                "fields": "encrypted_email_address",
                "limit": 1,
            },
            admin_required=True,
        )
        contact_encrypted_email = (contact_rows[0] if contact_rows else {}).get("encrypted_email_address")
        if contact_encrypted_email:
            referrer_email = await encryption_service.decrypt_account_contact_email(contact_encrypted_email)

        referrer_fields = await directus_service.get_user_fields_direct(
            referrer_user_id,
            ["encrypted_email_address", "language", "darkmode"],
        )
        encrypted_email = (referrer_fields or {}).get("encrypted_email_address")
        if not referrer_email and encrypted_email:
            referrer_email = await encryption_service.decrypt_account_contact_email(encrypted_email)
        if not referrer_email:
            logger.warning("Referral reward email skipped: referrer %s has no decryptable contact email", referrer_user_id)
            return

        app.send_task(
            name="app.tasks.email_tasks.referral_reward_email_task.send_referral_reward_email",
            kwargs={
                "recipient_email": referrer_email,
                "credits_awarded": referral_reward_result.referrer_bonus,
                "language": (referrer_fields or {}).get("language") or "en",
                "darkmode": bool((referrer_fields or {}).get("darkmode")),
            },
            queue="email",
        )
    except Exception as exc:
        logger.error("Failed to queue referrer referral reward email: %s", exc, exc_info=True)


def _queue_post_purchase_security_setup_reminder(user_id: str, order_id: str) -> None:
    """Queue the delayed security setup reminder after credits are purchased."""
    try:
        app.send_task(
            name="app.tasks.email_tasks.post_purchase_security_setup_email_task.send_post_purchase_security_setup_reminder",
            kwargs={"user_id": user_id, "order_id": order_id},
            queue="email",
            countdown=20,
        )
        logger.info("Queued post-purchase security setup reminder for user %s order %s", user_id[:8], order_id)
    except Exception as exc:
        logger.error(
            "Failed to queue post-purchase security setup reminder for user %s order %s: %s",
            user_id[:8],
            order_id,
            exc,
            exc_info=True,
        )

def get_bonus_credits_for_tier(credits_amount: int) -> int:
    """
    Get bonus credits for a subscription tier.
    
    Args:
        credits_amount: Base credits amount
        
    Returns:
        Bonus credits amount (0 if no bonus)
    """
    for tier in PRICING_TIERS:
        if tier.get('credits') == credits_amount:
            return tier.get('monthly_auto_top_up_extra_credits', 0)
    return 0

def get_tier_info(credits_amount: int, currency: str) -> Optional[Dict[str, Any]]:
    """
    Get complete tier information including price and bonus credits.
    
    Args:
        credits_amount: Base credits amount
        currency: Currency code
        
    Returns:
        Dictionary with tier info or None if not found
    """
    price = get_price_for_credits(credits_amount, currency)
    if price is None:
        return None
    
    bonus_credits = get_bonus_credits_for_tier(credits_amount)
    
    return {
        'credits': credits_amount,
        'bonus_credits': bonus_credits,
        'price': price,
        'currency': currency.lower()
    }

@router.get("/buyer-address", response_model=BuyerAddressRequest)
@limiter.limit("30/minute")
async def get_personal_buyer_address(
    request: Request,
    response: Response,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
    encryption_service: EncryptionService = Depends(get_encryption_service),
) -> BuyerAddressRequest:
    """First-party billing profile; authenticated owner only, public API proxy allowed."""
    response.headers["Cache-Control"] = "private, no-store"
    address = await BillingProfileService(directus_service, encryption_service).get_address("personal", current_user.id)
    return BuyerAddressRequest(buyer_address=address)


@router.put("/buyer-address", response_model=BuyerAddressRequest)
@limiter.limit("10/minute")
async def set_personal_buyer_address(
    request: Request,
    response: Response,
    body: BuyerAddressRequest,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
    encryption_service: EncryptionService = Depends(get_encryption_service),
) -> BuyerAddressRequest:
    """First-party billing profile; authenticated owner only, public API proxy allowed."""
    response.headers["Cache-Control"] = "private, no-store"
    if body.buyer_address and not current_user.vault_key_id:
        raise HTTPException(status_code=503, detail="Billing encryption key unavailable")
    address = body.buyer_address.model_dump(exclude_none=True) if body.buyer_address else None
    await BillingProfileService(directus_service, encryption_service).save_address(
        "personal", current_user.id, address, current_user.vault_key_id or ""
    )
    return BuyerAddressRequest(buyer_address=address)


@router.get("/config", response_model=PaymentConfigResponse)
@limiter.limit("60/minute")  # Public endpoint, allow higher rate
async def get_payment_config(
    request: Request,
    secrets_manager: SecretsManager = Depends(get_secrets_manager),
    payment_service: PaymentService = Depends(get_payment_service),
    provider_override: Optional[str] = None,  # ?provider_override=stripe or ?provider_override=managed
):
    """
    Provides the public payment configuration for the frontend payment widget.

    Provider selection:
    - EU27 users → regular Stripe (PaymentIntents + Elements, no VAT collected).
    - Non-EU users (incl. CH, NO, GB, US…) → Stripe Managed Payments
      (Checkout Sessions, Stripe collects + remits local VAT automatically).
    - provider_override query param lets the frontend switch modes explicitly
      (for the "Pay with EU/non-EU card" switch buttons).
    """
    try:
        environment = "production" if is_production() else "sandbox"

        # Detect region from IP using strict EU27 check
        client_ip = _extract_client_ip(request.headers, request.client.host if request.client else None)
        is_eu = True  # Default to EU for safety (development / unknown IPs)
        country_code = ""
        try:
            geo_data = get_geo_data_from_ip(client_ip)
            country_code = geo_data.get("country_code", "")
            is_eu = is_eu_vat_country(country_code)
            logger.debug(f"Payment config: IP={client_ip}, country={country_code}, is_eu={is_eu}")
        except Exception as geo_err:
            logger.warning(
                f"Failed to detect region for payment config (IP={client_ip}): {geo_err}. "
                "Defaulting to EU (regular Stripe)."
            )

        # provider_override="stripe" forces EU mode; "managed" forces global mode
        if provider_override == "managed":
            is_eu = False
        elif provider_override == "stripe":
            is_eu = True

        use_managed_payments = not is_eu

        # Stripe public key is required for both modes (same Stripe account)
        secret_key_name = f"{environment}_public_key"
        secret_path = "kv/data/providers/stripe"
        public_key = await secrets_manager.get_secret(secret_path=secret_path, secret_key=secret_key_name)
        if not public_key:
            logger.error(f"Stripe public key '{secret_key_name}' not found in Vault.")
            raise HTTPException(status_code=503, detail="Payment configuration unavailable.")

        bank_transfer_available = payment_service.is_bank_transfer_available and is_eu and _is_official_cloud_request(request)
        logger.info(
            f"Payment config: country={country_code}, is_eu={is_eu}, "
            f"use_managed_payments={use_managed_payments}, environment={environment}, "
            f"bank_transfer={bank_transfer_available}"
        )
        return PaymentConfigResponse(
            provider="stripe",
            public_key=public_key,
            environment=environment,
            bank_transfer_available=bank_transfer_available,
            is_eu=is_eu,
            use_managed_payments=use_managed_payments,
        )

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error fetching payment config: {str(e)}", exc_info=True)
        raise HTTPException(status_code=500, detail="Internal server error fetching payment config.")

@router.post("/apple/verify-transaction", response_model=AppleVerifyTransactionResponse)
@limiter.limit("10/minute")
async def verify_apple_transaction(
    request: Request,
    tx_data: AppleVerifyTransactionRequest,
    current_user: User = Depends(get_current_user),
    cache_service: CacheService = Depends(get_cache_service),
    directus_service: DirectusService = Depends(get_directus_service),
    encryption_service: EncryptionService = Depends(get_encryption_service),
    secrets_manager: SecretsManager = Depends(get_secrets_manager),
    tier_service: PaymentTierService = Depends(get_payment_tier_service),
):
    """
    Verify and fulfill an Apple StoreKit 2 in-app purchase.

    Called by the iOS/macOS app after a successful StoreKit purchase. The app sends
    the transaction details; we verify with Apple's App Store Server API, then add
    credits to the user's balance.

    Flow:
    1. Check idempotency (prevent double-fulfillment)
    2. Verify transaction with Apple's API
    3. Add credits to user balance
    4. Broadcast credit update via WebSocket
    5. Log for compliance
    """
    user_id = current_user.id

    from backend.core.api.app.services.payment.apple_iap_service import (
        AppleIAPService,
        apple_iap_refusal,
    )

    refusal = apple_iap_refusal(user_id, tx_data.environment)
    if refusal:
        logger.warning(f"Apple IAP refused before verification: {refusal}")
        raise HTTPException(status_code=403, detail="In-app purchases are not available.")

    try:

        # Load Apple API credentials from Vault
        apple_secrets_path = "kv/data/providers/apple_iap"
        bundle_id = await secrets_manager.get_secret(secret_path=apple_secrets_path, secret_key="bundle_id")
        issuer_id = await secrets_manager.get_secret(secret_path=apple_secrets_path, secret_key="issuer_id")
        key_id = await secrets_manager.get_secret(secret_path=apple_secrets_path, secret_key="key_id")
        private_key = await secrets_manager.get_secret(secret_path=apple_secrets_path, secret_key="private_key")

        if not all([bundle_id, issuer_id, key_id, private_key]):
            logger.error("Apple IAP credentials not configured in Vault")
            raise HTTPException(status_code=503, detail="Apple payment verification unavailable")

        apple_service = AppleIAPService(
            bundle_id=bundle_id,
            issuer_id=issuer_id,
            key_id=key_id,
            private_key=private_key,
        )

        # Step 1: Fast idempotency check. Directus remains the durable source of truth.
        is_new_cache = await apple_service.check_transaction_not_already_processed(
            tx_data.transaction_id, cache_service
        )
        if not is_new_cache:
            logger.info(f"Apple IAP cache reports tx {tx_data.transaction_id} processed; verifying durable state")

        existing_transaction = await directus_service.apple_iap_transactions.get_by_transaction_id(
            tx_data.transaction_id
        )
        if existing_transaction:
            if existing_transaction.get("state") == "reserved":
                logger.error("Apple IAP reservation requires reconciliation before retry")
                raise HTTPException(status_code=500, detail="Transaction fulfillment requires reconciliation")
            existing_settlement = await get_purchase_settlement(
                directus_service,
                settlement_key=f"apple_iap:{tx_data.transaction_id}",
            )
            if existing_settlement and existing_settlement.get("state") == "pending":
                await complete_purchase_settlement(directus_service, existing_settlement)
            logger.info(f"Apple IAP tx {tx_data.transaction_id} already durably processed")
            await apple_service.mark_transaction_processed(
                tx_data.transaction_id,
                existing_transaction.get("user_id", user_id),
                int(existing_transaction.get("credits") or 0),
                cache_service,
            )
            return AppleVerifyTransactionResponse(
                success=True,
                credits_added=0,
                current_credits=await _current_credit_balance_for_response(
                    user_id,
                    cache_service=cache_service,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                ),
                message="Transaction already processed",
            )

        # Step 2: Verify with Apple
        verified = await apple_service.verify_transaction(
            transaction_id=tx_data.transaction_id,
            original_transaction_id=tx_data.original_transaction_id,
            product_id=tx_data.product_id,
            claimed_credits=tx_data.credits,
            environment=tx_data.environment,
            signed_date=tx_data.signed_date,
            storefront=tx_data.storefront,
        )

        if not verified.is_valid:
            logger.warning(
                f"Apple IAP verification failed for tx {tx_data.transaction_id}: {verified.error}"
            )
            raise HTTPException(status_code=400, detail=f"Transaction verification failed: {verified.error}")

        credits_to_add = verified.credits

        reserved_transaction = False
        reserved, existing_transaction = await directus_service.apple_iap_transactions.reserve_processed_transaction(
            transaction_id=verified.transaction_id,
            original_transaction_id=verified.original_transaction_id,
            user_id=user_id,
            product_id=verified.product_id,
            credits=credits_to_add,
            environment=verified.environment,
        )
        if not reserved:
            if existing_transaction:
                existing_state = existing_transaction.get("state")
                if existing_state == "reserved":
                    logger.error("Apple IAP reservation requires reconciliation before retry")
                    raise HTTPException(status_code=500, detail="Transaction fulfillment requires reconciliation")
                existing_settlement = await get_purchase_settlement(
                    directus_service,
                    settlement_key=f"apple_iap:{verified.transaction_id}",
                )
                if existing_settlement and existing_settlement.get("state") == "pending":
                    await complete_purchase_settlement(directus_service, existing_settlement)
                logger.info(f"Apple IAP tx {tx_data.transaction_id} replayed during processing")
                await apple_service.mark_transaction_processed(
                    tx_data.transaction_id,
                    existing_transaction.get("user_id", user_id),
                    int(existing_transaction.get("credits") or 0),
                    cache_service,
                )
                return AppleVerifyTransactionResponse(
                    success=True,
                    credits_added=0,
                    current_credits=await _current_credit_balance_for_response(
                        user_id,
                        cache_service=cache_service,
                        directus_service=directus_service,
                        encryption_service=encryption_service,
                    ),
                    message="Transaction already processed",
                )
            raise HTTPException(status_code=500, detail="Failed to reserve Apple transaction")
        reserved_transaction = True

        # Step 3: Add credits to user balance
        purchase_settlement = None
        credit_update_attempted = False
        try:
            purchase_settlement = await begin_purchase_settlement(
                directus_service,
                settlement_key=f"apple_iap:{verified.transaction_id}",
                provider="apple_iap",
                purchase_type="credit_purchase",
                credits_sold=credits_to_add,
            )
            user_cache_data = await _get_payment_settlement_user_data(
                user_id,
                cache_service=cache_service,
                directus_service=directus_service,
                encryption_service=encryption_service,
            )

            vault_key_id = user_cache_data.get("vault_key_id")
            if not vault_key_id:
                logger.error(f"Vault key ID missing from cache for user {user_id}")
                raise HTTPException(status_code=500, detail="Account encryption key unavailable")

            current_credits = user_cache_data.get("credits")
            if current_credits is None:
                logger.error(f"Credits field missing from cache for user {user_id}")
                raise HTTPException(status_code=500, detail="Could not read current balance")

            new_total = current_credits + credits_to_add
            new_encrypted, _ = await encryption_service.encrypt_with_user_key(str(new_total), vault_key_id)
            credit_update_attempted = True
            update_success = await directus_service.update_user(
                user_id, {"encrypted_credit_balance": new_encrypted}
            )

            if not update_success:
                logger.error(f"Failed to update credits in Directus for user {user_id}")
                raise HTTPException(status_code=500, detail="Failed to update credit balance")
        except Exception:
            if not credit_update_attempted:
                if purchase_settlement and purchase_settlement.get("_created"):
                    await cancel_purchase_settlement(directus_service, purchase_settlement)
                if reserved_transaction:
                    await directus_service.apple_iap_transactions.delete_processed_transaction(tx_data.transaction_id)
            elif reserved_transaction:
                logger.error(
                    "Apple IAP credit update outcome is ambiguous; leaving transaction reservation pending for reconciliation"
                )
            raise

        # Step 4: Mark transaction as processed (idempotency)
        if not await directus_service.apple_iap_transactions.mark_transaction_completed(verified.transaction_id):
            raise HTTPException(status_code=500, detail="Failed to finalize Apple transaction")
        await apple_service.mark_transaction_processed(
            tx_data.transaction_id, user_id, credits_to_add, cache_service
        )
        await complete_purchase_settlement(directus_service, purchase_settlement)

        # Update cache
        user_cache_data["credits"] = new_total
        await cache_service.set_user(user_cache_data, user_id=user_id)

        # Step 5: Broadcast credit update via WebSocket
        try:
            await cache_service.publish_event(
                channel=f"user_updates::{user_id}",
                event_data={
                    "event_for_client": "user_credits_updated",
                    "user_id_uuid": user_id,
                    "payload": {"credits": new_total},
                },
            )
            await manager.broadcast_to_user_specific_event(
                user_id=user_id,
                event_name="user_credits_updated",
                payload={"credits": new_total},
            )
        except Exception as ws_err:
            logger.error(f"WebSocket broadcast error after Apple IAP for user {user_id}: {ws_err}")

        # Step 6: Update server stats
        try:
            server_stats_service = request.app.state.server_stats_service
            if server_stats_service:
                await server_stats_service.record_credit_purchase(credits_to_add)
                await server_stats_service.update_liability(credits_to_add)
                await server_stats_service.increment_json_stat("purchases_by_provider", "apple_iap")
        except Exception as stats_err:
            logger.error(f"Stats update error after Apple IAP: {stats_err}")

        # Step 7: Update tier system
        try:
            payment_datetime = datetime.now(timezone.utc)
            await tier_service.handle_successful_payment(
                user_id=user_id, payment_date=payment_datetime
            )
        except Exception as tier_err:
            logger.error(f"Tier update error after Apple IAP for user {user_id}: {tier_err}")

        # Step 8: Compliance logging
        try:
            ComplianceService.log_financial_transaction(
                user_id=user_id,
                transaction_type="apple_iap_credit_purchase",
                amount=credits_to_add,
                currency="usd",
                status="success",
                details={
                    "apple_transaction_id": tx_data.transaction_id,
                    "apple_original_transaction_id": tx_data.original_transaction_id,
                    "product_id": tx_data.product_id,
                    "environment": tx_data.environment,
                    "storefront": tx_data.storefront,
                    "provider": "apple_iap",
                },
            )
        except Exception as compliance_err:
            logger.error(f"Compliance log error after Apple IAP: {compliance_err}")

        logger.info(
            f"Apple IAP fulfilled: user={user_id}, tx={tx_data.transaction_id}, "
            f"product={tx_data.product_id}, credits={credits_to_add}, new_total={new_total}"
        )

        return AppleVerifyTransactionResponse(
            success=True,
            credits_added=credits_to_add,
            current_credits=new_total,
            message="Credits added successfully",
        )

    except HTTPException:
        raise
    except Exception as e:
        logger.error(
            f"Apple IAP verification error for user {user_id}, tx {tx_data.transaction_id}: {e}",
            exc_info=True,
        )
        raise HTTPException(status_code=500, detail="Internal server error during payment verification")


@router.post("/create-order", response_model=CreateOrderResponse)
@limiter.limit("10/minute")  # Sensitive endpoint - prevent abuse while allowing retries
async def create_payment_order(
    request: Request,
    order_data: CreateOrderRequest,
    current_user: User = Depends(get_current_user),
    payment_service: PaymentService = Depends(get_payment_service),
    encryption_service: EncryptionService = Depends(get_encryption_service),
    cache_service: CacheService = Depends(get_cache_service),
    directus_service: DirectusService = Depends(get_directus_service),
    tier_service: PaymentTierService = Depends(get_payment_tier_service)
):
    # Detect user region — EU27 → regular Stripe; non-EU → Managed Payments
    client_ip = _extract_client_ip(request.headers, request.client.host if request.client else None)
    is_eu = True  # Default to EU for safety (dev / unknown IPs)
    try:
        geo_data = get_geo_data_from_ip(client_ip)
        country_code = geo_data.get("country_code", "")
        is_eu = is_eu_vat_country(country_code)
    except Exception as geo_err:
        logger.warning(f"Failed to detect region for order creation (IP={client_ip}): {geo_err}. Defaulting to EU.")

    # provider_override="stripe" forces EU mode; "managed" forces global mode
    if order_data.provider == "managed":
        is_eu = False
    elif order_data.provider == "stripe":
        is_eu = True

    use_managed_payments = not is_eu
    order_provider_name = "stripe_managed" if use_managed_payments else "stripe"

    # EU threshold guard: block production EU payments if YTD EUR revenue >= 9,900 EUR.
    # Dev/test Stripe runs use test-mode transactions and must not trip the real compliance guard.
    if should_enforce_eu_revenue_threshold(is_eu):
        try:
            cached_revenue = await cache_service.get(EU_REVENUE_CACHE_KEY)
            if cached_revenue is None:
                cached_revenue = await payment_service.provider.get_total_stripe_revenue_eur_cents()
                await cache_service.set(EU_REVENUE_CACHE_KEY, cached_revenue, ttl=EU_REVENUE_CACHE_TTL)
            if cached_revenue >= EU_REVENUE_THRESHOLD_EUR_CENTS:
                logger.warning(
                    f"EU payment blocked for user {current_user.id}: "
                    f"YTD revenue EUR {cached_revenue / 100:.2f} >= threshold "
                    f"EUR {EU_REVENUE_THRESHOLD_EUR_CENTS / 100:.2f}"
                )
                raise HTTPException(
                    status_code=402,
                    detail="eu_payment_threshold_exceeded",
                )
        except HTTPException:
            raise
        except Exception as threshold_err:
            logger.error(f"Error checking EU revenue threshold: {threshold_err}", exc_info=True)
            # Non-fatal: proceed rather than block payments on a monitoring error

    logger.info(
        f"Creating payment order for user {current_user.id} — "
        f"is_eu={is_eu}, use_managed_payments={use_managed_payments}, "
        f"currency={order_data.currency}, credits={order_data.credits_amount}"
    )

    calculated_amount = get_price_for_credits(order_data.credits_amount, order_data.currency)
    if calculated_amount is None:
        logger.error(f"Could not determine price for {order_data.credits_amount} credits in {order_data.currency} for user {current_user.id}.")
        raise HTTPException(status_code=400, detail="Invalid credit amount or currency combination.")
    
    # Convert calculated_amount (in cents) to actual currency amount for tier checking.
    # get_price_for_credits returns amounts in cents (EUR and USD only).
    # Divide by 100 to get the display-unit amount used for tier limit comparisons.
    purchase_amount_for_tier = calculated_amount / 100.0
    
    # Check tier limits before creating order
    # This efficiently checks limits using cached values without querying invoices
    is_allowed, error_message, current_tier, current_spending = await tier_service.check_tier_limit(
        user_id=current_user.id,
        purchase_amount=purchase_amount_for_tier,
        currency=order_data.currency
    )
    
    if not is_allowed:
        logger.warning(
            f"Tier limit check failed for user {current_user.id}: {error_message}"
        )
        raise HTTPException(status_code=403, detail=error_message)
    
    logger.info(
        f"Tier limit check passed for user {current_user.id}: "
        f"tier={current_tier}, current_spending={current_spending:.2f}€, "
        f"purchase={purchase_amount_for_tier:.2f} {order_data.currency.upper()}"
    )
    
    try:
        if not current_user.encrypted_email_address:
            logger.error(f"Missing encrypted_email_address for user {current_user.id}")
            raise HTTPException(status_code=500, detail="User email information unavailable.")
        
        if not order_data.email_encryption_key:
            logger.error(f"Missing email_encryption_key in request for user {current_user.id}")
            raise HTTPException(status_code=400, detail="Email encryption key is required")
            
        try:
            logger.info(f"Using client-provided email encryption key for user {current_user.id}")
            decrypted_email = await encryption_service.decrypt_with_email_key(
                current_user.encrypted_email_address,
                order_data.email_encryption_key
            )
            
            if not decrypted_email:
                logger.error(f"Failed to decrypt email with provided key for user {current_user.id}")
                raise HTTPException(status_code=400, detail="Invalid email encryption key")
                
        except Exception as e:
            logger.error(f"Error decrypting email for user {current_user.id}: {str(e)}")
            raise HTTPException(status_code=500, detail="Failed to decrypt user email")

        # CRITICAL: Get or create Stripe customer before creating PaymentIntent
        # Stripe requires a customer when using setup_future_usage to save payment methods
        # Check if user already has a Stripe customer ID
        stripe_customer_id = current_user.stripe_customer_id if hasattr(current_user, 'stripe_customer_id') else None

        embed_origin = request.headers.get("Origin") or request.headers.get("Referer")

        order_response = await payment_service.create_order(
            amount=calculated_amount,
            currency=order_data.currency,
            email=decrypted_email,
            credits_amount=order_data.credits_amount,
            customer_id=stripe_customer_id,
            is_eu=is_eu,
            embed_origin=embed_origin,
            return_url=order_data.return_url,
            use_global_pricing=use_managed_payments,
        )
        
        # CRITICAL: Always save the customer_id if user doesn't have one in their profile
        # The create_order method always returns customer_id (either existing or newly created)
        # If the user profile doesn't have stripe_customer_id, we must save it so future payments can use it
        # This is essential for the payment method listing feature to work
        if order_response and order_response.get('customer_id'):
            returned_customer_id = order_response.get('customer_id')
            
            # Only save if user doesn't have one OR if it's different (shouldn't happen, but handle edge case)
            if not stripe_customer_id or stripe_customer_id != returned_customer_id:
                if not stripe_customer_id:
                    logger.info(f"User {current_user.id} has no Stripe customer ID. Saving customer {returned_customer_id} from order response.")
                else:
                    logger.warning(f"User {current_user.id} has different customer ID ({stripe_customer_id}) than returned ({returned_customer_id}). Updating to returned ID.")
                
                # Save customer ID to user profile (cache-first strategy)
                # This ensures the customer ID is persisted even if it was created in a previous session
                await directus_service.update_user(
                    current_user.id,
                    {"stripe_customer_id": returned_customer_id}
                )
                # Also update cache
                try:
                    await cache_service.update_user(current_user.id, {"stripe_customer_id": returned_customer_id})
                    logger.info(f"Successfully saved Stripe customer {returned_customer_id} to cache for user {current_user.id}")
                except Exception as cache_error:
                    logger.warning(f"Failed to update cache with customer ID: {cache_error}")
            else:
                logger.debug(f"User {current_user.id} already has correct Stripe customer ID: {stripe_customer_id}")

        if not order_response:
            logger.error(f"Failed to create order with {payment_service.provider_name} for user {current_user.id}.")
            raise HTTPException(status_code=502, detail="Failed to initiate payment with provider.")

        order_id = order_response.get("id")
        if not order_id:
            logger.error(f"Order response from {payment_service.provider_name} missing 'id' for user {current_user.id}.")
            raise HTTPException(status_code=502, detail="Failed to get order ID from payment provider.")

        # Cache the order — CRITICAL: webhook processing depends on finding this
        cache_success = await cache_service.set_order(
            order_id=order_id,
            user_id=current_user.id,
            credits_amount=order_data.credits_amount,
            status="created",
            ttl=86400 if use_managed_payments else 3600,
            email_encryption_key=order_data.email_encryption_key,
            currency=order_data.currency,
            provider=order_provider_name,
        )
        await BillingProfileService(directus_service, encryption_service).save_order_context(
            order_id=order_id,
            owner_kind="personal",
            owner_id=current_user.id,
            actor_user_id=current_user.id,
            credits_amount=order_data.credits_amount,
            currency=order_data.currency,
            provider=order_provider_name,
            vault_key_id=current_user.vault_key_id,
            email_encryption_key=order_data.email_encryption_key,
            buyer_address=order_data.buyer_address.model_dump(exclude_none=True) if order_data.buyer_address else None,
            use_saved_address="buyer_address" not in order_data.model_fields_set,
        )
        
        if not cache_success:
            logger.error(f"CRITICAL: Failed to cache order {order_id} for user {current_user.id}. Webhook processing will fail!")
            # Don't fail the request - payment was created successfully
            # But log the error so we can investigate cache issues

        response_data = {
            "provider": order_provider_name,
            "order_id": order_id,
            "client_secret": order_response.get("client_secret"),
            "checkout_url": order_response.get("checkout_url"),
            "use_checkout": use_managed_payments,
        }

        return CreateOrderResponse(**response_data)

    except HTTPException as e:
        raise e
    except Exception as e:
        logger.error(f"Error creating payment order for user {current_user.id}: {str(e)}", exc_info=True)
        raise HTTPException(status_code=500, detail="Internal server error during payment initiation.")

@router.post("/create-support-order", response_model=CreateOrderResponse)
@limiter.limit("5/minute")  # Lower rate limit for support contributions
async def create_support_order(
    request: Request,
    order_data: CreateSupportOrderRequest,
    payment_service: PaymentService = Depends(get_payment_service),
    encryption_service: EncryptionService = Depends(get_encryption_service),
    cache_service: CacheService = Depends(get_cache_service),
    directus_service: DirectusService = Depends(get_directus_service),
    compliance_service: ComplianceService = Depends(get_compliance_service),
    current_user: Optional[User] = Depends(get_current_user_optional)  # Support for non-authenticated users
):
    """Create a payment order for supporter contributions (one-time or recurring)."""

    # Support payments are independent of user accounts.
    # Always use the plaintext email provided by the client.
    email = (order_data.support_email or "").strip()
    if not email:
        raise HTTPException(status_code=400, detail="Email is required for support contributions")

    # Validate amount (minimum support amount)
    min_amount = 100 if order_data.currency.lower() in ['eur', 'usd', 'gbp'] else 100  # 1.00 minimum
    if order_data.amount < min_amount:
        raise HTTPException(status_code=400, detail=f"Minimum support amount is {min_amount/100:.2f} {order_data.currency.upper()}")

    try:
        logger.info(
            f"Creating support order - Amount: {order_data.amount} {order_data.currency}, "
            f"Email: provided, Recurring: {order_data.is_recurring}"
        )

        # Create the support order through payment service
        order_response = await payment_service.create_support_order(
            amount=order_data.amount,
            currency=order_data.currency,
            email=email,
            is_recurring=order_data.is_recurring,
            user_id=None
        )

        if not order_response:
            logger.error("Failed to create support order - no response from payment service")
            raise HTTPException(status_code=500, detail="Failed to create support order. Please check your payment details and try again.")

        order_id = order_response.get("order_id")
        if order_id:
            logger.info(f"Created support order {order_id}")

        # Cache support orders so the webhook can generate a receipt/invoice and send email reliably.
        # Support orders can be guest checkouts (no user_id) and do not have credits_amount.
        try:
            cache_success = await cache_service.set_support_order(
                order_id=order_id,
                status="created",
                ttl=3600,  # 1 hour TTL to tolerate webhook delivery delays/retries
                amount=order_data.amount,
                currency=order_data.currency,
                support_email=email,
                user_id=None,
                email_encryption_key=None,
                is_recurring=order_data.is_recurring,
            )
            if not cache_success:
                logger.error(
                    f"CRITICAL: Failed to cache support order {order_id}. "
                    f"Webhook-based receipt/email may not run."
                )
        except Exception as cache_err:
            logger.error(f"Error caching support order {order_id}: {cache_err}", exc_info=True)

        response_data = {
            "provider": payment_service.provider_name,
            "order_id": order_id,
            "client_secret": order_response.get("client_secret")  # For Stripe
        }

        # Add customer portal URL for recurring payments (Stripe subscriptions)
        if order_response.get("customer_portal_url"):
            response_data["customer_portal_url"] = order_response.get("customer_portal_url")

        return CreateOrderResponse(**response_data)

    except HTTPException as e:
        raise e
    except Exception as e:
        logger.error(f"Error creating support order: {str(e)}", exc_info=True)
        raise HTTPException(status_code=500, detail="Internal server error during support payment initiation.")

# ──────────────────────────────────────────────────────────────────────
# SEPA Bank Transfer endpoints
# ──────────────────────────────────────────────────────────────────────

class CreateBankTransferOrderRequest(BaseModel):
    credits_amount: int
    currency: str = "eur"
    email_encryption_key: str  # Stored with the order; needed when transfer arrives 1-2 days later
    is_signup: bool = False    # True when called from the signup payment step → triggers reminder email
    is_gift_card: bool = False # True when the transfer should create a gift card instead of buyer credits
    buyer_address: Optional[BuyerAddress] = None


class CreateBankTransferOrderResponse(BaseModel):
    order_id: str
    reference: str              # Structured reference user must include in the transfer
    iban: str
    bic: str
    bank_name: str
    account_holder_name: str    # Legal account holder name (required for SEPA transfers)
    account_holder_address_line1: str = ""
    account_holder_address_line2: str = ""
    account_holder_postal_code: str = ""
    account_holder_city: str = ""
    account_holder_country: str = ""
    amount_eur: str             # Display amount (e.g. "100.00")
    credits_amount: int
    expires_at: str             # ISO datetime


class CreateSupportBankTransferRequest(BaseModel):
    amount: int             # Amount in cents
    currency: str = "eur"
    support_email: str      # Plaintext email (same as existing support flow)


class BankTransferStatusResponse(BaseModel):
    order_id: str
    status: str             # pending / completed / expired / admin_review
    credits_amount: int
    amount_eur: str
    reference: str
    expires_at: str
    created_at: str


class GiftCardBankTransferStatusResponse(BankTransferStatusResponse):
    gift_card_code: Optional[str] = None


class PendingBankTransferSummary(BaseModel):
    order_id: str
    credits_amount: int
    amount_eur: str
    reference: str
    status: str
    expires_at: str


@router.post("/create-bank-transfer-order", response_model=CreateBankTransferOrderResponse)
@limiter.limit("5/hour")
async def create_bank_transfer_order(
    request: Request,
    order_data: CreateBankTransferOrderRequest,
    _official_cloud: None = Depends(_require_official_cloud),
    payment_service: PaymentService = Depends(get_payment_service),
    cache_service: CacheService = Depends(get_cache_service),
    directus_service: DirectusService = Depends(get_directus_service),
    encryption_service: EncryptionService = Depends(get_encryption_service),
    current_user: User = Depends(get_current_user),
):
    """
    Create a pending SEPA bank transfer order.

    Returns the company's bank details (IBAN, BIC) and a structured reference
    that the user must include in their bank transfer. When the transfer is
    received (detected via Revolut Business webhook), credits are applied
    automatically or a gift card is created, depending on the order type.

    SEPA bank transfers bypass the payment tier system entirely — they are
    available to all users regardless of tier, including Tier 0.
    """
    import uuid

    _require_official_cloud(request)

    # Validate bank transfer is available
    if not payment_service.is_bank_transfer_available:
        raise HTTPException(
            status_code=503,
            detail="Bank transfer payments are currently unavailable. Please try card payment instead."
        )

    # Validate currency — SEPA is EUR only
    if order_data.currency.lower() != "eur":
        raise HTTPException(
            status_code=400,
            detail="Bank transfers are only available in EUR (SEPA)."
        )

    # Validate credits amount exists in pricing tiers
    price_cents = get_price_for_credits(order_data.credits_amount, "eur")
    if price_cents is None:
        raise HTTPException(
            status_code=400,
            detail=f"No pricing tier found for {order_data.credits_amount} credits."
        )

    # Validate email encryption key
    if not order_data.email_encryption_key:
        raise HTTPException(
            status_code=400,
            detail="Email encryption key is required for bank transfer orders."
        )

    order_type = "gift_card_purchase" if order_data.is_gift_card else "credit_purchase"

    # Check for existing pending order for same user + same credits amount + order type → return it (idempotent)
    existing_orders = await cache_service.get_user_pending_bank_transfers(str(current_user.id))
    for existing in existing_orders:
        if existing.get("credits_amount") == order_data.credits_amount and existing.get("order_type", "credit_purchase") == order_type:
            bank_details = payment_service.get_bank_transfer_details()
            logger.info(
                f"Returning existing pending bank transfer {existing['order_id']} "
                f"for user {current_user.id} ({order_type})"
            )
            return CreateBankTransferOrderResponse(
                order_id=existing["order_id"],
                reference=existing["reference"],
                iban=bank_details["iban"],
                bic=bank_details["bic"],
                bank_name=bank_details["bank_name"],
                account_holder_name=bank_details.get("account_holder_name", ""),
                account_holder_address_line1=bank_details.get("account_holder_address_line1", ""),
                account_holder_address_line2=bank_details.get("account_holder_address_line2", ""),
                account_holder_postal_code=bank_details.get("account_holder_postal_code", ""),
                account_holder_city=bank_details.get("account_holder_city", ""),
                account_holder_country=bank_details.get("account_holder_country", ""),
                amount_eur=f"{price_cents / 100:.2f}",
                credits_amount=order_data.credits_amount,
                expires_at=existing.get("expires_at", ""),
            )

    # Generate order ID and structured reference
    order_id = f"bt_{uuid.uuid4().hex[:16]}"
    # Reference format: OM-{account_id_prefix}-{order_id_short}
    # Short enough to fit in SEPA remittance info (max 140 chars)
    account_id = str(current_user.account_id) if hasattr(current_user, "account_id") else str(current_user.id)[:8]
    reference = generate_bank_transfer_reference("OM", account_id, middle_length=len(account_id))

    expires_at = (datetime.now(timezone.utc) + timedelta(days=7)).isoformat()
    created_at = datetime.now(timezone.utc).isoformat()

    try:
        # Save to Directus (durable store)
        directus_record = await directus_service.create_item(
            "pending_bank_transfers",
            {
                "order_id": order_id,
                "user_id": str(current_user.id),
                "credits_amount": order_data.credits_amount,
                "amount_expected_cents": price_cents,
                "currency": "eur",
                "reference": reference,
                "status": "pending",
                "order_type": order_type,
                "created_at": created_at,
                "expires_at": expires_at,
                "email_encryption_key": order_data.email_encryption_key,
            }
        )

        if not directus_record:
            logger.error(f"Failed to create pending_bank_transfers record for user {current_user.id}")
            raise HTTPException(status_code=500, detail="Failed to create bank transfer order.")

        # Cache in Redis for fast webhook matching
        await cache_service.set_bank_transfer_order(
            order_id=order_id,
            user_id=str(current_user.id),
            credits_amount=order_data.credits_amount,
            amount_expected_cents=price_cents,
            reference=reference,
            currency="eur",
            email_encryption_key=order_data.email_encryption_key,
            order_type=order_type,
            expires_at=expires_at,
        )
        await BillingProfileService(directus_service, encryption_service).save_order_context(
            order_id=order_id,
            owner_kind="personal",
            owner_id=current_user.id,
            actor_user_id=current_user.id,
            credits_amount=order_data.credits_amount,
            currency="eur",
            provider="bank_transfer",
            vault_key_id=current_user.vault_key_id,
            email_encryption_key=order_data.email_encryption_key,
            buyer_address=order_data.buyer_address.model_dump(exclude_none=True) if order_data.buyer_address else None,
            use_saved_address="buyer_address" not in order_data.model_fields_set,
            is_gift_card=order_data.is_gift_card,
        )

        bank_details = payment_service.get_bank_transfer_details()
        logger.info(
            f"Created bank transfer order {order_id} for user {current_user.id}: "
            f"{order_data.credits_amount} credits, €{price_cents / 100:.2f}, ref={reference}, type={order_type}"
        )

        # If called from signup, dispatch a reminder email with the bank transfer details
        # so the user has them even if they forget to note them during signup.
        if order_data.is_signup:
            try:
                app.send_task(
                    name="app.tasks.email_tasks.bank_transfer_reminder_email_task.send_bank_transfer_reminder",
                    kwargs={
                        "user_id": str(current_user.id),
                        "order_id": order_id,
                        "email_encryption_key": order_data.email_encryption_key,
                        "iban": bank_details["iban"],
                        "bic": bank_details["bic"],
                        "account_holder_name": bank_details.get("account_holder_name", ""),
                        "account_holder_address_line1": bank_details.get("account_holder_address_line1", ""),
                        "account_holder_address_line2": bank_details.get("account_holder_address_line2", ""),
                        "account_holder_postal_code": bank_details.get("account_holder_postal_code", ""),
                        "account_holder_city": bank_details.get("account_holder_city", ""),
                        "account_holder_country": bank_details.get("account_holder_country", ""),
                        "bank_name": bank_details["bank_name"],
                        "amount_eur": f"{price_cents / 100:.2f}",
                        "credits_amount": order_data.credits_amount,
                        "reference": reference,
                        "expires_at": expires_at,
                        # sender_email resolved inside the task via SecretsManager
                    },
                    queue="email",
                )
                logger.info(f"Dispatched bank transfer reminder email for signup order {order_id}")
            except Exception as email_err:
                logger.error(f"Failed to dispatch bank transfer reminder email: {email_err}")

        return CreateBankTransferOrderResponse(
            order_id=order_id,
            reference=reference,
            iban=bank_details["iban"],
            bic=bank_details["bic"],
            bank_name=bank_details["bank_name"],
            account_holder_name=bank_details.get("account_holder_name", ""),
            account_holder_address_line1=bank_details.get("account_holder_address_line1", ""),
            account_holder_address_line2=bank_details.get("account_holder_address_line2", ""),
            account_holder_postal_code=bank_details.get("account_holder_postal_code", ""),
            account_holder_city=bank_details.get("account_holder_city", ""),
            account_holder_country=bank_details.get("account_holder_country", ""),
            amount_eur=f"{price_cents / 100:.2f}",
            credits_amount=order_data.credits_amount,
            expires_at=expires_at,
        )

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error creating bank transfer order for user {current_user.id}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Internal server error creating bank transfer order.")


@router.post("/create-gift-card-bank-transfer-order", response_model=CreateBankTransferOrderResponse)
@limiter.limit("5/hour")
async def create_gift_card_bank_transfer_order(
    request: Request,
    order_data: CreateBankTransferOrderRequest,
    _official_cloud: None = Depends(_require_official_cloud),
    payment_service: PaymentService = Depends(get_payment_service),
    cache_service: CacheService = Depends(get_cache_service),
    directus_service: DirectusService = Depends(get_directus_service),
    encryption_service: EncryptionService = Depends(get_encryption_service),
    current_user: User = Depends(get_current_user),
):
    """Create a pending bank transfer order for a gift-card purchase."""
    _require_official_cloud(request)
    gift_card_order_data = order_data.model_copy(update={"is_gift_card": True, "is_signup": False})
    return await create_bank_transfer_order(
        request=request,
        order_data=gift_card_order_data,
        payment_service=payment_service,
        cache_service=cache_service,
        directus_service=directus_service,
        encryption_service=encryption_service,
        current_user=current_user,
    )


@router.post("/create-support-bank-transfer-order", response_model=CreateBankTransferOrderResponse)
@limiter.limit("5/hour")
async def create_support_bank_transfer_order(
    request: Request,
    order_data: CreateSupportBankTransferRequest,
    _official_cloud: None = Depends(_require_official_cloud),
    payment_service: PaymentService = Depends(get_payment_service),
    cache_service: CacheService = Depends(get_cache_service),
    directus_service: DirectusService = Depends(get_directus_service),
    current_user: Optional[User] = Depends(get_current_user_optional),
):
    """
    Create a pending bank transfer order for a one-time support contribution.

    Similar to create-bank-transfer-order but:
    - Auth is optional (guest contributions allowed)
    - No credits are granted — this is a support contribution
    - Uses support_email (plaintext) instead of email_encryption_key
    """
    import uuid

    _require_official_cloud(request)

    if not payment_service.is_bank_transfer_available:
        raise HTTPException(
            status_code=503,
            detail="Bank transfer payments are currently unavailable."
        )

    if order_data.currency.lower() != "eur":
        raise HTTPException(status_code=400, detail="Bank transfers are only available in EUR (SEPA).")

    email = (order_data.support_email or "").strip()
    if not email:
        raise HTTPException(status_code=400, detail="Email is required for support contributions.")

    min_amount = 100  # €1.00 minimum
    if order_data.amount < min_amount:
        raise HTTPException(status_code=400, detail=f"Minimum support amount is €{min_amount / 100:.2f}")

    order_id = f"bt_{uuid.uuid4().hex[:16]}"
    user_id = str(current_user.id) if current_user else "guest"
    reference = generate_bank_transfer_reference("OM", "SUP")

    expires_at = (datetime.now(timezone.utc) + timedelta(days=7)).isoformat()
    created_at = datetime.now(timezone.utc).isoformat()

    try:
        directus_record = await directus_service.create_item(
            "pending_bank_transfers",
            {
                "order_id": order_id,
                "user_id": user_id,
                "credits_amount": 0,
                "amount_expected_cents": order_data.amount,
                "currency": "eur",
                "reference": reference,
                "status": "pending",
                "order_type": "support_contribution",
                "created_at": created_at,
                "expires_at": expires_at,
                "support_email": email,
            }
        )

        if not directus_record:
            raise HTTPException(status_code=500, detail="Failed to create support bank transfer order.")

        await cache_service.set_bank_transfer_order(
            order_id=order_id,
            user_id=user_id,
            credits_amount=0,
            amount_expected_cents=order_data.amount,
            reference=reference,
            currency="eur",
            order_type="support_contribution",
            support_email=email,
            expires_at=expires_at,
        )

        bank_details = payment_service.get_bank_transfer_details()
        logger.info(f"Created support bank transfer order {order_id}: €{order_data.amount / 100:.2f}, ref={reference}")

        return CreateBankTransferOrderResponse(
            order_id=order_id,
            reference=reference,
            iban=bank_details["iban"],
            bic=bank_details["bic"],
            bank_name=bank_details["bank_name"],
            account_holder_name=bank_details.get("account_holder_name", ""),
            account_holder_address_line1=bank_details.get("account_holder_address_line1", ""),
            account_holder_address_line2=bank_details.get("account_holder_address_line2", ""),
            account_holder_postal_code=bank_details.get("account_holder_postal_code", ""),
            account_holder_city=bank_details.get("account_holder_city", ""),
            account_holder_country=bank_details.get("account_holder_country", ""),
            amount_eur=f"{order_data.amount / 100:.2f}",
            credits_amount=0,
            expires_at=expires_at,
        )

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error creating support bank transfer order: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Internal server error.")


@router.get("/bank-transfer-status/{order_id}", response_model=BankTransferStatusResponse)
@limiter.limit("30/minute")
async def get_bank_transfer_status(
    request: Request,
    order_id: str,
    _official_cloud: None = Depends(_require_official_cloud),
    cache_service: CacheService = Depends(get_cache_service),
    directus_service: DirectusService = Depends(get_directus_service),
    current_user: User = Depends(get_current_user),
):
    """Get the current status of a pending bank transfer order."""
    _require_official_cloud(request)

    # Try cache first, fall back to Directus
    order = await cache_service.get_bank_transfer_by_order_id(order_id)

    if not order:
        # Cache miss — query Directus
        results = await directus_service.get_items(
            "pending_bank_transfers",
            params={"filter[order_id][_eq]": order_id, "limit": 1}
        )
        if results:
            order = results[0]

    if not order:
        raise HTTPException(status_code=404, detail="Bank transfer order not found.")

    # Security: ensure the order belongs to the requesting user
    if order.get("user_id") != str(current_user.id):
        raise HTTPException(status_code=404, detail="Bank transfer order not found.")

    amount_cents = order.get("amount_expected_cents", 0)
    return BankTransferStatusResponse(
        order_id=order.get("order_id", order_id),
        status=order.get("status", "pending"),
        credits_amount=order.get("credits_amount", 0),
        amount_eur=f"{amount_cents / 100:.2f}",
        reference=order.get("reference", ""),
        expires_at=order.get("expires_at", ""),
        created_at=order.get("created_at", ""),
    )


@router.get("/gift-card-purchase-status/{order_id}", response_model=GiftCardBankTransferStatusResponse)
@limiter.limit("30/minute")
async def get_gift_card_purchase_status(
    request: Request,
    order_id: str,
    _official_cloud: None = Depends(_require_official_cloud),
    cache_service: CacheService = Depends(get_cache_service),
    directus_service: DirectusService = Depends(get_directus_service),
    current_user: User = Depends(get_current_user),
):
    """Get status for a gift-card bank-transfer purchase."""
    _require_official_cloud(request)
    order = await cache_service.get_bank_transfer_by_order_id(order_id)

    if not order:
        results = await directus_service.get_items(
            "pending_bank_transfers",
            params={"filter[order_id][_eq]": order_id, "limit": 1}
        )
        if results:
            order = results[0]

    if not order:
        raise HTTPException(status_code=404, detail="Gift card purchase order not found.")
    if order.get("user_id") != str(current_user.id):
        raise HTTPException(status_code=404, detail="Gift card purchase order not found.")
    if order.get("order_type") != "gift_card_purchase":
        raise HTTPException(status_code=404, detail="Gift card purchase order not found.")

    amount_cents = order.get("amount_expected_cents", 0)
    status = order.get("status", "pending")
    return GiftCardBankTransferStatusResponse(
        order_id=order.get("order_id", order_id),
        status=status,
        credits_amount=order.get("credits_amount", 0),
        amount_eur=f"{amount_cents / 100:.2f}",
        reference=order.get("reference", ""),
        expires_at=order.get("expires_at", ""),
        created_at=order.get("created_at", ""),
        gift_card_code=order.get("gift_card_code") if status == "completed" else None,
    )


@router.get("/bank-transfer-pending", response_model=List[PendingBankTransferSummary])
@limiter.limit("30/minute")
async def get_pending_bank_transfers(
    request: Request,
    _official_cloud: None = Depends(_require_official_cloud),
    cache_service: CacheService = Depends(get_cache_service),
    directus_service: DirectusService = Depends(get_directus_service),
    current_user: User = Depends(get_current_user),
):
    """Get all pending bank transfer orders for the current user."""
    _require_official_cloud(request)

    # Try cache first
    pending = await cache_service.get_user_pending_bank_transfers(str(current_user.id))

    if not pending:
        # Cache miss — query Directus for pending orders
        results = await directus_service.get_items(
            "pending_bank_transfers",
            params={
                "filter[user_id][_eq]": str(current_user.id),
                "filter[status][_eq]": "pending",
                "sort": "-created_at",
                "limit": 10,
            }
        )
        pending = results or []

    return [
        PendingBankTransferSummary(
            order_id=o.get("order_id", ""),
            credits_amount=o.get("credits_amount", 0),
            amount_eur=f"{o.get('amount_expected_cents', 0) / 100:.2f}",
            reference=o.get("reference", ""),
            status=o.get("status", "pending"),
            expires_at=o.get("expires_at", ""),
        )
        for o in pending
    ]


async def _dispatch_purchase_invoice_from_context(
    *,
    order_id: str,
    context: Dict[str, Any],
    credits: int,
    provider: str,
    directus_service: DirectusService,
    encryption_service: EncryptionService,
    secrets_manager: SecretsManager,
    provider_order_id: str | None = None,
) -> None:
    """Retry-safe invoice dispatch after settlement; never changes credit balances."""
    if context.get("invoice_dispatched_at"):
        return
    invoice_rows = await directus_service.get_items(
        "invoices",
        params={"filter": {"order_id": {"_eq": order_id}}, "limit": 1},
        no_cache=True, admin_required=True,
    )
    profiles = BillingProfileService(directus_service, encryption_service)
    if invoice_rows:
        await profiles.mark_invoice_dispatched(context)
        return
    requested_at = context.get("invoice_dispatch_requested_at")
    if requested_at:
        try:
            requested_time = datetime.fromisoformat(str(requested_at).replace("Z", "+00:00"))
            if datetime.now(timezone.utc) - requested_time < timedelta(minutes=30):
                return
        except ValueError:
            pass
    sender_path = "kv/data/providers/invoice_sender"
    async def sender(key: str) -> str | None:
        return await secrets_manager.get_secret(secret_path=sender_path, secret_key=key)
    app.send_task(
        name="app.tasks.email_tasks.purchase_confirmation_email_task.process_invoice_and_send_email",
        kwargs={
            "order_id": order_id,
            "user_id": context["actor_user_id"],
            "credits_purchased": credits,
            "sender_addressline1": await sender("addressline1"),
            "sender_addressline2": await sender("addressline2"),
            "sender_addressline3": await sender("addressline3"),
            "sender_country": await sender("country"),
            "sender_email": await sender("email") or "support@openmates.org",
            "sender_vat": await sender("vat"),
            "email_encryption_key": await profiles.get_order_email_key(context),
            "is_auto_topup": provider in {"team_auto_topup", "team_monthly"},
            "provider": ("stripe_invoice" if order_id.startswith("in_") else "stripe") if provider in {"team_auto_topup", "team_monthly"} else provider,
            "provider_order_id": provider_order_id,
        },
        queue="email",
    )
    await profiles.mark_invoice_dispatch_requested(context)


async def _settle_team_card_order(
    *,
    order_id: str,
    context: Dict[str, Any],
    credits: int,
    provider: str,
    directus_service: DirectusService,
    encryption_service: EncryptionService,
    secrets_manager: SecretsManager,
    cache_service: CacheService,
    provider_order_id: str | None,
) -> Dict[str, str]:
    from backend.core.api.app.services.team_billing_service import TeamBillingService
    from backend.core.api.app.services.directus.team_methods import hash_id

    team_id = context["owner_id"]
    if hash_id(team_id) != context["owner_hash"]:
        raise RuntimeError("Team order owner mismatch")
    settlement = await begin_purchase_settlement(
        directus_service, settlement_key=f"stripe:{order_id}", provider=provider,
        purchase_type="team_credit_purchase", credits_sold=credits,
    )
    event_id = f"stripe:{order_id}"
    events = await directus_service.get_items(
        "team_credit_events",
        params={"filter": {"event_id": {"_eq": event_id}, "hashed_team_id": {"_eq": context["owner_hash"]}}, "limit": 1},
        no_cache=True, admin_required=True,
    )
    newly_credited = not events
    if newly_credited:
        if settlement.get("state") == "completed":
            raise RuntimeError("Team settlement completed without credit event")
        await TeamBillingService(directus_service).add_credits(
            team_id=team_id, actor_user_id=context["actor_user_id"],
            event_id=event_id, credits=credits, event_type="purchase",
            _verified_paid_settlement=True,
        )
    await complete_purchase_settlement(directus_service, settlement)
    await cache_service.update_order_status(order_id, "completed")
    if newly_credited:
        await _publish_team_payment_event(cache_service, context, order_id, credits)
    await _dispatch_purchase_invoice_from_context(
        order_id=order_id, context=context, credits=credits, provider=provider,
        directus_service=directus_service, encryption_service=encryption_service,
        secrets_manager=secrets_manager, provider_order_id=provider_order_id,
    )
    return {"status": "team_payment_completed"}


async def _settle_team_monthly_invoice(
    *,
    invoice: Dict[str, Any],
    profile: Dict[str, Any],
    directus_service: DirectusService,
    encryption_service: EncryptionService,
    secrets_manager: SecretsManager,
    cache_service: CacheService,
) -> Dict[str, str]:
    """Settle one paid Stripe subscription invoice into its Team credit ledger."""
    from backend.core.api.app.services.team_billing_service import TeamBillingService

    invoice_id = str(invoice.get("id") or "")
    if "amount_paid" in invoice and int(invoice.get("amount_paid") or 0) <= 0:
        return {"status": "team_subscription_invoice_without_payment"}
    team_id = profile.get("owner_id")
    payer_id = profile.get("monthly_payer_user_id")
    key_id = profile.get("monthly_email_vault_key_id")
    credits = int(profile.get("monthly_subscription_credits") or 0) + int(profile.get("monthly_subscription_bonus_credits") or 0)
    if not invoice_id or not team_id or not payer_id or not key_id or credits <= 0 or hashlib.sha256(team_id.encode()).hexdigest() != profile.get("owner_hash"):
        raise HTTPException(status_code=500, detail="Team subscription profile incomplete")
    payment_intent = invoice.get("payment_intent")
    if not payment_intent:
        for invoice_payment in (invoice.get("payments") or {}).get("data", []):
            payment = invoice_payment.get("payment") or {}
            if payment.get("type") == "payment_intent" and payment.get("payment_intent"):
                payment_intent = payment["payment_intent"]
                break
    order_id = payment_intent.get("id") if isinstance(payment_intent, dict) else payment_intent
    order_id = str(order_id or invoice_id)
    settlement = await begin_purchase_settlement(
        directus_service,
        settlement_key=f"stripe_subscription:{invoice_id}",
        provider="stripe",
        purchase_type="team_subscription_renewal",
        credits_sold=credits,
    )
    event_id = f"stripe-subscription:{invoice_id}"
    events = await directus_service.get_items(
        "team_credit_events",
        params={"filter": {"event_id": {"_eq": event_id}, "hashed_team_id": {"_eq": profile["owner_hash"]}}, "limit": 1},
        no_cache=True, admin_required=True,
    )
    newly_credited = not events
    if newly_credited:
        if settlement.get("state") == "completed":
            raise RuntimeError("Team subscription settlement completed without credit event")
        await TeamBillingService(directus_service).add_credits(
            team_id=team_id, actor_user_id=payer_id, event_id=event_id,
            credits=credits, event_type="purchase", _verified_paid_settlement=True,
        )
    await complete_purchase_settlement(directus_service, settlement)
    if newly_credited:
        await _publish_team_payment_event(cache_service, profile, order_id, credits)
    profiles = BillingProfileService(directus_service, encryption_service)
    context = await profiles.get_order_context(order_id)
    if not context:
        setup_context = profile.get("_subscription_setup_context") or (
            await profiles.get_order_context(profile.get("monthly_setup_order_id") or "")
        )
        setup_address = await profiles.get_order_address(setup_context) if setup_context else None
        setup_email = await profiles.get_order_payer_email(setup_context) if setup_context else None
        await profiles.save_order_context(
            order_id=order_id, owner_kind="team", owner_id=team_id, actor_user_id=payer_id,
            credits_amount=credits, currency=profile.get("monthly_subscription_currency") or invoice.get("currency") or "eur",
            provider="team_monthly", vault_key_id=key_id, email_encryption_key=None,
            buyer_address=setup_address if invoice.get("billing_reason") == "subscription_create" else None,
            use_saved_address=invoice.get("billing_reason") != "subscription_create" or not bool(setup_context),
            payer_email=setup_email,
        )
        context = await profiles.get_order_context(order_id)
    if context.get("owner_hash") != profile["owner_hash"]:
        raise RuntimeError("Team subscription invoice context mismatch")
    await _dispatch_purchase_invoice_from_context(
        order_id=order_id, context=context, credits=credits, provider="team_monthly",
        directus_service=directus_service, encryption_service=encryption_service,
        secrets_manager=secrets_manager,
    )
    return {"status": "team_subscription_invoice_completed"}


async def _publish_team_payment_event(
    cache_service: CacheService, owner: Dict[str, Any], order_id: str, credits: int
) -> None:
    """Notify the payer with a Team-specific event that cannot update Personal credits."""
    user_id = owner.get("actor_user_id") or owner.get("monthly_payer_user_id")
    if not user_id:
        return
    payload = {
        "billing_context": "team", "hashed_team_id": owner["owner_hash"],
        "team_id": owner["owner_id"], "order_id": order_id,
        "credits_purchased": credits,
    }
    try:
        await cache_service.publish_event(
            channel=f"user_updates::{user_id}",
            event_data={"event_for_client": "team_payment_completed", "user_id_uuid": user_id, "payload": payload},
        )
        await manager.broadcast_to_user_specific_event(
            user_id=user_id, event_name="team_payment_completed", payload=payload,
        )
    except Exception as exc:
        logger.warning("Team payment event failed for %s: %s", order_id, exc)


@router.post("/webhook", status_code=200)
# Note: Webhook endpoint is called by payment providers (Stripe/Revolut Business)
# Rate limiting is handled by signature verification - providers have their own rate limits
# We don't apply strict rate limits here to avoid blocking legitimate webhook deliveries
# Security is ensured through signature verification in verify_and_parse_webhook
async def payment_webhook(
    request: Request,
    payment_service: PaymentService = Depends(get_payment_service),
    directus_service: DirectusService = Depends(get_directus_service),
    cache_service: CacheService = Depends(get_cache_service),
    encryption_service: EncryptionService = Depends(get_encryption_service),
    secrets_manager: SecretsManager = Depends(get_secrets_manager),
    tier_service: PaymentTierService = Depends(get_payment_tier_service)
):
    payload_bytes = await request.body()
    
    # Differentiate webhooks by headers
    provider_name = None
    sig_header = None

    if "Stripe-Signature" in request.headers:
        provider_name = "stripe"
        sig_header = request.headers.get("Stripe-Signature")
    elif "Revolut-Signature" in request.headers:
        # Revolut Business uses HMAC-SHA256 with headers:
        #   Revolut-Request-Timestamp, Revolut-Signature
        provider_name = "revolut_business"
        sig_header = request.headers.get("Revolut-Signature")
    else:
        logger.warning("Webhook received without a recognizable signature header.")
        raise HTTPException(status_code=400, detail="Missing or unsupported signature header")

    logger.info(f"Received {provider_name} webhook.")

    if not sig_header:
        logger.warning(f"Missing {provider_name.capitalize()}-Signature header in webhook request.")
        raise HTTPException(status_code=400, detail="Missing signature")

    try:
        # Verify and parse the webhook payload using the correct provider
        if provider_name == "stripe":
            event_payload = await payment_service.verify_and_parse_webhook(
                payload_bytes, sig_header
            )
        elif provider_name == "revolut_business":
            # Revolut Business uses HMAC-SHA256 — needs timestamp + signature headers
            timestamp_header = request.headers.get("Revolut-Request-Timestamp")
            event_payload = await payment_service.verify_revolut_business_webhook(
                payload_bytes, timestamp_header, sig_header
            )
        else:
            event_payload = None

        if event_payload is None: # If verification or parsing failed
            raise HTTPException(status_code=400, detail="Invalid signature or unparseable payload")

        if provider_name == "stripe":
            event_type = event_payload.get("type")
        elif provider_name == "revolut_business":
            # Revolut Business event structure: {"event": "TransactionCreated", "data": {...}}
            event_type = event_payload.get("event")
        else:
            event_type = event_payload.get("event")

        # Normalize event type and get order ID
        webhook_order_id = None
        if provider_name == "stripe":
            # For Stripe, the PaymentIntent ID is in event.data.object.id
            if event_type.startswith("payment_intent."):
                webhook_order_id = event_payload.get("data", {}).get("object", {}).get("id")
            elif event_type in ("checkout.session.completed", "checkout.session.async_payment_failed"):
                # Checkout Sessions are cached by session.id (cs_xxx), not by payment_intent
                webhook_order_id = event_payload.get("data", {}).get("object", {}).get("id")
            elif event_type == "charge.refunded":
                # charge.refunded: data.object is a Charge, payment_intent is our order_id
                webhook_order_id = event_payload.get("data", {}).get("object", {}).get("payment_intent")
            elif event_type == "refund.failed":
                # refund.failed: data.object is a Refund, payment_intent is our order_id
                webhook_order_id = event_payload.get("data", {}).get("object", {}).get("payment_intent")
        elif provider_name == "revolut_business":
            # Revolut Business events use a completely different matching flow:
            # - TransactionCreated/TransactionStateChanged: match by reference in the transfer
            # - The handler is invoked as an early-return branch below, before Stripe processing
            webhook_order_id = f"revolut_biz_{(event_payload.get('data') or {}).get('id', 'unknown')}"

        if not webhook_order_id:
            if provider_name == "stripe" and event_type in ("refund.failed", "charge.refunded"):
                # Stripe refund events: the handler does its own invoice lookup by payment_intent,
                # so we can use a synthetic order_id to pass the null check.
                refund_pi = (event_payload.get("data", {}) or {}).get("object", {}).get("payment_intent")
                webhook_order_id = refund_pi or f"stripe_refund_{(event_payload.get('data', {}) or {}).get('object', {}).get('id', 'unknown')}"
                logger.info(f"Stripe {event_type} event — extracted payment_intent: {refund_pi}")
            else:
                logger.warning(f"Webhook event {event_type} received without an order_id for provider {provider_name}.")
                return {"status": "received_missing_order_id"}

        logger.info(f"Processing verified webhook event: {event_type} for Order ID: {webhook_order_id} from {provider_name}")

        # ── Revolut Business handler (early return) ──────────────────────
        # Revolut Business webhooks have a fundamentally different flow:
        # they match pending orders by transfer reference, not by webhook order_id.
        if provider_name == "revolut_business":
            return await _handle_revolut_business_webhook(
                event_payload=event_payload,
                event_type=event_type,
                payment_service=payment_service,
                cache_service=cache_service,
                directus_service=directus_service,
                encryption_service=encryption_service,
                secrets_manager=secrets_manager,
                tier_service=tier_service,
            )

        _checkout_session_obj = (event_payload.get("data", {}) or {}).get("object", {}) or {}
        # Checkout Session completed with a paid one-time payment (Managed Payments credit purchase)
        is_stripe_checkout_payment_success = (
            provider_name == "stripe"
            and event_type == "checkout.session.completed"
            and _checkout_session_obj.get("mode") == "payment"
            and _checkout_session_obj.get("payment_status") == "paid"
        )
        # Checkout Session completed for a subscription setup — save sub details, credits via invoice event
        is_stripe_checkout_subscription = (
            provider_name == "stripe"
            and event_type == "checkout.session.completed"
            and _checkout_session_obj.get("mode") == "subscription"
        )

        if (provider_name == "stripe" and event_type == "payment_intent.succeeded") or \
           is_stripe_checkout_payment_success:

            # Supporter contributions (one-time or first subscription payment)
            # are handled separately from credit purchases and DO trigger email/receipt generation.
            if provider_name == "stripe":
                stripe_obj = (event_payload.get("data", {}) or {}).get("object", {}) or {}
                metadata = (stripe_obj.get("metadata") or {}) if isinstance(stripe_obj, dict) else {}
                if metadata.get("product_type") == "supporter_contribution":
                    cached_support_order = await cache_service.get_order(webhook_order_id) or {}
                    cached_status = (cached_support_order.get("status") or "").lower()
                    if cached_status == "completed":
                        logger.info(f"Support order {webhook_order_id} already completed. Skipping duplicate webhook.")
                        return {"status": "already_completed_support_order"}

                    # Prefer event fields, fall back to cache/metadata.
                    amount_paid = stripe_obj.get("amount") or cached_support_order.get("amount")
                    currency_paid = stripe_obj.get("currency") or cached_support_order.get("currency")

                    user_id = cached_support_order.get("user_id") or metadata.get("user_id")
                    support_email = cached_support_order.get("support_email") or metadata.get("email")
                    email_encryption_key = cached_support_order.get("email_encryption_key")

                    is_recurring = False
                    cached_is_recurring = cached_support_order.get("is_recurring")
                    if cached_is_recurring is not None:
                        is_recurring = bool(cached_is_recurring)
                    else:
                        is_recurring = str(metadata.get("is_recurring", "")).lower() == "true"

                    if not support_email and not user_id:
                        logger.error(
                            f"Support webhook {webhook_order_id} missing both support_email and user_id; "
                            f"cannot send receipt."
                        )
                        await cache_service.set_support_order(
                            order_id=webhook_order_id,
                            status="failed_missing_support_email",
                            ttl=3600,
                            amount=amount_paid,
                            currency=currency_paid,
                            support_email=None,
                            user_id=user_id,
                            email_encryption_key=email_encryption_key,
                            is_recurring=is_recurring,
                        )
                        return {"status": "failed_missing_support_email"}

                    # Ensure we have a cache entry for idempotency on retries.
                    if not cached_support_order:
                        await cache_service.set_support_order(
                            order_id=webhook_order_id,
                            status="processing",
                            ttl=3600,
                            amount=amount_paid,
                            currency=currency_paid,
                            support_email=support_email,
                            user_id=user_id,
                            email_encryption_key=email_encryption_key,
                            is_recurring=is_recurring,
                        )
                    else:
                        await cache_service.update_order_status(webhook_order_id, "processing")

                    # Fetch sender details for email/PDF tasks via SecretsManager
                    invoice_sender_path = "kv/data/providers/invoice_sender"
                    sender_addressline1 = await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="addressline1")
                    sender_addressline2 = await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="addressline2")
                    sender_addressline3 = await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="addressline3")
                    sender_country = await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="country")
                    sender_email = await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="email")
                    sender_vat = await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="vat")

                    # Support payments are account-independent: always send a guest receipt email using the
                    # plaintext email address from metadata/cache (no server-side decryption).
                    task_payload = {
                        "order_id": webhook_order_id,
                        "support_email": support_email,
                        "sender_addressline1": sender_addressline1,
                        "sender_addressline2": sender_addressline2,
                        "sender_addressline3": sender_addressline3,
                        "sender_country": sender_country,
                        "sender_email": sender_email if sender_email else "support@openmates.org",
                        "sender_vat": sender_vat,
                    }
                    app.send_task(
                        name="app.tasks.email_tasks.support_contribution_email_task.process_guest_support_contribution_receipt_and_send_email",
                        kwargs=task_payload,
                        queue="email",
                    )
                    logger.info(f"Dispatched guest support contribution receipt task for order {webhook_order_id}.")

                    # Check if this is a subscription setup payment and create the actual subscription
                    if metadata.get("subscription_setup") == "true" and is_recurring:
                        try:
                            subscription_result = await payment_service.provider._create_subscription_from_payment_intent(webhook_order_id)
                            if subscription_result:
                                logger.info(f"Created subscription {subscription_result['subscription_id']} from support PaymentIntent {webhook_order_id}")
                                # Update cache to include subscription information
                                await cache_service.set_support_order(
                                    order_id=webhook_order_id,
                                    status="completed",
                                    ttl=3600,
                                    amount=amount_paid,
                                    currency=currency_paid,
                                    support_email=support_email,
                                    user_id=user_id,
                                    email_encryption_key=email_encryption_key,
                                    is_recurring=is_recurring,
                                    subscription_id=subscription_result.get("subscription_id")
                                )
                            else:
                                logger.error(f"Failed to create subscription from support PaymentIntent {webhook_order_id}")
                        except Exception as subscription_error:
                            logger.error(f"Error creating subscription from support PaymentIntent {webhook_order_id}: {subscription_error}")

                    await cache_service.update_order_status(webhook_order_id, "completed")
                    return {"status": "supporter_contribution_processed"}
            
            cached_order_data = await cache_service.get_order(webhook_order_id)
            if not cached_order_data:
                profiles = BillingProfileService(directus_service, encryption_service)
                durable_context = await profiles.get_order_context(webhook_order_id)
                if durable_context:
                    cached_order_data = {
                        "user_id": durable_context["actor_user_id"],
                        "credits_amount": durable_context["credits_amount"],
                        "currency": durable_context["currency"],
                        "provider": durable_context["provider"],
                        "email_encryption_key": await profiles.get_order_email_key(durable_context),
                        "status": "created",
                        "is_gift_card": bool(durable_context.get("is_gift_card")),
                    }
            if not cached_order_data:
                logger.error(
                    f"CRITICAL: Order {webhook_order_id} not found in cache. "
                    f"Payment was successful but credits cannot be granted. "
                    f"Returning HTTP 500 so {provider_name} will retry delivery."
                )
                await cache_service.update_order_status(webhook_order_id, "failed_missing_cache_data")
                # Return 500 so the payment provider retries the webhook.
                # The cache entry may have expired between order creation and webhook delivery.
                # On retry, the frontend may have re-created the order in cache.
                raise HTTPException(
                    status_code=500,
                    detail="Order data temporarily unavailable, please retry"
                )

            user_id = cached_order_data.get("user_id")
            credits_purchased = cached_order_data.get("credits_amount")
            effective_order_provider = cached_order_data.get("provider") or provider_name
            managed_payment_intent_id = None
            if is_stripe_checkout_payment_success:
                managed_payment_intent_id = _checkout_session_obj.get("payment_intent")
                if managed_payment_intent_id:
                    await cache_service.update_order(
                        webhook_order_id,
                        {"provider": "stripe_managed", "provider_order_id": managed_payment_intent_id},
                    )
                    effective_order_provider = "stripe_managed"
                else:
                    logger.warning(
                        f"Managed Stripe checkout {webhook_order_id} completed without payment_intent. "
                        "Refunds and document payment details may be unavailable."
                    )
            # Extract is_gift_card flag from cached order data
            is_gift_card = cached_order_data.get("is_gift_card", False)

            if not user_id or credits_purchased is None:
                logger.error(f"Missing user_id or credits_amount in cached data for order {webhook_order_id}.")
                await cache_service.update_order_status(webhook_order_id, "failed_invalid_cache_data")
                return {"status": "cache_data_invalid"}

            # Check if this order has already been processed
            order_status = cached_order_data.get("status")
            billing_context = await BillingProfileService(directus_service, encryption_service).get_order_context(webhook_order_id)
            if billing_context.get("owner_kind") == "team":
                if billing_context.get("actor_user_id") != user_id or int(billing_context.get("credits_amount") or 0) != int(credits_purchased):
                    raise HTTPException(status_code=409, detail="Team payment context mismatch")
                return await _settle_team_card_order(
                    order_id=webhook_order_id,
                    context=billing_context,
                    credits=int(credits_purchased),
                    provider=effective_order_provider,
                    directus_service=directus_service,
                    encryption_service=encryption_service,
                    secrets_manager=secrets_manager,
                    cache_service=cache_service,
                    provider_order_id=managed_payment_intent_id,
                )
            if order_status == "completed":
                logger.info(f"Order {webhook_order_id} already completed. Skipping duplicate webhook.")
                return {"status": "already_completed"}

            user_cache_data = await _get_payment_settlement_user_data(
                user_id,
                cache_service=cache_service,
                directus_service=directus_service,
                encryption_service=encryption_service,
            )
            
            # Check if payment is in progress, but allow processing if it's for the same order (retry scenario)
            # or if the flag has been set for more than 5 minutes (stale flag)
            if user_cache_data and user_cache_data.get("payment_in_progress"):
                payment_in_progress_timestamp = user_cache_data.get("payment_in_progress_timestamp")
                current_time = int(time.time())
                pending_order_id = user_cache_data.get("pending_order_id")
                
                # If timestamp exists and is older than 5 minutes, clear the stale flag
                if payment_in_progress_timestamp and (current_time - payment_in_progress_timestamp) > 300:
                    logger.warning(
                        f"Payment in progress flag is stale (>5 minutes old) for user {user_id}. "
                        f"Clearing flag and processing webhook. pending_order_id was: {pending_order_id}"
                    )
                    user_cache_data["payment_in_progress"] = False
                    user_cache_data.pop("payment_in_progress_timestamp", None)
                    user_cache_data.pop("pending_order_id", None)
                # If pending_order_id is None/empty, this indicates an inconsistent state:
                # payment_in_progress is True but no order ID was stored (likely from a failed previous attempt)
                # In this case, clear the stale flag and allow processing
                elif not pending_order_id:
                    logger.warning(
                        f"Payment in progress flag set but pending_order_id is None for user {user_id}. "
                        f"This indicates a stale/incomplete state from a previous failed webhook attempt. "
                        f"Clearing flag and processing webhook for {webhook_order_id}."
                    )
                    user_cache_data["payment_in_progress"] = False
                    user_cache_data.pop("payment_in_progress_timestamp", None)
                    # Allow processing to continue
                # Check if there's a pending order for this user that matches this webhook order
                elif pending_order_id == webhook_order_id:
                    logger.info(f"Payment in progress flag set, and this webhook is for the same order {webhook_order_id}. Processing as retry.")
                else:
                    # pending_order_id exists and is different - this is a concurrent payment attempt
                    logger.warning(f"User {user_id} already has a payment in progress for a different order ({pending_order_id}). Skipping webhook for {webhook_order_id}.")
                    return {"status": "skipped_payment_in_progress"}

            # Set payment in progress flag with timestamp
            user_cache_data["payment_in_progress"] = True
            user_cache_data["payment_in_progress_timestamp"] = int(time.time())
            user_cache_data["pending_order_id"] = webhook_order_id
            await cache_service.set_user(user_cache_data, user_id=user_id)

            directus_update_success = False
            directus_mutation_attempted = False
            replayed_completed_settlement = False
            new_total_credits_calculated = 0
            gift_card_code = None
            purchase_settlement = None

            try:
                # Get vault_key_id for tier system updates (needed for both gift cards and regular purchases)
                vault_key_id = user_cache_data.get("vault_key_id")
                if not vault_key_id:
                    raise Exception("Vault key ID missing from cache")
                
                if is_gift_card:
                    purchase_settlement = await begin_purchase_settlement(
                        directus_service,
                        settlement_key=f"{effective_order_provider}:{webhook_order_id}",
                        provider=effective_order_provider,
                        purchase_type="gift_card_purchase",
                        credits_sold=credits_purchased,
                    )
                    if purchase_settlement.get("state") == "completed":
                        replayed_completed_settlement = True
                        return {"status": "already_processed"}
                    if not purchase_settlement.get("_created"):
                        return {"status": "settlement_reconciliation_required"}
                    # For gift card purchases, create the gift card instead of updating user credits
                    logger.info(f"Processing gift card purchase for user {user_id}, credits: {credits_purchased}")
                    
                    # Generate a unique gift card code
                    gift_card_code = generate_gift_card_code()
                    
                    # Generate purchaser user ID hash for tracking
                    import hashlib
                    purchaser_user_id_hash = hashlib.sha256(user_id.encode()).hexdigest()
                    
                    # Create the gift card in Directus
                    directus_mutation_attempted = True
                    created_gift_card = await directus_service.create_gift_card(
                        code=gift_card_code,
                        credits_value=credits_purchased,
                        purchaser_user_id_hash=purchaser_user_id_hash
                    )
                    
                    if created_gift_card:
                        logger.info(f"Successfully created gift card {gift_card_code} for user {user_id}.")
                        directus_update_success = True
                        # Track gift card creation for analytics
                        try:
                            await cache_service.increment_stat("gift_cards_created")
                        except Exception as _gc_err:
                            logger.warning(f"Failed to increment gift_cards_created stat: {_gc_err}")
                    else:
                        logger.error(f"Failed to create gift card for user {user_id}.")
                        raise Exception("Failed to create gift card in Directus")
                else:
                    # Regular purchase: update user credits
                    current_credits = user_cache_data.get('credits')
                    if current_credits is None:
                        raise Exception("Credits field missing from cache")

                    new_total_credits_calculated = current_credits + credits_purchased
                    new_encrypted_credits, _ = await encryption_service.encrypt_with_user_key(str(new_total_credits_calculated), vault_key_id)

                    purchase_settlement = await begin_purchase_settlement(
                        directus_service,
                        settlement_key=f"{effective_order_provider}:{webhook_order_id}",
                        provider=effective_order_provider,
                        purchase_type="credit_purchase",
                        credits_sold=credits_purchased,
                    )
                    if purchase_settlement.get("state") == "completed":
                        replayed_completed_settlement = True
                        return {"status": "already_processed"}
                    if not purchase_settlement.get("_created"):
                        return {"status": "settlement_reconciliation_required"}

                    update_payload = _paid_signup_completion_update_payload(
                        encrypted_credit_balance=new_encrypted_credits
                    )
                    directus_mutation_attempted = True
                    directus_update_success = await directus_service.update_user(user_id, update_payload)
                
                # Update tier system: monthly spending counter and tier progression
                # This applies to BOTH regular purchases AND gift card purchases
                # (gift card purchases are still successful payments that should count toward tier progression)
                try:
                    # Get currency from cached order or default to eur
                    # We stored credits_amount, so we can calculate the price
                    order_currency = cached_order_data.get("currency", "eur")
                    
                    # Calculate amount from credits using pricing function
                    # This matches what was used when creating the order
                    # get_price_for_credits returns amount in smallest currency unit (cents for EUR/USD)
                    calculated_amount_cents = get_price_for_credits(credits_purchased, order_currency)
                    
                    if calculated_amount_cents is not None:
                        # Convert from cents to decimal amount.
                        # For Stripe (EUR/USD) amounts are always in cents.
                        calculated_amount_decimal = float(calculated_amount_cents) / 100.0
                        
                        # Update monthly spending counter
                        await tier_service.update_monthly_spending(
                            user_id=user_id,
                            purchase_amount_eur=tier_service.convert_to_eur(
                                calculated_amount_decimal, order_currency
                            ),
                            vault_key_id=vault_key_id
                        )
                        
                        # Update tier progression (check if new month, increment counter, upgrade tier)
                        # This also updates last_successful_payment_date
                        payment_datetime = datetime.now(timezone.utc)
                        await tier_service.handle_successful_payment(
                            user_id=user_id,
                            payment_date=payment_datetime
                        )
                        
                        purchase_type = "gift card" if is_gift_card else "credit"
                        logger.info(
                            f"Updated tier system for user {user_id} ({purchase_type} purchase): "
                            f"spending={calculated_amount_decimal:.2f} {order_currency.upper()}, "
                            f"payment_date={payment_datetime.isoformat()}"
                        )
                    else:
                        logger.warning(
                            f"Could not calculate amount for credits {credits_purchased} "
                            f"in currency {order_currency} for tier update"
                        )
                except Exception as tier_exc:
                    # Don't fail the payment if tier update fails, but log it
                    logger.error(
                        f"Error updating tier system for user {user_id}, order {webhook_order_id}: {str(tier_exc)}",
                        exc_info=True
                    )

                if directus_update_success:
                    await complete_purchase_settlement(directus_service, purchase_settlement)
                    referral_reward_result = None
                    if not is_gift_card:
                        try:
                            reward_payment_intent_id = managed_payment_intent_id or webhook_order_id
                            payment_fingerprint = None
                            if effective_order_provider in {"stripe", "stripe_managed"} and getattr(payment_service, "_stripe_provider", None):
                                payment_fingerprint = await payment_service._stripe_provider.get_payment_method_fingerprint(reward_payment_intent_id)

                            referral_service = ReferralService(directus_service, cache_service, encryption_service)
                            referral_reward_result = await referral_service.reward_after_purchase(
                                referred_user_id=user_id,
                                referred_current_credits=new_total_credits_calculated,
                                referred_vault_key_id=vault_key_id,
                                order_id=webhook_order_id,
                                purchase_amount_cents=calculated_amount_cents or 0,
                                stripe_customer_id=(user_cache_data or {}).get("stripe_customer_id"),
                                payment_method_fingerprint=payment_fingerprint,
                            )
                            if referral_reward_result.awarded and referral_reward_result.referred_new_total is not None:
                                new_total_credits_calculated = referral_reward_result.referred_new_total
                                await _send_referral_reward_notifications(
                                    referral_reward_result=referral_reward_result,
                                    referred_user_id=user_id,
                                    directus_service=directus_service,
                                    encryption_service=encryption_service,
                                )
                                logger.info(
                                    f"Referral reward applied for order {webhook_order_id}: "
                                    f"referred_bonus={referral_reward_result.referred_bonus}, "
                                    f"referrer_bonus={referral_reward_result.referrer_bonus}"
                                )
                        except Exception as referral_exc:
                            logger.error(
                                f"Referral reward processing failed for order {webhook_order_id}: {referral_exc}",
                                exc_info=True,
                            )

                    # Update server stats
                    try:
                        server_stats_service = request.app.state.server_stats_service
                        if server_stats_service:
                            # 1. Increment income
                            income_cents = get_price_for_credits(credits_purchased, cached_order_data.get("currency", "eur"))
                            if income_cents:
                                await server_stats_service.increment_stat("income_eur_cents", income_cents)
                            
                            # 2. Atomically record purchase count and credits sold
                            await server_stats_service.record_credit_purchase(credits_purchased)
                            
                            # 3. Update liability (add credits)
                            await server_stats_service.update_liability(credits_purchased)
                            if referral_reward_result and referral_reward_result.awarded:
                                await server_stats_service.update_liability(
                                    referral_reward_result.referred_bonus + referral_reward_result.referrer_bonus
                                )
                            
                            # 4. If first purchase, increment finished signup
                            # We can check if last_opened was a signup path
                            if user_cache_data.get("last_opened", "").startswith("/signup/") and not (
                                await is_test_account_user(cache_service, directus_service, user_id, user_cache_data)
                            ):
                                await server_stats_service.increment_stat("new_users_finished_signup")

                            # 5. Financial analytics counters
                            # Provider breakdown
                            await server_stats_service.increment_json_stat("purchases_by_provider", effective_order_provider)

                            # EU vs non-EU breakdown for signup funnel analysis
                            # Country is not stored in order cache, so we use a best-effort
                            # approach: check user's cached country_code if available
                            _user_country = (user_cache_data or {}).get("country_code", "")
                            if _user_country:
                                _pmt_is_eu = is_eu_stripe_country(_user_country)
                                if _pmt_is_eu:
                                    await server_stats_service.increment_stat("payment_completed_eu")
                                else:
                                    await server_stats_service.increment_stat("payment_completed_non_eu")

                    except Exception as stats_err:
                        logger.error(f"Error updating server stats after payment: {stats_err}")

                    # Log withdrawal waiver consent for EU/German consumer law compliance
                    # This consent is given when user checks the checkbox during checkout
                    # We log it here when payment completes to ensure we have a record
                    try:
                        # Extract client IP from request for compliance logging
                        client_ip = _extract_client_ip(request.headers, request.client.host if request.client else None)
                        
                        # Get current timestamp for consent record
                        consent_timestamp = datetime.now(timezone.utc).isoformat()
                        
                        # Log consent to compliance service (IP will be hashed internally)
                        ComplianceService.log_consent(
                            user_id=user_id,
                            ip_address=client_ip,
                            consent_type="withdrawal_waiver",
                            action="granted",
                            version=consent_timestamp,  # Use timestamp as version identifier
                            details={
                                "order_id": webhook_order_id,
                                "is_gift_card": is_gift_card,
                                "credits_purchased": credits_purchased
                            }
                        )
                        
                        # Update user record with consent timestamp
                        # This is stored in Directus for compliance records
                        consent_update_payload = {
                            "consent_withdrawal_waiver_timestamp": consent_timestamp
                        }
                        consent_update_success = await directus_service.update_user(user_id, consent_update_payload)
                        
                        if consent_update_success:
                            logger.info(f"Recorded withdrawal waiver consent for user {user_id}, order {webhook_order_id}")
                        else:
                            logger.warning(f"Failed to update consent_withdrawal_waiver_timestamp for user {user_id}, but payment was successful")
                            
                        # Also update cache with consent timestamp
                        user_cache_data["consent_withdrawal_waiver_timestamp"] = consent_timestamp
                        await cache_service.set_user(user_cache_data, user_id=user_id)
                    except Exception as consent_err:
                        # Don't fail the payment if consent logging fails, but log the error
                        logger.error(
                            f"Error logging withdrawal waiver consent for user {user_id}, order {webhook_order_id}: {str(consent_err)}",
                            exc_info=True
                        )

                    # Log successful financial transaction for compliance
                    # Covers both regular credit purchases and gift card purchases
                    try:
                        transaction_type = "gift_card_purchase" if is_gift_card else "credit_purchase"
                        tx_details = {
                            "order_id": webhook_order_id,
                            "provider": effective_order_provider,
                        }
                        if is_gift_card:
                            tx_details["gift_card_code"] = gift_card_code
                        else:
                            tx_details["previous_credits"] = current_credits
                            tx_details["new_credits"] = new_total_credits_calculated
                        ComplianceService.log_financial_transaction(
                            user_id=user_id,
                            transaction_type=transaction_type,
                            amount=credits_purchased,
                            currency=order_currency,
                            status="success",
                            details=tx_details,
                        )
                    except Exception as fin_log_err:
                        # Non-blocking: don't fail the payment if compliance logging errors
                        logger.error(
                            f"Error logging financial transaction for user {user_id}, order {webhook_order_id}: {fin_log_err}",
                            exc_info=True,
                        )

                    if is_gift_card:
                        logger.info(f"Successfully created gift card {gift_card_code} for user {user_id}.")
                        
                        # Broadcast gift card created event
                        try:
                            await cache_service.publish_event(
                                channel=f"user_updates::{user_id}",
                                event_data={
                                    "event_for_client": "gift_card_created",
                                    "user_id_uuid": user_id,
                                    "payload": {
                                        "order_id": webhook_order_id,
                                        "gift_card_code": gift_card_code,
                                        "credits_value": credits_purchased
                                    }
                                }
                            )
                            
                            await manager.broadcast_to_user_specific_event(
                                user_id=user_id,
                                event_name="gift_card_created",
                                payload={
                                    "order_id": webhook_order_id,
                                    "gift_card_code": gift_card_code,
                                    "credits_value": credits_purchased
                                }
                            )
                            
                            logger.info(f"Published and broadcasted 'gift_card_created' event for user {user_id}.")
                        except Exception as pub_exc:
                            logger.error(f"Failed to publish 'gift_card_created' event for user {user_id}: {pub_exc}", exc_info=True)
                    else:
                        logger.info(f"Successfully updated Directus credits for user {user_id}.")

                        # Publish an event to notify websockets about the credit update
                        try:
                            # First, publish to user_updates channel for the WebSocket listener
                            await cache_service.publish_event(
                                channel=f"user_updates::{user_id}",
                                event_data={
                                    "event_for_client": "user_credits_updated",
                                    "user_id_uuid": user_id,
                                    "payload": {"credits": new_total_credits_calculated}
                                }
                            )
                            
                            # Also directly broadcast to the user via WebSocket manager for immediate update
                            
                            await manager.broadcast_to_user_specific_event(
                                user_id=user_id,
                                event_name="user_credits_updated",
                                payload={"credits": new_total_credits_calculated}
                            )
                            if referral_reward_result and referral_reward_result.awarded and referral_reward_result.referrer_user_id:
                                referrer_payload = {"credits": referral_reward_result.referrer_new_total}
                                await cache_service.publish_event(
                                    channel=f"user_updates::{referral_reward_result.referrer_user_id}",
                                    event_data={
                                        "event_for_client": "user_credits_updated",
                                        "user_id_uuid": referral_reward_result.referrer_user_id,
                                        "payload": referrer_payload,
                                    },
                                )
                                await manager.broadcast_to_user_specific_event(
                                    user_id=referral_reward_result.referrer_user_id,
                                    event_name="user_credits_updated",
                                    payload=referrer_payload,
                                )
                            
                            logger.info(f"Published and broadcasted 'user_credits_updated' event for user {user_id}.")
                        except Exception as pub_exc:
                            logger.error(f"Failed to publish 'user_credits_updated' event for user {user_id}: {pub_exc}", exc_info=True)

                        # Let the checkout UI finish as soon as credits are granted. PDF/email
                        # generation is asynchronous and should not keep the payment modal stuck.
                        try:
                            payment_completed_payload = {
                                "order_id": webhook_order_id,
                                "credits_purchased": credits_purchased,
                                "current_credits": new_total_credits_calculated,
                            }
                            if referral_reward_result and referral_reward_result.awarded:
                                payment_completed_payload["referral_reward_applied"] = True
                                payment_completed_payload["referral_referred_bonus"] = referral_reward_result.referred_bonus
                            await cache_service.publish_event(
                                channel=f"user_updates::{user_id}",
                                event_data={
                                    "event_for_client": "payment_completed",
                                    "user_id_uuid": user_id,
                                    "payload": payment_completed_payload,
                                },
                            )
                            await manager.broadcast_to_user_specific_event(
                                user_id=user_id,
                                event_name="payment_completed",
                                payload=payment_completed_payload,
                            )
                            logger.info(f"Published and broadcasted 'payment_completed' event for user {user_id}.")
                        except Exception as pub_exc:
                            logger.error(f"Failed to publish 'payment_completed' event for user {user_id}: {pub_exc}", exc_info=True)

                        _queue_post_purchase_security_setup_reminder(user_id, webhook_order_id)

                    # Dispatch invoice task for both regular purchases and gift cards
                    # Fetch sender details for invoice via SecretsManager
                    invoice_sender_path = "kv/data/providers/invoice_sender"

                    sender_addressline1 = await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="addressline1")
                    sender_addressline2 = await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="addressline2")
                    sender_addressline3 = await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="addressline3")
                    sender_country = await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="country")
                    sender_email = await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="email")
                    sender_vat = await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="vat")
                    
                    # Get the email encryption key from the cached order data
                    # For auto top-up orders, we don't have a client email key
                    is_auto_topup = cached_order_data.get("is_auto_topup", False)
                    email_encryption_key = cached_order_data.get("email_encryption_key")

                    if not email_encryption_key and not is_auto_topup:
                        logger.warning(f"Email encryption key not found in cached order data for order {webhook_order_id}. Email decryption may fail.")
                    elif is_auto_topup:
                        logger.info(f"Auto top-up order {webhook_order_id} - will use server-side email decryption for invoice")
                    
                    task_payload = {
                        "order_id": webhook_order_id,
                        "user_id": user_id,
                        "credits_purchased": credits_purchased,
                        "sender_addressline1": sender_addressline1,
                        "sender_addressline2": sender_addressline2,
                        "sender_addressline3": sender_addressline3,
                        "sender_country": sender_country,
                        "sender_email": sender_email if sender_email else "support@openmates.org",
                        "sender_vat": sender_vat,
                        "email_encryption_key": email_encryption_key,  # Pass the email encryption key to the task (None for auto top-up)
                        "is_gift_card": is_gift_card,  # Pass gift card flag to invoice task
                        "is_auto_topup": is_auto_topup,  # Pass auto top-up flag to invoice task
                        "provider": effective_order_provider,  # Controls document type and refund routing
                        "provider_order_id": managed_payment_intent_id,
                        "gift_card_code": gift_card_code if is_gift_card else None,
                    }
                    app.send_task(
                        name='app.tasks.email_tasks.purchase_confirmation_email_task.process_invoice_and_send_email',
                        kwargs=task_payload,
                        queue='email'
                    )
                    logger.info(f"Dispatched invoice processing task for user {user_id}, order {webhook_order_id} to queue 'email' (is_gift_card={is_gift_card}).")
                else:
                    if is_gift_card:
                        logger.error(f"Failed to create gift card for user {user_id}.")
                    else:
                        logger.error(f"Failed to update Directus credits for user {user_id}.")

                    # Log failed financial transaction for compliance
                    try:
                        failed_transaction_type = "gift_card_purchase" if is_gift_card else "credit_purchase"
                        ComplianceService.log_financial_transaction(
                            user_id=user_id,
                            transaction_type=failed_transaction_type,
                            amount=credits_purchased,
                            currency=cached_order_data.get("currency", "eur"),
                            status="failed",
                            details={
                                "order_id": webhook_order_id,
                                "provider": provider_name,
                                "reason": "directus_update_failed",
                            },
                        )
                    except Exception as fin_log_err:
                        logger.error(
                            f"Error logging failed financial transaction for user {user_id}, order {webhook_order_id}: {fin_log_err}",
                            exc_info=True,
                        )

            except Exception as processing_err:
                logger.error(f"Error during payment processing for user {user_id}: {processing_err}", exc_info=True)
                if purchase_settlement and purchase_settlement.get("_created") and not directus_mutation_attempted:
                    await cancel_purchase_settlement(directus_service, purchase_settlement)
                await cache_service.update_order_status(webhook_order_id, "failed_processing_error")
            finally:
                final_cache_data = await cache_service.get_user_by_id(user_id) or {}
                # Clear payment in progress flag and related metadata
                final_cache_data["payment_in_progress"] = False
                final_cache_data.pop("payment_in_progress_timestamp", None)
                # Only clear pending_order_id if this is the order that was being processed
                if final_cache_data.get("pending_order_id") == webhook_order_id:
                    final_cache_data.pop("pending_order_id", None)
                
                final_order_status = "unknown"
                if directus_update_success or replayed_completed_settlement:
                    if directus_update_success and not is_gift_card:
                        # Only update credits in cache for regular purchases
                        final_cache_data["credits"] = new_total_credits_calculated
                    final_cache_data["last_opened"] = PAID_SIGNUP_COMPLETION_LAST_OPENED
                    final_cache_data["signup_completed"] = True
                    final_order_status = "completed"
                else:
                    if is_gift_card:
                        final_order_status = "failed_gift_card_creation"
                    else:
                        final_order_status = "failed_directus_update"
                
                await cache_service.set_user(final_cache_data, user_id=user_id)
                await cache_service.update_order_status(webhook_order_id, final_order_status)
                
                # Invalidate require_invite_code cache when user completes payment
                # This ensures the signup limit check reflects the new completed signup immediately
                if directus_update_success:
                    try:
                        await cache_service.delete("require_invite_code")
                        logger.info(f"Invalidated require_invite_code cache after payment completion for user {user_id}")
                    except Exception as cache_err:
                        logger.warning(f"Failed to invalidate require_invite_code cache: {cache_err}")
                        # Non-critical - cache will refresh on next check or expire after 48 hours

        elif is_stripe_checkout_subscription:
            # Checkout Session completed for a subscription — save subscription metadata to Directus.
            # Credits are NOT granted here; invoice.payment_succeeded handles that for first + renewal payments.
            session_id = _checkout_session_obj.get("id")
            subscription_id = _checkout_session_obj.get("subscription")
            session_metadata = _checkout_session_obj.get("metadata") or {}
            session_customer_id = _checkout_session_obj.get("customer")

            if not subscription_id:
                logger.warning(f"checkout.session.completed subscription mode but no subscription_id in session {session_id[:8]}***" if session_id else "checkout.session.completed subscription mode but no subscription_id (no session_id)")
                return {"status": "no_subscription_id"}

            billing_context = await BillingProfileService(directus_service, encryption_service).get_order_context(session_id) if session_id else {}
            if billing_context.get("owner_kind") == "team" and billing_context.get("provider") == "team_subscription_setup":
                team_id = billing_context["owner_id"]
                if hashlib.sha256(team_id.encode()).hexdigest() != billing_context["owner_hash"] or session_metadata.get("team_id") != team_id:
                    raise HTTPException(status_code=409, detail="Team subscription context mismatch")
                next_billing_date = None
                try:
                    import stripe as _stripe_mod
                    stripe_sub = _stripe_mod.Subscription.retrieve(subscription_id)
                    period_end = stripe_sub.get("current_period_end")
                    if period_end:
                        next_billing_date = datetime.fromtimestamp(period_end, tz=timezone.utc).isoformat()
                except Exception:
                    logger.exception("Failed to read Team subscription period end")
                await BillingProfileService(directus_service, encryption_service).update_profile("team", team_id, {
                    "monthly_subscription_id": subscription_id,
                    "monthly_setup_order_id": session_id,
                    "monthly_subscription_status": "active",
                    "monthly_subscription_credits": int(billing_context["credits_amount"]),
                    "monthly_subscription_bonus_credits": int(session_metadata.get("bonus_credits") or 0),
                    "monthly_subscription_currency": billing_context["currency"],
                    "monthly_billing_day_preference": session_metadata.get("billing_day_preference") or "anniversary",
                    "monthly_next_billing_date": next_billing_date,
                    "monthly_payer_user_id": billing_context["actor_user_id"],
                    "stripe_customer_id": session_customer_id,
                })
                await directus_service.update_item(
                    "billing_order_contexts", billing_context["id"],
                    {"provider_subscription_id": subscription_id}, admin_required=True,
                )
                await cache_service.update_order_status(session_id, "completed")
                return {"status": "team_subscription_created"}

            # Resolve user from cache (set during create-subscription route) or metadata
            cached_sub_order = await cache_service.get_order(session_id) if session_id else None
            sub_user_id = (cached_sub_order or {}).get("user_id") or session_metadata.get("user_id")
            sub_credits = int((cached_sub_order or {}).get("credits_amount") or session_metadata.get("credits_amount") or 0)
            sub_bonus = int((cached_sub_order or {}).get("bonus_credits") or session_metadata.get("bonus_credits") or 0)
            sub_currency = ((cached_sub_order or {}).get("currency") or session_metadata.get("currency") or "eur").lower()
            sub_billing_pref = (cached_sub_order or {}).get("billing_day_preference") or session_metadata.get("billing_day_preference") or "anniversary"

            if not sub_user_id:
                logger.error(f"Cannot save subscription {subscription_id}: no user_id in cache or metadata for session {session_id[:8]}***" if session_id else f"Cannot save subscription {subscription_id}: no user_id (no session_id)")
                return {"status": "user_not_found"}

            # Estimate next billing date from the Stripe subscription's current_period_end
            next_billing_date_str = None
            try:
                import stripe as _stripe_mod
                stripe_sub = _stripe_mod.Subscription.retrieve(subscription_id)
                current_period_end = stripe_sub.get("current_period_end")
                if current_period_end:
                    next_billing_date_str = datetime.fromtimestamp(current_period_end, tz=timezone.utc).isoformat()
            except Exception as sub_fetch_err:
                logger.warning(f"Could not fetch subscription period end for {subscription_id}: {sub_fetch_err}")

            # Save subscription details to Directus
            sub_update_payload = {
                "stripe_subscription_id": subscription_id,
                "subscription_status": "active",
                "subscription_credits": sub_credits,
                "subscription_currency": sub_currency,
                "subscription_billing_day_preference": sub_billing_pref,
            }
            if next_billing_date_str:
                sub_update_payload["next_billing_date"] = next_billing_date_str
            if session_customer_id:
                sub_update_payload["stripe_customer_id"] = session_customer_id

            sub_directus_ok = await directus_service.update_user(sub_user_id, sub_update_payload)
            if sub_directus_ok:
                logger.info(f"Saved subscription {subscription_id} for user {sub_user_id} ({sub_credits} credits, {sub_currency})")
            else:
                logger.error(f"Failed to save subscription {subscription_id} to Directus for user {sub_user_id}")

            # Update cache
            sub_user_cache = await cache_service.get_user_by_id(sub_user_id)
            if sub_user_cache:
                sub_user_cache["stripe_subscription_id"] = subscription_id
                sub_user_cache["subscription_status"] = "active"
                sub_user_cache["subscription_credits"] = sub_credits
                sub_user_cache["subscription_currency"] = sub_currency
                await cache_service.set_user(sub_user_cache, user_id=sub_user_id)

            # Mark order as completed in cache
            if session_id:
                await cache_service.update_order_status(session_id, "completed")

            # Notify the frontend so the UI can update without a page reload
            try:
                sub_payload = {
                    "subscription_id": subscription_id,
                    "credits_amount": sub_credits,
                    "bonus_credits": sub_bonus,
                    "currency": sub_currency,
                    "next_billing_date": next_billing_date_str,
                    "billing_day_preference": sub_billing_pref,
                }
                await cache_service.publish_event(
                    channel=f"user_updates::{sub_user_id}",
                    event_data={
                        "event_for_client": "subscription_created",
                        "user_id_uuid": sub_user_id,
                        "payload": sub_payload,
                    }
                )
                await manager.broadcast_to_user_specific_event(
                    user_id=sub_user_id,
                    event_name="subscription_created",
                    payload=sub_payload,
                )
                logger.info(f"Published subscription_created event for user {sub_user_id}")
            except Exception as pub_exc:
                logger.error(f"Failed to publish subscription_created event for user {sub_user_id}: {pub_exc}", exc_info=True)

        elif (provider_name == "stripe" and event_type == "payment_intent.payment_failed") or \
             (provider_name == "stripe" and event_type == "checkout.session.async_payment_failed"):

            # Extract detailed failure info for Stripe PaymentIntent failures.
            # last_payment_error contains the decline code, error type, and message
            # which are essential for diagnosing test failures vs. real declines.
            if provider_name == "stripe" and event_type == "payment_intent.payment_failed":
                pi_obj = event_payload.get("data", {}).get("object", {})
                last_err = pi_obj.get("last_payment_error") or {}
                err_code = last_err.get("code", "unknown")
                err_decline_code = last_err.get("decline_code", "n/a")
                err_type = last_err.get("type", "unknown")
                err_message = last_err.get("message", "no message")
                err_param = last_err.get("param", "")
                pi_status = pi_obj.get("status", "unknown")
                pi_amount = pi_obj.get("amount")
                pi_currency = pi_obj.get("currency")
                pi_customer = pi_obj.get("customer")
                pi_setup_future_usage = pi_obj.get("setup_future_usage")
                pm_details = last_err.get("payment_method", {}) or {}
                pm_type = pm_details.get("type", "unknown")
                pm_id = pm_details.get("id", "unknown")
                logger.warning(
                    f"Stripe payment_intent.payment_failed for order {webhook_order_id}: "
                    f"pi_status={pi_status}, amount={pi_amount} {pi_currency}, "
                    f"customer={pi_customer}, setup_future_usage={pi_setup_future_usage}, "
                    f"err_type={err_type}, err_code={err_code}, decline_code={err_decline_code}, "
                    f"err_param={err_param!r}, pm_type={pm_type}, pm_id={pm_id}, "
                    f"message={err_message!r}"
                )
            else:
                logger.warning(f"Payment for order {webhook_order_id} failed or was cancelled.")
            await cache_service.update_order_status(webhook_order_id, "failed")
            
            # Get user_id from cached order data to send notification
            cached_order_data = await cache_service.get_order(webhook_order_id)
            if cached_order_data:
                user_id = cached_order_data.get("user_id")
                if user_id:
                    # Send payment_failed notification via websocket
                    try:
                        # Publish payment_failed event to user_updates channel
                        await cache_service.publish_event(
                            channel=f"user_updates::{user_id}",
                            event_data={
                                "event_for_client": "payment_failed",
                                "user_id_uuid": user_id,
                                "payload": {
                                    "order_id": webhook_order_id,
                                    "message": "Payment failed. Please try again or use a different payment method."
                                }
                            }
                        )
                        
                        # Also directly broadcast to the user via WebSocket manager for immediate update
                        await manager.broadcast_to_user_specific_event(
                            user_id=user_id,
                            event_name="payment_failed",
                            payload={
                                "order_id": webhook_order_id,
                                "message": "Payment failed. Please try again or use a different payment method."
                            }
                        )
                        
                        logger.info(f"Published and broadcasted 'payment_failed' event for user {user_id}, order {webhook_order_id}.")
                    except Exception as pub_exc:
                        logger.error(f"Failed to publish 'payment_failed' event for user {user_id}: {pub_exc}", exc_info=True)
        
        # Handle subscription events
        elif provider_name == "stripe" and event_type == "invoice.payment_succeeded":
            # Process monthly subscription renewal
            invoice_data = event_payload.get("data", {}).get("object", {})
            subscription_id = invoice_data.get("subscription") or ((invoice_data.get("parent") or {}).get("subscription_details") or {}).get("subscription")
            
            if not subscription_id:
                logger.warning("Invoice payment succeeded but no subscription_id found")
                return {"status": "received_no_subscription"}

            team_profile = await BillingProfileService(directus_service, encryption_service).get_team_subscription_profile(subscription_id)
            if team_profile:
                return await _settle_team_monthly_invoice(
                    invoice=invoice_data, profile=team_profile,
                    directus_service=directus_service, encryption_service=encryption_service,
                    secrets_manager=secrets_manager, cache_service=cache_service,
                )
            
            # Get user by subscription_id
            user_data = await directus_service.get_user_by_subscription_id(subscription_id)
            
            if not user_data:
                logger.error(f"User not found for subscription {subscription_id}")
                raise HTTPException(status_code=500, detail="Subscription user temporarily unavailable")
            
            user_id = user_data.get("id")
            subscription_credits = user_data.get("subscription_credits", 0)
            subscription_currency = user_data.get("subscription_currency", "eur")
            
            # Get bonus credits from pricing.yml
            tier_info = get_tier_info(subscription_credits, subscription_currency)
            bonus_credits = tier_info['bonus_credits'] if tier_info else 0
            total_credits_to_add = subscription_credits + bonus_credits

            invoice_id = str(invoice_data.get("id") or "")
            if not invoice_id:
                logger.error("Invoice payment succeeded but no invoice id found")
                return {"status": "received_no_invoice_id"}
            logger.info(f"Processing subscription renewal for user {user_id}: adding {total_credits_to_add} credits ({subscription_credits} + {bonus_credits} bonus)")
            
            # Get current credits and add subscription credits
            user_cache_data = await cache_service.get_user_by_id(user_id)
            if not user_cache_data:
                logger.error(f"User {user_id} not found in cache for subscription renewal")
                raise HTTPException(status_code=500, detail="Subscription user data temporarily unavailable")
            
            current_credits = user_cache_data.get('credits', 0)
            new_total_credits = current_credits + total_credits_to_add
            
            # Encrypt new credit balance
            vault_key_id = user_cache_data.get("vault_key_id")
            if not vault_key_id:
                logger.error(f"Vault key ID missing for user {user_id}")
                raise HTTPException(status_code=500, detail="Subscription encryption key temporarily unavailable")
            
            new_encrypted_credits, _ = await encryption_service.encrypt_with_user_key(
                str(new_total_credits),
                vault_key_id
            )

            purchase_settlement = await begin_purchase_settlement(
                directus_service,
                settlement_key=f"stripe_subscription:{invoice_id}",
                provider="stripe",
                purchase_type="subscription_renewal",
                credits_sold=total_credits_to_add,
            )
            if purchase_settlement.get("state") == "completed":
                return {"status": "already_processed"}
            if not purchase_settlement.get("_created"):
                logger.error("Subscription settlement requires reconciliation before retry")
                return {"status": "settlement_reconciliation_required"}
            
            # Update Directus
            update_success = await directus_service.update_user(
                user_id,
                {"encrypted_credit_balance": new_encrypted_credits}
            )
            
            if update_success:
                logger.info(f"Successfully added {total_credits_to_add} credits to user {user_id} (subscription renewal)")
                await complete_purchase_settlement(directus_service, purchase_settlement)
                await cache_service.record_credit_purchase(total_credits_to_add)
                await cache_service.update_liability(total_credits_to_add)
                await cache_service.increment_json_stat("purchases_by_provider", "stripe_subscription")
                
                # Update cache
                user_cache_data["credits"] = new_total_credits
                await cache_service.set_user(user_cache_data, user_id=user_id)
                
                # Broadcast credit update
                try:
                    await cache_service.publish_event(
                        channel=f"user_updates::{user_id}",
                        event_data={
                            "event_for_client": "user_credits_updated",
                            "user_id_uuid": user_id,
                            "payload": {"credits": new_total_credits}
                        }
                    )
                    
                    await manager.broadcast_to_user_specific_event(
                        user_id=user_id,
                        event_name="user_credits_updated",
                        payload={"credits": new_total_credits}
                    )
                    
                    logger.info(f"Broadcasted credit update for subscription renewal to user {user_id}")
                except Exception as pub_exc:
                    logger.error(f"Failed to broadcast subscription renewal credits for user {user_id}: {pub_exc}", exc_info=True)
            else:
                logger.error(f"Failed to update credits for user {user_id} subscription renewal")
                raise HTTPException(status_code=500, detail="Failed to update subscription credits")
        
        elif provider_name == "stripe" and event_type == "customer.subscription.deleted":
            # Handle subscription cancellation
            subscription_data = event_payload.get("data", {}).get("object", {})
            subscription_id = subscription_data.get("id")
            
            if subscription_id:
                team_profiles = await directus_service.get_items(
                    "billing_profiles", params={"filter": {"owner_kind": {"_eq": "team"}, "monthly_subscription_id": {"_eq": subscription_id}}, "limit": 1},
                    no_cache=True, admin_required=True,
                )
                if team_profiles:
                    await BillingProfileService(directus_service, encryption_service).update_profile(
                        "team", team_profiles[0]["owner_id"],
                        {"monthly_subscription_status": "canceled"},
                    )
                    return {"status": "team_subscription_deleted"}
                # Update user's subscription status to canceled
                user_data = await directus_service.get_user_by_subscription_id(subscription_id)
                if user_data:
                    user_id = user_data.get("id")
                    await directus_service.update_user(
                        user_id,
                        {"subscription_status": "canceled"}
                    )
                    logger.info(f"Updated subscription status to canceled for user {user_id}")
                    # Track subscription cancellation for financial analytics
                    try:
                        await cache_service.increment_stat("subscription_cancellations")
                    except Exception as _cancel_err:
                        logger.warning(f"Failed to increment subscription_cancellations stat: {_cancel_err}")
        
        elif provider_name == "stripe" and event_type == "invoice.payment_failed":
            # Handle failed subscription payment
            invoice_data = event_payload.get("data", {}).get("object", {})
            subscription_id = invoice_data.get("subscription") or ((invoice_data.get("parent") or {}).get("subscription_details") or {}).get("subscription")
            
            if subscription_id:
                team_profiles = await directus_service.get_items(
                    "billing_profiles", params={"filter": {"owner_kind": {"_eq": "team"}, "monthly_subscription_id": {"_eq": subscription_id}}, "limit": 1},
                    no_cache=True, admin_required=True,
                )
                if team_profiles:
                    await BillingProfileService(directus_service, encryption_service).update_profile(
                        "team", team_profiles[0]["owner_id"], {"monthly_subscription_status": "past_due"},
                    )
                    return {"status": "team_subscription_payment_failed"}
                logger.warning(f"Subscription payment failed for subscription {subscription_id}")
                user_data = await directus_service.get_user_by_subscription_id(subscription_id)
                if user_data:
                    user_id = user_data.get("id")
                    await directus_service.update_user(
                        user_id,
                        {"subscription_status": "past_due"}
                    )
                    logger.info(f"Updated subscription status to past_due for user {user_id}")
        
        elif provider_name == "stripe" and event_type == "customer.subscription.updated":
            # Handle subscription updates (e.g., status changes)
            subscription_data = event_payload.get("data", {}).get("object", {})
            subscription_id = subscription_data.get("id")
            new_status = subscription_data.get("status")
            current_period_end = subscription_data.get("current_period_end")
            
            if subscription_id:
                team_profiles = await directus_service.get_items(
                    "billing_profiles", params={"filter": {"owner_kind": {"_eq": "team"}, "monthly_subscription_id": {"_eq": subscription_id}}, "limit": 1},
                    no_cache=True, admin_required=True,
                )
                if team_profiles:
                    next_date = datetime.fromtimestamp(current_period_end, tz=timezone.utc).isoformat() if current_period_end else None
                    await BillingProfileService(directus_service, encryption_service).update_profile(
                        "team", team_profiles[0]["owner_id"],
                        {"monthly_subscription_status": new_status, "monthly_next_billing_date": next_date},
                    )
                    return {"status": "team_subscription_updated"}
                user_data = await directus_service.get_user_by_subscription_id(subscription_id)
                if user_data:
                    user_id = user_data.get("id")
                    # datetime is already imported at the top of the file
                    next_billing_date = datetime.fromtimestamp(current_period_end).isoformat() if current_period_end else None
                    
                    update_payload = {
                        "subscription_status": new_status
                    }
                    if next_billing_date:
                        update_payload["next_billing_date"] = next_billing_date
                    
                    await directus_service.update_user(user_id, update_payload)
                    logger.info(f"Updated subscription status to {new_status} for user {user_id}")
        
        # Handle chargeback/dispute events (Stripe only)
        elif provider_name == "stripe" and event_type in ["charge.dispute.created", "charge.dispute.updated"]:
            # Handle chargeback/dispute
            dispute_data = event_payload.get("data", {}).get("object", {})
            charge_id = dispute_data.get("charge")
            dispute_id = dispute_data.get("id")
            dispute_status = dispute_data.get("status")
            dispute_created = dispute_data.get("created")
            
            logger.warning(
                f"Chargeback/dispute event received: {event_type}, "
                f"dispute_id={dispute_id}, charge_id={charge_id}, status={dispute_status}"
            )
            
            if not charge_id:
                logger.error(f"Dispute {dispute_id} missing charge_id")
                return {"status": "dispute_missing_charge_id"}
            
            # Get PaymentIntent from charge to find order_id
            try:
                # Use payment_service provider to retrieve charge
                # The provider should be a StripeService instance with initialized API key
                if provider_name != "stripe":
                    logger.error(f"Chargeback handling only supported for Stripe, got {provider_name}")
                    return {"status": "unsupported_provider"}
                
                # Import stripe here to avoid circular imports
                # The StripeService sets stripe.api_key globally during initialization
                import stripe as stripe_lib
                
                # Retrieve the charge to get the payment_intent_id
                charge = stripe_lib.Charge.retrieve(charge_id)
                
                # payment_intent can be a string ID or None
                payment_intent_id = charge.payment_intent
                
                if not payment_intent_id:
                    logger.error(f"Charge {charge_id} missing payment_intent_id")
                    return {"status": "charge_missing_payment_intent"}
                
                # If payment_intent is an expanded object, extract the ID
                if isinstance(payment_intent_id, dict):
                    payment_intent_id = payment_intent_id.get("id")
                
                if not payment_intent_id:
                    logger.error(f"Could not extract payment_intent_id from charge {charge_id}")
                    return {"status": "charge_missing_payment_intent"}
                
                # Find invoice by order_id (payment_intent_id) and update chargeback status
                # First, try to get order from cache to find user_id
                cached_order_data = await cache_service.get_order(payment_intent_id)
                
                # Convert dispute created timestamp to datetime
                dispute_datetime = datetime.fromtimestamp(dispute_created, tz=timezone.utc)
                dispute_iso = dispute_datetime.isoformat()
                
                # Query invoices collection by order_id to find and update the invoice
                invoice_params = {
                    "filter[order_id][_eq]": payment_intent_id,
                    "limit": 1
                }
                invoices = await directus_service.get_items("invoices", invoice_params)
                
                if invoices and len(invoices) > 0:
                    invoice = invoices[0]
                    invoice_id = invoice.get("id")
                    
                    if invoice_id:
                        # Update invoice with chargeback information
                        invoice_update_payload = {
                            "has_chargeback": True,
                            "chargeback_date": dispute_iso
                        }
                        update_success = await directus_service.update_item(
                            "invoices",
                            invoice_id,
                            invoice_update_payload
                        )
                        
                        if update_success:
                            logger.info(
                                f"Updated invoice {invoice_id} with chargeback status: "
                                f"has_chargeback=True, chargeback_date={dispute_iso}"
                            )
                        else:
                            logger.error(
                                f"Failed to update invoice {invoice_id} with chargeback status"
                            )
                    else:
                        logger.warning(f"Invoice found but missing ID for order {payment_intent_id}")
                else:
                    logger.warning(
                        f"No invoice found for order_id {payment_intent_id}. "
                        f"Chargeback may have occurred before invoice was created."
                    )
                
                # Handle user tier reset if we have user_id
                if cached_order_data:
                    user_id = cached_order_data.get("user_id")
                    if user_id:
                        # Handle chargeback in tier service (resets months counter, downgrades tier)
                        await tier_service.handle_chargeback(
                            user_id=user_id,
                            invoice_order_id=payment_intent_id,
                            chargeback_date=dispute_datetime
                        )
                        
                        logger.info(
                            f"Processed chargeback for user {user_id}, order {payment_intent_id}, "
                            f"dispute_id={dispute_id}"
                        )
                    else:
                        logger.warning(f"Cached order {payment_intent_id} missing user_id")
                else:
                    # If order not in cache, try to find user from invoice user_id_hash
                    # This is a fallback for cases where cache has expired
                    if invoices and len(invoices) > 0:
                        invoice = invoices[0]
                        user_id_hash = invoice.get("user_id_hash")
                        
                        if user_id_hash:
                            logger.info(
                                f"Order {payment_intent_id} not in cache, but invoice found. "
                                f"User tier reset skipped (would need user_id to decrypt user_id_hash). "
                                f"Invoice chargeback status updated."
                            )
                        else:
                            logger.warning(
                                f"Order {payment_intent_id} not found in cache and invoice missing user_id_hash. "
                                f"Cannot process user tier reset."
                            )
                    else:
                        logger.warning(
                            f"Order {payment_intent_id} not found in cache and no invoice found. "
                            f"Cannot process chargeback for user tier."
                        )
                    
            # TODO(audit-2026-03-19): Chargeback exception falls through to HTTP 200 — provider stops retrying, fraudulent credits not revoked. Should raise HTTPException(500).
            except Exception as dispute_exc:
                logger.error(
                    f"Error processing chargeback/dispute {dispute_id}: {str(dispute_exc)}",
                    exc_info=True
                )
        
        # ===== Dashboard-Initiated Refund Handlers =====
        # These handle refunds issued from the Stripe Dashboard.
        # The money has already been returned to the customer by the provider.
        # We need to: (1) deduct credits, (2) record in Invoice Ninja, (3) mark invoice as refunded.
        # No refund email is sent here because we don't have the email_encryption_key
        # (zero-knowledge: it's only available when the user is present in the browser).

        elif provider_name == "stripe" and event_type == "charge.refunded":
            logger.info(f"Processing dashboard-initiated refund webhook: {event_type} from {provider_name}")
            try:
                # Extract the refund amount and the order ID used in our invoices table.
                # charge.refunded → data.object.payment_intent is our order_id
                charge_obj = (event_payload.get("data") or {}).get("object") or {}
                # amount_refunded is cumulative; to get the latest refund, check refunds list
                refund_amount_from_webhook = charge_obj.get("amount_refunded", 0)
                refund_currency_from_webhook = charge_obj.get("currency", "usd")
                stripe_pi_id = charge_obj.get("payment_intent")
                if not stripe_pi_id:
                    logger.warning("Stripe charge.refunded event missing payment_intent. Skipping.")
                    return {"status": "received_missing_payment_intent"}
                # Look up invoice by order_id (which is the PaymentIntent ID for Stripe)
                invoice_lookup_field = "order_id"
                invoice_lookup_value = stripe_pi_id

                # Look up the invoice in Directus
                invoices_found = await directus_service.get_items(
                    "invoices",
                    params={"filter": {invoice_lookup_field: {"_eq": invoice_lookup_value}}}
                )

                if not invoices_found or len(invoices_found) == 0:
                    if provider_name == "stripe" and invoice_lookup_field == "order_id":
                        invoices_found = await directus_service.get_items(
                            "invoices",
                            params={"filter": {"provider_order_id": {"_eq": invoice_lookup_value}}}
                        )

                    if not invoices_found or len(invoices_found) == 0:
                        logger.warning(
                            f"Dashboard refund: no invoice found for {invoice_lookup_field}={invoice_lookup_value} "
                            f"(event: {event_type}, provider: {provider_name}). "
                            f"This may be a refund for an order not tracked in our system."
                        )
                        return {"status": "received_no_matching_invoice"}

                refund_invoice = invoices_found[0]
                refund_invoice_id = refund_invoice.get("id")

                # Idempotency: skip if already refunded
                existing_refund_status = refund_invoice.get("refund_status", "none")
                if existing_refund_status == "completed":
                    logger.info(
                        f"Dashboard refund: invoice {refund_invoice_id} already marked as refunded. Skipping."
                    )
                    return {"status": "already_refunded"}

                # Handle async refund completion: if the invoice has refund_status='pending',
                # it means we already deducted credits when the user initiated the refund
                # (e.g. Revolut Pay async refund). Just finalize the status without re-deducting.
                if existing_refund_status == "pending":
                    logger.info(
                        f"Async refund completed: invoice {refund_invoice_id} was pending, "
                        f"now marking as completed. Credits were already deducted at initiation."
                    )
                    await directus_service.update_item("invoices", refund_invoice_id, {
                        "refund_status": "completed"
                    })
                    return {"status": "async_refund_completed"}

                # Find the user by user_id_hash to deduct credits
                user_id_hash = refund_invoice.get("user_id_hash")
                if not user_id_hash:
                    logger.error(f"Dashboard refund: invoice {refund_invoice_id} missing user_id_hash.")
                    return {"status": "received_missing_user_hash"}

                # Look up user from cache to get vault_key_id and current credits.
                # We need the user_id (not hash) to access their Vault key and cache entry.
                # Search all users in cache by hash — expensive but necessary for webhook path.
                refund_user_id = None
                refund_vault_key_id = None
                refund_user_cache = None

                # Since we can't filter by hash in directus_users, we need a different approach.
                # The user_id_hash is SHA-256(user_id). We need the original user_id.
                # In the webhook context, we don't have it directly. However, the cache service
                # stores user data by user_id. We need to look this up.
                # Strategy: query the cache for all user IDs and check hashes. This is expensive
                # and not viable at scale. Instead, let's look at what other webhook handlers do.

                # For now, we'll look up the user via the order cache (if still available)
                # or via the Directus users table vault_key_id lookup.
                # Since the order cache has a 1hr TTL, it likely expired for dashboard refunds.
                # We need to find the user_id from the invoice data.

                # Alternative approach: store user_id_hash → user_id mapping in a separate lookup,
                # or add an encrypted_user_id field to invoices. For now, we'll scan Directus users
                # and compute hashes — but this won't work at scale.

                # Practical approach: look up the user from the existing cache by iterating,
                # OR store the user_id in the order cache with a longer TTL.
                # Since this is a V1 webhook handler, let's query Directus users with the Vault.

                # Actually, we can use the cached order data if it exists:
                cached_order = await cache_service.get_order(
                    invoice_lookup_value if invoice_lookup_field == "order_id"
                    else refund_invoice.get("order_id", "")
                )
                if cached_order:
                    refund_user_id = cached_order.get("user_id")

                if not refund_user_id:
                    # Fallback: search Directus users table for the user_id whose hash matches.
                    # This requires checking SHA-256(id) == user_id_hash for each user.
                    # Not efficient, but necessary for dashboard refunds where order cache expired.
                    all_users = await directus_service.get_items(
                        "directus_users",
                        params={"fields": ["id", "vault_key_id"], "limit": -1}
                    )
                    if all_users:
                        for u in all_users:
                            uid = u.get("id", "")
                            if hashlib.sha256(uid.encode()).hexdigest() == user_id_hash:
                                refund_user_id = uid
                                refund_vault_key_id = u.get("vault_key_id")
                                break

                if not refund_user_id:
                    logger.error(
                        f"Dashboard refund: cannot find user for invoice {refund_invoice_id} "
                        f"(user_id_hash={user_id_hash[:16]}...). Cannot deduct credits."
                    )
                    # Still mark the invoice as refunded even if we can't find the user,
                    # to prevent double-processing. The credit deduction will need manual fix.
                    await directus_service.update_item("invoices", refund_invoice_id, {
                        "refund_status": "completed",
                        "refunded_at": datetime.now(timezone.utc).isoformat(),
                    })
                    return {"status": "received_user_not_found"}

                # Get vault_key_id if not already found
                if not refund_vault_key_id:
                    user_record = await directus_service.get_user(refund_user_id)
                    if user_record:
                        refund_vault_key_id = user_record.get("vault_key_id")

                if not refund_vault_key_id:
                    logger.error(f"Dashboard refund: user {refund_user_id} missing vault_key_id.")
                    await directus_service.update_item("invoices", refund_invoice_id, {
                        "refund_status": "completed",
                        "refunded_at": datetime.now(timezone.utc).isoformat(),
                    })
                    return {"status": "received_missing_vault_key"}

                # Decrypt the invoice's original amount and credits to calculate proportional deduction
                encrypted_amount = refund_invoice.get("encrypted_amount")
                encrypted_credits = refund_invoice.get("encrypted_credits_purchased")

                if not encrypted_amount or not encrypted_credits:
                    logger.error(f"Dashboard refund: invoice {refund_invoice_id} missing encrypted fields.")
                    await directus_service.update_item("invoices", refund_invoice_id, {
                        "refund_status": "completed",
                        "refunded_at": datetime.now(timezone.utc).isoformat(),
                    })
                    return {"status": "received_missing_encrypted_data"}

                original_amount_cents = int(
                    await encryption_service.decrypt_with_user_key(encrypted_amount, refund_vault_key_id)
                )
                original_credits = int(
                    await encryption_service.decrypt_with_user_key(encrypted_credits, refund_vault_key_id)
                )

                # Calculate credits to deduct proportionally based on refund amount
                if original_amount_cents > 0 and refund_amount_from_webhook > 0:
                    credits_to_deduct = round(original_credits * refund_amount_from_webhook / original_amount_cents)
                    credits_to_deduct = min(credits_to_deduct, original_credits)  # Never deduct more than purchased
                else:
                    credits_to_deduct = original_credits  # Full refund fallback

                logger.info(
                    f"Dashboard refund: deducting {credits_to_deduct} credits for user {refund_user_id} "
                    f"(refund={refund_amount_from_webhook}/{original_amount_cents} cents, "
                    f"credits={credits_to_deduct}/{original_credits})"
                )

                # Deduct credits from user account
                refund_user_cache = await cache_service.get_user_by_id(refund_user_id) or {}
                current_credits = refund_user_cache.get("credits", 0)
                new_credits = max(0, current_credits - credits_to_deduct)

                encrypted_new_balance, _ = await encryption_service.encrypt_with_user_key(
                    str(new_credits), refund_vault_key_id
                )
                await directus_service.update_user(refund_user_id, {
                    "encrypted_credit_balance": encrypted_new_balance
                })

                # Update cache
                refund_user_cache["credits"] = new_credits
                await cache_service.update_user(refund_user_id, refund_user_cache)

                # Broadcast credit update via WebSocket
                try:
                    await cache_service.publish_event(
                        user_id=refund_user_id,
                        event_data={
                            "event_for_client": "user_credits_updated",
                            "user_id_uuid": refund_user_id,
                            "payload": {"credits": new_credits}
                        }
                    )
                except Exception as ws_exc:
                    logger.warning(f"Dashboard refund: failed to broadcast credit update: {ws_exc}")

                # Encrypt refund data for invoice record
                encrypted_refunded_credits, _ = await encryption_service.encrypt_with_user_key(
                    str(credits_to_deduct), refund_vault_key_id
                )
                encrypted_refund_amount, _ = await encryption_service.encrypt_with_user_key(
                    str(refund_amount_from_webhook), refund_vault_key_id
                )

                # Update invoice with refund information
                await directus_service.update_item("invoices", refund_invoice_id, {
                    "refund_status": "completed",
                    "refunded_at": datetime.now(timezone.utc).isoformat(),
                    "encrypted_refunded_credits": encrypted_refunded_credits,
                    "encrypted_refund_amount": encrypted_refund_amount,
                })

                refund_invoice_provider = refund_invoice.get("provider") or provider_name

                # Record in Invoice Ninja (accounting) — no email, no PDF, just the accounting entry.
                # Skip managed payments because Stripe/Link is the Merchant of Record.
                # We only record direct Stripe transactions where OpenMates is the seller of record.
                if refund_invoice_provider == "stripe_managed":
                    logger.info(
                        f"Dashboard refund: skipping Invoice Ninja for managed Stripe refund "
                        f"(invoice {refund_invoice_id}). Stripe/Link is MoR."
                    )
                else:
                    try:
                        from backend.core.api.app.services.invoiceninja.invoiceninja import InvoiceNinjaService
                        invoice_ninja_service = InvoiceNinjaService()

                        # We need minimal info for Invoice Ninja: user hash, order ID, amount, currency
                        await invoice_ninja_service.process_refund_transaction(
                            user_hash=user_id_hash,
                            external_order_id=refund_invoice.get("order_id", ""),
                            invoice_id=refund_invoice_id,
                            customer_firstname="User",
                            customer_lastname=user_id_hash[:8],
                            customer_account_id=user_id_hash[:12],
                            customer_country_code="XX",  # Unknown for webhook-initiated refunds
                            refund_amount_value=refund_amount_from_webhook / 100.0,
                            currency_code=refund_currency_from_webhook.upper(),
                            refund_date=datetime.now(timezone.utc).strftime("%Y-%m-%d"),
                            payment_processor=refund_invoice_provider,
                            custom_credit_note_number=f"CN-DASHBOARD-{refund_invoice_id[:8]}",
                        )
                        logger.info(f"Dashboard refund: recorded in Invoice Ninja for invoice {refund_invoice_id}")
                    except Exception as ninja_exc:
                        # Don't fail the webhook response if Invoice Ninja recording fails
                        logger.error(
                            f"Dashboard refund: failed to record in Invoice Ninja for invoice "
                            f"{refund_invoice_id}: {ninja_exc}",
                            exc_info=True
                        )

                logger.info(
                    f"Dashboard refund processed: invoice={refund_invoice_id}, user={refund_user_id}, "
                    f"credits_deducted={credits_to_deduct}, new_balance={new_credits}, "
                    f"provider={provider_name}"
                )

            except Exception as refund_webhook_exc:
                logger.error(
                    f"Error processing dashboard-initiated refund webhook "
                    f"({event_type} from {provider_name}): {refund_webhook_exc}",
                    exc_info=True
                )

        # ===== Async Refund Failure Handler (Revolut Pay, Wero, etc.) =====
        # When a refund is initiated for a redirect-based payment method, Stripe may return
        # status='pending'. If the refund fails asynchronously, Stripe sends a refund.failed event.
        # We need to: (1) reverse the credit deduction, (2) update invoice refund_status to 'failed',
        # (3) return the refund amount to the Stripe balance.
        elif provider_name == "stripe" and event_type == "refund.failed":
            logger.warning(f"Processing async refund failure webhook: {event_type}")
            try:
                refund_obj = (event_payload.get("data", {}) or {}).get("object", {}) or {}
                failed_refund_id = refund_obj.get("id")
                failed_payment_intent = refund_obj.get("payment_intent")
                failed_amount = refund_obj.get("amount", 0)
                failed_currency = refund_obj.get("currency", "eur")
                failure_reason = refund_obj.get("failure_reason", "unknown")

                logger.warning(
                    f"Async refund {failed_refund_id} failed for PaymentIntent {failed_payment_intent}. "
                    f"Amount: {failed_amount} {failed_currency}. Reason: {failure_reason}"
                )

                if not failed_payment_intent:
                    logger.error("refund.failed event missing payment_intent. Cannot reverse credit deduction.")
                    return {"status": "refund_failed_no_payment_intent"}

                # Find the invoice by PaymentIntent ID. Managed Checkout stores the
                # session in order_id and the PaymentIntent in provider_order_id.
                failed_invoices = await directus_service.get_items("invoices", {
                    "filter": {
                        "_or": [
                            {"order_id": {"_eq": failed_payment_intent}},
                            {"provider_order_id": {"_eq": failed_payment_intent}},
                        ]
                    },
                    "limit": 1
                })

                if not failed_invoices:
                    logger.warning(
                        f"refund.failed: no invoice found for order_id={failed_payment_intent}. "
                        f"This may be a refund for an order not tracked in our system."
                    )
                    return {"status": "refund_failed_no_invoice"}

                failed_invoice = failed_invoices[0]
                failed_invoice_id = failed_invoice.get("id")
                existing_refund_status = failed_invoice.get("refund_status", "none")

                # Only reverse if the invoice is in 'pending' refund state (async refund that was waiting)
                if existing_refund_status != "pending":
                    logger.info(
                        f"refund.failed: invoice {failed_invoice_id} has refund_status='{existing_refund_status}', "
                        f"not 'pending'. Skipping credit reversal (may have been already handled)."
                    )
                    # Still update status to reflect the failure
                    await directus_service.update_item("invoices", failed_invoice_id, {
                        "refund_status": "failed"
                    })
                    return {"status": "refund_failed_status_updated"}

                # Reverse the credit deduction: add back the credits that were deducted
                user_id_hash = failed_invoice.get("user_id_hash")
                if user_id_hash:
                    # Find the user to restore credits
                    refund_fail_user_id = None
                    refund_fail_vault_key_id = None

                    # Try order cache first
                    cached_order = await cache_service.get_order(failed_payment_intent)
                    if cached_order:
                        refund_fail_user_id = cached_order.get("user_id")

                    if not refund_fail_user_id:
                        # Brute-force lookup by user_id_hash (same approach as dashboard refund handler)
                        all_users = await directus_service.get_items("directus_users", {"limit": -1, "fields": ["id", "vault_key_id"]})
                        import hashlib
                        for u in (all_users or []):
                            uid = u.get("id", "")
                            if hashlib.sha256(uid.encode()).hexdigest() == user_id_hash:
                                refund_fail_user_id = uid
                                refund_fail_vault_key_id = u.get("vault_key_id")
                                break

                    if refund_fail_user_id:
                        if not refund_fail_vault_key_id:
                            user_record = await directus_service.get_user(refund_fail_user_id)
                            if user_record:
                                refund_fail_vault_key_id = user_record.get("vault_key_id")

                        if refund_fail_vault_key_id:
                            # Decrypt the refunded credits amount from the invoice
                            encrypted_refunded_credits = failed_invoice.get("encrypted_refunded_credits")
                            if encrypted_refunded_credits:
                                try:
                                    credits_to_restore_str = await encryption_service.decrypt_with_user_key(
                                        encrypted_refunded_credits, refund_fail_vault_key_id
                                    )
                                    credits_to_restore = int(credits_to_restore_str) if credits_to_restore_str else 0

                                    if credits_to_restore > 0:
                                        refund_fail_user_cache = await cache_service.get_user_by_id(refund_fail_user_id) or {}
                                        current_credits = refund_fail_user_cache.get("credits", 0)
                                        restored_credits = current_credits + credits_to_restore

                                        # Update in Directus
                                        encrypted_restored, _ = await encryption_service.encrypt_with_user_key(
                                            str(restored_credits), refund_fail_vault_key_id
                                        )
                                        # The balance column is encrypted_credit_balance; the old key had no
                                        # column, so the restore lived only in the cache until it expired.
                                        await directus_service.update_user(refund_fail_user_id, {
                                            "encrypted_credit_balance": encrypted_restored
                                        })

                                        # Update in cache
                                        refund_fail_user_cache["credits"] = restored_credits
                                        await cache_service.update_user(refund_fail_user_id, refund_fail_user_cache)

                                        logger.info(
                                            f"refund.failed: restored {credits_to_restore} credits for user {refund_fail_user_id} "
                                            f"(was {current_credits}, now {restored_credits})"
                                        )

                                        # Broadcast credit update via WebSocket
                                        try:
                                            await cache_service.publish_event(
                                                user_id=refund_fail_user_id,
                                                event_data={
                                                    "event_for_client": "user_credits_updated",
                                                    "user_id_uuid": refund_fail_user_id,
                                                    "payload": {"credits": restored_credits}
                                                }
                                            )
                                        except Exception as ws_exc:
                                            logger.warning(f"refund.failed: could not broadcast credit update: {ws_exc}")

                                except Exception as restore_exc:
                                    logger.error(f"refund.failed: error restoring credits for user {refund_fail_user_id}: {restore_exc}", exc_info=True)

                # Mark invoice as refund failed
                await directus_service.update_item("invoices", failed_invoice_id, {
                    "refund_status": "failed"
                })

                logger.warning(
                    f"Async refund failure processed: invoice={failed_invoice_id}, "
                    f"refund={failed_refund_id}, reason={failure_reason}. Credits restored."
                )
                return {"status": "refund_failed_processed"}

            except Exception as refund_fail_exc:
                logger.error(
                    f"Error processing refund.failed webhook: {refund_fail_exc}",
                    exc_info=True
                )

        else:
            logger.info(f"Ignoring webhook event type: {event_type} from {provider_name}")

    except HTTPException as e:
        raise e
    except Exception as e:
        logger.error(f"Unexpected error processing webhook: {str(e)}", exc_info=True)
        # TODO(audit-2026-03-19): Returns HTTP 200 with "internal_server_error" status — provider interprets 2xx as success and stops retrying. Should raise HTTPException(500) for processing failures.
        return {"status": "internal_server_error"}

    return {"status": "received"}

@router.post("/order-status", response_model=OrderStatusResponse)
@limiter.limit("30/minute")  # Allow frequent polling for order status updates
async def get_order_status(
    request: Request,
    status_request: OrderStatusRequest,
    payment_service: PaymentService = Depends(get_payment_service),
    cache_service: CacheService = Depends(get_cache_service),
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
    encryption_service: EncryptionService = Depends(get_encryption_service),
):
    order_id = status_request.order_id
    logger.info(f"Fetching status for order {order_id} for user {current_user.id}")
    try:
        cached_order_data = await cache_service.get_order(order_id)
        if not cached_order_data or cached_order_data.get("user_id") != current_user.id:
            raise HTTPException(status_code=404, detail="Order not found")
        context = await BillingProfileService(directus_service, encryption_service).get_order_context(order_id)
        if context.get("owner_kind") == "team":
            raise HTTPException(status_code=404, detail="Order not found")

        order_details = await payment_service.get_order(order_id)
        if not order_details:
            raise HTTPException(status_code=404, detail="Order not found")

        order_state = order_details.get("status")
        internal_status = cached_order_data.get("status")

        if not order_state:
            raise HTTPException(status_code=502, detail="Could not determine order status.")

        user_credits: Optional[int] = None
        final_state = order_state

        # Normalize status for frontend display
        if order_state.upper() in ("SUCCEEDED", "COMPLETED"):
            final_state = "COMPLETED"
        elif order_state.upper() in (
            "REQUIRES_PAYMENT_METHOD", "REQUIRES_CONFIRMATION",
            "REQUIRES_ACTION", "PENDING"
        ):
            final_state = "PENDING"
        elif order_state.upper() in ("CANCELED", "FAILED"):
            final_state = "FAILED"

        if final_state == "COMPLETED":
            if internal_status == "completed":
                user_cache_data = await cache_service.get_user_by_id(current_user.id)
                if user_cache_data:
                    user_credits = user_cache_data.get('credits')
            else:
                final_state = "PENDING_CONFIRMATION" # Still waiting for backend processing

        return OrderStatusResponse(order_id=order_id, state=final_state, current_credits=user_credits)

    except HTTPException as e:
        raise e
    except Exception as e:
        logger.error(f"Error fetching order status for {order_id}: {str(e)}", exc_info=True)
        raise HTTPException(status_code=500, detail="Internal server error.")

@router.post("/save-payment-method")
@limiter.limit("5/minute")  # Very sensitive - prevent abuse of payment method storage
async def save_payment_method(
    request: Request,
    request_data: SavePaymentMethodRequest,
    current_user: User = Depends(get_current_user),
    payment_service: PaymentService = Depends(get_payment_service),
    encryption_service: EncryptionService = Depends(get_encryption_service),
    directus_service: DirectusService = Depends(get_directus_service),
    cache_service: CacheService = Depends(get_cache_service)
):
    """
    Save the payment method ID from a successful payment for future subscription use.
    Creates a Stripe customer immediately and attaches the payment method to it.
    This must be done right after payment to avoid Stripe's restriction on reusing
    payment methods that were used without being attached to a customer.
    
    The payment_method ID is encrypted with the user's vault key.
    The customer_id is stored in cleartext (not sensitive).
    """
    logger.info(f"Saving payment method for user {current_user.id}, payment_intent_id: {request_data.payment_intent_id}")
    
    try:
        # Get payment method ID from the successful PaymentIntent
        if payment_service.provider_name != "stripe":
            raise HTTPException(status_code=400, detail="Subscriptions only supported with Stripe")
        
        payment_method_id = await payment_service.provider.get_payment_method(
            request_data.payment_intent_id
        )
        
        if not payment_method_id:
            raise HTTPException(status_code=404, detail="Payment method not found")
        
        # Get user email for customer creation
        user_cache_data = await cache_service.get_user_by_id(current_user.id)
        email = None
        
        if user_cache_data and user_cache_data.get('email'):
            email = user_cache_data.get('email')
        else:
            # Email not in cache - use placeholder that Stripe accepts
            logger.warning(f"Email not found in cache for user {current_user.id}, using placeholder")
            email = f"user-{current_user.id}@openmates.local"
        
        # Get or create customer for payment method
        # CRITICAL: Payment method may already be attached to a customer if PaymentIntent was created with customer + setup_future_usage
        # In that case, we should use the existing customer instead of creating a new one
        existing_customer_id = current_user.stripe_customer_id if hasattr(current_user, 'stripe_customer_id') else None
        
        customer_result = await payment_service.provider.get_or_create_customer_for_payment_method(
            email=email,
            payment_method_id=payment_method_id,
            existing_customer_id=existing_customer_id
        )
        
        if not customer_result:
            logger.error(f"Failed to get or create customer for user {current_user.id}. Payment method may not be reusable for subscriptions.")
            # Still save the payment method - we'll handle subscription creation differently
            # (e.g., using SetupIntent to collect a new payment method)
            customer_id = None
        else:
            customer_id = customer_result['customer_id']
            if existing_customer_id and customer_id == existing_customer_id:
                logger.info(f"Using existing Stripe customer {customer_id} for user {current_user.id}")
            else:
                logger.info(f"Got/created Stripe customer {customer_id} for user {current_user.id}")
        
        # Encrypt payment_method_id with user's vault key
        vault_key_id = current_user.vault_key_id
        if not vault_key_id:
            raise HTTPException(status_code=500, detail="User vault key not found")
        
        encrypted_payment_method_id, _ = await encryption_service.encrypt_with_user_key(
            payment_method_id,
            vault_key_id
        )
        
        # Prepare update payload
        update_payload = {"encrypted_payment_method_id": encrypted_payment_method_id}
        if customer_id:
            update_payload["stripe_customer_id"] = customer_id
        
        # CACHE-FIRST STRATEGY: update_user() updates cache FIRST, then Directus
        # This ensures get_current_user will return the updated payment method immediately
        # The update_user method handles cache updates internally following the cache-first pattern
        update_success = await directus_service.update_user(
            current_user.id,
            update_payload
        )
        
        if not update_success:
            raise HTTPException(status_code=500, detail="Failed to save payment method")
        
        # CRITICAL: After updating user cache, also update cache_service's user cache
        # This ensures get_user_by_token -> get_user_by_id returns the updated payment method
        # The cache_service.update_user method updates the user_id-based cache
        try:
            await cache_service.update_user(current_user.id, update_payload)
            logger.debug(f"Updated cache_service user cache for user {current_user.id} with payment method")
        except Exception as cache_update_error:
            logger.warning(f"Failed to update cache_service user cache for user {current_user.id}: {cache_update_error}")
            # Don't fail the request - directus_service.update_user already updated its cache
        
        logger.info(f"Successfully saved payment method for user {current_user.id}" + 
                   (f" with customer {customer_id}" if customer_id else " (customer creation failed)"))
        return {"status": "success", "customer_created": customer_id is not None}
        
    except HTTPException as e:
        raise e
    except Exception as e:
        logger.error(f"Error saving payment method for user {current_user.id}: {str(e)}", exc_info=True)
        raise HTTPException(status_code=500, detail="Internal server error")

@router.post("/create-subscription", response_model=CreateSubscriptionResponse)
@limiter.limit("5/minute")  # Very sensitive - prevent abuse of subscription creation
async def create_subscription(
    request: Request,
    subscription_data: CreateSubscriptionRequest,
    current_user: User = Depends(get_current_user),
    payment_service: PaymentService = Depends(get_payment_service),
    encryption_service: EncryptionService = Depends(get_encryption_service),
    directus_service: DirectusService = Depends(get_directus_service),
    cache_service: CacheService = Depends(get_cache_service)
):
    """
    Create a monthly subscription for auto top-up via Stripe Embedded Checkout (Managed Payments).
    Returns a Checkout Session client_secret — the frontend mounts the embedded form.
    Stripe creates the subscription automatically when checkout completes.
    The webhook (checkout.session.completed + invoice.payment_succeeded) handles saving
    subscription details and granting credits respectively.
    """
    logger.info(f"Creating subscription checkout for user {current_user.id}: {subscription_data.credits_amount} credits in {subscription_data.currency}")

    if not subscription_data.return_url:
        raise HTTPException(status_code=400, detail="return_url is required for embedded subscription checkout")

    try:
        # Validate tier and subscription eligibility
        tier_info = get_tier_info(subscription_data.credits_amount, subscription_data.currency)
        if not tier_info:
            raise HTTPException(status_code=400, detail="Invalid credit amount or currency")
        if tier_info['bonus_credits'] == 0:
            raise HTTPException(status_code=400, detail="This tier does not support subscriptions")
        if payment_service.provider_name != "stripe":
            raise HTTPException(status_code=400, detail="Subscriptions only supported with Stripe")

        # Get or create Stripe customer so saved cards surface in Checkout
        customer_id = current_user.stripe_customer_id
        if not customer_id:
            user_cache_data = await cache_service.get_user_by_id(current_user.id)
            email_for_customer = (user_cache_data or {}).get('email') or f"user-{current_user.id}@openmates.local"
            customer_id = await payment_service.provider.get_or_create_customer(email_for_customer)
            if customer_id:
                await directus_service.update_user(current_user.id, {"stripe_customer_id": customer_id})
                logger.info(f"Created Stripe customer {customer_id} for user {current_user.id}")

        # Find the recurring Stripe price for this tier
        total_credits = subscription_data.credits_amount + tier_info['bonus_credits']
        product_name = f"{total_credits:,}".replace(",", ".") + " credits (monthly auto top-up)"
        price_id = await payment_service.provider._find_price_for_product(
            product_name, subscription_data.currency, recurring=True
        )
        if not price_id:
            raise HTTPException(
                status_code=500,
                detail=f"Subscription product not configured for {subscription_data.credits_amount} credits in {subscription_data.currency}. Please contact support."
            )

        billing_day_preference = subscription_data.billing_day_preference or getattr(current_user, 'subscription_billing_day_preference', None) or 'anniversary'
        if billing_day_preference not in ('anniversary', 'first_of_month'):
            raise HTTPException(status_code=400, detail="Invalid billing day preference. Must be 'anniversary' or 'first_of_month'")

        # For first_of_month billing: anchor the cycle to the 1st of next month
        billing_cycle_anchor = None
        if billing_day_preference == 'first_of_month':
            from datetime import datetime, timezone as _tz
            now = datetime.now(_tz.utc)
            month = now.month + 1 if now.month < 12 else 1
            year = now.year if now.month < 12 else now.year + 1
            billing_cycle_anchor = int(datetime(year, month, 1, tzinfo=_tz.utc).timestamp())

        # Create Checkout Session in subscription mode
        session_result = await payment_service.provider.create_checkout_session(
            price_id=price_id,
            mode="subscription",
            return_url=subscription_data.return_url,
            customer_id=customer_id,
            metadata={
                "user_id": current_user.id,
                "credits_amount": str(subscription_data.credits_amount),
                "bonus_credits": str(tier_info['bonus_credits']),
                "billing_day_preference": billing_day_preference,
            },
            billing_cycle_anchor=billing_cycle_anchor,
        )
        if not session_result:
            raise HTTPException(status_code=500, detail="Failed to create subscription checkout session")

        # Cache the session so the webhook can resolve user + tier when checkout completes
        await cache_service.set_order(
            order_id=session_result['id'],
            user_id=current_user.id,
            credits_amount=subscription_data.credits_amount,
            status="created",
            ttl=3600,
            currency=subscription_data.currency.lower(),
            provider="stripe",
            subscription_setup=True,
            bonus_credits=tier_info['bonus_credits'],
            billing_day_preference=billing_day_preference,
        )

        logger.info(f"Subscription Checkout Session {session_result['id']} created for user {current_user.id}")

        # Track subscription creation for financial analytics
        try:
            await cache_service.increment_stat("subscription_creations")
        except Exception as _sub_err:
            logger.warning(f"Failed to increment subscription_creations stat: {_sub_err}")

        return CreateSubscriptionResponse(
            order_id=session_result['id'],
            client_secret=session_result['client_secret'],
        )
        
    except HTTPException as e:
        raise e
    except Exception as e:
        logger.error(f"Error creating subscription for user {current_user.id}: {str(e)}", exc_info=True)
        raise HTTPException(status_code=500, detail="Internal server error")

@router.get("/subscription", response_model=GetSubscriptionResponse)
@limiter.limit("30/minute")  # Less sensitive read operation
async def get_subscription(
    request: Request,
    current_user: User = Depends(get_current_user),
    payment_service: PaymentService = Depends(get_payment_service)
):
    """
    Get the user's active subscription details.
    Bonus credits and price are calculated from pricing.yml based on the stored credits amount.
    
    Always returns 200 with an explicit `has_subscription` flag to avoid ambiguous 404s when a user simply
    doesn't have an active subscription.
    """
    logger.info(f"Fetching subscription for user {current_user.id}")
    
    try:
        # Check if user has a subscription
        if not current_user.stripe_subscription_id:
            return GetSubscriptionResponse(has_subscription=False, subscription=None)
        
        # Get subscription from Stripe
        if payment_service.provider_name != "stripe":
            raise HTTPException(status_code=400, detail="Subscriptions only supported with Stripe")
        
        subscription_result = await payment_service.provider.get_subscription(
            current_user.stripe_subscription_id
        )
        
        if not subscription_result:
            logger.warning(
                f"User {current_user.id} has stripe_subscription_id={current_user.stripe_subscription_id} "
                "but provider returned no subscription"
            )
            return GetSubscriptionResponse(has_subscription=False, subscription=None)
        
        # Get tier info from pricing.yml
        tier_info = get_tier_info(
            current_user.subscription_credits,
            current_user.subscription_currency or 'eur'
        )
        
        if not tier_info:
            logger.error(f"Tier not found for {current_user.subscription_credits} credits")
            # Provide fallback values
            tier_info = {
                'credits': current_user.subscription_credits,
                'bonus_credits': 0,
                'price': 0,
                'currency': current_user.subscription_currency or 'eur'
            }
        
        # Format next billing date
        next_billing_date = None
        if subscription_result.get('current_period_end'):
            from datetime import datetime
            next_billing_date = datetime.fromtimestamp(
                subscription_result['current_period_end']
            ).isoformat()
        
        return GetSubscriptionResponse(
            has_subscription=True,
            subscription=SubscriptionDetailsResponse(
                subscription_id=current_user.stripe_subscription_id,
                status=subscription_result['status'],
                credits_amount=tier_info['credits'],
                bonus_credits=tier_info['bonus_credits'],
                currency=tier_info['currency'],
                price=tier_info['price'],
                next_billing_date=next_billing_date,
                cancel_at_period_end=subscription_result.get('cancel_at_period_end', False),
                billing_day_preference=current_user.subscription_billing_day_preference or 'anniversary'
            )
        )
        
    except HTTPException as e:
        raise e
    except Exception as e:
        logger.error(f"Error fetching subscription for user {current_user.id}: {str(e)}", exc_info=True)
        raise HTTPException(status_code=500, detail="Internal server error")

@router.get("/has-payment-method", response_model=HasPaymentMethodResponse)
@limiter.limit("30/minute")  # Less sensitive read operation
async def has_payment_method(
    request: Request,
    current_user: User = Depends(get_current_user)
):
    """
    Check if the user has a saved payment method.
    Returns true if encrypted_payment_method_id exists in the user's profile.
    """
    logger.info(f"Checking payment method for user {current_user.id}")
    
    # Check if user has encrypted_payment_method_id
    has_payment_method = current_user.encrypted_payment_method_id is not None and current_user.encrypted_payment_method_id != ""
    
    logger.info(f"Payment method check result for user {current_user.id}: {has_payment_method}")
    return HasPaymentMethodResponse(has_payment_method=has_payment_method)

@router.get("/payment-methods", response_model=ListPaymentMethodsResponse)
@limiter.limit("30/minute")  # Less sensitive read operation
async def list_payment_methods(
    request: Request,
    current_user: User = Depends(get_current_user),
    payment_service: PaymentService = Depends(get_payment_service),
    encryption_service: EncryptionService = Depends(get_encryption_service)
):
    """
    List all payment methods saved for the current user.
    Returns list of payment methods from Stripe customer.
    """
    logger.info(f"Listing payment methods for user {current_user.id}")
    
    try:
        # Check if user has a Stripe customer ID
        if not current_user.stripe_customer_id:
            logger.info(f"User {current_user.id} has no Stripe customer ID - returning empty list")
            return ListPaymentMethodsResponse(payment_methods=[])
        
        # Saved payment methods are always Stripe-specific (Stripe customer + PaymentMethod objects).
        # We must use the Stripe provider directly, regardless of the currently active geo-detected
        # The active provider does NOT determine whether the user has saved Stripe methods.
        stripe_provider = payment_service._stripe_provider
        if stripe_provider is None:
            logger.info(f"No Stripe provider available -- returning empty payment methods list for user {current_user.id}")
            return ListPaymentMethodsResponse(payment_methods=[])

        # List payment methods from Stripe
        payment_methods = await stripe_provider.list_payment_methods(
            current_user.stripe_customer_id
        )
        
        logger.info(f"Found {len(payment_methods)} payment methods for user {current_user.id}")
        return ListPaymentMethodsResponse(payment_methods=payment_methods)
        
    except HTTPException as e:
        raise e
    except Exception as e:
        logger.error(f"Error listing payment methods for user {current_user.id}: {str(e)}", exc_info=True)
        raise HTTPException(status_code=500, detail="Internal server error")

@router.post("/process-payment-with-saved-method", response_model=ProcessPaymentWithSavedMethodResponse)
@limiter.limit("5/minute")  # Sensitive operation - prevent abuse
async def process_payment_with_saved_method(
    request: Request,
    payment_request: ProcessPaymentWithSavedMethodRequest,
    current_user: User = Depends(get_current_user),
    payment_service: PaymentService = Depends(get_payment_service),
    encryption_service: EncryptionService = Depends(get_encryption_service),
    cache_service: CacheService = Depends(get_cache_service),
    directus_service: DirectusService = Depends(get_directus_service),
    tier_service: PaymentTierService = Depends(get_payment_tier_service)
):
    """
    Process a payment using a saved payment method.
    Requires user to be authenticated (authentication should be done in frontend before calling this endpoint).
    """
    logger.info(f"Processing payment with saved method for user {current_user.id}")
    
    try:
        # Check if user has a Stripe customer ID
        if not current_user.stripe_customer_id:
            raise HTTPException(status_code=400, detail="No Stripe customer found. Please add a payment method first.")
        
        # Verify payment method belongs to user's customer
        if payment_service.provider_name != "stripe":
            raise HTTPException(status_code=400, detail="Saved payment methods only supported with Stripe")
        
        # Verify payment method exists and belongs to customer
        try:
            # Import stripe here to avoid circular imports
            import stripe as stripe_lib
            payment_method = stripe_lib.PaymentMethod.retrieve(payment_request.payment_method_id)
            if payment_method.customer != current_user.stripe_customer_id:
                logger.warning(f"Payment method {payment_request.payment_method_id} does not belong to user {current_user.id}")
                raise HTTPException(status_code=403, detail="Payment method does not belong to your account")
            # Non-EU cards must use Checkout Sessions (Stripe Managed Payments) for
            # automatic local VAT collection/remittance — reject here so the frontend
            # can redirect the user to the Checkout Session flow instead.
            card_country = payment_method.card.country if payment_method.card else None
            if card_country and not is_eu_vat_country(card_country):
                logger.info(
                    f"Rejecting saved-method payment for non-EU card country={card_country} "
                    f"user={current_user.id} — must use Checkout Session"
                )
                raise HTTPException(
                    status_code=400,
                    detail="non_eu_card_use_checkout"
                )
        except stripe_lib.error.StripeError as e:
            logger.error(f"Error verifying payment method: {e.user_message}")
            raise HTTPException(status_code=400, detail="Invalid payment method")
        
        # Calculate amount
        calculated_amount = get_price_for_credits(payment_request.credits_amount, payment_request.currency)
        if calculated_amount is None:
            logger.error(f"Could not determine price for {payment_request.credits_amount} credits in {payment_request.currency}")
            raise HTTPException(status_code=400, detail="Invalid credit amount or currency combination")
        
        # Check tier limits
        currency_lower = payment_request.currency.lower()
        if currency_lower in ['eur', 'usd', 'gbp']:
            purchase_amount_for_tier = calculated_amount / 100.0
        else:
            purchase_amount_for_tier = float(calculated_amount)
        
        is_allowed, error_message, current_tier, current_spending = await tier_service.check_tier_limit(
            user_id=current_user.id,
            purchase_amount=purchase_amount_for_tier,
            currency=payment_request.currency
        )
        
        if not is_allowed:
            logger.warning(f"Tier limit check failed for user {current_user.id}: {error_message}")
            raise HTTPException(status_code=403, detail=error_message)
        
        # Get user email
        if not current_user.encrypted_email_address:
            logger.error(f"Missing encrypted_email_address for user {current_user.id}")
            raise HTTPException(status_code=500, detail="User email information unavailable.")
        
        if not payment_request.email_encryption_key:
            logger.error(f"Missing email_encryption_key in request for user {current_user.id}")
            raise HTTPException(status_code=400, detail="Email encryption key is required")
        
        try:
            decrypted_email = await encryption_service.decrypt_with_email_key(
                current_user.encrypted_email_address,
                payment_request.email_encryption_key
            )
            
            if not decrypted_email:
                logger.error(f"Failed to decrypt email with provided key for user {current_user.id}")
                raise HTTPException(status_code=400, detail="Invalid email encryption key")
        except Exception as e:
            logger.error(f"Error decrypting email for user {current_user.id}: {str(e)}")
            raise HTTPException(status_code=500, detail="Failed to decrypt user email")
        
        # Create PaymentIntent with saved payment method
        order_result = await payment_service.provider.create_order_with_payment_method(
            amount=calculated_amount,
            currency=payment_request.currency,
            email=decrypted_email,
            credits_amount=payment_request.credits_amount,
            customer_id=current_user.stripe_customer_id,
            payment_method_id=payment_request.payment_method_id
        )
        
        if not order_result:
            logger.error(f"Failed to create PaymentIntent with saved payment method for user {current_user.id}")
            raise HTTPException(status_code=500, detail="Failed to create payment order")
        
        # Generate order ID (use PaymentIntent ID)
        order_id = order_result.get("id")
        client_secret = order_result.get("client_secret")
        
        # Cache the order — CRITICAL for webhook processing.
        # Without this, the payment_intent.succeeded webhook cannot find the order
        # and invoice creation + credit addition will be silently skipped.
        cache_success = await cache_service.set_order(
            order_id=order_id,
            user_id=current_user.id,
            credits_amount=payment_request.credits_amount,
            status="created",
            ttl=3600,  # 1 hour TTL to handle webhook delays/retries
            email_encryption_key=payment_request.email_encryption_key,
            currency=payment_request.currency,
            provider="stripe",
        )
        await BillingProfileService(directus_service, encryption_service).save_order_context(
            order_id=order_id,
            owner_kind="personal",
            owner_id=current_user.id,
            actor_user_id=current_user.id,
            credits_amount=payment_request.credits_amount,
            currency=payment_request.currency,
            provider="stripe",
            vault_key_id=current_user.vault_key_id,
            email_encryption_key=payment_request.email_encryption_key,
            buyer_address=payment_request.buyer_address.model_dump(exclude_none=True) if payment_request.buyer_address else None,
            use_saved_address="buyer_address" not in payment_request.model_fields_set,
        )
        
        if not cache_success:
            logger.error(
                f"CRITICAL: Failed to cache order {order_id} for user {current_user.id}. "
                f"Webhook processing will fail — invoice and credits will not be created!"
            )
        
        logger.info(f"Created PaymentIntent {order_id} with saved payment method for user {current_user.id}")
        
        return ProcessPaymentWithSavedMethodResponse(
            success=True,
            order_id=order_id,
            client_secret=client_secret,
            message="Payment order created successfully"
        )
        
    except HTTPException as e:
        raise e
    except Exception as e:
        logger.error(f"Error processing payment with saved method for user {current_user.id}: {str(e)}", exc_info=True)
        raise HTTPException(status_code=500, detail="Internal server error")

@router.post("/cancel-subscription", response_model=CancelSubscriptionResponse)
@limiter.limit("5/minute")  # Sensitive operation - prevent abuse
async def cancel_subscription(
    request: Request,
    current_user: User = Depends(get_current_user),
    payment_service: PaymentService = Depends(get_payment_service),
    directus_service: DirectusService = Depends(get_directus_service),
    cache_service: CacheService = Depends(get_cache_service)
):
    """
    Cancel the user's active subscription immediately.
    For auto top-up subscriptions, cancellation is immediate rather than at period end.
    """
    logger.info(f"Canceling subscription for user {current_user.id}")

    try:
        # Check if user has a subscription
        if not current_user.stripe_subscription_id:
            raise HTTPException(status_code=404, detail="No active subscription found")

        # Cancel subscription with Stripe
        if payment_service.provider_name != "stripe":
            raise HTTPException(status_code=400, detail="Subscriptions only supported with Stripe")

        cancel_result = await payment_service.provider.cancel_subscription(
            current_user.stripe_subscription_id
        )

        if not cancel_result:
            raise HTTPException(status_code=500, detail="Failed to cancel subscription")

        # Clear subscription data from user record since it's cancelled immediately
        update_payload = {
            "subscription_status": None,
            "stripe_subscription_id": None,
            "subscription_credits": None,
            "subscription_currency": None,
            "subscription_billing_day_preference": None
        }

        await directus_service.update_user(current_user.id, update_payload)

        # CRITICAL: After updating user cache via directus_service, also update cache_service's user cache
        # This ensures get_current_user -> get_user_by_id returns the updated subscription status
        # The cache_service.update_user method updates the user_id-based cache
        try:
            await cache_service.update_user(current_user.id, update_payload)
            logger.debug(f"Updated cache_service user cache for user {current_user.id} with canceled subscription")
        except Exception as cache_update_error:
            logger.warning(f"Failed to update cache_service user cache for user {current_user.id}: {cache_update_error}")
            # Don't fail the request - directus_service.update_user already updated its cache

        logger.info(f"Successfully canceled subscription for user {current_user.id}")

        return CancelSubscriptionResponse(
            subscription_id=current_user.stripe_subscription_id,
            status=cancel_result['status'],
            cancel_at_period_end=False
        )

    except HTTPException as e:
        raise e
    except Exception as e:
        logger.error(f"Error canceling subscription for user {current_user.id}: {str(e)}", exc_info=True)
        raise HTTPException(status_code=500, detail="Internal server error")

@router.post("/update-billing-day-preference", response_model=UpdateBillingDayPreferenceResponse)
@limiter.limit("10/minute")
async def update_billing_day_preference(
    request: Request,
    preference_data: UpdateBillingDayPreferenceRequest,
    current_user: User = Depends(get_current_user),
    payment_service: PaymentService = Depends(get_payment_service),
    directus_service: DirectusService = Depends(get_directus_service),
    cache_service: CacheService = Depends(get_cache_service)
):
    """
    Update the billing day preference for the user's subscription.
    Options:
    - 'anniversary': Bill on the same day each month (30 days from activation)
    - 'first_of_month': Bill on the 1st of each month

    If the user has an active subscription, this will update the billing cycle anchor.
    """
    logger.info(f"Updating billing day preference for user {current_user.id} to {preference_data.billing_day_preference}")

    # Validate preference value
    if preference_data.billing_day_preference not in ['anniversary', 'first_of_month']:
        raise HTTPException(status_code=400, detail="Invalid billing day preference. Must be 'anniversary' or 'first_of_month'")

    try:
        # Update user preference in database
        update_payload = {
            "subscription_billing_day_preference": preference_data.billing_day_preference
        }

        # If user has an active subscription, update the billing cycle anchor
        next_billing_date = None
        if current_user.stripe_subscription_id and current_user.subscription_status == 'active':
            if payment_service.provider_name != "stripe":
                raise HTTPException(status_code=400, detail="Subscriptions only supported with Stripe")

            # Get current subscription
            subscription = await payment_service.provider.get_subscription(current_user.stripe_subscription_id)
            if not subscription:
                raise HTTPException(status_code=404, detail="Subscription not found")

            # Calculate new billing cycle anchor based on preference
            from datetime import datetime, timezone

            current_period_end = subscription.get('current_period_end')
            if current_period_end:
                current_end_date = datetime.fromtimestamp(current_period_end, tz=timezone.utc)

                if preference_data.billing_day_preference == 'first_of_month':
                    # Calculate next 1st of month after current period end
                    year = current_end_date.year
                    month = current_end_date.month + 1
                    if month > 12:
                        month = 1
                        year += 1
                    new_billing_date = datetime(year, month, 1, tzinfo=timezone.utc)
                else:
                    # Keep anniversary billing (already set in subscription)
                    new_billing_date = current_end_date

                # Update subscription billing cycle anchor in Stripe
                import stripe
                try:
                    if preference_data.billing_day_preference == 'first_of_month':
                        # Update to bill on 1st of month
                        # Note: Stripe's billing_cycle_anchor can only be set on creation
                        # For existing subscriptions, we use proration_behavior and trial_end
                        # to shift the billing date
                        stripe.Subscription.modify(
                            current_user.stripe_subscription_id,
                            proration_behavior='none',
                            billing_cycle_anchor='now',
                            trial_end=int(new_billing_date.timestamp())
                        )
                        next_billing_date = new_billing_date.isoformat()

                        # Update next_billing_date in database
                        update_payload["next_billing_date"] = next_billing_date

                        logger.info(f"Updated subscription {current_user.stripe_subscription_id} to bill on 1st of month. Next billing: {next_billing_date}")
                    else:
                        # Anniversary billing - keep existing cycle
                        next_billing_date = current_end_date.isoformat()
                        logger.info(f"Kept anniversary billing for subscription {current_user.stripe_subscription_id}")

                except stripe.error.StripeError as e:
                    logger.error(f"Stripe error updating billing cycle: {e.user_message}", exc_info=True)
                    raise HTTPException(status_code=500, detail="Failed to update billing cycle with payment provider")

        # Save preference to database
        await directus_service.update_user(current_user.id, update_payload)

        # Update cache
        try:
            await cache_service.update_user(current_user.id, update_payload)
            logger.debug(f"Updated cache for user {current_user.id} with billing preference")
        except Exception as cache_error:
            logger.warning(f"Failed to update cache for user {current_user.id}: {cache_error}")

        logger.info(f"Successfully updated billing day preference for user {current_user.id}")

        return UpdateBillingDayPreferenceResponse(
            billing_day_preference=preference_data.billing_day_preference,
            next_billing_date=next_billing_date
        )

    except HTTPException as e:
        raise e
    except Exception as e:
        logger.error(f"Error updating billing day preference for user {current_user.id}: {str(e)}", exc_info=True)
        raise HTTPException(status_code=500, detail="Internal server error")

@router.post("/redeem-gift-card", response_model=RedeemGiftCardResponse)
@limiter.limit("10/minute")  # Sensitive - prevent brute force attacks on gift card codes
async def redeem_gift_card(
    request: Request,
    gift_card_request: RedeemGiftCardRequest,
    _official_cloud: None = Depends(_require_official_cloud),
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
    cache_service: CacheService = Depends(get_cache_service),
    encryption_service: EncryptionService = Depends(get_encryption_service)
):
    """
    Redeem a gift card code and add credits to the user's account.
    Checks cache first, then Directus if not found in cache.
    Gift cards are single-use and are deleted after redemption.
    """
    user_id = current_user.id
    code = gift_card_request.code.strip().upper()  # Normalize the code (uppercase, trimmed)
    
    if not code:
        logger.warning(f"User {user_id} attempted to redeem empty gift card code")
        return RedeemGiftCardResponse(
            success=False,
            credits_added=0,
            current_credits=0,
            message="Gift card code cannot be empty"
        )
    
    logger.info(f"User {user_id} attempting to redeem gift card code: {code}")
    
    try:
        # 1. Check cache first for gift card
        gift_card = await directus_service.get_gift_card_by_code(code)
        
        if not gift_card:
            logger.warning(f"Gift card code {code} not found or already redeemed")
            # Get current credits for response
            user_cache_data = await cache_service.get_user_by_id(user_id)
            current_credits = user_cache_data.get('credits', 0) if user_cache_data else 0
            
            # Log failed redemption attempt for compliance
            ComplianceService.log_financial_transaction(
                user_id=user_id,
                transaction_type="gift_card_redemption",
                status="failed",
                details={"gift_card_code": code, "reason": "gift_card_not_found"}
            )
            
            return RedeemGiftCardResponse(
                success=False,
                credits_added=0,
                current_credits=current_credits,
                message="Invalid gift card code or code has already been redeemed"
            )
        
        # 2. Enforce mailbox identity BEFORE touching credits. Unrestricted
        # cards fall through without decrypting the user's email.
        allowed_email_identity_hash = gift_card.get("allowed_email_identity_hash")
        legacy_allowed_email_domain = gift_card.get("allowed_email_domain")
        if allowed_email_identity_hash or legacy_allowed_email_domain:
            if not gift_card_request.email_encryption_key:
                logger.warning(
                    f"User {user_id} attempted to redeem identity-restricted gift card {code} "
                    f"without providing email_encryption_key"
                )
                user_cache_data = await cache_service.get_user_by_id(user_id)
                current_credits = user_cache_data.get('credits', 0) if user_cache_data else 0
                return RedeemGiftCardResponse(
                    success=False,
                    credits_added=0,
                    current_credits=current_credits,
                    message="This gift card is restricted to specific email addresses."
                )

            if not current_user.encrypted_email_address:
                logger.error(f"Missing encrypted_email_address for user {user_id} during restricted gift card redemption")
                raise HTTPException(status_code=500, detail="User email information unavailable.")

            try:
                decrypted_email = await encryption_service.decrypt_with_email_key(
                    current_user.encrypted_email_address,
                    gift_card_request.email_encryption_key
                )
            except Exception as decrypt_err:
                logger.error(f"Failed to decrypt email for restricted gift card redemption (user {user_id}): {decrypt_err}")
                raise HTTPException(status_code=400, detail="Invalid email encryption key")

            if not decrypted_email:
                raise HTTPException(status_code=400, detail="Invalid email encryption key")

            try:
                _enforce_gift_card_identity(
                    allowed_email_identity_hash=allowed_email_identity_hash,
                    legacy_allowed_email_domain=legacy_allowed_email_domain,
                    user_email=decrypted_email,
                )
            except GiftCardRestrictionConfigurationError as restriction_err:
                logger.error("Gift card %s requires restriction migration: %s", code, restriction_err)
                raise HTTPException(status_code=503, detail=str(restriction_err))
            except (GiftCardIdentityMismatchError, GiftCardEmailRequiredError):
                logger.warning(
                    f"User {user_id} attempted to redeem identity-restricted gift card {code} "
                    "with a mismatched mailbox"
                )
                user_cache_data = await cache_service.get_user_by_id(user_id)
                current_credits = user_cache_data.get('credits', 0) if user_cache_data else 0
                ComplianceService.log_financial_transaction(
                    user_id=user_id,
                    transaction_type="gift_card_redemption",
                    status="failed",
                    details={"gift_card_code": code, "reason": "email_identity_mismatch"}
                )
                return RedeemGiftCardResponse(
                    success=False,
                    credits_added=0,
                    current_credits=current_credits,
                    message="This gift card cannot be redeemed with this email address."
                )

            # Pass the verified email to the defense-in-depth check below.
            verified_user_email: Optional[str] = decrypted_email
        else:
            verified_user_email = None

        # 3. Get credits value
        credits_value = gift_card.get("credits_value")
        if not credits_value or credits_value <= 0:
            logger.error(f"Invalid credits value {credits_value} for gift card {code}")
            user_cache_data = await cache_service.get_user_by_id(user_id)
            current_credits = user_cache_data.get('credits', 0) if user_cache_data else 0

            return RedeemGiftCardResponse(
                success=False,
                credits_added=0,
                current_credits=current_credits,
                message="Invalid gift card: credits value is invalid"
            )
        
        # 4. Get current user credits
        user_cache_data = await cache_service.get_user_by_id(user_id)
        if not user_cache_data:
            logger.error(f"User {user_id} not found in cache")
            raise HTTPException(status_code=404, detail="User not found")
        
        current_credits = user_cache_data.get('credits', 0)
        if not isinstance(current_credits, int):
            logger.warning(f"User credits for {user_id} were not an integer: {current_credits}. Converting to 0.")
            current_credits = 0
        
        # 5. Calculate new credit balance
        was_signup_completed = bool(user_cache_data.get('signup_completed'))
        new_total_credits = current_credits + credits_value
        
        # 6. Encrypt new credit balance for Directus
        vault_key_id = user_cache_data.get("vault_key_id")
        if not vault_key_id:
            logger.error(f"Vault key ID missing for user {user_id}")
            raise HTTPException(status_code=500, detail="User encryption key not found")
        
        encrypted_new_credits_tuple = await encryption_service.encrypt_with_user_key(
            plaintext=str(new_total_credits),
            key_id=vault_key_id
        )
        encrypted_new_credits = encrypted_new_credits_tuple[0]
        
        # 7. Update Directus with new credit balance
        update_success = await directus_service.update_user(
            user_id,
            _paid_signup_completion_update_payload(
                encrypted_credit_balance=encrypted_new_credits,
                marks_test_account=bool(gift_card.get("marks_test_account")),
            )
        )
        
        if not update_success:
            logger.error(f"Failed to update user {user_id} credits in Directus after gift card redemption")
            raise HTTPException(status_code=500, detail="Failed to update credits in database")
        
        # 8. Update cache with new credit balance
        user_cache_data["credits"] = new_total_credits
        user_cache_data["last_opened"] = PAID_SIGNUP_COMPLETION_LAST_OPENED
        user_cache_data["signup_completed"] = True
        if gift_card.get("marks_test_account"):
            user_cache_data["is_test_account"] = True
            await remember_test_account(cache_service, user_id, True)
        await cache_service.set_user(user_cache_data, user_id=user_id)
        
        # Update Global Stats for Gift Card
        try:
            # Gift cards increase liability and count as a 'finished signup' if it's the first one
            await cache_service.update_liability(int(credits_value))
            if not was_signup_completed and not gift_card.get("marks_test_account") and not user_cache_data.get("is_test_account"):
                await cache_service.increment_stat("new_users_finished_signup", 1)
            # Track gift card redemption for financial analytics
            await cache_service.increment_stat("gift_cards_redeemed")
        except Exception as stats_err:
            logger.error(f"Error updating global stats during gift card redemption: {stats_err}")

        # 9. Record redemption in redeemed_gift_cards before deleting
        # Get user_id_hash for recording redemption
        user_id_hash = hashlib.sha256(user_id.encode()).hexdigest()
        gift_card_id = gift_card.get('id')
        vault_key_id = user_cache_data.get("vault_key_id")
        
        if vault_key_id:
            record_success = await directus_service.record_gift_card_redemption(
                gift_card_code=code,
                gift_card_id=gift_card_id,
                user_id_hash=user_id_hash,
                credits_value=credits_value,
                encryption_service=encryption_service,
                vault_key_id=vault_key_id
            )
            if not record_success:
                logger.warning(f"Failed to record gift card redemption for code {code}, but continuing with deletion")
        else:
            logger.warning("Vault key ID missing, cannot encrypt gift card code for redemption record")
        
        # 10. Redeem the gift card. For reusable cards this is a no-op
        # delete (only cache is invalidated); for single-use cards the row
        # is deleted from Directus. The identity check was already enforced
        # above, but we still pass `user_email` so redeem_gift_card's own
        # defense-in-depth check runs too.
        try:
            redeem_success = await directus_service.redeem_gift_card(
                code,
                user_id,
                user_email=verified_user_email,
            )
        except (
            GiftCardIdentityMismatchError,
            GiftCardEmailRequiredError,
            GiftCardRestrictionConfigurationError,
        ) as gc_err:
            # This should be unreachable because the route already verified
            # the domain above; log loudly if it ever fires.
            logger.error(
                f"Defense-in-depth gift card identity check fired unexpectedly for code {code}, "
                f"user {user_id}: {gc_err}"
            )
            raise HTTPException(status_code=403, detail=str(gc_err))

        if not redeem_success:
            logger.error(f"Failed to delete gift card {code} after redemption. Credits were added but gift card may still exist.")
            # Don't fail the request - credits were already added
        
        # 11. Log gift card redemption for compliance
        ComplianceService.log_financial_transaction(
            user_id=user_id,
            transaction_type="gift_card_redemption",
            amount=credits_value,
            status="success",
            details={
                "gift_card_code": code,
                "credits_added": credits_value,
                "previous_credits": current_credits,
                "new_credits": new_total_credits
            }
        )
        
        # 12. Broadcast credit update via WebSocket
        try:
            await manager.broadcast_to_user(
                user_id=user_id,
                message={
                    "type": "user_credits_updated",
                    "payload": {"credits": new_total_credits}
                }
            )
            logger.info(f"Broadcasted credit update for gift card redemption to user {user_id}")
        except Exception as pub_exc:
            logger.error(f"Failed to broadcast gift card redemption credits for user {user_id}: {pub_exc}", exc_info=True)
            # Don't fail the request - credits were already added
        
        logger.info(f"Successfully redeemed gift card {code} for user {user_id}: added {credits_value} credits (new balance: {new_total_credits})")
        
        return RedeemGiftCardResponse(
            success=True,
            credits_added=credits_value,
            current_credits=new_total_credits,
            message=f"Gift card redeemed successfully! {credits_value:,} credits added to your account."
        )
        
    except HTTPException as e:
        raise e
    except Exception as e:
        logger.error(f"Error redeeming gift card {code} for user {user_id}: {str(e)}", exc_info=True)
        raise HTTPException(status_code=500, detail="An error occurred while redeeming the gift card")

def generate_gift_card_code() -> str:
    """
    Generate a unique gift card code in the format XXXX-XXXX-XXXX using alphanumeric characters.
    Uses uppercase letters and digits, excluding ambiguous characters (0, O, I, 1).
    
    Returns:
        A unique gift card code string
    """
    import secrets
    import string
    
    # Use alphanumeric characters, excluding ambiguous ones (0, O, I, 1)
    # This makes codes easier to read and type
    charset = string.ascii_uppercase.replace('O', '').replace('I', '') + string.digits.replace('0', '').replace('1', '')
    
    # Generate 3 groups of 4 random characters
    part1 = ''.join(secrets.choice(charset) for _ in range(4))
    part2 = ''.join(secrets.choice(charset) for _ in range(4))
    part3 = ''.join(secrets.choice(charset) for _ in range(4))
    
    # Format as XXXX-XXXX-XXXX
    gift_card_code = f"{part1}-{part2}-{part3}"
    return gift_card_code

@router.post("/buy-gift-card", response_model=BuyGiftCardResponse)
@limiter.limit("10/minute")  # Sensitive - prevent abuse
async def buy_gift_card(
    request: Request,
    gift_card_request: BuyGiftCardRequest,
    _official_cloud: None = Depends(_require_official_cloud),
    current_user: User = Depends(get_current_user),
    payment_service: PaymentService = Depends(get_payment_service),
    directus_service: DirectusService = Depends(get_directus_service),
    cache_service: CacheService = Depends(get_cache_service),
    encryption_service: EncryptionService = Depends(get_encryption_service)
):
    """
    Purchase a gift card for the specified credit amount.
    Creates a payment order, and upon successful payment, creates a gift card with a unique code.

    Supports Stripe (EU users) and Stripe Managed Payments (non-EU users), mirroring the
    credits purchase flow. Provider is selected via geo-detection or explicit `provider` override.
    """
    user_id = current_user.id

    # Detect user region for provider selection (same logic as /create-order)
    client_ip = _extract_client_ip(request.headers, request.client.host if request.client else None)
    is_eu = True  # Default to EU (Stripe) if geo detection fails
    try:
        geo_data = get_geo_data_from_ip(client_ip)
        country_code = geo_data.get("country_code", "")
        is_eu = is_eu_stripe_country(country_code)
    except Exception as geo_err:
        logger.warning(
            f"Failed to detect region for gift card order (IP={client_ip}): {geo_err}. "
            f"Defaulting to EU (Stripe)."
        )

    # Resolve the active provider (explicit override from request takes highest priority)
    provider_name, _ = payment_service.get_provider(is_eu=is_eu, provider_override=gift_card_request.provider)

    logger.info(
        f"User {user_id} requesting to buy gift card: {gift_card_request.credits_amount} credits "
        f"in {gift_card_request.currency} — Provider: {provider_name}"
    )
    
    # Validate credits amount matches a pricing tier
    calculated_amount = get_price_for_credits(gift_card_request.credits_amount, gift_card_request.currency)
    if calculated_amount is None:
        logger.error(f"Invalid credit amount or currency: {gift_card_request.credits_amount} credits in {gift_card_request.currency}")
        raise HTTPException(status_code=400, detail="Invalid credit amount or currency combination")
    
    try:
        # Create payment order (same flow as regular credit purchase)
        if not current_user.encrypted_email_address:
            logger.error(f"Missing encrypted_email_address for user {user_id}")
            raise HTTPException(status_code=500, detail="User email information unavailable.")
        
        if not gift_card_request.email_encryption_key:
            logger.error(f"Missing email_encryption_key in request for user {user_id}")
            raise HTTPException(status_code=400, detail="Email encryption key is required")
        
        try:
            decrypted_email = await encryption_service.decrypt_with_email_key(
                current_user.encrypted_email_address,
                gift_card_request.email_encryption_key
            )
            
            if not decrypted_email:
                logger.error(f"Failed to decrypt email with provided key for user {user_id}")
                raise HTTPException(status_code=400, detail="Invalid email encryption key")
        except Exception as e:
            logger.error(f"Error decrypting email for user {user_id}: {str(e)}")
            raise HTTPException(status_code=500, detail="Failed to decrypt user email")
        
        # Create payment order - use saved payment method if provided
        if gift_card_request.payment_method_id and current_user.stripe_customer_id:
            # Use saved payment method
            if payment_service.provider_name != "stripe":
                raise HTTPException(status_code=400, detail="Saved payment methods only supported with Stripe")
            
            # Verify payment method belongs to customer
            try:
                import stripe as stripe_lib
                payment_method = stripe_lib.PaymentMethod.retrieve(gift_card_request.payment_method_id)
                if payment_method.customer != current_user.stripe_customer_id:
                    logger.warning(f"Payment method {gift_card_request.payment_method_id} does not belong to user {user_id}")
                    raise HTTPException(status_code=403, detail="Payment method does not belong to your account")
            except stripe_lib.error.StripeError as e:
                logger.error(f"Error verifying payment method: {e.user_message}")
                raise HTTPException(status_code=400, detail="Invalid payment method")
            
            # Create order with saved payment method
            order_response = await payment_service.provider.create_order_with_payment_method(
                amount=calculated_amount,
                currency=gift_card_request.currency,
                email=decrypted_email,
                credits_amount=gift_card_request.credits_amount,
                customer_id=current_user.stripe_customer_id,
                payment_method_id=gift_card_request.payment_method_id
            )
        else:
            # Create regular payment order — pass is_eu and provider_override so
            # non-EU users are routed to Stripe Managed Payments (same as /create-order does).
            embed_origin = request.headers.get("Origin") or request.headers.get("Referer")
            order_response = await payment_service.create_order(
                amount=calculated_amount,
                currency=gift_card_request.currency,
                email=decrypted_email,
                credits_amount=gift_card_request.credits_amount,
                provider_override=gift_card_request.provider,
                is_eu=is_eu,
                embed_origin=embed_origin,
            )
        
        if not order_response:
            logger.error(f"Failed to create order with {provider_name} for user {user_id}.")
            raise HTTPException(status_code=502, detail="Failed to initiate payment with provider.")
        
        order_id = order_response.get("id")
        if not order_id:
            logger.error(f"Order response from {provider_name} missing 'id' for user {user_id}.")
            raise HTTPException(status_code=502, detail="Failed to get order ID from payment provider.")
        
        # Cache the order with a flag indicating it's a gift card purchase.
        # `provider` is stored so the email task knows to send "Payment Confirmation"
        # (not "Invoice") for Stripe Managed Payments — Stripe/Link as MoR issues its own tax invoice.
        cache_success = await cache_service.set_order(
            order_id=order_id,
            user_id=user_id,
            credits_amount=gift_card_request.credits_amount,
            status="created",
            ttl=3600,
            email_encryption_key=gift_card_request.email_encryption_key,
            is_gift_card=True,  # Flag to indicate this is a gift card purchase
            currency=gift_card_request.currency,  # Store currency for invoice processing
            provider=provider_name,  # Store provider so email task uses correct document type
        )
        await BillingProfileService(directus_service, encryption_service).save_order_context(
            order_id=order_id, owner_kind="personal", owner_id=user_id, actor_user_id=user_id,
            credits_amount=gift_card_request.credits_amount, currency=gift_card_request.currency,
            provider=provider_name, vault_key_id=current_user.vault_key_id,
            email_encryption_key=gift_card_request.email_encryption_key,
            buyer_address=gift_card_request.buyer_address.model_dump(exclude_none=True) if gift_card_request.buyer_address else None,
            use_saved_address="buyer_address" not in gift_card_request.model_fields_set,
            is_gift_card=True,
        )
        
        if not cache_success:
            logger.error(f"CRITICAL: Failed to cache gift card order {order_id} for user {user_id}.")
        
        # For now, we'll create the gift card after payment is confirmed via webhook
        # But we need to return the order info so the frontend can proceed with payment
        # The gift card will be created in the webhook handler when payment succeeds
        
        logger.info(f"Created {provider_name} payment order {order_id} for gift card purchase by user {user_id}")
        
        # Return order info in the same format as create-order endpoint.
        # The gift card code will be provided via WebSocket after payment confirmation.
        response_data = {
            "provider": provider_name,
            "order_id": order_id,
            "client_secret": order_response.get("client_secret"),  # For Stripe
            "checkout_url": order_response.get("checkout_url"),  # Unused; kept for backwards-compatibility
        }
        
        return BuyGiftCardResponse(**response_data)
        
    except HTTPException as e:
        raise e
    except Exception as e:
        logger.error(f"Error buying gift card for user {user_id}: {str(e)}", exc_info=True)
        raise HTTPException(status_code=500, detail="An error occurred while processing your gift card purchase")

@router.get("/redeemed-gift-cards", response_model=RedeemedGiftCardsListResponse)
@limiter.limit("30/minute")  # Less sensitive read operation
async def get_redeemed_gift_cards(
    request: Request,
    _official_cloud: None = Depends(_require_official_cloud),
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
    cache_service: CacheService = Depends(get_cache_service),
    encryption_service: EncryptionService = Depends(get_encryption_service)
):
    """
    Get all gift cards redeemed by the current user.
    Gift card codes are decrypted using the user's vault key.
    """
    user_id = current_user.id
    user_id_hash = hashlib.sha256(user_id.encode()).hexdigest()
    
    try:
        # Get user's vault key ID from cache
        user_cache_data = await cache_service.get_user_by_id(user_id)
        if not user_cache_data:
            logger.error(f"User {user_id} not found in cache")
            raise HTTPException(status_code=404, detail="User not found")
        
        vault_key_id = user_cache_data.get("vault_key_id")
        if not vault_key_id:
            logger.error(f"Vault key ID missing for user {user_id}")
            raise HTTPException(status_code=500, detail="User encryption key not found")
        
        redeemed_cards = await directus_service.get_user_redeemed_gift_cards(
            user_id_hash=user_id_hash,
            encryption_service=encryption_service,
            vault_key_id=vault_key_id
        )
        
        # Format the response
        formatted_cards = []
        for card in redeemed_cards:
            redeemed_at = card.get('redeemed_at')
            # Convert timestamp to ISO format string if it's a number
            if isinstance(redeemed_at, (int, float)):
                from datetime import datetime
                redeemed_at_str = datetime.fromtimestamp(redeemed_at).isoformat()
            else:
                redeemed_at_str = str(redeemed_at) if redeemed_at else ""
            
            # Use decrypted code (fallback to empty string if decryption failed)
            gift_card_code = card.get('gift_card_code', '') or ''
            
            formatted_cards.append(RedeemedGiftCardResponse(
                gift_card_code=gift_card_code,
                credits_value=card.get('credits_value', 0),
                redeemed_at=redeemed_at_str
            ))
        
        return RedeemedGiftCardsListResponse(redeemed_cards=formatted_cards)
        
    except Exception as e:
        logger.error(f"Error fetching redeemed gift cards for user {user_id}: {str(e)}", exc_info=True)
        raise HTTPException(status_code=500, detail="An error occurred while fetching redeemed gift cards")

@router.get("/purchased-gift-cards", response_model=PurchasedGiftCardsListResponse)
@limiter.limit("30/minute")  # Less sensitive read operation
async def get_purchased_gift_cards(
    request: Request,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service)
):
    """
    Get all gift cards purchased by the current user (that haven't been redeemed yet).
    """
    user_id = current_user.id
    user_id_hash = hashlib.sha256(user_id.encode()).hexdigest()
    
    try:
        purchased_cards = await directus_service.get_user_purchased_gift_cards(user_id_hash)
        
        # Format the response
        formatted_cards = []
        for card in purchased_cards:
            purchased_at = card.get('purchased_at')
            # Convert timestamp to ISO format string if it's a number
            if isinstance(purchased_at, (int, float)):
                from datetime import datetime
                purchased_at_str = datetime.fromtimestamp(purchased_at).isoformat()
            else:
                purchased_at_str = str(purchased_at) if purchased_at else ""
            
            # Check if card has been redeemed (shouldn't happen, but check anyway)
            # A redeemed card would be deleted, so if it exists, it's not redeemed
            redeemed = False
            
            formatted_cards.append(PurchasedGiftCardResponse(
                gift_card_code=card.get('code', ''),
                credits_value=card.get('credits_value', 0),
                purchased_at=purchased_at_str,
                redeemed=redeemed
            ))
        
        return PurchasedGiftCardsListResponse(purchased_cards=formatted_cards)
        
    except Exception as e:
        logger.error(f"Error fetching purchased gift cards for user {user_id}: {str(e)}", exc_info=True)
        raise HTTPException(status_code=500, detail="An error occurred while fetching purchased gift cards")

@router.get("/invoices", response_model=InvoicesListResponse)
@limiter.limit("30/minute")  # Less sensitive read operation
async def get_invoices(
    request: Request,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
    encryption_service: EncryptionService = Depends(get_encryption_service)
):
    """
    Get all invoices for the current user.
    Returns a list of invoices with basic information.
    """
    logger.info(f"Fetching invoices for user {current_user.id}")

    try:
        def _format_date_for_invoice(value: Any) -> tuple[str, str]:
            if value:
                try:
                    if isinstance(value, str):
                        parsed_date = datetime.fromisoformat(value.replace('Z', '+00:00'))
                    elif hasattr(value, 'isoformat'):
                        parsed_date = value
                    else:
                        parsed_date = datetime.fromisoformat(str(value).replace('Z', '+00:00'))
                    return parsed_date.strftime("%Y-%m-%d"), parsed_date.strftime("%Y_%m_%d")
                except Exception as date_parse_error:
                    logger.warning(
                        f"Failed to parse invoice date value {value}: {date_parse_error}. Using fallback."
                    )
                    date_str = str(value)
                    if len(date_str) >= 10:
                        display_date = date_str[:10]
                        return display_date, display_date.replace('-', '_')

            logger.error(f"Could not parse date for invoice response. Date value: {value}")
            return "1970-01-01", "1970_01_01"

        # Create user ID hash for lookup (same method used during invoice creation)
        user_id_hash = hashlib.sha256(current_user.id.encode()).hexdigest()

        # Query invoices collection by user_id_hash
        # Note: Directus sort parameter should be a string, not a list
        # Using "-date" for descending order (most recent first)
        invoices_data = await directus_service.get_items(
            collection="invoices",
            params={
                "filter": {
                    "user_id_hash": {"_eq": user_id_hash}
                },
                "sort": "-date"  # Most recent first (string format, not list)
            }
        )

        if invoices_data:
            invoice_versions = await directus_service.get_items(
                collection="invoice_ciphertext_versions",
                params={
                    "filter": {
                        "invoice_id": {"_in": [invoice["id"] for invoice in invoices_data]},
                        "user_id_hash": {"_eq": user_id_hash},
                        "verified_at": {"_nnull": True},
                    },
                    "sort": "-version_number",
                },
            )
            invoices_data = select_latest_invoice_ciphertext(
                invoices_data,
                invoice_versions or [],
            )

        bank_transfer_rows = await directus_service.get_items(
            collection="pending_bank_transfers",
            params={
                "filter": {
                    "user_id": {"_eq": str(current_user.id)},
                    "status": {"_in": ["pending", "completed"]},
                },
                "sort": "-created_at",
                "limit": 50,
            },
        )
        bank_transfer_rows = [
            transfer for transfer in (bank_transfer_rows or [])
            if transfer.get("user_id") == str(current_user.id)
            and transfer.get("status") in {"pending", "completed"}
            and transfer.get("order_type", "credit_purchase") == "credit_purchase"
        ]
        bank_transfers_by_order_id = {
            transfer.get("order_id"): transfer
            for transfer in bank_transfer_rows
            if transfer.get("order_id")
        }

        if not invoices_data:
            logger.info(f"No invoice documents found for user {current_user.id}")

        vault_key_id = current_user.vault_key_id
        if invoices_data and not vault_key_id:
            logger.error(f"Vault key ID missing for user {current_user.id}")
            raise HTTPException(status_code=500, detail="User encryption key not found")

        processed_invoices = []

        invoice_order_ids = set()

        for invoice in (invoices_data or []):
            try:
                # Decrypt invoice data
                # Check if required encrypted fields exist and are not empty before attempting decryption
                if "encrypted_amount" not in invoice or not invoice.get("encrypted_amount"):
                    logger.error(f"Invoice {invoice.get('id', 'unknown')} missing or empty encrypted_amount field")
                    continue
                if "encrypted_credits_purchased" not in invoice or not invoice.get("encrypted_credits_purchased"):
                    logger.error(f"Invoice {invoice.get('id', 'unknown')} missing or empty encrypted_credits_purchased field")
                    continue

                # Decrypt required fields
                amount = await encryption_service.decrypt_with_user_key(
                    invoice["encrypted_amount"],
                    vault_key_id
                )

                credits_purchased = await encryption_service.decrypt_with_user_key(
                    invoice["encrypted_credits_purchased"],
                    vault_key_id
                )

                # Check if critical fields decrypted successfully
                if not amount or not credits_purchased:
                    logger.warning(
                        f"Failed to decrypt critical invoice data for invoice {invoice.get('id', 'unknown')}. "
                        f"amount={bool(amount)}, credits={bool(credits_purchased)}"
                    )
                    continue

                # Format the date first (needed for both display and filename generation)
                # Date is stored as ISO format string from datetime.now(timezone.utc).isoformat()
                # Directus may return it as a string or datetime object
                formatted_date, date_str_filename = _format_date_for_invoice(invoice.get("date"))

                # Handle filename - use date-based generation for older invoices that don't have encrypted_filename
                filename = None
                if "encrypted_filename" in invoice and invoice.get("encrypted_filename"):
                    filename = await encryption_service.decrypt_with_user_key(
                        invoice["encrypted_filename"],
                        vault_key_id
                    )
                
                # If filename is missing or decryption failed, generate from date
                if not filename:
                    logger.info(
                        f"Invoice {invoice.get('id', 'unknown')} missing or failed to decrypt filename. "
                        f"Generating filename from date. This may be an older invoice created before the filename field was added."
                    )
                    filename = f"Invoice_{date_str_filename}.pdf"

                # Get is_gift_card flag (defaults to False if not set for backward compatibility)
                is_gift_card = invoice.get("is_gift_card", False)
                
                # Get refund information (if available)
                refunded_at = invoice.get("refunded_at")
                refund_status = invoice.get("refund_status", "none")
                
                # Decrypt currency if available (added for correct frontend display).
                # Null for legacy invoices created before this field was added.
                currency_code = None
                if invoice.get("encrypted_currency"):
                    try:
                        currency_code = await encryption_service.decrypt_with_user_key(
                            invoice["encrypted_currency"],
                            vault_key_id
                        )
                    except Exception as currency_err:
                        logger.warning(
                            f"Failed to decrypt currency for invoice {invoice.get('id', 'unknown')}: {currency_err}"
                        )
                        # Non-blocking — frontend will fall back to default currency

                order_id = invoice.get("order_id")
                bank_transfer = bank_transfers_by_order_id.get(order_id)

                processed_invoices.append(InvoiceResponse(
                    id=invoice["id"],
                    order_id=order_id,
                    date=formatted_date,
                    amount=amount,
                    credits_purchased=int(credits_purchased),
                    filename=filename,
                    is_gift_card=is_gift_card,
                    refunded_at=refunded_at,
                    refund_status=refund_status,
                    currency=currency_code,
                    provider=invoice.get("provider"),
                    bank_transfer_reference=bank_transfer.get("reference") if bank_transfer else None,
                    transaction_status=bank_transfer.get("status") if bank_transfer else None,
                    document_status="ready",
                ))
                if order_id:
                    invoice_order_ids.add(order_id)

            except Exception as e:
                logger.error(
                    f"Error processing invoice {invoice.get('id', 'unknown')}: {str(e)}",
                    exc_info=True
                )
                continue

        for transfer in bank_transfer_rows:
            order_id = transfer.get("order_id", "")
            if not order_id or order_id in invoice_order_ids:
                continue

            status = transfer.get("status", "pending")
            transfer_date, _ = _format_date_for_invoice(
                transfer.get("completed_at") or transfer.get("created_at") or transfer.get("expires_at")
            )
            document_status = "pending_bank_transfer" if status == "pending" else "generating"

            processed_invoices.append(InvoiceResponse(
                id=order_id,
                order_id=order_id,
                date=transfer_date,
                amount=str(transfer.get("amount_expected_cents", 0)),
                credits_purchased=int(transfer.get("credits_amount", 0)),
                filename="",
                is_gift_card=False,
                refunded_at=None,
                refund_status=None,
                currency=(transfer.get("currency") or "eur").lower(),
                provider="bank_transfer",
                bank_transfer_reference=transfer.get("reference"),
                transaction_status=status,
                document_status=document_status,
            ))

        processed_invoices.sort(key=lambda item: item.date, reverse=True)

        logger.info(f"Successfully fetched {len(processed_invoices)} invoices for user {current_user.id}")
        return InvoicesListResponse(invoices=processed_invoices)

    except HTTPException as e:
        raise e
    except Exception as e:
        logger.error(f"Error fetching invoices for user {current_user.id}: {str(e)}", exc_info=True)
        raise HTTPException(status_code=500, detail="Internal server error")

@router.get("/invoices/{invoice_id}/download")
@limiter.limit("30/minute")  # Prevent abuse of file downloads
async def download_invoice(
    request: Request,
    invoice_id: str,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
    encryption_service: EncryptionService = Depends(get_encryption_service),
    s3_service: S3UploadService = Depends(get_s3_service)
):
    """
    Download a specific invoice PDF by ID.
    Returns the decrypted PDF file as a streaming response.
    """
    logger.info(f"Downloading invoice {invoice_id} for user {current_user.id}")

    try:
        # Create user ID hash for lookup
        user_id_hash = hashlib.sha256(current_user.id.encode()).hexdigest()

        # Get invoice by ID and verify ownership
        invoice_data = await directus_service.get_items(
            collection="invoices",
            params={
                "filter": {
                    "id": {"_eq": invoice_id},
                    "user_id_hash": {"_eq": user_id_hash}
                }
            }
        )

        if not invoice_data or len(invoice_data) == 0:
            logger.warning(f"Invoice {invoice_id} not found for user {current_user.id}")
            raise HTTPException(status_code=404, detail="Invoice not found")

        invoice = invoice_data[0]
        invoice_versions = await directus_service.get_items(
            collection="invoice_ciphertext_versions",
            params={
                "filter": {
                    "invoice_id": {"_eq": invoice_id},
                    "user_id_hash": {"_eq": user_id_hash},
                    "verified_at": {"_nnull": True},
                },
                "sort": "-version_number",
            },
        )
        invoice = select_latest_invoice_ciphertext(
            [invoice],
            invoice_versions or [],
        )[0]
        vault_key_id = current_user.vault_key_id
        if not vault_key_id:
            logger.error(f"Vault key ID missing for user {current_user.id}")
            raise HTTPException(status_code=500, detail="User encryption key not found")

        # Decrypt the S3 object key and AES key (required for download)
        s3_object_key = await encryption_service.decrypt_with_user_key(
            invoice["encrypted_s3_object_key"],
            vault_key_id
        )

        aes_key = await encryption_service.decrypt_with_user_key(
            invoice["encrypted_aes_key"],
            vault_key_id
        )

        # Check if critical fields decrypted successfully
        if not s3_object_key or not aes_key:
            logger.error(f"Failed to decrypt invoice access data for invoice {invoice_id}")
            raise HTTPException(status_code=500, detail="Failed to decrypt invoice data")

        # Format the date for filename generation (if needed)
        # Date is stored as ISO format string from datetime.now(timezone.utc).isoformat()
        # Directus may return it as a string or datetime object
        invoice_date = invoice.get("date")
        date_str_filename = None
        
        if invoice_date:
            from datetime import datetime
            try:
                # Handle string format (ISO format from Directus)
                if isinstance(invoice_date, str):
                    # Normalize timezone indicators (Z or +00:00)
                    date_str = invoice_date.replace('Z', '+00:00')
                    # Parse ISO format string
                    parsed_date = datetime.fromisoformat(date_str)
                # Handle datetime object (if Directus returns it as object)
                elif hasattr(invoice_date, 'isoformat'):
                    parsed_date = invoice_date
                else:
                    # Try to convert to string and parse
                    date_str = str(invoice_date)
                    parsed_date = datetime.fromisoformat(date_str.replace('Z', '+00:00'))
                
                # Format for filename (YYYY_MM_DD)
                date_str_filename = parsed_date.strftime("%Y_%m_%d")
            except Exception as date_parse_error:
                logger.warning(
                    f"Failed to parse invoice date for download {invoice_id}: {invoice_date}. "
                    f"Error: {date_parse_error}. Using fallback."
                )
                # Fallback: try to extract date from string
                date_str = str(invoice_date)
                if len(date_str) >= 10:
                    date_str_filename = date_str[:10].replace('-', '_')
                else:
                    date_str_filename = None

        # Handle filename - generate from date for older invoices that don't have encrypted_filename
        filename = None
        if "encrypted_filename" in invoice and invoice.get("encrypted_filename"):
            filename = await encryption_service.decrypt_with_user_key(
                invoice["encrypted_filename"],
                vault_key_id
            )
        
        # If filename is missing or decryption failed, generate from date
        if not filename:
            if date_str_filename:
                logger.info(
                    f"Invoice {invoice_id} missing or failed to decrypt filename. "
                    f"Generating filename from date: {date_str_filename}. This may be an older invoice created before the filename field was added."
                )
                filename = f"Invoice_{date_str_filename}.pdf"
            else:
                logger.warning(
                    f"Invoice {invoice_id} missing or failed to decrypt filename and date is invalid. "
                    f"Using fallback filename."
                )
                filename = "Invoice.pdf"

        aes_nonce = invoice["aes_nonce"]

        # Get the correct bucket name based on environment (dev vs production)
        # This ensures we use 'dev-openmates-invoices' in development and 'openmates-invoices' in production
        bucket_name = get_bucket_name('invoices', os.getenv('SERVER_ENVIRONMENT', 'development'))
        logger.debug(f"Using bucket '{bucket_name}' for invoice download (environment: {os.getenv('SERVER_ENVIRONMENT', 'development')})")

        # Download encrypted file from S3
        # Note: get_file will raise HTTPException on errors (not return None) to prevent silent failures
        try:
            encrypted_pdf_data = await s3_service.get_file(
                bucket_name=bucket_name,
                object_key=s3_object_key
            )
        except HTTPException as e:
            # Re-raise HTTPException from S3 service with more context
            logger.error(
                f"Failed to download invoice file from S3 for invoice {invoice_id}: "
                f"bucket={bucket_name}, key={s3_object_key}, error={e.detail}"
            )
            raise HTTPException(
                status_code=e.status_code,
                detail=f"Failed to retrieve invoice file: {e.detail}"
            )
        
        # Check if file was found (None is only returned for 404/NoSuchKey)
        if not encrypted_pdf_data:
            logger.error(
                f"Invoice file not found in S3 for invoice {invoice_id}: "
                f"bucket={bucket_name}, key={s3_object_key}"
            )
            raise HTTPException(
                status_code=404,
                detail="Invoice file not found in storage"
            )

        # Decrypt the PDF content using AES
        from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
        from cryptography.hazmat.backends import default_backend
        import base64

        # Decode the base64 encoded AES key and nonce
        aes_key_bytes = base64.b64decode(aes_key)
        nonce_bytes = base64.b64decode(aes_nonce)

        # Create cipher and decrypt
        cipher = Cipher(
            algorithms.AES(aes_key_bytes),
            modes.GCM(nonce_bytes),
            backend=default_backend()
        )
        decryptor = cipher.decryptor()

        # The encrypted data includes the GCM tag at the end
        encrypted_content = encrypted_pdf_data[:-16]  # All but last 16 bytes
        tag = encrypted_pdf_data[-16:]  # Last 16 bytes is the tag

        decryptor.authenticate_additional_data(b"")
        decrypted_pdf_content = decryptor.update(encrypted_content) + decryptor.finalize_with_tag(tag)

        logger.info(f"Successfully decrypted invoice {invoice_id} for user {current_user.id}")

        # Return the PDF as a streaming response
        from io import BytesIO
        pdf_stream = BytesIO(decrypted_pdf_content)

        # Use proper Content-Disposition header format for filename (same as credit notes)
        # Format: attachment; filename="filename.pdf"; filename*=UTF-8''urlencoded-filename.pdf
        # RFC 5987 requires the filename* value to be percent-encoded
        # This ensures compatibility with all browsers and proper filename extraction
        from urllib.parse import quote
        filename_encoded = quote(filename, safe='')
        content_disposition = f'attachment; filename="{filename}"; filename*=UTF-8\'\'{filename_encoded}'

        return StreamingResponse(
            pdf_stream,
            media_type="application/pdf",
            headers={
                "Content-Disposition": content_disposition
            }
        )

    except HTTPException as e:
        raise e
    except Exception as e:
        logger.error(f"Error downloading invoice {invoice_id} for user {current_user.id}: {str(e)}", exc_info=True)
        raise HTTPException(status_code=500, detail="Internal server error")

@router.get("/invoices/{invoice_id}/credit-note/download")
@limiter.limit("30/minute")  # Prevent abuse of credit note downloads
async def download_credit_note(
    request: Request,
    invoice_id: str,
    current_user: User = Depends(get_current_user),
    directus_service: DirectusService = Depends(get_directus_service),
    encryption_service: EncryptionService = Depends(get_encryption_service),
    s3_service: S3UploadService = Depends(get_s3_service)
):
    """
    Download the credit note PDF for a refunded invoice.
    Returns the decrypted PDF file as a streaming response.
    """
    logger.info(f"Downloading credit note for invoice {invoice_id} for user {current_user.id}")

    try:
        # Create user ID hash for lookup
        user_id_hash = hashlib.sha256(current_user.id.encode()).hexdigest()

        # First, verify the invoice exists and belongs to the user
        invoice_data = await directus_service.get_items(
            collection="invoices",
            params={
                "filter": {
                    "id": {"_eq": invoice_id},
                    "user_id_hash": {"_eq": user_id_hash}
                }
            }
        )

        if not invoice_data or len(invoice_data) == 0:
            logger.warning(f"Invoice {invoice_id} not found for user {current_user.id}")
            raise HTTPException(status_code=404, detail="Invoice not found")

        invoice = invoice_data[0]
        
        # Check if invoice is actually refunded
        refund_status = invoice.get("refund_status", "none")
        if refund_status != "completed" and invoice.get("refunded_at") is None:
            logger.warning(f"Invoice {invoice_id} is not refunded, cannot download credit note")
            raise HTTPException(status_code=400, detail="Invoice is not refunded")

        # Get credit note by invoice_id
        credit_note_data = await directus_service.get_items(
            collection="credit_notes",
            params={
                "filter": {
                    "invoice_id": {"_eq": invoice_id},
                    "user_id_hash": {"_eq": user_id_hash}
                }
            }
        )

        if not credit_note_data or len(credit_note_data) == 0:
            logger.warning(f"Credit note not found for invoice {invoice_id} and user {current_user.id}")
            raise HTTPException(status_code=404, detail="Credit note not found")

        credit_note = credit_note_data[0]
        vault_key_id = current_user.vault_key_id
        if not vault_key_id:
            logger.error(f"Vault key ID missing for user {current_user.id}")
            raise HTTPException(status_code=500, detail="User encryption key not found")

        # Decrypt the S3 object key and AES key (required for download)
        s3_object_key = await encryption_service.decrypt_with_user_key(
            credit_note["encrypted_s3_object_key"],
            vault_key_id
        )

        aes_key = await encryption_service.decrypt_with_user_key(
            credit_note["encrypted_aes_key"],
            vault_key_id
        )

        # Check if critical fields decrypted successfully
        if not s3_object_key or not aes_key:
            logger.error(f"Failed to decrypt credit note access data for invoice {invoice_id}")
            raise HTTPException(status_code=500, detail="Failed to decrypt credit note data")

        # Handle filename - decrypt from encrypted_filename field
        filename = None
        if "encrypted_filename" in credit_note and credit_note.get("encrypted_filename"):
            filename = await encryption_service.decrypt_with_user_key(
                credit_note["encrypted_filename"],
                vault_key_id
            )

        # If filename is missing or decryption failed, generate from credit note number
        if not filename:
            credit_note_number = credit_note.get("credit_note_number", "CN-UNKNOWN")
            # Get date from credit note to match credit note filename format
            credit_note_date = credit_note.get("date")
            date_str_filename = None
            if credit_note_date:
                try:
                    parsed_date = datetime.fromisoformat(credit_note_date.replace('Z', '+00:00'))
                    date_str_filename = parsed_date.strftime("%Y_%m_%d")
                except Exception as date_parse_error:
                    logger.warning(
                        f"Failed to parse credit note date for invoice {invoice_id}: {credit_note_date}. "
                        f"Error: {date_parse_error}. Using fallback."
                    )
            
            if date_str_filename:
                # Credit note filename format: openmates_credit_note_{date}_{CN-invoice_number}.pdf
                # Example: openmates_credit_note_2025_12_16_CN-MRRUNHO-1.pdf
                filename = f"openmates_credit_note_{date_str_filename}_{credit_note_number}.pdf"
            else:
                # Fallback if date parsing fails
                filename = f"openmates_credit_note_{credit_note_number}.pdf"
            
            logger.info(
                f"Credit note for invoice {invoice_id} missing or failed to decrypt filename. "
                f"Generated filename from credit note number: {filename}."
            )

        aes_nonce = credit_note["aes_nonce"]

        # Get the correct bucket name based on environment (dev vs production)
        # Credit notes are stored in the same bucket as invoices
        bucket_name = get_bucket_name('invoices', os.getenv('SERVER_ENVIRONMENT', 'development'))
        logger.debug(f"Using bucket '{bucket_name}' for credit note download (environment: {os.getenv('SERVER_ENVIRONMENT', 'development')})")

        # Download encrypted file from S3
        try:
            encrypted_pdf_data = await s3_service.get_file(
                bucket_name=bucket_name,
                object_key=s3_object_key
            )
        except HTTPException as e:
            logger.error(
                f"Failed to download credit note file from S3 for invoice {invoice_id}: "
                f"bucket={bucket_name}, key={s3_object_key}, error={e.detail}"
            )
            raise HTTPException(
                status_code=e.status_code,
                detail=f"Failed to retrieve credit note file: {e.detail}"
            )

        # Check if file was found
        if not encrypted_pdf_data:
            logger.error(
                f"Credit note file not found in S3 for invoice {invoice_id}: "
                f"bucket={bucket_name}, key={s3_object_key}"
            )
            raise HTTPException(
                status_code=404,
                detail="Credit note file not found in storage"
            )

        # Decrypt the PDF content using AES
        from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
        from cryptography.hazmat.backends import default_backend
        import base64

        # Decode the base64 encoded AES key and nonce
        aes_key_bytes = base64.b64decode(aes_key)
        nonce_bytes = base64.b64decode(aes_nonce)

        # Create cipher and decrypt
        cipher = Cipher(
            algorithms.AES(aes_key_bytes),
            modes.GCM(nonce_bytes),
            backend=default_backend()
        )
        decryptor = cipher.decryptor()

        # The encrypted data includes the GCM tag at the end
        encrypted_content = encrypted_pdf_data[:-16]  # All but last 16 bytes
        tag = encrypted_pdf_data[-16:]  # Last 16 bytes is the tag

        decryptor.authenticate_additional_data(b"")
        decrypted_pdf_content = decryptor.update(encrypted_content) + decryptor.finalize_with_tag(tag)

        logger.info(f"Successfully decrypted credit note for invoice {invoice_id} for user {current_user.id}")

        # Return the PDF as a streaming response
        from io import BytesIO
        pdf_stream = BytesIO(decrypted_pdf_content)

        # Use proper Content-Disposition header format for filename
        # Format: attachment; filename="filename.pdf"; filename*=UTF-8''urlencoded-filename.pdf
        # RFC 5987 requires the filename* value to be percent-encoded
        # This ensures compatibility with all browsers and proper filename extraction
        from urllib.parse import quote
        filename_encoded = quote(filename, safe='')
        content_disposition = f'attachment; filename="{filename}"; filename*=UTF-8\'\'{filename_encoded}'
        
        return StreamingResponse(
            pdf_stream,
            media_type="application/pdf",
            headers={
                "Content-Disposition": content_disposition
            }
        )

    except HTTPException as e:
        raise e
    except Exception as e:
        logger.error(f"Error downloading credit note for invoice {invoice_id} for user {current_user.id}: {str(e)}", exc_info=True)
        raise HTTPException(status_code=500, detail="Internal server error")

@router.post("/refund", response_model=RefundResponse)
@limiter.limit("5/minute")  # Sensitive endpoint - prevent abuse
async def request_refund(
    request: Request,
    refund_request: RefundRequest,
    current_user: User = Depends(get_current_user),
    payment_service: PaymentService = Depends(get_payment_service),
    directus_service: DirectusService = Depends(get_directus_service),
    encryption_service: EncryptionService = Depends(get_encryption_service),
    cache_service: CacheService = Depends(get_cache_service),
    compliance_service: ComplianceService = Depends(get_compliance_service)
):
    """
    Request a refund for unused credits from an invoice.
    Only eligible within 14 days of purchase and for unused credits.
    Gift cards cannot be refunded once they have been used.
    """
    user_id = current_user.id
    invoice_id = refund_request.invoice_id
    client_ip = _extract_client_ip(request.headers, request.client.host if request.client else None)
    
    logger.info(f"Refund request for invoice {invoice_id} by user {user_id}")
    
    # Validate email encryption key (required for zero-knowledge email decryption in credit note task)
    if not refund_request.email_encryption_key:
        logger.error(f"Missing email_encryption_key in refund request for user {user_id}")
        raise HTTPException(status_code=400, detail="Email encryption key is required")
    
    try:
        # Create user ID hash for lookup
        user_id_hash = hashlib.sha256(user_id.encode()).hexdigest()
        
        # Get invoice by ID and verify ownership
        invoice_data = await directus_service.get_items(
            collection="invoices",
            params={
                "filter": {
                    "id": {"_eq": invoice_id},
                    "user_id_hash": {"_eq": user_id_hash}
                }
            }
        )
        
        if not invoice_data or len(invoice_data) == 0:
            logger.warning(f"Invoice {invoice_id} not found for user {user_id}")
            ComplianceService.log_refund_request(
                user_id=user_id,
                ip_address=client_ip,
                invoice_id=invoice_id,
                order_id="unknown",
                status="rejected",
                reason="Invoice not found"
            )
            raise HTTPException(status_code=404, detail="Invoice not found")
        
        invoice = invoice_data[0]
        vault_key_id = current_user.vault_key_id
        if not vault_key_id:
            logger.error(f"Vault key ID missing for user {user_id}")
            raise HTTPException(status_code=500, detail="User encryption key not found")
        
        # Extract provider info for routing refund to the correct payment provider.
        # 'provider' and 'provider_order_id' are set on invoices created after this feature
        # was deployed. For legacy invoices these will be None (auto-detection fallback).
        invoice_provider = invoice.get("provider")  # "stripe", "stripe_managed", or None
        invoice_provider_order_id = invoice.get("provider_order_id")  # PaymentIntent/legacy provider order ID, or None

        # Decrypt invoice data
        order_id = invoice.get("order_id")
        if not order_id:
            logger.error(f"Invoice {invoice_id} missing order_id")
            ComplianceService.log_refund_request(
                user_id=user_id,
                ip_address=client_ip,
                invoice_id=invoice_id,
                order_id="unknown",
                status="rejected",
                reason="Invoice missing order_id"
            )
            raise HTTPException(status_code=400, detail="Invoice missing order information")
        
        # Check if already refunded
        refund_status = invoice.get("refund_status", "none")
        if refund_status in ["completed", "pending"]:
            logger.warning(f"Invoice {invoice_id} already has refund status: {refund_status}")
            ComplianceService.log_refund_request(
                user_id=user_id,
                ip_address=client_ip,
                invoice_id=invoice_id,
                order_id=order_id,
                status="rejected",
                reason=f"Already refunded (status: {refund_status})"
            )
            raise HTTPException(status_code=400, detail=f"Invoice already refunded (status: {refund_status})")
        
        # Decrypt invoice amount and credits
        encrypted_amount = invoice.get("encrypted_amount")
        encrypted_credits = invoice.get("encrypted_credits_purchased")
        
        if not encrypted_amount or not encrypted_credits:
            logger.error(f"Invoice {invoice_id} missing encrypted fields")
            ComplianceService.log_refund_request(
                user_id=user_id,
                ip_address=client_ip,
                invoice_id=invoice_id,
                order_id=order_id,
                status="rejected",
                reason="Invoice missing encrypted data"
            )
            raise HTTPException(status_code=500, detail="Failed to decrypt invoice data")
        
        total_amount_cents = int(await encryption_service.decrypt_with_user_key(encrypted_amount, vault_key_id))
        total_credits = int(await encryption_service.decrypt_with_user_key(encrypted_credits, vault_key_id))
        
        # Check 14-day window
        invoice_date = invoice.get("date")
        if not invoice_date:
            logger.error(f"Invoice {invoice_id} missing date")
            ComplianceService.log_refund_request(
                user_id=user_id,
                ip_address=client_ip,
                invoice_id=invoice_id,
                order_id=order_id,
                status="rejected",
                reason="Invoice missing date"
            )
            raise HTTPException(status_code=400, detail="Invoice missing date information")
        
        # Parse invoice date
        from datetime import datetime
        try:
            if isinstance(invoice_date, str):
                date_str = invoice_date.replace('Z', '+00:00')
                parsed_date = datetime.fromisoformat(date_str)
            elif hasattr(invoice_date, 'isoformat'):
                parsed_date = invoice_date
            else:
                date_str = str(invoice_date)
                parsed_date = datetime.fromisoformat(date_str.replace('Z', '+00:00'))
        except Exception as e:
            logger.error(f"Failed to parse invoice date: {invoice_date}, error: {e}")
            ComplianceService.log_refund_request(
                user_id=user_id,
                ip_address=client_ip,
                invoice_id=invoice_id,
                order_id=order_id,
                status="rejected",
                reason="Invalid invoice date"
            )
            raise HTTPException(status_code=400, detail="Invalid invoice date")
        
        # Check if within 14 days
        now = datetime.now(timezone.utc)
        if parsed_date.tzinfo is None:
            parsed_date = parsed_date.replace(tzinfo=timezone.utc)
        
        days_since_purchase = (now - parsed_date).days
        if days_since_purchase > 14:
            logger.warning(f"Invoice {invoice_id} is {days_since_purchase} days old, exceeds 14-day refund window")
            ComplianceService.log_refund_request(
                user_id=user_id,
                ip_address=client_ip,
                invoice_id=invoice_id,
                order_id=order_id,
                status="rejected",
                reason=f"Exceeds 14-day window ({days_since_purchase} days)"
            )
            raise HTTPException(
                status_code=400,
                detail=f"Refund request exceeds 14-day window. Purchase was {days_since_purchase} days ago."
            )
        
        # Check if gift card purchase
        is_gift_card = invoice.get("is_gift_card", False)
        if is_gift_card:
            # For gift cards, check if the gift card still exists (unused)
            # Gift cards are deleted when redeemed, so if it doesn't exist, it was used
            # We need to find the gift card code from the order/invoice
            # For now, we'll check by looking up gift cards by purchaser_user_id_hash and purchased_at
            purchaser_user_id_hash = hashlib.sha256(user_id.encode()).hexdigest()
            
            # Try to find gift card by purchaser and purchase date (within 1 hour window)
            gift_card_params = {
                "filter": {
                    "purchaser_user_id_hash": {"_eq": purchaser_user_id_hash},
                    "purchased_at": {
                        "_gte": (parsed_date.replace(tzinfo=None).isoformat() if parsed_date.tzinfo else parsed_date.isoformat()),
                        "_lte": ((parsed_date.replace(tzinfo=None) + timedelta(hours=1)).isoformat() if parsed_date.tzinfo else (parsed_date + timedelta(hours=1)).isoformat())
                    }
                }
            }
            
            gift_cards = await directus_service.get_items("gift_cards", gift_card_params)
            
            if not gift_cards or len(gift_cards) == 0:
                # Gift card was redeemed (deleted), cannot refund
                logger.warning(f"Gift card for invoice {invoice_id} was already redeemed, cannot refund")
                ComplianceService.log_refund_request(
                    user_id=user_id,
                    ip_address=client_ip,
                    invoice_id=invoice_id,
                    order_id=order_id,
                    status="rejected",
                    reason="Gift card already redeemed",
                    details={"is_gift_card": True}
                )
                raise HTTPException(
                    status_code=400,
                    detail="Purchased gift cards cannot be refunded once they have been used. This gift card has already been redeemed."
                )
        
        # Calculate unused credits by checking usage entries after invoice date
        # Get all usage entries for this user after the invoice date
        usage_entries = await directus_service.usage.get_user_usage_entries(
            user_id_hash=user_id_hash,
            user_vault_key_id=vault_key_id,
            limit=10000,  # Get all entries (we'll filter by date)
            offset=0
        )
        
        # Filter usage entries created after invoice date and sum credits
        invoice_timestamp = int(parsed_date.timestamp())
        used_credits = 0
        
        for entry in usage_entries:
            entry_created_at = entry.get("created_at", 0)
            if entry_created_at >= invoice_timestamp:
                # This usage entry was created after the invoice purchase
                # Credits are already decrypted by get_user_usage_entries
                credits = entry.get("credits", 0)
                if credits:
                    try:
                        # Credits might be a string (from decryption) or number
                        credits_int = int(float(str(credits)))
                        used_credits += credits_int
                    except (ValueError, TypeError):
                        logger.warning(f"Invalid credits value in usage entry {entry.get('id')}: {credits}")
                        # Skip invalid entries
        
        unused_credits = max(0, total_credits - used_credits)
        
        if unused_credits == 0:
            logger.warning(f"Invoice {invoice_id} has no unused credits (used: {used_credits}, total: {total_credits})")
            ComplianceService.log_refund_request(
                user_id=user_id,
                ip_address=client_ip,
                invoice_id=invoice_id,
                order_id=order_id,
                unused_credits=0,
                total_credits=total_credits,
                status="rejected",
                reason="No unused credits"
            )
            raise HTTPException(
                status_code=400,
                detail="All credits from this purchase have been used. Only unused credits can be refunded."
            )
        
        # Calculate refund amount (proportional to unused credits)
        # Get currency from order or default to EUR
        order_data = await cache_service.get_order(order_id)
        currency = order_data.get("currency", "eur") if order_data else "eur"
        
        # Calculate unit price per credit
        unit_price_per_credit = total_amount_cents / total_credits if total_credits > 0 else 0
        refund_amount_cents = int(unused_credits * unit_price_per_credit)
        
        # Log refund request
        ComplianceService.log_refund_request(
            user_id=user_id,
            ip_address=client_ip,
            invoice_id=invoice_id,
            order_id=order_id,
            refund_amount=refund_amount_cents,
            currency=currency,
            unused_credits=unused_credits,
            total_credits=total_credits,
            status="requested",
            details={"is_gift_card": is_gift_card, "used_credits": used_credits}
        )
        
        # Process refund via payment provider.
        # For Stripe Managed Payments: order_id is the Checkout Session (cs_...),
        # so use provider_order_id, the underlying PaymentIntent (pi_...).
        # For direct Stripe: order_id is already the PaymentIntent ID.
        # For legacy invoices without provider info: auto-detection in PaymentService.
        refund_order_id = order_id
        if invoice_provider == "stripe_managed":
            if not invoice_provider_order_id:
                logger.error(
                    f"Managed Stripe invoice {invoice_id} is missing provider_order_id. "
                    f"Cannot refund Checkout Session {order_id} without PaymentIntent ID."
                )
                ComplianceService.log_refund_request(
                    user_id=user_id,
                    ip_address=client_ip,
                    invoice_id=invoice_id,
                    order_id=order_id,
                    refund_amount=refund_amount_cents,
                    currency=currency,
                    status="failed",
                    reason="Missing Stripe PaymentIntent ID for managed refund"
                )
                raise HTTPException(
                    status_code=500,
                    detail="Cannot process managed Stripe refund: missing provider payment ID. Please contact support."
                )
            refund_order_id = invoice_provider_order_id

        refund_result = await payment_service.refund_payment(
            refund_order_id, refund_amount_cents, provider=invoice_provider
        )
        
        if not refund_result:
            logger.error(f"Failed to process refund for invoice {invoice_id}, order {order_id}")
            
            # Update invoice with failed status
            await directus_service.update_item(
                "invoices",
                invoice_id,
                {"refund_status": "failed"}
            )
            
            ComplianceService.log_refund_request(
                user_id=user_id,
                ip_address=client_ip,
                invoice_id=invoice_id,
                order_id=order_id,
                refund_amount=refund_amount_cents,
                currency=currency,
                unused_credits=unused_credits,
                total_credits=total_credits,
                status="failed",
                reason="Payment provider refund failed"
            )
            
            raise HTTPException(status_code=500, detail="Failed to process refund with payment provider")
        
        # Determine refund status: redirect-based payment methods (Revolut Pay, Wero, etc.)
        # have async refunds that return status='pending'. For these, we mark the invoice as
        # "pending" and wait for the charge.refunded / refund.failed webhook to finalize.
        # Card refunds typically return 'succeeded' immediately.
        provider_refund_status = refund_result.get("status", "succeeded")
        is_async_refund = provider_refund_status == "pending"
        invoice_refund_status = "pending" if is_async_refund else "completed"
        
        if is_async_refund:
            logger.info(
                f"Async refund initiated for invoice {invoice_id} (refund_id={refund_result.get('refund_id')}). "
                f"Status is 'pending' — will be finalized by charge.refunded/refund.failed webhook."
            )
        
        # Update invoice with refund information
        refund_timestamp = datetime.now(timezone.utc).isoformat()
        
        # Encrypt refund data
        encrypted_refunded_credits, _ = await encryption_service.encrypt_with_user_key(
            str(unused_credits),
            vault_key_id
        )
        encrypted_refund_amount, _ = await encryption_service.encrypt_with_user_key(
            str(refund_amount_cents),
            vault_key_id
        )
        
        invoice_update = {
            "refunded_at": refund_timestamp,
            "encrypted_refunded_credits": encrypted_refunded_credits,
            "encrypted_refund_amount": encrypted_refund_amount,
            "refund_status": invoice_refund_status
        }
        
        update_success = await directus_service.update_item("invoices", invoice_id, invoice_update)
        
        if not update_success:
            logger.error(f"Failed to update invoice {invoice_id} with refund information")
            # Don't fail the request - refund was processed, just logging failed
        

        # Deduct refunded credits from user account
        # Get current user credits from cache
        user_cache_data = await cache_service.get_user_by_id(user_id)
        if not user_cache_data:
            logger.error(f"User {user_id} not found in cache when processing refund")
            # Don't fail - refund was already processed, just log the error
        else:
            current_credits = user_cache_data.get('credits', 0)
            if not isinstance(current_credits, int):
                logger.warning(f"User credits for {user_id} were not an integer: {current_credits}. Converting to 0.")
                current_credits = 0
            
            # Calculate new credit balance (deduct unused credits that were refunded)
            new_total_credits = max(0, current_credits - unused_credits)
            
            # Encrypt new credit balance for Directus
            vault_key_id = user_cache_data.get("vault_key_id")
            if vault_key_id:
                encrypted_new_credits_tuple = await encryption_service.encrypt_with_user_key(
                    plaintext=str(new_total_credits),
                    key_id=vault_key_id
                )
                encrypted_new_credits = encrypted_new_credits_tuple[0]
                
                # Update Directus with new credit balance
                update_credits_success = await directus_service.update_user(
                    user_id,
                    {"encrypted_credit_balance": encrypted_new_credits}
                )
                
                if not update_credits_success:
                    logger.error(f"Failed to update user {user_id} credits in Directus after refund")
                    # Don't fail - refund was already processed, just log the error
                else:
                    # Update cache with new credit balance
                    user_cache_data["credits"] = new_total_credits
                    await cache_service.set_user(user_cache_data, user_id=user_id)
                    
                    # Broadcast credit update via WebSocket
                    try:
                        await manager.broadcast_to_user(
                            user_id=user_id,
                            message={
                                "type": "user_credits_updated",
                                "payload": {"credits": new_total_credits}
                            }
                        )
                        logger.info(f"Broadcasted credit update to user {user_id}: {new_total_credits} credits")
                    except Exception as ws_error:
                        logger.error(f"Failed to broadcast credit update via WebSocket: {ws_error}")
                        # Don't fail - credit update was successful, just WebSocket broadcast failed
            else:
                logger.error(f"Vault key ID missing for user {user_id} when processing refund")
        
        # Log successful refund
        ComplianceService.log_refund_request(
            user_id=user_id,
            ip_address=client_ip,
            invoice_id=invoice_id,
            order_id=order_id,
            refund_amount=refund_amount_cents,
            currency=currency,
            unused_credits=unused_credits,
            total_credits=total_credits,
            status="completed"
        )
        
        # Convert refund amount from cents to decimal for response
        if currency.lower() in ['eur', 'usd', 'gbp']:
            refund_amount_decimal = refund_amount_cents / 100.0
        else:
            refund_amount_decimal = float(refund_amount_cents)
        
        logger.info(
            f"Successfully processed refund for invoice {invoice_id}: "
            f"{unused_credits}/{total_credits} credits, {refund_amount_decimal:.2f} {currency.upper()}"
        )
        
        # Generate and send credit note PDF via email and upload to Invoice Ninja
        # This is done asynchronously via Celery task
        try:
            # Get sender details from secrets manager (same as invoice generation)
            secrets_manager = get_secrets_manager(request)
            invoice_sender_path = "kv/data/providers/invoice_sender"
            sender_addressline1 = await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="addressline1")
            sender_addressline2 = await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="addressline2")
            sender_addressline3 = await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="addressline3")
            sender_country = await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="country")
            sender_email = await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="email")
            sender_vat = await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="vat")
            
            # Get invoice number from invoice record by decrypting the encrypted_filename
            # The invoice number is stored in the encrypted_filename field
            # Format: openmates_invoice_{YYYY_MM_DD}_{invoice_number}.pdf
            # Example: openmates_invoice_2025_01_15_MRRUNHO-1.pdf
            referenced_invoice_number = None
            encrypted_filename = invoice.get("encrypted_filename")
            if encrypted_filename and vault_key_id:
                try:
                    # decrypt_with_user_key returns a single Optional[str], not a tuple
                    decrypted_filename = await encryption_service.decrypt_with_user_key(encrypted_filename, vault_key_id)
                    if decrypted_filename:
                        # Extract invoice number from filename (format: openmates_invoice_{date}_{invoice_number}.pdf)
                        # Example: openmates_invoice_2025_01_15_MRRUNHO-1.pdf
                        # We want: MRRUNHO-1
                        # Try multiple patterns to handle different filename formats
                        patterns = [
                            r'openmates_invoice_\d{4}_\d{2}_\d{2}_(.+?)\.pdf',  # Standard format with date
                            r'openmates_invoice_(.+?)\.pdf',  # Format without date prefix
                            r'invoice.*?_(.+?)\.pdf',  # Generic invoice pattern
                        ]
                        for pattern in patterns:
                            match = re.search(pattern, decrypted_filename, re.IGNORECASE)
                            if match:
                                referenced_invoice_number = match.group(1)
                                # Remove any date prefix that might have been captured
                                referenced_invoice_number = re.sub(r'^\d{4}_\d{2}_\d{2}_', '', referenced_invoice_number)
                                if referenced_invoice_number and referenced_invoice_number != 'unknown':
                                    break
                        
                        # If still no match, try manual extraction
                        if not referenced_invoice_number or referenced_invoice_number == 'unknown':
                            # Remove prefix and suffix
                            temp = decrypted_filename.replace("openmates_invoice_", "").replace(".pdf", "")
                            # Remove date part (format: YYYY_MM_DD_)
                            temp = re.sub(r'^\d{4}_\d{2}_\d{2}_', '', temp)
                            if temp and temp != 'unknown':
                                referenced_invoice_number = temp
                except Exception as decrypt_err:
                    logger.warning(f"Failed to decrypt invoice filename to get invoice number: {decrypt_err}")
            
            # Fallback: try to get invoice number from encrypted_custom_invoice_number if available
            if not referenced_invoice_number:
                logger.warning("Could not extract invoice number from filename. Attempting to get from encrypted_custom_invoice_number field...")
                encrypted_custom_invoice_number = invoice.get("encrypted_custom_invoice_number")
                if encrypted_custom_invoice_number and vault_key_id:
                    try:
                        # decrypt_with_user_key returns a single Optional[str], not a tuple
                        decrypted_invoice_number = await encryption_service.decrypt_with_user_key(
                            encrypted_custom_invoice_number, vault_key_id
                        )
                        if decrypted_invoice_number:
                            referenced_invoice_number = decrypted_invoice_number
                            logger.info(f"Successfully retrieved invoice number from encrypted_custom_invoice_number: {referenced_invoice_number}")
                    except Exception as decrypt_err:
                        logger.warning(f"Failed to decrypt custom_invoice_number: {decrypt_err}")

            # Final check: fail if we still don't have a valid invoice number
            if not referenced_invoice_number:
                logger.error("Could not determine invoice number for credit note. Cannot create credit note without valid invoice reference.")
                raise HTTPException(
                    status_code=500,
                    detail="Failed to determine invoice number for credit note generation. Please contact support."
                )
            
            logger.info(f"Using referenced invoice number: {referenced_invoice_number} for credit note")
            
            # Use client-provided email encryption key (same as invoice task)
            # This is required for zero-knowledge email decryption in the credit note task
            email_encryption_key = refund_request.email_encryption_key
            logger.info("Using client-provided email encryption key for credit note task")
            
            # Dispatch credit note processing task
            task_payload = {
                "invoice_id": invoice_id,
                "user_id": user_id,
                "order_id": order_id,
                "refund_amount_cents": refund_amount_cents,
                "unused_credits": unused_credits,
                "total_credits": total_credits,
                "currency": currency,
                "referenced_invoice_number": referenced_invoice_number,
                "sender_addressline1": sender_addressline1,
                "sender_addressline2": sender_addressline2,
                "sender_addressline3": sender_addressline3,
                "sender_country": sender_country,
                "sender_email": sender_email if sender_email else "support@openmates.org",
                "sender_vat": sender_vat,
                "email_encryption_key": email_encryption_key,
                "provider": invoice_provider,  # Pass provider for MoR-aware document generation
            }
            app.send_task(
                name='app.tasks.email_tasks.credit_note_email_task.process_credit_note_and_send_email',
                kwargs=task_payload,
                queue='email'
            )
            logger.info(f"Dispatched credit note processing task for invoice {invoice_id}, order {order_id} to queue 'email' (provider={invoice_provider}).")
        except Exception as credit_note_err:
            # Don't fail the refund if credit note generation fails - refund was already processed
            logger.error(f"Failed to dispatch credit note processing task for invoice {invoice_id}: {credit_note_err}", exc_info=True)
        
        # For async refunds (Revolut Pay, etc.), adjust the success message to indicate
        # the refund is pending and will be completed shortly.
        if is_async_refund:
            refund_message = (
                f"Refund initiated for {unused_credits} unused credits. "
                f"The refund is being processed and will arrive in your account shortly."
            )
        else:
            refund_message = f"Refund processed successfully. {unused_credits} unused credits refunded."

        return RefundResponse(
            success=True,
            message=refund_message,
            refund_amount=refund_amount_decimal,
            unused_credits=unused_credits,
            total_credits=total_credits
        )
        
    except HTTPException as e:
        raise e
    except Exception as e:
        logger.error(f"Error processing refund for invoice {invoice_id}, user {user_id}: {str(e)}", exc_info=True)
        ComplianceService.log_refund_request(
            user_id=user_id,
            ip_address=client_ip,
            invoice_id=invoice_id,
            order_id="unknown",
            status="failed",
            reason=f"Internal error: {str(e)}"
        )
        raise HTTPException(status_code=500, detail="Internal server error")


# ──────────────────────────────────────────────────────────────────────
# Revolut Business webhook handler (SEPA bank transfers)
# ──────────────────────────────────────────────────────────────────────

def _format_eur_cents(amount_cents: int) -> str:
    return f"{int(amount_cents or 0) / 100:.2f}"


def _parse_bank_transfer_transaction_ledger(value: Any) -> List[Dict[str, Any]]:
    if isinstance(value, list):
        return [tx for tx in value if isinstance(tx, dict)]
    if isinstance(value, str) and value.strip():
        try:
            parsed = json.loads(value)
        except json.JSONDecodeError:
            return []
        if isinstance(parsed, list):
            return [tx for tx in parsed if isinstance(tx, dict)]
    return []


def _bank_transfer_received_summary(
    order: Dict[str, Any],
    *,
    transaction_id: str,
    amount_cents: int,
    currency: str,
    created_at: Optional[str],
    expected_amount_cents: int,
    source: Optional[str] = None,
) -> Dict[str, Any]:
    ledger = _parse_bank_transfer_transaction_ledger(order.get("revolut_transactions"))
    existing_ids = {str(tx.get("transaction_id") or "") for tx in ledger}
    if transaction_id and transaction_id in existing_ids:
        return {
            "duplicate": True,
            "ledger": ledger,
            "received_total_cents": int(order.get("received_amount_cents") or sum(int(tx.get("amount_cents") or 0) for tx in ledger)),
            "remaining_amount_cents": int(order.get("remaining_amount_cents") or 0),
            "overpaid_amount_cents": int(order.get("overpaid_amount_cents") or 0),
        }

    prior_total = sum(int(tx.get("amount_cents") or 0) for tx in ledger)
    if not ledger:
        prior_total = int(order.get("received_amount_cents") or 0)
        legacy_transaction_id = str(order.get("revolut_transaction_id") or "")
        if legacy_transaction_id and legacy_transaction_id == transaction_id and prior_total > 0:
            return {
                "duplicate": True,
                "ledger": ledger,
                "received_total_cents": prior_total,
                "remaining_amount_cents": int(order.get("remaining_amount_cents") or max(0, int(expected_amount_cents or 0) - prior_total)),
                "overpaid_amount_cents": int(order.get("overpaid_amount_cents") or max(0, prior_total - int(expected_amount_cents or 0))),
            }
        if legacy_transaction_id and legacy_transaction_id != transaction_id and prior_total > 0:
            ledger.append(
                {
                    "transaction_id": legacy_transaction_id,
                    "amount_cents": prior_total,
                    "currency": str(order.get("currency") or "eur").lower(),
                    "received_at": order.get("completed_at") or order.get("created_at"),
                    "source": "legacy_summary",
                }
            )

    new_transaction = {
        "transaction_id": transaction_id,
        "amount_cents": int(amount_cents or 0),
        "currency": currency,
        "received_at": created_at or datetime.now(timezone.utc).isoformat(),
    }
    if source:
        new_transaction["source"] = source
    ledger.append(new_transaction)
    received_total_cents = prior_total + int(amount_cents or 0)
    return {
        "duplicate": False,
        "ledger": ledger,
        "received_total_cents": received_total_cents,
        "remaining_amount_cents": max(0, int(expected_amount_cents or 0) - received_total_cents),
        "overpaid_amount_cents": max(0, received_total_cents - int(expected_amount_cents or 0)),
    }


def _queue_bank_transfer_amount_notice(
    *,
    notice_type: str,
    order_id: str,
    user_id: str,
    email_encryption_key: Optional[str],
    credits_amount: int,
    reference: str,
    expected_amount_cents: int,
    received_amount_cents: int,
    remaining_amount_cents: int,
    overpaid_amount_cents: int,
    expires_at: Optional[str] = None,
) -> None:
    if not email_encryption_key:
        logger.warning("Cannot queue bank-transfer %s notice for %s: missing email key", notice_type, order_id)
        return
    try:
        app.send_task(
            name=BANK_TRANSFER_AMOUNT_NOTICE_TASK,
            kwargs={
                "notice_type": notice_type,
                "user_id": user_id,
                "order_id": order_id,
                "email_encryption_key": email_encryption_key,
                "credits_amount": credits_amount,
                "reference": reference,
                "expected_amount_eur": _format_eur_cents(expected_amount_cents),
                "received_amount_eur": _format_eur_cents(received_amount_cents),
                "remaining_amount_eur": _format_eur_cents(remaining_amount_cents),
                "overpaid_amount_eur": _format_eur_cents(overpaid_amount_cents),
                "expires_at": expires_at or "",
                "support_email": "support@openmates.org",
            },
            queue="email",
        )
    except Exception as exc:
        logger.error("Failed to dispatch bank-transfer %s notice for %s: %s", notice_type, order_id, exc)


def _queue_bank_transfer_duplicate_reference_email(
    *,
    order_id: str,
    user_id: str,
    email_encryption_key: Optional[str],
    credits_amount: int,
    reference: str,
    expected_amount_cents: int,
    received_amount_cents: int,
    total_received_cents: int,
    overpaid_amount_cents: int,
    transaction_id: str,
) -> bool:
    if not email_encryption_key:
        logger.warning("Cannot queue bank-transfer duplicate-reference email for %s: missing email key", order_id)
        return False
    try:
        app.send_task(
            name=BANK_TRANSFER_DUPLICATE_REFERENCE_EMAIL_TASK,
            kwargs={
                "user_id": user_id,
                "order_id": order_id,
                "email_encryption_key": email_encryption_key,
                "credits_amount": credits_amount,
                "reference": reference,
                "expected_amount_eur": _format_eur_cents(expected_amount_cents),
                "received_amount_eur": _format_eur_cents(received_amount_cents),
                "total_received_eur": _format_eur_cents(total_received_cents),
                "overpaid_amount_eur": _format_eur_cents(overpaid_amount_cents),
                "transaction_id": transaction_id,
                "support_email": "support@openmates.org",
            },
            queue="email",
        )
        return True
    except Exception as exc:
        logger.error("Failed to dispatch bank-transfer duplicate-reference email for %s: %s", order_id, exc)
        return False


def _notify_admin_bank_transfer(subject: str, body: str) -> None:
    """
    Send an alert email to the admin address for bank transfer issues
    (unmatched transfers, amount mismatches, unexpected currencies).

    Uses the existing alert_notification_email_task so no new email
    infrastructure is needed. Fire-and-forget — errors are logged, not raised.
    """
    try:
        admin_email = os.getenv("ADMIN_NOTIFY_EMAIL", "notify@openmates.org")
        app.send_task(
            name="app.tasks.email_tasks.alert_notification_email_task.send_alert_notification",
            kwargs={
                "admin_email": admin_email,
                "alertname": "BankTransferAlert",
                "status": "firing",
                "severity": "warning",
                "summary": subject,
                "starts_at": datetime.now(timezone.utc).isoformat(),
                "description": body,
            },
            queue="email",
        )
    except Exception as e:
        logger.error(f"Failed to dispatch bank transfer admin alert: {e}")


async def _should_queue_bank_transfer_processing_alert(
    cache_service: CacheService,
    *,
    order_id: str,
    order_type: str,
    transaction_id: str,
) -> bool:
    dedupe_key = ":".join(
        [
            BANK_TRANSFER_PROCESSING_ALERT_KEY_PREFIX,
            order_id or "unknown_order",
            order_type or "unknown_type",
            transaction_id or "unknown_transaction",
        ]
    )
    try:
        client_property = getattr(cache_service, "client", None)
        if client_property is None:
            return True
        client = await client_property
        if not client:
            return True
        reserved = await client.set(
            dedupe_key,
            "1",
            nx=True,
            ex=BANK_TRANSFER_PROCESSING_ALERT_TTL_SECONDS,
        )
        if not reserved:
            logger.info("Skipping duplicate bank-transfer processing alert %s", dedupe_key)
            return False
        return True
    except Exception as exc:
        logger.warning("Bank-transfer processing alert dedupe failed: %s", exc)
        return True


async def _notify_admin_bank_transfer_processing_error(
    *,
    cache_service: CacheService,
    order_id: str,
    reference: str,
    order_type: str,
    transaction_id: str,
    error: BaseException | str,
) -> None:
    should_queue = await _should_queue_bank_transfer_processing_alert(
        cache_service,
        order_id=order_id,
        order_type=order_type,
        transaction_id=transaction_id,
    )
    if not should_queue:
        return

    error_type = type(error).__name__ if isinstance(error, BaseException) else str(error)
    _notify_admin_bank_transfer(
        subject=f"Bank transfer processing error — order {order_id or 'unknown'}",
        body=(
            "A confirmed Revolut Business transfer matched an OpenMates bank-transfer "
            "order, but automatic settlement failed. No credits, gift card, team credits, "
            "or receipt should be assumed until the order is verified.\n\n"
            f"Order ID: {order_id or '(unknown)'}\n"
            f"Order type: {order_type or '(unknown)'}\n"
            f"Reference: {reference or '(none)'}\n"
            f"Transaction ID: {transaction_id or '(unknown)'}\n"
            f"Failure type: {error_type}\n\n"
            "Action required: inspect the pending_bank_transfers row and user/team/gift-card "
            "state, fix the underlying worker/API issue, then manually settle or retry safely."
        ),
    )


async def _handle_revolut_business_webhook(
    event_payload: Dict[str, Any],
    event_type: str,
    payment_service: PaymentService,
    cache_service: CacheService,
    directus_service: DirectusService,
    encryption_service: EncryptionService,
    secrets_manager: SecretsManager,
    tier_service: PaymentTierService,
) -> Dict[str, str]:
    """
    Handle incoming Revolut Business webhook events for SEPA bank transfers.

    Flow:
    1. Parse the incoming transfer from the webhook event
    2. Match it to a pending bank transfer order by reference
    3. Accumulate matched Revolut transactions and classify under/exact/overpayment
    4. Apply credits only once the selected pack price has been fully received
    5. Dispatch invoice or amount-notice email tasks
    6. Broadcast WebSocket payment_completed event after settlement

    This is invoked as an early-return branch from payment_webhook() when
    the Revolut-Signature header is detected.
    """
    from backend.core.api.app.services.payment.revolut_business_service import (
        RevolutBusinessService,
        RevolutBusinessTransactionConfirmationError,
    )

    revolut_service = payment_service.revolut_business
    if not revolut_service:
        logger.error("Revolut Business webhook received but service not initialized")
        return {"status": "provider_not_configured"}

    if event_type not in {"TransactionCreated", "TransactionStateChanged"}:
        logger.info(f"Revolut Business event '{event_type}' is not a relevant incoming transfer — ignoring")
        return {"status": "ignored_irrelevant_event"}

    webhook_hint = RevolutBusinessService.parse_incoming_transfer(event_payload) or {}
    transaction_id_from_webhook = str((event_payload.get("data") or {}).get("id") or "").strip()
    if not transaction_id_from_webhook:
        logger.warning("Revolut Business %s webhook did not include a transaction ID", event_type)
        return {"status": "missing_transaction_id"}

    try:
        transfer = await revolut_service.fetch_confirmed_incoming_transfer(transaction_id_from_webhook)
    except RevolutBusinessTransactionConfirmationError as exc:
        if exc.code == "api_credentials_missing":
            logger.warning(
                "Revolut Business transaction %s could not be auto-settled because API credentials are missing",
                transaction_id_from_webhook,
            )
            return {"status": "transaction_confirmation_unavailable"}

        if exc.code == "transaction_not_completed":
            transaction_state = exc.state or "not_completed"
            logger.info(
                "Revolut Business transaction %s is %s; waiting for a completed state before settlement",
                transaction_id_from_webhook,
                transaction_state,
            )
            return {"status": f"transaction_{transaction_state}"}

        reference_hint = str(webhook_hint.get("reference") or "").strip()
        logger.error(
            "Revolut Business transaction confirmation failed for %s: code=%s",
            transaction_id_from_webhook,
            exc.code,
        )
        if exc.alert_required:
            _notify_admin_bank_transfer(
                subject=f"Bank transfer auto-settlement failed — {transaction_id_from_webhook}",
                body=(
                    "A signed Revolut Business webhook was received, but OpenMates could not "
                    "confirm the transaction through the Revolut Business API. No credits were granted.\n\n"
                    f"Transaction ID: {transaction_id_from_webhook}\n"
                    f"Reference hint from webhook: {reference_hint or '(none)'}\n"
                    f"Failure code: {exc.code}\n\n"
                    "Action required: fetch the transaction in Revolut Business, verify the OM reference and amount, "
                    "then manually settle or investigate the matching pending_bank_transfers row."
                ),
            )
        return {"status": "transaction_confirmation_failed"}

    if webhook_hint.get("event_type") == "TransactionStateChanged":
        new_state = webhook_hint.get("new_state", "")
        logger.info(
            "Revolut Business transaction %s state changed %s -> %s and API state is completed",
            transfer["transaction_id"],
            webhook_hint.get("old_state"),
            new_state,
        )

    webhook_reference = str(webhook_hint.get("reference") or "").strip()
    api_reference = str(transfer.get("reference") or "").strip()
    if webhook_reference and not api_reference:
        transfer["reference"] = webhook_reference
    elif not api_reference and webhook_hint.get("event_type") == "TransactionStateChanged":
        logger.info(
            "Revolut Business transaction %s state-change event has no reference in webhook or API response; "
            "waiting for TransactionCreated event",
            transfer.get("transaction_id"),
        )
        return {"status": "transaction_reference_unavailable"}

    async def _update_bank_transfer(
        order_id: str, data: dict, ds=directus_service
    ) -> None:
        """Update a pending_bank_transfers record by order_id via Directus update_item."""
        try:
            # Look up the Directus UUID for this order_id
            rows = await ds.get_items(
                "pending_bank_transfers",
                params={"filter[order_id][_eq]": order_id, "fields": "id", "limit": 1}
            )
            if rows:
                item_uuid = rows[0].get("id")
                if item_uuid:
                    await ds.update_item("pending_bank_transfers", item_uuid, data)
                    return
            logger.warning(f"Could not find Directus UUID for bank transfer order {order_id}")
        except Exception as e:
            logger.error(f"Error updating bank transfer {order_id} in Directus: {e}")

    # TransactionCreated — incoming SEPA transfer
    reference = transfer.get("reference", "").strip()
    received_amount_cents = transfer.get("amount_cents", 0)
    received_currency = transfer.get("currency", "")
    transaction_id = transfer.get("transaction_id", "")

    logger.info(
        f"Revolut Business incoming transfer: {received_amount_cents} cents {received_currency}, "
        f"reference='{reference}', transaction_id={transaction_id}"
    )

    if received_currency != "eur":
        logger.warning(
            f"Revolut Business transfer in non-EUR currency ({received_currency}). "
            f"SEPA transfers should be EUR. Flagging for admin review."
        )
        _notify_admin_bank_transfer(
            subject=f"Bank transfer in unexpected currency: {received_currency.upper()}",
            body=(
                f"A bank transfer arrived at the company IBAN in an unexpected currency.\n\n"
                f"Currency: {received_currency.upper()}\n"
                f"Amount: {received_amount_cents / 100:.2f}\n"
                f"Reference: {reference or '(none)'}\n"
                f"Transaction ID: {transaction_id}\n\n"
                f"SEPA transfers should be EUR only. Manual review required."
            ),
        )
        return {"status": "non_eur_currency_flagged"}

    # Match by reference — try Redis cache first, fall back to Directus
    pending_order = None
    for candidate_reference in bank_transfer_reference_lookup_variants(reference):
        pending_order = await cache_service.get_bank_transfer_by_reference(candidate_reference)
        if pending_order:
            break

    if not pending_order:
        # Cache miss — query Directus
        for candidate_reference in bank_transfer_reference_lookup_variants(reference):
            try:
                results = await directus_service.get_items(
                    "pending_bank_transfers",
                    params={
                        "filter[reference][_eq]": candidate_reference,
                        "filter[status][_eq]": "pending",
                        "limit": 1,
                    }
                )
                if results:
                    pending_order = results[0]
                    logger.info(f"Found pending bank transfer in Directus for reference '{candidate_reference}'")
                    break
            except Exception as db_err:
                logger.error(f"Error querying Directus for bank transfer reference '{candidate_reference}': {db_err}")

    completed_order = None
    if pending_order and pending_order.get("status") == "completed":
        completed_order = pending_order
        pending_order = None

    if not pending_order and not completed_order:
        for candidate_reference in bank_transfer_reference_lookup_variants(reference):
            try:
                results = await directus_service.get_items(
                    "pending_bank_transfers",
                    params={
                        "filter[reference][_eq]": candidate_reference,
                        "filter[status][_eq]": "completed",
                        "limit": 1,
                    }
                )
                if results:
                    completed_order = results[0]
                    logger.info(
                        "Found completed bank transfer in Directus for reused reference '%s'",
                        candidate_reference,
                    )
                    break
            except Exception as db_err:
                logger.error(
                    "Error querying Directus for completed bank transfer reference '%s': %s",
                    candidate_reference,
                    db_err,
                )

    if completed_order and completed_order.get("order_type", "credit_purchase") in {
        "credit_purchase",
        "team_credit_purchase",
        "gift_card_purchase",
    }:
        order_id = completed_order.get("order_id", "")
        reference = completed_order.get("reference") or reference
        expected_amount_cents = int(completed_order.get("amount_expected_cents") or 0)
        user_id = completed_order.get("user_id", "")
        credits_amount = int(completed_order.get("credits_amount") or 0)
        received_summary = _bank_transfer_received_summary(
            completed_order,
            transaction_id=transaction_id,
            amount_cents=received_amount_cents,
            currency=received_currency,
            created_at=transfer.get("created_at"),
            expected_amount_cents=expected_amount_cents,
            source="duplicate_completed_reference",
        )
        if received_summary["duplicate"]:
            if completed_order.get("order_type") == "team_credit_purchase" and order_id:
                try:
                    team_context = await BillingProfileService(directus_service, encryption_service).get_order_context(order_id)
                except Exception as profile_err:
                    raise HTTPException(status_code=503, detail="Team bank transfer invoice context unavailable") from profile_err
                team_id = completed_order.get("team_id")
                if not team_id or team_context.get("owner_kind") != "team" or team_context.get("owner_hash") != hashlib.sha256(str(team_id).encode()).hexdigest():
                    raise HTTPException(status_code=503, detail="Team bank transfer invoice context unavailable")
                try:
                    await _dispatch_purchase_invoice_from_context(
                        order_id=order_id, context=team_context, credits=credits_amount,
                        provider="bank_transfer", directus_service=directus_service,
                        encryption_service=encryption_service, secrets_manager=secrets_manager,
                    )
                except Exception as invoice_err:
                    raise HTTPException(status_code=503, detail="Team bank transfer invoice dispatch unavailable") from invoice_err
            logger.info("Duplicate Revolut transaction %s for completed bank transfer %s ignored", transaction_id, order_id)
            return {"status": "duplicate_transaction_ignored"}

        received_total_cents = int(received_summary["received_total_cents"])
        overpaid_amount_cents = int(received_summary["overpaid_amount_cents"])
        await _update_bank_transfer(order_id, {
            "status": "completed",
            "received_amount_cents": received_total_cents,
            "remaining_amount_cents": int(received_summary["remaining_amount_cents"]),
            "overpaid_amount_cents": overpaid_amount_cents,
            "revolut_transaction_id": transaction_id,
            "revolut_transactions": received_summary["ledger"],
            "admin_note": (
                "Distinct Revolut transfer reused an already-completed bank-transfer reference; "
                "no duplicate credits were granted automatically."
            ),
        })

        email_queued = _queue_bank_transfer_duplicate_reference_email(
            order_id=order_id,
            user_id=user_id,
            email_encryption_key=completed_order.get("email_encryption_key"),
            credits_amount=credits_amount,
            reference=reference,
            expected_amount_cents=expected_amount_cents,
            received_amount_cents=int(received_amount_cents or 0),
            total_received_cents=received_total_cents,
            overpaid_amount_cents=overpaid_amount_cents,
            transaction_id=transaction_id,
        )
        _notify_admin_bank_transfer(
            subject=f"Duplicate completed bank-transfer reference received — {reference}",
            body=(
                "A SEPA bank transfer arrived with an OpenMates reference that already belongs "
                "to a completed credit purchase. No duplicate credits, team credits, gift cards, "
                "or purchase confirmation were created automatically.\n\n"
                f"Order ID: {order_id}\n"
                f"Reference: {reference}\n"
                f"Duplicate transfer amount: €{_format_eur_cents(int(received_amount_cents or 0))}\n"
                f"Total recorded under reference: €{_format_eur_cents(received_total_cents)}\n"
                f"Unresolved amount above selected pack: €{_format_eur_cents(overpaid_amount_cents)}\n"
                f"Transaction ID: {transaction_id}\n\n"
                "Action required: wait for the user's reply, then issue a credits gift card or "
                "refund the transfer using the IBAN/account holder details they provide."
            ),
        )
        logger.warning(
            "Bank transfer reused completed reference %s for order %s; duplicate amount=%s transaction_id=%s",
            reference,
            order_id,
            received_amount_cents,
            transaction_id,
        )
        return {
            "status": "duplicate_completed_reference_emailed"
            if email_queued else "duplicate_completed_reference_flagged"
        }

    if not pending_order:
        logger.warning(
            f"Revolut Business transfer with reference '{reference}' does not match any pending order. "
            f"Amount: {received_amount_cents} cents, transaction_id: {transaction_id}. "
            f"Flagging for admin review."
        )
        _notify_admin_bank_transfer(
            subject="Unmatched bank transfer received",
            body=(
                f"A SEPA bank transfer arrived but could not be matched to any pending order.\n\n"
                f"Reference: {reference or '(none provided)'}\n"
                f"Amount: €{received_amount_cents / 100:.2f}\n"
                f"Transaction ID: {transaction_id}\n\n"
                f"Action required: Identify the sender and either:\n"
                f"- Grant credits manually via a gift card\n"
                f"- Refund the transfer if the sender can be identified\n"
                f"- Contact the sender for the missing reference"
            ),
        )
        return {"status": "unmatched_transfer_flagged"}

    order_id = pending_order.get("order_id", "")
    reference = pending_order.get("reference") or reference
    order_status = pending_order.get("status", "")
    expected_amount_cents = pending_order.get("amount_expected_cents", 0)
    user_id = pending_order.get("user_id", "")
    credits_amount = pending_order.get("credits_amount", 0)
    order_type = pending_order.get("order_type", "credit_purchase")

    # Idempotency: skip if already completed
    if order_status == "completed":
        logger.info(f"Bank transfer order {order_id} already completed. Skipping duplicate webhook.")
        return {"status": "already_completed"}

    if order_type == "support_contribution" and not RevolutBusinessService.is_amount_within_tolerance(
        int(expected_amount_cents or 0), int(received_amount_cents or 0)
    ):
        logger.warning(
            "Support bank transfer amount mismatch for order %s: expected=%s received=%s. Flagging for admin review.",
            order_id,
            expected_amount_cents,
            received_amount_cents,
        )
        try:
            await _update_bank_transfer(order_id, {
                "status": "admin_review",
                "received_amount_cents": received_amount_cents,
                "revolut_transaction_id": transaction_id,
                "admin_note": f"Support contribution amount mismatch: expected {expected_amount_cents}, received {received_amount_cents}",
            })
            await cache_service.update_bank_transfer_status(
                order_id=order_id,
                reference=reference,
                status="admin_review",
                extra_fields={"received_amount_cents": received_amount_cents},
            )
        except Exception as update_err:
            logger.error("Error updating support bank transfer %s to admin_review: %s", order_id, update_err)
        _notify_admin_bank_transfer(
            subject=f"Support bank transfer amount mismatch — order {order_id}",
            body=(
                f"A support-contribution bank transfer arrived with an amount outside tolerance.\n\n"
                f"Order ID: {order_id}\n"
                f"Expected: €{_format_eur_cents(int(expected_amount_cents or 0))}\n"
                f"Received: €{_format_eur_cents(int(received_amount_cents or 0))}\n"
                f"Transaction ID: {transaction_id}\n"
                f"Reference: {reference}"
            ),
        )
        return {"status": "support_amount_mismatch_flagged"}

    received_summary = _bank_transfer_received_summary(
        pending_order,
        transaction_id=transaction_id,
        amount_cents=received_amount_cents,
        currency=received_currency,
        created_at=transfer.get("created_at"),
        expected_amount_cents=int(expected_amount_cents or 0),
    )
    if received_summary["duplicate"]:
        logger.info("Duplicate Revolut transaction %s for bank transfer %s ignored", transaction_id, order_id)
        return {"status": "duplicate_transaction_ignored"}

    received_total_cents = int(received_summary["received_total_cents"])
    remaining_amount_cents = int(received_summary["remaining_amount_cents"])
    overpaid_amount_cents = int(received_summary["overpaid_amount_cents"])
    settlement_fields = {
        "received_amount_cents": received_total_cents,
        "remaining_amount_cents": remaining_amount_cents,
        "overpaid_amount_cents": overpaid_amount_cents,
        "revolut_transaction_id": transaction_id,
        "revolut_transactions": received_summary["ledger"],
    }

    if received_total_cents < int(expected_amount_cents or 0):
        partial_expires_at = (datetime.now(timezone.utc) + timedelta(days=BANK_TRANSFER_PARTIAL_EXTENSION_DAYS)).isoformat()
        logger.info(
            "Bank transfer %s underpaid: expected=%s received_total=%s remaining=%s. Keeping pending.",
            order_id,
            expected_amount_cents,
            received_total_cents,
            remaining_amount_cents,
        )
        try:
            await _update_bank_transfer(order_id, {
                "status": "pending",
                "expires_at": partial_expires_at,
                "admin_note": "Partial bank-transfer payment received; waiting for remaining amount with the same reference.",
                **settlement_fields,
            })
            await cache_service.update_bank_transfer_status(
                order_id=order_id,
                reference=reference,
                status="pending",
                extra_fields={**settlement_fields, "expires_at": partial_expires_at},
            )
        except Exception as update_err:
            logger.error("Error updating underpaid bank transfer %s: %s", order_id, update_err)
            await _notify_admin_bank_transfer_processing_error(
                cache_service=cache_service,
                order_id=order_id,
                reference=reference,
                order_type=order_type,
                transaction_id=transaction_id,
                error=update_err,
            )
            raise HTTPException(status_code=500, detail="Bank transfer partial payment update failed")

        _queue_bank_transfer_amount_notice(
            notice_type="underpaid",
            order_id=order_id,
            user_id=user_id,
            email_encryption_key=pending_order.get("email_encryption_key"),
            credits_amount=int(credits_amount or 0),
            reference=reference,
            expected_amount_cents=int(expected_amount_cents or 0),
            received_amount_cents=received_total_cents,
            remaining_amount_cents=remaining_amount_cents,
            overpaid_amount_cents=0,
            expires_at=partial_expires_at,
        )
        return {"status": "bank_transfer_underpaid"}

    # ── Support contribution path (no credits) ───────────────────────
    if order_type == "support_contribution":
        completed_at = datetime.now(timezone.utc).isoformat()
        try:
            await _update_bank_transfer(order_id, {
                "status": "completed",
                "completed_at": completed_at,
                **settlement_fields,
            })
            await cache_service.update_bank_transfer_status(
                order_id=order_id,
                reference=reference,
                status="completed",
                extra_fields={
                    "completed_at": completed_at,
                    **settlement_fields,
                },
            )

            # Dispatch support contribution email task
            support_email = pending_order.get("support_email", "")
            if support_email:
                invoice_sender_path = "kv/data/providers/invoice_sender"
                app.send_task(
                    name="app.tasks.email_tasks.support_contribution_email_task.process_guest_support_contribution_receipt_and_send_email",
                    kwargs={
                        "order_id": order_id,
                        "support_email": support_email,
                        "amount": received_total_cents,
                        "currency": "eur",
                        "sender_addressline1": await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="addressline1"),
                        "sender_addressline2": await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="addressline2"),
                        "sender_addressline3": await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="addressline3"),
                        "sender_country": await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="country"),
                        "sender_email": await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="email") or "support@openmates.org",
                        "sender_vat": await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="vat"),
                    },
                    queue="email",
                )

            logger.info(f"Support bank transfer {order_id} completed. Amount: {received_amount_cents} cents.")
            return {"status": "support_contribution_completed"}

        except Exception as e:
            logger.error(f"Error completing support bank transfer {order_id}: {e}", exc_info=True)
            await _notify_admin_bank_transfer_processing_error(
                cache_service=cache_service,
                order_id=order_id,
                reference=reference,
                order_type=order_type,
                transaction_id=transaction_id,
                error=e,
            )
            return {"status": "processing_error"}

    # ── Gift card purchase path (create card only after transfer arrives) ────
    if order_type == "gift_card_purchase":
        user_cache_data = await cache_service.get_user_by_id(user_id)
        if not user_cache_data:
            logger.error(f"User {user_id} not found in cache for gift-card bank transfer {order_id}")
            await _notify_admin_bank_transfer_processing_error(
                cache_service=cache_service,
                order_id=order_id,
                reference=reference,
                order_type=order_type,
                transaction_id=transaction_id,
                error="user_cache_missing",
            )
            raise HTTPException(status_code=500, detail="User data temporarily unavailable")

        vault_key_id = user_cache_data.get("vault_key_id")
        if not vault_key_id:
            logger.error(f"Vault key ID missing from cache for gift-card bank transfer user {user_id}")
            await _notify_admin_bank_transfer_processing_error(
                cache_service=cache_service,
                order_id=order_id,
                reference=reference,
                order_type=order_type,
                transaction_id=transaction_id,
                error="vault_key_id_missing",
            )
            raise HTTPException(status_code=500, detail="User encryption key unavailable")

        user_cache_data["payment_in_progress"] = True
        user_cache_data["payment_in_progress_timestamp"] = int(time.time())
        user_cache_data["pending_order_id"] = order_id
        await cache_service.set_user(user_cache_data, user_id=user_id)

        completed_at = datetime.now(timezone.utc).isoformat()
        gift_card_code = generate_gift_card_code()
        purchaser_user_id_hash = hashlib.sha256(user_id.encode()).hexdigest()

        try:
            purchase_settlement = await begin_purchase_settlement(
                directus_service,
                settlement_key=f"bank_transfer:{order_id}",
                provider="bank_transfer",
                purchase_type="gift_card_purchase",
                credits_sold=int(credits_amount),
            )
            if not purchase_settlement.get("_created"):
                raise RuntimeError("purchase_settlement_reconciliation_required")
            created_gift_card = await directus_service.create_gift_card(
                code=gift_card_code,
                credits_value=credits_amount,
                purchaser_user_id_hash=purchaser_user_id_hash,
            )
            if not created_gift_card:
                logger.error(
                    "Bank-transfer gift-card creation outcome is ambiguous; leaving settlement pending for reconciliation"
                )
                raise Exception("Failed to create gift card in Directus")

            await _update_bank_transfer(order_id, {
                "status": "completed",
                "completed_at": completed_at,
                **settlement_fields,
                "gift_card_code": gift_card_code,
            })
            await cache_service.update_bank_transfer_status(
                order_id=order_id,
                reference=reference,
                status="completed",
                extra_fields={
                    "completed_at": completed_at,
                    **settlement_fields,
                    "gift_card_code": gift_card_code,
                },
            )
            await complete_purchase_settlement(directus_service, purchase_settlement)

            try:
                calculated_amount_cents = get_price_for_credits(credits_amount, "eur")
                if calculated_amount_cents:
                    await tier_service.update_monthly_spending(
                        user_id=user_id,
                        purchase_amount_eur=float(calculated_amount_cents) / 100.0,
                        vault_key_id=vault_key_id,
                    )
                    await tier_service.handle_successful_payment(
                        user_id=user_id,
                        payment_date=datetime.now(timezone.utc),
                    )
            except Exception as tier_err:
                logger.error(f"Error updating tier for gift-card bank transfer {order_id}: {tier_err}")

            try:
                income_cents = get_price_for_credits(credits_amount, "eur")
                if income_cents:
                    await cache_service.increment_stat("income_eur_cents", int(income_cents))
                await cache_service.record_credit_purchase(int(credits_amount))
                await cache_service.update_liability(int(credits_amount))
                await cache_service.increment_stat("gift_cards_created")
                await cache_service.increment_json_stat("purchases_by_provider", "bank_transfer")
            except Exception as stats_err:
                logger.error(f"Error updating stats for gift-card bank transfer {order_id}: {stats_err}")

            payment_completed_payload = {
                "order_id": order_id,
                "credits_purchased": credits_amount,
                "is_gift_card": True,
            }
            gift_card_payload = {
                "order_id": order_id,
                "gift_card_code": gift_card_code,
                "credits_value": credits_amount,
            }
            try:
                await cache_service.publish_event(
                    channel=f"user_updates::{user_id}",
                    event_data={
                        "event_for_client": "payment_completed",
                        "user_id_uuid": user_id,
                        "payload": payment_completed_payload,
                    },
                )
                await manager.broadcast_to_user_specific_event(
                    user_id=user_id,
                    event_name="payment_completed",
                    payload=payment_completed_payload,
                )
                await cache_service.publish_event(
                    channel=f"user_updates::{user_id}",
                    event_data={
                        "event_for_client": "gift_card_created",
                        "user_id_uuid": user_id,
                        "payload": gift_card_payload,
                    },
                )
                await manager.broadcast_to_user_specific_event(
                    user_id=user_id,
                    event_name="gift_card_created",
                    payload=gift_card_payload,
                )
            except Exception as ws_err:
                logger.error(f"Error broadcasting gift-card bank transfer events for {order_id}: {ws_err}")

            invoice_sender_path = "kv/data/providers/invoice_sender"
            app.send_task(
                name="app.tasks.email_tasks.purchase_confirmation_email_task.process_invoice_and_send_email",
                kwargs={
                    "order_id": order_id,
                    "user_id": user_id,
                    "credits_purchased": credits_amount,
                    "sender_addressline1": await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="addressline1"),
                    "sender_addressline2": await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="addressline2"),
                    "sender_addressline3": await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="addressline3"),
                    "sender_country": await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="country"),
                    "sender_email": await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="email") or "support@openmates.org",
                    "sender_vat": await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="vat"),
                    "email_encryption_key": pending_order.get("email_encryption_key"),
                    "is_gift_card": True,
                    "is_auto_topup": False,
                    "provider": "bank_transfer",
                    "gift_card_code": gift_card_code,
                },
                queue="email",
            )

            try:
                ComplianceService.log_financial_transaction(
                    user_id=user_id,
                    transaction_type="gift_card_purchase",
                    amount=credits_amount,
                    currency="eur",
                    status="success",
                    details={
                        "order_id": order_id,
                        "provider": "bank_transfer",
                        "gift_card_code": gift_card_code,
                        "revolut_transaction_id": transaction_id,
                    },
                )
            except Exception as compliance_err:
                logger.error(f"Error logging gift-card bank transfer compliance for {order_id}: {compliance_err}")

            if overpaid_amount_cents > 0:
                _queue_bank_transfer_amount_notice(
                    notice_type="overpaid",
                    order_id=order_id,
                    user_id=user_id,
                    email_encryption_key=pending_order.get("email_encryption_key"),
                    credits_amount=int(credits_amount or 0),
                    reference=reference,
                    expected_amount_cents=int(expected_amount_cents or 0),
                    received_amount_cents=received_total_cents,
                    remaining_amount_cents=0,
                    overpaid_amount_cents=overpaid_amount_cents,
                    expires_at=pending_order.get("expires_at"),
                )

            logger.info(
                f"Gift-card bank transfer {order_id} completed successfully. "
                f"Created gift card for {credits_amount} credits. Revolut txn: {transaction_id}"
            )
            return {"status": "gift_card_bank_transfer_completed"}

        except Exception as e:
            logger.error(f"Error processing gift-card bank transfer {order_id}: {e}", exc_info=True)
            await _notify_admin_bank_transfer_processing_error(
                cache_service=cache_service,
                order_id=order_id,
                reference=reference,
                order_type=order_type,
                transaction_id=transaction_id,
                error=e,
            )
            return {"status": "processing_error"}
        finally:
            final_cache_data = await cache_service.get_user_by_id(user_id) or {}
            final_cache_data["payment_in_progress"] = False
            final_cache_data.pop("payment_in_progress_timestamp", None)
            if final_cache_data.get("pending_order_id") == order_id:
                final_cache_data.pop("pending_order_id", None)
            await cache_service.set_user(final_cache_data, user_id=user_id)

    if order_type == "team_credit_purchase":
        team_id = pending_order.get("team_id")
        if not team_id:
            logger.error(f"Team bank transfer {order_id} is missing team_id")
            await _notify_admin_bank_transfer_processing_error(
                cache_service=cache_service,
                order_id=order_id,
                reference=reference,
                order_type=order_type,
                transaction_id=transaction_id,
                error="team_id_missing",
            )
            return {"status": "processing_error"}

        completed_at = datetime.now(timezone.utc).isoformat()
        team_transfer_settled = False
        try:
            from backend.core.api.app.services.team_billing_service import TeamBillingService

            purchase_settlement = await begin_purchase_settlement(
                directus_service,
                settlement_key=f"bank_transfer:{order_id}",
                provider="bank_transfer",
                purchase_type="team_credit_purchase",
                credits_sold=int(credits_amount),
            )
            if not purchase_settlement.get("_created"):
                raise RuntimeError("purchase_settlement_reconciliation_required")

            await TeamBillingService(directus_service).add_credits(
                team_id=str(team_id),
                actor_user_id=str(user_id),
                event_id=f"bank-transfer:{order_id}",
                credits=int(credits_amount),
                event_type="purchase",
                encrypted_metadata=None,
                _verified_paid_settlement=True,
            )
            await _update_bank_transfer(order_id, {
                "status": "completed",
                "completed_at": completed_at,
                **settlement_fields,
            })
            await cache_service.update_bank_transfer_status(
                order_id=order_id,
                reference=reference,
                status="completed",
                extra_fields={
                    "completed_at": completed_at,
                    **settlement_fields,
                },
            )
            await complete_purchase_settlement(directus_service, purchase_settlement)
            team_transfer_settled = True
            try:
                await cache_service.increment_stat("income_eur_cents", int(expected_amount_cents or 0))
                await cache_service.record_credit_purchase(int(credits_amount))
                await cache_service.update_liability(int(credits_amount))
                await cache_service.increment_json_stat("purchases_by_provider", "team_bank_transfer")
            except Exception as stats_err:
                logger.error(f"Error updating stats for team bank transfer {order_id}: {stats_err}")
            try:
                ComplianceService.log_financial_transaction(
                    user_id=user_id,
                    transaction_type="team_credit_purchase",
                    amount=int(credits_amount),
                    currency="eur",
                    status="success",
                    details={
                        "order_id": order_id,
                        "team_id": team_id,
                        "provider": "team_bank_transfer",
                        "revolut_transaction_id": transaction_id,
                        "received_amount_cents": received_total_cents,
                        "overpaid_amount_cents": overpaid_amount_cents,
                    },
                )
            except Exception as compliance_err:
                logger.error(f"Error logging team bank transfer compliance for {order_id}: {compliance_err}")
            if overpaid_amount_cents > 0:
                _queue_bank_transfer_amount_notice(
                    notice_type="overpaid",
                    order_id=order_id,
                    user_id=user_id,
                    email_encryption_key=pending_order.get("email_encryption_key"),
                    credits_amount=int(credits_amount or 0),
                    reference=reference,
                    expected_amount_cents=int(expected_amount_cents or 0),
                    received_amount_cents=received_total_cents,
                    remaining_amount_cents=0,
                    overpaid_amount_cents=overpaid_amount_cents,
                    expires_at=pending_order.get("expires_at"),
                )
            billing_context = await BillingProfileService(directus_service, encryption_service).get_order_context(order_id)
            if billing_context.get("owner_kind") == "team" and billing_context.get("owner_hash") == hashlib.sha256(str(team_id).encode()).hexdigest():
                try:
                    await _dispatch_purchase_invoice_from_context(
                        order_id=order_id, context=billing_context, credits=int(credits_amount),
                        provider="bank_transfer", directus_service=directus_service,
                        encryption_service=encryption_service, secrets_manager=secrets_manager,
                    )
                except Exception as invoice_err:
                    logger.error("Team bank transfer invoice dispatch failed for %s: %s", order_id, invoice_err, exc_info=True)
                    await _notify_admin_bank_transfer_processing_error(
                        cache_service=cache_service, order_id=order_id, reference=reference,
                        order_type=order_type, transaction_id=transaction_id, error="invoice_dispatch_failed",
                    )
                    raise HTTPException(status_code=503, detail="Team bank transfer invoice dispatch unavailable") from invoice_err
            else:
                logger.error("Team bank transfer %s settled without Team billing context; invoice requires repair", order_id)
                await _notify_admin_bank_transfer_processing_error(
                    cache_service=cache_service, order_id=order_id, reference=reference,
                    order_type=order_type, transaction_id=transaction_id, error="invoice_context_missing",
                )
                raise HTTPException(status_code=503, detail="Team bank transfer invoice context unavailable")
            logger.info(
                f"Team bank transfer {order_id} completed successfully. "
                f"Granted {credits_amount} credits to team {team_id}. Revolut txn: {transaction_id}"
            )
            return {"status": "team_bank_transfer_completed"}
        except HTTPException:
            # The transfer is settled; let the provider replay the webhook so
            # the completed-order path can retry only invoice dispatch.
            raise
        except Exception as e:
            logger.error(f"Error processing team bank transfer {order_id}: {e}", exc_info=True)
            await _notify_admin_bank_transfer_processing_error(
                cache_service=cache_service,
                order_id=order_id,
                reference=reference,
                order_type=order_type,
                transaction_id=transaction_id,
                error=e,
            )
            if team_transfer_settled:
                raise HTTPException(status_code=503, detail="Team bank transfer invoice unavailable") from e
            return {"status": "processing_error"}

    # ── Credit purchase path ─────────────────────────────────────────
    try:
        user_cache_data = await _get_payment_settlement_user_data(
            user_id,
            cache_service=cache_service,
            directus_service=directus_service,
            encryption_service=encryption_service,
        )
    except Exception as profile_error:
        logger.error(f"User {user_id} unavailable for bank transfer {order_id}: {profile_error}")
        await _notify_admin_bank_transfer_processing_error(
            cache_service=cache_service,
            order_id=order_id,
            reference=reference,
            order_type=order_type,
            transaction_id=transaction_id,
            error="user_profile_unavailable",
        )
        # Return 500 so Revolut retries
        raise HTTPException(status_code=500, detail="User data temporarily unavailable")

    vault_key_id = user_cache_data.get("vault_key_id")
    if not vault_key_id:
        logger.error(f"Vault key ID missing from cache for user {user_id}")
        await _notify_admin_bank_transfer_processing_error(
            cache_service=cache_service,
            order_id=order_id,
            reference=reference,
            order_type=order_type,
            transaction_id=transaction_id,
            error="vault_key_id_missing",
        )
        raise HTTPException(status_code=500, detail="User encryption key unavailable")

    current_credits = user_cache_data.get("credits")
    if current_credits is None:
        logger.error(f"Credits field missing from cache for user {user_id}")
        await _notify_admin_bank_transfer_processing_error(
            cache_service=cache_service,
            order_id=order_id,
            reference=reference,
            order_type=order_type,
            transaction_id=transaction_id,
            error="credits_cache_missing",
        )
        raise HTTPException(status_code=500, detail="User credits data unavailable")

    # Set payment in progress flag
    user_cache_data["payment_in_progress"] = True
    user_cache_data["payment_in_progress_timestamp"] = int(time.time())
    user_cache_data["pending_order_id"] = order_id
    await cache_service.set_user(user_cache_data, user_id=user_id)

    directus_update_success = False
    new_total_credits = 0
    completed_at = datetime.now(timezone.utc).isoformat()

    try:
        # Update user credits
        new_total_credits = current_credits + credits_amount
        new_encrypted_credits, _ = await encryption_service.encrypt_with_user_key(
            str(new_total_credits), vault_key_id
        )
        purchase_settlement = await begin_purchase_settlement(
            directus_service,
            settlement_key=f"bank_transfer:{order_id}",
            provider="bank_transfer",
            purchase_type="credit_purchase",
            credits_sold=int(credits_amount),
        )
        if not purchase_settlement.get("_created"):
            raise RuntimeError("purchase_settlement_reconciliation_required")
        update_payload = _paid_signup_completion_update_payload(
            encrypted_credit_balance=new_encrypted_credits
        )
        directus_update_success = await directus_service.update_user(user_id, update_payload)

        if not directus_update_success:
            logger.error(f"Failed to update credits in Directus for bank transfer {order_id}")
            raise Exception("Directus credit update failed")

        referral_reward_result = await ReferralService(
            directus_service,
            cache_service,
            encryption_service,
        ).reward_after_purchase(
            referred_user_id=user_id,
            referred_current_credits=new_total_credits,
            referred_vault_key_id=vault_key_id,
            order_id=order_id,
            purchase_amount_cents=int(expected_amount_cents or 0),
        )
        if referral_reward_result.awarded and referral_reward_result.referred_new_total is not None:
            new_total_credits = referral_reward_result.referred_new_total
            await _send_referral_reward_notifications(
                referral_reward_result=referral_reward_result,
                referred_user_id=user_id,
                directus_service=directus_service,
                encryption_service=encryption_service,
            )

        # Update pending_bank_transfers record
        await _update_bank_transfer(order_id, {
            "status": "completed",
            "completed_at": completed_at,
            **settlement_fields,
        })
        await cache_service.update_bank_transfer_status(
            order_id=order_id,
            reference=reference,
            status="completed",
            extra_fields={"completed_at": completed_at, **settlement_fields},
        )
        await complete_purchase_settlement(directus_service, purchase_settlement)

        # Update tier system (SEPA is tier-unrestricted, but we still track for analytics)
        try:
            calculated_amount_cents = get_price_for_credits(credits_amount, "eur")
            if calculated_amount_cents:
                calculated_amount_decimal = float(calculated_amount_cents) / 100.0
                await tier_service.update_monthly_spending(
                    user_id=user_id,
                    purchase_amount_eur=calculated_amount_decimal,
                    vault_key_id=vault_key_id,
                )
                await tier_service.handle_successful_payment(
                    user_id=user_id,
                    payment_date=datetime.now(timezone.utc),
                )
        except Exception as tier_err:
            logger.error(f"Error updating tier for bank transfer {order_id}: {tier_err}")

        # Update server stats
        try:
            # Note: server_stats_service is not available in this function scope
            # (it's on request.app.state), so we use cache_service stats directly
            income_cents = get_price_for_credits(credits_amount, "eur")
            if income_cents:
                await cache_service.increment_stat("income_eur_cents", int(income_cents))
            await cache_service.record_credit_purchase(int(credits_amount))
            await cache_service.update_liability(int(credits_amount))
            if referral_reward_result.awarded:
                await cache_service.update_liability(
                    int(referral_reward_result.referred_bonus + referral_reward_result.referrer_bonus)
                )
            await cache_service.increment_json_stat("purchases_by_provider", "bank_transfer")
        except Exception as stats_err:
            logger.error(f"Error updating stats for bank transfer {order_id}: {stats_err}")

        # Broadcast WebSocket events
        try:
            await cache_service.publish_event(
                channel=f"user_updates::{user_id}",
                event_data={
                    "event_for_client": "user_credits_updated",
                    "user_id_uuid": user_id,
                    "payload": {"credits": new_total_credits},
                }
            )
            await manager.broadcast_to_user_specific_event(
                user_id=user_id,
                event_name="user_credits_updated",
                payload={"credits": new_total_credits},
            )
            if referral_reward_result.awarded and referral_reward_result.referrer_user_id:
                referrer_payload = {"credits": referral_reward_result.referrer_new_total}
                await cache_service.publish_event(
                    channel=f"user_updates::{referral_reward_result.referrer_user_id}",
                    event_data={
                        "event_for_client": "user_credits_updated",
                        "user_id_uuid": referral_reward_result.referrer_user_id,
                        "payload": referrer_payload,
                    },
                )
                await manager.broadcast_to_user_specific_event(
                    user_id=referral_reward_result.referrer_user_id,
                    event_name="user_credits_updated",
                    payload=referrer_payload,
                )
            # Also broadcast payment_completed for frontend navigation
            payment_completed_payload = {
                "order_id": order_id,
                "credits_purchased": credits_amount,
                "current_credits": new_total_credits,
            }
            if referral_reward_result and referral_reward_result.awarded:
                payment_completed_payload["referral_reward_applied"] = True
                payment_completed_payload["referral_referred_bonus"] = referral_reward_result.referred_bonus
            await cache_service.publish_event(
                channel=f"user_updates::{user_id}",
                event_data={
                    "event_for_client": "payment_completed",
                    "user_id_uuid": user_id,
                    "payload": payment_completed_payload,
                }
            )
            await manager.broadcast_to_user_specific_event(
                user_id=user_id,
                event_name="payment_completed",
                payload=payment_completed_payload,
            )
            _queue_post_purchase_security_setup_reminder(user_id, order_id)
        except Exception as ws_err:
            logger.error(f"Error broadcasting payment events for bank transfer {order_id}: {ws_err}")

        # Dispatch invoice email task
        invoice_sender_path = "kv/data/providers/invoice_sender"
        email_encryption_key = pending_order.get("email_encryption_key")

        task_payload = {
            "order_id": order_id,
            "user_id": user_id,
            "credits_purchased": credits_amount,
            "sender_addressline1": await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="addressline1"),
            "sender_addressline2": await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="addressline2"),
            "sender_addressline3": await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="addressline3"),
            "sender_country": await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="country"),
            "sender_email": await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="email") or "support@openmates.org",
            "sender_vat": await secrets_manager.get_secret(secret_path=invoice_sender_path, secret_key="vat"),
            "email_encryption_key": email_encryption_key,
            "is_gift_card": False,
            "is_auto_topup": False,
            "provider": "bank_transfer",
        }
        app.send_task(
            name="app.tasks.email_tasks.purchase_confirmation_email_task.process_invoice_and_send_email",
            kwargs=task_payload,
            queue="email",
        )

        if overpaid_amount_cents > 0:
            _queue_bank_transfer_amount_notice(
                notice_type="overpaid",
                order_id=order_id,
                user_id=user_id,
                email_encryption_key=email_encryption_key,
                credits_amount=int(credits_amount or 0),
                reference=reference,
                expected_amount_cents=int(expected_amount_cents or 0),
                received_amount_cents=received_total_cents,
                remaining_amount_cents=0,
                overpaid_amount_cents=overpaid_amount_cents,
                expires_at=pending_order.get("expires_at"),
            )

        # Log compliance
        try:
            ComplianceService.log_financial_transaction(
                user_id=user_id,
                transaction_type="credit_purchase",
                amount=credits_amount,
                currency="eur",
                status="success",
                details={
                    "order_id": order_id,
                    "provider": "bank_transfer",
                    "previous_credits": current_credits,
                    "new_credits": new_total_credits,
                    "revolut_transaction_id": transaction_id,
                    "received_amount_cents": received_total_cents,
                    "overpaid_amount_cents": overpaid_amount_cents,
                },
            )
        except Exception as compliance_err:
            logger.error(f"Error logging compliance for bank transfer {order_id}: {compliance_err}")

        logger.info(
            f"Bank transfer {order_id} completed successfully. "
            f"User {user_id}: {current_credits} → {new_total_credits} credits "
            f"(+{credits_amount}). Revolut txn: {transaction_id}"
        )
        return {"status": "bank_transfer_completed"}

    except Exception as e:
        logger.error(f"Error processing bank transfer {order_id}: {e}", exc_info=True)
        await _notify_admin_bank_transfer_processing_error(
            cache_service=cache_service,
            order_id=order_id,
            reference=reference,
            order_type=order_type,
            transaction_id=transaction_id,
            error=e,
        )
        return {"status": "processing_error"}

    finally:
        # Clear payment in progress flag
        final_cache_data = await cache_service.get_user_by_id(user_id) or {}
        final_cache_data["payment_in_progress"] = False
        final_cache_data.pop("payment_in_progress_timestamp", None)
        if final_cache_data.get("pending_order_id") == order_id:
            final_cache_data.pop("pending_order_id", None)
        if directus_update_success:
            final_cache_data["credits"] = new_total_credits
            final_cache_data["last_opened"] = PAID_SIGNUP_COMPLETION_LAST_OPENED
            final_cache_data["signup_completed"] = True
        await cache_service.set_user(final_cache_data, user_id=user_id)
