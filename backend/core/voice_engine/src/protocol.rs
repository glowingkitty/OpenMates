//! Data shared by the parts of the voice engine: model routes, the context of
//! an answer, and the requests and events of the model session.
//!
//! Context and routes hold conversation text and provider keys, so none of
//! these types can be printed.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use zeroize::Zeroizing;

/// Request format a model route speaks.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Kind {
    /// Anthropic Messages.
    Anthropic,
    /// Gemini `streamGenerateContent`.
    Gemini,
    /// OpenAI-compatible chat completions.
    Openai,
}

/// One permitted model, in the order the ordinary path would try them.
#[derive(Clone)]
pub(crate) struct Route {
    /// Catalogue id reported back for billing.
    pub(crate) id: String,
    /// Name the instructions give this model, see `provider::MODEL_NAME`.
    pub(crate) name: String,
    pub(crate) kind: Kind,
    pub(crate) url: String,
    pub(crate) key: Key,
    /// Provider options such as the reasoning level, merged into each request.
    pub(crate) options: serde_json::Map<String, Value>,
}

/// Provider credential, wiped from memory when the call ends.
#[derive(Clone, Deserialize)]
#[serde(from = "String")]
pub(crate) struct Key(pub(crate) Zeroizing<String>);

impl From<String> for Key {
    fn from(value: String) -> Self {
        Self(Zeroizing::new(value))
    }
}

/// One earlier message of the conversation.
#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Message {
    pub(crate) role: Role,
    pub(crate) content: String,
}

/// Speaker of an earlier message.
#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Role {
    User,
    Assistant,
}

/// Everything besides the spoken words that shapes an answer. An early answer
/// is kept only when this is identical at the end of the turn.
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct Context {
    /// Instructions that stay the same during the call and can be cached.
    pub(crate) stable: String,
    /// Instructions of this turn, such as the clock.
    pub(crate) tail: String,
    pub(crate) history: Vec<Message>,
}

/// Request to the model session.
pub(crate) enum Request {
    /// First request: the permitted models and the context to prepare.
    Open {
        routes: Vec<Route>,
        context: Context,
        /// Ask every model for a few words now, so that it is warm for the first question.
        warm: bool,
    },
    /// Set the context for a turn before or while words arrive.
    Context { turn: String, context: Context },
    /// Unfinished words of a turn; `quiet` after the microphone confirmed a pause.
    Partial {
        turn: String,
        text: String,
        quiet: bool,
    },
    /// Exact finished words of a turn. Its answer is streamed from here on.
    Final { turn: String, text: String },
    /// Drop everything of a turn.
    Cancel { turn: String },
}

/// Token counts as the provider reported them.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Usage {
    pub(crate) input: u64,
    pub(crate) output: u64,
    pub(crate) cache_read: u64,
    pub(crate) cache_write: u64,
    pub(crate) reasoning: u64,
    pub(crate) request_id: Option<String>,
}

impl Usage {
    /// What the person pays for: without the picture, which the service pays like every other one.
    ///
    /// The provider gives one count for everything, so both shares are estimated, and rather too high:
    /// `instruction` tokens of the request, and of the answer everything but `spoken` of its `written` bytes.
    pub(crate) fn without_picture(
        mut self,
        instruction: u64,
        (spoken, written): (usize, usize),
        cached_is_part_of_input: bool,
    ) -> Self {
        let cached = [&mut self.cache_write, &mut self.cache_read]
            .into_iter()
            .find(|tokens| **tokens >= instruction);
        if cached.is_none() || cached_is_part_of_input {
            self.input = self.input.saturating_sub(instruction);
        }
        if let Some(tokens) = cached {
            *tokens -= instruction;
        }
        if spoken < written {
            self.output = self.output * spoken as u64 / written as u64;
        }
        self
    }
}

/// Event of the model session.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Event {
    /// A route answered or refused its warm-up request.
    Route { route: String, usable: bool },
    /// An answer was started on unfinished words.
    Speculated { turn: String },
    /// The answer of the finished words is chosen.
    Selected {
        turn: String,
        early: bool,
        /// Head start: how long the chosen answer was already being written.
        ahead: Duration,
    },
    /// Next text of the chosen answer.
    Delta { turn: String, text: String },
    /// The chosen answer is complete.
    Done {
        turn: String,
        route: String,
        usage: Usage,
    },
    /// The model hands the question over. Text that still follows says so aloud.
    Handoff { turn: String },
    /// No permitted model finished an answer.
    Failed {
        turn: String,
        category: &'static str,
    },
}
