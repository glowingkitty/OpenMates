//! Storage billing happy paths: personal paid/close/warning cycle and Team commit/warning
//! cycle. Each flow runs once per backend on synthetic rows; replies and the resulting
//! rows (without clocks) must be equal. Complements the refusal cases of the sibling modules.

use serde_json::{Value, json};

use crate::support::{Parity, Reply, assert_same, normalize};

const TOKEN: &str = "OPENMATES_DATA_STORAGE_BILLING_TOKEN";
const EXTENSION: &str = "/sub-chat-orchestration-transaction";
const ROUTE: &str = "/internal/v1/storage-billing";
const START: u64 = 1_700_000_000;
const GIB: u64 = 1_073_741_824;
const WEEK: u64 = 604_800;

const USER: &str = "7a1c0000-0000-4000-8000-0000005b0001";
const OWNER: &str = "8bf8eed4035fa7e6313e6c81790dff331b08ed17e87e13592c74b6ab0a1ca05c";
const DELIVERY_ONE: &str = "7a1c0000-0000-4000-8000-0000005b0091";
const DELIVERY_TWO: &str = "7a1c0000-0000-4000-8000-0000005b0092";

const TEAM: &str = "5c3e0000000000000000000000000000000000000000000000000000000b0082";
const TEAM_USER: &str = "7a1c0000-0000-4000-8000-0000005b0082";
const TEAM_DELIVERY_ONE: &str = "7a1c0000-0000-4000-8000-0000005b0093";
const TEAM_DELIVERY_TWO: &str = "7a1c0000-0000-4000-8000-0000005b0094";

/// Replies (clock fields removed, generated ids normalized) and the rows a flow produced.
struct Outcome {
    replies: Vec<(String, Reply)>,
    rows: Vec<Vec<Value>>,
}

struct Runner<'a> {
    parity: &'a Parity,
    rust: bool,
    episode: Option<String>,
    replies: Vec<(String, Reply)>,
}

/// Removes fields holding the server clock, which differ between the two runs.
fn scrub(value: &mut Value) {
    match value {
        Value::Object(map) => {
            for key in ["created_at", "paid_at", "updated_at"] {
                map.remove(key);
            }
            map.values_mut().for_each(scrub);
        }
        Value::Array(items) => items.iter_mut().for_each(scrub),
        _ => {}
    }
}

/// Named deviation, freeze replies only: for a newly frozen period the extension answers
/// with its own JS object (byte counts as numbers, `category_bytes` as `JSON.stringify`
/// text), Rust with the stored row (varchar byte counts, json object). Both storage
/// tasks discard the freeze reply and read the debt list, which matches exactly, and the
/// stored rows are compared unchanged; so these three fields are compared by value.
fn freeze_period_by_value(operation: &str, body: &mut Value) {
    if !operation.starts_with("freeze_") {
        return;
    }
    let Some(period) = body
        .pointer_mut("/data/period")
        .and_then(Value::as_object_mut)
    else {
        return;
    };
    if let Some(Value::String(text)) = period.get("category_bytes") {
        let parsed: Value = serde_json::from_str(text).expect("category_bytes is JSON text");
        period.insert("category_bytes".to_owned(), parsed);
    }
    for key in ["measured_bytes", "free_bytes"] {
        if let Some(Value::String(text)) = period.get(key) {
            let number: u64 = text.parse().expect("byte count is an integer");
            period.insert(key.to_owned(), json!(number));
        }
    }
}

impl<'a> Runner<'a> {
    fn new(parity: &'a Parity, rust: bool) -> Self {
        Self {
            parity,
            rust,
            episode: None,
            replies: Vec::new(),
        }
    }

    /// Sends one operation to this side's backend and records the scrubbed reply.
    async fn call(&mut self, operation: &str, data: Value) -> Value {
        let request = json!({"operation": operation, "data": data});
        let reply = if self.rust {
            self.parity.rust(ROUTE, TOKEN, &request).await
        } else {
            self.parity.directus(EXTENSION, &request).await
        };
        if let Some(episode) = reply
            .body
            .pointer("/data/episode_id")
            .and_then(Value::as_str)
        {
            self.episode = Some(episode.to_owned());
        }
        let mut body = match &self.episode {
            Some(episode) => normalize(&reply.body, &[(episode.as_str(), "episode")]),
            None => reply.body.clone(),
        };
        scrub(&mut body);
        freeze_period_by_value(operation, &mut body);
        self.replies.push((
            operation.to_owned(),
            Reply {
                status: reply.status,
                body,
            },
        ));
        reply.body
    }

