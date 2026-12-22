//! Inference claim, skill pause/resume and failure marking: Rust matches the pinned
//! extension on responses and on the resulting preflight and outbox rows.

use serde_json::{Value, json};

use crate::support::{Parity, assert_same};

const OWNER: &str = "3333333333333333333333333333333333333333333333333333333333333333";
const CHAT: &str = "7a1d0000-0000-4000-8000-00000000c4a1";
const PREFLIGHT: &str = "7a1d0000-0000-4000-8000-0000000000f1";
const TASK: &str = "7a1d0000-0000-4000-8000-0000000000a1";
const OUTBOX: &str = "7a1d0000-0000-4000-8000-0000000000b1";
const TURN: &str = "7a1d0000-0000-4000-8000-0000000000c1";
const DELIVERY: &str = "7a1d0000-0000-4000-8000-0000000000d1";
const TOKEN: &str = "OPENMATES_DATA_CHAT_INFERENCE_LIFECYCLE_TOKEN";
const VERIFY: &str = "verify_committed_team_message";

fn fixture(state: &str, outbox: &str, expires: &str) -> String {
    format!(
        "DELETE FROM chat_inference_outbox WHERE id = '{OUTBOX}';
         DELETE FROM chat_turn_preflights WHERE id = '{PREFLIGHT}';
         DELETE FROM chats WHERE id = '{CHAT}';
         INSERT INTO chats (id, hashed_user_id, messages_v) VALUES ('{CHAT}', '{OWNER}', 1);
         INSERT INTO chat_turn_preflights (id, chat_id, hashed_user_id, user_message_id, state, prepared_at,
             inference_task_id, outbox_id, turn_id, expires_at, failure_category)
         VALUES ('{PREFLIGHT}', '{CHAT}', '{OWNER}', 'rust-parity-lifecycle', '{state}', now(),
             '{TASK}', '{OUTBOX}', '{TURN}', {expires},
             CASE WHEN '{state}' = 'FAILED' THEN 'provider_error' END);
         INSERT INTO chat_inference_outbox (id, event_key, preflight_id, hashed_user_id, chat_id, turn_id,
             inference_task_id, billing_identity, state, attempts, created_at)
         VALUES ('{OUTBOX}', 'chat-turn:{TURN}', '{PREFLIGHT}', '{OWNER}', '{CHAT}', '{TURN}', '{TASK}',
             '{PREFLIGHT}', '{outbox}', 0, now());"
    )
}

const ROWS: &str = "SELECT p.state, p.failure_category, p.async_pause_step_id, o.state AS outbox_state,
    o.last_error_category FROM chat_turn_preflights p JOIN chat_inference_outbox o ON o.id = p.outbox_id
    WHERE p.id = '7a1d0000-0000-4000-8000-0000000000f1'";

