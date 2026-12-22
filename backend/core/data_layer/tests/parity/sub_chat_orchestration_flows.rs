//! Sub-chat orchestration and billing happy paths: batch, child, continuation and research
//! flows, personal and Team reservations, settlements and Team commits. Each flow runs
//! once per backend on the same synthetic ids (rows are cleaned between runs); replies and
//! the resulting rows (without clocks and generated ids) must be equal.

use serde_json::{Value, json};

use crate::support::{Parity, Reply, assert_same, normalize};

const TOKEN: &str = "OPENMATES_DATA_SUB_CHAT_ORCHESTRATION_TOKEN";
const EXTENSION: &str = "/sub-chat-orchestration-transaction";
const ROUTE: &str = "/internal/v1/sub-chat-orchestration";
const OWNER: &str = "4444444444444444444444444444444444444444444444444444444444444444";
const PERSONAL_USER: &str = "5c0b0000-0000-4000-8000-0000000000f1";
const TEAM: &str = "sco-flow-team";
const DIGEST: &str = "0000000000000000000000000000000000000000000000000000000000000001";
const NOW: u64 = 1_700_000_000;

/// Stable synthetic uuid for a role in a flow.
fn id(kind: u64) -> String {
    format!("5c0b0000-0000-4000-8000-{kind:012x}")
}

struct Outcome {
    replies: Vec<(String, Reply)>,
    rows: Vec<Vec<Value>>,
}

struct Runner<'a> {
    parity: &'a Parity,
    rust: bool,
    /// Generated values learned from replies (task, outbox ids), shown as placeholders.
    known: Vec<(String, String)>,
    replies: Vec<(String, Reply)>,
}

/// Removes clock fields and generated row ids, which differ between the two runs.
fn scrub(value: &mut Value) {
    match value {
        Value::Object(map) => {
            for key in [
                "created_at",
                "updated_at",
                "paid_at",
                "next_attempt_at",
                "committed_at",
                "expires_at",
                "terminal_at",
                "settled_at",
                "id",
                "usage_id",
            ] {
                map.remove(key);
            }
            map.values_mut().for_each(scrub);
        }
        Value::Array(items) => items.iter_mut().for_each(scrub),
        _ => {}
    }
}

impl<'a> Runner<'a> {
    fn new(parity: &'a Parity, rust: bool) -> Self {
        Self {
            parity,
            rust,
            known: Vec::new(),
            replies: Vec::new(),
        }
    }

    fn refs(&self) -> Vec<(&str, &str)> {
        self.known
            .iter()
            .map(|(actual, label)| (actual.as_str(), label.as_str()))
            .collect()
    }

    /// Sends one operation, records the scrubbed reply and returns the raw one.
    async fn call(&mut self, operation: &str, data: Value) -> Value {
        let request = json!({"operation": operation, "data": data});
        let reply = if self.rust {
            self.parity.rust(ROUTE, TOKEN, &request).await
        } else {
            self.parity.directus(EXTENSION, &request).await
        };
        for (pointer, label) in [
            ("/data/continuation_task_id", "task"),
            ("/data/outbox_id", "outbox"),
            ("/data/id", "outbox"),
        ] {
            if let Some(text) = reply.body.pointer(pointer).and_then(Value::as_str)
                && !self.known.iter().any(|(actual, _)| actual == text)
            {
                self.known.push((text.to_owned(), label.to_owned()));
            }
        }
        let mut body = normalize(&reply.body, &self.refs());
        scrub(&mut body);
        self.replies.push((
            operation.to_owned(),
            Reply {
                status: reply.status,
                body,
            },
        ));
        reply.body
    }

    async fn finish(self, queries: &[String]) -> Outcome {
        let mut rows = Vec::new();
        for query in queries {
            let found = self.parity.rows(query).await;
            let refs = self.refs();
            rows.push(found.iter().map(|row| normalize(row, &refs)).collect());
        }
        clean(self.parity).await;
        Outcome {
            replies: self.replies,
            rows,
        }
    }
}

