//! Keeps the agent runs of this computer: starts programs, applies adapter
//! effects to the event list, and answers the two relay operations. Event reads
//! may stay open for some seconds, so they are handed back to the host loop as
//! `Reply::Wait` and never block it. Invariants: a run belongs to exactly one
//! Project source and owner; a repeated command id never acts twice; every end
//! of a turn settles its open steps, questions and commands; commands of a run
//! happen one after the other; only ids are written to disk
//! (`kept.rs`), so that a run goes on after a restart of the computer.
//! spec: specifications/features/projects `projects.local-agents.*`.

use super::adapter::{AgentAdapter, Effect, Launch};
use super::answer::AnswerText;
use super::claude::ClaudeAdapter;
use super::codex::CodexAdapter;
use super::commands::RunningCommand;
use super::guard::FolderGuard;
use super::kept::{self, KeptRun, cut_off, kept_page, kept_status, status};
use super::log::EventLog;
use super::process::{AgentProcess, Output};
use super::program::Program;
use crate::local_agents::{AgentEvent, AgentKind, StepState, TurnOutcome};
use crate::source_host::command_sandbox::{self, Sandbox};
use crate::source_host::reads::HostRoot;
use crate::source_host::{HostError, HostResult};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Runs with a live program at the same time.
const MAX_ACTIVE: usize = 4;
/// Runs kept for reading; the oldest idle one leaves first.
const MAX_RUNS: usize = 32;
const MAX_TEXT: usize = 100_000;
/// Longest time one read stays open, well below the relay's 45 s.
const MAX_WAIT_MS: u64 = 15_000;
/// An idle program is ended; the next message continues its session.
const IDLE_LIMIT: Duration = Duration::from_secs(10 * 60);
/// Time a program has to end a turn after a stop before it is ended itself.
const STOP_GRACE: Duration = Duration::from_secs(5);
const MAX_COMMAND_IDS: usize = 64;
/// Longest appointment for going on; the limits of the programs reset weekly.
const MAX_LATER: u64 = 14 * 24 * 60 * 60;
/// The user's words when a run goes on by appointment.
const GO_ON: &str = "Go on.";

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_secs())
}

/// Who and where a run belongs to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct RunScope {
    /// Project id.
    pub(crate) project: String,
    /// Source id.
    pub(crate) source: String,
}

/// Answer to a relay operation.
#[derive(Debug)]
pub(crate) enum Reply {
    /// Send this now.
    Now(HostResult<Value>),
    /// Nothing new yet: call [`AgentRuntime::read`] again until the deadline.
    Wait(Instant),
}

struct Run {
    scope: RunScope,
    kind: AgentKind,
    host: HostRoot,
    guard: FolderGuard,
    adapter: Box<dyn AgentAdapter>,
    process: Option<AgentProcess>,
    session: Option<String>,
    log: EventLog,
    /// Text of the current answer.
    answer: AnswerText,
    working: bool,
    stop_by: Option<Instant>,
    questions: Vec<String>,
    steps: BTreeMap<String, (String, String)>,
    command_ids: VecDeque<String>,
    touched: Instant,
    /// Sandbox for commands of the live program; without one there are none.
    sandbox: Option<Sandbox>,
    /// Allowed commands waiting for their turn.
    commands: VecDeque<WaitingCommand>,
    /// The running command and the id for its result, empty when the program
    /// that asked for it is gone.
    running: Option<(Option<String>, RunningCommand)>,
    /// Unix seconds at which the run goes on by itself.
    later: Option<u64>,
    /// Something changed that [`AgentRuntime::remember`] has to note down.
    changed: bool,
}

struct WaitingCommand {
    id: String,
    command: String,
    limit: Duration,
}

/// All agent runs of this host process.
#[derive(Default)]
pub(crate) struct AgentRuntime {
    runs: HashMap<String, Run>,
    /// Programs to use instead of the installed ones (tests only).
    programs: Vec<(AgentKind, Program)>,
    /// Sandbox to use instead of the one of this computer (tests only).
    sandbox: Option<Option<Sandbox>>,
    /// Private folder in which the runs are remembered.
    state_dir: PathBuf,
}

