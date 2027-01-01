//! Request bodies and stream events of the three provider formats.

use serde_json::{Value, json};

use super::{ProviderError, body, read_event};
use crate::protocol::{Context, Kind, Message, Role, Route, Usage};

fn route(kind: Kind) -> Route {
    Route {
        id: "example/model".into(),
        name: "Model".into(),
        kind,
        url: "https://example.org/v1".into(),
        key: String::from("synthetic").into(),
        options: json!({"model": "model"})
            .as_object()
            .cloned()
            .unwrap_or_default(),
    }
}

fn context() -> Context {
    Context {
        stable: "Rules".into(),
        tail: "Clock".into(),
        history: vec![Message {
            role: Role::Assistant,
            content: "Hi".into(),
        }],
    }
}

fn read(kind: Kind, events: &[Value]) -> Result<(String, Usage, bool), ProviderError> {
    let (mut usage, mut finished, mut text) = (Usage::default(), false, String::new());
    for event in events {
        text += &read_event(kind, event, &mut usage, &mut finished)?;
    }
    Ok((text, usage, finished))
}

#[test]
fn caches_only_the_unchanging_instructions_and_offers_no_tools() {
    let sent = body(&route(Kind::Anthropic), &context(), "Question");
    assert_eq!(sent["system"][0]["cache_control"]["type"], "ephemeral");
    assert!(sent["system"][1].get("cache_control").is_none());
    assert_eq!(
        sent["messages"][1],
        json!({"role": "user", "content": "Question"})
    );
    let gemini = body(&route(Kind::Gemini), &context(), "Question");
    assert_eq!(gemini["contents"][0]["role"], "model");
    assert_eq!(
        gemini["systemInstruction"]["parts"][0]["text"],
        "Rules\n\nClock"
    );
    let openai = body(&route(Kind::Openai), &context(), "Question");
    assert_eq!(openai["messages"][0]["role"], "system");
    for sent in [sent, gemini, openai] {
        assert!(sent.get("tools").is_none());
    }
}

#[test]
fn marks_the_unchanging_part_for_the_cache_of_openai_itself() {
    let mut route = route(Kind::Openai);
    route.id = "openai/gpt-6-luna".into();
    let system = body(&route, &context(), "Question")["messages"][0]["content"].clone();
    assert_eq!(system[0]["prompt_cache_breakpoint"]["mode"], "explicit");
    assert!(system[1].get("prompt_cache_breakpoint").is_none());
}

#[test]
fn tells_each_model_its_own_name() {
    let mut named = context();
    named.tail = "You are [[MODEL_NAME]] ([[MODEL_ID]]).".into();
    let sent = body(&route(Kind::Anthropic), &named, "Question");
    assert_eq!(sent["system"][1]["text"], "You are Model (example/model).");
}

#[test]
fn reads_text_and_usage_and_leaves_out_thoughts() {
    let (text, usage, finished) = read(Kind::Gemini, &[
        json!({"candidates": [{"content": {"parts": [{"text": "hidden", "thought": true}]}}]}),
        json!({"candidates": [{"content": {"parts": [{"text": "Paris."}]}, "finishReason": "STOP"}],
               "usageMetadata": {"promptTokenCount": 9, "candidatesTokenCount": 2, "thoughtsTokenCount": 4}}),
    ]).expect("a complete synthetic stream");
    assert_eq!(
        (
            text.as_str(),
            usage.input,
            usage.output,
            usage.reasoning,
            finished
        ),
        ("Paris.", 9, 2, 4, true)
    );

    let (text, usage, finished) = read(Kind::Anthropic, &[
        json!({"type": "message_start", "message": {"id": "m1", "usage": {"input_tokens": 3, "cache_read_input_tokens": 7}}}),
        json!({"type": "content_block_delta", "delta": {"type": "thinking_delta", "thinking": "hidden"}}),
        json!({"type": "content_block_delta", "delta": {"type": "text_delta", "text": "Paris."}}),
        json!({"type": "message_delta", "delta": {"stop_reason": "end_turn"}, "usage": {"output_tokens": 5}}),
    ]).expect("a complete synthetic stream");
    assert_eq!(
        (
            text.as_str(),
            usage.input,
            usage.cache_read,
            usage.output,
            finished
        ),
        ("Paris.", 3, 7, 5, true)
    );
}

#[test]
fn an_answer_cut_short_is_an_error() {
    let cut = json!({"choices": [{"delta": {}, "finish_reason": "length"}]});
    assert_eq!(
        read(Kind::Openai, &[cut]).err(),
        Some(ProviderError::Incomplete)
    );
    let error = json!({"type": "error", "error": {"type": "overloaded_error"}});
    assert_eq!(
        read(Kind::Anthropic, &[error]).err(),
        Some(ProviderError::Refused)
    );
}
