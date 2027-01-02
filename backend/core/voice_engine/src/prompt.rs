//! Puts the API's instruction texts in the order the ordinary answer uses for
//! a turn without tools.
//!
//! The part that stays the same during the call comes first, so the provider
//! can keep it in its cache. The texts themselves belong to the API.

use serde_json::Value;

use crate::history::History;
use crate::marker::HANDOFF;
use crate::protocol::Context;
use crate::provider::{MODEL_ID, MODEL_NAME};
use crate::wire::PromptParts;

const LANGUAGES: [(&str, &str); 19] = [
    ("de", "German"),
    ("zh", "Chinese"),
    ("es", "Spanish"),
    ("fr", "French"),
    ("pt", "Portuguese"),
    ("ru", "Russian"),
    ("ja", "Japanese"),
    ("ko", "Korean"),
    ("it", "Italian"),
    ("tr", "Turkish"),
    ("vi", "Vietnamese"),
    ("id", "Indonesian"),
    ("pl", "Polish"),
    ("nl", "Dutch"),
    ("ar", "Arabic"),
    ("hi", "Hindi"),
    ("th", "Thai"),
    ("cs", "Czech"),
    ("sv", "Swedish"),
];

/// Instructions of one call.
pub(crate) struct Prompt {
    stable: String,
    identity: String,
    parts: PromptParts,
    /// For a typed question: the answer is read, and a hand-over has no words.
    typed: bool,
    /// Estimated tokens of the picture's instruction; zero without one.
    pub(crate) picture_tokens: u64,
}

fn joined(parts: &[&str]) -> String {
    let filled: Vec<&str> = parts
        .iter()
        .copied()
        .filter(|part| !part.is_empty())
        .collect();
    filled.join("\n\n")
}

/// Takes the place of the general request to add links: nothing was looked up, so a page named from
/// memory would pass for a source. The rule against invented addresses stays beside it.
const SOURCES: &str = "You have searched nothing and opened no page in this turn. Add a link to a website \
    only if its exact address already stands in this conversation, and never name a website, page or \
    organisation as the source of what you say unless it stands there. `wiki:` links and links into the \
    app stay as described.";

/// Said again beside the question: far up among the rules alone, the model leaves the data out.
const ANSWER_ORDER: &str = "Write this answer in this order. 1. The short answer: one to three sentences that already answer \
    the question. 2. At once, before anything longer, the ```answer_picture block with the data of the \
    picture, as described above: a line with three backticks and answer_picture, the data, a line with \
    three backticks, and no other mark around it. Its big words (the `answer`, or the `title` of an \
    `explanation`) are two to four short words, at most 22 letters: a longer one is thrown away with \
    its picture. 3. Only if more helps, the longer details: they go on from the short answer and do not \
    repeat it. Steps, a list or a longer explanation always stand after the block, never before it. \
    Almost every answer gets the block: steps, a reason, a tip and a number all have something to show. \
    Leave it out only if there is no fact to show, as in a greeting. With [[HANDOFF]] write no block. \
    Do not include internal or system XML tags in your answer.";

/// Where a call answers at once and where it must look something up.
const KNOWN_FACTS: &str = "Well-known facts that change slowly (how many people live somewhere, a height, a size, \
    a distance, the age of a well-known person or building) are not current information: answer them at once, \
    rounded and said as what they are, for example \"about 550,000\", also when the question names its subject only by \"there\" or \"it\" and \
    this conversation says what is meant. Do not hand over such a question to check the number. If you are not sure of such a fact, do not \
    guess. Weather, prices, news, results, opening hours, who holds an office, title or record now and the \
    user's own data are current or personal: never say them from memory.";

