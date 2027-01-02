//! A run as ordinary chat messages: each turn is one question and one answer
//! with ids that stay the same after a reload and on every device, so a client
//! can store them like the messages of any other chat and never twice. Steps
//! become references to embeds, as in every other answer.
//! spec: specifications/features/projects `projects.local-agents.regular-chat`.

use super::{AgentKind, AgentPart, AgentView, StepState, TurnOutcome};
use serde::Serialize;
use sha2::{Digest, Sha256};

/// Message ids of agent chats start with this; the server stores no others this way.
const MESSAGE_PREFIX: &str = "local-agent-";

/// What a step did, independent of the program's own tool names.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum StepKind {
    /// Ran a command.
    Command,
    /// Wrote or changed a file.
    Write,
    /// Read a file.
    Read,
    /// Searched or listed files.
    Search,
    /// Anything else the program reports.
    Other,
}

/// One step of an answer; `embed` is the id its text refers to.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct TurnStep {
    /// Id of the embed that shows the step.
    pub embed: String,
    /// What it did.
    pub kind: StepKind,
    /// Command or path.
    pub target: String,
    /// Latest state.
    pub state: StepState,
}

/// One question and the answer to it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct AgentTurn {
    /// Message id of the question.
    pub question_id: String,
    /// The user's words.
    pub question: String,
    /// Message id of the answer.
    pub answer_id: String,
    /// Answer so far, with a reference where each step happened.
    pub answer: String,
    /// The steps in order.
    pub steps: Vec<TurnStep>,
    /// Who answered, for example "<model> via Claude Code"; only with a model
    /// the program itself reported.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub answered_by: Option<String>,
    /// True when nothing is added any more and the turn can be stored.
    pub finished: bool,
    /// Set when the turn did not simply complete.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outcome: Option<TurnOutcome>,
    /// Unix seconds when a reached limit resets.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<i64>,
    /// False only when certainly nothing was changed for this question: every
    /// step that could change something was refused. Counts from the last turn
    /// that completed, because a cut-off one goes on in the next.
    pub changed: bool,
}

impl AgentView {
    /// The run's turns. `run` is its id; the ids also carry the position of the
    /// question in the run, so a dropped beginning never moves later ids.
    #[must_use]
    pub fn turns(&self, run: &str) -> Vec<AgentTurn> {
        let mut turns: Vec<AgentTurn> = Vec::new();
        let mut starts = self.starts.iter();
        for part in &self.parts {
            if let AgentPart::User { text } = part {
                let mut changed = self.gap && turns.is_empty();
                if let Some(turn) = turns.last_mut() {
                    turn.finished = true;
                    changed = turn.outcome.is_some() && turn.changed;
                }
                let Some(start) = starts.next() else { break };
                turns.push(AgentTurn {
                    question_id: format!("{MESSAGE_PREFIX}{run}-{start}-question"),
                    question: text.clone(),
                    answer_id: format!("{MESSAGE_PREFIX}{run}-{start}-answer"),
                    answer: String::new(),
                    steps: Vec::new(),
                    answered_by: None,
                    finished: !self.working,
                    outcome: None,
                    resets_at: None,
                    changed,
                });
                continue;
            }
            // Parts before the first question belong to a turn whose start is gone.
            let Some(turn) = turns.last_mut() else {
                continue;
            };
            match part {
                AgentPart::Text { text, model, .. } => {
                    add(&mut turn.answer, text.trim());
                    if let (Some(agent), Some(model)) = (self.agent, model) {
                        turn.answered_by = Some(format!("{model} via {}", name(agent)));
                    }
                }
                AgentPart::Step {
                    item,
                    tool,
                    target,
                    state,
                } => {
                    let embed = embed_id(run, item);
                    add(&mut turn.answer, &reference(&embed));
                    let kind = kind(tool);
                    turn.changed |= !matches!(kind, StepKind::Read | StepKind::Search)
                        && *state != StepState::Declined;
                    turn.steps.push(TurnStep {
                        embed,
                        kind,
                        target: target.clone(),
                        state: *state,
                    });
                }
                AgentPart::Notice {
                    outcome, resets_at, ..
                } => {
                    turn.outcome = Some(*outcome);
                    turn.resets_at = *resets_at;
                }
                AgentPart::User { .. } | AgentPart::Question { .. } => {}
            }
        }
        turns
    }
}

fn add(answer: &mut String, block: &str) {
    if block.is_empty() {
        return;
    }
    if !answer.is_empty() {
        answer.push_str("\n\n");
    }
    answer.push_str(block);
}

fn name(agent: AgentKind) -> &'static str {
    match agent {
        AgentKind::Claude => "Claude Code",
        AgentKind::Codex => "Codex",
    }
}

/// Reference block as every answer writes it for its embeds.
fn reference(embed: &str) -> String {
    format!("```json\n{{\"type\":\"app_skill_use\",\"embed_id\":\"{embed}\"}}\n```")
}

/// The same step gets the same id on every device. Shaped like a random UUID,
/// because embed ids are UUIDs everywhere else.
fn embed_id(run: &str, item: &str) -> String {
    let mut hash = Sha256::new();
    hash.update(b"openmates-local-agent-step\0");
    hash.update(run.as_bytes());
    hash.update(b"\0");
    hash.update(item.as_bytes());
    let mut bytes = [0_u8; 16];
    bytes.copy_from_slice(&hash.finalize()[..16]);
    uuid::Builder::from_random_bytes(bytes)
        .into_uuid()
        .to_string()
}

fn kind(tool: &str) -> StepKind {
    match tool {
        "Bash" | "command" | "run_command" | "mcp__openmates__run_command" => StepKind::Command,
        "Write" | "Edit" | "MultiEdit" | "NotebookEdit" | "edit" => StepKind::Write,
        "Read" => StepKind::Read,
        "Glob" | "Grep" | "LS" | "search" => StepKind::Search,
        _ => StepKind::Other,
    }
}

#[cfg(test)]
#[path = "turns_tests.rs"]
mod tests;