    fn episode(&self) -> String {
        self.episode.clone().expect("a claim returned an episode")
    }
}

async fn compare(parity: &Parity, flow: impl AsyncFn(&Parity, bool) -> Outcome) {
    let legacy = flow(parity, false).await;
    let rust = flow(parity, true).await;
    assert_eq!(legacy.replies.len(), rust.replies.len());
    for (index, ((operation, left), (_, right))) in
        legacy.replies.iter().zip(&rust.replies).enumerate()
    {
        assert_same(&format!("{operation}#{index}"), left, right, 200);
    }
    assert_eq!(legacy.rows, rust.rows, "resulting rows differ");
}

fn owner(extra: Value) -> Value {
    let mut body = json!({"protocol_version": 1, "user_id": USER, "hashed_user_id": OWNER});
    for (key, value) in extra.as_object().into_iter().flatten() {
        body[key] = value.clone();
    }
    body
}

fn freeze(start: u64) -> Value {
    owner(json!({
        "period_start_at": start, "measured_bytes": 2 * GIB, "credits_due": 3,
        "charge_id": format!("storage:{OWNER}:{start}"), "free_bytes": GIB, "credits_per_gib": 3,
        "policy_version": "personal-storage-1gb-3credits-week-v1",
        "source_version": "logical-s3-v1", "category_bytes": {"chat_pages": 2 * GIB}
    }))
}

async fn clean_personal(parity: &Parity) {
    parity
        .exec(&format!(
            "DELETE FROM storage_billing_periods WHERE hashed_user_id = '{OWNER}';
             DELETE FROM storage_billing_owner_state WHERE id = '{OWNER}';
             DELETE FROM billing_charge_identities WHERE charge_id LIKE 'storage:{OWNER}:%';
             DELETE FROM email_deliveries WHERE id IN ('{DELIVERY_ONE}', '{DELIVERY_TWO}');
             DELETE FROM directus_users WHERE id = '{USER}';"
        ))
        .await;
}

async fn personal_rows(parity: &Parity) -> Vec<Vec<Value>> {
    vec![
        parity
            .rows(&format!(
                "SELECT warning_count, first_warning_at, last_warning_at, deadline_at,
                        advertised_not_before_at, warning_manual_review_reason,
                        warning_manual_review_at IS NOT NULL AS in_review,
                        closed_at IS NOT NULL AS closed, episode_id IS NOT NULL AS has_episode
                 FROM storage_billing_owner_state WHERE id = '{OWNER}'"
            ))
            .await,
        parity
            .rows(&format!(
                "SELECT id, state, credits_due, paid_at IS NOT NULL AS paid
                 FROM storage_billing_periods WHERE hashed_user_id = '{OWNER}'
                 ORDER BY period_start_at"
            ))
            .await,
        parity
            .rows(&format!(
                "SELECT id, status, provider_delivery_state, error,
                        extract(epoch FROM provider_delivered_at)::bigint AS delivered_at,
                        storage_warning_acknowledged_at IS NOT NULL AS acknowledged
                 FROM email_deliveries WHERE id IN ('{DELIVERY_ONE}', '{DELIVERY_TWO}') ORDER BY id"
            ))
            .await,
    ]
}

async fn insert_personal_delivery(
    parity: &Parity,
    id: &str,
    episode: &str,
    stage: u8,
    status: &str,
) {
    parity
        .exec(&format!(
            "INSERT INTO email_deliveries (id, delivery_key, status, provider_message_id,
                 provider_delivery_state, sent_at, processing_started_at, metadata)
             VALUES ('{id}', 'storage-billing-warning:{episode}:directus_user:{USER}:week-{stage}',
                 '{status}', 'msg-{stage}', 'accepted', to_timestamp({START}), to_timestamp({START}),
                 '{{\"context\":{{\"unit_selection_hash\":\"sel\",\"deadline_date\":\"2023-12-01\"}}}}')"
        ))
        .await;
}

