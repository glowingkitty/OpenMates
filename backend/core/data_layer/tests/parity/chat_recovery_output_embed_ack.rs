//! `acknowledge_output_embed`: Rust matches the pinned extension on request refusals, state
//! refusals (kind, digest, head, key wrappers), the idempotent replay and one success with
//! s3 promotion and producer completion. Twin fixtures are reseeded between the two runs.
//! Named deviation: timestamps (`acknowledged_at`, `completed_at`) are compared as set/unset.

use serde_json::{Value, json};

use crate::support::{Parity, assert_same};

const OWNER: &str = "5555555555555555555555555555555555555555555555555555555555555555";
const PEER: &str = "6666666666666666666666666666666666666666666666666666666666666666";
const CHAT: &str = "7a1c0000-0000-4000-8000-00000000e1a1";
const RECORD: &str = "7a1c0000-0000-4000-8000-00000000e1a2";
const EMBED: &str = "7a1c0000-0000-4000-8000-00000000e1a3";
const TURN: &str = "7a1c0000-0000-4000-8000-00000000e1a4";
const PRODUCER: &str = "7a1c0000-0000-4000-8000-00000000e1a5";
const MISSING: &str = "7a1c0000-0000-4000-8000-00000000e1a9";
const CONTENT: &str = "embed-ciphertext";
const TOKEN: &str = "OPENMATES_DATA_CHAT_RECOVERY_OUTPUTS_TOKEN";

fn request(record: &str, digest: &str) -> Value {
    json!({"protocol_version": 1, "hashed_user_id": OWNER, "device_hash": "device-1",
           "record_id": record, "canonical_digest": digest})
}

async fn content_digest(parity: &Parity) -> String {
    let rows = parity
        .rows(&format!(
            "SELECT encode(digest('{CONTENT}', 'sha256'), 'hex') AS d"
        ))
        .await;
    rows[0]["d"].as_str().expect("digest").to_owned()
}

async fn clean(parity: &Parity) {
    parity
        .exec(&format!(
            "DELETE FROM chat_recovery_outputs WHERE id = '{RECORD}';
             DELETE FROM chat_recovery_output_producers WHERE id = '{PRODUCER}';
             DELETE FROM embed_keys WHERE hashed_user_id = '{OWNER}' AND hashed_embed_id = encode(digest('{EMBED}', 'sha256'), 'hex');
             DELETE FROM embeds WHERE embed_id = '{EMBED}'; DELETE FROM chats WHERE id = '{CHAT}';"
        ))
        .await;
}

/// Seeds one PENDING embed output with its embed head, both key wrappers and a closed producer.
async fn seed(parity: &Parity) {
    clean(parity).await;
    let hashed_chat = format!("encode(digest('{CHAT}', 'sha256'), 'hex')");
    let hashed_embed = format!("encode(digest('{EMBED}', 'sha256'), 'hex')");
    parity
        .exec(&format!(
            "INSERT INTO chats (id, hashed_user_id, messages_v, metadata_v) VALUES ('{CHAT}', '{OWNER}', 3, 1);
             INSERT INTO chat_recovery_output_producers (id, hashed_user_id, state, registered_at, registration_closed_at)
             VALUES ('{PRODUCER}', '{OWNER}', 'PENDING', now(), now());
             INSERT INTO chat_recovery_outputs (id, hashed_user_id, root_chat_id, target_chat_id, turn_id,
               subject_id, output_kind, output_version, chat_key_version, sealed_payload, sealed_payload_digest,
               payload_storage, payload_size_bytes, state, created_at, producer_intent_id, producer_ordinal, s3_file_keys)
             VALUES ('{RECORD}', '{OWNER}', '{CHAT}', '{CHAT}', '{TURN}', '{EMBED}', 'embed', 1, 1, 'sealed', 'x',
               'inline', 6, 'PENDING', '2026-01-02 03:04:05.678', '{PRODUCER}', 0, '[{{\"bucket\":\"chatfiles\",\"key\":\"k1\"}}]');
             INSERT INTO embeds (id, embed_id, hashed_chat_id, hashed_user_id, encrypted_content, version_number)
             VALUES ('{RECORD}', '{EMBED}', {hashed_chat}, '{OWNER}', '{CONTENT}', 1);
             INSERT INTO embed_keys (id, hashed_embed_id, key_type, hashed_chat_id, encrypted_embed_key, hashed_user_id)
             VALUES ('7a1c0000-0000-4000-8000-00000000e1b1', {hashed_embed}, 'master', NULL, 'wrapped-master', '{OWNER}'),
                    ('7a1c0000-0000-4000-8000-00000000e1b2', {hashed_embed}, 'chat', {hashed_chat}, 'wrapped-chat', '{OWNER}');"
        ))
        .await;
}

async fn verify(parity: &Parity, data: Value, status: u16) {
    let legacy = parity
        .directus(
            "/chat-recovery-transaction",
            &json!({"operation": "acknowledge_output_embed", "data": data}),
        )
        .await;
    let rust = parity
        .rust(
            "/internal/v1/chat-recovery-outputs/acknowledge_output_embed",
            TOKEN,
            &data,
        )
        .await;
    assert_same("acknowledge_output_embed", &legacy, &rust, status);
}

