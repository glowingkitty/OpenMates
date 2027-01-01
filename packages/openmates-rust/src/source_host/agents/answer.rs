//! The text of an agent's answer on its way into the event list: takes out the
//! data of the picture that the agent writes at the end, so that no client ever
//! gets to see the block itself. The data goes out as one event of its own and
//! stays untrusted; `AgentView::picture` checks it on the reader's side.
//! spec: specifications/features/projects `projects.local-agents.picture`.

use crate::local_agents::AgentEvent;
use openmates_answer_picture::{shown_while_writing, split_answer};
use serde_json::Value;

/// The text block being written.
#[derive(Default)]
pub(super) struct AnswerText {
    item: String,
    written: String,
    /// Bytes of `written` that were already handed out.
    sent: usize,
}

impl AnswerText {
    /// Take in a piece of text; returns what may be shown now.
    pub(super) fn push(&mut self, item: String, text: &str) -> Vec<AgentEvent> {
        let mut events = Vec::new();
        if item != self.item {
            // Data in the middle of the work is not the picture of the answer.
            events.extend(self.finish().0);
            self.item = item;
        }
        self.written.push_str(text);
        let shown = shown_while_writing(&self.written).len();
        events.extend(self.up_to(shown));
        events
    }

    /// The block is complete: text that was still held back, and the data.
    pub(super) fn finish(&mut self) -> (Option<AgentEvent>, Option<Value>) {
        let written = split_answer(&self.written);
        let (shown, picture) = (written.text.len(), written.picture);
        let rest = self.up_to(shown);
        *self = Self::default();
        (rest, picture)
    }

    fn up_to(&mut self, shown: usize) -> Option<AgentEvent> {
        let text = self.written.get(self.sent..shown)?;
        if text.is_empty() {
            return None;
        }
        let text = text.to_owned();
        self.sent = shown;
        Some(AgentEvent::Text {
            item: self.item.clone(),
            text,
        })
    }
}

#[cfg(test)]
#[path = "answer_tests.rs"]
mod tests;