fn adapter(kind: AgentKind) -> Box<dyn AgentAdapter> {
    match kind {
        AgentKind::Claude => Box::<ClaudeAdapter>::default(),
        AgentKind::Codex => Box::<CodexAdapter>::default(),
    }
}

fn text<'a>(arguments: &'a Value, name: &str) -> HostResult<&'a str> {
    arguments[name]
        .as_str()
        .filter(|value| !value.is_empty())
        .ok_or_else(|| HostError::new("invalid_request", format!("{name} is missing")))
}

impl AgentRuntime {
    /// Runtime that remembers its runs in `state_dir`.
    pub(super) fn new(state_dir: &Path) -> Self {
        Self {
            state_dir: state_dir.to_path_buf(),
            ..Self::default()
        }
    }

    /// Programs found on this computer.
    pub(super) fn installed(&self) -> Vec<AgentKind> {
        [AgentKind::Claude, AgentKind::Codex]
            .into_iter()
            .filter(|kind| self.program(*kind).is_ok())
            .collect()
    }

    /// Runtime that starts `program` for `kind` (fake agents in tests).
    #[cfg(test)]
    pub(super) fn with_program(kind: AgentKind, program: Program, state_dir: &Path) -> Self {
        Self {
            runs: HashMap::new(),
            programs: vec![(kind, program)],
            sandbox: Some(None),
            state_dir: state_dir.to_path_buf(),
        }
    }

    /// Runtime that runs commands in `sandbox`.
    #[cfg(test)]
    pub(super) fn with_sandbox(mut self, sandbox: Sandbox) -> Self {
        self.sandbox = Some(Some(sandbox));
        self
    }

    /// Use the memory of an earlier host process.
    #[cfg(test)]
    pub(super) fn remember_in(&mut self, state_dir: &Path) {
        self.state_dir = state_dir.to_path_buf();
    }

    /// Codex brings its own sandbox; only Claude Code needs the host's.
    fn sandbox(&self, kind: AgentKind) -> Option<Sandbox> {
        if kind != AgentKind::Claude {
            return None;
        }
        self.sandbox
            .clone()
            .unwrap_or_else(|| command_sandbox::detect().ok())
    }

    pub(super) fn program(&self, kind: AgentKind) -> HostResult<Program> {
        self.programs
            .iter()
            .find(|(k, _)| *k == kind)
            .map(|(_, program)| program.clone())
            .or_else(|| Program::find(kind))
            .ok_or_else(|| {
                HostError::new("agent_not_installed", "The agent program is not installed")
            })
    }

    fn owned(&mut self, scope: &RunScope, id: &str) -> HostResult<&mut Run> {
        self.runs
            .get_mut(id)
            .filter(|run| run.scope == *scope)
            .ok_or_else(|| HostError::new("agent_run_not_found", "Unknown agent run"))
    }

