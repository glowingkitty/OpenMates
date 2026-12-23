//! Chat turn admission parity: `prepare_preflight` and `prepare_personal_voice_preflight`
//! answer and write the same rows on the Rust data layer as in the pinned extension.
//! Named deviation: preflight and message ids and the prepared/expiry clock come from the
//! database, so replies and rows are compared with those fields removed.

use serde_json::{Value, json};

use crate::support::{Parity, assert_same};

const OWNER: &str = "5555555555555555555555555555555555555555555555555555555555555555";
const CHAT: &str = "7a1c0000-0000-4000-8000-0000000e0001";
const TURN: &str = "7a1c0000-0000-4000-8000-0000000e0002";
const MESSAGE: &str = "parity-turn-admission-message";
const TOKEN: &str = "OPENMATES_DATA_CHAT_TURN_ADMISSION_TOKEN";
const KEY: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const WRAPPED: &str = "wrapped-chat-key-for-parity";
const HEX: &str = "6666666666666666666666666666666666666666666666666666666666666666";

fn body(expected: i64, with_metadata: bool) -> Value {
    let mut body = json!({
        "protocol_version": 1, "hashed_user_id": OWNER, "chat_id": CHAT, "turn_id": TURN,
        "user_message_id": MESSAGE, "device_hash": "device", "chat_key_version": 1,
        "wrapped_chat_key": WRAPPED, "recovery_public_key": KEY, "inference_commitment": HEX,
        "commitment_version": 1, "expected_messages_v": expected,
        "encrypted_user_message": {
            "client_message_id": MESSAGE, "chat_id": CHAT, "hashed_user_id": OWNER,
            "encrypted_content": "OMMSG.parity", "role": "user",
            "created_at": 1700000000, "updated_at": 1700000000
        }
    });
    if with_metadata {
        body["encrypted_chat_metadata"] = json!({
            "encrypted_title": "OMTITLE.parity", "encrypted_chat_key": WRAPPED,
            "created_at": 1700000000, "updated_at": 1700000000
        });
    }
    body
}

async fn clear(parity: &Parity) {
    parity
        .exec(&format!(
            "DELETE FROM messages WHERE chat_id = '{CHAT}';
             DELETE FROM chat_turn_preflights WHERE chat_id = '{CHAT}';
             DELETE FROM chats WHERE id = '{CHAT}';
             INSERT INTO chat_recovery_protocol_state (id, protocol_epoch, sends_paused, legacy_in_flight,
                 active_legacy_tasks, legacy_task_lifecycle)
               VALUES ('chat-recovery', 0, false, 0, '[]', '[]')
               ON CONFLICT (id) DO UPDATE SET protocol_epoch = 0, sends_paused = false, legacy_in_flight = 0,
                 active_legacy_tasks = '[]', legacy_task_lifecycle = '[]';"
        ))
        .await;
}