async fn state(parity: &Parity) -> Value {
    json!({
        "output": parity.rows(&format!(
            "SELECT state, canonical_digest, sealed_payload IS NULL AS payload_cleared,
                    acknowledged_at IS NOT NULL AS acknowledged FROM chat_recovery_outputs WHERE id = '{RECORD}'")).await,
        "producer": parity.rows(&format!(
            "SELECT state, completed_at IS NOT NULL AS completed FROM chat_recovery_output_producers WHERE id = '{PRODUCER}'")).await,
        "embed": parity.rows(&format!(
            "SELECT s3_file_keys::text AS keys FROM embeds WHERE embed_id = '{EMBED}'")).await,
    })
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn embed_ack_requests_without_state_match_the_extension() {
    let parity = Parity::connect().await;
    clean(&parity).await;
    let digest = "a".repeat(64);
    verify(&parity, request(MISSING, &digest), 404).await;
    let mut stale = request(MISSING, &digest);
    stale["protocol_version"] = json!(2);
    verify(&parity, stale, 426).await;
    let mut unknown = request(MISSING, &digest);
    unknown["extra"] = json!(1);
    verify(&parity, unknown, 400).await;
    verify(&parity, request("nope", &digest), 400).await;
    verify(&parity, request(MISSING, "short"), 400).await;
    let mut source = request(MISSING, &digest);
    source["canonical_source"] = json!("elsewhere");
    verify(&parity, source, 400).await;
    let mut owner = request(MISSING, &digest);
    owner["hashed_user_id"] = json!("");
    verify(&parity, owner, 400).await;
    let mut device = request(MISSING, &digest);
    device
        .as_object_mut()
        .expect("object")
        .remove("device_hash");
    verify(&parity, device, 400).await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn embed_ack_state_refusals_match_the_extension() {
    let parity = Parity::connect().await;
    let good = content_digest(&parity).await;
    seed(&parity).await;
    let mut peer = request(RECORD, &good);
    peer["hashed_user_id"] = json!(PEER);
    verify(&parity, peer, 404).await;
    verify(&parity, request(RECORD, &"b".repeat(64)), 409).await;
    let mut diff = request(RECORD, &good);
    diff["canonical_source"] = json!("version_row");
    verify(&parity, diff, 409).await;
    for (change, label) in [
        (
            format!("UPDATE embeds SET version_number = 2 WHERE embed_id = '{EMBED}'"),
            "head advanced",
        ),
        (
            format!(
                "UPDATE embeds SET hashed_message_id = 'other' WHERE embed_id = '{EMBED}'; UPDATE chat_recovery_outputs SET hashed_message_id = 'mine' WHERE id = '{RECORD}'"
            ),
            "message mismatch",
        ),
        (
            format!(
                "DELETE FROM embed_keys WHERE key_type = 'chat' AND hashed_user_id = '{OWNER}' AND hashed_embed_id = encode(digest('{EMBED}', 'sha256'), 'hex')"
            ),
            "chat key missing",
        ),
        (
            format!("UPDATE embeds SET encrypted_content = NULL WHERE embed_id = '{EMBED}'"),
            "content missing",
        ),
        (
            format!("UPDATE chat_recovery_outputs SET state = 'PREPARING' WHERE id = '{RECORD}'"),
            "wrong state",
        ),
        (
            format!(
                "UPDATE chat_recovery_outputs SET output_kind = 'message' WHERE id = '{RECORD}'"
            ),
            "wrong kind",
        ),
    ] {
        seed(&parity).await;
        parity.exec(&change).await;
        let legacy = parity
            .directus(
                "/chat-recovery-transaction",
                &json!({"operation": "acknowledge_output_embed", "data": request(RECORD, &good)}),
            )
            .await;
        let rust = parity
            .rust(
                "/internal/v1/chat-recovery-outputs/acknowledge_output_embed",
                TOKEN,
                &request(RECORD, &good),
            )
            .await;
        assert_same(label, &legacy, &rust, legacy.status);
        assert_eq!(legacy.status, 409, "{label}: expected a conflict");
    }
    clean(&parity).await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn embed_ack_promotes_assets_completes_the_producer_and_replays() {
    let parity = Parity::connect().await;
    let good = content_digest(&parity).await;
    seed(&parity).await;
    let legacy = parity
        .directus(
            "/chat-recovery-transaction",
            &json!({"operation": "acknowledge_output_embed", "data": request(RECORD, &good)}),
        )
        .await;
    let legacy_state = state(&parity).await;
    seed(&parity).await;
    let rust = parity
        .rust(
            "/internal/v1/chat-recovery-outputs/acknowledge_output_embed",
            TOKEN,
            &request(RECORD, &good),
        )
        .await;
    let rust_state = state(&parity).await;
    assert_same("acknowledge_output_embed success", &legacy, &rust, 200);
    assert_eq!(legacy_state, rust_state, "stored rows differ");
    assert_eq!(rust_state["producer"][0]["state"], json!("COMPLETED"));
    assert_eq!(rust_state["output"][0]["state"], json!("ACKNOWLEDGED"));
    verify(&parity, request(RECORD, &good), 200).await;
    verify(&parity, request(RECORD, &"c".repeat(64)), 409).await;
    clean(&parity).await;
}
