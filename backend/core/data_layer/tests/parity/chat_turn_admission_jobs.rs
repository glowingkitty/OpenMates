//! Chat turn admission jobs parity: `create_sealed_job`, `invalidate_deletion` and
//! `invalidate_rewind` answer and write the same rows on the Rust data layer as in the pinned
//! extension. Named deviation: row timestamps and the operational event id come from the
//! database, so rows are compared without them.

use serde_json::{Value, json};

use crate::support::Parity;

const OWNER: &str = "5555555555555555555555555555555555555555555555555555555555555555";
const CHAT: &str = "7a1c0000-0000-4000-8000-0000000f0001";
const TURN: &str = "7a1c0000-0000-4000-8000-0000000f0002";
const PREFLIGHT: &str = "7a1c0000-0000-4000-8000-0000000f0003";
const TASK: &str = "7a1c0000-0000-4000-8000-0000000f0004";
const JOB: &str = "7a1c0000-0000-4000-8000-0000000f0005";
const TOKEN: &str = "OPENMATES_DATA_CHAT_TURN_ADMISSION_TOKEN";

/// A syntactically valid sealed envelope (zero bytes of the required lengths).
fn payload() -> String {
    format!(
        r#"{{"v":1,"epk":"{}","nonce":"{}","ciphertext":"{}"}}"#,
        "A".repeat(43),
        "A".repeat(16),
        "A".repeat(43)
    )
}

fn job_body() -> Value {
    json!({
        "protocol_version": 1, "job_id": JOB, "hashed_user_id": OWNER, "chat_id": CHAT,
        "turn_id": TURN, "preflight_id": PREFLIGHT, "inference_task_id": TASK,
        "assistant_message_id": "parity-assistant-message", "chat_key_version": 1,
        "sealed_payload": payload()
    })
}

const CHAT_ROW: &str = "INSERT INTO chats (id, hashed_user_id, encrypted_chat_key, messages_v, title_v, metadata_v, created_at, updated_at)
    VALUES ('7a1c0000-0000-4000-8000-0000000f0001', '5555555555555555555555555555555555555555555555555555555555555555', 'wrapped', 0, 0, 0, 1700000000, 1700000000);";

fn running_preflight() -> String {
    format!(
        "{CHAT_ROW}
         INSERT INTO chat_turn_preflights (id, hashed_user_id, chat_id, turn_id, inference_task_id, chat_key_version, state)
         VALUES ('{PREFLIGHT}', '{OWNER}', '{CHAT}', '{TURN}', '{TASK}', 1, 'RUNNING');"
    )
}

async fn clear(parity: &Parity) {
    parity
        .exec(&format!(
            "DELETE FROM chat_completion_recovery_jobs WHERE chat_id = '{CHAT}' OR hashed_user_id = '{OWNER}';
             DELETE FROM chat_inference_outbox WHERE chat_id = '{CHAT}';
             DELETE FROM chat_turn_preflights WHERE chat_id = '{CHAT}' OR hashed_user_id = '{OWNER}';
             DELETE FROM chat_recovery_chat_deletion_fences WHERE hashed_user_id = '{OWNER}';
             DELETE FROM chat_recovery_account_fences WHERE id = '{OWNER}';
             DELETE FROM chat_call_cleanup_candidates WHERE hashed_user_id = '{OWNER}';
             DELETE FROM chats WHERE id = '{CHAT}';"
        ))
        .await;
}

async fn send(parity: &Parity, operation: &str, data: &Value, directus: bool) -> Value {
    let reply = if directus {
        parity
            .directus(
                "/chat-recovery-transaction",
                &json!({"operation": operation, "data": data}),
            )
            .await
    } else {
        parity
            .rust(
                &format!("/internal/v1/chat-turn-admission/{operation}"),
                TOKEN,
                data,
            )
            .await
    };
    json!({"status": reply.status, "body": reply.body})
}

/// Removes the clock-derived reply field.
fn structural(mut reply: Value) -> Value {
    if let Some(data) = reply["body"]["data"].as_object_mut() {
        if data.contains_key("expires_at") {
            data.insert("expires_at".into(), json!("<clock>"));
        }
    }
    reply
}

