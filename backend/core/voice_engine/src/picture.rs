//! Takes the data of the answer's picture out of the model's text.
//!
//! The model writes it after everything that is spoken. In a typed answer, which
//! is only read, longer details may follow it. The data is never shown, spoken or
//! saved as text. What comes out here is untrusted: the timeline
//! service checks it before a card uses it, and makes the picture itself when it
//! is missing or refused.

use openmates_answer_picture::{shown_when_finished, shown_while_writing, split_answer};
use serde_json::Value;

/// First line of the block, as the shared instruction asks for it.
const BLOCK: &str = "```answer_picture";
const NAME: &str = "answer_picture";

/// A line with a tag of its own that the model sometimes puts around the block, like `<<answer_picture>>`.
fn is_tag(line: &str) -> bool {
    let line = line.trim();
    line.starts_with('<') && line.trim_matches(['<', '>', '/']).trim() == NAME
}

/// The beginning of a line that may still become such a tag.
fn may_become_tag(line: &str) -> bool {
    let line = line.trim_start();
    let name = line.trim_start_matches(['<', '/']);
    line.starts_with('<') && (NAME.starts_with(name) || name.starts_with(NAME))
}

/// A line that begins with a tag of the model's own working, like `<reasoning_effort>` or
/// `[[suggested_followup_message]]`, which it sometimes writes when it does not think first. Such names have an
/// underscore, which no HTML tag has. The block and the suggested reply have filters of their own.
fn is_internal(line: &str, open: bool) -> bool {
    let line = line.trim_start();
    let Some(tag) = line.strip_prefix("[[").or_else(|| line.strip_prefix('<')) else {
        return open && line == "[";
    };
    let tag = tag.strip_prefix('/').unwrap_or(tag);
    let end = tag.find(|sign: char| sign != '_' && !sign.is_ascii_lowercase());
    let name = &tag[..end.unwrap_or(tag.len())];
    if open && end.is_none() {
        return true;
    }
    let suggestion = line.starts_with("</suggested_followup_message>");
    (name.contains('_') || name == "thinking") && name != NAME && !suggestion
}

/// The text before the first line with an internal tag: what follows one is not an answer any more.
/// A line that may still become one waits. Code that is shown to the reader may contain them.
fn before_internal(shown: &str, finished: bool) -> &str {
    let (mut end, mut code) = (0, false);
    for line in shown.split_inclusive('\n') {
        if !code && is_internal(line, !finished && !line.ends_with('\n')) {
            return &shown[..end];
        }
        code ^= line.trim_start().starts_with("```");
        end += line.len();
    }
    shown
}

/// The shown text without tags around the block, and without data that stands right after one instead of in the block.
fn without_tags(shown: &str, finished: bool) -> String {
    let mut after_tag = false;
    let answer = before_internal(shown, finished);
    let kept = answer.split_inclusive('\n').filter(|line| {
        let open = !finished && !line.ends_with('\n');
        if is_tag(line) || open && may_become_tag(line) {
            after_tag = true;
            return false;
        }
        let data = after_tag && line.trim_start().starts_with('{');
        after_tag &= line.trim().is_empty();
        !data
    });
    kept.collect()
}

/// Stream filter for one answer.
#[derive(Default)]
pub(crate) struct Picture {
    written: String,
    /// Bytes of the shown text that were passed on.
    passed: usize,
    /// Text after the block belongs to the answer, because nobody speaks it.
    details: bool,
}

impl Picture {
    /// Filter for a typed answer, or for a spoken one that ends where the block begins.
    pub(crate) fn new(typed: bool) -> Self {
        Self {
            details: typed,
            ..Self::default()
        }
    }

    /// Bytes of `written` that belong to the answer before its block. A spoken answer ends where the block begins, also when the
    /// model goes on after the block: that was neither checked nor spoken.
    fn answer_end(&self) -> usize {
        let before_block = split_answer(&self.written).text.len();
        shown_while_writing(&self.written).len().min(before_block)
    }

    fn rest_of(&mut self, shown: &str) -> String {
        // Blank lines before the block may have been passed on already.
        let text = shown.get(self.passed..).unwrap_or("").to_owned();
        self.passed += text.len();
        text
    }

    /// Add model text and return the part that belongs to the answer.
    pub(crate) fn push(&mut self, text: &str) -> String {
        self.written.push_str(text);
        let shown = if self.details {
            without_tags(&shown_while_writing(&self.written), false)
        } else {
            self.written[..self.answer_end()].to_owned()
        };
        self.rest_of(&shown)
    }

    /// The block has begun, so a spoken answer is complete.
    pub(crate) fn begun(&self) -> bool {
        self.written[self.answer_end()..]
            .trim_start()
            .starts_with(BLOCK)
    }

    /// Bytes of the answer itself and of everything that the model wrote.
    pub(crate) fn sizes(&self) -> (usize, usize) {
        let answer = if self.details {
            shown_when_finished(&self.written).len()
        } else {
            split_answer(&self.written).text.len()
        };
        (answer, self.written.len())
    }

    /// The model ended: text that was still held back, and the data.
    pub(crate) fn finish(&mut self) -> (String, Option<Value>) {
        let answer = split_answer(&self.written);
        let shown = if self.details {
            without_tags(&shown_when_finished(&self.written), true)
        } else {
            answer.text
        };
        (self.rest_of(&shown), answer.picture)
    }
}

#[cfg(test)]
#[path = "picture_tests.rs"]
mod tests;