    /// `agent_command`: `start`, `send`, `go_on`, `answer` or `stop`.
    ///
    /// # Errors
    /// Stable codes: `invalid_request`, `agent_run_not_found`, `agent_busy`,
    /// `agent_not_installed`, `agent_start_failed`, `agent_limit_reached` (too
    /// many runs), `agent_question_settled`, and the folder errors.
    pub(crate) fn command(
        &mut self,
        scope: &RunScope,
        host: &HostRoot,
        arguments: &Value,
    ) -> HostResult<Value> {
        let id = text(arguments, "run_id")?.to_owned();
        let command_id = text(arguments, "command_id")?.to_owned();
        if id.len() > 128 || command_id.len() > 128 {
            return Err(HostError::new("invalid_request", "Id is too long"));
        }
        let action = text(arguments, "action")?;
        if let Some(run) = self.runs.get(&id)
            && run.scope == *scope
            && run.command_ids.contains(&command_id)
        {
            return Ok(run.status());
        }
        if !self.runs.contains_key(&id)
            && let Some(kept) = self.kept(scope, &id)
        {
            if action == "start" {
                // Started before the computer was restarted.
                return Ok(kept_status(&kept));
            }
            self.take_up(scope, host, &id, kept)?;
        }
        match action {
            "start" => {
                if self.runs.contains_key(&id) {
                    return Err(HostError::new("invalid_request", "Run id is in use"));
                }
                let kind: AgentKind = serde_json::from_value(arguments["agent"].clone())
                    .map_err(|_| HostError::new("invalid_request", "Unknown agent"))?;
                let message = Self::message(arguments)?;
                let program = self.program(kind)?;
                self.make_room()?;
                let mut run = Run::new(scope, kind, host.clone())?;
                run.sandbox = self.sandbox(kind);
                run.send(&program, &message)?;
                self.runs.insert(id.clone(), run);
            }
            "send" => {
                let message = Self::message(arguments)?;
                let kind = self.owned(scope, &id)?.kind;
                let program = self.program(kind)?;
                if self.owned(scope, &id)?.process.is_none() {
                    self.make_room()?;
                    let sandbox = self.sandbox(kind);
                    self.owned(scope, &id)?.sandbox = sandbox;
                }
                let run = self.owned(scope, &id)?;
                if run.working {
                    return Err(HostError::new("agent_busy", "The agent is still working"));
                }
                run.send(&program, &message)?;
            }
            "go_on" => {
                let at = arguments["at"]
                    .as_u64()
                    .filter(|at| *at <= unix_now() + MAX_LATER)
                    .ok_or_else(|| HostError::new("invalid_request", "at is missing or too far"))?;
                let run = self.owned(scope, &id)?;
                if run.working {
                    return Err(HostError::new("agent_busy", "The agent is still working"));
                }
                run.later = Some(at);
                run.changed = true;
            }
            "answer" => {
                let question = text(arguments, "question")?.to_owned();
                let allow = arguments["allow"]
                    .as_bool()
                    .ok_or_else(|| HostError::new("invalid_request", "allow is missing"))?;
                let run = self.owned(scope, &id)?;
                let Some(index) = run.questions.iter().position(|q| *q == question) else {
                    return Err(HostError::new(
                        "agent_question_settled",
                        "The question is settled",
                    ));
                };
                run.questions.remove(index);
                run.log.push(AgentEvent::Answered {
                    question: question.clone(),
                    allowed: allow,
                });
                let effects = run.adapter.decide(&question, allow);
                run.apply(effects);
            }
            "stop" => self.owned(scope, &id)?.stop(),
            _ => return Err(HostError::new("invalid_request", "Unknown action")),
        }
        let run = self.owned(scope, &id)?;
        run.command_ids.push_back(command_id);
        if run.command_ids.len() > MAX_COMMAND_IDS {
            run.command_ids.pop_front();
        }
        run.touched = Instant::now();
        let status = run.status();
        self.remember();
        Ok(status)
    }

    fn kept(&self, scope: &RunScope, id: &str) -> Option<KeptRun> {
        kept::load(&self.state_dir)
            .remove(id)
            .filter(|run| run.project == scope.project && run.source == scope.source)
    }

    /// Continue a run of an earlier host process, in the folder it had. That
    /// folder must still belong to the source the request came for.
    fn take_up(
        &mut self,
        scope: &RunScope,
        host: &HostRoot,
        id: &str,
        kept: KeptRun,
    ) -> HostResult<()> {
        if *kept.policy_source.as_ref().unwrap_or(&kept.root) != host.root {
            return Err(HostError::new("agent_run_not_found", "Unknown agent run"));
        }
        self.make_room()?;
        let mut log = EventLog::after(kept.base());
        if kept.working {
            log.push(cut_off());
        }
        let folder = HostRoot {
            root: kept.root,
            state_dir: host.state_dir.clone(),
            policy_source: kept.policy_source,
        };
        let mut run = Run::new(scope, kept.agent, folder)?;
        run.session = Some(kept.session);
        run.log = log;
        run.later = kept.later;
        run.sandbox = self.sandbox(kept.agent);
        self.runs.insert(id.to_owned(), run);
        Ok(())
    }

    /// Note down the runs that changed. A run that cannot be noted down works
    /// on; only after a restart of the computer it is reported as unknown.
    fn remember(&mut self) {
        for (id, run) in &mut self.runs {
            if !std::mem::take(&mut run.changed) {
                continue;
            }
            let Some(session) = run.session.clone() else {
                continue;
            };
            let noted = KeptRun {
                project: run.scope.project.clone(),
                source: run.scope.source.clone(),
                agent: run.kind,
                session,
                root: run.host.root.clone(),
                policy_source: run.host.policy_source.clone(),
                last: run.log.last(),
                working: run.working,
                later: run.later,
                used: unix_now(),
            };
            let _ = kept::save(&self.state_dir, id, noted);
        }
    }

