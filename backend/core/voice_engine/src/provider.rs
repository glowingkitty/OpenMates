//! Text-only streaming requests to the permitted model providers.
//!
//! Each adapter follows the provider's documented API and mirrors the request
//! shape of the API's Python clients. Requests never offer tools. Errors carry a
//! category only, because provider messages can repeat conversation text.

use reqwest::{Client, RequestBuilder, Response, Url};
use serde_json::{Map, Value, json};
use thiserror::Error;

use crate::protocol::{Context, Kind, Message, Role, Route, Usage};

/// Replaced in the turn instructions, because a call may fall back to another
/// model and each one is told its own name.
pub(crate) const MODEL_NAME: &str = "[[MODEL_NAME]]";
pub(crate) const MODEL_ID: &str = "[[MODEL_ID]]";
/// Longest accepted stream line; a longer one is a broken stream.
const MAX_LINE_BYTES: usize = 1 << 20;

/// Why a model request produced no complete answer.
#[derive(Debug, Error, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ProviderError {
    #[error("refused")]
    Refused,
    #[error("transport")]
    Transport,
    #[error("invalid_stream")]
    InvalidStream,
    #[error("incomplete")]
    Incomplete,
    #[error("address")]
    Address,
}

impl ProviderError {
    /// Stable, content-free code for the API.
    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::Refused => "refused",
            Self::Transport => "transport",
            Self::InvalidStream => "invalid_stream",
            Self::Incomplete => "incomplete",
            Self::Address => "address",
        }
    }
}

/// Accept provider addresses over TLS, or a loopback server in tests.
fn address(route: &Route) -> Result<Url, ProviderError> {
    let url = Url::parse(&route.url).map_err(|_| ProviderError::Address)?;
    match (url.scheme(), url.host_str()) {
        ("https", Some(_)) | ("http", Some("127.0.0.1")) => Ok(url),
        _ => Err(ProviderError::Address),
    }
}

fn chat_messages(history: &[Message], words: &str) -> Vec<Value> {
    history
        .iter()
        .map(|message| {
            let role = match message.role {
                Role::User => "user",
                Role::Assistant => "assistant",
            };
            json!({"role": role, "content": message.content})
        })
        .chain(std::iter::once(json!({"role": "user", "content": words})))
        .collect()
}

/// Build the provider's JSON body for one answer.
pub(crate) fn body(route: &Route, context: &Context, words: &str) -> Value {
    let mut body: Map<String, Value> = route.options.clone();
    let tail = context
        .tail
        .replace(MODEL_NAME, &route.name)
        .replace(MODEL_ID, &route.id);
    match route.kind {
        Kind::Anthropic => {
            // Only the unchanging part is cached; the clock comes after it.
            let mut system = vec![json!({
                "type": "text", "text": context.stable, "cache_control": {"type": "ephemeral"},
            })];
            if !tail.is_empty() {
                system.push(json!({"type": "text", "text": tail}));
            }
            body.insert("system".into(), Value::Array(system));
            body.insert(
                "messages".into(),
                Value::Array(chat_messages(&context.history, words)),
            );
            body.insert("stream".into(), Value::Bool(true));
        }
        Kind::Gemini => {
            let contents: Vec<Value> = context
                .history
                .iter()
                .map(|message| {
                    let role = match message.role {
                        Role::User => "user",
                        Role::Assistant => "model",
                    };
                    json!({"role": role, "parts": [{"text": message.content}]})
                })
                .chain(std::iter::once(
                    json!({"role": "user", "parts": [{"text": words}]}),
                ))
                .collect();
            body.insert("contents".into(), Value::Array(contents));
            body.insert(
                "systemInstruction".into(),
                json!({"parts": [{"text": instructions(&context.stable, &tail)}]}),
            );
        }
        Kind::Openai => {
            // OpenAI keeps the marked unchanging part in its cache; other hosts take plain text.
            let system = if route.id.starts_with("openai/") {
                let mut parts = vec![json!({
                    "type": "text", "text": context.stable, "prompt_cache_breakpoint": {"mode": "explicit"},
                })];
                if !tail.is_empty() {
                    parts.push(json!({"type": "text", "text": format!("\n\n{tail}")}));
                }
                Value::Array(parts)
            } else {
                Value::String(instructions(&context.stable, &tail))
            };
            let mut messages = vec![json!({"role": "system", "content": system})];
            messages.extend(chat_messages(&context.history, words));
            body.insert("messages".into(), Value::Array(messages));
            body.insert("stream".into(), Value::Bool(true));
            body.insert("stream_options".into(), json!({"include_usage": true}));
        }
    }
    Value::Object(body)
}

