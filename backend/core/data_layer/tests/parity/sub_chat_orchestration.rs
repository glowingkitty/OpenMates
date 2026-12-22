//! Sub-chat orchestration and billing reservations: Rust matches the pinned extension for
//! the root lifecycle, operation reservations and refusals. Each side runs the same
//! sequence on its own synthetic ids; the ids are normalized before the replies compare.

use serde_json::{Value, json};

use crate::support::{Parity, Reply, assert_same, normalize};

const OWNER: &str = "3333333333333333333333333333333333333333333333333333333333333333";
const TOKEN: &str = "OPENMATES_DATA_SUB_CHAT_ORCHESTRATION_TOKEN";
const EXTENSION: &str = "/sub-chat-orchestration-transaction";
const ROUTE: &str = "/internal/v1/sub-chat-orchestration";

/// Ids of one side; the last digit of the first group tells the sides apart.
struct Side {
    orchestration: &'static str,
    chat: &'static str,
    turn: &'static str,
    operation: &'static str,
}

const LEGACY: Side = Side {
    orchestration: "5c0a0000-0000-4000-8000-0000000000a1",
    chat: "5c0a0000-0000-4000-8000-0000000000c1",
    turn: "5c0a0000-0000-4000-8000-0000000000d1",
    operation: "sco-parity-operation-legacy",
};
const RUST: Side = Side {
    orchestration: "5c0a0000-0000-4000-8000-0000000000a2",
    chat: "5c0a0000-0000-4000-8000-0000000000c2",
    turn: "5c0a0000-0000-4000-8000-0000000000d2",
    operation: "sco-parity-operation-rust",
};

async fn both(parity: &Parity, case: &str, status: u16, build: impl Fn(&Side) -> (String, Value)) {
    let (operation, legacy_data) = build(&LEGACY);
    let legacy = parity
        .directus(
            EXTENSION,
            &json!({"operation": operation, "data": legacy_data}),
        )
        .await;
    let (operation, rust_data) = build(&RUST);
    let rust = parity
        .rust(
            ROUTE,
            TOKEN,
            &json!({"operation": operation, "data": rust_data}),
        )
        .await;
    let known = |side: &Side| {
        vec![
            (side.orchestration.to_owned(), "orchestration".to_owned()),
            (side.chat.to_owned(), "chat".to_owned()),
            (side.turn.to_owned(), "turn".to_owned()),
            (side.operation.to_owned(), "operation".to_owned()),
            (format!("{}-charge", side.operation), "charge".to_owned()),
        ]
    };
    let reply = |reply: Reply, side: &Side| {
        let pairs = known(side);
        let refs: Vec<(&str, &str)> = pairs
            .iter()
            .map(|(a, b)| (a.as_str(), b.as_str()))
            .collect();
        Reply {
            status: reply.status,
            body: normalize(&reply.body, &refs),
        }
    };
    assert_same(case, &reply(legacy, &LEGACY), &reply(rust, &RUST), status);
}

