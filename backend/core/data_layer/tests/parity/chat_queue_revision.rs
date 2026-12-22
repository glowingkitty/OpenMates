//! Queued-message edit staging: Rust matches the pinned recovery extension for revise,
//! commit, abort, the idempotent replays and the refusals, one run per backend.

use serde_json::{Value, json};

use crate::support::{Parity, Reply, assert_same};

const OWNER: &str = "3333333333333333333333333333333333333333333333333333333333333333";
const PEER: &str = "4444444444444444444444444444444444444444444444444444444444444444";
const CHAT: &str = "7a1c0000-0000-4000-8000-0000000d1101";
const MESSAGE_ID: &str = "7a1c0000-0000-4000-8000-0000000d1102";
const TOKEN: &str = "OPENMATES_DATA_CHAT_QUEUE_REVISION_TOKEN";
const FIRST: &str = "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVowMTIzNDU2Nzg5";
const SECOND: &str = "YWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXowMTIzNDU2Nzg5";
const STAGE_ONE: &str = "00000000000000000000000000000001";
const STAGE_TWO: &str = "00000000000000000000000000000002";

async fn reset(parity: &Parity) {
    parity
        .exec(&format!(
            "DELETE FROM messages WHERE chat_id = '{CHAT}';
             DELETE FROM chats WHERE id = '{CHAT}';
             INSERT INTO chats (id, hashed_user_id, messages_v) VALUES ('{CHAT}', '{OWNER}', 3);
             INSERT INTO messages (id, chat_id, hashed_user_id, client_message_id, role, created_at,
               encrypted_content, queue_revision, queue_dispatch_status, queue_dispatch_mode)
             VALUES ('{MESSAGE_ID}', '{CHAT}', '{OWNER}', '{MESSAGE_ID}', 'user', 1,
               'original-ciphertext', 1, 'queued', 'follow_up');"
        ))
        .await;
}

async fn call(parity: &Parity, rust: bool, operation: &str, data: &Value) -> Reply {
    if rust {
        parity
            .rust(
                &format!("/internal/v1/chat-queue-revision/{operation}"),
                TOKEN,
                data,
            )
            .await
    } else {
        parity
            .directus(
                "/chat-recovery-transaction",
                &json!({"operation": operation, "data": data}),
            )
            .await
    }
}

fn scoped(extra: Value) -> Value {
    let mut body = json!({
        "protocol_version": 1, "chat_id": CHAT, "message_id": MESSAGE_ID, "hashed_user_id": OWNER
    });
    for (key, value) in extra.as_object().into_iter().flatten() {
        body[key] = value.clone();
    }
    body
}

async fn state(parity: &Parity) -> Vec<Value> {
    parity
        .rows(&format!(
            "SELECT m.queue_revision, m.encrypted_content, m.queue_pending_revision, m.queue_pending_token,
               m.queue_last_committed_stage_token, m.queue_last_aborted_stage_token,
               m.queue_aborted_stage_tokens::jsonb AS aborted, m.queue_dispatch_status, c.messages_v
             FROM messages m JOIN chats c ON c.id::text = m.chat_id WHERE c.id = '{CHAT}'"
        ))
        .await
}

fn revise(content: &str, token: &str) -> Value {
    scoped(json!({
        "encrypted_content": content, "encrypted_pii_mappings": null, "expected_revision": 1,
        "queue_mode": "follow_up", "stage_token": token
    }))
}

fn finish(token: &str, expected: u32) -> Value {
    scoped(json!({"expected_revision": expected, "stage_token": token}))
}

async fn sequence(parity: &Parity, rust: bool) -> Vec<(Reply, Vec<Value>)> {
    reset(parity).await;
    let steps = [
        ("revise_queued_message_ciphertext", revise(FIRST, STAGE_ONE)),
        ("revise_queued_message_ciphertext", revise(FIRST, STAGE_ONE)),
        (
            "revise_queued_message_ciphertext",
            revise(SECOND, STAGE_TWO),
        ),
        ("commit_queued_message_revision", finish(STAGE_ONE, 1)),
        ("commit_queued_message_revision", finish(STAGE_ONE, 1)),
        ("abort_queued_message_revision", finish(STAGE_TWO, 2)),
        ("abort_queued_message_revision", finish(STAGE_TWO, 2)),
        ("revise_queued_message_ciphertext", {
            let mut stale = revise(SECOND, STAGE_TWO);
            stale["expected_revision"] = json!(2);
            stale
        }),
    ];
    let mut replies = Vec::new();
    for (operation, body) in steps {
        let reply = call(parity, rust, operation, &body).await;
        replies.push((reply, state(parity).await));
    }
    replies
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn staging_commit_and_abort_follow_the_extension() {
    let parity = Parity::connect().await;
    let legacy = sequence(&parity, false).await;
    let rust = sequence(&parity, true).await;
    assert_eq!(legacy.len(), rust.len());
    for (index, (before, after)) in legacy.iter().zip(&rust).enumerate() {
        assert_same(
            &format!("step {index}"),
            &before.0,
            &after.0,
            before.0.status,
        );
        assert_eq!(before.1, after.1, "step {index}: resulting rows differ");
    }
    assert_eq!(legacy[0].0.body["data"]["status"], "staged");
    assert_eq!(legacy[3].0.body["data"]["status"], "updated");
    assert_eq!(legacy[4].0.body["data"]["status"], "already_committed");
    parity
        .exec(&format!(
            "DELETE FROM messages WHERE chat_id = '{CHAT}'; DELETE FROM chats WHERE id = '{CHAT}';"
        ))
        .await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn owner_and_shape_refusals_match_the_extension() {
    let parity = Parity::connect().await;
    let mut peer = revise(FIRST, STAGE_ONE);
    peer["hashed_user_id"] = json!(PEER);
    let mut missing = revise(FIRST, STAGE_ONE);
    missing["message_id"] = json!("rust-parity-missing-message");
    let mut bad_token = revise(FIRST, STAGE_ONE);
    bad_token["stage_token"] = json!("not-a-token");
    let mut bad_content = revise(FIRST, STAGE_ONE);
    bad_content["encrypted_content"] = json!("not base64!");
    let mut extra = revise(FIRST, STAGE_ONE);
    extra["unexpected"] = json!(true);
    let mut old_protocol = revise(FIRST, STAGE_ONE);
    old_protocol["protocol_version"] = json!(2);
    for (name, body) in [
        ("peer", peer),
        ("missing", missing),
        ("bad_token", bad_token),
        ("bad_content", bad_content),
        ("extra_key", extra),
        ("old_protocol", old_protocol),
    ] {
        reset(&parity).await;
        let legacy = call(&parity, false, "revise_queued_message_ciphertext", &body).await;
        let before = state(&parity).await;
        reset(&parity).await;
        let rust = call(&parity, true, "revise_queued_message_ciphertext", &body).await;
        assert_same(name, &legacy, &rust, legacy.status);
        assert_eq!(before, state(&parity).await, "{name}: rows differ");
    }
    reset(&parity).await;
    parity
        .exec(&format!(
            "DELETE FROM messages WHERE chat_id = '{CHAT}'; DELETE FROM chats WHERE id = '{CHAT}';"
        ))
        .await;
}
