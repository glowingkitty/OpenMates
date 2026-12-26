//! Stand-ins for private details inside one question of the one conversation.
//!
//! The device's check judges each place alone and numbers every find anew: it may replace a name
//! in a title and leave it in the sentence. Here a detail it found once is hidden wherever it
//! stands, always behind the same stand-in, which can only hide more. The stand-ins are numbered
//! afresh for every question, so nobody can follow a person from one question to the next.

use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet};

use serde::Deserialize;

/// Kind of a stand-in that does not say its own, such as one the person chose.
const UNNAMED_KIND: &str = "PRIVATE";

/// A personal detail the device's check replaced, and what stands there instead.
#[derive(Clone, PartialEq, Eq, Deserialize)]
pub struct Hidden {
    /// The text that stands for the detail, such as `[PERSON_NAME_1_…]`.
    pub stand_in: String,
    /// The detail itself; it never leaves the device with a question.
    pub original: String,
}

impl std::fmt::Debug for Hidden {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Hidden")
            .field("stand_in", &self.stand_in)
            .finish_non_exhaustive()
    }
}

/// The hidden details of one question with their stand-ins in it.
pub(super) struct StandIns<'a> {
    /// What to look for and what to write instead, the longest first: "Ann Lee" before "Ann".
    known: Vec<(&'a str, String)>,
    /// The details alone, each once.
    originals: BTreeSet<&'a str>,
}

/// `[PERSON_NAME_1_…]` is a `PERSON_NAME`.
fn kind(stand_in: &str) -> &str {
    let inner = stand_in.trim_start_matches('[').trim_end_matches(']');
    let end = inner
        .char_indices()
        .find(|&(at, c)| c == '_' && inner[at + 1..].starts_with(|c: char| c.is_ascii_digit()))
        .map(|(at, _)| at);
    match end {
        Some(end)
            if inner[..end]
                .bytes()
                .all(|b| b.is_ascii_uppercase() || b == b'_') =>
        {
            &inner[..end]
        }
        _ => UNNAMED_KIND,
    }
}

/// The text behind `what` when `rest` starts with it as a whole word. A genitive "s" may follow.
fn after_word<'t>(before: Option<char>, rest: &'t str, what: &str) -> Option<&'t str> {
    let after = rest.strip_prefix(what)?;
    let inside = |c: Option<char>| c.is_some_and(char::is_alphanumeric);
    if inside(before) && inside(what.chars().next()) {
        return None;
    }
    let ends = after.strip_prefix('s').unwrap_or(after);
    let cut_word = inside(what.chars().last()) && inside(ends.chars().next());
    (!cut_word).then_some(after)
}

impl<'a> StandIns<'a> {
    pub(super) fn new(hidden: &'a [Hidden]) -> Self {
        let mut counts: BTreeMap<&str, usize> = BTreeMap::new();
        let mut names: BTreeMap<&str, String> = BTreeMap::new();
        let mut known = Vec::new();
        for Hidden { stand_in, original } in hidden {
            if stand_in.trim().is_empty() || original.trim().is_empty() {
                continue;
            }
            let name = names.entry(original.as_str()).or_insert_with(|| {
                let kind = kind(stand_in);
                let count = counts.entry(kind).or_default();
                *count += 1;
                format!("[{kind}_{count}]")
            });
            known.push((stand_in.as_str(), name.clone()));
            known.push((original.as_str(), name.clone()));
        }
        known.sort_by_key(|(what, _)| Reverse(what.len()));
        Self {
            known,
            originals: names.into_keys().collect(),
        }
    }

    /// The text with every known detail hidden.
    pub(super) fn hide(&self, text: &str) -> String {
        let mut safe = String::with_capacity(text.len());
        let (mut rest, mut before) = (text, None);
        while let Some(next) = rest.chars().next() {
            let found = self
                .known
                .iter()
                .find_map(|(what, name)| Some((name, after_word(before, rest, what)?)));
            if let Some((name, after)) = found {
                safe.push_str(name);
                (rest, before) = (after, Some(']'));
            } else {
                safe.push(next);
                (rest, before) = (&rest[next.len_utf8()..], Some(next));
            }
        }
        safe
    }

    /// The details that stand in a text of the device, in the person's own words.
    pub(super) fn named_in(&self, text: &str) -> BTreeSet<&'a str> {
        let named = |original: &str| {
            text.char_indices().any(|(at, _)| {
                after_word(text[..at].chars().last(), &text[at..], original).is_some()
            })
        };
        self.originals
            .iter()
            .copied()
            .filter(|original| named(original))
            .collect()
    }
}

#[cfg(test)]
#[path = "orchestrator_hidden_tests.rs"]
mod orchestrator_hidden_tests;
