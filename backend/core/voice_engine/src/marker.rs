//! Watches a model stream for the agreed hand-over marker.
//!
//! The model writes the marker when the question needs tools, current facts or
//! personal data, and then one sentence that says what is being started. The
//! start of an answer is held back until it can no longer be the marker, so no
//! part of the marker is ever released as speech.

/// Exact text the model writes to hand the question to the ordinary path.
pub(crate) const HANDOFF: &str = "[[HANDOFF]]";

/// What one more piece of model text means for the answer.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Screened {
    /// Nothing can be released yet.
    Hold,
    /// This text is safe to pass on.
    Release(String),
    /// The model hands the question over; the text around the marker is no answer.
    Handoff(String),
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
        let handoff = self.held.contains(HANDOFF);
        if handoff {
            self.held = self.held.replace(HANDOFF, "");
        }
        // Keep back only a tail that could still grow into the marker.
        let keep = (1..HANDOFF.len())
            .rev()
            .find(|size| self.held.ends_with(&HANDOFF[..*size]))
            .unwrap_or(0);
        let release: String = self.held.drain(..self.held.len() - keep).collect();
        if handoff {
            Screened::Handoff(release)
        } else if release.is_empty() {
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
