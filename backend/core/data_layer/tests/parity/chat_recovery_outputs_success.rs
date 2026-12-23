//! Recovery output writes, success paths: Directus and Rust run the same operation flow on twin
//! fixtures (clean fixture, Directus, rows, clean fixture, Rust, rows) and the replies and the
//! STORED rows must match: recovery output rows (state, canonical digest, payload digest),
//! messages (without the generated id), chats, preflights and recovery jobs. The digest columns
//! are the point: the Rust service computes `_ciphertext_digest`/`_canonical_digest` from its own
//! stable JSON text and must reproduce the extension's `stableJson`/`JSON.stringify` bytes.
//!
//! Named deviations: clock-derived columns (`created_at` of outputs, `acknowledged_at`, lease and
//! terminal timestamps, `updated_at` stamps) and the generated message id are excluded. Request
//! key order cannot be varied here (`serde_json` sorts object keys on both sides), so key order
//! is covered by the digest of the nested content only.
//! Not covered: `mark_child_result_delivered` and `mark_child_parent_consumed` success (they need
//! a sub-chat orchestration, batch and child fixture); their refusals are in the sibling file.

use serde_json::{Value, json};

use crate::support::Parity;

const OWNER: &str = "5555555555555555555555555555555555555555555555555555555555555555";
const CHAT: &str = "7a1c0000-0000-4000-8000-0000000e0001";
const TURN: &str = "7a1c0000-0000-4000-8000-0000000e0002";
const PREFLIGHT: &str = "7a1c0000-0000-4000-8000-0000000e0003";
const TASK: &str = "7a1c0000-0000-4000-8000-0000000e0004";
const JOB: &str = "7a1c0000-0000-4000-8000-0000000e0005";
const CHECKPOINT: &str = "7a1c0000-0000-4000-8000-0000000e0006";
const TOKEN: &str = "OPENMATES_DATA_CHAT_RECOVERY_OUTPUTS_TOKEN";

fn record(n: u32) -> String {
    format!("7a1c0000-0000-4000-8000-0000000e01{n:02}")
}

/// A syntactically valid sealed envelope (zero bytes of the required lengths).
fn payload() -> String {
    format!(
        r#"{{"v":2,"epk":"{}","nonce":"{}","ciphertext":"{}"}}"#,
        "A".repeat(43),
        "A".repeat(16),
        "A".repeat(43)
    )
}

fn output(n: u32, kind: &str, subject: &str, role: Option<&str>) -> Value {
    let mut body = json!({
        "protocol_version": 1, "record_id": record(n), "hashed_user_id": OWNER,
        "root_chat_id": CHAT, "target_chat_id": CHAT, "turn_id": TURN,
        "preflight_id": PREFLIGHT, "inference_task_id": TASK, "subject_id": subject,
        "output_kind": kind, "output_version": 1, "chat_key_version": 1,
        "sealed_payload": payload()
    });
    if let Some(role) = role {
        body["message_role"] = json!(role);
    }
    body
}

fn message(id: &str, role: &str, content: &str, extra: Value) -> Value {
    let mut body = json!({
        "client_message_id": id, "chat_id": CHAT, "hashed_user_id": OWNER,
        "encrypted_content": content, "role": role, "created_at": 1700000000, "updated_at": 1700000001
    });
    if let (Some(target), Some(source)) = (body.as_object_mut(), extra.as_object()) {
        for (key, value) in source {
            target.insert(key.clone(), value.clone());
        }
    }
    body
}

fn persist(n: u32, expected: u32, key: &str, message: Value) -> Value {
    json!({"protocol_version": 1, "hashed_user_id": OWNER, "device_hash": "d",
        "record_id": record(n), "expected_messages_v": expected, key: message})
}

