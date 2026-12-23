//! Chat turn admission parity, atomic half: `admit_first_personal`, `admit_saved_personal`,
//! `enqueue_inference` and `verify_routing_admission` answer and write the same rows on the
//! Rust data layer as in the pinned extension.
//! Named deviation: preflight and message ids and the prepared/expiry/enqueue clock come from
//! the database; the stable task/billing/outbox ids derive from the random preflight id, so the
//! first-turn flow checks them against `openmates_turn_stable_uuid` of each stack's own id.

use serde_json::{Value, json};

use crate::support::Parity;

const OWNER: &str = "5555555555555555555555555555555555555555555555555555555555555555";
const CHAT: &str = "7a1c0000-0000-4000-8000-0000000f0001";
const TURN: &str = "7a1c0000-0000-4000-8000-0000000f0002";
const TASK: &str = "7a1c0000-0000-4000-8000-0000000f0011";
const BILLING: &str = "7a1c0000-0000-4000-8000-0000000f0012";
const OUTBOX: &str = "7a1c0000-0000-4000-8000-0000000f0013";
const MESSAGE: &str = "parity-turn-admit-message";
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

fn enqueue_body(preflight: &str) -> Value {
    json!({
        "protocol_version": 1, "preflight_id": preflight, "hashed_user_id": OWNER,
        "device_hash": "device", "inference_commitment": HEX, "inference_task_id": TASK,
        "billing_identity": BILLING, "outbox_id": OUTBOX
    })
}

fn verify_body(preflight: &str, task: &str) -> Value {
    json!({
        "protocol_version": 1, "preflight_id": preflight, "inference_task_id": task,
        "hashed_user_id": OWNER, "chat_id": CHAT, "message_id": MESSAGE, "turn_id": TURN
    })
}

