//! The one interface every agent program is connected through. An adapter is a
//! pure translator between the program's own JSON lines and common effects: it
//! does no IO, so it is tested with recorded lines, and only `runtime.rs`
//! touches processes. Invariant: an adapter never answers a permission question
//! with yes by itself; `Effect::Ask` goes to the user, everything it cannot
//! check is declined.
//! spec: specifications/features/projects `projects.local-agents.approval`.

use super::commands::CommandEnd;
use super::guard::FolderGuard;
use super::program::Program;
use crate::local_agents::{AgentEvent, TurnOutcome};
use serde_json::Value;
use std::ffi::OsString;
use std::time::Duration;

/// What the runtime does next for an adapter.
#[derive(Debug, PartialEq)]
pub(super) enum Effect {
    /// Write one JSON line to the program.
    Write(Value),
    /// Append an event to the run.
    Event(AgentEvent),
    /// The program named its own session, used to continue it later.
    Session(String),
    /// Show a permission question. `id` is the adapter's id for `decide`.
    Ask {
        /// Question id, unique in this run.
        id: String,
        /// What the agent wants to do: `write` files or `run` a command.
        action: &'static str,
        /// Folder-relative paths, already checked by the guard.
        paths: Vec<String>,
        /// Agent-written reason, a preview of the change, or the full command.
        detail: String,
    },
    /// Run a command the user said yes to; the result goes to `ran`.
    Run {
        /// The adapter's id for the result.
        id: String,
        /// Shell command, exactly as the user saw it.
        command: String,
        /// Time limit.
        limit: Duration,
    },
    /// The program no longer waits for this command.
    CancelRun(String),
    /// The current turn is over.
    TurnEnded {
        /// How it ended.
        outcome: TurnOutcome,
        /// The program's own message, shown as is.
        message: Option<String>,
        /// Unix seconds when a reached limit resets, when the program says so.
        resets_at: Option<i64>,
    },
    /// The program broke a safety expectation; end its process.
    Abort(&'static str),
}

/// Inputs of one process start.
pub(super) struct Launch<'a> {
    /// The installed program.
    pub(super) program: &'a Program,
    /// Folder limits of the run.
    pub(super) guard: &'a FolderGuard,
    /// Program session to continue.
    pub(super) resume: Option<&'a str>,
    /// The host can run commands in a sandbox for a program without its own.
    pub(super) commands: bool,
}

/// Translator for one agent program.
pub(super) trait AgentAdapter: Send {
    /// Arguments for the program. Must keep its permission checks on.
    fn arguments(&self, launch: &Launch<'_>) -> Vec<OsString>;
    /// Lines to write right after the process started.
    fn opened(&mut self, launch: &Launch<'_>) -> Vec<Effect>;
    /// Start a turn with the user's text.
    fn send(&mut self, text: &str) -> Vec<Effect>;
    /// Translate one line of the program.
    fn incoming(&mut self, line: &Value, guard: &FolderGuard) -> Vec<Effect>;
    /// Answer a question raised through [`Effect::Ask`].
    fn decide(&mut self, id: &str, allow: bool) -> Vec<Effect>;
    /// Hand over the result of [`Effect::Run`].
    fn ran(&mut self, _id: &str, _end: &CommandEnd) -> Vec<Effect> {
        Vec::new()
    }
    /// Ask the program to end the current turn.
    fn interrupt(&mut self) -> Vec<Effect>;
}

/// Keep at most `max` characters of agent text.
pub(super) fn clip(text: &str, max: usize) -> String {
    match text.char_indices().nth(max) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text.to_owned(),
    }
}
