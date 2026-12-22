//! Output producer operations: Rust matches the pinned extension on request refusals,
//! unknown intents, blocked classification and the empty reconcile page.

use serde_json::{Value, json};

use crate::support::{Parity, assert_same};

const OWNER: &str = "3333333333333333333333333333333333333333333333333333333333333333";
const TASK: &str = "7a1c0000-0000-4000-8000-0000000000a1";
const CHAT: &str = "7a1c0000-0000-4000-8000-0000000000a2";
const ACTOR: &str = "7a1c0000-0000-4000-8000-0000000000a3";
const BINDING: &str = "4444444444444444444444444444444444444444444444444444444444444444";
const TOKEN: &str = "OPENMATES_DATA_CHAT_RECOVERY_PRODUCERS_TOKEN";

async fn verify(parity: &Parity, operation: &str, data: Value, status: u16) {
    let legacy = parity
        .directus(
            "/chat-recovery-transaction",
            &json!({"operation": operation, "data": data}),
        )
        .await;
    let rust = parity
        .rust(
            &format!("/internal/v1/chat-recovery-producers/{operation}"),
            TOKEN,
            &data,
        )
        .await;
    assert_same(operation, &legacy, &rust, status);
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn producer_requests_without_state_match_the_extension() {
    let parity = Parity::connect().await;
    let task = json!({"protocol_version": 1, "task_uuid": TASK, "task_name": "apps.example.tasks.run", "kwargs_binding": BINDING});
    verify(&parity, "resolve_output_producer", task.clone(), 404).await;
    verify(
        &parity,
        "claim_authorized_direct_producer",
        task.clone(),
        404,
    )
    .await;
    verify(&parity, "verify_claimed_output_producer", task.clone(), 404).await;
    let mut bad = task.clone();
    bad["kwargs_binding"] = json!("short");
    verify(&parity, "resolve_output_producer", bad, 400).await;
    let mut stale = task.clone();
    stale["protocol_version"] = json!(2);
    verify(&parity, "resolve_output_producer", stale, 426).await;
    verify(
        &parity,
        "register_authorized_rerender",
        json!({"protocol_version": 1, "task_uuid": TASK, "task_name": "apps.example.tasks.run"}),
        400,
    )
    .await;
    verify(
        &parity,
        "verify_volatile_output_actor",
        json!({"protocol_version": 1, "actor_user_id": ACTOR, "hashed_user_id": OWNER, "target_chat_id": CHAT, "hashed_team_id": null}),
        404,
    )
    .await;
    verify(
        &parity,
        "classify_untagged_output_producer",
        json!({"protocol_version": 1, "task_uuid": TASK, "task_name": "apps.example.tasks.run", "hashed_user_id": OWNER, "target_chat_id": CHAT, "primary_message_id": "message-1"}),
        200,
    )
    .await;
    verify(
        &parity,
        "reconcile_authorized_direct_completions",
        json!({"protocol_version": 1, "limit": 10, "after_id": null}),
        200,
    )
    .await;
    verify(
        &parity,
        "reconcile_authorized_direct_completions",
        json!({"protocol_version": 1, "limit": 101, "after_id": null}),
        400,
    )
    .await;
    verify(
        &parity,
        "get_producer_output",
        json!({"protocol_version": 1, "producer_intent_id": TASK, "task_name": "apps.example.tasks.run", "kwargs_binding": BINDING, "ordinal": 0, "hashed_message_id": null}),
        404,
    )
    .await;
}
