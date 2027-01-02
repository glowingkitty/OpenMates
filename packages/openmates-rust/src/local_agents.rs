//! Common event list and wire types for agent programs on the user's own
//! computer, shared by the host that writes them and every client that reads
//! them (CLI, web through wasm, phone). Platform-free: no process or network
//! code. The view folds events into what a client shows, so no client keeps its
//! own rules about states.
//! spec: specifications/features/projects `projects.local-agents.events`.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

mod turns;
pub use turns::{AgentTurn, StepKind, TurnStep};

/// Agent program on the user's computer.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentKind {
    /// The installed Claude Code program.
    Claude,
    /// The installed Codex program.
    Codex,
}

/// How a turn ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TurnOutcome {
    /// The agent finished its answer.
    Completed,
    /// The user stopped it.
    Stopped,
    /// The limit of the user's own subscription is reached.
    UsageLimit,
    /// The provider is busy or limits requests for a moment.
    RateLimited,
    /// The program is not signed in on this computer.
    SignedOut,
    /// The program failed or ended unexpectedly.
    Failed,
}

/// State of a tool step.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StepState {
    /// Started, no result yet.
    Running,
    /// Finished.
    Completed,
    /// Finished with an error.
    Failed,
    /// Refused by the user or by the folder limits.
    Declined,
}

/// One thing that happened in a run.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AgentEvent {
    /// The user's message; starts a turn.
    User {
        /// Message text.
        text: String,
    },
    /// The model that answers from here on, as the program itself reports it.
    Model {
        /// Model name of the program.
        model: String,
    },
    /// A further piece of the agent's answer.
    Text {
        /// Groups the pieces of one paragraph block.
        item: String,
        /// Text to append.
        text: String,
    },
    /// A tool step started or changed.
    Step {
        /// Stable id of the step.
        item: String,
        /// Tool name as the program reports it.
        tool: String,
        /// Command or path the step works on.
        target: String,
        /// Current state.
        state: StepState,
    },
    /// The agent needs the user's permission.
    Question {
        /// Id to answer with.
        question: String,
        /// Wanted action: `write` files or `run` a command.
        action: String,
        /// Paths relative to the allowed folder.
        paths: Vec<String>,
        /// Reason or preview written by the agent; for `run` the full command.
        detail: String,
    },
    /// A question was settled.
    Answered {
        /// Question id.
        question: String,
        /// True only when the user said yes.
        allowed: bool,
    },
    /// Data of the picture the agent wrote for its finished answer. Untrusted:
    /// only [`AgentView::picture`] decides whether it is shown.
    Picture {
        /// The data as written.
        data: Value,
    },
    /// The turn is over; open steps and questions are settled.
    Ended {
        /// How it ended.
        outcome: TurnOutcome,
        /// The program's own message.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        message: Option<String>,
        /// Unix seconds when a reached limit resets.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        resets_at: Option<i64>,
    },
}

/// An event with its position in the run.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentEventRecord {
    /// Position, starting at 1 without gaps.
    pub seq: u64,
    /// The event.
    #[serde(flatten)]
    pub event: AgentEvent,
}

/// A command for a run on the host computer.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum AgentCommand {
    /// Start a run with a first message.
    Start {
        /// Which installed program answers.
        agent: AgentKind,
        /// The user's message.
        text: String,
    },
    /// Continue the same session with another message.
    Send {
        /// The user's message.
        text: String,
    },
    /// Answer an open question.
    Answer {
        /// Id from the question event.
        question: String,
        /// The user's decision.
        allow: bool,
    },
    /// Continue the same session by itself at a time, for example when a used-up
    /// limit resets. The host keeps the appointment; no client has to be open.
    GoOn {
        /// Unix seconds.
        at: u64,
    },
    /// Stop the current turn and drop an appointment.
    Stop,
}

/// State of a run as the host reports it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentRunStatus {
    /// Program of the run.
    pub agent: AgentKind,
    /// True while a turn is open.
    pub working: bool,
    /// Position of the newest event.
    pub last: u64,
    /// Unix seconds at which the run goes on by itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub later: Option<u64>,
}

/// What a computer offers before a chat exists: its name and the installed programs.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentOffer {
    /// Name the computer's owner gave it.
    pub computer: String,
    /// Installed agent programs.
    pub agents: Vec<AgentKind>,
    /// Whether a program itself reports that someone is signed in there. A
    /// program that reports nothing is missing here. Never account details.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub signed_in: BTreeMap<AgentKind, bool>,
}

/// One page of events after a position.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentEventPage {
    /// State of the run.
    #[serde(flatten)]
    pub status: AgentRunStatus,
    /// Events in order.
    pub events: Vec<AgentEventRecord>,
    /// Position to read from next.
    pub next: u64,
    /// True when further events are ready now.
    pub more: bool,
    /// True when older events were dropped and the start is missing.
    pub gap: bool,
}