async fn personal_paid_flow(parity: &Parity, rust: bool) -> Outcome {
    clean_personal(parity).await;
    let mut run = Runner::new(parity, rust);
    let frozen = run.call("freeze_storage_period", freeze(START)).await;
    let period = frozen["data"]["period"]["id"]
        .as_str()
        .expect("period id")
        .to_owned();
    parity
        .exec(&format!(
            "INSERT INTO billing_charge_identities (id, charge_id, hashed_user_id, app_id, skill_id,
                 charged_credits, requested_credits, encrypted_balance_before,
                 encrypted_balance_after, usage_id, state, created_at, committed_at)
             VALUES (gen_random_uuid(), 'storage:{OWNER}:{START}', '{OWNER}', 'system', 'storage',
                 3, 3, 'x', 'y', gen_random_uuid(), 'committed', now(), now())"
        ))
        .await;
    let paid = owner(json!({"period_id": period}));
    run.call("mark_storage_period_paid", paid.clone()).await;
    run.call("mark_storage_period_paid", paid).await;
    run.call("list_storage_debt", owner(json!({}))).await;
    let rows = personal_rows(parity).await;
    clean_personal(parity).await;
    Outcome {
        replies: run.replies,
        rows,
    }
}

async fn personal_close_flow(parity: &Parity, rust: bool) -> Outcome {
    clean_personal(parity).await;
    parity
        .exec(&format!(
            "INSERT INTO directus_users (id) VALUES ('{USER}')"
        ))
        .await;
    let mut run = Runner::new(parity, rust);
    run.call("freeze_storage_period", freeze(START)).await;
    let close = owner(json!({}));
    run.call("close_storage_billing_for_deleted_account", close.clone())
        .await;
    run.call("close_storage_billing_for_deleted_account", close)
        .await;
    run.call("list_storage_debt", owner(json!({}))).await;
    let rows = personal_rows(parity).await;
    clean_personal(parity).await;
    Outcome {
        replies: run.replies,
        rows,
    }
}

