//! What the host remembers of its agent runs across a restart of the computer:
//! which session of the agent program belongs to which run, so that the next
//! message continues it. Ids, folder and time only; words, steps and sign-in
//! data are never written. Invariant: a run taken up again continues with
//! higher event positions than it ever had, so no message id is used twice.
//! spec: specifications/features/projects `projects.local-agents.resume`.

use super::log::EventLog;
use crate::local_agents::{AgentEvent, AgentKind, AgentRunStatus, TurnOutcome};
use crate::source_host::store::{private_directory, write_private_file};
use crate::source_host::{HostError, HostResult};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

const FILE: &str = "agent-runs.json";
/// Runs remembered; the one used longest ago leaves first.
const MAX_KEPT: usize = 200;
/// More events than a run can have gained since it was last noted down.
const POSITION_GAP: u64 = 1_000_000;

/// One remembered run.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct KeptRun {
    /// Project the run belongs to.
    pub(super) project: String,
    /// Source the run belongs to.
    pub(super) source: String,
    /// Program of the run.
    pub(super) agent: AgentKind,
    /// Session id of the program.
    pub(super) session: String,
    /// Folder the run works in.
    pub(super) root: PathBuf,
    /// Allowed folder when `root` is the chat's own working copy of it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) policy_source: Option<PathBuf>,
    /// Position of the newest event when it was noted down.
    pub(super) last: u64,
    /// A turn was open: if the run is taken up again, it was cut off.
    pub(super) working: bool,
    /// Unix seconds at which the run goes on by itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) later: Option<u64>,
    /// Unix seconds of the last change.
    pub(super) used: u64,
}

impl KeptRun {
    /// First position that is free for sure.
    pub(super) fn base(&self) -> u64 {
        self.last + POSITION_GAP
    }
}

/// All remembered runs by run id. An unreadable file counts as empty: then a
/// run is reported as unknown, never continued in a wrong session.
pub(super) fn load(state_dir: &Path) -> BTreeMap<String, KeptRun> {
    std::fs::read(state_dir.join(FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

/// Remember `run` under `id`.
///
/// # Errors
/// `operation_failed` when the private file cannot be written.
pub(super) fn save(state_dir: &Path, id: &str, run: KeptRun) -> HostResult<()> {
    let mut all = load(state_dir);
    all.insert(id.to_owned(), run);
    while all.len() > MAX_KEPT {
        let oldest = all.iter().min_by_key(|(_, run)| run.used);
        let Some(oldest) = oldest.map(|(id, _)| id.clone()) else {
            break;
        };
        all.remove(&oldest);
    }
    private_directory(state_dir)?;
    let bytes = serde_json::to_vec(&all).map_err(|e| HostError::failed(e.to_string()))?;
    write_private_file(&state_dir.join(FILE), &bytes)
}

/// End of the turn that was open when the computer or the host stopped.
pub(super) fn cut_off() -> AgentEvent {
    AgentEvent::Ended {
        outcome: TurnOutcome::Failed,
        message: Some("agent_ended".to_owned()),
        resets_at: None,
    }
}

/// Wire form of a run's state.
pub(super) fn status(agent: AgentKind, working: bool, last: u64, later: Option<u64>) -> Value {
    json!(AgentRunStatus {
        agent,
        working,
        last,
        later
    })
}

/// State of a remembered run that nobody continued yet.
pub(super) fn kept_status(kept: &KeptRun) -> Value {
    let last = kept.base() + u64::from(kept.working);
    status(kept.agent, false, last, kept.later)
}

/// What a client reads of such a run: how it ended, if it was cut off.
pub(super) fn kept_page(kept: &KeptRun, after: u64) -> Value {
    let mut log = EventLog::after(kept.base());
    if kept.working {
        log.push(cut_off());
    }
    let page = log.page(after);
    let mut answer = kept_status(kept);
    answer["events"] = json!(page.events);
    answer["next"] = json!(log.last());
    answer["more"] = json!(false);
    answer["gap"] = json!(page.gap);
    answer
}
