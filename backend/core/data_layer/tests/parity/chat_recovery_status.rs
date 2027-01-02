//! Pending and finished chat recovery status: Rust matches the pinned extension, owner
//! scoping included. Reference example for new area modules of this harness.

use serde_json::{Value, json};

use crate::support::{Parity, assert_same};

const OWNER: &str = "1111111111111111111111111111111111111111111111111111111111111111";
const PEER: &str = "2222222222222222222222222222222222222222222222222222222222222222";
const CHAT: &str = "7a1c0000-0000-4000-8000-00000000c4a1";
const PREFLIGHT: &str = "7a1c0000-0000-4000-8000-0000000000f1";
const TOKEN: &str = "OPENMATES_DATA_CHAT_RECOVERY_STATUS_TOKEN";

async fn verify(parity: &Parity, operation: &str, data: Value, expected: Value, status: u16) {
    let legacy = parity
        .directus(
            "/chat-recovery-transaction",
            &json!({"operation": operation, "data": data}),
        )
        .await;
    let rust = parity
        .rust(
            &format!("/internal/v1/chat-recovery-status/{operation}"),
            TOKEN,
            &data,
        )
        .await;
    assert_same(operation, &legacy, &rust, status);
    assert_eq!(legacy.body, expected, "{operation}: unexpected body");
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn pending_status_is_owner_scoped_and_follows_the_preflight_state() {
    let parity = Parity::connect().await;
    parity
        .exec(&format!(
            "INSERT INTO chats (id, hashed_user_id, messages_v) VALUES ('{CHAT}', '{OWNER}', 3);
             INSERT INTO chat_turn_preflights (id, chat_id, hashed_user_id, user_message_id, state, prepared_at)
             VALUES ('{PREFLIGHT}', '{CHAT}', '{OWNER}', 'rust-parity-user-message', 'RUNNING', now());"
        ))
        .await;
    let pending = json!({"protocol_version": 1, "hashed_user_id": OWNER, "target_chat_id": CHAT});
    verify(
        &parity,
        "has_pending_chat_outputs",
        pending.clone(),
        json!({"data": {"has_pending": true}}),
        200,
    )
    .await;
    let mut peer = pending.clone();
    peer["hashed_user_id"] = json!(PEER);
    verify(
        &parity,
        "has_pending_chat_outputs",
        peer,
        json!({"data": {"has_pending": false}}),
        200,
    )
    .await;
    let finished = json!({"protocol_version": 1, "hashed_user_id": OWNER, "chat_id": CHAT,
                          "user_message_id": "rust-parity-user-message"});
    verify(
        &parity,
        "get_finished_turn",
        finished.clone(),
        json!({"data": {"finished": false}}),
        200,
    )
    .await;
    let mut outdated = finished;
    outdated["protocol_version"] = json!(2);
    verify(
        &parity,
        "get_finished_turn",
        outdated,
        json!({"error": {"code": "client_update_required"}}),
        426,
    )
    .await;
    parity
        .exec(&format!(
            "DELETE FROM chat_turn_preflights WHERE id = '{PREFLIGHT}'; DELETE FROM chats WHERE id = '{CHAT}';"
        ))
        .await;
}
