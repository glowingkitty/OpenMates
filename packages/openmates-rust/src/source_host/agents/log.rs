//! The event list of one agent run. It lives in the memory of the user's
//! computer; requesters read it from a cursor onward, so a dropped connection
//! continues where it stopped. Invariant: sequence numbers start at 1, have no
//! gaps, and an event never changes after it was appended.
//! spec: specifications/features/projects `projects.local-agents.resume`.

use crate::local_agents::{AgentEvent, AgentEventRecord};
use std::collections::VecDeque;

/// Retained bytes of one run; the oldest events leave first.
const MAX_LOG_BYTES: usize = 4 * 1024 * 1024;
/// Bytes of one answer, well below the relay's 256 KB sealed limit.
const MAX_PAGE_BYTES: usize = 96 * 1024;

/// Append-only, bounded event list.
#[derive(Default)]
pub(super) struct EventLog {
    records: VecDeque<(usize, AgentEventRecord)>,
    last: u64,
    bytes: usize,
}

/// One cursor read.
pub(super) struct Page {
    /// Events after the cursor, oldest first.
    pub(super) events: Vec<AgentEventRecord>,
    /// Cursor for the next read.
    pub(super) next: u64,
    /// More events are already waiting.
    pub(super) more: bool,
    /// Events after the cursor were dropped because the run grew too long.
    pub(super) gap: bool,
}

impl EventLog {
    /// An empty list whose next event follows position `last`.
    pub(super) fn after(last: u64) -> Self {
        Self {
            last,
            ..Self::default()
        }
    }

    /// Append one event and return its sequence number.
    pub(super) fn push(&mut self, event: AgentEvent) -> u64 {
        self.last += 1;
        let record = AgentEventRecord {
            seq: self.last,
            event,
        };
        // Serializing a plain data enum cannot fail; a zero size would only
        // make retention less exact.
        let size = serde_json::to_string(&record).map_or(0, |text| text.len());
        self.bytes += size;
        self.records.push_back((size, record));
        while self.bytes > MAX_LOG_BYTES && self.records.len() > 1 {
            if let Some((dropped, _)) = self.records.pop_front() {
                self.bytes -= dropped;
            }
        }
        self.last
    }

    /// Sequence number of the newest event (0 when empty).
    pub(super) fn last(&self) -> u64 {
        self.last
    }

    /// Read events after `cursor`, bounded to one relay answer.
    pub(super) fn page(&self, cursor: u64) -> Page {
        let first = self.records.front().map_or(self.last + 1, |(_, r)| r.seq);
        let mut events = Vec::new();
        let mut bytes = 0;
        let mut next = cursor.min(self.last);
        for (size, record) in self.records.iter().filter(|(_, r)| r.seq > cursor) {
            if !events.is_empty() && bytes + size > MAX_PAGE_BYTES {
                break;
            }
            bytes += size;
            next = record.seq;
            events.push(record.clone());
        }
        Page {
            events,
            next,
            more: next < self.last,
            gap: cursor + 1 < first,
        }
    }
}
