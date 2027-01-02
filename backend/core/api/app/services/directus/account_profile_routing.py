"""Route ordinary profile mutations to the independently authorized Rust writer."""

import re
from typing import Any

from backend.core.api.app.services.data_layer_client import LoopBoundClient, create_client

_PROFILE_FIELDS = frozenset({
    "language", "darkmode", "timezone", "last_online_timestamp", "encrypted_username",
    "hashed_username", "encrypted_profileimage_url", "profile_image_s3_key",
    "encrypted_profile_image_aes_key", "profile_image_aes_nonce",
    "recommendations_enabled", "follow_up_suggestions_enabled",
    "encrypted_hidden_demo_chats", "encrypted_top_recommended_apps",
    "auto_delete_chats_after_days",
})
_SECURITY_FIELDS = frozenset({
    "hashed_email", "user_email_salt", "encrypted_email_address", "encrypted_email_with_master_key",
    "encrypted_notification_email", "encrypted_settings", "lookup_hashes", "credential_lookup_hashes",
    "encrypted_tfa_secret", "encrypted_tfa_app_name", "tfa_backup_codes_hashes", "tfa_last_used",
    "consent_tfa_safely_stored_timestamp", "consent_recovery_key_stored_timestamp", "connected_devices",
})
_SETTINGS_FIELDS = frozenset({
    "last_opened", "signup_completed", "learning_mode_enabled", "learning_mode_failed_attempts",
    "email_notifications_enabled", "email_notification_preferences",
    "email_notification_preference_choices", "backup_reminder_interval_days",
    "e2b_upload_consent_v1", "e2b_upload_consent_v1_at", "e2b_upload_consent_v2",
    "e2b_upload_consent_v2_at", "voice_processing_ack_v3_at", "last_export_at",
    "push_notification_enabled", "push_notification_subscription", "push_notification_preferences",
    "push_notification_banner_shown", "storage_used_bytes", "default_ai_model_simple",
    "default_ai_model_complex", "default_ai_model_most_demanding", "default_ai_model_voice_call",
    "consent_withdrawal_waiver_timestamp", "consent_mates_default_settings",
    "consent_privacy_and_apps_default_settings", "default_app_skill_models", "ui_font",
    "backup_reminder_dismissed_at", "learning_mode_activated_at", "learning_mode_age_group",
    "learning_mode_collaborative_build", "learning_mode_passcode_hash",
    "learning_mode_deactivation_blocked_until", "storage_last_billed_at", "storage_billing_failures",
    "voice_processing_ack_v2_at", "voice_google_processing_ack_v1_at", "debug_logging_opted_in",
    "console_log_forwarding_opted_out",
})
_BILLING_FIELDS = frozenset({
    "encrypted_credit_balance", "encrypted_gifted_credits_for_signup", "gifted_credits_for_signup",
    "stripe_customer_id", "stripe_subscription_id", "subscription_status", "subscription_credits",
    "subscription_currency", "next_billing_date", "encrypted_payment_method_id",
    "auto_topup_low_balance_enabled", "auto_topup_low_balance_threshold",
    "auto_topup_low_balance_amount", "auto_topup_low_balance_currency", "encrypted_email_auto_topup",
    "encrypted_auto_topup_last_triggered", "payment_tier", "encrypted_current_month_spending_eur",
    "current_month_start_timestamp", "chargeback_count", "last_chargeback_date",
    "consecutive_months_without_chargeback", "last_successful_payment_date",
    "encrypted_invoice_counter", "is_test_account", "subscription_billing_day_preference",
})
_SAFETY_FIELDS = frozenset({
    "safety_suspension_state", "safety_suspended_until", "safety_suspension_category",
    "safety_suspension_started_at", "safety_flagged_message_ids", "safety_decision",
    "safety_review_reminded_at", "safety_suspension_closed_at", "status", "last_opened",
})
_CREDENTIAL_FIELDS = frozenset({
    "email", "password", "hashed_email", "encrypted_email_address",
    "encrypted_email_with_master_key", "vault_key_id",
})
_ACCOUNT_PATH = re.compile(
    r"/users/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})",
    re.IGNORECASE,
)


