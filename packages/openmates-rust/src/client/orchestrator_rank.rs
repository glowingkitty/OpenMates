//! Picks the chats a sentence of the orchestrator conversation may belong to.
//!
//! Runs on the device over locally decrypted titles and summaries, so a question to the
//! server names only the few best matches, never the user's chat list. Pure and
//! deterministic: the shell hands in candidates it already holds. The titles come back as
//! they are; private details are replaced before a question is sent. Wire contract:
//! `docs/plans/timeline-interface/wire-contract.md` section 5; spec
//! `specifications/features/conversation-routing`.
use serde::{Deserialize, Serialize};
use std::cmp::Reverse;

/// Most chats one question may name.
pub const MAX_CHAT_RECORDS: usize = 8;
const MAX_TITLE_CHARS: usize = 200;
const MAX_LINE_CHARS: usize = 140;
/// Shorter words ("the", "is", "an") match nearly every chat and say nothing.
const MIN_WORD_CHARS: usize = 3;
/// From this length on, words also match by their beginning ("invoice", "invoices").
const MIN_PREFIX_CHARS: usize = 4;
const TITLE_WEIGHT: u32 = 3;
const TEXT_WEIGHT: u32 = 1;

/// State of a chat as the timeline shows it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecordState {
    /// An answer is being written right now.
    Running,
    /// The chat holds a question the user has not answered.
    NeedsYou,
    /// Everything else.
    Done,
}

/// One chat the device could name, with its decrypted texts.
#[derive(Debug, Clone, Deserialize)]
pub struct ChatCandidate {
    /// Chat id.
    pub chat_id: String,
    /// Decrypted title.
    pub title: String,
    /// Short line: what happens now.
    #[serde(default)]
    pub line: Option<String>,
    /// Decrypted summary; used for matching only, never sent.
    #[serde(default)]
    pub summary: Option<String>,
    /// State shown in the timeline.
    pub state: RecordState,
    /// Project of the chat, when known.
    #[serde(default)]
    pub project_id: Option<String>,
    /// Last activity; any unit, only compared.
    #[serde(default)]
    pub last_activity: i64,
}

/// One chat that fits the sentence.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatRecord {
    /// Chat id.
    pub chat_id: String,
    /// Title, at most 200 characters.
    pub title: String,
    /// Line, at most 140 characters; empty when the chat has none.
    pub line: String,
    /// State shown in the timeline.
    pub state: RecordState,
    /// Project of the chat, when known.
    pub project_id: Option<String>,
}

fn words(text: &str) -> Vec<String> {
    text.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| word.chars().count() >= MIN_WORD_CHARS)
        .map(str::to_owned)
        .collect()
}

fn same_word(a: &str, b: &str) -> bool {
    a == b
        || (a.chars().count().min(b.chars().count()) >= MIN_PREFIX_CHARS
            && (a.starts_with(b) || b.starts_with(a)))
}

/// Number of query words found in `text`.
fn hits(query: &[String], text: &str) -> u32 {
    let found = words(text);
    let count = query
        .iter()
        .filter(|word| found.iter().any(|other| same_word(word, other)))
        .count();
    u32::try_from(count).unwrap_or(u32::MAX)
}

fn cut(text: &str, max: usize) -> String {
    text.trim().chars().take(max).collect()
}

/// The at most [`MAX_CHAT_RECORDS`] chats that fit what the user wrote.
///
/// Matching chats come first (title counts more than summary), then chats that wait for
/// the user or are working, then the most recently used ones, so "what is waiting for me?"
/// finds something without naming a chat. Chats without a title are left out: the user
/// could not recognise them.
pub fn rank_chats(message: &str, candidates: &[ChatCandidate]) -> Vec<ChatRecord> {
    let mut query = words(message);
    query.sort();
    query.dedup();
    let mut scored: Vec<(u32, u8, &ChatCandidate)> = candidates
        .iter()
        .filter(|chat| !chat.title.trim().is_empty())
        .map(|chat| {
            let text = format!(
                "{} {}",
                chat.line.as_deref().unwrap_or(""),
                chat.summary.as_deref().unwrap_or("")
            );
            let score =
                hits(&query, &chat.title) * TITLE_WEIGHT + hits(&query, &text) * TEXT_WEIGHT;
            let open = match chat.state {
                RecordState::NeedsYou => 2,
                RecordState::Running => 1,
                RecordState::Done => 0,
            };
            (score, open, chat)
        })
        .collect();
    // The id breaks ties, so the same input always gives the same records.
    scored.sort_by(|a, b| {
        (Reverse((a.0, a.1, a.2.last_activity)), &a.2.chat_id)
            .cmp(&(Reverse((b.0, b.1, b.2.last_activity)), &b.2.chat_id))
    });
    scored
        .into_iter()
        .take(MAX_CHAT_RECORDS)
        .map(|(_, _, chat)| ChatRecord {
            chat_id: chat.chat_id.clone(),
            title: cut(&chat.title, MAX_TITLE_CHARS),
            // Never the summary: it is matched on the device and must not leave it.
            line: cut(chat.line.as_deref().unwrap_or(""), MAX_LINE_CHARS),
            state: chat.state,
            project_id: chat.project_id.clone(),
        })
        .collect()
}

#[cfg(test)]
#[path = "orchestrator_rank_tests.rs"]
mod tests;
