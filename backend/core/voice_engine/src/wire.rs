//! Messages between the API and the engine, one JSON object per line.
//!
//! They carry conversation text and provider keys, so none of these types can
//! be printed, and a broken line is reported without its content.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::protocol::Key;

/// Everything the API knows at the start of the call.
#[derive(Deserialize)]
pub(crate) struct Setup {
    /// The call's own chat. Prepared answers belong to no other one.
    pub(crate) chat: String,
    /// One typed question instead of a call: its words come finished, and nothing is spoken.
    #[serde(default)]
    pub(crate) typed: bool,
    /// Mate category and language expected for the first answer.
    pub(crate) category: String,
    pub(crate) language: String,
    pub(crate) prompt: PromptParts,
    pub(crate) models: Vec<Model>,
}

/// The API's own instruction texts; `prompt` only puts them in order.
#[derive(Deserialize)]
pub(crate) struct PromptParts {
    /// The base instruction file, by name.
    pub(crate) base: Map<String, Value>,
    /// Voice-mode instructions of each Mate, by category.
    pub(crate) mates: BTreeMap<String, String>,
    pub(crate) voice: String,
    pub(crate) delivery: String,
    pub(crate) questions: String,
    pub(crate) no_suggestions: String,
    pub(crate) suggestion_reminder: String,
    pub(crate) apps: Vec<String>,
    pub(crate) apps_enabled: bool,
    pub(crate) suggestions: bool,
    pub(crate) wikipedia: String,
    /// The account gets pictures on its chats, so the model writes their data too.
    #[serde(default)]
    pub(crate) pictures: bool,
    /// Ready-made sentence by language for a hand-over without words of its own.
    pub(crate) starts: BTreeMap<String, String>,
}

/// One model the account may use, in the ordinary order.
#[derive(Deserialize)]
pub(crate) struct Model {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) server: String,
    pub(crate) server_model: String,
    /// The provider's address when the operator chose another region.
    #[serde(default)]
    pub(crate) base: Option<String>,
    /// Absent when this server has no direct connection to the provider.
    pub(crate) key: Option<Key>,
}

/// Message from the API.
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub(crate) enum Input {
    Open {
        setup: Box<Setup>,
    },
    /// Unfinished words. They can prepare an answer but never cause speech.
    Heard {
        turn: String,
        text: String,
        /// The microphone confirmed a pause: these may be the last words.
        #[serde(default)]
        quiet: bool,
    },
    /// The exact finished words.
    Finished {
        turn: String,
        text: String,
    },
    /// The turn was placed in a chat and passed the API's admission.
    Admitted {
        turn: String,
        admission: Box<Admission>,
    },
    /// Whether the user's message was stored.
    Saved {
        turn: String,
        ok: bool,
    },
    /// Forget a turn that is not answered here.
    Drop {
        turn: String,
    },
    /// Answer to a [`Output::Call`]. A missing value means that it failed.
    Reply {
        id: u64,
        #[serde(default)]
        value: Value,
    },
    /// The call ended. Answers already being spoken still complete as text.
    Hangup,
}

/// Facts about one admitted turn.
#[derive(Clone, Deserialize)]
pub(crate) struct Admission {
    pub(crate) chat: String,
    pub(crate) utterance: String,
    /// The browser's bounded view of the conversation, passed through unread.
    pub(crate) history: Value,
    pub(crate) previous_category: Option<String>,
    pub(crate) wellbeing_scores: Value,
    pub(crate) source_version: Value,
    /// Context or choices that only the ordinary path can honour.
    pub(crate) special: bool,
}

/// Message to the API.
#[derive(Serialize)]
#[serde(tag = "ev", rename_all = "snake_case")]
pub(crate) enum Output<'a> {
    /// Run one of the API's own functions.
    Call {
        id: u64,
        name: &'a str,
        turn: &'a str,
        args: Value,
    },
    /// Content-free timing mark, `ago` milliseconds in the past.
    Mark {
        turn: &'a str,
        name: &'a str,
        ago: u64,
    },
    /// Whether the engine speaks this turn; otherwise the ordinary path does.
    Verdict { turn: &'a str, spoken: bool },
}