fn instructions(stable: &str, tail: &str) -> String {
    if tail.is_empty() {
        stable.to_owned()
    } else {
        format!("{stable}\n\n{tail}")
    }
}

fn authorized(client: &Client, route: &Route) -> Result<RequestBuilder, ProviderError> {
    let request = client.post(address(route)?);
    Ok(match route.kind {
        Kind::Anthropic => request
            .header("x-api-key", route.key.0.as_str())
            .header("anthropic-version", "2023-06-01"),
        Kind::Gemini => request.header("x-goog-api-key", route.key.0.as_str()),
        Kind::Openai => request.bearer_auth(route.key.0.as_str()),
    })
}

/// An open answer stream of one provider.
pub(crate) struct Answer {
    kind: Kind,
    response: Response,
    buffer: Vec<u8>,
    usage: Usage,
    finished: bool,
}

/// Next step of an answer stream.
#[derive(Debug)]
pub(crate) enum Step {
    Text(String),
    End(Usage),
}

/// Send one request and return its stream.
///
/// # Errors
/// `Refused` for any non-success status, `Transport` for connection problems.
pub(crate) async fn ask(
    client: &Client,
    route: &Route,
    context: &Context,
    words: &str,
) -> Result<Answer, ProviderError> {
    let response = authorized(client, route)?
        .json(&body(route, context, words))
        .send()
        .await
        .map_err(|_| ProviderError::Transport)?;
    if !response.status().is_success() {
        return Err(ProviderError::Refused);
    }
    Ok(Answer {
        kind: route.kind,
        response,
        buffer: Vec::new(),
        usage: Usage::default(),
        finished: false,
    })
}

impl Answer {
    /// Read until the next text or the end.
    ///
    /// # Errors
    /// `Incomplete` when the provider stopped for any reason but a natural end.
    pub(crate) async fn next(&mut self) -> Result<Step, ProviderError> {
        loop {
            while let Some(end) = self.buffer.iter().position(|byte| *byte == b'\n') {
                let line: Vec<u8> = self.buffer.drain(..=end).collect();
                let line = std::str::from_utf8(&line).map_err(|_| ProviderError::InvalidStream)?;
                let Some(data) = line.trim_end().strip_prefix("data:").map(str::trim_start) else {
                    continue;
                };
                if data == "[DONE]" {
                    continue;
                }
                let event: Value =
                    serde_json::from_str(data).map_err(|_| ProviderError::InvalidStream)?;
                let text = read_event(self.kind, &event, &mut self.usage, &mut self.finished)?;
                if !text.is_empty() {
                    return Ok(Step::Text(text));
                }
            }
            if self.buffer.len() > MAX_LINE_BYTES {
                return Err(ProviderError::InvalidStream);
            }
            match self
                .response
                .chunk()
                .await
                .map_err(|_| ProviderError::Transport)?
            {
                Some(chunk) => self.buffer.extend_from_slice(&chunk),
                None if self.finished => return Ok(Step::End(std::mem::take(&mut self.usage))),
                None => return Err(ProviderError::Incomplete),
            }
        }
    }
}

fn count(value: &Value, field: &str) -> Option<u64> {
    value.get(field).and_then(Value::as_u64)
}

