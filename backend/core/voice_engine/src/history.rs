//! Accepts a conversation only when it is certainly complete.
//!
//! The API reads and decrypts the messages. Whatever cannot be shown to be the
//! whole plain dialogue makes the turn ineligible for a prepared answer.

use serde::Deserialize;
use serde_json::{Value, json};

use crate::protocol::Message;

/// Longest conversation the engine prepares, in characters.
const MAX_CHARACTERS: usize = 200_000;
/// Rows the browser includes when it asks for a decision.
const DECISION_ROWS: usize = 10;

/// The API's answer to `history`.
#[derive(Deserialize)]
struct Loaded {
    rows: Vec<Row>,
    /// The same rows after the ordinary projection for a model.
    messages: Vec<Value>,
    failures: u64,
    /// Rows in the cache, and dialogue rows in the database.
    cached: usize,
    stored: usize,
    archived: u64,
    clock: String,
}

#[derive(Deserialize)]
struct Row {
    id: Option<String>,
    role: String,
    content: Value,
    category: Option<String>,
}

impl Row {
    /// The app's own line about a call ("started", "ended", ...), which is only shown and never
    /// part of the dialogue. Any other system message makes the conversation unusual.
    fn is_call_notice(&self) -> bool {
        const ACTIONS: [&str; 4] = ["started", "ended", "waiting_start", "waiting_resume"];
        self.role == "system"
            && self
                .content
                .as_str()
                .and_then(|text| serde_json::from_str::<Value>(text).ok())
                .is_some_and(|event| {
                    event["type"] == "voice_call"
                        && event["schema_version"] == 1
                        && event["action"]
                            .as_str()
                            .is_some_and(|action| ACTIONS.contains(&action))
                })
    }

    fn is_plain(&self) -> bool {
        matches!(self.role.as_str(), "user" | "assistant")
            && self
                .content
                .as_str()
                .is_some_and(|text| !text.trim().is_empty())
    }
}

/// Every earlier message of the chat, in order.
pub(crate) struct History {
    /// The dialogue, without the app's lines about calls.
    pub(crate) messages: Vec<Message>,
    /// All stored rows, with the app's lines about calls.
    pub(crate) ids: Vec<String>,
    /// The latest stored rows in the form the browser sends them.
    sent: Vec<Value>,
    /// Mate category of the latest answer.
    pub(crate) category: Option<String>,
    /// The API's clock instruction at the moment the question began.
    pub(crate) clock: String,
}

impl History {
    /// Check the API's answer. The error names what is missing or unusual, as a mark of the turn.
    pub(crate) fn accept(value: Value) -> Result<Self, &'static str> {
        const UNUSUAL: &str = "voice_direct_history_unusual";
        let loaded: Loaded =
            serde_json::from_value(value).map_err(|_| "voice_direct_history_unreadable")?;
        let rows = loaded.rows;
        if rows.len() != loaded.cached || rows.len() != loaded.messages.len() {
            return Err("voice_direct_history_unmatched");
        }
        let ids: Vec<String> = rows
            .iter()
            .map(|row| row.id.clone().filter(|id| !id.is_empty()))
            .collect::<Option<_>>()
            .ok_or(UNUSUAL)?;
        let mut messages: Vec<Message> = Vec::with_capacity(rows.len());
        let mut sent = Vec::with_capacity(rows.len());
        for (row, message) in rows.iter().zip(loaded.messages) {
            let content = if row.is_call_notice() {
                row.content.clone()
            } else if row.is_plain() {
                let message: Message = serde_json::from_value(message).map_err(|_| UNUSUAL)?;
                let content = Value::from(message.content.as_str());
                messages.push(message);
                content
            } else {
                return Err(UNUSUAL);
            };
            sent.push(json!({"role": row.role, "content": content, "message_id": row.id}));
        }
        sent.drain(..sent.len().saturating_sub(DECISION_ROWS));
        let last = rows.iter().rfind(|row| !row.is_call_notice());
        let size: usize = messages
            .iter()
            .map(|message| message.content.chars().count())
            .sum();
        let problem = if loaded.failures != 0 {
            Some("voice_direct_history_undecrypted")
        } else if loaded.archived != 0 {
            Some("voice_direct_history_archived")
        } else if loaded.stored > messages.len() {
            Some("voice_direct_history_not_cached")
        } else if last.is_some_and(|row| row.role != "assistant") {
            // The previous answer must already be part of the conversation.
            Some("voice_direct_history_unanswered")
        } else if size > MAX_CHARACTERS {
            Some("voice_direct_history_long")
        } else {
            None
        };
        match problem {
            Some(problem) => Err(problem),
            None => Ok(Self {
                category: last.and_then(|row| row.category.clone()),
                messages,
                ids,
                sent,
                clock: loaded.clock,
            }),
        }
    }

    /// The rows the browser will send for the decision about `words`.
    pub(crate) fn decision_rows(&self, words: &str) -> Value {
        let question = json!({"role": "user", "content": words});
        self.sent.iter().cloned().chain([question]).collect()
    }

    /// True when the chat still holds exactly these messages besides `turn`.
    pub(crate) fn unchanged(&self, stored: &Value, turn: &str) -> bool {
        stored.as_array().is_some_and(|stored| {
            stored
                .iter()
                .map(Value::as_str)
                .filter(|id| *id != Some(turn))
                .eq(self.ids.iter().map(|id| Some(id.as_str())))
        })
    }
}

#[cfg(test)]
#[path = "history_tests.rs"]
mod tests;
