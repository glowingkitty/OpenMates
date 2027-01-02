//! Takes the data of the answer's picture out of the model's text.
//!
//! The model writes it after everything that is spoken. It is never shown,
//! spoken or saved as text. What comes out here is untrusted: the timeline
//! service checks it before a card uses it, and makes the picture itself when it
//! is missing or refused.

use openmates_answer_picture::{shown_while_writing, split_answer};
use serde_json::Value;

/// First line of the block, as the shared instruction asks for it.
const BLOCK: &str = "```answer_picture";

/// Stream filter for one answer.
#[derive(Default)]
pub(crate) struct Picture {
    written: String,
    /// Bytes of `written` that were passed on.
    passed: usize,
}

impl Picture {
    /// Bytes of `written` that belong to the answer. It ends where the block begins, also when the
    /// model goes on after the block: that was neither checked nor spoken.
    fn answer_end(&self) -> usize {
        let before_block = split_answer(&self.written).text.len();
        shown_while_writing(&self.written).len().min(before_block)
    }

    fn up_to(&mut self, shown: usize) -> String {
        // Blank lines before the block may have been passed on already.
        let text = self
            .written
            .get(self.passed..shown)
            .unwrap_or("")
            .to_owned();
        self.passed += text.len();
        text
    }

    /// Add model text and return the part that belongs to the answer.
    pub(crate) fn push(&mut self, text: &str) -> String {
        self.written.push_str(text);
        self.up_to(self.answer_end())
    }

    /// The block has begun, so the answer itself is complete.
    pub(crate) fn begun(&self) -> bool {
        self.written[self.answer_end()..]
            .trim_start()
            .starts_with(BLOCK)
    }

    /// Bytes of the answer itself and of everything that the model wrote.
    pub(crate) fn sizes(&self) -> (usize, usize) {
        (split_answer(&self.written).text.len(), self.written.len())
    }

    /// The model ended: text that was still held back, and the data.
    pub(crate) fn finish(&mut self) -> (String, Option<Value>) {
        let answer = split_answer(&self.written);
        let (shown, picture) = (answer.text.len(), answer.picture);
        (self.up_to(shown), picture)
    }
}

#[cfg(test)]
#[path = "picture_tests.rs"]
mod tests;
