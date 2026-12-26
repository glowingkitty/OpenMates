//! Watches a model stream for the agreed hand-over marker.
//!
//! The model answers with the marker alone when the question needs tools,
//! current facts or personal data. The start of an answer is held back until it
//! can no longer be the marker, so no part of it is ever released as speech.

/// Exact text the model writes to hand the question to the ordinary path.
pub(crate) const HANDOFF: &str = "[[HANDOFF]]";

/// What one more piece of model text means for the answer.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Screened {
    /// Nothing can be released yet.
    Hold,
    /// This text is safe to pass on.
    Release(String),
    /// The model asked for the ordinary path.
    Handoff,
}

/// Stream filter for one answer.
#[derive(Default)]
pub(crate) struct Screen {
    held: String,
}

impl Screen {
    /// Add model text and return what may be released.
    pub(crate) fn push(&mut self, text: &str) -> Screened {
        self.held.push_str(text);
        if self.held.contains(HANDOFF) {
            return Screened::Handoff;
        }
        // Keep back only a tail that could still grow into the marker.
        let keep = (1..HANDOFF.len())
            .rev()
            .find(|size| self.held.ends_with(&HANDOFF[..*size]))
            .unwrap_or(0);
        let release: String = self.held.drain(..self.held.len() - keep).collect();
        if release.is_empty() {
            Screened::Hold
        } else {
            Screened::Release(release)
        }
    }

    /// Text still held when the model finished; it did not become the marker.
    pub(crate) fn finish(&mut self) -> String {
        std::mem::take(&mut self.held)
    }
}

#[cfg(test)]
#[path = "marker_tests.rs"]
mod tests;
