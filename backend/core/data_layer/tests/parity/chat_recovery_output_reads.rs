//! Chat recovery output reads and legacy asset references: Rust matches the pinned
//! extension on request refusals, empty inventories and one pending output fixture.
//! Named deviation: `after_created_at` accepts only ISO forms in Rust.

use serde_json::{Value, json};

use crate::support::{Parity, assert_same};

const OWNER: &str = "5555555555555555555555555555555555555555555555555555555555555555";
const PEER: &str = "6666666666666666666666666666666666666666666666666666666666666666";
const COMMIT: &str = "7777777777777777777777777777777777777777777777777777777777777777";
const CHAT: &str = "7a1c0000-0000-4000-8000-00000000d1a1";
const PREFLIGHT: &str = "7a1c0000-0000-4000-8000-00000000d1a2";
const RECORD: &str = "7a1c0000-0000-4000-8000-00000000d1a3";
const MISSING: &str = "7a1c0000-0000-4000-8000-00000000d1a9";
const EMBED: &str = "7a1c0000-0000-4000-8000-00000000d1a4";
const TURN: &str = "7a1c0000-0000-4000-8000-00000000d1a5";
const TOKEN: &str = "OPENMATES_DATA_CHAT_RECOVERY_OUTPUT_READS_TOKEN";

async fn verify(parity: &Parity, operation: &str, data: Value, status: u16) {
    let legacy = parity
        .directus(
            "/chat-recovery-transaction",
            &json!({"operation": operation, "data": data}),
        )
        .await;
    let rust = parity
        .rust(
            &format!("/internal/v1/chat-recovery-output-reads/{operation}"),
            TOKEN,
            &data,
        )
        .await;
    assert_same(operation, &legacy, &rust, status);
}

fn replay(record: &str) -> Value {
    json!({"protocol_version": 1, "record_id": record, "hashed_user_id": OWNER,
           "preflight_id": PREFLIGHT, "root_chat_id": CHAT, "target_chat_id": CHAT,
           "subject_id": EMBED, "output_kind": "embed", "output_version": 1,
           "content_commitment": COMMIT})
}