    /// Runs whose appointment has come go on with the same session.
    fn go_on(&mut self) {
        let now = unix_now();
        let due = |run: &Run| !run.working && run.later.is_some_and(|at| at <= now);
        let ids: Vec<String> = self
            .runs
            .iter()
            .filter(|(_, run)| due(run))
            .map(|(id, _)| id.clone())
            .collect();
        for id in ids {
            // No free place yet: the appointment stays and is tried again.
            if self.make_room().is_err() {
                return;
            }
            let Some(kind) = self.runs.get(&id).map(|run| run.kind) else {
                continue;
            };
            let (program, sandbox) = (self.program(kind), self.sandbox(kind));
            let Some(run) = self.runs.get_mut(&id) else {
                continue;
            };
            if run.process.is_none() {
                run.sandbox = sandbox;
            }
            if let Err(error) = program.and_then(|program| run.send(&program, GO_ON)) {
                run.later = None;
                run.changed = true;
                run.log.push(AgentEvent::User { text: GO_ON.into() });
                run.log.push(AgentEvent::Ended {
                    outcome: TurnOutcome::Failed,
                    message: Some(error.code.to_owned()),
                    resets_at: None,
                });
            }
        }
    }

    /// End everything that runs for `scope`, also what was to go on later: the
    /// person disconnects this folder.
    pub(super) fn leave(&mut self, scope: &RunScope) {
        for run in self.runs.values_mut().filter(|run| run.scope == *scope) {
            run.stop();
            run.end_process(TurnOutcome::Stopped, None);
        }
        self.remember();
    }

    fn message(arguments: &Value) -> HostResult<String> {
        let message = text(arguments, "text")?;
        if message.len() > MAX_TEXT {
            return Err(HostError::new("invalid_request", "Message is too long"));
        }
        Ok(message.to_owned())
    }

    /// Free a program slot and a run slot by ending idle runs, never busy ones.
    fn make_room(&mut self) -> HostResult<()> {
        let full = || HostError::new("agent_limit_reached", "Too many agents are working");
        while self.runs.values().filter(|r| r.process.is_some()).count() >= MAX_ACTIVE {
            let idle = self
                .runs
                .values_mut()
                .filter(|r| r.process.is_some() && !r.working);
            idle.min_by_key(|r| r.touched).ok_or_else(full)?.process = None;
        }
        while self.runs.len() >= MAX_RUNS {
            let idle = self
                .runs
                .iter()
                .filter(|(_, r)| !r.working && r.later.is_none())
                .min_by_key(|(_, r)| r.touched);
            let id = idle.map(|(id, _)| id.clone()).ok_or_else(full)?;
            self.runs.remove(&id);
        }
        Ok(())
    }

    /// First `agent_events` read: answers at once or asks to wait.
    pub(crate) fn events(&mut self, scope: &RunScope, arguments: &Value) -> Reply {
        let wait = arguments["wait_ms"].as_u64().unwrap_or(0).min(MAX_WAIT_MS);
        let deadline = Instant::now() + Duration::from_millis(wait);
        match self.read(scope, arguments, deadline) {
            Some(answer) => Reply::Now(answer),
            None => Reply::Wait(deadline),
        }
    }

    /// Answer a read once there is news or its deadline passed.
    pub(crate) fn read(
        &mut self,
        scope: &RunScope,
        arguments: &Value,
        deadline: Instant,
    ) -> Option<HostResult<Value>> {
        let after = arguments["after"].as_u64().unwrap_or(0);
        if let Ok(id) = text(arguments, "run_id")
            && !self.runs.contains_key(id)
            && let Some(kept) = self.kept(scope, id)
        {
            return Some(Ok(kept_page(&kept, after)));
        }
        let run = match text(arguments, "run_id").and_then(|id| self.owned(scope, id)) {
            Ok(run) => run,
            Err(error) => return Some(Err(error)),
        };
        if run.log.last() <= after && Instant::now() < deadline {
            return None;
        }
        run.touched = Instant::now();
        let page = run.log.page(after);
        let mut answer = run.status();
        answer["events"] = json!(page.events);
        answer["next"] = json!(page.next);
        answer["more"] = json!(page.more);
        answer["gap"] = json!(page.gap);
        Some(Ok(answer))
    }

