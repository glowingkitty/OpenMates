//! Direct connections and usage reports.

use serde_json::json;

use super::{connect, report};
use crate::protocol::Usage;
use crate::wire::Model;

fn model(server: &str, name: &str, key: Option<&str>) -> Model {
    Model {
        id: format!("maker/{name}"),
        name: name.into(),
        server: server.into(),
        server_model: name.into(),
        base: None,
        key: key.map(|key| key.to_owned().into()),
    }
}

#[test]
fn reaches_openai_only_at_its_own_hosts() {
    let luna = |base: Option<&str>| {
        let mut luna = model("openai", "gpt-6-luna", Some("k"));
        luna.base = base.map(str::to_owned);
        connect(&[luna]).first().map(|route| route.url.clone())
    };
    let general = Some("https://api.openai.com/v1/chat/completions".to_owned());
    assert_eq!(luna(None), general);
    assert_eq!(luna(Some("")), general);
    assert_eq!(
        luna(Some("https://eu.api.openai.com/v1/")).as_deref(),
        Some("https://eu.api.openai.com/v1/chat/completions")
    );
    assert_eq!(luna(Some("https://example.org/v1")), None);
}

#[test]
fn connects_only_known_shapes_with_a_key_in_order() {
    let routes = connect(&[
        model("inception", "mercury-3", None),
        model("bedrock", "claude-haiku-5-5", Some("k")),
        model("anthropic", "claude-haiku-5-5", Some("k")),
        model("anthropic", "claude-other", Some("k")),
        model("google_ai_studio", "gemini-3.8-flash", Some("k")),
    ]);
    let ids: Vec<&str> = routes.iter().map(|route| route.id.as_str()).collect();
    assert_eq!(ids, ["maker/claude-haiku-5-5", "maker/gemini-3.8-flash"]);
}

#[test]
fn reports_each_provider_under_its_own_fields() {
    let usage = Usage {
        input: 10,
        output: 4,
        cache_read: 3,
        cache_write: 2,
        reasoning: 1,
        request_id: None,
    };
    let claude = report(&model("anthropic", "a", None), &usage);
    assert_eq!(claude["fields"]["total_tokens"], 14);
    assert_eq!(claude["fields"]["cache_creation_input_tokens"], 2);
    let gemini = report(&model("google_ai_studio", "g", None), &usage);
    assert_eq!(gemini["fields"]["total_token_count"], 15);
    assert_eq!(gemini["fields"]["inference_host"], "google_ai_studio");
    let other = report(&model("inception", "m", None), &usage);
    assert_eq!(other["fields"]["reasoning_tokens"], json!(1));
}