async fn set_epoch(parity: &Parity, epoch: i32) {
    parity
        .exec(&format!(
            "UPDATE chat_recovery_protocol_state SET protocol_epoch = {epoch} WHERE id = 'chat-recovery'"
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

/// Removes ids, clock fields and the reply's database-generated preflight id.
fn structural(mut reply: Value) -> Value {
    if let Some(data) = reply["body"]["data"].as_object_mut() {
        if data.contains_key("preflight_id") {
            data.insert("preflight_id".into(), json!("<id>"));
        }
    }
    reply
}

async fn rows(parity: &Parity) -> Value {
    json!({
        // Both stacks stamp these two columns with the current second, and the two runs can
        // straddle a second boundary; a fresh stamp compares as "now", a fixture value exactly.
        "chats": parity.rows(&format!(
            "SELECT to_jsonb(c) || (SELECT coalesce(jsonb_object_agg(k, CASE
                     WHEN jsonb_typeof(to_jsonb(c) -> k) = 'number'
                      AND abs(extract(epoch FROM now()) - (to_jsonb(c) ->> k)::numeric) < 120
                     THEN '\"now\"'::jsonb ELSE to_jsonb(c) -> k END), '{{}}'::jsonb)
                   FROM unnest(ARRAY['updated_at', 'last_edited_overall_timestamp']) AS k
                   WHERE to_jsonb(c) ? k) AS c
             FROM chats c WHERE id = '{CHAT}'"
        )).await,
        "messages": parity.rows(&format!("SELECT to_jsonb(m) - 'id' AS m FROM messages m WHERE chat_id = '{CHAT}'")).await,
        "preflights": parity.rows(&format!("SELECT to_jsonb(p) - ARRAY['id','prepared_at','expires_at'] AS p FROM chat_turn_preflights p WHERE chat_id = '{CHAT}'")).await,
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
async fn preflight_refusals_match_the_extension() {
    let parity = Parity::connect().await;
    for operation in ["prepare_preflight", "prepare_personal_voice_preflight"] {
        let mut bad_key = body(0, true);
        bad_key["recovery_public_key"] = json!("short");
        twin(&parity, "bad recovery key", "", operation, &bad_key, 400).await;
        let mut bad_owner = body(0, true);
        bad_owner["hashed_user_id"] = json!("");
        twin(&parity, "bad owner", "", operation, &bad_owner, 400).await;
        let mut stale = body(0, true);
        stale["protocol_version"] = json!(2);
        twin(&parity, "stale protocol", "", operation, &stale, 426).await;
        let mut mismatch = body(0, true);
        mismatch["encrypted_user_message"]["role"] = json!("assistant");
        twin(&parity, "identity mismatch", "", operation, &mismatch, 409).await;
        let mut unknown = body(0, true);
        unknown["extra"] = json!(1);
        twin(&parity, "unknown field", "", operation, &unknown, 400).await;
        let mut wrong_key = body(0, true);
        wrong_key["encrypted_chat_metadata"]["encrypted_chat_key"] = json!("other");
        twin(&parity, "key mismatch", "", operation, &wrong_key, 409).await;
    }
    twin(
        &parity,
        "new chat needs metadata",
        "",
        "prepare_preflight",
        &body(0, false),
        404,
    )
    .await;
    twin(
        &parity,
        "stale expected version",
        "",
        "prepare_preflight",
        &body(3, true),
        409,
    )
    .await;
    let mut team = body(0, true);
    team["hashed_team_id"] = json!(HEX);
    twin(
        &parity,
        "voice refuses team",
        "",
        "prepare_personal_voice_preflight",
        &team,
        404,
    )
    .await;
    twin(
        &parity,
        "voice without chat",
        "",
        "prepare_personal_voice_preflight",
        &body(0, false),
        200,
    )
    .await;
    clear(&parity).await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn preflight_success_and_replay_match_the_extension() {
    let parity = Parity::connect().await;
    twin(
        &parity,
        "new personal chat",
        "",
        "prepare_preflight",
        &body(0, true),
        200,
    )
    .await;
    let shell = format!(
        "INSERT INTO chats (id, hashed_user_id, encrypted_chat_key, messages_v, title_v, metadata_v, created_at, updated_at)
         VALUES ('{CHAT}', '{OWNER}', '{WRAPPED}', 0, 0, 0, 1700000000, 1700000000);"
    );
    twin(
        &parity,
        "existing shell chat",
        &shell,
        "prepare_preflight",
        &body(0, true),
        200,
    )
    .await;
    twin(
        &parity,
        "shell without metadata",
        &shell,
        "prepare_preflight",
        &body(0, false),
        200,
    )
    .await;
    // Replay: the same turn twice answers the stored preflight; a changed commitment is refused.
    // The extension answers a new preflight from the inserted values (no task, billing or outbox
    // id keys) and a replay from the stored row (those keys as null), so the first answer is
    // compared without null fields; the replays of both backends must match exactly.
    let mut replays = Vec::new();
    for directus in [true, false] {
        clear(&parity).await;
        let first = send(&parity, "prepare_preflight", &body(0, true), directus).await;
        let mut again = send(&parity, "prepare_preflight", &body(0, true), directus).await;
        assert_eq!(
            without_nulls(&first),
            without_nulls(&again),
            "replay answers the stored preflight"
        );
        let mut changed = body(0, true);
        changed["inference_commitment"] = json!(OWNER);
        let refused = send(&parity, "prepare_preflight", &changed, directus).await;
        assert_eq!(refused["status"], json!(409));
        again["body"]["data"]["preflight_id"] = json!("<id>");
        replays.push(again);
    }
    assert_eq!(replays[0], replays[1], "replays match the extension");
    // Voice: protocol epoch 0 falls back without writes; epoch 1 admits an existing chat.
    clear(&parity).await;
    parity.exec(&shell).await;
    let fallback = send(
        &parity,
        "prepare_personal_voice_preflight",
        &body(0, false),
        false,
    )
    .await;
    assert_eq!(fallback["body"]["data"], json!({"atomic_fallback": true}));
    twin(
        &parity,
        "voice epoch 0",
        &shell,
        "prepare_personal_voice_preflight",
        &body(0, false),
        200,
    )
    .await;
    clear(&parity).await;
    parity.exec(&shell).await;
    set_epoch(&parity, 1).await;
    let legacy = send(
        &parity,
        "prepare_personal_voice_preflight",
        &body(0, false),
        true,
    )
    .await;
    clear(&parity).await;
    parity.exec(&shell).await;
    set_epoch(&parity, 1).await;
    let rust = send(
        &parity,
        "prepare_personal_voice_preflight",
        &body(0, false),
        false,
    )
    .await;
    assert_eq!(structural(legacy.clone()), structural(rust));
    assert_eq!(legacy["status"], json!(200));
    clear(&parity).await;
    let _ = assert_same;
}

/// A reply with every null field removed, for comparing an answer built from inserted values
/// with one read back from the stored row.
fn without_nulls(value: &Value) -> Value {
    match value {
        Value::Object(map) => Value::Object(
            map.iter()
                .filter(|(_, field)| !field.is_null())
                .map(|(key, field)| (key.clone(), without_nulls(field)))
                .collect(),
        ),
        other => other.clone(),
    }
}
