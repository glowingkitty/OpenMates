//! Turns the account's permitted models into direct provider connections and
//! the provider's token counts back into the API's usage report.
//!
//! The request shapes mirror the ordinary simple tier. A model whose shape is
//! not known here is left to the ordinary path.

use serde_json::{Map, Value, json};

use crate::protocol::{Kind, Route, Usage};
use crate::wire::Model;

const MAX_OUTPUT_TOKENS: u32 = 4096;
const MAX_TYPED_OUTPUT_TOKENS: u32 = 16_384;

fn shape(model: &Model) -> Option<(Kind, String, Value)> {
    let name = model.server_model.as_str();
    match (model.server.as_str(), name) {
        ("anthropic", "claude-haiku-5-5") => Some((
            Kind::Anthropic,
            "https://api.anthropic.com/v1/messages".into(),
            json!({"model": name, "max_tokens": MAX_OUTPUT_TOKENS, "thinking": {"type": "disabled"}}),
        )),
        ("google_ai_studio", "gemini-3.8-flash") => Some((
            Kind::Gemini,
            format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{name}:streamGenerateContent?alt=sse"
            ),
            json!({"generationConfig": {
                "maxOutputTokens": MAX_OUTPUT_TOKENS, "temperature": 1.0,
                "thinkingConfig": {"includeThoughts": true, "thinkingLevel": "LOW"},
            }}),
        )),
        ("openai", "gpt-6-luna") => {
            // Only OpenAI's own hosts: the general one or the one for the EU.
            let base = match model.base.as_deref().map(|base| base.trim_end_matches('/')) {
                None | Some("" | "https://api.openai.com/v1") => "https://api.openai.com/v1",
                Some("https://eu.api.openai.com/v1") => "https://eu.api.openai.com/v1",
                Some(_) => return None,
            };
            Some((
                Kind::Openai,
                format!("{base}/chat/completions"),
                json!({"model": name, "max_completion_tokens": MAX_OUTPUT_TOKENS,
                       "reasoning_effort": "none", "store": false}),
            ))
        }
        ("inception", _) => Some((
            Kind::Openai,
            "https://api.inceptionlabs.ai/v1/chat/completions".into(),
            json!({"model": name, "max_completion_tokens": 16384, "reasoning_effort": "medium",
                   "temperature": 0.7}),
        )),
        // Loopback model of the engine's own tests; `provider` refuses others.
        ("test", address) if address.starts_with("http://127.0.0.1:") => {
            Some((Kind::Openai, address.into(), json!({"model": "test"})))
        }
        _ => None,
    }
}

/// A typed answer is asked for with the ordinary path's low effort instead of a call's lowest one,
/// and its output limit also holds the thinking. Claude does not think first: with the order of the parts of an
/// answer to follow, it did so for seconds, and no prepared answer was ready when it was needed.
fn with_typed_effort(server: &str, options: &mut Map<String, Value>) {
    match server {
        "anthropic" => {
            options.insert("output_config".into(), json!({"effort": "low"}));
            options.insert("max_tokens".into(), json!(MAX_TYPED_OUTPUT_TOKENS));
        }
        "google_ai_studio" => {
            options["generationConfig"]["maxOutputTokens"] = json!(MAX_TYPED_OUTPUT_TOKENS);
        }
        "openai" | "inception" => {
            options.insert("reasoning_effort".into(), json!("low"));
            options.insert(
                "max_completion_tokens".into(),
                json!(MAX_TYPED_OUTPUT_TOKENS),
            );
        }
        _ => {}
    }
}

/// Keep the models with a known direct connection, in the given order.
pub(crate) fn connect(models: &[Model], typed: bool) -> Vec<Route> {
    models
        .iter()
        .filter_map(|model| {
            let key = model.key.clone()?;
            let (kind, url, options) = shape(model)?;
            let Value::Object(mut options) = options else {
                return None;
            };
            if typed {
                with_typed_effort(&model.server, &mut options);
            }
            Some(Route {
                id: model.id.clone(),
                name: model.name.clone(),
                kind,
                url,
                key,
                options,
            })
        })
        .collect()
}

/// Usage report under the field names of the API's own usage classes.
pub(crate) fn report(model: &Model, usage: &Usage) -> Value {
    let mut fields = Map::new();
    let total = usage.input + usage.output;
    let mut set = |name: &str, value: Value| fields.insert(name.into(), value);
    set("provider_request_id", json!(usage.request_id));
    set("cache_read_input_tokens", json!(usage.cache_read));
    if model.server == "google_ai_studio" {
        set("prompt_token_count", json!(usage.input));
        set("candidates_token_count", json!(usage.output));
        set("total_token_count", json!(total + usage.reasoning));
        set("thoughts_token_count", json!(usage.reasoning));
        set("inference_host", json!(model.server));
    } else {
        set("input_tokens", json!(usage.input));
        set("output_tokens", json!(usage.output));
        set("total_tokens", json!(total));
        if model.server == "anthropic" {
            set("cache_creation_input_tokens", json!(usage.cache_write));
            set("cache_creation_5m_input_tokens", json!(usage.cache_write));
        } else {
            if model.server == "openai" {
                set("cache_creation_input_tokens", json!(usage.cache_write));
            }
            set("reasoning_tokens", json!(usage.reasoning));
            set("inference_host", json!(model.server));
        }
    }
    json!({"server": model.server, "server_model": model.server_model, "fields": fields})
}

#[cfg(test)]
#[path = "routes_tests.rs"]
mod tests;
