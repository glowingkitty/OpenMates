//! Personal storage billing: Rust matches the pinned orchestration extension for freeze,
//! debt listing, warning claims and every refusal, running each sequence once per backend.

use serde_json::{Value, json};

use crate::support::{Parity, Reply, assert_same};

const USER: &str = "7a1c0000-0000-4000-8000-0000005b0001";
const OWNER: &str = "8bf8eed4035fa7e6313e6c81790dff331b08ed17e87e13592c74b6ab0a1ca05c";
const TOKEN: &str = "OPENMATES_DATA_STORAGE_BILLING_TOKEN";
const START: u64 = 1_700_000_000;
const GIB: u64 = 1_073_741_824;

fn owner(extra: Value) -> Value {
    let mut body = json!({"protocol_version": 1, "user_id": USER, "hashed_user_id": OWNER});
    for (key, value) in extra.as_object().into_iter().flatten() {
        body[key] = value.clone();
    }
    body
}

fn freeze(bytes: u64, credits: u64) -> Value {
    owner(json!({
        "period_start_at": START, "measured_bytes": bytes, "credits_due": credits,
        "charge_id": format!("storage:{OWNER}:{START}"), "free_bytes": GIB, "credits_per_gib": 3,
        "policy_version": "personal-storage-1gb-3credits-week-v1",
        "source_version": "logical-s3-v1", "category_bytes": {"chat_pages": bytes}
    }))
}

async fn clean(parity: &Parity) {
    parity
        .exec(&format!(
            "DELETE FROM storage_billing_periods WHERE hashed_user_id = '{OWNER}';
             DELETE FROM storage_billing_owner_state WHERE id = '{OWNER}';"
        ))
        .await;
}

/// Reduce a reply to the fields that are stable across both backends (ids and clocks vary).
fn stable(reply: &Reply) -> Reply {
    let mut body = reply.body.clone();
    if let Some(period) = body.pointer_mut("/data/period") {
        let keep = [
            "id",
            "hashed_user_id",
            "period_start_at",
            "credits_due",
            "charge_id",
            "state",
        ];
        *period = json!(
            keep.iter()
                .map(|key| (*key, period[*key].clone()))
                .collect::<std::collections::BTreeMap<_, _>>()
        );
    }
    if let Some(periods) = body.pointer_mut("/data/periods") {
        let rows: Vec<Value> = periods
            .as_array()
            .into_iter()
            .flatten()
            .map(|period| json!({"id": period["id"], "credits_due": period["credits_due"], "state": period["state"]}))
            .collect();
        *periods = Value::Array(rows);
    }
    if body
        .pointer("/data/episode_id")
        .is_some_and(Value::is_string)
    {
        body["data"]["episode_id"] = json!("episode");
    }
    Reply {
        status: reply.status,
        body,
    }
}

async fn run(parity: &Parity, rust: bool, steps: &[(&str, Value)]) -> Vec<Reply> {
    clean(parity).await;
    let mut replies = Vec::new();
    for (operation, data) in steps {
        let reply = if rust {
            parity
                .rust(
                    "/internal/v1/storage-billing",
                    TOKEN,
                    &json!({"operation": operation, "data": data}),
                )
                .await
        } else {
            parity
                .directus(
                    "/sub-chat-orchestration-transaction",
                    &json!({"operation": operation, "data": data}),
                )
                .await
        };
        replies.push(stable(&reply));
    }
    clean(parity).await;
    replies
}

async fn compare(parity: &Parity, steps: &[(&str, Value)], statuses: &[u16]) {
    let legacy = run(parity, false, steps).await;
    let rust = run(parity, true, steps).await;
    for (index, (operation, _)) in steps.iter().enumerate() {
        assert_same(
            &format!("{operation}#{index}"),
            &legacy[index],
            &rust[index],
            statuses[index],
        );
    }
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn freeze_debt_and_claim_follow_the_extension() {
    let parity = Parity::connect().await;
    let claim = owner(json!({"now_at": START}));
    compare(
        &parity,
        &[
            ("list_storage_debt", owner(json!({}))),
            ("freeze_storage_period", freeze(2 * GIB, 3)),
            ("freeze_storage_period", freeze(2 * GIB, 3)),
            ("list_storage_debt", owner(json!({}))),
            ("claim_storage_warning", claim.clone()),
            ("claim_storage_warning", claim),
            ("inspect_storage_expiry", owner(json!({"now_at": START}))),
            (
                "mark_storage_period_paid",
                owner(json!({"period_id": "missing"})),
            ),
        ],
        &[200, 200, 200, 200, 200, 200, 200, 404],
    )
    .await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn refusals_keep_the_extension_status_and_code() {
    let parity = Parity::connect().await;
    let mut wrong_owner = owner(json!({}));
    wrong_owner["hashed_user_id"] = json!("0".repeat(64));
    let mut outdated = owner(json!({}));
    outdated["protocol_version"] = json!(2);
    let mut extra = owner(json!({}));
    extra["unexpected"] = json!(1);
    let mut bad_free = freeze(2 * GIB, 6);
    bad_free["free_bytes"] = json!(1);
    let mut bad_charge = freeze(2 * GIB, 6);
    bad_charge["charge_id"] = json!("storage:other:1");
    let steps = [
        ("list_storage_debt", wrong_owner),
        ("list_storage_debt", outdated),
        ("list_storage_debt", extra),
        ("freeze_storage_period", freeze(2 * GIB, 5)),
        ("freeze_storage_period", freeze(GIB, 3)),
        ("freeze_storage_period", bad_free),
        ("freeze_storage_period", bad_charge),
        ("claim_storage_warning", owner(json!({}))),
        (
            "acknowledge_storage_warning",
            owner(
                json!({"episode_id": USER, "warning_stage": 5, "delivery_id": USER, "now_at": START}),
            ),
        ),
        (
            "record_storage_delivery_receipt",
            owner(
                json!({"episode_id": USER, "warning_stage": 1, "delivery_id": USER,
                         "message_id": "m", "state": "bounced", "observed_at": START, "now_at": START}),
            ),
        ),
        (
            "mark_storage_warning_manual_review",
            owner(
                json!({"episode_id": USER, "warning_stage": 1, "delivery_id": USER, "now_at": START}),
            ),
        ),
        (
            "close_storage_billing_for_deleted_account",
            owner(json!({})),
        ),
    ];
    compare(
        &parity,
        &steps,
        &[403, 426, 400, 409, 409, 409, 409, 400, 400, 400, 409, 404],
    )
    .await;
}