async fn clean(parity: &Parity) {
    parity
        .exec(
            "DELETE FROM sub_chat_orchestration_operations WHERE orchestration_id IN
               ('5c0a0000-0000-4000-8000-0000000000a1', '5c0a0000-0000-4000-8000-0000000000a2');
             DELETE FROM sub_chat_orchestrations WHERE id IN
               ('5c0a0000-0000-4000-8000-0000000000a1', '5c0a0000-0000-4000-8000-0000000000a2');
             DELETE FROM billing_reservations WHERE charge_id LIKE 'sco-parity-%';",
        )
        .await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn root_lifecycle_and_operation_reservations_match_the_extension() {
    let parity = Parity::connect().await;
    clean(&parity).await;
    both(&parity, "health_check", 200, |_| {
        ("health_check".into(), json!({"protocol_version": 1}))
    })
    .await;
    let create = |side: &Side| {
        (
            "create_root".to_owned(),
            json!({"protocol_version": 1, "orchestration_id": side.orchestration,
                   "hashed_user_id": OWNER, "root_chat_id": side.chat, "root_turn_id": side.turn}),
        )
    };
    both(&parity, "create_root", 200, create).await;
    both(&parity, "create_root replay", 200, create).await;
    both(&parity, "create_root over auto limit", 403, |side| {
        (
            "create_root".into(),
            json!({"protocol_version": 1, "orchestration_id": side.orchestration,
                   "hashed_user_id": OWNER, "root_chat_id": side.chat, "root_turn_id": side.turn,
                   "descendant_limit": 4}),
        )
    })
    .await;
    both(&parity, "old protocol", 426, |_| {
        ("get_root_state".into(), json!({"protocol_version": 2}))
    })
    .await;
    both(&parity, "unknown field", 400, |side| {
        (
            "get_root_state".into(),
            json!({"protocol_version": 1, "orchestration_id": side.orchestration,
                   "hashed_user_id": OWNER, "extra": true}),
        )
    })
    .await;
    both(&parity, "approve below minimum", 400, |side| {
        (
            "approve_root_limits".into(),
            json!({"protocol_version": 1, "orchestration_id": side.orchestration,
                   "hashed_user_id": OWNER, "descendant_limit": 3, "credit_limit": 100}),
        )
    })
    .await;
    both(&parity, "approve_root_limits", 200, |side| {
        (
            "approve_root_limits".into(),
            json!({"protocol_version": 1, "orchestration_id": side.orchestration,
                   "hashed_user_id": OWNER, "descendant_limit": 6, "credit_limit": 500}),
        )
    })
    .await;
    let reserve = |quoted: i64| {
        move |side: &Side| {
            (
                "reserve_operation".to_owned(),
                json!({"protocol_version": 1, "operation_id": side.operation,
                       "charge_id": format!("{}-charge", side.operation),
                       "orchestration_id": side.orchestration, "hashed_user_id": OWNER,
                       "root_chat_id": side.chat, "actual_chat_id": side.chat, "depth": 0,
                       "app_id": "ai", "skill_id": "ask", "phase": "answer", "quoted_credits": quoted}),
            )
        }
    };
    both(&parity, "reserve_operation", 200, reserve(100)).await;
    both(&parity, "reserve_operation replay", 200, reserve(100)).await;
    both(
        &parity,
        "reserve_operation identity mismatch",
        409,
        reserve(90),
    )
    .await;
    both(&parity, "checkpoint above quote", 409, |side| {
        (
            "checkpoint_ai_operation".into(),
            json!({"protocol_version": 1, "operation_id": side.operation,
                   "charge_id": format!("{}-charge", side.operation),
                   "orchestration_id": side.orchestration, "hashed_user_id": OWNER,
                   "actual_chat_id": side.chat, "actual_credits": 101}),
        )
    })
    .await;
    both(&parity, "checkpoint_ai_operation", 200, |side| {
        (
            "checkpoint_ai_operation".into(),
            json!({"protocol_version": 1, "operation_id": side.operation,
                   "charge_id": format!("{}-charge", side.operation),
                   "orchestration_id": side.orchestration, "hashed_user_id": OWNER,
                   "actual_chat_id": side.chat, "actual_credits": 40}),
        )
    })
    .await;
    both(&parity, "get_root_state with reservation", 200, |side| {
        (
            "get_root_state".into(),
            json!({"protocol_version": 1, "orchestration_id": side.orchestration,
                   "hashed_user_id": OWNER}),
        )
    })
    .await;
    both(&parity, "fail_operation", 200, |side| {
        (
            "fail_operation".into(),
            json!({"protocol_version": 1, "operation_id": side.operation,
                   "orchestration_id": side.orchestration, "hashed_user_id": OWNER}),
        )
    })
    .await;
    both(&parity, "transition_root", 200, |side| {
        (
            "transition_root".into(),
            json!({"protocol_version": 1, "orchestration_id": side.orchestration,
                   "hashed_user_id": OWNER, "state": "cancelled"}),
        )
    })
    .await;
    clean(&parity).await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn billing_reservation_refusals_match_the_extension() {
    let parity = Parity::connect().await;
    clean(&parity).await;
    both(&parity, "reserve_team_credits without account", 404, |_| {
        (
            "reserve_team_credits".into(),
            json!({"protocol_version": 1, "charge_id": "sco-parity-team", "hashed_team_id": "sco-parity-no-team",
                   "actor_user_hash": OWNER, "app_id": "ai", "skill_id": "ask", "quoted_credits": 5}),
        )
    })
    .await;
    both(
        &parity,
        "reserve_personal_credits owner mismatch",
        409,
        |_| {
            (
                "reserve_personal_credits".into(),
                json!({"protocol_version": 1, "charge_id": "sco-parity-personal",
                   "user_id": "5c0a0000-0000-4000-8000-0000000000e1", "hashed_user_id": OWNER,
                   "app_id": "ai", "skill_id": "ask", "quoted_credits": 5,
                   "expected_encrypted_balance": "x", "current_credits": 10}),
            )
        },
    )
    .await;
    both(&parity, "release of an absent reservation", 200, |_| {
        (
            "release_billing_reservation".into(),
            json!({"protocol_version": 1, "charge_id": "sco-parity-absent", "subject_kind": "personal",
                   "subject_hash": OWNER, "reason": "provider_failed"}),
        )
    })
    .await;
    both(&parity, "intent outside the summary namespace", 400, |_| {
        (
            "record_billing_reservation_intent".into(),
            json!({"protocol_version": 1, "charge_id": "sco-parity-intent", "subject_kind": "personal",
                   "subject_hash": OWNER, "actor_user_hash": OWNER, "app_id": "ai", "skill_id": "ask",
                   "encrypted_intent": "vault:v1:AAAA", "intent_vault_key_id": "key",
                   "intent_digest": "0".repeat(64), "receipt_credits": 1}),
        )
    })
    .await;
    both(&parity, "settlement not found", 404, |_| {
        (
            "get_pending_settlement".into(),
            json!({"protocol_version": 1, "outbox_id": "5c0a0000-0000-4000-8000-0000000000f1",
                   "charge_id": "sco-parity-settlement", "hashed_user_id": OWNER}),
        )
    })
    .await;
    both(&parity, "team charge for a reserved storage id", 403, |_| {
        (
            "commit_team_charge".into(),
            json!({"protocol_version": 1, "event_id": "team-storage:parity", "hashed_team_id": "t",
                   "actor_user_hash": OWNER, "credits": 1, "expected_version": 1, "encrypted_balance": "x",
                   "workspace_type": "chat", "occurred_at": 1}),
        )
    })
    .await;
}