async fn clean(parity: &Parity) {
    parity
        .exec(&format!(
            "DELETE FROM sub_chat_orchestration_operations WHERE orchestration_id::text LIKE '5c0b0000-%';
             DELETE FROM sub_chat_orchestration_children WHERE orchestration_id::text LIKE '5c0b0000-%';
             DELETE FROM sub_chat_orchestration_batches WHERE orchestration_id::text LIKE '5c0b0000-%';
             DELETE FROM sub_chat_orchestrations WHERE id::text LIKE '5c0b0000-%';
             DELETE FROM chats WHERE id::text LIKE '5c0b0000-%';
             DELETE FROM billing_reservations WHERE charge_id LIKE 'sco-flow-%' OR charge_id LIKE 'ai-ask:sco-flow%';
             DELETE FROM billing_settlement_outbox WHERE charge_id LIKE 'sco-flow-%';
             DELETE FROM billing_charge_identities WHERE charge_id LIKE 'sco-flow-%';
             DELETE FROM team_credit_accounts WHERE hashed_team_id = '{TEAM}';
             DELETE FROM team_credit_events WHERE hashed_team_id = '{TEAM}';
             DELETE FROM team_usage_events WHERE hashed_team_id = '{TEAM}';
             DELETE FROM directus_users WHERE id = '{PERSONAL_USER}';"
        ))
        .await;
}

