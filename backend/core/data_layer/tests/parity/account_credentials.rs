//! Parity of the account credentials writer (email change, vault key clear) against Directus:
//! stored rows and revisions match, the password verifies, and out-of-contract fields are refused.

use argon2::{Argon2, PasswordHash, PasswordVerifier};
use hyper::Method;
use serde_json::json;

use crate::account_fixture::{cleanup, new_account, revision_count, revisions};
use crate::support::Parity;

const PREFIX: &str = "credwrite";
const ROUTE: &str = "account-credentials";
const TOKEN: &str = "OPENMATES_DATA_ACCOUNT_CREDENTIALS_TOKEN";

fn runtime_password(label: &str) -> String {
    format!(
        "fixture-{label}-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("the clock is after 1970")
            .as_nanos()
    )
}

async fn verifier(parity: &Parity, account: &str) -> String {
    let rows = parity
        .rows(&format!(
            "SELECT password FROM directus_users WHERE id = '{account}'"
        ))
        .await;
    rows[0]["password"].as_str().expect("verifier").to_owned()
}

fn verifies(stored: &str, password: &str) -> bool {
    PasswordHash::new(stored)
        .map(|hash| {
            Argon2::default()
                .verify_password(password.as_bytes(), &hash)
                .is_ok()
        })
        .unwrap_or(false)
}

async fn columns(parity: &Parity, account: &str) -> Vec<serde_json::Value> {
    parity
        .rows(&format!(
            "SELECT email, hashed_email, encrypted_email_address, encrypted_email_with_master_key
             FROM directus_users WHERE id = '{account}'"
        ))
        .await
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn email_change_matches_directus_and_password_verifies() {
    let parity = Parity::connect().await;
    cleanup(&parity, PREFIX).await;
    let password = runtime_password("new");
    // Email is unique per account, so each fixture account moves to its own hashed email
    // and the rows are compared with those two derived columns checked separately.
    let patch_for = |hashed: &str| {
        json!({
            "email": format!("{}@example.com", &hashed[..64]),
            "password": password,
            "hashed_email": hashed,
            "encrypted_email_address": "fixture:opaque-address",
            "encrypted_email_with_master_key": "fixture:opaque-master",
        })
    };
    let (legacy_hash, rust_hash) = ("ab".repeat(32), "cd".repeat(32));
    let legacy = new_account(&parity, PREFIX, "email-directus").await;
    let rust = new_account(&parity, PREFIX, "email-rust").await;
    let sent = parity
        .directus_admin(
            Method::PATCH,
            &format!("/users/{legacy}"),
            &patch_for(&legacy_hash),
        )
        .await;
    assert_eq!(sent.status, 200, "Directus {}", sent.body);
    let reply = parity
        .rust_method(
            Method::PATCH,
            &format!("/internal/v1/{ROUTE}/{rust}"),
            TOKEN,
            &patch_for(&rust_hash),
        )
        .await;
    assert_eq!(reply.status, 204, "Rust {}", reply.body);
    let without_identity = |mut rows: Vec<serde_json::Value>, hashed: &str| {
        let row = rows[0].as_object_mut().expect("account row");
        assert_eq!(row.remove("hashed_email"), Some(json!(hashed)));
        assert_eq!(
            row.remove("email"),
            Some(json!(format!("{}@example.com", &hashed[..64])))
        );
        rows
    };
    assert_eq!(
        without_identity(columns(&parity, &legacy).await, &legacy_hash),
        without_identity(columns(&parity, &rust).await, &rust_hash)
    );
    // Salts differ, so both verifiers are checked against the password, not compared.
    assert!(verifies(&verifier(&parity, &legacy).await, &password));
    let stored = verifier(&parity, &rust).await;
    assert!(stored.starts_with("$argon2id$"));
    assert!(verifies(&stored, &password));
    // Each account has its own email identity; everything else in the revision,
    // including the masked password, must match.
    let anonymized = |rows: Vec<serde_json::Value>, hashed: &str| {
        let email = format!("{}@example.com", &hashed[..64]);
        serde_json::Value::Array(rows)
            .to_string()
            .replace(&email, "<email>")
            .replace(hashed, "<hashed>")
    };
    assert_eq!(
        anonymized(revisions(&parity, &legacy).await, &legacy_hash),
        anonymized(revisions(&parity, &rust).await, &rust_hash)
    );
    // The changed email no longer matches the cleanup prefix, so remove by the new address.
    cleanup_changed_email(&parity, &legacy_hash).await;
    cleanup_changed_email(&parity, &rust_hash).await;
    cleanup(&parity, PREFIX).await;
}

/// Removes the accounts whose email the test changed, with their audit rows.
async fn cleanup_changed_email(parity: &Parity, hashed: &str) {
    parity
        .exec(&format!(
            "DELETE FROM directus_revisions WHERE activity IN (SELECT id FROM directus_activity
                 WHERE collection = 'directus_users' AND item IN
                   (SELECT id::text FROM directus_users WHERE hashed_email = '{hashed}'));
             DELETE FROM directus_activity WHERE collection = 'directus_users' AND item IN
                   (SELECT id::text FROM directus_users WHERE hashed_email = '{hashed}');
             DELETE FROM directus_users WHERE hashed_email = '{hashed}';"
        ))
        .await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn vault_key_clear_matches_directus() {
    let parity = Parity::connect().await;
    cleanup(&parity, PREFIX).await;
    let patch = json!({"vault_key_id": null});
    let legacy = new_account(&parity, PREFIX, "vault-directus").await;
    let rust = new_account(&parity, PREFIX, "vault-rust").await;
    let sent = parity
        .directus_admin(Method::PATCH, &format!("/users/{legacy}"), &patch)
        .await;
    assert_eq!(sent.status, 200, "Directus {}", sent.body);
    let reply = parity
        .rust_method(
            Method::PATCH,
            &format!("/internal/v1/{ROUTE}/{rust}"),
            TOKEN,
            &patch,
        )
        .await;
    assert_eq!(reply.status, 204, "Rust {}", reply.body);
    assert_eq!(
        revisions(&parity, &legacy).await,
        revisions(&parity, &rust).await
    );
    cleanup(&parity, PREFIX).await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn credentials_route_refuses_out_of_contract_patches() {
    let parity = Parity::connect().await;
    cleanup(&parity, PREFIX).await;
    let account = new_account(&parity, PREFIX, "refused").await;
    let path = format!("/internal/v1/{ROUTE}/{account}");
    let before = revision_count(&parity, &account).await;
    let hashed = "cd".repeat(32);
    for (refused, status) in [
        (json!({"vault_key_id": "fixture-key"}), 403),
        (
            json!({"email": "someone@example.com", "hashed_email": hashed}),
            403,
        ),
        (
            json!({"email": format!("{}@example.com", &hashed[..64])}),
            403,
        ),
        (json!({"hashed_email": hashed, "is_admin": true}), 403),
        (json!({"hashed_email": hashed, "role": null}), 403),
        (json!({"hashed_email": hashed, "unknown_field_x": 1}), 400),
        (json!({}), 400),
    ] {
        let reply = parity
            .rust_method(Method::PATCH, &path, TOKEN, &refused)
            .await;
        assert_eq!(
            reply.status, status,
            "{refused} must be refused: {}",
            reply.body
        );
    }
    assert_eq!(before, revision_count(&parity, &account).await);
    cleanup(&parity, PREFIX).await;
}