/// Take the text of one stream event and record usage and the natural end.
pub(crate) fn read_event(
    kind: Kind,
    event: &Value,
    usage: &mut Usage,
    finished: &mut bool,
) -> Result<String, ProviderError> {
    if event.get("error").is_some_and(|error| !error.is_null()) {
        return Err(ProviderError::Refused);
    }
    match kind {
        Kind::Anthropic => read_anthropic(event, usage, finished),
        Kind::Gemini => read_gemini(event, usage, finished),
        Kind::Openai => read_openai(event, usage, finished),
    }
}

fn read_anthropic(
    event: &Value,
    usage: &mut Usage,
    finished: &mut bool,
) -> Result<String, ProviderError> {
    match event["type"].as_str() {
        Some("message_start") => {
            let message = &event["message"];
            usage.request_id = message["id"].as_str().map(str::to_owned);
            let reported = &message["usage"];
            usage.input = count(reported, "input_tokens").unwrap_or(usage.input);
            usage.cache_read =
                count(reported, "cache_read_input_tokens").unwrap_or(usage.cache_read);
            usage.cache_write =
                count(reported, "cache_creation_input_tokens").unwrap_or(usage.cache_write);
        }
        Some("message_delta") => {
            usage.output = count(&event["usage"], "output_tokens").unwrap_or(usage.output);
            match event["delta"]["stop_reason"].as_str() {
                Some("end_turn") => *finished = true,
                Some(_) => return Err(ProviderError::Incomplete),
                None => {}
            }
        }
        Some("content_block_delta") if event["delta"]["type"] == "text_delta" => {
            return Ok(event["delta"]["text"].as_str().unwrap_or("").to_owned());
        }
        _ => {}
    }
    Ok(String::new())
}

fn read_gemini(
    event: &Value,
    usage: &mut Usage,
    finished: &mut bool,
) -> Result<String, ProviderError> {
    if event["promptFeedback"]["blockReason"].is_string() {
        return Err(ProviderError::Incomplete);
    }
    if let Some(id) = event["responseId"].as_str() {
        usage.request_id = Some(id.to_owned());
    }
    // Every event repeats running totals; the last one is final.
    if let Some(reported) = event.get("usageMetadata") {
        usage.input = count(reported, "promptTokenCount").unwrap_or(usage.input);
        usage.output = count(reported, "candidatesTokenCount").unwrap_or(usage.output);
        usage.cache_read = count(reported, "cachedContentTokenCount").unwrap_or(usage.cache_read);
        usage.reasoning = count(reported, "thoughtsTokenCount").unwrap_or(usage.reasoning);
    }
    let candidate = &event["candidates"][0];
    match candidate["finishReason"].as_str() {
        Some("STOP") => *finished = true,
        Some(_) => return Err(ProviderError::Incomplete),
        None => {}
    }
    let parts = candidate["content"]["parts"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    Ok(parts
        .iter()
        .filter(|part| part["thought"] != Value::Bool(true))
        .filter_map(|part| part["text"].as_str())
        .collect())
}

fn read_openai(
    event: &Value,
    usage: &mut Usage,
    finished: &mut bool,
) -> Result<String, ProviderError> {
    if let Some(id) = event["id"].as_str() {
        usage.request_id = Some(id.to_owned());
    }
    if let Some(reported) = event.get("usage").filter(|value| value.is_object()) {
        usage.input = count(reported, "prompt_tokens").unwrap_or(usage.input);
        usage.output = count(reported, "completion_tokens").unwrap_or(usage.output);
        usage.cache_read =
            count(&reported["prompt_tokens_details"], "cached_tokens").unwrap_or(usage.cache_read);
        usage.cache_write = count(&reported["prompt_tokens_details"], "cache_write_tokens")
            .unwrap_or(usage.cache_write);
        usage.reasoning = count(&reported["completion_tokens_details"], "reasoning_tokens")
            .unwrap_or(usage.reasoning);
    }
    let choice = &event["choices"][0];
    match choice["finish_reason"].as_str() {
        Some("stop") => *finished = true,
        Some(_) => return Err(ProviderError::Incomplete),
        None => {}
    }
    Ok(choice["delta"]["content"].as_str().unwrap_or("").to_owned())
}

#[cfg(test)]
#[path = "provider_tests.rs"]
mod tests;