async fn clear(parity: &Parity, epoch: i32) {
    parity
        .exec(&format!(
            "DELETE FROM chat_routing_proofs WHERE chat_id = '{CHAT}';
             UPDATE chat_turn_preflights SET outbox_id = NULL WHERE chat_id = '{CHAT}';
             DELETE FROM chat_inference_outbox WHERE chat_id = '{CHAT}';
             DELETE FROM messages WHERE chat_id = '{CHAT}';
             DELETE FROM chat_turn_preflights WHERE chat_id = '{CHAT}';
             DELETE FROM chats WHERE id = '{CHAT}';
             INSERT INTO chat_recovery_protocol_state (id, protocol_epoch, sends_paused, legacy_in_flight,
                 active_legacy_tasks, legacy_task_lifecycle)
               VALUES ('chat-recovery', {epoch}, false, 0, '[]', '[]')
               ON CONFLICT (id) DO UPDATE SET protocol_epoch = {epoch}, sends_paused = false,
                 legacy_in_flight = 0, active_legacy_tasks = '[]', legacy_task_lifecycle = '[]';"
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

fn preflight_id(reply: &Value) -> String {
    reply["body"]["data"]["preflight_id"]
        .as_str()
        .unwrap_or("00000000-0000-4000-8000-000000000000")
        .to_string()
}

/// Masks the database-generated preflight id; stable ids are checked separately.
fn structural(mut reply: Value) -> Value {
    if let Some(data) = reply["body"]["data"].as_object_mut() {
        for key in [
            "preflight_id",
            "inference_task_id",
            "outbox_id",
            "billing_identity",
        ] {
            if data.get(key).is_some_and(|value| !value.is_null()) {
                data.insert(key.into(), json!("<id>"));
            }
        }
    }
    reply
}

async fn rows(parity: &Parity) -> Value {
    json!({
        // Both runs stamp updated_at and last_edited_overall_timestamp with the current
        // second and can straddle one, so fresh stamps compare as "now".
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
        "preflights": parity.rows(&format!("SELECT to_jsonb(p) - ARRAY['id','prepared_at','expires_at','enqueued_at','inference_task_id','billing_identity','outbox_id'] AS p FROM chat_turn_preflights p WHERE chat_id = '{CHAT}'")).await,
        "outbox": parity.rows(&format!("SELECT to_jsonb(o) - ARRAY['id','preflight_id','created_at','inference_task_id','billing_identity'] AS o FROM chat_inference_outbox o WHERE chat_id = '{CHAT}'")).await,
        "proofs": parity.rows(&format!("SELECT to_jsonb(r) - ARRAY['preflight_id','inference_task_id'] AS r FROM chat_routing_proofs r WHERE chat_id = '{CHAT}'")).await,
    })
}

/// One flow on one stack from a clean fixture: optional setup, then each step in order.
async fn flow(
    parity: &Parity,
    directus: bool,
    epoch: i32,
    setup: &str,
    steps: &[(&str, Value)],
) -> (Vec<Value>, Value) {
    clear(parity, epoch).await;
    parity.exec(setup).await;
    let mut replies = Vec::new();
    for (operation, data) in steps {
        replies.push(send(parity, operation, data, directus).await);
    }
    (replies, rows(parity).await)
}

/// Runs the steps on both stacks and compares replies and rows; returns the status of each step.
async fn twin(
    parity: &Parity,
    case: &str,
    epoch: i32,
    setup: &str,
    steps: &[(&str, Value)],
) -> Vec<u64> {
    let (legacy, legacy_rows) = flow(parity, true, epoch, setup, steps).await;
    let (rust, rust_rows) = flow(parity, false, epoch, setup, steps).await;
    let legacy: Vec<Value> = legacy.into_iter().map(structural).collect();
    let rust: Vec<Value> = rust.into_iter().map(structural).collect();
    assert_eq!(legacy, rust, "{case}: replies differ");
    assert_eq!(legacy_rows, rust_rows, "{case}: rows differ");
    legacy
        .iter()
        .map(|reply| reply["status"].as_u64().unwrap_or(0))
        .collect()
}

fn shell(messages_v: i32) -> String {
    format!(
        "INSERT INTO chats (id, hashed_user_id, encrypted_chat_key, messages_v, title_v, metadata_v, created_at, updated_at)
         VALUES ('{CHAT}', '{OWNER}', '{WRAPPED}', {messages_v}, 0, 0, 1700000000, 1700000000);"
    )
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn admission_refusals_match_the_extension() {
    let parity = Parity::connect().await;
    let cases: Vec<(&str, Value, u64)> = vec![
        ("admit_first_personal", body(2, true), 400),
        ("admit_first_personal", body(0, false), 400),
        ("admit_saved_personal", body(0, false), 400),
        ("admit_saved_personal", body(1, true), 400),
        ("enqueue_inference", json!({"protocol_version": 1}), 400),
        (
            "verify_routing_admission",
            json!({"protocol_version": 1}),
            400,
        ),
        (
            "verify_routing_admission",
            json!({"protocol_version": 2}),
            426,
        ),
    ];
    for (operation, data, status) in cases {
        let got = twin(&parity, operation, 1, "", &[(operation, data)]).await;
        assert_eq!(got, vec![status], "{operation}");
    }
    let mut bad_flag = enqueue_body("7a1c0000-0000-4000-8000-0000000f0099");
    bad_flag["include_first_personal_projection"] = json!("yes");
    let mut stray_key = enqueue_body("7a1c0000-0000-4000-8000-0000000f0099");
    stray_key["expected_wrapped_chat_key"] = json!(WRAPPED);
    let unknown = enqueue_body("7a1c0000-0000-4000-8000-0000000f0099");
    for (case, data, status) in [
        ("flag type", bad_flag, 400),
        ("key without projection", stray_key, 400),
        ("unknown preflight", unknown, 404),
    ] {
        let got = twin(&parity, case, 1, "", &[("enqueue_inference", data)]).await;
        assert_eq!(got, vec![status], "{case}");
    }
    let got = twin(
        &parity,
        "verify unknown chat",
        1,
        "",
        &[(
            "verify_routing_admission",
            verify_body("7a1c0000-0000-4000-8000-0000000f0099", TASK),
        )],
    )
    .await;
    assert_eq!(got, vec![404]);
    clear(&parity, 0).await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn atomic_admission_matches_the_extension() {
    let parity = Parity::connect().await;
    // Epoch 0 falls back for both atomic operations without writes.
    for (operation, data, setup) in [
        ("admit_first_personal", body(0, true), String::new()),
        ("admit_saved_personal", body(1, false), shell(1)),
    ] {
        let got = twin(&parity, "epoch 0", 0, &setup, &[(operation, data)]).await;
        assert_eq!(got, vec![200], "{operation} fallback");
    }
    let got = twin(
        &parity,
        "first turn",
        1,
        "",
        &[("admit_first_personal", body(0, true))],
    )
    .await;
    assert_eq!(got, vec![200]);
    // Stable ids derive from each stack's own preflight id.
    for directus in [true, false] {
        let (replies, _) = flow(
            &parity,
            directus,
            1,
            "",
            &[("admit_first_personal", body(0, true))],
        )
        .await;
        let data = &replies[0]["body"]["data"];
        let expected = parity
            .rows(&format!(
                "SELECT jsonb_build_object('t', openmates_turn_stable_uuid('{p}', 'inference-task'),
                    'b', openmates_turn_stable_uuid('{p}', 'billing-identity'),
                    'o', openmates_turn_stable_uuid('{p}', 'inference-outbox')) AS ids",
                p = preflight_id(&replies[0])
            ))
            .await;
        assert_eq!(
            expected[0]["ids"],
            json!({"t": data["inference_task_id"], "b": data["billing_identity"], "o": data["outbox_id"]})
        );
        assert_eq!(data["newly_enqueued"], json!(true));
        assert_eq!(data["admission_protocol_epoch"], json!(1));
    }
    // Replay answers the stored preflight; a team-less saved turn on a message-bearing chat.
    let replay = twin(
        &parity,
        "first turn replay",
        1,
        "",
        &[
            ("admit_first_personal", body(0, true)),
            ("admit_first_personal", body(0, true)),
        ],
    )
    .await;
    assert_eq!(replay, vec![200, 200]);
    let saved = twin(
        &parity,
        "saved turn",
        1,
        &shell(1),
        &[("admit_saved_personal", body(1, false))],
    )
    .await;
    assert_eq!(saved.len(), 1);
    clear(&parity, 0).await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn enqueue_and_verify_match_the_extension() {
    let parity = Parity::connect().await;
    for directus in [true, false] {
        // prepare, enqueue (twice), refuse a wrong commitment, then verify before and after release.
        clear(&parity, 1).await;
        let prepared = send(&parity, "prepare_preflight", &body(0, true), directus).await;
        let id = preflight_id(&prepared);
        let enqueued = send(&parity, "enqueue_inference", &enqueue_body(&id), directus).await;
        assert_eq!(enqueued["status"], json!(200), "enqueue {directus}");
        assert_eq!(enqueued["body"]["data"]["newly_enqueued"], json!(true));
        let again = send(&parity, "enqueue_inference", &enqueue_body(&id), directus).await;
        assert_eq!(again["body"]["data"]["state"], json!("ENQUEUED"));
        let mut other = enqueue_body(&id);
        other["inference_commitment"] = json!(OWNER);
        let refused = send(&parity, "enqueue_inference", &other, directus).await;
        assert_eq!(refused["status"], json!(409));
        let held = send(
            &parity,
            "verify_routing_admission",
            &verify_body(&id, TASK),
            directus,
        )
        .await;
        assert_eq!(held["body"]["data"], json!({"authorized": false}));
        parity
            .exec(&format!(
                "UPDATE chat_inference_outbox SET state = 'PENDING' WHERE id = '{OUTBOX}'"
            ))
            .await;
        let ok = send(
            &parity,
            "verify_routing_admission",
            &verify_body(&id, TASK),
            directus,
        )
        .await;
        assert_eq!(ok["body"]["data"], json!({"authorized": true}));
        let wrong = send(
            &parity,
            "verify_routing_admission",
            &verify_body(&id, BILLING),
            directus,
        )
        .await;
        assert_eq!(wrong["body"]["data"], json!({"authorized": false}));
    }
    // Row-level parity of the enqueue write path (outbox row, preflight state, routing proof).
    let steps = |id: &str| [("enqueue_inference", enqueue_body(id))];
    let mut results = Vec::new();
    for directus in [true, false] {
        clear(&parity, 1).await;
        let prepared = send(&parity, "prepare_preflight", &body(0, true), directus).await;
        let id = preflight_id(&prepared);
        let [(operation, data)] = steps(&id);
        let reply = send(&parity, operation, &data, directus).await;
        results.push((structural(reply), rows(&parity).await));
    }
    assert_eq!(results[0], results[1], "enqueue replies and rows");
    clear(&parity, 0).await;
}