/// One chat and its running preflight. Preflight times are millisecond precision, as both
/// backends write them: the extension reads them back as JavaScript Dates (milliseconds), so a
/// microsecond time would make the preflight look newer than itself and supersede its output.
fn base_setup() -> String {
    format!(
        "INSERT INTO chats (id, hashed_user_id, encrypted_chat_key, messages_v, title_v, metadata_v, created_at, updated_at)
           VALUES ('{CHAT}', '{OWNER}', 'wrapped', 0, 0, 0, 1700000000, 1700000000);
         INSERT INTO chat_turn_preflights (id, hashed_user_id, chat_id, turn_id, user_message_id, device_hash,
             chat_key_version, wrapped_chat_key, recovery_public_key, encrypted_user_digest, inference_commitment,
             commitment_version, expected_messages_v, committed_messages_v, state, inference_task_id,
             prepared_at, running_at, expires_at)
           VALUES ('{PREFLIGHT}', '{OWNER}', '{CHAT}', '{TURN}', 'parity-output-user', 'd', 1, 'wrapped',
             'recovery-public-key', 'digest', 'commitment', 1, 0, 0, 'RUNNING', '{TASK}',
             date_trunc('milliseconds', now()), date_trunc('milliseconds', now()),
             date_trunc('milliseconds', now()) + interval '1 day');"
    )
}

fn job_setup() -> String {
    format!(
        "INSERT INTO chat_completion_recovery_jobs (id, hashed_user_id, chat_id, turn_id, preflight_id,
             inference_task_id, assistant_message_id, chat_key_version, state, sealed_payload, created_at,
             lease_generation, lease_holder_hash, lease_token_digest, lease_expires_at)
           VALUES ('{JOB}', '{OWNER}', '{CHAT}', '{TURN}', '{PREFLIGHT}', '{TASK}', 'parity-terminal-assistant',
             1, 'LEASED', 'opaque-sealed-payload', now(), 1, 'd',
             encode(sha256(convert_to('t', 'UTF8')), 'hex'), now() + interval '1 hour');"
    )
}

async fn clear(parity: &Parity) {
    parity
        .exec(&format!(
            "DELETE FROM chat_recovery_outputs WHERE hashed_user_id = '{OWNER}';
             DELETE FROM chat_compression_checkpoints WHERE hashed_user_id = '{OWNER}';
             DELETE FROM chat_completion_recovery_jobs WHERE hashed_user_id = '{OWNER}';
             DELETE FROM messages WHERE chat_id = '{CHAT}';
             DELETE FROM chat_turn_preflights WHERE hashed_user_id = '{OWNER}';
             DELETE FROM chat_recovery_chat_deletion_fences WHERE hashed_user_id = '{OWNER}';
             DELETE FROM chat_recovery_account_fences WHERE id = '{OWNER}';
             DELETE FROM chats WHERE id = '{CHAT}';"
        ))
        .await;
}

/// Drops clock-derived reply fields so both stacks compare structurally.
fn mask(value: &mut Value) {
    match value {
        Value::Object(map) => {
            for (key, item) in map.iter_mut() {
                if key == "writer_lease_until" {
                    *item = json!("<clock>");
                } else {
                    mask(item);
                }
            }
        }
        Value::Array(items) => items.iter_mut().for_each(mask),
        _ => {}
    }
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
                &format!("/internal/v1/chat-recovery-outputs/{operation}"),
                TOKEN,
                data,
            )
            .await
    };
    let mut body = reply.body;
    mask(&mut body);
    json!({"status": reply.status, "body": body})
}

/// Stored state after a flow: outputs (with digests), messages, chats, preflights, jobs.
/// Preflight times the fixture sets with now() differ per backend run, so they are left out.
async fn stored(parity: &Parity) -> Value {
    json!({
        "outputs": parity.rows(&format!("SELECT to_jsonb(o) - ARRAY['created_at','acknowledged_at','writer_lease_until','updated_at'] AS o, o.acknowledged_at IS NOT NULL AS acknowledged FROM chat_recovery_outputs o WHERE o.hashed_user_id = '{OWNER}' ORDER BY o.id")).await,
        "messages": parity.rows(&format!("SELECT to_jsonb(m) - ARRAY['id','date_created','date_updated'] AS m FROM messages m WHERE m.chat_id = '{CHAT}' ORDER BY m.client_message_id")).await,
        "chats": parity.rows(&format!("SELECT to_jsonb(c) - ARRAY['updated_at','last_edited_overall_timestamp'] AS c FROM chats c WHERE c.id = '{CHAT}'")).await,
        "preflights": parity.rows(&format!("SELECT to_jsonb(p) - ARRAY['terminal_at','updated_at','prepared_at','running_at','expires_at'] AS p FROM chat_turn_preflights p WHERE p.hashed_user_id = '{OWNER}'")).await,
        "jobs": parity.rows(&format!("SELECT to_jsonb(j) - ARRAY['created_at','expires_at','completed_at','tombstone_expires_at','updated_at'] AS j FROM chat_completion_recovery_jobs j WHERE j.hashed_user_id = '{OWNER}'")).await,
    })
}

