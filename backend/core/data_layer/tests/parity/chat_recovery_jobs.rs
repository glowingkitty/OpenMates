//! Recovery job listing, fence lookup, call cleanup disqualification and cutover controls:
//! Rust matches the pinned extension, refusals included. Lease tokens are random, so lease
//! success is compared only through its refusals.

use serde_json::{Value, json};

use crate::support::{Parity, assert_same};

const OWNER: &str = "3333333333333333333333333333333333333333333333333333333333333333";
const PEER: &str = "4444444444444444444444444444444444444444444444444444444444444444";
const CHAT: &str = "7a1c0000-0000-4000-8000-00000000d701";
const FENCED_CHAT: &str = "7a1c0000-0000-4000-8000-00000000d702";
const JOB: &str = "7a1c0000-0000-4000-8000-00000000d7a1";
const TURN: &str = "7a1c0000-0000-4000-8000-00000000d7b1";
const PREFLIGHT: &str = "7a1c0000-0000-4000-8000-00000000d7c1";
const TASK: &str = "7a1c0000-0000-4000-8000-00000000d7d1";
const TOKEN: &str = "OPENMATES_DATA_CHAT_RECOVERY_JOBS_TOKEN";

async fn same(parity: &Parity, operation: &str, data: Value, status: u16) -> Value {
    let legacy = parity
        .directus(
            "/chat-recovery-transaction",
            &json!({"operation": operation, "data": data}),
        )
        .await;
    let rust = parity
        .rust(
            &format!("/internal/v1/chat-recovery-jobs/{operation}"),
            TOKEN,
            &data,
        )
        .await;
    assert_same(operation, &legacy, &rust, status);
    legacy.body
}

async fn clean(parity: &Parity) {
    parity
        .exec(&format!(
            "DELETE FROM chat_completion_recovery_jobs WHERE id = '{JOB}';
             DELETE FROM chat_recovery_chat_deletion_fences WHERE id = '{FENCED_CHAT}';
             DELETE FROM chats WHERE id = '{CHAT}';"
        ))
        .await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn lists_jobs_by_owner_and_refuses_stale_or_foreign_leases() {
    let parity = Parity::connect().await;
    clean(&parity).await;
    parity
        .exec(&format!(
            "INSERT INTO chats (id, hashed_user_id, messages_v) VALUES ('{CHAT}', '{OWNER}', 2);
             INSERT INTO chat_completion_recovery_jobs (id, hashed_user_id, chat_id, turn_id, preflight_id,
                 inference_task_id, assistant_message_id, chat_key_version, state, sealed_payload, created_at)
             VALUES ('{JOB}', '{OWNER}', '{CHAT}', '{TURN}', '{PREFLIGHT}', '{TASK}',
                 'rust-parity-assistant', 1, 'AVAILABLE', 'opaque-sealed-payload', now());"
        ))
        .await;
    let list = json!({"protocol_version": 1, "hashed_user_id": OWNER, "device_hash": "device-a"});
    let body = same(&parity, "list_available_jobs", list, 200).await;
    assert_eq!(body["data"]["jobs"][0]["job_id"], JOB);
    let peer = json!({"protocol_version": 1, "hashed_user_id": PEER, "device_hash": "device-a"});
    let body = same(&parity, "list_available_jobs", peer, 200).await;
    assert_eq!(body["data"]["jobs"], json!([]));
    let renew = json!({"protocol_version": 1, "job_id": JOB, "hashed_user_id": OWNER,
        "device_hash": "device-a", "lease_generation": 0, "lease_token": "not-the-token"});
    same(&parity, "renew_lease", renew, 409).await;
    let foreign = json!({"protocol_version": 1, "job_id": JOB, "hashed_user_id": PEER, "device_hash": "device-a"});
    same(&parity, "lease_job", foreign, 404).await;
    let extra = json!({"protocol_version": 1, "hashed_user_id": OWNER, "bogus": true});
    same(&parity, "disqualify_call_cleanup_owner", extra, 400).await;
    let old = json!({"protocol_version": 2, "hashed_user_id": OWNER});
    same(&parity, "disqualify_call_cleanup_owner", old, 426).await;
    clean(&parity).await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn reports_only_the_owners_chat_deletion_fences() {
    let parity = Parity::connect().await;
    clean(&parity).await;
    parity
        .exec(&format!(
            "INSERT INTO chat_recovery_chat_deletion_fences (id, chat_id, hashed_user_id, scope)
             VALUES ('{FENCED_CHAT}', '{FENCED_CHAT}', '{OWNER}', 'chat');"
        ))
        .await;
    let ids = json!([FENCED_CHAT, CHAT]);
    let own = json!({"protocol_version": 1, "hashed_user_id": OWNER, "chat_ids": ids});
    let body = same(&parity, "lookup_chat_deletion_fences", own, 200).await;
    assert_eq!(body["data"]["fenced_chat_ids"], json!([FENCED_CHAT]));
    let other = json!({"protocol_version": 1, "hashed_user_id": PEER, "chat_ids": ids});
    same(&parity, "lookup_chat_deletion_fences", other, 200).await;
    let duplicate =
        json!({"protocol_version": 1, "hashed_user_id": OWNER, "chat_ids": [CHAT, CHAT]});
    same(&parity, "lookup_chat_deletion_fences", duplicate, 400).await;
    clean(&parity).await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn cutover_state_and_pause_switch_match_the_extension() {
    let parity = Parity::connect().await;
    let read = json!({"protocol_version": 1});
    same(&parity, "get_cutover_state", read.clone(), 200).await;
    let bad = json!({"protocol_version": 1, "sends_paused": "yes"});
    same(&parity, "set_sends_paused", bad, 400).await;
    let before = same(&parity, "get_cutover_state", read.clone(), 200).await;
    let paused = before["data"]["sends_paused"].as_bool().unwrap_or(false);
    let flip = json!({"protocol_version": 1, "sends_paused": !paused});
    same(&parity, "set_sends_paused", flip, 200).await;
    let restore = json!({"protocol_version": 1, "sends_paused": paused});
    same(&parity, "set_sends_paused", restore, 200).await;
}