async fn personal_warning_flow(parity: &Parity, rust: bool) -> Outcome {
    clean_personal(parity).await;
    let mut run = Runner::new(parity, rust);
    run.call("freeze_storage_period", freeze(START)).await;
    run.call("claim_storage_warning", owner(json!({"now_at": START})))
        .await;
    let episode = run.episode();
    // The unit selection is frozen by the Directus-only selection step; the fixture sets it.
    parity
        .exec(&format!(
            "UPDATE storage_billing_owner_state SET selection_hash = 'sel', selection_at = {}
             WHERE id = '{OWNER}'",
            START - 10
        ))
        .await;
    insert_personal_delivery(parity, DELIVERY_ONE, &episode, 1, "sent").await;
    let receipt = owner(json!({
        "episode_id": episode, "warning_stage": 1, "delivery_id": DELIVERY_ONE,
        "message_id": "msg-1", "state": "delivered", "observed_at": START + 5, "now_at": START + 10
    }));
    run.call("record_storage_delivery_receipt", receipt).await;
    let ack = owner(json!({
        "episode_id": episode, "warning_stage": 1, "delivery_id": DELIVERY_ONE, "now_at": START + 20
    }));
    run.call("acknowledge_storage_warning", ack.clone()).await;
    run.call("acknowledge_storage_warning", ack).await;
    run.call(
        "claim_storage_warning",
        owner(json!({"now_at": START + 30})),
    )
    .await;
    // Stage 2 receipt never confirmed: after the retry window the delivery goes to manual review.
    insert_personal_delivery(parity, DELIVERY_TWO, &episode, 2, "failed").await;
    let review = owner(json!({
        "episode_id": episode, "warning_stage": 2, "delivery_id": DELIVERY_TWO, "now_at": START + 700
    }));
    run.call("mark_storage_warning_manual_review", review).await;
    run.call(
        "claim_storage_warning",
        owner(json!({"now_at": START + WEEK + 100})),
    )
    .await;
    run.call(
        "inspect_storage_expiry",
        owner(json!({"now_at": START + WEEK + 100})),
    )
    .await;
    let rows = personal_rows(parity).await;
    clean_personal(parity).await;
    Outcome {
        replies: run.replies,
        rows,
    }
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn personal_mark_paid_matches_the_extension() {
    let parity = Parity::connect().await;
    compare(&parity, personal_paid_flow).await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn personal_close_for_deleted_account_matches_the_extension() {
    let parity = Parity::connect().await;
    compare(&parity, personal_close_flow).await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn personal_warning_cycle_matches_the_extension() {
    let parity = Parity::connect().await;
    compare(&parity, personal_warning_flow).await;
}

fn team(extra: Value) -> Value {
    let mut body = json!({"protocol_version": 1, "hashed_team_id": TEAM});
    for (key, value) in extra.as_object().into_iter().flatten() {
        body[key] = value.clone();
    }
    body
}

fn team_freeze(start: u64) -> Value {
    team(json!({
        "period_start_at": start, "measured_bytes": 2 * GIB, "credits_due": 3,
        "charge_id": format!("team-storage:{TEAM}:{start}"), "free_bytes": GIB,
        "credits_per_gib": 3, "policy_version": "team-storage-1gb-3credits-week-v1",
        "source_version": "logical-s3-v1", "category_bytes": {"chat_pages": 2 * GIB}
    }))
}

async fn clean_team(parity: &Parity) {
    parity
        .exec(&format!(
            "DELETE FROM team_storage_billing_periods WHERE hashed_team_id = '{TEAM}';
             DELETE FROM team_storage_billing_owner_state WHERE id = '{TEAM}';
             DELETE FROM teams WHERE hashed_team_id = '{TEAM}';
             DELETE FROM team_memberships WHERE hashed_team_id = '{TEAM}';
             DELETE FROM team_credit_accounts WHERE hashed_team_id = '{TEAM}';
             DELETE FROM team_credit_events WHERE hashed_team_id = '{TEAM}';
             DELETE FROM team_usage_events WHERE hashed_team_id = '{TEAM}';
             DELETE FROM email_deliveries WHERE id IN ('{TEAM_DELIVERY_ONE}', '{TEAM_DELIVERY_TWO}');
             DELETE FROM directus_users WHERE id = '{TEAM_USER}';"
        ))
        .await;
}

/// Returns the member's user hash after inserting the team, one active owner and a 10-credit account.
async fn seed_team(parity: &Parity) -> String {
    let hash = parity
        .rows(&format!(
            "SELECT encode(digest('{TEAM_USER}', 'sha256'), 'hex') AS h"
        ))
        .await[0]["h"]
        .as_str()
        .expect("user hash")
        .to_owned();
    parity
        .exec(&format!(
            "INSERT INTO teams (id, team_id, hashed_team_id, status)
               VALUES (gen_random_uuid(), 'parity-team-82', '{TEAM}', 'active');
             INSERT INTO directus_users (id) VALUES ('{TEAM_USER}');
             INSERT INTO team_memberships (id, hashed_team_id, hashed_user_id, status, role)
               VALUES (gen_random_uuid(), '{TEAM}', '{hash}', 'active', 'owner');
             INSERT INTO team_credit_accounts (id, hashed_team_id, encrypted_balance, balance_credits,
                 version, updated_at) VALUES ('7a1c0000-0000-4000-8000-0000005b00ac', '{TEAM}', 'x', 10, 1, 0);"
        ))
        .await;
    hash
}

async fn team_rows(parity: &Parity) -> Vec<Vec<Value>> {
    vec![
        parity
            .rows(&format!(
                "SELECT warning_count, first_warning_at, last_warning_at, deadline_at,
                        advertised_not_before_at, warning_manual_review_reason,
                        warning_manual_review_at IS NOT NULL AS in_review,
                        episode_id IS NOT NULL AS has_episode, selection_hash
                 FROM team_storage_billing_owner_state WHERE id = '{TEAM}'"
            ))
            .await,
        parity
            .rows(&format!(
                "SELECT id, state, credits_due, paid_at IS NOT NULL AS paid
                 FROM team_storage_billing_periods WHERE hashed_team_id = '{TEAM}'
                 ORDER BY period_start_at"
            ))
            .await,
        parity
            .rows(&format!(
                "SELECT balance_credits, version, updated_at FROM team_credit_accounts
                 WHERE hashed_team_id = '{TEAM}'"
            ))
            .await,
        parity
            .rows(&format!(
                "SELECT event_id, actor_user_hash, event_type, amount, created_at
                 FROM team_credit_events WHERE hashed_team_id = '{TEAM}' ORDER BY event_id"
            ))
            .await,
        parity
            .rows(&format!(
                "SELECT event_id, actor_user_hash, workspace_type, credit_amount, created_at
                 FROM team_usage_events WHERE hashed_team_id = '{TEAM}' ORDER BY event_id"
            ))
            .await,
        parity
            .rows(&format!(
                "SELECT id, status, provider_delivery_state, error,
                        extract(epoch FROM provider_delivered_at)::bigint AS delivered_at,
                        storage_warning_acknowledged_at IS NOT NULL AS acknowledged
                 FROM email_deliveries
                 WHERE id IN ('{TEAM_DELIVERY_ONE}', '{TEAM_DELIVERY_TWO}') ORDER BY id"
            ))
            .await,
    ]
}

async fn insert_team_delivery(parity: &Parity, id: &str, episode: &str, stage: u8, status: &str) {
    parity
        .exec(&format!(
            "INSERT INTO email_deliveries (id, email_type, campaign_key, stage, recipient_kind,
                 recipient_id, delivery_key, status, provider_message_id, provider_delivery_state,
                 sent_at, processing_started_at, metadata)
             VALUES ('{id}', 'team-storage-billing-warning', '{episode}', 'week-{stage}',
                 'directus_user', '{TEAM_USER}',
                 'team-storage-billing-warning:{episode}:directus_user:{TEAM_USER}:week-{stage}',
                 '{status}', 'msg-{stage}', 'accepted', to_timestamp({START}), to_timestamp({START}),
                 '{{\"context\":{{\"unit_selection_hash\":\"sel\",\"deadline_date\":\"2023-12-01\"}}}}')"
        ))
        .await;
}

async fn team_commit_flow(parity: &Parity, rust: bool) -> Outcome {
    clean_team(parity).await;
    seed_team(parity).await;
    let mut run = Runner::new(parity, rust);
    let frozen = run
        .call("freeze_team_storage_period", team_freeze(START))
        .await;
    let period = frozen["data"]["period"]["id"]
        .as_str()
        .expect("period id")
        .to_owned();
    let commit =
        team(json!({"period_id": period, "expected_version": 1, "occurred_at": START + 1}));
    run.call("commit_team_storage_charge", commit.clone()).await;
    run.call("commit_team_storage_charge", commit).await;
    run.call("list_team_storage_debt", team(json!({}))).await;
    let rows = team_rows(parity).await;
    clean_team(parity).await;
    Outcome {
        replies: run.replies,
        rows,
    }
}

async fn team_warning_flow(parity: &Parity, rust: bool) -> Outcome {
    clean_team(parity).await;
    let user_hash = seed_team(parity).await;
    let mut run = Runner::new(parity, rust);
    run.call("list_team_storage_recipients", team(json!({})))
        .await;
    run.call("freeze_team_storage_period", team_freeze(START))
        .await;
    run.call("claim_team_storage_warning", team(json!({"now_at": START})))
        .await;
    let episode = run.episode();
    parity
        .exec(&format!(
            "UPDATE team_storage_billing_owner_state SET selection_hash = 'sel', selection_at = {}
             WHERE id = '{TEAM}'",
            START - 10
        ))
        .await;
    insert_team_delivery(parity, TEAM_DELIVERY_ONE, &episode, 1, "sent").await;
    let receipt = team(json!({
        "episode_id": episode, "warning_stage": 1, "recipient_hash": user_hash,
        "delivery_id": TEAM_DELIVERY_ONE, "message_id": "msg-1", "state": "delivered",
        "observed_at": START + 5, "now_at": START + 10
    }));
    run.call("record_team_storage_delivery_receipt", receipt)
        .await;
    let ack = team(json!({
        "episode_id": episode, "warning_stage": 1, "recipient_hashes": [user_hash],
        "now_at": START + 20
    }));
    run.call("acknowledge_team_storage_warning", ack.clone())
        .await;
    run.call("acknowledge_team_storage_warning", ack).await;
    run.call(
        "list_team_storage_warning_units",
        team(json!({"episode_id": episode})),
    )
    .await;
    let hold = |reason: Value| team(json!({"episode_id": episode, "reason": reason}));
    run.call(
        "set_team_storage_notice_hold",
        hold(json!("recipient_contact_unavailable")),
    )
    .await;
    run.call("set_team_storage_notice_hold", hold(Value::Null))
        .await;
    insert_team_delivery(parity, TEAM_DELIVERY_TWO, &episode, 2, "failed").await;
    let review = team(json!({
        "episode_id": episode, "warning_stage": 2, "recipient_hash": user_hash,
        "delivery_id": TEAM_DELIVERY_TWO, "now_at": START + 700
    }));
    run.call("mark_team_storage_warning_manual_review", review)
        .await;
    run.call(
        "inspect_team_storage_expiry",
        team(json!({"now_at": START + WEEK + 100})),
    )
    .await;
    let rows = team_rows(parity).await;
    clean_team(parity).await;
    Outcome {
        replies: run.replies,
        rows,
    }
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn team_commit_charge_matches_the_extension() {
    let parity = Parity::connect().await;
    compare(&parity, team_commit_flow).await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn team_warning_cycle_matches_the_extension() {
    let parity = Parity::connect().await;
    compare(&parity, team_warning_flow).await;
}