    /// Take in new program output and enforce stop and idle limits. Called by
    /// the host loop on every pass.
    pub(crate) fn tick(&mut self) {
        for run in self.runs.values_mut() {
            run.drain();
            run.work();
            if run.stop_by.is_some_and(|by| by <= Instant::now()) {
                run.end_process(TurnOutcome::Stopped, None);
            }
            if run.process.is_some() && !run.working && run.touched.elapsed() >= IDLE_LIMIT {
                run.process = None;
            }
        }
        self.go_on();
        self.remember();
    }
}

impl Run {
    fn new(scope: &RunScope, kind: AgentKind, host: HostRoot) -> HostResult<Self> {
        Ok(Self {
            scope: scope.clone(),
            kind,
            guard: FolderGuard::new(&host)?,
            host,
            adapter: adapter(kind),
            process: None,
            session: None,
            log: EventLog::default(),
            answer: AnswerText::default(),
            working: false,
            stop_by: None,
            questions: Vec::new(),
            steps: BTreeMap::new(),
            command_ids: VecDeque::new(),
            touched: Instant::now(),
            sandbox: None,
            commands: VecDeque::new(),
            running: None,
            later: None,
            changed: false,
        })
    }

    fn status(&self) -> Value {
        status(self.kind, self.working, self.log.last(), self.later)
    }

    fn send(&mut self, program: &Program, message: &str) -> HostResult<()> {
        // Private files may have changed since the last turn. A live program
        // got the old list, so it is replaced and its session continued.
        let guard = FolderGuard::new(&self.host)?;
        if guard.private() != self.guard.private() {
            self.process = None;
        }
        self.guard = guard;
        if self.process.is_none() {
            self.adapter = adapter(self.kind);
            let launch = Launch {
                program,
                guard: &self.guard,
                resume: self.session.as_deref(),
                commands: self.sandbox.is_some(),
            };
            let command = program.command(self.adapter.arguments(&launch), self.guard.root());
            let opened = self.adapter.opened(&launch);
            self.process = Some(AgentProcess::start(command).map_err(|error| {
                HostError::new("agent_start_failed", format!("Agent start failed: {error}"))
            })?);
            self.apply(opened);
        }
        self.working = true;
        self.changed = true;
        self.later = None;
        self.stop_by = None;
        self.log.push(AgentEvent::User {
            text: message.to_owned(),
        });
        let effects = self.adapter.send(message);
        self.apply(effects);
        Ok(())
    }

    fn stop(&mut self) {
        self.changed |= self.later.take().is_some();
        if self.working && self.stop_by.is_none() {
            self.stop_by = Some(Instant::now() + STOP_GRACE);
            self.settle_questions(true);
            self.end_commands();
            let effects = self.adapter.interrupt();
            self.apply(effects);
        }
    }

    /// Drop waiting commands and end the running one.
    fn end_commands(&mut self) {
        self.commands.clear();
        if let Some((_, command)) = &self.running {
            command.stop();
        }
    }

    /// Hand over a finished command and start the next one.
    fn work(&mut self) {
        if let Some((id, command)) = &self.running {
            let Some(end) = command.result() else {
                return;
            };
            let id = id.clone();
            self.running = None;
            if let Some(code) = end.abort {
                self.end_process(TurnOutcome::Failed, Some(code.to_owned()));
                return;
            }
            if let Some(id) = id {
                let effects = self.adapter.ran(&id, &end);
                self.apply(effects);
            }
        }
        if let (Some(sandbox), Some(next)) = (&self.sandbox, self.commands.pop_front()) {
            let command =
                RunningCommand::start(self.host.clone(), sandbox.clone(), next.command, next.limit);
            self.running = Some((Some(next.id), command));
        }
    }