fn slot(embed: &str) -> Value {
    json!({"source": "legacy", "record_id": MISSING, "embed_id": embed, "output_version": 1,
           "target_chat_id": CHAT, "content_commitment": null,
           "s3_file_keys": [{"bucket": "chatfiles", "key": "k1"}]})
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn output_read_requests_without_state_match_the_extension() {
    let parity = Parity::connect().await;
    let read = json!({"protocol_version": 1, "hashed_user_id": OWNER, "device_hash": "device-1", "record_id": MISSING});
    verify(&parity, "get_pending_output", read.clone(), 404).await;
    verify(&parity, "get_output_status", read.clone(), 404).await;
    let mut bad = read.clone();
    bad["record_id"] = json!("nope");
    verify(&parity, "get_pending_output", bad, 400).await;
    let mut stale = read.clone();
    stale["protocol_version"] = json!(2);
    verify(&parity, "get_output_status", stale, 426).await;
    let list = json!({"protocol_version": 1, "hashed_user_id": OWNER, "device_hash": "device-1"});
    verify(&parity, "list_pending_outputs", list.clone(), 200).await;
    let mut half = list.clone();
    half["after_record_id"] = json!(MISSING);
    verify(&parity, "list_pending_outputs", half, 400).await;
    verify(&parity, "get_replay_output", replay(MISSING), 409).await;
    let mut short = replay(MISSING);
    short["content_commitment"] = json!("short");
    verify(&parity, "get_replay_output", short, 400).await;
    verify(
        &parity,
        "get_replay_outputs",
        json!({"protocol_version": 1, "outputs": []}),
        400,
    )
    .await;
    let mut twin = replay(MISSING);
    twin["protocol_version"] = json!(1);
    verify(
        &parity,
        "get_replay_outputs",
        json!({"protocol_version": 1, "outputs": [twin.clone(), twin]}),
        400,
    )
    .await;
    let binding = json!({"protocol_version": 1, "hashed_user_id": OWNER, "target_chat_id": CHAT,
        "embed_id": EMBED, "output_version": 1, "hashed_message_id": COMMIT});
    verify(
        &parity,
        "get_legacy_output_asset_binding",
        binding.clone(),
        200,
    )
    .await;
    let mut zero = binding;
    zero["output_version"] = json!(0);
    verify(&parity, "get_legacy_output_asset_binding", zero, 400).await;
    let register = json!({"protocol_version": 1, "task_identity": COMMIT, "actor_user_id": MISSING,
        "hashed_user_id": OWNER, "root_chat_id": CHAT, "target_chat_id": CHAT,
        "root_user_message_id": "m1", "primary_message_id": "m1", "embed_id": EMBED,
        "output_version": 1, "content_commitment": COMMIT,
        "s3_file_keys": [{"bucket": "chatfiles", "key": "k1"}]});
    verify(
        &parity,
        "register_legacy_output_asset_references",
        register.clone(),
        409,
    )
    .await;
    let mut nokeys = register;
    nokeys["s3_file_keys"] = json!([{"bucket": "other", "key": "k1"}]);
    verify(
        &parity,
        "register_legacy_output_asset_references",
        nokeys,
        400,
    )
    .await;
    let inspect = json!({"protocol_version": 1, "hashed_user_id": OWNER, "embed_ids": [EMBED]});
    verify(
        &parity,
        "inspect_output_asset_references",
        inspect.clone(),
        200,
    )
    .await;
    let mut both = inspect.clone();
    both["target_chat_ids"] = json!([CHAT]);
    verify(&parity, "inspect_output_asset_references", both, 400).await;
    let mut cursor = inspect;
    cursor["after"] = json!({"source": "x"});
    verify(&parity, "inspect_output_asset_references", cursor, 400).await;
    verify(
        &parity,
        "release_output_asset_references",
        json!({"protocol_version": 1, "hashed_user_id": OWNER, "slots": [slot(EMBED)]}),
        200,
    )
    .await;
    verify(
        &parity,
        "release_output_asset_references",
        json!({"protocol_version": 1, "hashed_user_id": OWNER, "slots": [slot(EMBED), slot(EMBED)]}),
        400,
    )
    .await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn pending_output_is_listed_read_and_scoped_to_its_owner() {
    let parity = Parity::connect().await;
    parity
        .exec(&format!(
            "INSERT INTO chats (id, hashed_user_id, messages_v, metadata_v) VALUES ('{CHAT}', '{OWNER}', 3, 1);
             INSERT INTO chat_turn_preflights (id, chat_id, hashed_user_id, user_message_id, state, prepared_at, turn_id, device_hash)
             VALUES ('{PREFLIGHT}', '{CHAT}', '{OWNER}', 'rust-parity-output-reads', 'RUNNING', now(), '{TURN}', 'device-1');
             INSERT INTO chat_recovery_outputs (id, hashed_user_id, root_chat_id, target_chat_id, turn_id, preflight_id,
               subject_id, output_kind, output_version, chat_key_version, sealed_payload, sealed_payload_digest,
               payload_storage, payload_size_bytes, state, created_at, content_commitment)
             VALUES ('{RECORD}', '{OWNER}', '{CHAT}', '{CHAT}', '{TURN}', '{PREFLIGHT}', '{EMBED}', 'message', 1, 1,
               'sealed', '{COMMIT}', 'inline', 6, 'PENDING', '2026-01-02 03:04:05.678', '{COMMIT}');"
        ))
        .await;
    let read = json!({"protocol_version": 1, "hashed_user_id": OWNER, "device_hash": "device-1", "record_id": RECORD});
    verify(&parity, "get_pending_output", read.clone(), 200).await;
    verify(&parity, "get_output_status", read.clone(), 200).await;
    let mut peer = read;
    peer["hashed_user_id"] = json!(PEER);
    verify(&parity, "get_pending_output", peer, 404).await;
    let list = json!({"protocol_version": 1, "hashed_user_id": OWNER, "device_hash": "device-1"});
    verify(&parity, "list_pending_outputs", list.clone(), 200).await;
    let mut after = list;
    after["after_created_at"] = json!("2026-01-02T03:04:05.678Z");
    after["after_record_id"] = json!(RECORD);
    verify(&parity, "list_pending_outputs", after, 200).await;
    let mut present = replay(RECORD);
    present["output_kind"] = json!("message");
    verify(&parity, "get_replay_output", present, 200).await;
    parity
        .exec(&format!(
            "DELETE FROM chat_recovery_outputs WHERE id = '{RECORD}';
             DELETE FROM chat_turn_preflights WHERE id = '{PREFLIGHT}'; DELETE FROM chats WHERE id = '{CHAT}';"
        ))
        .await;
}
