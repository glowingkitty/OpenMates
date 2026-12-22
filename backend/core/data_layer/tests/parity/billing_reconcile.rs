//! Billing reservation reconciliation: a due personal reservation with a committed charge
//! settles, one with a pending settlement and a Team one without a deduction are flagged for
//! review, and a reservation not yet due is left alone. Reply and rows must match.

use serde_json::{Value, json};

use crate::support::{Parity, assert_same};

const TOKEN: &str = "OPENMATES_DATA_SUB_CHAT_ORCHESTRATION_TOKEN";
const OWNER: &str = "4545454545454545454545454545454545454545454545454545454545454545";
const TEAM: &str = "4646464646464646464646464646464646464646464646464646464646464646";

/// Stable synthetic uuid for a fixture row.
fn id(kind: u64) -> String {
    format!("5c0b0000-0000-4000-8000-0000000ac{kind:03x}")
}

/// Fresh fixture. Other modules' due reservations are removed first: the batch picks every
/// due row, so a leftover would be settled by the first backend and missing for the second.
fn fixture() -> String {
    let reservation =
        |kind: u64, subject: &str, hash: &str, charge: &str, due: &str, intent: &str| {
            format!(
            "INSERT INTO billing_reservations (id, charge_id, subject_kind, subject_hash, state,
                 quoted_credits, created_at, updated_at, review_after_at, encrypted_intent)
               VALUES ('{}', '{charge}', '{subject}', '{hash}', 'reserved', 5,
                 now() - interval '2 days', now() - interval '2 days', {due}, {intent});",
            id(kind)
        )
        };
    format!(
        "DELETE FROM billing_reservations WHERE state = 'reserved' AND review_requested_at IS NULL
             AND review_after_at <= now() + interval '1 hour';
         DELETE FROM billing_reservations WHERE charge_id LIKE 'parity-reconcile-%';
         DELETE FROM billing_charge_identities WHERE charge_id LIKE 'parity-reconcile-%';
         DELETE FROM billing_settlement_outbox WHERE charge_id LIKE 'parity-reconcile-%';
         DELETE FROM team_credit_events WHERE event_id LIKE 'parity-reconcile-%';
         {}
         {}
         {}
         {}
         INSERT INTO billing_charge_identities (id, charge_id, hashed_user_id, charged_credits,
             requested_credits, created_at, committed_at)
           VALUES ('{}', 'parity-reconcile-settled', '{OWNER}', 4, 5, now(), now());
         INSERT INTO billing_settlement_outbox (id, charge_id, hashed_user_id, user_id, state,
             attempts, created_at, updated_at)
           VALUES ('{}', 'parity-reconcile-pending', '{OWNER}', NULL, 'retry_scheduled', 1, now(), now());",
        reservation(1, "personal", OWNER, "parity-reconcile-settled", "now() - interval '1 day'", "NULL"),
        reservation(2, "personal", OWNER, "parity-reconcile-pending", "now() - interval '20 hours'", "NULL"),
        reservation(3, "team", TEAM, "parity-reconcile-team", "now() - interval '10 hours'", "'OMI.intent'"),
        reservation(4, "personal", OWNER, "parity-reconcile-later", "now() + interval '1 day'", "NULL"),
        id(11),
        id(12),
    )
}

const ROWS: &str = "SELECT id, state, actual_credits, review_requested_at IS NOT NULL AS flagged,
    settled_at IS NOT NULL AS settled, (updated_at = coalesce(settled_at, review_requested_at)) AS stamped
    FROM billing_reservations WHERE charge_id LIKE 'parity-reconcile-%' ORDER BY id";

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn reconcile_settles_and_flags_like_the_extension() {
    let parity = Parity::connect().await;
    let data = json!({"protocol_version": 1});
    parity.exec(&fixture()).await;
    let legacy = parity
        .directus(
            "/sub-chat-orchestration-transaction",
            &json!({"operation": "reconcile_billing_reservations", "data": data}),
        )
        .await;
    let legacy_rows = parity.rows(ROWS).await;
    parity.exec(&fixture()).await;
    let rust = parity
        .rust(
            "/internal/v1/sub-chat-orchestration",
            TOKEN,
            &json!({"operation": "reconcile_billing_reservations", "data": data}),
        )
        .await;
    assert_same("reconcile_billing_reservations", &legacy, &rust, 200);
    let rust_rows = parity.rows(ROWS).await;
    assert_eq!(legacy_rows, rust_rows, "reconciled rows differ");
    // The fixture itself proves the cases: one settled, two flagged, one untouched.
    let states: Vec<Value> = rust_rows
        .iter()
        .map(|row| json!([row["state"], row["flagged"]]))
        .collect();
    assert_eq!(
        states,
        vec![
            json!(["settled", false]),
            json!(["reserved", true]),
            json!(["reserved", true]),
            json!(["reserved", false]),
        ]
    );
    assert_eq!(rust.body["data"]["examined"], json!(3));
    parity
        .exec(
            "DELETE FROM billing_reservations WHERE charge_id LIKE 'parity-reconcile-%';
             DELETE FROM billing_charge_identities WHERE charge_id LIKE 'parity-reconcile-%';
             DELETE FROM billing_settlement_outbox WHERE charge_id LIKE 'parity-reconcile-%';",
        )
        .await;
}