async fn rows(parity: &Parity) -> Value {
    json!({
        "chats": parity.rows(&format!("SELECT * FROM chats WHERE id = '{CHAT}'")).await,
        "jobs": parity.rows(&format!("SELECT to_jsonb(j) - ARRAY['created_at','expires_at','invalidated_at'] AS j FROM chat_completion_recovery_jobs j WHERE hashed_user_id = '{OWNER}' ORDER BY id")).await,
        "preflights": parity.rows(&format!("SELECT to_jsonb(p) AS p FROM chat_turn_preflights p WHERE hashed_user_id = '{OWNER}'")).await,
        "fences": parity.rows(&format!("SELECT to_jsonb(f) - 'fenced_at' AS f FROM chat_recovery_chat_deletion_fences f WHERE hashed_user_id = '{OWNER}' ORDER BY id")).await,
        "account_fences": parity.rows(&format!("SELECT id FROM chat_recovery_account_fences WHERE id = '{OWNER}'")).await,
    })
}

/// Runs one case on both stacks from a clean fixture and compares replies and rows.
async fn twin(
    parity: &Parity,
    case: &str,
    setup: &str,
    operation: &str,
    data: &Value,
    status: u16,
) {
    clear(parity).await;
    parity.exec(setup).await;
    let legacy = send(parity, operation, data, true).await;
    let legacy_rows = rows(parity).await;
    clear(parity).await;
    parity.exec(setup).await;
    let rust = send(parity, operation, data, false).await;
    let rust_rows = rows(parity).await;
    assert_eq!(
        structural(legacy.clone()),
        structural(rust),
        "{case}: replies differ"
    );
    assert_eq!(
        legacy["status"],
        json!(status),
        "{case}: status, body {legacy}"
    );
    assert_eq!(legacy_rows, rust_rows, "{case}: rows differ");
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn sealed_job_creation_matches_the_extension() {
    let parity = Parity::connect().await;
    let setup = running_preflight();
    twin(
        &parity,
        "created",
        &setup,
        "create_sealed_job",
        &job_body(),
        200,
    )
    .await;
    twin(
        &parity,
        "no preflight",
        CHAT_ROW,
        "create_sealed_job",
        &job_body(),
        409,
    )
    .await;
    let mut bad_payload = job_body();
    bad_payload["sealed_payload"] = json!(payload().replace("\"v\":1", "\"v\":2"));
    twin(
        &parity,
        "bad envelope version",
        &setup,
        "create_sealed_job",
        &bad_payload,
        400,
    )
    .await;
    let mut duplicate = job_body();
    duplicate["sealed_payload"] = json!(payload().replace("\"v\":1,", "\"v\":1,\"v\":1,"));
    twin(
        &parity,
        "duplicate field",
        &setup,
        "create_sealed_job",
        &duplicate,
        400,
    )
    .await;
    let mut padded = job_body();
    padded["sealed_payload"] =
        json!(payload().replace(&"A".repeat(16), &format!("{}==", "A".repeat(14))));
    twin(
        &parity,
        "padded nonce",
        &setup,
        "create_sealed_job",
        &padded,
        400,
    )
    .await;
    let mut owner = job_body();
    owner["hashed_user_id"] = json!("");
    twin(
        &parity,
        "bad owner",
        &setup,
        "create_sealed_job",
        &owner,
        400,
    )
    .await;
    let mut unknown = job_body();
    unknown["extra"] = json!(1);
    twin(
        &parity,
        "unknown field",
        &setup,
        "create_sealed_job",
        &unknown,
        400,
    )
    .await;
    let mut stale = job_body();
    stale["protocol_version"] = json!(2);
    twin(
        &parity,
        "stale protocol",
        &setup,
        "create_sealed_job",
        &stale,
        426,
    )
    .await;
    let mut version = job_body();
    version["chat_key_version"] = json!(2);
    twin(
        &parity,
        "key version mismatch",
        &setup,
        "create_sealed_job",
        &version,
        409,
    )
    .await;
    let fenced = format!(
        "{setup} INSERT INTO chat_recovery_account_fences (id, fenced_at) VALUES ('{OWNER}', now());"
    );
    twin(
        &parity,
        "account fenced",
        &fenced,
        "create_sealed_job",
        &job_body(),
        409,
    )
    .await;
    // Replay of the same job answers the stored job; a changed payload is a mismatch.
    for directus in [true, false] {
        clear(&parity).await;
        parity.exec(&setup).await;
        let first = send(&parity, "create_sealed_job", &job_body(), directus).await;
        let again = send(&parity, "create_sealed_job", &job_body(), directus).await;
        assert_eq!(first, again, "replay answers the stored job");
        let mut changed = job_body();
        changed["sealed_payload"] = json!(format!(
            r#"{{"v":1,"epk":"{}","nonce":"{}","ciphertext":"{}Q"}}"#,
            "A".repeat(43),
            "A".repeat(16),
            "A".repeat(42)
        ));
        let refused = send(&parity, "create_sealed_job", &changed, directus).await;
        assert_eq!(refused["status"], json!(409), "changed payload is refused");
    }
    clear(&parity).await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn invalidation_matches_the_extension() {
    let parity = Parity::connect().await;
    let setup = format!(
        "{} INSERT INTO chat_completion_recovery_jobs (id, hashed_user_id, chat_id, turn_id, preflight_id, inference_task_id,
             assistant_message_id, chat_key_version, sealed_payload, sealed_payload_digest, state, lease_generation,
             lease_holder_hash, created_at, expires_at)
         VALUES ('{JOB}', '{OWNER}', '{CHAT}', '{TURN}', '{PREFLIGHT}', '{TASK}', 'm', 1, 'p', 'd', 'LEASED', 3,
             'device-one', now(), now() + interval '1 day');",
        running_preflight()
    );
    let rewind = json!({"protocol_version": 1, "hashed_user_id": OWNER, "chat_id": CHAT});
    twin(&parity, "rewind", &setup, "invalidate_rewind", &rewind, 200).await;
    twin(
        &parity,
        "rewind without chat",
        "",
        "invalidate_rewind",
        &rewind,
        404,
    )
    .await;
    let mut foreign = rewind.clone();
    foreign["hashed_user_id"] = json!(HEX);
    twin(
        &parity,
        "rewind foreign owner",
        &setup,
        "invalidate_rewind",
        &foreign,
        404,
    )
    .await;
    let fence = format!(
        "{setup} INSERT INTO chat_recovery_chat_deletion_fences (id, hashed_user_id, chat_id, scope, fenced_at) VALUES ('{CHAT}', '{OWNER}', '{CHAT}', 'chat', now());"
    );
    twin(
        &parity,
        "rewind fenced chat",
        &fence,
        "invalidate_rewind",
        &rewind,
        404,
    )
    .await;

    let scope = |scope: &str| json!({"protocol_version": 1, "hashed_user_id": OWNER, "scope": scope, "chat_id": CHAT});
    twin(
        &parity,
        "delete chat",
        &setup,
        "invalidate_deletion",
        &scope("chat"),
        200,
    )
    .await;
    twin(
        &parity,
        "delete chat twice",
        &fence,
        "invalidate_deletion",
        &scope("chat"),
        200,
    )
    .await;
    twin(
        &parity,
        "delete missing chat",
        "",
        "invalidate_deletion",
        &scope("chat"),
        404,
    )
    .await;
    twin(
        &parity,
        "delete bad scope",
        &setup,
        "invalidate_deletion",
        &scope("team"),
        400,
    )
    .await;
    let mut no_chat = scope("chat");
    no_chat
        .as_object_mut()
        .map(|fields| fields.remove("chat_id"));
    twin(
        &parity,
        "delete without chat id",
        &setup,
        "invalidate_deletion",
        &no_chat,
        400,
    )
    .await;
    twin(
        &parity,
        "delete account",
        &setup,
        "invalidate_deletion",
        &scope("account"),
        200,
    )
    .await;
    let mut device = scope("device");
    device["device_hash"] = json!("device-one");
    twin(
        &parity,
        "delete device leases",
        &setup,
        "invalidate_deletion",
        &device,
        200,
    )
    .await;
    let mut message = scope("message");
    message["message_id"] = json!("parity-message");
    twin(
        &parity,
        "delete message",
        &setup,
        "invalidate_deletion",
        &message,
        200,
    )
    .await;
    let after_a_message = format!(
        "{setup}
         INSERT INTO chat_recovery_chat_deletion_fences (id, hashed_user_id, chat_id, scope, hashed_message_id, fenced_at)
         VALUES ('7a1c0000-0000-4000-8000-0000000f0009', '{OWNER}', '{CHAT}', 'message', '{HEX}', now());"
    );
    for (case, body) in [
        ("delete second message", &message),
        ("delete chat after a message", &scope("chat")),
    ] {
        twin(
            &parity,
            case,
            &after_a_message,
            "invalidate_deletion",
            body,
            200,
        )
        .await;
    }
    twin(
        &parity,
        "delete message of missing chat",
        "",
        "invalidate_deletion",
        &message,
        404,
    )
    .await;
    let mut cleanup = scope("chat");
    cleanup["empty_call_cleanup"] = json!({"cleanup_attempt_id": TASK, "expected_messages_v": 0, "call_id": null,
        "lifecycle_message_ids": []});
    twin(
        &parity,
        "cleanup without candidate",
        &setup,
        "invalidate_deletion",
        &cleanup,
        409,
    )
    .await;
    clear(&parity).await;
}

const HEX: &str = "6666666666666666666666666666666666666666666666666666666666666666";