    /// Close open questions as not allowed, telling the program when asked to.
    fn settle_questions(&mut self, tell: bool) {
        for question in std::mem::take(&mut self.questions) {
            if tell {
                let effects = self.adapter.decide(&question, false);
                self.apply(effects);
            }
            self.log.push(AgentEvent::Answered {
                question,
                allowed: false,
            });
        }
    }

    fn drain(&mut self) {
        while let Some(output) = self.process.as_ref().and_then(AgentProcess::next) {
            match output {
                Output::Line(line) => {
                    let effects = self.adapter.incoming(&line, &self.guard);
                    self.apply(effects);
                }
                Output::Closed => {
                    let stopped = self.stop_by.is_some();
                    let outcome = if stopped {
                        TurnOutcome::Stopped
                    } else {
                        TurnOutcome::Failed
                    };
                    let message = (!stopped).then(|| "agent_ended".to_owned());
                    self.end_process(outcome, message);
                }
            }
        }
    }

    fn end_process(&mut self, outcome: TurnOutcome, message: Option<String>) {
        self.process = None;
        self.end_commands();
        if let Some((id, _)) = &mut self.running {
            *id = None;
        }
        if self.working {
            self.turn_ended(outcome, message, None);
        }
    }

    fn turn_ended(
        &mut self,
        outcome: TurnOutcome,
        message: Option<String>,
        resets_at: Option<i64>,
    ) {
        self.settle_questions(false);
        self.end_commands();
        let (rest, picture) = self.answer.finish();
        if let Some(rest) = rest {
            self.log.push(rest);
        }
        let state = if outcome == TurnOutcome::Stopped {
            StepState::Declined
        } else {
            StepState::Failed
        };
        for (item, (tool, target)) in std::mem::take(&mut self.steps) {
            self.log.push(AgentEvent::Step {
                item,
                tool,
                target,
                state,
            });
        }
        if let Some(data) = picture.filter(|_| outcome == TurnOutcome::Completed) {
            self.log.push(AgentEvent::Picture { data });
        }
        self.log.push(AgentEvent::Ended {
            outcome,
            message,
            resets_at,
        });
        self.working = false;
        self.changed = true;
        self.stop_by = None;
    }

    fn apply(&mut self, effects: Vec<Effect>) {
        for effect in effects {
            match effect {
                Effect::Write(line) => {
                    if let Some(process) = &self.process {
                        process.write(&line);
                    }
                }
                Effect::Event(AgentEvent::Text { item, text }) => {
                    for event in self.answer.push(item, &text) {
                        self.log.push(event);
                    }
                }
                Effect::Event(event) => {
                    if let AgentEvent::Step {
                        item,
                        tool,
                        target,
                        state,
                    } = &event
                    {
                        if *state == StepState::Running {
                            self.steps
                                .insert(item.clone(), (tool.clone(), target.clone()));
                        } else {
                            self.steps.remove(item);
                        }
                    }
                    if let AgentEvent::Answered { question, .. } = &event {
                        self.questions.retain(|q| q != question);
                    }
                    self.log.push(event);
                }
                Effect::Session(session) => {
                    self.changed |= self.session.as_ref() != Some(&session);
                    self.session = Some(session);
                }
                Effect::Ask {
                    id,
                    action,
                    paths,
                    detail,
                } => {
                    self.questions.push(id.clone());
                    self.log.push(AgentEvent::Question {
                        question: id,
                        action: action.to_owned(),
                        paths,
                        detail,
                    });
                    if self.stop_by.is_some() {
                        // Raised while stopping: nobody will answer it.
                        self.settle_questions(true);
                    }
                }
                Effect::Run { id, command, limit } => {
                    self.commands
                        .push_back(WaitingCommand { id, command, limit });
                }
                Effect::CancelRun(id) => {
                    self.commands.retain(|waiting| waiting.id != id);
                    if let Some((Some(running), command)) = &self.running
                        && *running == id
                    {
                        command.stop();
                    }
                }
                Effect::TurnEnded {
                    outcome,
                    message,
                    resets_at,
                } => {
                    if self.working {
                        self.turn_ended(outcome, message, resets_at);
                    }
                }
                Effect::Abort(code) => self.end_process(TurnOutcome::Failed, Some(code.to_owned())),
            }
        }
    }
}
