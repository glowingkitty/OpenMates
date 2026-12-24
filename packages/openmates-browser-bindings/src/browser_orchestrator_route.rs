//! Browser exports of the orchestrator's routing: which card a sentence belongs to.
//!
//! Thin JSON marshalling over `openmates_sdk::client::orchestrator_moment`; every rule lives in
//! the core. The web shell maps these exports in
//! frontend/packages/ui/src/services/rustCore/crypto/orchestratorRouteOps.ts.
use openmates_sdk::client::orchestrator_moment::{
    Moment, MomentCard, names_another_card, request, route,
};
use openmates_sdk::client::orchestrator_route::Decision;
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("orchestrator_moment_invalid")
}

fn moment(json: &str) -> Result<Moment, JsValue> {
    serde_json::from_str(json).map_err(|_| invalid())
}

/// The question for the server as JSON, `"null"` when there is nothing to ask.
#[wasm_bindgen(js_name = orchestratorRouteQuestion)]
pub fn orchestrator_route_question(moment_json: String) -> Result<String, JsValue> {
    serde_json::to_string(&request(&moment(&moment_json)?)).map_err(|_| invalid())
}

/// Where the sentence goes. Answers that are missing or not in the known shape count as no
/// decision, so a broken answer can never pick a card.
#[wasm_bindgen(js_name = orchestratorRoute)]
pub fn orchestrator_route(
    moment_json: String,
    answers_json: Option<String>,
) -> Result<String, JsValue> {
    let decision = answers_json.and_then(|json| serde_json::from_str::<Decision>(&json).ok());
    serde_json::to_string(&route(&moment(&moment_json)?, decision.as_ref())).map_err(|_| invalid())
}

/// Whether a sentence said in an open chat names another card.
#[wasm_bindgen(js_name = orchestratorNamesAnotherCard)]
pub fn orchestrator_names_another_card(
    message: String,
    open_chat_id: String,
    cards_json: String,
) -> Result<bool, JsValue> {
    let cards: Vec<MomentCard> = serde_json::from_str(&cards_json).map_err(|_| invalid())?;
    Ok(names_another_card(&message, &open_chat_id, &cards))
}