async fn verify(parity: &Parity, setup: &str, operation: &str, data: Value, status: u16) {
    parity.exec(setup).await;
    let legacy = parity
        .directus(
            "/chat-recovery-transaction",
            &json!({"operation": operation, "data": data}),
        )
        .await;
    let legacy_rows = parity.rows(ROWS).await;
    parity.exec(setup).await;
    let rust = parity
        .rust(
            &format!("/internal/v1/chat-inference-lifecycle/{operation}"),
            TOKEN,
            &data,
        )
        .await;
    assert_same(operation, &legacy, &rust, status);
    assert_eq!(
        legacy_rows,
        parity.rows(ROWS).await,
        "{operation}: rows differ"
    );
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn claim_pause_resume_and_failure_match_the_extension() {
    let parity = Parity::connect().await;
    let future = "now() + interval '1 hour'";
    let claim = json!({"protocol_version": 1, "inference_task_id": TASK});
    verify(
        &parity,
        &fixture("ENQUEUED", "PENDING", future),
        "claim_inference",
        claim.clone(),
        200,
    )
    .await;
    verify(
        &parity,
        &fixture("ENQUEUED", "HELD", future),
        "claim_inference",
        claim.clone(),
        200,
    )
    .await;
    verify(
        &parity,
        &fixture("ENQUEUED", "PENDING", "now() - interval '1 hour'"),
        "claim_inference",
        claim.clone(),
        200,
    )
    .await;
    verify(
        &parity,
        &fixture("PREPARED", "HELD", future),
        "claim_inference",
        claim,
        409,
    )
    .await;
    let scoped = json!({"protocol_version": 1, "inference_task_id": TASK, "expected_preflight_id": PREFLIGHT,
        "expected_chat_id": CHAT, "expected_owner_hash": OWNER, "expected_turn_id": DELIVERY,
        "expected_outbox_id": OUTBOX});
    verify(
        &parity,
        &fixture("ENQUEUED", "PENDING", future),
        "claim_inference",
        scoped,
        409,
    )
    .await;
    let pause = json!({"protocol_version": 1, "inference_task_id": TASK, "delivery_task_id": TASK,
        "step_id": "step-one", "deadline_seconds": 60});
    verify(
        &parity,
        &fixture("RUNNING", "DISPATCHED", future),
        "pause_inference_for_skill",
        pause.clone(),
        200,
    )
    .await;
    verify(
        &parity,
        &fixture("ENQUEUED", "PENDING", future),
        "pause_inference_for_skill",
        pause,
        409,
    )
    .await;
    let resume = json!({"protocol_version": 1, "inference_task_id": TASK, "delivery_task_id": DELIVERY,
        "step_id": "step-one"});
    verify(
        &parity,
        &fixture("RUNNING", "DISPATCHED", future),
        "resume_inference_for_skill",
        resume,
        200,
    )
    .await;
    for (state, category, status) in [
        ("RUNNING", "provider_error", 200),
        ("ENQUEUED", "user_cancelled", 200),
        ("FAILED", "provider_error", 200),
        ("PREPARED", "provider_error", 409),
    ] {
        let failed =
            json!({"protocol_version": 1, "inference_task_id": TASK, "failure_category": category});
        verify(
            &parity,
            &fixture(state, "PENDING", future),
            "mark_inference_failed",
            failed,
            status,
        )
        .await;
    }
    let conflicting = json!({"protocol_version": 1, "inference_task_id": TASK, "failure_category": "provider_error",
        "turn_id": TURN, "step_id": "step-one"});
    verify(
        &parity,
        &fixture("RUNNING", "PENDING", future),
        "mark_inference_failed",
        conflicting,
        400,
    )
    .await;
    parity.exec(&fixture("RUNNING", "PENDING", future)).await;
    parity
        .exec(&format!(
            "DELETE FROM chat_inference_outbox WHERE id = '{OUTBOX}';
             DELETE FROM chat_turn_preflights WHERE id = '{PREFLIGHT}'; DELETE FROM chats WHERE id = '{CHAT}';"
        ))
        .await;
}

/// Sets the recovery protocol singleton; `lifecycle` is its raw `legacy_task_lifecycle` text.
fn protocol_state(active: &str, in_flight: i32, lifecycle: &str) -> String {
    format!(
        "INSERT INTO chat_recovery_protocol_state (id, protocol_epoch, sends_paused, legacy_in_flight,
             active_legacy_tasks, legacy_task_lifecycle)
           VALUES ('chat-recovery', 0, false, {in_flight}, '{active}', '{lifecycle}')
           ON CONFLICT (id) DO UPDATE SET protocol_epoch = 0, sends_paused = false,
             legacy_in_flight = {in_flight}, active_legacy_tasks = '{active}',
             legacy_task_lifecycle = '{lifecycle}';"
    )
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn verify_committed_team_message_matches_the_extension() {
    let parity = Parity::connect().await;
    let team = "4".repeat(64);
    let data = |message: &str| {
        json!({"protocol_version": 1, "preflight_id": PREFLIGHT, "hashed_user_id": OWNER, "hashed_team_id": team,
               "chat_id": CHAT, "user_message_id": message, "encrypted_content_digest": "5".repeat(64)})
    };
    let base = fixture("RUNNING", "CLAIMED", "now() + interval '1 day'");
    let healthy = protocol_state("[]", 0, "[]");
    // The chat has no team, so a matching preflight stops at chat_not_found.
    verify(
        &parity,
        &format!("{base} {healthy}"),
        VERIFY,
        data("rust-parity-lifecycle"),
        404,
    )
    .await;
    // No preflight carries this message id.
    verify(
        &parity,
        &format!("{base} {healthy}"),
        VERIFY,
        data("rust-parity-other-message"),
        404,
    )
    .await;
    // Corrupt protocol state (a lifecycle record with an unknown field) refuses with the
    // extension's cutover_state_corrupt (500) before any row is read.
    let identity = "6".repeat(64);
    let corrupt = protocol_state(
        &format!("[\"{identity}\"]"),
        1,
        &format!(
            "[{{\"task_identity\":\"{identity}\",\"state\":\"RUNNING\",\"expires_at\":\"2999-01-01T00:00:00.000Z\",\"unknown\":1}}]"
        ),
    );
    verify(
        &parity,
        &format!("{base} {corrupt}"),
        VERIFY,
        data("rust-parity-lifecycle"),
        500,
    )
    .await;
    parity.exec(&healthy).await;
}
