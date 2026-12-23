use serde_json::json;

use crate::account_fixture::{assert_same_write, cleanup};
use crate::support::Parity;

const PREFIX: &str = "mixedwrite";

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn security_route_takes_settings_mixes() {
    let parity = Parity::connect().await;
    cleanup(&parity, PREFIX).await;
    let security = (
        "account-security-metadata",
        "OPENMATES_DATA_ACCOUNT_SECURITY_METADATA_TOKEN",
    );
    for (case, patch) in [
        (
            "tfa-secret",
            json!({
                "encrypted_tfa_secret": "OMI.fixture-secret",
                "last_opened": "/chats/fixture-mixed",
                "tfa_last_used": "2026-01-01T00:00:00Z",
            }),
        ),
        (
            "tfa-consent",
            json!({
                "consent_tfa_safely_stored_timestamp": "2026-01-01T00:00:00Z",
                "last_opened": "/chats/fixture-mixed",
            }),
        ),
        (
            "tfa-app-name",
            json!({"encrypted_tfa_app_name": "OMI.fixture-app", "last_opened": "/chats/fixture-mixed"}),
        ),
        (
            "recovery-key",
            json!({
                "consent_recovery_key_stored_timestamp": "2026-01-01T00:00:00Z",
                "credential_lookup_hashes": ["fixture-hash-a"],
                "lookup_hashes": ["fixture-hash-b", "fixture-hash-c"],
                "last_opened": "/chats/fixture-mixed",
            }),
        ),
        (
            "notification-email",
            json!({
                "backup_reminder_interval_days": 14,
                "encrypted_notification_email": "OMI.fixture-email",
            }),
        ),
        (
            "integral-float",
            json!({"encrypted_tfa_app_name": "OMI.fixture-app", "backup_reminder_interval_days": 7.0}),
        ),
    ] {
        assert_same_write(&parity, PREFIX, security.0, security.1, case, &patch).await;
    }
    cleanup(&parity, PREFIX).await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn settings_route_takes_consent_and_default_models() {
    let parity = Parity::connect().await;
    cleanup(&parity, PREFIX).await;
    assert_same_write(
        &parity,
        PREFIX,
        "account-settings",
        "OPENMATES_DATA_ACCOUNT_SETTINGS_TOKEN",
        "consent-models",
        &json!({
            "consent_mates_default_settings": "2026-01-01T00:00:00Z",
            "consent_privacy_and_apps_default_settings": "2026-01-02T00:00:00Z",
            "default_app_skill_models": {"web.search": "provider/model-a", "images.generate": "provider/model-b"},
            "ui_font": "fixture-font",
        }),
    )
    .await;
    cleanup(&parity, PREFIX).await;
}
