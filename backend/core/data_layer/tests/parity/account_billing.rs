//! Account billing writes: the Rust `account-billing` route and Directus `PATCH /users/<id>`
//! must leave the same stored columns and the same audit revisions for a billing-only patch, a
//! billing plus settings patch and an integral float sent to an integer column. Fields outside
//! the allow-list and unknown accounts are refused by Rust without a trace.

use hyper::Method;
use serde_json::{Value, json};

use crate::support::{Parity, Reply};

const TOKEN: &str = "OPENMATES_DATA_ACCOUNT_BILLING_TOKEN";

/// Creates a synthetic account through Directus and returns its id.
async fn new_account(parity: &Parity, label: &str) -> String {
    let created = parity
        .directus_admin(
            Method::POST,
            "/users",
            // A throwaway fixture account: the sign-in value is generated, never a constant.
            &json!({
                "email": format!("billing-{label}@example.org"),
                "password": format!(
                    "fixture-{label}-{}",
                    std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .expect("the clock is after 1970")
                        .as_nanos()
                ),
            }),
        )
        .await;
    assert_eq!(created.status, 200, "create account: {}", created.body);
    created.body["data"]["id"]
        .as_str()
        .expect("account id")
        .to_owned()
}

/// Removes the synthetic accounts of this module, with their audit rows.
async fn cleanup(parity: &Parity) {
    parity
        .exec(
            "DELETE FROM directus_revisions WHERE activity IN (SELECT id FROM directus_activity
                 WHERE collection = 'directus_users' AND item IN
                   (SELECT id::text FROM directus_users WHERE email LIKE 'billing-%@example.org'));
             DELETE FROM directus_activity WHERE collection = 'directus_users' AND item IN
                   (SELECT id::text FROM directus_users WHERE email LIKE 'billing-%@example.org');
             DELETE FROM directus_users WHERE email LIKE 'billing-%@example.org';",
        )
        .await;
}

/// The stored values of the patched columns of one account.
async fn stored(parity: &Parity, account: &str, patch: &Value) -> Vec<Value> {
    let columns: Vec<&str> = patch
        .as_object()
        .expect("patch object")
        .keys()
        .map(String::as_str)
        .collect();
    parity
        .rows(&format!(
            "SELECT {} FROM directus_users WHERE id = '{account}'",
            columns.join(", ")
        ))
        .await
}

/// Audit user, snapshot and delta of every update of one account.
async fn revisions(parity: &Parity, account: &str) -> Vec<Value> {
    parity
        .rows(&format!(
            // Both sides patch their own fixture account, so the snapshot's id and
            // email differ by construction; every other column must match.
            "SELECT a.\"user\", r.data::jsonb - 'id' - 'email' AS data, r.delta::jsonb AS delta
             FROM directus_activity AS a JOIN directus_revisions AS r ON r.activity = a.id
             WHERE a.collection = 'directus_users' AND a.item = '{account}' AND a.action = 'update'
             ORDER BY a.id"
        ))
        .await
}

/// Patches one account through Directus and another through Rust, then compares both.
async fn assert_same_write(parity: &Parity, case: &str, patch: &Value) {
    let legacy_id = new_account(parity, &format!("{case}-directus")).await;
    let rust_id = new_account(parity, &format!("{case}-rust")).await;
    let legacy = parity
        .directus_admin(Method::PATCH, &format!("/users/{legacy_id}"), patch)
        .await;
    assert_eq!(legacy.status, 200, "{case}: Directus {}", legacy.body);
    let rust = parity
        .rust_method(
            Method::PATCH,
            &format!("/internal/v1/account-billing/{rust_id}"),
            TOKEN,
            patch,
        )
        .await;
    assert_eq!(rust.status, 204, "{case}: Rust {}", rust.body);
    assert_eq!(
        stored(parity, &legacy_id, patch).await,
        stored(parity, &rust_id, patch).await,
        "{case}: stored columns differ"
    );
    let (legacy_revisions, rust_revisions) = (
        revisions(parity, &legacy_id).await,
        revisions(parity, &rust_id).await,
    );
    assert_eq!(legacy_revisions.len(), 1, "{case}: one Directus revision");
    assert_eq!(legacy_revisions, rust_revisions, "{case}: revisions differ");
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn billing_writes_match_directus() {
    let parity = Parity::connect().await;
    cleanup(&parity).await;
    assert_same_write(
        &parity,
        "billing-only",
        &json!({
            "encrypted_credit_balance": "OMI.fixture-balance",
            "subscription_status": "active",
            "subscription_credits": 1000,
            "payment_tier": 2,
            "subscription_billing_day_preference": "first_of_month",
            "auto_topup_low_balance_enabled": true,
        }),
    )
    .await;
    assert_same_write(
        &parity,
        "mixed",
        &json!({
            "encrypted_credit_balance": "OMI.fixture-mixed",
            "last_opened": "/chats/fixture-billing",
            "signup_completed": true,
        }),
    )
    .await;
    assert_same_write(
        &parity,
        "integral-float",
        &json!({"chargeback_count": 3.0, "current_month_start_timestamp": 1767225600.0}),
    )
    .await;
    cleanup(&parity).await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn billing_route_refuses_other_fields_and_unknown_accounts() {
    let parity = Parity::connect().await;
    cleanup(&parity).await;
    let account = new_account(&parity, "refused").await;
    let path = format!("/internal/v1/account-billing/{account}");
    let before = parity
        .rows(&format!(
            "SELECT count(*) AS n FROM directus_revisions WHERE item = '{account}'"
        ))
        .await;
    for field in [
        "password",
        "vault_key_id",
        "status",
        "is_admin",
        "hashed_email",
    ] {
        let reply: Reply = parity
            .rust_method(
                Method::PATCH,
                &path,
                TOKEN,
                &json!({"encrypted_credit_balance": "OMI.refused", field: null}),
            )
            .await;
        assert_eq!(reply.status, 403, "{field} must be refused");
    }
    let unknown = parity
        .rust_method(
            Method::PATCH,
            &path,
            TOKEN,
            &json!({"no_such_account_column": 1}),
        )
        .await;
    assert_eq!(unknown.status, 400);
    let missing = parity
        .rust_method(
            Method::PATCH,
            "/internal/v1/account-billing/5c0b0000-0000-4000-8000-000000000bad",
            TOKEN,
            &json!({"chargeback_count": 1}),
        )
        .await;
    assert_eq!(missing.status, 404);
    let after = parity
        .rows(&format!(
            "SELECT count(*) AS n FROM directus_revisions WHERE item = '{account}'"
        ))
        .await;
    assert_eq!(before, after, "a refused request left a revision behind");
    let balance = parity
        .rows(&format!(
            "SELECT encrypted_credit_balance FROM directus_users WHERE id = '{account}'"
        ))
        .await;
    assert_eq!(balance, vec![json!({"encrypted_credit_balance": null})]);
    cleanup(&parity).await;
}
