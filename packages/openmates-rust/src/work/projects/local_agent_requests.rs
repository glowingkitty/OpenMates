//! Client side of agent programs on a paired computer: sends commands and reads
//! events over the encrypted Project relay (shared by CLI, web and apps). The
//! relay sees that an agent is used and when, never a message, path or answer.
//! Every call is an explicit user action; models cannot reach these methods.
//! spec: specifications/features/projects `projects.local-agents.*`.

use super::remote_ops::{RemoteOpError, WireCall};
use super::*;
use crate::local_agents::{AgentCommand, AgentEventPage, AgentRunStatus};
use serde_json::json;
use std::time::Duration;

/// Time a command may take, including the start of the program.
const COMMAND_TIMEOUT: Duration = Duration::from_secs(45);
/// The host answers a waiting read after at most 15 s.
const EVENTS_TIMEOUT: Duration = Duration::from_secs(30);
const EVENTS_WAIT_MS: u64 = 15_000;

/// Relay operations an explicit user action must accompany.
pub(super) fn user_operation(operation: &str) -> bool {
    matches!(operation, "agent_command" | "agent_events")
}

impl Projects<'_> {
    /// Start, continue, answer or stop the run `run_id` on the Project's
    /// computer. `command_id` makes a repeated send harmless. `chat` picks the
    /// chat's own working copy of a Git folder at the start.
    ///
    /// # Errors
    /// [`RemoteOpError::Host`] with the stable code (`source_offline`,
    /// `source_capability_denied`, `agents_not_enabled`, `agent_not_installed`,
    /// `agent_busy`, `agent_run_not_found`, `agent_question_settled`, ...);
    /// [`RemoteOpError::Core`] for transport failures.
    pub async fn agent_command(
        &mut self,
        selector: &str,
        source: Option<&str>,
        chat: Option<&str>,
        run_id: &str,
        command_id: &str,
        command: &AgentCommand,
    ) -> std::result::Result<AgentRunStatus, RemoteOpError> {
        let mut arguments = serde_json::to_value(command).map_err(|_| Error::Protocol)?;
        arguments["run_id"] = json!(run_id);
        arguments["command_id"] = json!(command_id);
        self.agent_call(
            selector,
            source,
            ("agent_command", arguments),
            chat,
            COMMAND_TIMEOUT,
        )
        .await
    }

    /// Read the events of a run after position `after`. Stays open for some
    /// seconds when there is nothing new, then returns an empty page.
    ///
    /// # Errors
    /// As [`Projects::agent_command`].
    pub async fn agent_events(
        &mut self,
        selector: &str,
        source: Option<&str>,
        run_id: &str,
        after: u64,
    ) -> std::result::Result<AgentEventPage, RemoteOpError> {
        let arguments = json!({"run_id": run_id, "after": after, "wait_ms": EVENTS_WAIT_MS});
        self.agent_call(
            selector,
            source,
            ("agent_events", arguments),
            None,
            EVENTS_TIMEOUT,
        )
        .await
    }

    async fn agent_call<T: serde::de::DeserializeOwned>(
        &mut self,
        selector: &str,
        source: Option<&str>,
        (name, arguments): (&'static str, Value),
        chat: Option<&str>,
        timeout: Duration,
    ) -> std::result::Result<T, RemoteOpError> {
        let call = WireCall {
            name,
            arguments,
            capability: Some("agent"),
            chat: chat.map(str::to_owned),
            write: None,
        };
        let (_, _, result) = self.source_call(selector, source, call, timeout).await?;
        serde_json::from_value(result).map_err(|_| RemoteOpError::Core(Error::Protocol))
    }
}
