//! Team storage billing: Rust matches the pinned orchestration extension for freeze, debt
//! listing, notice holds and refusals, running each sequence once per backend.

use serde_json::{Value, json};

use crate::support::{Parity, Reply, assert_same};

const TEAM: &str = "5c3e0000000000000000000000000000000000000000000000000000000b0071";
const TOKEN: &str = "OPENMATES_DATA_STORAGE_BILLING_TOKEN";
const EPISODE: &str = "7a1c0000-0000-4000-8000-0000005b0071";
const START: u64 = 1_700_000_000;
const GIB: u64 = 1_073_741_824;

fn team(extra: Value) -> Value {
    let mut body = json!({"protocol_version": 1, "hashed_team_id": TEAM});
    for (key, value) in extra.as_object().into_iter().flatten() {
        body[key] = value.clone();
    }
    body
}

fn freeze(bytes: u64, credits: u64) -> Value {
    team(json!({
        "period_start_at": START, "measured_bytes": bytes, "credits_due": credits,
        "charge_id": format!("team-storage:{TEAM}:{START}"), "free_bytes": GIB,
        "credits_per_gib": 3, "policy_version": "team-storage-1gb-3credits-week-v1",
        "source_version": "logical-s3-v1", "category_bytes": {"chat_pages": bytes}
    }))
}

async fn reset(parity: &Parity, present: bool) {
    parity
        .exec(&format!(
            "DELETE FROM team_storage_billing_periods WHERE hashed_team_id = '{TEAM}';
             DELETE FROM team_storage_billing_owner_state WHERE id = '{TEAM}';
             DELETE FROM teams WHERE hashed_team_id = '{TEAM}';"
        ))
        .await;
    if present {
        parity
            .exec(&format!(
                "INSERT INTO teams (id, team_id, hashed_team_id, status)
                 VALUES (gen_random_uuid(), 'parity-team-71', '{TEAM}', 'active');"
            ))
            .await;
    }
}

/// Keep only fields that are stable across both backends (clocks vary).
fn stable(reply: &Reply) -> Reply {
    let mut body = reply.body.clone();
    let keep = [
        "id",
        "hashed_team_id",
        "period_start_at",
        "credits_due",
        "charge_id",
        "state",
    ];
    let pick = |period: &Value| {
        json!(
            keep.iter()
                .map(|key| (*key, period[*key].clone()))
                .collect::<std::collections::BTreeMap<_, _>>()
        )
    };
    if let Some(period) = body.pointer_mut("/data/period") {
        *period = pick(period);
    }
    if let Some(periods) = body.pointer_mut("/data/periods") {
        let rows: Vec<Value> = periods.as_array().into_iter().flatten().map(pick).collect();
        *periods = Value::Array(rows);
    }
    // Named deviation: on the call that creates the owner row the extension omits
    // `deadline_at` (an undefined JS field); later calls and Rust return null. No
    // caller reads it, so a null deadline counts as absent here and nowhere else.
    if let Some(data) = body.get_mut("data").and_then(Value::as_object_mut) {
        if data.get("deadline_at") == Some(&Value::Null) {
            data.remove("deadline_at");
        }
    }
    Reply {
        status: reply.status,
        body,
    }
}

async fn run(
    parity: &Parity,
    rust: bool,
    team_exists: bool,
    steps: &[(&str, Value)],
) -> Vec<Reply> {
    reset(parity, team_exists).await;
    let mut replies = Vec::new();
    for (operation, data) in steps {
        let request = json!({"operation": operation, "data": data});
        let reply = if rust {
            parity
                .rust("/internal/v1/storage-billing", TOKEN, &request)
                .await
        } else {
            parity
                .directus("/sub-chat-orchestration-transaction", &request)
                .await
        };
        replies.push(stable(&reply));
    }
    reset(parity, false).await;
    replies
}

async fn compare(parity: &Parity, team_exists: bool, steps: &[(&str, Value)], statuses: &[u16]) {
    let legacy = run(parity, false, team_exists, steps).await;
    let rust = run(parity, true, team_exists, steps).await;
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
async fn team_freeze_and_debt_follow_the_extension() {
    let parity = Parity::connect().await;
    compare(
        &parity,
        true,
        &[
            ("list_team_storage_debt", team(json!({}))),
            ("freeze_team_storage_period", freeze(2 * GIB, 3)),
            ("freeze_team_storage_period", freeze(2 * GIB, 3)),
            ("list_team_storage_debt", team(json!({}))),
            (
                "inspect_team_storage_expiry",
                team(json!({"now_at": START})),
            ),
            ("list_team_storage_warning_units", team(json!({}))),
            (
                "set_team_storage_notice_hold",
                team(json!({"episode_id": EPISODE, "reason": null})),
            ),
            (
                "commit_team_storage_charge",
                team(json!({"period_id": "missing", "expected_version": 1, "occurred_at": START})),
            ),
        ],
        &[200, 200, 200, 200, 200, 200, 200, 404],
    )
    .await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn team_refusals_keep_the_extension_status_and_code() {
    let parity = Parity::connect().await;
    let mut outdated = team(json!({}));
    outdated["protocol_version"] = json!(2);
    let mut extra = team(json!({}));
    extra["unexpected"] = json!(1);
    let mut bad_policy = freeze(2 * GIB, 3);
    bad_policy["policy_version"] = json!("other");
    let mut bad_charge = freeze(2 * GIB, 3);
    bad_charge["charge_id"] = json!("team-storage:other:1");
    let steps = [
        ("list_team_storage_debt", outdated),
        ("list_team_storage_debt", extra),
        ("freeze_team_storage_period", freeze(2 * GIB, 4)),
        ("freeze_team_storage_period", freeze(GIB, 3)),
        ("freeze_team_storage_period", bad_policy),
        ("freeze_team_storage_period", bad_charge),
        ("claim_team_storage_warning", team(json!({"now_at": START}))),
        ("list_team_storage_recipients", team(json!({}))),
        (
            "acknowledge_team_storage_warning",
            team(
                json!({"episode_id": EPISODE, "warning_stage": 5, "recipient_hashes": [], "now_at": START}),
            ),
        ),
        (
            "set_team_storage_notice_hold",
            team(json!({"episode_id": EPISODE, "reason": "other"})),
        ),
    ];
    compare(
        &parity,
        true,
        &steps,
        &[426, 400, 409, 400, 409, 409, 409, 409, 400, 400],
    )
    .await;
    compare(
        &parity,
        false,
        &[("list_team_storage_debt", team(json!({})))],
        &[409],
    )
    .await;
}