async fn compare(parity: &Parity, flow: impl AsyncFn(&Parity, bool) -> Outcome) {
    clean(parity).await;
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

fn base(extra: Value) -> Value {
    let mut body = json!({"protocol_version": 1});
    for (key, value) in extra.as_object().into_iter().flatten() {
        body[key] = value.clone();
    }
    body
}

fn root_body(extra: Value) -> Value {
    base(json!({"orchestration_id": id(1), "hashed_user_id": OWNER}))
        .as_object()
        .into_iter()
        .flatten()
        .fold(extra, |mut body, (key, value)| {
            body[key] = value.clone();
            body
        })
}

fn child(chat: u64, token: &str) -> Value {
    json!({"child_chat_id": id(chat), "user_message_id": format!("message-{chat}"),
           "dispatch_token": token, "budget_limit": 50})
}

fn tree_queries() -> Vec<String> {
    vec![
        "SELECT status, descendant_count, reserved_credits, spent_credits, approved,
                research_stage, research_batch_id::text AS research_batch_id,
                verifier_batch_id::text AS verifier_batch_id, version
         FROM sub_chat_orchestrations WHERE id::text LIKE '5c0b0000-%' ORDER BY id"
            .into(),
        "SELECT child_chat_id::text AS child_chat_id, parent_chat_id::text AS parent_chat_id,
                batch_id::text AS batch_id, depth, state, spawn_kind, user_message_id,
                dispatch_token_hash, inference_task_id IS NOT NULL AS claimed,
                dispatched_at IS NOT NULL AS dispatched, terminal_at IS NOT NULL AS terminal
         FROM sub_chat_orchestration_children WHERE orchestration_id::text LIKE '5c0b0000-%'
         ORDER BY child_chat_id"
            .into(),
        "SELECT id::text AS id, parent_chat_id::text AS parent_chat_id, parent_depth, child_count,
                terminal_count, continuation_claimed, continuation_task_id IS NOT NULL AS has_task,
                continuation_dispatched_at IS NOT NULL AS dispatched
         FROM sub_chat_orchestration_batches WHERE orchestration_id::text LIKE '5c0b0000-%'
         ORDER BY id"
            .into(),
        "SELECT operation_id, state, quoted_credits, actual_credits, depth
         FROM sub_chat_orchestration_operations WHERE orchestration_id::text LIKE '5c0b0000-%'
         ORDER BY operation_id"
            .into(),
        "SELECT id::text AS id, parent_id::text AS parent_id, is_sub_chat, budget_limit, budget_spent,
                hashed_user_id, messages_v
         FROM chats WHERE id::text LIKE '5c0b0000-%' ORDER BY id"
            .into(),
    ]
}

async fn tree_flow(parity: &Parity, rust: bool) -> Outcome {
    let mut run = Runner::new(parity, rust);
    run.call(
        "create_root",
        root_body(json!({"root_chat_id": id(2), "root_turn_id": id(3)})),
    )
    .await;
    run.call(
        "approve_root_limits",
        root_body(json!({"descendant_limit": 6, "credit_limit": 500})),
    )
    .await;
    let batch = root_body(json!({
        "batch_id": id(4), "parent_chat_id": id(2), "parent_depth": 0,
        "is_continuation": false, "children": [child(5, "token-one"), child(6, "token-two")]
    }));
    run.call("prepare_batch", batch.clone()).await;
    run.call("prepare_batch", batch).await;
    let claim = root_body(json!({
        "child_chat_id": id(5), "dispatch_token": "token-one",
        "inference_task_id": id(20), "is_continuation": false
    }));
    run.call("claim_child", claim.clone()).await;
    run.call("claim_child", claim).await;
    let reserve = |operation: &str, chat: u64, depth: u64| {
        root_body(json!({
            "operation_id": operation, "charge_id": format!("sco-flow-{operation}"),
            "root_chat_id": id(2), "actual_chat_id": id(chat), "depth": depth,
            "app_id": "ai", "skill_id": "ask", "phase": "answer", "quoted_credits": 100
        }))
    };
    run.call("reserve_operation", reserve("sco-flow-child-op", 5, 1))
        .await;
    run.call(
        "transition_child",
        root_body(json!({"child_chat_id": id(5), "state": "failed"})),
    )
    .await;
    run.call(
        "transition_child",
        root_body(json!({"child_chat_id": id(6), "state": "dispatched"})),
    )
    .await;
    run.call(
        "transition_child",
        root_body(json!({"child_chat_id": id(6), "state": "completed"})),
    )
    .await;
    let claimed = run
        .call(
            "claim_parent_continuation",
            root_body(json!({"batch_id": id(4)})),
        )
        .await;
    let task = claimed["data"]["continuation_task_id"]
        .as_str()
        .unwrap_or_default()
        .to_owned();
    run.call(
        "mark_parent_continuation_dispatched",
        root_body(json!({"batch_id": id(4), "continuation_task_id": task})),
    )
    .await;
    run.call("get_root_state", root_body(json!({}))).await;
    // An expired root releases what it still holds; expiring it here keeps the count at one.
    run.call("reserve_operation", reserve("sco-flow-root-op", 2, 0))
        .await;
    parity
        .exec(
            "UPDATE sub_chat_orchestrations SET expires_at = now() - interval '1 hour'
               WHERE id::text LIKE '5c0b0000-%'",
        )
        .await;
    run.call("cleanup_expired_reservations", base(json!({})))
        .await;
    run.finish(&tree_queries()).await
}

async fn research_flow(parity: &Parity, rust: bool) -> Outcome {
    let mut run = Runner::new(parity, rust);
    run.call(
        "create_root",
        root_body(json!({"root_chat_id": id(2), "root_turn_id": id(3), "deep_research": true})),
    )
    .await;
    let batch = root_body(json!({
        "batch_id": id(4), "parent_chat_id": id(2), "parent_depth": 0, "is_continuation": false,
        "children": [child(5, "token-a"), child(6, "token-b"), child(7, "token-c")]
    }));
    run.call("prepare_batch", batch).await;
    for chat in [5, 6, 7] {
        run.call(
            "transition_child",
            root_body(json!({"child_chat_id": id(chat), "state": "completed"})),
        )
        .await;
    }
    let claimed = run
        .call(
            "claim_parent_continuation",
            root_body(json!({"batch_id": id(4)})),
        )
        .await;
    let task = claimed["data"]["continuation_task_id"]
        .as_str()
        .unwrap_or_default()
        .to_owned();
    run.call(
        "fail_research_verification",
        root_body(json!({"batch_id": id(4), "continuation_task_id": task})),
    )
    .await;
    run.call("transition_root", root_body(json!({"state": "completed"})))
        .await;
    run.finish(&tree_queries()).await
}

async fn owner_hash(parity: &Parity) -> String {
    parity
        .rows(&format!(
            "SELECT encode(digest('{PERSONAL_USER}', 'sha256'), 'hex') AS h"
        ))
        .await[0]["h"]
        .as_str()
        .expect("owner hash")
        .to_owned()
}

fn billing_queries() -> Vec<String> {
    vec![
        "SELECT charge_id, subject_kind, subject_hash, actor_user_hash, app_id, skill_id,
                quoted_credits, actual_credits, state, release_reason, intent_digest,
                encrypted_intent IS NOT NULL AS has_intent, intent_vault_key_id
         FROM billing_reservations
         WHERE charge_id LIKE 'sco-flow-%' OR charge_id LIKE 'ai-ask:sco-flow%' ORDER BY charge_id"
            .into(),
        "SELECT charge_id, state, attempts, retryable_error_code, vault_key_id,
                settlement_payload_hash, next_attempt_at IS NOT NULL AS scheduled,
                committed_at IS NOT NULL AS committed
         FROM billing_settlement_outbox WHERE charge_id LIKE 'sco-flow-%' ORDER BY charge_id"
            .into(),
        format!(
            "SELECT balance_credits, version, encrypted_balance FROM team_credit_accounts
             WHERE hashed_team_id = '{TEAM}'"
        ),
        format!(
            "SELECT event_id, actor_user_hash, event_type, amount, created_at, encrypted_metadata
             FROM team_credit_events WHERE hashed_team_id = '{TEAM}' ORDER BY event_id"
        ),
        format!(
            "SELECT event_id, actor_user_hash, workspace_type, credit_amount, created_at
             FROM team_usage_events WHERE hashed_team_id = '{TEAM}' ORDER BY event_id"
        ),
    ]
}

async fn personal_billing_flow(parity: &Parity, rust: bool) -> Outcome {
    let hash = owner_hash(parity).await;
    parity
        .exec(&format!(
            "INSERT INTO directus_users (id, encrypted_credit_balance) VALUES ('{PERSONAL_USER}', 'bal')"
        ))
        .await;
    let mut run = Runner::new(parity, rust);
    let reserve = |charge: &str, quoted: u64| {
        base(json!({
            "charge_id": charge, "user_id": PERSONAL_USER, "hashed_user_id": hash,
            "app_id": "ai", "skill_id": "ask", "quoted_credits": quoted,
            "expected_encrypted_balance": "bal", "current_credits": 100
        }))
    };
    let summary = "ai-ask:sco-flow-one:summary";
    run.call("reserve_personal_credits", reserve(summary, 10))
        .await;
    run.call("reserve_personal_credits", reserve(summary, 10))
        .await;
    run.call("reserve_personal_credits", reserve(summary, 20))
        .await;
    let intent = base(json!({
        "charge_id": summary, "subject_kind": "personal", "subject_hash": hash,
        "actor_user_hash": hash, "app_id": "ai", "skill_id": "ask",
        "encrypted_intent": "vault:v1:AAAA", "intent_vault_key_id": "key",
        "intent_digest": DIGEST, "receipt_credits": 5
    }));
    run.call("record_billing_reservation_intent", intent.clone())
        .await;
    run.call("record_billing_reservation_intent", intent).await;
    let released = "sco-flow-two";
    run.call("reserve_personal_credits", reserve(released, 15))
        .await;
    let release = base(json!({
        "charge_id": released, "subject_kind": "personal", "subject_hash": hash,
        "reason": "provider_failed"
    }));
    run.call("release_billing_reservation", release.clone())
        .await;
    run.call("release_billing_reservation", release).await;
    let settle = base(json!({
        "charge_id": "sco-flow-settle", "user_id": PERSONAL_USER, "hashed_user_id": hash,
        "vault_key_id": "key", "encrypted_settlement_payload": "payload",
        "settlement_payload_hash": DIGEST, "retryable_error_code": "timeout"
    }));
    let created = run
        .call("create_or_reuse_pending_settlement", settle.clone())
        .await;
    run.call("create_or_reuse_pending_settlement", settle).await;
    let outbox = created["data"]["outbox_id"]
        .as_str()
        .or_else(|| created["data"]["id"].as_str())
        .unwrap_or_default()
        .to_owned();
    let identity = |extra: Value| {
        let mut body = base(json!({
            "outbox_id": outbox, "charge_id": "sco-flow-settle", "hashed_user_id": hash
        }));
        for (key, value) in extra.as_object().into_iter().flatten() {
            body[key] = value.clone();
        }
        body
    };
    run.call("get_pending_settlement", identity(json!({})))
        .await;
    run.call("replay_pending_settlement", identity(json!({})))
        .await;
    run.call(
        "transition_pending_settlement_to_manual_review",
        identity(json!({"attempts": 3, "retryable_error_code": "timeout"})),
    )
    .await;
    parity
        .exec(&format!(
            "INSERT INTO billing_charge_identities (id, charge_id, hashed_user_id, app_id, skill_id,
                 charged_credits, requested_credits, encrypted_balance_before,
                 encrypted_balance_after, usage_id, state, created_at, committed_at)
             VALUES (gen_random_uuid(), 'sco-flow-settle', '{hash}', 'ai', 'ask', 4, 4, 'x', 'y',
                 gen_random_uuid(), 'committed', now(), now())"
        ))
        .await;
    run.call("complete_pending_settlement", identity(json!({})))
        .await;
    run.call("complete_pending_settlement", identity(json!({})))
        .await;
    let mut queries = billing_queries();
    queries.truncate(2);
    let outcome = run.finish(&queries).await;
    parity
        .exec(&format!(
            "DELETE FROM directus_users WHERE id = '{PERSONAL_USER}'"
        ))
        .await;
    outcome
}

