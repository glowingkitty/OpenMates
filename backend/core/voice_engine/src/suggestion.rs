//! Separates the optional suggested reply at the end of an answer from its
//! visible text.
//!
//! Follows `suggested_followup_stream.py`: only a marker at the start of a line
//! outside a code block opens the metadata, and no part of a marker is ever
//! released, even when it arrives in pieces.

const OPEN: &str = "<<suggested_followup_message>>";
const CLOSERS: [&str; 2] = [
    "<</suggested_followup_message>>",
    "</suggested_followup_message>",
];
const MAX_CHARACTERS: usize = 96;

#[derive(Default, PartialEq, Eq)]
enum State {
    #[default]
    Answer,
    Metadata,
    Closed,
}

/// Stream filter for one answer.
#[derive(Default)]
pub(crate) struct Suggestion {
    state: State,
    /// Start of a possible marker, or everything after the opening one.
    held: String,
    line: String,
    fenced: bool,
    invalid: bool,
}

impl Suggestion {
    fn release(&mut self, text: &str, answer: &mut String) {
        for sign in text.chars() {
            if sign == '\n' {
                let line = self.line.trim_start();
                if line.starts_with("```") || line.starts_with("~~~") {
                    self.fenced = !self.fenced;
                }
                self.line.clear();
            } else {
                self.line.push(sign);
            }
        }
        answer.push_str(text);
    }

    /// Add answer text and return the visible part.
    pub(crate) fn push(&mut self, text: &str) -> String {
        let mut answer = String::new();
        for sign in text.chars() {
            match self.state {
                State::Closed => self.invalid |= !sign.is_whitespace(),
                State::Metadata => {
                    self.held.push(sign);
                    let closed = CLOSERS.iter().find(|end| {
                        // The short closer is also part of the long one.
                        self.held
                            .strip_suffix(**end)
                            .is_some_and(|text| !text.ends_with('<'))
                    });
                    if let Some(closer) = closed {
                        self.held.truncate(self.held.len() - closer.len());
                        self.state = State::Closed;
                    } else if self.held.chars().count() > MAX_CHARACTERS + 2 * CLOSERS[0].len() {
                        self.invalid = true;
                        self.held.clear();
                    }
                }
                State::Answer => {
                    let starts = !self.held.is_empty()
                        || (sign == '<'
                            && !self.fenced
                            && self.line.len() <= 3
                            && self.line.trim_matches(' ').is_empty());
                    if starts {
                        self.held.push(sign);
                        if self.held == OPEN {
                            self.held.clear();
                            self.state = State::Metadata;
                        } else if !OPEN.starts_with(&self.held) {
                            let held = std::mem::take(&mut self.held);
                            self.release(&held, &mut answer);
                        }
                    } else {
                        self.release(sign.encode_utf8(&mut [0; 4]), &mut answer);
                    }
                }
            }
        }
        answer
    }

    /// End the answer: the rest of the visible text and a valid suggestion.
    pub(crate) fn finish(&mut self) -> (String, Option<String>) {
        let held = std::mem::take(&mut self.held);
        match self.state {
            State::Answer => (held, None),
            State::Metadata => (String::new(), None),
            State::Closed => {
                let text = held.trim();
                let valid = !self.invalid
                    && !text.is_empty()
                    && text.lines().count() == 1
                    && text.chars().count() <= MAX_CHARACTERS
                    && !text.contains(OPEN);
                (String::new(), valid.then(|| text.to_owned()))
            }
        }
    }
}

#[cfg(test)]
#[path = "suggestion_tests.rs"]
mod tests;