async fn run(
    parity: &Parity,
    setup: &str,
    steps: &[(&str, Value)],
    directus: bool,
) -> (Vec<Value>, Value) {
    clear(parity).await;
    parity.exec(setup).await;
    let mut replies = Vec::new();
    for (operation, data) in steps {
        replies.push(send(parity, operation, data, directus).await);
    }
    (replies, stored(parity).await)
}

/// Runs `steps` on both stacks from the same fixture. Returns the Directus statuses and a
/// description of any difference in replies or stored rows.
async fn twin(
    parity: &Parity,
    case: &str,
    setup: &str,
    steps: &[(&str, Value)],
) -> (Vec<u64>, Option<String>) {
    let (legacy, legacy_rows) = run(parity, setup, steps, true).await;
    let (rust, rust_rows) = run(parity, setup, steps, false).await;
    clear(parity).await;
    let statuses = legacy
        .iter()
        .map(|reply| reply["status"].as_u64().unwrap_or(0))
        .collect();
    let problem = if legacy != rust {
        Some(format!(
            "{case}: replies differ\n directus {legacy:?}\n rust    {rust:?}"
        ))
    } else if legacy_rows != rust_rows {
        Some(format!(
            "{case}: stored rows differ\n directus {legacy_rows}\n rust    {rust_rows}"
        ))
    } else {
        None
    };
    (statuses, problem)
}

