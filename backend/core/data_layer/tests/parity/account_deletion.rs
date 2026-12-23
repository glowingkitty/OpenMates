//! Account deletion parity: the Rust writer leaves the same rows behind as Directus
//! `DELETE /users/{id}` and refuses what Directus would still own.

use std::io::Write as _;

use hyper::Method;
use serde_json::{Value, json};

use crate::account_fixture::{cleanup, new_account};
use crate::support::Parity;

const PREFIX: &str = "deletewrite";
const ROUTE: &str = "account-deletion";
const TOKEN: &str = "OPENMATES_DATA_ACCOUNT_DELETION_TOKEN";

/// Gives the account one notification it sent and one session.
async fn seed(parity: &Parity, account: &str, keeper: &str, label: &str) {
    parity
        .exec(&format!(
            "INSERT INTO directus_notifications (recipient, sender, subject)
                 VALUES ('{keeper}', '{account}', 'fixture-{label}');
             INSERT INTO directus_sessions (token, \"user\", expires)
                 VALUES ('fixture-session-{label}-{account}', '{account}', now() + interval '1 hour');"
        ))
        .await;
}

/// What deleting one account must leave behind, with the account id removed.
async fn leftovers(parity: &Parity, account: &str, label: &str) -> Value {
    let account_rows = parity
        .rows(&format!(
            "SELECT count(*) AS n FROM directus_users WHERE id = '{account}'"
        ))
        .await;
    let senders = parity
        .rows(&format!(
            "SELECT sender IS NULL AS sender_cleared FROM directus_notifications WHERE subject = 'fixture-{label}'"
        ))
        .await;
    let sessions = parity
        .rows(&format!(
            "SELECT count(*) AS n FROM directus_sessions WHERE \"user\" = '{account}'"
        ))
        .await;
    let activity = parity
        .rows(&format!(
            "SELECT action, collection, (item = '{account}') AS own_item,
                    EXISTS (SELECT 1 FROM directus_revisions r WHERE r.activity = a.id) AS has_revision
             FROM directus_activity a WHERE collection = 'directus_users' AND item = '{account}'
               AND action = 'delete'"
        ))
        .await;
    json!({"account": account_rows, "senders": senders, "sessions": sessions, "activity": activity})
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn deletion_matches_directus() {
    let parity = Parity::connect().await;
    cleanup(&parity, PREFIX).await;
    let keeper = new_account(&parity, PREFIX, "keeper").await;
    let by_directus = new_account(&parity, PREFIX, "directus").await;
    let by_rust = new_account(&parity, PREFIX, "rust").await;
    seed(&parity, &by_directus, &keeper, "directus").await;
    seed(&parity, &by_rust, &keeper, "rust").await;

    let reply = parity
        .directus_admin(
            Method::DELETE,
            &format!("/users/{by_directus}"),
            &Value::Null,
        )
        .await;
    assert_eq!(reply.status, 204, "Directus delete: {}", reply.body);
    let reply = parity
        .rust_method(
            Method::DELETE,
            &format!("/internal/v1/{ROUTE}/{by_rust}"),
            TOKEN,
            &Value::Null,
        )
        .await;
    assert_eq!(reply.status, 204, "Rust delete: {}", reply.body);

    let expected = leftovers(&parity, &by_directus, "directus").await;
    let actual = leftovers(&parity, &by_rust, "rust").await;
    if expected != actual {
        // Diagnostics for the audit path: libtest captures println!, so write to stderr.
        let probe = parity
            .rows(&format!(
                "SELECT (SELECT to_jsonb(c) - 'item_duplication_fields' FROM directus_collections c
                         WHERE collection = 'directus_users') AS users_collection,
                        (SELECT jsonb_agg(jsonb_build_object('action', action, 'item', item, 'agent', user_agent))
                         FROM directus_activity WHERE item IN ('{by_directus}', '{by_rust}')) AS activity"
            ))
            .await;
        let _ = writeln!(std::io::stderr(), "PROBE deletion audit: {probe:?}");
    }
    assert_eq!(expected, actual);
    assert_eq!(actual["account"][0]["n"], json!(0));
    assert_eq!(actual["senders"][0]["sender_cleared"], json!(true));
    assert_eq!(actual["sessions"][0]["n"], json!(0));
    assert_eq!(actual["activity"].as_array().map(Vec::len), Some(1));

    let again = parity
        .rust_method(
            Method::DELETE,
            &format!("/internal/v1/{ROUTE}/{by_rust}"),
            TOKEN,
            &Value::Null,
        )
        .await;
    assert_eq!(again.status, 404, "second delete: {}", again.body);
    cleanup(&parity, PREFIX).await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn deletion_refuses_roles_and_wrong_tokens() {
    let parity = Parity::connect().await;
    cleanup(&parity, PREFIX).await;
    let account = new_account(&parity, PREFIX, "refused").await;
    let path = format!("/internal/v1/{ROUTE}/{account}");

    let wrong = parity
        .rust_method(
            Method::DELETE,
            &path,
            "OPENMATES_DATA_ACCOUNT_SAFETY_TOKEN",
            &Value::Null,
        )
        .await;
    assert_eq!(wrong.status, 401, "wrong token: {}", wrong.body);

    parity
        .exec(&format!(
            "UPDATE directus_users SET role = (SELECT id FROM directus_roles LIMIT 1) WHERE id = '{account}'"
        ))
        .await;
    let with_role = parity
        .rust_method(Method::DELETE, &path, TOKEN, &Value::Null)
        .await;
    assert_eq!(with_role.status, 403, "role account: {}", with_role.body);
    let kept = parity
        .rows(&format!(
            "SELECT count(*) AS n FROM directus_users WHERE id = '{account}'"
        ))
        .await;
    assert_eq!(kept[0]["n"], json!(1));
    cleanup(&parity, PREFIX).await;
}
