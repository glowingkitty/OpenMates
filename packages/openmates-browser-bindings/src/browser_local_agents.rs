//! Worker exports for agent programs on a paired computer (`localAgents` unit).
//! Marshalling only: commands, event pages, the folded run and the check of its
//! picture are the core's (`openmates_sdk::local_agents`). Question and answer
//! stay in the Worker and the page; no key and no login crosses here.
//! Spec: feature.projects `projects.local-agents.*`.
use super::BrowserCoreClient;
use openmates_sdk::Error;
use openmates_sdk::local_agents::{AgentCommand, AgentEventPage, AgentView};
use openmates_sdk::work::RemoteOpError;
use std::time::Duration;
use wasm_bindgen::prelude::*;

/// Stable code of a refusal by the host, the relay or the core; never internal text.
fn code(error: RemoteOpError) -> JsValue {
    JsValue::from_str(match &error {
        RemoteOpError::Host { code, .. } => code.wire(),
        RemoteOpError::Core(error) => match error {
            Error::Offline => "offline",
            Error::Locked => "locked",
            Error::Cancelled => "cancelled",
            Error::Authentication => "authentication",
            Error::Forbidden => "forbidden",
            Error::Invalid(_) => "invalid_request",
            Error::Unavailable { code, .. } => code,
            _ => "local_agent_failed",
        },
    })
}

fn json<T: serde::Serialize>(value: &T) -> Result<String, JsValue> {
    serde_json::to_string(value).map_err(|_| JsValue::from_str("protocol"))
}

#[wasm_bindgen]
impl BrowserCoreClient {
    /// An empty run; reading its events from position 0 restores it completely.
    #[must_use]
    pub fn local_agent_run(&self) -> BrowserAgentRun {
        BrowserAgentRun::default()
    }

    /// The computer's name and its installed agent programs (`AgentOffer` as JSON).
    pub async fn local_agent_offer(
        &mut self,
        handle: &str,
        generation: f64,
        project: &str,
        source: Option<String>,
    ) -> Result<String, JsValue> {
        self.status(handle, generation)?;
        let offer = self
            .client
            .projects()
            .agent_offer(project, source.as_deref())
            .await
            .map_err(code)?;
        self.status(handle, generation)?;
        json(&offer)
    }

    /// End what runs in this folder and remove its connection. Only for an
    /// explicit action of the signed-in person.
    pub async fn local_agent_disconnect(
        &mut self,
        handle: &str,
        generation: f64,
        project: &str,
        source: &str,
    ) -> Result<(), JsValue> {
        self.status(handle, generation)?;
        self.client
            .projects()
            .agent_disconnect(project, source)
            .await
            .map_err(code)?;
        self.status(handle, generation).map(|_| ())
    }

    /// Start, continue, answer or stop a run (`AgentCommand` as JSON). Only for
    /// an explicit action of the signed-in person. Returns the run's status.
    // Each argument is one field of the request; wasm-bindgen exports no structs by value here.
    #[allow(clippy::too_many_arguments)]
    pub async fn local_agent_command(
        &mut self,
        handle: &str,
        generation: f64,
        project: &str,
        source: Option<String>,
        chat: Option<String>,
        run: &str,
        command_id: &str,
        command: &str,
    ) -> Result<String, JsValue> {
        self.status(handle, generation)?;
        let command: AgentCommand =
            serde_json::from_str(command).map_err(|_| JsValue::from_str("invalid_request"))?;
        let status = self
            .client
            .projects()
            .agent_command(
                project,
                source.as_deref(),
                chat.as_deref(),
                run,
                command_id,
                &command,
            )
            .await
            .map_err(code)?;
        self.status(handle, generation)?;
        json(&status)
    }

    /// Read the run's events after `after`, waiting at most `wait_ms` for news.
    /// Returns an `AgentEventPage` as JSON for [`BrowserAgentRun::apply`].
    // Each argument is one field of the request; wasm-bindgen exports no structs by value here.
    #[allow(clippy::too_many_arguments)]
    pub async fn local_agent_events(
        &mut self,
        handle: &str,
        generation: f64,
        project: &str,
        source: Option<String>,
        run: &str,
        after: f64,
        wait_ms: u32,
    ) -> Result<String, JsValue> {
        self.status(handle, generation)?;
        if !(0.0..=9_007_199_254_740_991.0).contains(&after) || after.fract() != 0.0 {
            return Err(JsValue::from_str("invalid_request"));
        }
        let wait = Duration::from_millis(u64::from(wait_ms));
        let page = self
            .client
            .projects()
            // In range and whole, checked above.
            .agent_events(project, source.as_deref(), run, after as u64, wait)
            .await
            .map_err(code)?;
        self.status(handle, generation)?;
        json(&page)
    }
}

/// One run as the page shows it, folded from its event pages.
#[wasm_bindgen]
#[derive(Default)]
pub struct BrowserAgentRun {
    view: AgentView,
}

#[wasm_bindgen]
impl BrowserAgentRun {
    /// Position to read from next.
    #[must_use]
    pub fn next(&self) -> f64 {
        // Positions count the events of one run and stay far below 2^53.
        self.view.next as f64
    }

    /// Add an event page and return the run (`AgentView` as JSON). A page read
    /// twice changes nothing.
    pub fn apply(&mut self, page: &str) -> Result<String, JsValue> {
        let page: AgentEventPage =
            serde_json::from_str(page).map_err(|_| JsValue::from_str("protocol"))?;
        self.view.apply(&page);
        json(&self.view)
    }

    /// The run's questions and answers as messages of an ordinary chat
    /// (`AgentTurn` list as JSON), with ids that never change.
    pub fn turns(&self, run: &str) -> Result<String, JsValue> {
        json(&self.view.turns(run))
    }

    /// The checked picture the agent wrote for its last answer as JSON; undefined
    /// when it is missing or refused, then the picture service is asked.
    pub fn picture(&self, language: &str) -> Result<Option<String>, JsValue> {
        self.view
            .picture(language)
            .map(|picture| json(&picture))
            .transpose()
    }
}
