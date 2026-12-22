//! Sealed chat metadata jobs: Rust matches the pinned recovery extension for create,
//! list, admitted, claim and persist, including replays and refusals.

use serde_json::{Value, json};

use crate::support::{Parity, Reply, assert_same};

const OWNER: &str = "5555555555555555555555555555555555555555555555555555555555555555";
const PEER: &str = "6666666666666666666666666666666666666666666666666666666666666666";
const CHAT: &str = "7a1c0000-0000-4000-8000-0000000e1101";
const PREFLIGHT: &str = "7a1c0000-0000-4000-8000-0000000e1102";
const TASK: &str = "7a1c0000-0000-4000-8000-0000000e1103";
const INFERENCE: &str = "7a1c0000-0000-4000-8000-0000000e1104";
const JOB: &str = "7a1c0000-0000-4000-8000-0000000e1105";
const TOKEN: &str = "OPENMATES_DATA_CHAT_METADATA_RECOVERY_TOKEN";

async fn reset(parity: &Parity) {
    parity
        .exec(&format!(
            "DELETE FROM chat_metadata_recovery_jobs WHERE chat_id = '{CHAT}';
             DELETE FROM chat_turn_preflights WHERE id = '{PREFLIGHT}';
             DELETE FROM chats WHERE id = '{CHAT}';
             INSERT INTO chats (id, hashed_user_id, encrypted_chat_key, metadata_v, title_v, encrypted_title, messages_v)
             VALUES ('{CHAT}', '{OWNER}', 'wrapped', 0, 0, 'old-title', 1);
             INSERT INTO chat_turn_preflights (id, chat_id, turn_id, hashed_user_id, user_message_id,
               inference_task_id, state, prepared_at, expires_at, wrapped_chat_key, chat_key_version,
               expected_messages_v, committed_messages_v)
             VALUES ('{PREFLIGHT}', '{CHAT}', '7a1c0000-0000-4000-8000-0000000e1106', '{OWNER}',
               'rust-parity-metadata-message', '{INFERENCE}', 'RUNNING', now() - interval '1 hour',
               now() + interval '1 hour', 'wrapped', 1, 0, 1);"
        ))
        .await;
}

