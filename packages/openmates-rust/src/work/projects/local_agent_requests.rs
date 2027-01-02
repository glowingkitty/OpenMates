//! Client side of agent programs on a paired computer: sends commands and reads
//! events over the encrypted Project relay (shared by CLI, web and apps). The
//! relay sees that an agent is used and when, never a message, path or answer.
//! Every call is an explicit user action; models cannot reach these methods.
//! spec: specifications/features/projects `projects.local-agents.*`.

use super::remote_ops::{RemoteOpError, WireCall};
use super::*;
use crate::local_agents::{AgentCommand, AgentEventPage, AgentOffer, AgentRunStatus};
use serde_json::json;
use std::time::Duration;

/// Time a command may take, including the start of the program.
const COMMAND_TIMEOUT: Duration = Duration::from_secs(45);
/// A connected computer answers at once; a silent one must not hold up a menu.
const OFFER_TIMEOUT: Duration = Duration::from_secs(8);
/// The host answers a waiting read after at most this time.
const LONGEST_WAIT: Duration = Duration::from_secs(15);
/// Time the way through the relay may take on top of the waiting.
const EVENTS_TIMEOUT: Duration = Duration::from_secs(15);

/// Relay operations an explicit user action must accompany.
pub(super) fn user_operation(operation: &str) -> bool {
    matches!(operation, "agent_command" | "agent_events")
}

impl Projects<'_> {
    /// The computer's name and the agent programs installed on it.
    ///
    /// # Errors
    /// As [`Projects::agent_command`].
    pub async fn agent_offer(
        &mut self,
        selector: &str,
        source: Option<&str>,
    ) -> std::result::Result<AgentOffer, RemoteOpError> {
        let call = ("agent_command", json!({"action": "offer"}));
        self.agent_call(selector, source, call, None, OFFER_TIMEOUT)
            .await
    }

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

    /// Read the events of a run after position `after`. Without anything new it
    /// stays open for `wait` (at most 15 s), then returns an empty page. A
    /// client that shares its one connection with other work waits shortly.
    ///
    /// # Errors
    /// As [`Projects::agent_command`].
    pub async fn agent_events(
        &mut self,
        selector: &str,
        source: Option<&str>,
        run_id: &str,
        after: u64,
        wait: Duration,
    ) -> std::result::Result<AgentEventPage, RemoteOpError> {
        let wait = wait.min(LONGEST_WAIT);
        let wait_ms = u64::try_from(wait.as_millis()).map_err(|_| Error::Protocol)?;
        let arguments = json!({"run_id": run_id, "after": after, "wait_ms": wait_ms});
        self.agent_call(
            selector,
            source,
            ("agent_events", arguments),
            None,
            wait + EVENTS_TIMEOUT,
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