async fn team_billing_flow(parity: &Parity, rust: bool) -> Outcome {
    parity
        .exec(&format!(
            "INSERT INTO team_credit_accounts (id, hashed_team_id, encrypted_balance, balance_credits,
                 version, updated_at) VALUES (gen_random_uuid(), '{TEAM}', 'e0', 100, 1, 0)"
        ))
        .await;
    let mut run = Runner::new(parity, rust);
    let reserve = base(json!({
        "charge_id": "sco-flow-team-charge", "hashed_team_id": TEAM, "actor_user_hash": OWNER,
        "app_id": "ai", "skill_id": "ask", "quoted_credits": 20
    }));
    run.call("reserve_team_credits", reserve.clone()).await;
    run.call("reserve_team_credits", reserve).await;
    let commit = base(json!({
        "event_id": "sco-flow-team-charge", "hashed_team_id": TEAM, "actor_user_hash": OWNER,
        "credits": 15, "expected_version": 1, "encrypted_balance": "e1",
        "workspace_type": "chat", "occurred_at": NOW, "reservation_required": true
    }));
    run.call("commit_team_charge", commit.clone()).await;
    run.call("commit_team_charge", commit).await;
    let add = base(json!({
        "event_id": "sco-flow-team-add", "hashed_team_id": TEAM, "actor_user_hash": OWNER,
        "credits": 50, "expected_version": 2, "encrypted_balance": "e2",
        "event_type": "purchase", "occurred_at": NOW + 1
    }));
    run.call("commit_team_credit_add", add.clone()).await;
    run.call("commit_team_credit_add", add).await;
    run.finish(&billing_queries()).await
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn batch_child_and_continuation_lifecycle_matches_the_extension() {
    let parity = Parity::connect().await;
    compare(&parity, tree_flow).await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn research_batch_continuation_matches_the_extension() {
    let parity = Parity::connect().await;
    compare(&parity, research_flow).await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn personal_reservations_and_settlements_match_the_extension() {
    let parity = Parity::connect().await;
    compare(&parity, personal_billing_flow).await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn team_reservation_and_commits_match_the_extension() {
    let parity = Parity::connect().await;
    compare(&parity, team_billing_flow).await;
}