async fn call(parity: &Parity, rust: bool, operation: &str, data: &Value) -> Reply {
    if rust {
        parity
            .rust(
                &format!("/internal/v1/chat-metadata-recovery/{operation}"),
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

fn envelope() -> String {
    json!({"v": 1, "epk": "A".repeat(43), "nonce": "A".repeat(16), "ciphertext": "A".repeat(22)})
        .to_string()
}

async fn generated_at(parity: &Parity) -> String {
    let rows = parity
        .rows(
            "SELECT to_char((now() AT TIME ZONE 'UTC') - interval '1 minute',
               'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS at",
        )
        .await;
    rows[0]["at"].as_str().expect("timestamp").to_owned()
}

async fn create_body(parity: &Parity) -> Value {
    json!({
        "protocol_version": 1, "job_id": JOB, "hashed_user_id": OWNER, "chat_id": CHAT,
        "task_id": TASK, "inference_task_id": INFERENCE, "preflight_id": PREFLIGHT,
        "chat_key_version": 1, "stage": "initial", "source_metadata_v": 0,
        "generated_at": generated_at(parity).await,
        "encrypted_fields": ["encrypted_title", "encrypted_icon"], "sealed_payload": envelope()
    })
}

fn persist_body() -> Value {
    json!({
        "protocol_version": 1, "job_id": JOB, "hashed_user_id": OWNER, "chat_key_version": 1,
        "wrapped_chat_key": "wrapped",
        "encrypted_metadata": {"encrypted_title": "new-title", "encrypted_icon": "new-icon"}
    })
}

async fn state(parity: &Parity) -> Vec<Value> {
    parity
        .rows(&format!(
            "SELECT j.state, j.sealed_payload IS NULL AS sealed_cleared, j.sequence, j.stage,
               j.committed_fields::jsonb AS committed, j.committed_metadata_v, j.committed_title_v,
               c.encrypted_title, c.encrypted_icon, c.metadata_v, c.title_v
             FROM chats c LEFT JOIN chat_metadata_recovery_jobs j ON j.chat_id = c.id
             WHERE c.id = '{CHAT}'"
        ))
        .await
}

async fn sequence(parity: &Parity, rust: bool) -> Vec<(Reply, Vec<Value>)> {
    reset(parity).await;
    let create = create_body(parity).await;
    let owner = json!({"protocol_version": 1, "hashed_user_id": OWNER});
    let claim = json!({"protocol_version": 1, "job_id": JOB, "hashed_user_id": OWNER});
    let admitted = json!({
        "protocol_version": 1, "hashed_user_id": OWNER, "chat_id": CHAT, "task_id": TASK
    });
    let steps = [
        ("create_metadata_job", create.clone()),
        ("create_metadata_job", create),
        ("list_metadata_jobs", owner),
        ("metadata_job_admitted", admitted),
        ("claim_metadata_job", claim),
        ("persist_metadata_job", persist_body()),
        ("persist_metadata_job", persist_body()),
    ];
    let mut replies = Vec::new();
    for (operation, body) in steps {
        let reply = call(parity, rust, operation, &body).await;
        replies.push((reply, state(parity).await));
    }
    replies
}

/// Ids are fixed, so replies only differ when a backend deviates; clocks never appear.
#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn create_claim_and_persist_follow_the_extension() {
    let parity = Parity::connect().await;
    let legacy = sequence(&parity, false).await;
    let rust = sequence(&parity, true).await;
    for (index, (before, after)) in legacy.iter().zip(&rust).enumerate() {
        assert_same(
            &format!("step {index}"),
            &before.0,
            &after.0,
            before.0.status,
        );
        assert_eq!(before.1, after.1, "step {index}: resulting rows differ");
    }
    assert_eq!(legacy[5].0.body["data"]["state"], "TERMINAL");
    reset(&parity).await;
    parity
        .exec(&format!(
            "DELETE FROM chat_metadata_recovery_jobs WHERE chat_id = '{CHAT}';
             DELETE FROM chat_turn_preflights WHERE id = '{PREFLIGHT}';
             DELETE FROM chats WHERE id = '{CHAT}';"
        ))
        .await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn owner_key_and_shape_refusals_match_the_extension() {
    let parity = Parity::connect().await;
    let base = create_body(&parity).await;
    let mut peer = base.clone();
    peer["hashed_user_id"] = json!(PEER);
    let mut stage = base.clone();
    stage["stage"] = json!("unknown");
    let mut fields = base.clone();
    fields["encrypted_fields"] = json!(["encrypted_title", "encrypted_title"]);
    let mut future = base.clone();
    future["generated_at"] = json!("2999-01-01T00:00:00.000Z");
    let mut sealed = base.clone();
    sealed["sealed_payload"] = json!("{\"v\":1}");
    let mut protocol = base.clone();
    protocol["protocol_version"] = json!(2);
    let mut key = persist_body();
    key["wrapped_chat_key"] = json!("other");
    for (name, operation, body, seeded) in [
        ("peer", "create_metadata_job", peer, false),
        ("stage", "create_metadata_job", stage, false),
        ("fields", "create_metadata_job", fields, false),
        ("future", "create_metadata_job", future, false),
        ("sealed", "create_metadata_job", sealed, false),
        ("protocol", "create_metadata_job", protocol, false),
        ("key", "persist_metadata_job", key, true),
    ] {
        let mut replies = Vec::new();
        for rust in [false, true] {
            reset(&parity).await;
            if seeded {
                call(&parity, rust, "create_metadata_job", &base).await;
            }
            replies.push((
                call(&parity, rust, operation, &body).await,
                state(&parity).await,
            ));
        }
        assert_same(name, &replies[0].0, &replies[1].0, replies[0].0.status);
        assert_eq!(replies[0].1, replies[1].1, "{name}: rows differ");
    }
    parity
        .exec(&format!(
            "DELETE FROM chat_metadata_recovery_jobs WHERE chat_id = '{CHAT}';
             DELETE FROM chat_turn_preflights WHERE id = '{PREFLIGHT}';
             DELETE FROM chats WHERE id = '{CHAT}';"
        ))
        .await;
}
