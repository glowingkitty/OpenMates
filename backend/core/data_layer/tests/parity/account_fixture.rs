//! Shared fixture helpers for the account writer parity modules: synthetic accounts,
//! cleanup, stored-column and revision snapshots, and the Directus-versus-Rust write compare.

use hyper::Method;
use serde_json::{Value, json};

use crate::support::Parity;

/// Creates a synthetic account through Directus and returns its id.
pub async fn new_account(parity: &Parity, prefix: &str, label: &str) -> String {
    let created = parity
        .directus_admin(
            Method::POST,
            "/users",
            &json!({
                "email": format!("{prefix}-{label}@example.org"),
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

/// Removes the synthetic accounts of one module, with their audit rows.
pub async fn cleanup(parity: &Parity, prefix: &str) {
    parity
        .exec(&format!(
            "DELETE FROM directus_revisions WHERE activity IN (SELECT id FROM directus_activity
                 WHERE collection = 'directus_users' AND item IN
                   (SELECT id::text FROM directus_users WHERE email LIKE '{prefix}-%@example.org'));
             DELETE FROM directus_activity WHERE collection = 'directus_users' AND item IN
                   (SELECT id::text FROM directus_users WHERE email LIKE '{prefix}-%@example.org');
             DELETE FROM directus_users WHERE email LIKE '{prefix}-%@example.org';"
        ))
        .await;
}

/// The stored values of the patched columns of one account.
pub async fn stored(parity: &Parity, account: &str, patch: &Value) -> Vec<Value> {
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
pub async fn revisions(parity: &Parity, account: &str) -> Vec<Value> {
    parity
        .rows(&format!(
            "SELECT a.\"user\", r.data::jsonb - 'id' - 'email' AS data, r.delta::jsonb AS delta
             FROM directus_activity AS a JOIN directus_revisions AS r ON r.activity = a.id
             WHERE a.collection = 'directus_users' AND a.item = '{account}' AND a.action = 'update'
             ORDER BY a.id"
        ))
        .await
}

/// Number of revision rows of one account.
pub async fn revision_count(parity: &Parity, account: &str) -> Vec<Value> {
    parity
        .rows(&format!(
            "SELECT count(*) AS n FROM directus_revisions WHERE item = '{account}'"
        ))
        .await
}

/// Patches one account through Directus and another through the Rust route, then compares both.
pub async fn assert_same_write(
    parity: &Parity,
    prefix: &str,
    route: &str,
    token: &str,
    case: &str,
    patch: &Value,
) {
    let legacy_id = new_account(parity, prefix, &format!("{case}-directus")).await;
    let rust_id = new_account(parity, prefix, &format!("{case}-rust")).await;
    let legacy = parity
        .directus_admin(Method::PATCH, &format!("/users/{legacy_id}"), patch)
        .await;
    assert_eq!(legacy.status, 200, "{case}: Directus {}", legacy.body);
    let rust = parity
        .rust_method(
            Method::PATCH,
            &format!("/internal/v1/{route}/{rust_id}"),
            token,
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