def create_account_profile_client() -> LoopBoundClient | None:
    """Keep the internal profile credential apart from identity and billing workloads."""
    return create_client("OPENMATES_ACCOUNT_PROFILE_WRITE_BACKEND", "OPENMATES_DATA_ACCOUNT_PROFILE_TOKEN")


def create_account_security_client() -> LoopBoundClient | None:
    """Keep the credential metadata writer separate from the profile workload."""
    return create_client("OPENMATES_ACCOUNT_SECURITY_METADATA_BACKEND", "OPENMATES_DATA_ACCOUNT_SECURITY_METADATA_TOKEN")


def create_account_settings_client() -> LoopBoundClient | None:
    """Keep the settings writer credential apart from profile and credential workloads."""
    return create_client("OPENMATES_ACCOUNT_SETTINGS_BACKEND", "OPENMATES_DATA_ACCOUNT_SETTINGS_TOKEN")


def create_account_billing_client() -> LoopBoundClient | None:
    """Keep the billing writer credential apart from profile, settings and credential workloads."""
    return create_client("OPENMATES_ACCOUNT_BILLING_BACKEND", "OPENMATES_DATA_ACCOUNT_BILLING_TOKEN")

def create_account_safety_client() -> LoopBoundClient | None:
    """Keep the safety and suspension writer credential apart from every other account workload."""
    return create_client("OPENMATES_ACCOUNT_SAFETY_BACKEND", "OPENMATES_DATA_ACCOUNT_SAFETY_TOKEN")

def create_account_credentials_client() -> LoopBoundClient | None:
    """Keep the email and password credential writer apart from every other account workload."""
    return create_client("OPENMATES_ACCOUNT_CREDENTIALS_BACKEND", "OPENMATES_DATA_ACCOUNT_CREDENTIALS_TOKEN")

def create_account_deletion_client() -> LoopBoundClient | None:
    """Keep the account deletion writer apart from every other account workload."""
    return create_client("OPENMATES_ACCOUNT_DELETION_BACKEND", "OPENMATES_DATA_ACCOUNT_DELETION_TOKEN")

def resolve(
    client: LoopBoundClient | None, url: str, origin: str | None, payload: Any, *,
    security_client: LoopBoundClient | None = None,
    settings_client: LoopBoundClient | None = None,
    billing_client: LoopBoundClient | None = None,
    safety_client: LoopBoundClient | None = None,
    credentials_client: LoopBoundClient | None = None,
) -> tuple[LoopBoundClient, str] | None:
    """Keep mixed updates together until every field in the request can move."""
    if not origin or not url.startswith(origin):
        return None
    if not isinstance(payload, dict) or not payload:
        return None
    account = _ACCOUNT_PATH.fullmatch(url[len(origin):])
    if account is None:
        return None
    if payload.keys() <= _PROFILE_FIELDS:
        return (client, f"/internal/v1/account-profiles/{account.group(1)}") if client is not None else None
    if settings_client is not None and payload.keys() <= (_PROFILE_FIELDS | _SETTINGS_FIELDS):
        return settings_client, f"/internal/v1/account-settings/{account.group(1)}"
    if security_client is not None and payload.keys() <= (_PROFILE_FIELDS | _SECURITY_FIELDS | _SETTINGS_FIELDS):
        return security_client, f"/internal/v1/account-security-metadata/{account.group(1)}"
    if billing_client is not None and payload.keys() <= (_PROFILE_FIELDS | _SETTINGS_FIELDS | _BILLING_FIELDS):
        return billing_client, f"/internal/v1/account-billing/{account.group(1)}"
    if (
        safety_client is not None and payload.keys() <= _SAFETY_FIELDS
        and ("status" not in payload or payload["status"] == "suspended")
    ):
        return safety_client, f"/internal/v1/account-safety/{account.group(1)}"
    if (
        credentials_client is not None and payload.keys() <= _CREDENTIAL_FIELDS
        and ("vault_key_id" not in payload or payload["vault_key_id"] is None)
    ):
        return credentials_client, f"/internal/v1/account-credentials/{account.group(1)}"
    return None