/// One visible part of a run.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "part", rename_all = "snake_case")]
pub enum AgentPart {
    /// The user's message.
    User {
        /// Message text.
        text: String,
    },
    /// A block of the answer, grown piece by piece.
    Text {
        /// Id of the block.
        item: String,
        /// Text so far.
        text: String,
        /// Model that wrote it, when the program reported one.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model: Option<String>,
    },
    /// A tool step in its latest state.
    Step {
        /// Id of the step.
        item: String,
        /// Tool name.
        tool: String,
        /// Command or path.
        target: String,
        /// Latest state.
        state: StepState,
    },
    /// A permission question; `allowed` is empty while it is open.
    Question {
        /// Id to answer with.
        question: String,
        /// Wanted action.
        action: String,
        /// Paths relative to the allowed folder.
        paths: Vec<String>,
        /// Reason or preview written by the agent.
        detail: String,
        /// The decision, once there is one.
        allowed: Option<bool>,
    },
    /// End of a turn that did not simply complete.
    Notice {
        /// How it ended.
        outcome: TurnOutcome,
        /// The program's own message.
        message: Option<String>,
        /// Unix seconds when a reached limit resets.
        resets_at: Option<i64>,
    },
}

/// What a client shows for a run, folded from its events. Events already seen
/// are ignored, so a page read twice changes nothing.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentView {
    /// Visible parts in order.
    pub parts: Vec<AgentPart>,
    /// Position to read from next.
    pub next: u64,
    /// True while a turn is open.
    pub working: bool,
    /// True when the beginning of the run is no longer available.
    pub gap: bool,
    /// Model that answers now, as the program reported it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// Program of the run, once a page was read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<AgentKind>,
    /// Unix seconds at which the run goes on by itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub later: Option<u64>,
    /// Position of each question of `parts`; names its messages for good.
    #[serde(skip)]
    starts: Vec<u64>,
    /// Unchecked picture data of the last answer; never leaves the core.
    #[serde(skip)]
    picture: Option<Value>,
}

impl AgentView {
    /// The picture the agent wrote for its last answer, after the same strict
    /// check as for every other picture: known fields only, and no number that
    /// neither the question nor the answer states. None while it works, and when
    /// the data is missing or refused; then the picture service is asked.
    #[must_use]
    pub fn picture(&self, language: &str) -> Option<Value> {
        let data = self.picture.as_ref().filter(|_| !self.working)?;
        let known = self.last_turn().join("\n");
        openmates_answer_picture::picture(data, language, &known).ok()
    }

    /// Question and answer text of the last turn.
    fn last_turn(&self) -> Vec<&str> {
        let asked = |part: &AgentPart| matches!(part, AgentPart::User { .. });
        let start = self.parts.iter().rposition(asked).unwrap_or(0);
        let texts = self.parts[start..].iter().filter_map(|part| match part {
            AgentPart::User { text } | AgentPart::Text { text, .. } => Some(text.as_str()),
            _ => None,
        });
        texts.collect()
    }

    /// Add a page of events.
    pub fn apply(&mut self, page: &AgentEventPage) {
        self.gap |= page.gap;
        self.agent = Some(page.status.agent);
        self.later = page.status.later;
        for record in &page.events {
            if record.seq > self.next {
                self.next = record.seq;
                if matches!(record.event, AgentEvent::User { .. }) {
                    self.starts.push(record.seq);
                }
                self.add(&record.event);
            }
        }
        // A dropped beginning may also have dropped the event that opened the turn.
        self.working = if page.more {
            self.working
        } else {
            page.status.working
        };
    }

    fn add(&mut self, event: &AgentEvent) {
        match event.clone() {
            AgentEvent::User { text } => {
                self.working = true;
                self.picture = None;
                self.parts.push(AgentPart::User { text });
            }
            AgentEvent::Text { item, text } => match self.parts.last_mut() {
                Some(AgentPart::Text {
                    item: last,
                    text: shown,
                    ..
                }) if *last == item => shown.push_str(&text),
                _ => self.parts.push(AgentPart::Text {
                    item,
                    text,
                    model: self.model.clone(),
                }),
            },
            AgentEvent::Picture { data } => self.picture = Some(data),
            AgentEvent::Model { model } => self.model = Some(model),
            AgentEvent::Step {
                item,
                tool,
                target,
                state,
            } => {
                let known = self.parts.iter_mut().rev().find_map(|part| match part {
                    AgentPart::Step {
                        item: id, state, ..
                    } if *id == item => Some(state),
                    _ => None,
                });
                match known {
                    Some(shown) => *shown = state,
                    None => self.parts.push(AgentPart::Step {
                        item,
                        tool,
                        target,
                        state,
                    }),
                }
            }
            AgentEvent::Question {
                question,
                action,
                paths,
                detail,
            } => {
                self.parts.push(AgentPart::Question {
                    question,
                    action,
                    paths,
                    detail,
                    allowed: None,
                });
            }
            AgentEvent::Answered { question, allowed } => {
                for part in self.parts.iter_mut().rev() {
                    if let AgentPart::Question {
                        question: id,
                        allowed: shown,
                        ..
                    } = part
                        && *id == question
                    {
                        *shown = Some(allowed);
                        break;
                    }
                }
            }
            AgentEvent::Ended {
                outcome,
                message,
                resets_at,
            } => {
                self.working = false;
                if outcome != TurnOutcome::Completed {
                    self.parts.push(AgentPart::Notice {
                        outcome,
                        message,
                        resets_at,
                    });
                }
            }
        }
    }
}

#[cfg(test)]
#[path = "local_agents_tests.rs"]
mod tests;
