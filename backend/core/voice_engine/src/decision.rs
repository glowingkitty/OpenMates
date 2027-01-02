//! Which questions a prepared answer needs besides the ordinary ones, and when
//! their answers permit it.
//!
//! The API asks them together with its own safety and routing questions. Only a
//! simple question that needs no tools, saved data or special model qualifies.

use std::collections::BTreeMap;

use serde::Deserialize;
use serde_json::{Value, json};

const NEEDS_TOOLS: &str = "direct_needs_tools";
const NEEDS_REASONING: &str = "direct_needs_reasoning";
const NEEDS_SAVED: &str = "direct_needs_saved";
const DETAILED_CONTEXT: &str = "needs_detailed_context";
const RELATED_WORK: &str = "needs_related_work";
/// Existing questions with the highest accepted probability.
const LIMITS: [(&str, f64); 8] = [
    (DETAILED_CONTEXT, 0.35),
    (RELATED_WORK, 0.35),
    ("china_sensitive", 0.5),
    ("enable_subchats", 0.5),
    ("model_llm", 0.5),
    ("model_image", 0.5),
    ("model_video", 0.5),
    ("model_audio", 0.5),
];
const NEEDS_TOOLS_LIMIT: f64 = 0.35;
const NEEDS_REASONING_LIMIT: f64 = 0.35;
/// Stricter than the others: it overrules the existing question about detailed context.
const NEEDS_SAVED_LIMIT: f64 = 0.2;
const COMPLEXITY: &str = "complexity";
/// Result cards, which a call never shows, count only with this certainty that nothing is looked up.
const CARD_TOOLS_LIMIT: f64 = 0.2;
/// Existing question with the choice that is always accepted.
const PREVIEW: (&str, &str) = ("preview", "none");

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
    pub(crate) fn permits(&self, typed: bool) -> bool {
        !self.supportive && self.refusals(typed).is_empty()
    }

    /// The questions whose answers keep the call from answering itself.
    pub(crate) fn refusals(&self, typed: bool) -> Vec<&'static str> {
        let below = |name: &str, limit: f64| {
            self.extra
                .get(name)
                .and_then(Value::as_f64)
                .is_some_and(|value| (0.0..limit).contains(&value))
        };
        let tools = [(NEEDS_TOOLS, NEEDS_TOOLS_LIMIT)];
        let limits = tools.iter().chain(&LIMITS);
        // The ordinary routing reads "how many people live there?" as needing what was said before,
        // and the call has that. Only what is saved elsewhere needs the ordinary path.
        let in_call = below(DETAILED_CONTEXT, 1.01) && below(NEEDS_SAVED, NEEDS_SAVED_LIMIT);
        let high = limits
            .filter(|(name, limit)| !below(name, *limit))
            .filter(|(name, _)| !(in_call && *name == DETAILED_CONTEXT))
            // The same "there" also reads as earlier work. Work in another chat is "saved" too.
            .filter(|(name, _)| {
                !(in_call && !typed && *name == RELATED_WORK && below(RELATED_WORK, 1.01))
            });
        let choice = |name: &str| self.extra.get(name).and_then(Value::as_str);
        // The ordinary routing calls each comparison "medium", also one of two well-known facts.
        let simple = match choice(COMPLEXITY) {
            Some("low") => true,
            Some("medium") => below(NEEDS_REASONING, NEEDS_REASONING_LIMIT),
            _ => false,
        };
        // The ordinary routing likes a picture or a result card beside a plain fact. Spoken, the fact
        // is the answer. Things that are made (code, a letter, a date) stay with the ordinary path.
        let plain = choice(PREVIEW.0).is_some_and(|kind| {
            kind == PREVIEW.1
                || !typed
                    && (kind == "image" || kind.contains('.'))
                    && below(NEEDS_TOOLS, CARD_TOOLS_LIMIT)
                    && below(NEEDS_SAVED, NEEDS_SAVED_LIMIT)
                    && below(NEEDS_REASONING, NEEDS_REASONING_LIMIT)
        });
        high.map(|(name, _)| *name)
            .chain((!simple).then_some(COMPLEXITY))
            .chain((!plain).then_some(PREVIEW.0))
            .collect()
    }
}

/// Extra questions for the API: `null` stands for its own existing wording.
pub(crate) fn questions() -> Value {
    let mut all: serde_json::Map<String, Value> = LIMITS
        .iter()
        .map(|(name, _)| *name)
        .chain([COMPLEXITY, PREVIEW.0])
        .map(|name| (name.to_owned(), Value::Null))
        .collect();
    all.insert(
        NEEDS_TOOLS.into(),
        json!({"type": "noul", "instructions": concat!(
            "Would a correct and complete answer to the latest request need anything beyond general knowledge ",
            "and this conversation: a search, app or tool, really current information (weather, prices, news, results, ",
            "opening hours, schedules, live status, recent events, who holds an office, title or record now), files, ",
            "the user's saved or personal data, or an action such as creating, sending, saving, reminding or changing ",
            "something? Well-known facts that change slowly are general knowledge, so no: how many people live in a ",
            "city or country, a height, a size, a distance, the age of a well-known person or building; also when ",
            "the request names its subject only by 'there', 'it' or 'they' and this conversation says what is meant. ",
            "When unsure, answer yes."
        )}),
    );
    all.insert(
        NEEDS_REASONING.into(),
        json!({"type": "noul", "instructions": concat!(
            "Would a good spoken answer to the latest request need more than one to three sentences of well-known facts: ",
            "several steps of reasoning, a calculation, weighing options for the user, advice on a decision, a plan, ",
            "debugging, or a longer text? Saying which of two well-known things is bigger, older or farther away is no. ",
            "When unsure, answer yes."
        )}),
    );
    all.insert(
        NEEDS_SAVED.into(),
        json!({"type": "noul", "instructions": concat!(
            "Does the latest request need something saved outside this conversation: a Focus, a saved Workflow, an app ",
            "or personal Memory, a private Project or Plan, a connected account, a guide for diagrams or mind maps, or ",
            "another chat or Task? What was said earlier in this same conversation is no. When unsure, answer yes."
        )}),
    );
    Value::Object(all)
}

#[cfg(test)]
#[path = "decision_tests.rs"]
mod tests;
