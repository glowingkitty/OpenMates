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
    "default_ai_model_complex", "default_ai_model_most_demanding",
    "consent_withdrawal_waiver_timestamp",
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


def resolve(
    client: LoopBoundClient | None, url: str, origin: str | None, payload: Any, *,
    security_client: LoopBoundClient | None = None,
    settings_client: LoopBoundClient | None = None,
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
    if security_client is not None and payload.keys() <= (_PROFILE_FIELDS | _SECURITY_FIELDS):
        return security_client, f"/internal/v1/account-security-metadata/{account.group(1)}"
    # The settings writer accepts profile fields too, so a mixed request stays one
    # atomic write. Credential metadata combined with settings stays on the CMS.
    if settings_client is not None and payload.keys() <= (_PROFILE_FIELDS | _SETTINGS_FIELDS):
        return settings_client, f"/internal/v1/account-settings/{account.group(1)}"
    return None
