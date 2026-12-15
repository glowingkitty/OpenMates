//! spec: specifications/features/chats#chats.message.identity-idempotent
use wasm_bindgen::prelude::*;

use openmates_sdk::web_send_prep;

fn js(result: Result<String, String>) -> Result<String, JsValue> {
    result.map_err(|e| JsValue::from_str(&e))
}

/// Replay order of queued offline changes (`orderOfflineChanges`).
#[wasm_bindgen]
pub fn send_prep_order_offline(input: &str) -> Result<String, JsValue> {
    js(web_send_prep::outbox_order::order_offline_changes_json(
        input,
    ))
}

/// Accepted and retired-conflict ids of an offline sync batch receipt.
#[wasm_bindgen]
pub fn send_prep_offline_receipt(input: &str) -> Result<String, JsValue> {
    js(web_send_prep::outbox_receipt::offline_batch_receipt_json(
        input,
    ))
}

/// Validated per-turn model routing restrictions (`modelRoutingRestrictionsForTurn`).
#[wasm_bindgen]
pub fn send_prep_routing_restrictions(input: &str) -> Result<String, JsValue> {
    js(web_send_prep::routing_restrictions::model_routing_restrictions_json(input))
}

/// Replay eligibility of a deferred draft deletion (`isDeferredDeleteReplayable`).
#[wasm_bindgen]
pub fn send_prep_deferred_delete(input: &str) -> Result<String, JsValue> {
    js(web_send_prep::deferred_delete::deferred_delete_replay_json(
        input,
    ))
}

/// Whether a server frame ends a retained user turn (`finished`, `rejected` or `none`).
#[wasm_bindgen]
pub fn send_prep_turn_outcome(input: &str) -> Result<String, JsValue> {
    js(web_send_prep::turn_outcome::turn_outbox_outcome_json(input))
}

/// Reply-settled marker ops (`mark`, `check`, `recoverySignal`, `connectionLost`, `reset`); `check` answers `{skip}`.
#[wasm_bindgen]
pub fn send_prep_reply_settled(input: &str) -> Result<String, JsValue> {
    js(web_send_prep::reply_settled::reply_settled_json(input))
}

/// Prewarmed send-privacy receipt and scan reuse decisions.
#[wasm_bindgen]
pub fn send_prep_privacy_prewarm(input: &str) -> Result<String, JsValue> {
    js(web_send_prep::send_privacy_prewarm::send_privacy_prewarm_json(input))
}

/// Project turn context inside `chat_turn_admit`: `attach` and per-phase `ack` decisions.
#[wasm_bindgen]
pub fn send_prep_inline_context(input: &str) -> Result<String, JsValue> {
    js(web_send_prep::inline_context::inline_context_json(input))
}
