use hyper::Method;
use serde_json::json;

use crate::account_fixture::{assert_same_write, cleanup, new_account, revision_count};
use crate::support::Parity;

const PREFIX: &str = "safetywrite";
const ROUTE: &str = "account-safety";
const TOKEN: &str = "OPENMATES_DATA_ACCOUNT_SAFETY_TOKEN";

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn safety_writes_match_directus() {
    let parity = Parity::connect().await;
    cleanup(&parity, PREFIX).await;
    assert_same_write(
        &parity,
        PREFIX,
        ROUTE,
        TOKEN,
        "suspension",
        &json!({
            "safety_suspension_state": "pending_review",
            "safety_suspended_until": null,
            "safety_suspension_category": "fixture_category",
            "safety_suspension_started_at": "2026-01-01T00:00:00+00:00",
            "safety_suspension_closed_at": null,
            "safety_review_reminded_at": null,
            "safety_decision": {"stage": "vlm", "reason": "fixture", "scores": {"vlm.score": 0.9, "sightengine.count": 1.0}},
            "safety_flagged_message_ids": ["fixture-message-a", "fixture-message-b"],
        }),
    )
    .await;
    assert_same_write(
        &parity,
        PREFIX,
        ROUTE,
        TOKEN,
        "status-suspended",
        &json!({"status": "suspended"}),
    )
    .await;
    assert_same_write(
        &parity,
        PREFIX,
        ROUTE,
        TOKEN,
        "restore",
        &json!({
            "safety_suspension_state": "none",
            "safety_suspended_until": null,
            "safety_suspension_closed_at": "2026-01-02T00:00:00+00:00",
        }),
    )
    .await;
    assert_same_write(
        &parity,
        PREFIX,
        ROUTE,
        TOKEN,
        "purge",
        &json!({
            "safety_suspension_category": null,
            "safety_decision": null,
            "safety_flagged_message_ids": null,
            "last_opened": "/chats/fixture-safety",
        }),
    )
    .await;
    cleanup(&parity, PREFIX).await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn safety_route_refuses_other_fields_and_status_values() {
    let parity = Parity::connect().await;
    cleanup(&parity, PREFIX).await;
    let account = new_account(&parity, PREFIX, "refused").await;
    let path = format!("/internal/v1/{ROUTE}/{account}");
    let before = revision_count(&parity, &account).await;
    for refused in [
        json!({"status": "active"}),
        json!({"status": "draft"}),
        json!({"status": ["suspended"]}),
        json!({"status": null}),
        json!({"safety_suspension_state": "none", "password": null}),
        json!({"safety_suspension_state": "none", "vault_key_id": null}),
        json!({"safety_suspension_state": "none", "is_admin": null}),
        json!({"safety_suspension_state": "none", "hashed_email": null}),
        json!({"safety_suspension_state": "none", "encrypted_credit_balance": null}),
    ] {
        let reply = parity
            .rust_method(Method::PATCH, &path, TOKEN, &refused)
            .await;
        assert_eq!(
            reply.status, 403,
            "{refused} must be refused: {}",
            reply.body
        );
    }
    assert_eq!(before, revision_count(&parity, &account).await);
    let stored = parity
        .rows(&format!(
            "SELECT status, safety_suspension_state FROM directus_users WHERE id = '{account}'"
        ))
        .await;
    assert_eq!(stored[0]["status"], json!("active"));
    cleanup(&parity, PREFIX).await;
}
