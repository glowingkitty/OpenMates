//! Recovery output writes: Rust matches the pinned extension on request refusals, unknown
//! records and jobs, and the batch checks. Success paths need full preflight fixtures and are
//! covered by the isolated recovery E2E run, not here.

use serde_json::{Value, json};

use crate::support::{Parity, assert_same};

const OWNER: &str = "5555555555555555555555555555555555555555555555555555555555555555";
const RECORD: &str = "7a1c0000-0000-4000-8000-0000000000b1";
const CHAT: &str = "7a1c0000-0000-4000-8000-0000000000b2";
const JOB: &str = "7a1c0000-0000-4000-8000-0000000000b3";
const TOKEN: &str = "OPENMATES_DATA_CHAT_RECOVERY_OUTPUTS_TOKEN";

async fn verify(parity: &Parity, operation: &str, data: Value, status: u16) {
    let legacy = parity
        .directus(
            "/chat-recovery-transaction",
            &json!({"operation": operation, "data": data}),
        )
        .await;
    let rust = parity
        .rust(
            &format!("/internal/v1/chat-recovery-outputs/{operation}"),
            TOKEN,
            &data,
        )
        .await;
    assert_same(operation, &legacy, &rust, status);
}

fn output() -> Value {
    json!({
        "protocol_version": 1, "record_id": RECORD, "hashed_user_id": OWNER,
        "root_chat_id": CHAT, "target_chat_id": CHAT, "turn_id": JOB,
        "preflight_id": JOB, "inference_task_id": JOB, "subject_id": "message-1",
        "output_kind": "message", "output_version": 1, "chat_key_version": 1,
        "sealed_payload": "not-an-envelope"
    })
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn output_requests_without_state_match_the_extension() {
    let parity = Parity::connect().await;
    verify(&parity, "create_sealed_output", output(), 400).await;
    let mut stale = output();
    stale["protocol_version"] = json!(2);
    verify(&parity, "create_sealed_output", stale, 426).await;
    let mut unknown = output();
    unknown["extra"] = json!(1);
    verify(&parity, "create_sealed_output", unknown, 400).await;
    let mut kind = output();
    kind["output_kind"] = json!("bogus");
    verify(&parity, "create_sealed_output", kind, 400).await;
    let mut both = output();
    both["payload_s3_key"] = json!("k");
    verify(&parity, "create_sealed_output", both, 400).await;
    verify(&parity, "prepare_sealed_output", output(), 400).await;
    verify(
        &parity,
        "create_sealed_outputs",
        json!({"protocol_version": 1, "outputs": []}),
        400,
    )
    .await;
    verify(
        &parity,
        "create_sealed_outputs",
        json!({"protocol_version": 1, "outputs": [output(), output()]}),
        400,
    )
    .await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn output_acknowledgements_without_records_match_the_extension() {
    let parity = Parity::connect().await;
    let message = json!({"client_message_id": "message-1", "chat_id": CHAT, "hashed_user_id": OWNER,
        "encrypted_content": "x", "role": "assistant", "created_at": 1, "updated_at": 1});
    verify(
        &parity,
        "persist_output_message",
        json!({"protocol_version": 1, "hashed_user_id": OWNER, "device_hash": "d", "record_id": RECORD,
            "expected_messages_v": 0, "encrypted_assistant_message": message}),
        404,
    )
    .await;
    verify(
        &parity,
        "persist_output_message",
        json!({"protocol_version": 1, "hashed_user_id": OWNER, "device_hash": "d", "record_id": RECORD,
            "expected_messages_v": 0}),
        400,
    )
    .await;
    verify(
        &parity,
        "persist_output_summary",
        json!({"protocol_version": 1, "hashed_user_id": OWNER, "device_hash": "d", "record_id": RECORD,
            "expected_metadata_v": 0, "encrypted_summary": "s"}),
        404,
    )
    .await;
    verify(
        &parity,
        "persist_output_summary",
        json!({"protocol_version": 1, "hashed_user_id": OWNER, "device_hash": "d", "record_id": RECORD,
            "expected_metadata_v": 0, "encrypted_summary": "s", "encrypted_title": "t"}),
        400,
    )
    .await;
    verify(
        &parity,
        "acknowledge_output_checkpoint",
        json!({"protocol_version": 1, "hashed_user_id": OWNER, "device_hash": "d", "record_id": RECORD,
            "encrypted_summary": "s", "compressed_up_to_message_id": "m", "covered_message_ids": ["b", "a"]}),
        400,
    )
    .await;
    verify(
        &parity,
        "acknowledge_output_checkpoint",
        json!({"protocol_version": 1, "hashed_user_id": OWNER, "device_hash": "d", "record_id": RECORD,
            "encrypted_summary": "s", "compressed_up_to_message_id": "m"}),
        404,
    )
    .await;
    verify(
        &parity,
        "persist_terminal",
        json!({"protocol_version": 1, "job_id": JOB, "hashed_user_id": OWNER, "device_hash": "d",
            "lease_generation": 1, "lease_token": "t", "expected_messages_v": 0,
            "encrypted_assistant_message": message}),
        404,
    )
    .await;
    verify(
        &parity,
        "mark_child_canonical_acknowledged",
        json!({"protocol_version": 1, "hashed_user_id": OWNER, "child_chat_id": CHAT}),
        404,
    )
    .await;
}
