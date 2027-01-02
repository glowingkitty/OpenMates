//! Accepts a conversation only when it is certainly complete.
//!
//! The API reads and decrypts the messages. Whatever cannot be shown to be the
//! whole plain dialogue makes the turn ineligible for a prepared answer.

use serde::Deserialize;
use serde_json::{Value, json};

use crate::protocol::{Message, Role};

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

/// Every earlier message of the chat, in order.
pub(crate) struct History {
    pub(crate) messages: Vec<Message>,
    pub(crate) ids: Vec<String>,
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
        let messages: Vec<Message> = loaded
            .messages
            .into_iter()
            .map(serde_json::from_value)
            .collect::<Result<_, _>>()
            .map_err(|_| UNUSUAL)?;
        let ids: Vec<String> = rows
            .iter()
            .map(|row| row.id.clone().filter(|id| !id.is_empty()))
            .collect::<Option<_>>()
            .ok_or(UNUSUAL)?;
        let plain = rows.iter().all(|row| {
            matches!(row.role.as_str(), "user" | "assistant")
                && row
                    .content
                    .as_str()
                    .is_some_and(|text| !text.trim().is_empty())
        });
        let size: usize = messages
            .iter()
            .map(|message| message.content.chars().count())
            .sum();
        let problem = if !plain {
            Some(UNUSUAL)
        } else if loaded.failures != 0 {
            Some("voice_direct_history_undecrypted")
        } else if loaded.archived != 0 {
            Some("voice_direct_history_archived")
        } else if rows.len() != loaded.cached || rows.len() != messages.len() {
            Some("voice_direct_history_unmatched")
        } else if loaded.stored > rows.len() {
            Some("voice_direct_history_not_cached")
        } else if rows.last().is_some_and(|row| row.role != "assistant") {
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
                category: rows.last().and_then(|row| row.category.clone()),
                messages,
                ids,
                clock: loaded.clock,
            }),
        }
    }

    /// The rows the browser will send for the decision about `words`.
    pub(crate) fn decision_rows(&self, words: &str) -> Value {
        let skip = self.messages.len().saturating_sub(DECISION_ROWS);
        self.messages
            .iter()
            .zip(&self.ids)
            .skip(skip)
            .map(|(message, id)| {
                let role = match message.role {
                    Role::User => "user",
                    Role::Assistant => "assistant",
                };
                json!({"role": role, "content": message.content, "message_id": id})
            })
            .chain(std::iter::once(json!({"role": "user", "content": words})))
            .collect()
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