impl Prompt {
    /// Prepare the shared part; `None` when a required instruction is missing.
    pub(crate) fn new(parts: PromptParts, typed: bool) -> Option<Self> {
        let base = |name: &str| parts.base.get(name).and_then(Value::as_str).unwrap_or("");
        let required = |name: &str| Some(base(name)).filter(|text| !text.is_empty());
        let when = |wanted: bool, name: &str| if wanted { base(name) } else { "" };
        let apps = !parts.apps.is_empty();
        let names = if apps {
            parts.apps.join(", ")
        } else {
            "none (no apps available)".to_owned()
        };
        let wikipedia = format!(
            "For all `wiki:` inline links, use article titles from {}.wikipedia.org only. Do not use English \
             Wikipedia titles unless the user's UI language is English.",
            parts.wikipedia
        );
        let picture = match (parts.pictures, typed) {
            (false, _) => String::new(),
            (true, false) => openmates_answer_picture::instruction_after_answer(),
            (true, true) => openmates_answer_picture::instruction_in_answer(),
        };
        let stable = joined(&[
            required("base_ethics_instruction")?,
            required("base_privacy_instruction")?,
            when(parts.suggestions, "follow_up_instruction"),
            base("base_answer_composition_instruction"),
            SOURCES,
            base("base_wikipedia_linking_instruction"),
            base("base_url_sourcing_instruction"),
            base("base_code_block_instruction"),
            base("base_document_generation_instruction"),
            base("base_sheet_formulas_instruction"),
            base("base_temporal_awareness_instruction"),
            &base("base_capabilities_instruction").replace("{AVAILABLE_APPS}", &names),
            &wikipedia,
            when(
                apps && parts.apps_enabled,
                "base_app_deep_linking_instruction",
            ),
            when(apps, "base_settings_memories_deep_link_instruction"),
            if parts.suggestions {
                ""
            } else {
                &parts.no_suggestions
            },
            &parts.questions,
            &picture,
        ]);
        // The provider module fills in the model that really answers.
        let identity = required("creator_and_used_model_instruction")?
            .replace("{MODEL_NAME}", MODEL_NAME)
            .replace("{MODEL_ID}", MODEL_ID);
        Some(Self {
            stable,
            identity,
            parts,
            typed,
            picture_tokens: picture.len() as u64 / 4,
        })
    }

    /// Ready-made sentence for a hand-over; `None` for an unsupported language.
    pub(crate) fn start(&self, language: &str) -> Option<&str> {
        self.parts.starts.get(language).map(String::as_str)
    }

    /// Context of one answer; `None` for an unknown Mate.
    pub(crate) fn context(
        &self,
        category: &str,
        language: &str,
        history: Option<&History>,
    ) -> Option<Context> {
        let mate = self.parts.mates.get(category)?;
        let spoken = LANGUAGES
            .iter()
            .find(|(code, _)| *code == language)
            .map_or(language, |(_, name)| name);
        let reply_language = if language == "en" {
            String::new()
        } else {
            format!(
                "IMPORTANT: The user is communicating in {spoken}. You MUST respond entirely in {spoken}. \
                 Do not switch to any other language under any circumstances."
            )
        };
        let handoff = if self.typed {
            format!(
                "This turn has no tools and no access to other information. If a correct and complete answer needs \
                 a tool or app, current or external information, files, the user's saved data or other chats, an \
                 action, or careful long work, reply with exactly {HANDOFF} and nothing else: another step then \
                 answers. Never say that you cannot look something up or do something. Otherwise answer in full, \
                 as you would in any chat."
            )
        } else {
            Self::spoken_handoff()
        };
        let reminder = if self.parts.suggestions {
            self.parts.suggestion_reminder.as_str()
        } else {
            ""
        };
        let order = if self.typed && self.parts.pictures {
            ANSWER_ORDER
        } else {
            ""
        };
        // How to speak does not belong into an answer that is read.
        let (voice, delivery) = if self.typed {
            ("", "")
        } else {
            (self.parts.voice.as_str(), self.parts.delivery.as_str())
        };
        Some(Context {
            stable: self.stable.clone(),
            tail: joined(&[
                mate,
                &self.identity,
                &reply_language,
                voice,
                delivery,
                history.map_or("", |history| history.clock.as_str()),
                &handoff,
                order,
                KNOWN_FACTS,
                reminder,
            ]),
            history: history.map_or_else(Vec::new, |history| history.messages.clone()),
        })
    }

    /// How a call hands a question over, and how it begins an answer of its own.
    fn spoken_handoff() -> String {
        format!(
            "This turn has no tools and no access to other information. If a correct and complete answer needs a \
             tool or app, current or external information, files, the user's saved data or other chats, an action, \
             or careful long work, hand over: start your reply with exactly {HANDOFF}, then write one short, honest \
             sentence of at most ten words that says what is being started for the user, and stop. The user hears \
             this sentence while the full answer is prepared. It contains no result, name, number or date, does not \
             repeat the question and does not claim that anything is done. Never say that you cannot look something \
             up or do something, and never announce a later step without {HANDOFF}. For a question you answer \
             yourself, make the first sentence short: at most ten words that already answer, then the rest."
        )
    }
}

#[cfg(test)]
#[path = "prompt_tests.rs"]
mod tests;
