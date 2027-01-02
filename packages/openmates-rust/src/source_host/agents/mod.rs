//! Agent programs on the user's own computer (shared core, native host only):
//! runs the installed, unmodified Claude Code or Codex in the allowed folder
//! and turns their output into one common event list that web, phone and CLI
//! read over the existing encrypted relay. The sign-in stays with the agent
//! program: this module never reads, asks for, stores or forwards it, and never
//! starts an agent in a mode that skips its permission checks.
//! spec: specifications/features/projects `projects.local-agents.*`.

mod adapter;
mod answer;
mod claude;
mod claude_tool;
mod codex;
mod commands;
mod guard;
mod kept;
mod log;
mod process;
mod program;
mod relay;
mod runtime;
mod sign_in;

#[cfg(test)]
mod claude_tests;
#[cfg(test)]
mod codex_tests;
#[cfg(test)]
mod commands_tests;
#[cfg(test)]
mod guard_tests;
#[cfg(test)]
mod runtime_tests;
#[cfg(test)]
mod sign_in_tests;

pub(crate) use relay::{AgentHost, AgentSourceAdapter, SealedReply, response};
pub(crate) use runtime::{Reply, RunScope};

/// Wire name of the operation that starts, continues, answers or stops a run.
pub(crate) const COMMAND_OPERATION: &str = "agent_command";
/// Wire name of the cursor read of a run's events.
pub(crate) const EVENTS_OPERATION: &str = "agent_events";
