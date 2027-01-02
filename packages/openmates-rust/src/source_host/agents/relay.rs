//! Connects the agent runs to the relay requests of the host: which sources
//! offer agents, answering `agent_command` and `agent_events`, and keeping
//! event reads open until there is news. Invariants: only the machine owner's
//! personal Projects offer agents (a Team member would otherwise use the
//! owner's own subscription), and open reads never use up the host's request
//! slots, so a stop or an answer always gets through.
//! spec: specifications/features/projects `projects.local-agents.*`.

use super::runtime::{AgentRuntime, Reply, RunScope};
use crate::client::{
    SourceHostAdapter, SourceHostOperation, SourceHostRemoteCrypto, SourceHostRequest,
    SourceHostSession,
};
use crate::error::Result;
use super::sign_in::SignInCheck;
use crate::local_agents::{AgentKind, AgentOffer};
use crate::source_host::reads::{HostRoot, serialize_success};
use crate::source_host::runner::local_machine_name;
use crate::source_host::{FilesystemSourceAdapter, HostError, HostResult};
use crate::work::ProjectSourceCapability;
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::path::Path;
use std::time::Instant;
use tokio_util::sync::CancellationToken;

/// Reads kept open at once. The relay admits four requests per host, so at
/// least two slots stay free for commands and files.
const MAX_OPEN_READS: usize = 2;

/// Filesystem host that also offers the agents installed on this computer.
pub(crate) struct AgentSourceAdapter;

impl SourceHostAdapter for AgentSourceAdapter {
    fn implemented_capabilities(&self) -> Vec<ProjectSourceCapability> {
        let mut capabilities = FilesystemSourceAdapter.implemented_capabilities();
        capabilities.push(ProjectSourceCapability::Agent);
        capabilities
    }
    fn supports_operation(&self, operation: SourceHostOperation) -> bool {
        FilesystemSourceAdapter.supports_operation(operation)
    }
}

/// Everything needed to seal one answer, possibly some seconds later.
pub(crate) struct SealedReply {
    pub(crate) crypto: SourceHostRemoteCrypto,
    pub(crate) source_handshake: Value,
    pub(crate) source_pq: Option<Value>,
}

impl SealedReply {
    /// The relay payload for a plaintext response.
    ///
    /// # Errors
    /// Session fence or crypto errors.
    pub(crate) fn payload(&mut self, response: &str) -> Result<String> {
        let envelope = self.crypto.seal(response.as_bytes())?;
        let mut payload = json!({"source_handshake": self.source_handshake, "envelope": envelope});
        if let Some(answer) = self.source_pq.take() {
            payload["source_pq"] = answer;
        }
        Ok(payload.to_string())
    }
}

/// The plaintext response of a host operation.
pub(crate) fn response(outcome: HostResult<Value>) -> String {
    match outcome {
        Ok(result) => serialize_success(result),
        Err(error) => json!({"ok": false, "error": error.code}).to_string(),
    }
}

struct OpenRead {
    request: SourceHostRequest,
    reply: SealedReply,
    scope: RunScope,
    arguments: Value,
    deadline: Instant,
}

/// Agent runs plus the event reads waiting for news.
#[derive(Default)]
pub(crate) struct AgentHost {
    enabled: bool,
    runtime: AgentRuntime,
    sign_in: SignInCheck,
    open: VecDeque<OpenRead>,
}

impl AgentHost {
    /// `enabled` is the machine owner's `--enable-agents`; runs are remembered
    /// in the private `state_dir`.
    pub(crate) fn new(enabled: bool, state_dir: &Path) -> Self {
        Self {
            enabled,
            runtime: AgentRuntime::new(state_dir),
            sign_in: SignInCheck::default(),
            open: VecDeque::new(),
        }
    }

    /// Refuse before anything is prepared for a run.
    ///
    /// # Errors
    /// `agents_not_enabled` without the owner's switch or for a Team.
    pub(crate) fn check(&self, team: Option<&str>) -> HostResult<()> {
        if self.enabled && team.is_none() {
            Ok(())
        } else {
            Err(HostError::new(
                "agents_not_enabled",
                "Agents are not enabled for this source",
            ))
        }
    }

    /// Run one `agent_command` in `root`. `offer` only tells the computer's name,
    /// the installed programs and whether they report a sign-in, so that a client
    /// can offer them. `disconnect` ends every run of this folder; the client
    /// removes the connection itself afterwards.
    ///
    /// # Errors
    /// `agents_not_enabled` and the codes of [`AgentRuntime::command`].
    pub(crate) fn command(
        &mut self,
        team: Option<&str>,
        scope: &RunScope,
        root: &HostRoot,
        arguments: &Value,
    ) -> HostResult<Value> {
        self.check(team)?;
        if arguments["action"] == "offer" {
            let reported = self
                .runtime
                .program(AgentKind::Claude)
                .ok()
                .and_then(|program| self.sign_in.signed_in(&program));
            return Ok(json!(AgentOffer {
                computer: local_machine_name(),
                agents: self.runtime.installed(),
                signed_in: reported
                    .map(|signed_in| (AgentKind::Claude, signed_in))
                    .into_iter()
                    .collect(),
            }));
        }
        if arguments["action"] == "disconnect" {
            self.runtime.leave(scope);
            return Ok(json!({"disconnected": true}));
        }
        self.runtime.command(scope, root, arguments)
    }

    /// Answer an `agent_events` read now, or say until when it may wait.
    pub(crate) fn events(
        &mut self,
        team: Option<&str>,
        scope: &RunScope,
        arguments: &Value,
    ) -> Reply {
        match self.check(team) {
            Ok(()) => self.runtime.events(scope, arguments),
            Err(error) => Reply::Now(Err(error)),
        }
    }

    /// Keep a read open. The oldest one is answered early when too many wait.
    pub(crate) fn hold(
        &mut self,
        request: SourceHostRequest,
        reply: SealedReply,
        scope: RunScope,
        arguments: Value,
        deadline: Instant,
    ) {
        // Expired reads are answered by the next `drive`, before the next poll.
        let surplus = (self.open.len() + 1).saturating_sub(MAX_OPEN_READS);
        for oldest in self.open.iter_mut().take(surplus) {
            oldest.deadline = Instant::now();
        }
        self.open.push_back(OpenRead {
            request,
            reply,
            scope,
            arguments,
            deadline,
        });
    }

    /// Forget reads of a replaced host session; their requests are void and
    /// the clients read again from the same position.
    pub(crate) fn on_connected(&mut self, host: &SourceHostSession) {
        self.open.retain(|read| host.holds(&read.request));
    }

    /// Take in program output and answer every read that has news or expired.
    ///
    /// # Errors
    /// Session-level failures of sending an answer.
    pub(crate) async fn drive(
        &mut self,
        host: &mut SourceHostSession,
        cancel: &CancellationToken,
    ) -> Result<()> {
        self.runtime.tick();
        let mut waiting = VecDeque::with_capacity(self.open.len());
        while let Some(mut read) = self.open.pop_front() {
            match self
                .runtime
                .read(&read.scope, &read.arguments, read.deadline)
            {
                None => waiting.push_back(read),
                Some(outcome) => {
                    let payload = read.reply.payload(&response(outcome))?;
                    host.complete(read.request, payload, cancel).await?;
                }
            }
        }
        self.open = waiting;
        Ok(())
    }
}