fn expect(case: &str, statuses: &[u64], want: &[u64]) {
    assert_eq!(statuses, want, "{case}: unexpected statuses");
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn create_prepare_and_batch_outputs_store_identical_rows() {
    let parity = Parity::connect().await;
    let setup = base_setup();
    let single = output(1, "message", "parity-output-assistant", None);
    let (statuses, problem) = twin(
        &parity,
        "create twice",
        &setup,
        &[
            ("create_sealed_output", single.clone()),
            ("create_sealed_output", single),
        ],
    )
    .await;
    expect("create twice", &statuses, &[200, 200]);
    assert_eq!(problem, None);

    let batch = json!({"protocol_version": 1, "outputs": [
        output(2, "message", "parity-batch-user", Some("user")),
        output(3, "summary", "parity-batch-summary", None)]});
    let (statuses, problem) = twin(
        &parity,
        "batch",
        &setup,
        &[
            ("create_sealed_outputs", batch.clone()),
            ("create_sealed_outputs", batch),
        ],
    )
    .await;
    expect("batch", &statuses, &[200, 200]);
    assert_eq!(problem, None);

    // Large outputs go to object storage: prepare reserves, create with regions publishes.
    let key = format!("chat-recovery/v2/ab/{}/{}.json", record(4), "c".repeat(64));
    let mut prepare = output(4, "message", "parity-large-assistant", None);
    if let Some(fields) = prepare.as_object_mut() {
        fields.remove("sealed_payload");
        fields.insert("payload_s3_key".into(), json!(key));
        fields.insert("payload_size_bytes".into(), json!(300_000));
        fields.insert("sealed_payload_digest".into(), json!("d".repeat(64)));
    }
    let mut publish = prepare.clone();
    publish["payload_verified_regions"] = json!(["eu-central", "eu-central", "us-east"]);
    let (_, problem) = twin(
        &parity,
        "prepare then publish",
        &setup,
        &[
            ("prepare_sealed_output", prepare.clone()),
            ("prepare_sealed_output", prepare),
            ("create_sealed_output", publish.clone()),
            ("create_sealed_output", publish),
        ],
    )
    .await;
    assert_eq!(problem, None);
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn persisted_messages_store_identical_rows_and_digests() {
    let parity = Parity::connect().await;
    let setup = base_setup();
    // Unicode, quotes, escapes and the characters JSON.stringify leaves alone, in ciphertext text.
    let content = "OMMSG.Zürich ✓ 😀 \u{2028}\u{7f} \"q\" \\ \n\t </script> {\"nested\":[1,2,{\"b\":1,\"a\":2}]}";
    let assistant = message(
        "parity-output-assistant",
        "assistant",
        content,
        json!({"encrypted_sender_name": "Ünï", "encrypted_model_name": "m", "has_thinking": true,
            "thinking_token_count": 7, "encrypted_pii_mappings": null}),
    );
    let (statuses, problem) = twin(
        &parity,
        "assistant message",
        &setup,
        &[
            (
                "create_sealed_output",
                output(1, "message", "parity-output-assistant", None),
            ),
            (
                "persist_output_message",
                persist(1, 0, "encrypted_assistant_message", assistant.clone()),
            ),
            (
                "persist_output_message",
                persist(1, 1, "encrypted_assistant_message", assistant.clone()),
            ),
            (
                "persist_output_message",
                persist(
                    1,
                    1,
                    "encrypted_assistant_message",
                    message("parity-output-assistant", "assistant", "other", json!({})),
                ),
            ),
        ],
    )
    .await;
    expect("assistant message", &statuses, &[200, 200, 200, 409]);
    assert_eq!(problem, None);

    let user = message("parity-output-user", "user", "OMMSG.user", json!({}));
    let (statuses, problem) = twin(
        &parity,
        "user message",
        &setup,
        &[
            (
                "create_sealed_output",
                output(2, "message", "parity-output-user", Some("user")),
            ),
            (
                "persist_output_message",
                persist(2, 0, "encrypted_user_message", user),
            ),
        ],
    )
    .await;
    expect("user message", &statuses, &[200, 200]);
    assert_eq!(problem, None);
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn message_digest_number_forms_match_the_extension() {
    // The extension parses `1700000000.0` to the number 1700000000 and digests `1700000000`;
    // `serde_json` keeps the float and prints `1700000000.0`. Any difference shows up as a
    // different `canonical_digest` row. 1e21 prints `1e+21` in JavaScript and `1e21` in Rust.
    let parity = Parity::connect().await;
    let setup = base_setup();
    let mut problems = Vec::new();
    let forms = [
        ("float timestamp", json!({"created_at": 1700000000.0})),
        ("float count", json!({"thinking_token_count": 3.0})),
        ("huge count", json!({"thinking_token_count": 1e21})),
        ("negative zero", json!({"thinking_token_count": -0.0})),
        ("exponent small", json!({"thinking_token_count": 1e-7})),
    ];
    for (case, extra) in forms {
        let body = message("parity-output-assistant", "assistant", "OMMSG.n", extra);
        let (_, problem) = twin(
            &parity,
            case,
            &setup,
            &[
                (
                    "create_sealed_output",
                    output(1, "message", "parity-output-assistant", None),
                ),
                (
                    "persist_output_message",
                    persist(1, 0, "encrypted_assistant_message", body),
                ),
            ],
        )
        .await;
        problems.extend(problem);
    }
    assert!(problems.is_empty(), "{}", problems.join("\n"));
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn persisted_summaries_and_checkpoints_store_identical_rows() {
    let parity = Parity::connect().await;
    let setup = base_setup();
    let summary_only = json!({"protocol_version": 1, "hashed_user_id": OWNER, "device_hash": "d",
        "record_id": record(1), "expected_metadata_v": 0, "encrypted_summary": "OMSUM.Zürich ✓ 😀"});
    let (statuses, problem) = twin(
        &parity,
        "summary only",
        &setup,
        &[
            (
                "create_sealed_output",
                output(1, "summary", "parity-summary", None),
            ),
            ("persist_output_summary", summary_only.clone()),
            ("persist_output_summary", summary_only),
        ],
    )
    .await;
    expect("summary only", &statuses, &[200, 200, 200]);
    assert_eq!(problem, None);

    let full = json!({"protocol_version": 1, "hashed_user_id": OWNER, "device_hash": "d",
        "record_id": record(1), "expected_metadata_v": 0, "encrypted_summary": "OMSUM.\u{2028}\"q\"",
        "encrypted_title": "Titel ✓ \\ </x>", "encrypted_category": "cat", "encrypted_icon": "ico",
        "source_metadata_v": 3});
    let (statuses, problem) = twin(
        &parity,
        "summary with metadata",
        &setup,
        &[
            (
                "create_sealed_output",
                output(1, "summary", "parity-summary", None),
            ),
            ("persist_output_summary", full.clone()),
            ("persist_output_summary", full),
        ],
    )
    .await;
    expect("summary with metadata", &statuses, &[200, 200, 200]);
    assert_eq!(problem, None);

    let mut float_source = json!({"protocol_version": 1, "hashed_user_id": OWNER, "device_hash": "d",
        "record_id": record(1), "expected_metadata_v": 0, "encrypted_summary": "OMSUM.s",
        "encrypted_title": "t"});
    float_source["source_metadata_v"] = json!(3.0);
    let (_, float_problem) = twin(
        &parity,
        "summary float source version",
        &setup,
        &[
            (
                "create_sealed_output",
                output(1, "summary", "parity-summary", None),
            ),
            ("persist_output_summary", float_source),
        ],
    )
    .await;

    let checkpoint_setup = format!(
        "{setup} INSERT INTO chat_compression_checkpoints (id, chat_id, hashed_user_id, encrypted_summary,
             compressed_up_to_message_id, covered_message_ids)
           VALUES ('{CHECKPOINT}', '{CHAT}', '{OWNER}', 'OMCKP.summary', 'm-9', '[\"a\",\"b\",\"c\"]');"
    );
    let ack = json!({"protocol_version": 1, "hashed_user_id": OWNER, "device_hash": "d",
        "record_id": record(2), "encrypted_summary": "OMCKP.summary", "compressed_up_to_message_id": "m-9",
        "covered_message_ids": ["a", "b", "c"]});
    let (statuses, problem) = twin(
        &parity,
        "checkpoint",
        &checkpoint_setup,
        &[
            (
                "create_sealed_output",
                output(2, "checkpoint", CHECKPOINT, None),
            ),
            ("acknowledge_output_checkpoint", ack.clone()),
            ("acknowledge_output_checkpoint", ack),
        ],
    )
    .await;
    expect("checkpoint", &statuses, &[200, 200, 200]);
    assert_eq!(problem, None);
    assert_eq!(float_problem, None);
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn terminal_and_child_marks_store_identical_rows() {
    let parity = Parity::connect().await;
    let setup = format!("{} {}", base_setup(), job_setup());
    let assistant = message(
        "parity-terminal-assistant",
        "assistant",
        "OMMSG.terminal ✓ 😀",
        json!({"encrypted_model_name": "m"}),
    );
    let terminal = json!({"protocol_version": 1, "job_id": JOB, "hashed_user_id": OWNER,
        "device_hash": "d", "lease_generation": 1, "lease_token": "t", "expected_messages_v": 0,
        "encrypted_assistant_message": assistant});
    let (statuses, problem) = twin(
        &parity,
        "persist terminal",
        &setup,
        &[
            ("persist_terminal", terminal.clone()),
            ("persist_terminal", terminal),
        ],
    )
    .await;
    expect("persist terminal", &statuses, &[200, 200]);
    assert_eq!(problem, None);

    let child = json!({"protocol_version": 1, "hashed_user_id": OWNER, "child_chat_id": CHAT});
    let parent = json!({"protocol_version": 1, "hashed_user_id": OWNER, "child_chat_id": CHAT,
        "continuation_task_id": TASK});
    let (statuses, problem) = twin(
        &parity,
        "child marks on a plain chat",
        &base_setup(),
        &[
            ("mark_child_canonical_acknowledged", child.clone()),
            ("mark_child_result_delivered", child),
            ("mark_child_parent_consumed", parent),
        ],
    )
    .await;
    expect("child marks", &statuses, &[200, 409, 409]);
    assert_eq!(problem, None);
}
