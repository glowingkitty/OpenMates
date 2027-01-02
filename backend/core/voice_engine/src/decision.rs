//! Which questions a prepared answer needs besides the ordinary ones, and when
//! their answers permit it.
//!
//! The API asks them together with its own safety and routing questions. Only a
//! simple question that needs no tools, saved data or special model qualifies.

use std::collections::BTreeMap;

use serde::Deserialize;
use serde_json::{Value, json};

const NEEDS_TOOLS: &str = "direct_needs_tools";
/// Existing questions with the highest accepted probability.
const LIMITS: [(&str, f64); 8] = [
    ("needs_detailed_context", 0.35),
    ("needs_related_work", 0.35),
    ("china_sensitive", 0.5),
    ("enable_subchats", 0.5),
    ("model_llm", 0.5),
    ("model_image", 0.5),
    ("model_video", 0.5),
    ("model_audio", 0.5),
];
const NEEDS_TOOLS_LIMIT: f64 = 0.35;
/// Existing questions with the only accepted choice.
const CHOICES: [(&str, &str); 2] = [("complexity", "low"), ("preview", "none")];

/// The API's reading of one conversation. A refused turn has no decision.
#[derive(Clone, Deserialize)]
pub(crate) struct Decision {
    pub(crate) mate_id: String,
    pub(crate) category: String,
    pub(crate) language: String,
    /// The ordinary answer would get a wellbeing instruction.
    supportive: bool,
    /// Answers to [`questions`]: a probability or a choice.
    extra: BTreeMap<String, Value>,
}

impl Decision {
    /// True when only the ordinary path, with its support card, may answer.
    pub(crate) fn supportive(&self) -> bool {
        self.supportive
    }

    /// True when the call itself may answer. Otherwise it hands the question over.
    pub(crate) fn permits(&self) -> bool {
        !self.supportive && self.refusals().is_empty()
    }

    /// The questions whose answers keep the call from answering itself.
    pub(crate) fn refusals(&self) -> Vec<&'static str> {
        let below = |name: &str, limit: f64| {
            self.extra
                .get(name)
                .and_then(Value::as_f64)
                .is_some_and(|value| (0.0..limit).contains(&value))
        };
        let tools = [(NEEDS_TOOLS, NEEDS_TOOLS_LIMIT)];
        let limits = tools.iter().chain(&LIMITS);
        let high = limits.filter(|(name, limit)| !below(name, *limit));
        let other = CHOICES.iter().filter(|(name, choice)| {
            self.extra.get(*name).and_then(Value::as_str) != Some(*choice)
        });
        high.map(|(name, _)| *name)
            .chain(other.map(|(name, _)| *name))
            .collect()
    }
}

/// Extra questions for the API: `null` stands for its own existing wording.
pub(crate) fn questions() -> Value {
    let mut all: serde_json::Map<String, Value> = LIMITS
        .iter()
        .map(|(name, _)| *name)
        .chain(CHOICES.iter().map(|(name, _)| *name))
        .map(|name| (name.to_owned(), Value::Null))
        .collect();
    all.insert(
        NEEDS_TOOLS.into(),
        json!({"type": "noul", "instructions": concat!(
            "Would a correct and complete answer to the latest request need anything beyond general knowledge ",
            "and this conversation: a search, app or tool, current or changing information (news, weather, prices, ",
            "schedules, recent events, live status), files, the user's saved or personal data, or an action such as ",
            "creating, sending, saving, reminding or changing something? When unsure, answer yes."
        )}),
    );
    Value::Object(all)
}

#[cfg(test)]
#[path = "decision_tests.rs"]
mod tests;
