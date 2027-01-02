//! `projects agent start|send|answer|stop|watch`: use the Claude Code or Codex
//! program installed on a Project's computer. Thin parsing and printing over
//! the shared core (`Projects::agent_command`, `agent_events`); each command
//! follows the run until the turn ends or the agent asks for permission.
//! spec: specifications/features/projects `projects.local-agents.*`.
use super::remote_ops::{contract, refusal_output};
use super::*;
use openmates_sdk::local_agents::{
    AgentCommand, AgentEvent, AgentEventRecord, AgentKind, StepState, TurnOutcome,
};
use openmates_sdk::work::RemoteOpError;
use std::io::Write as _;

const FLAGS: &[&str] = &[
    "source", "chat", "agent", "message", "run", "question", "allow", "decline", "after",
];
/// Exit code of a turn that did not complete (limit, signed out, failed).
const EXIT_NOT_COMPLETED: u8 = 1;
/// How long one read stays open without news; this command has the connection for itself.
const EVENTS_WAIT: std::time::Duration = std::time::Duration::from_secs(15);

/// Validated, network-free view of one invocation.
#[derive(Debug, PartialEq, Eq)]
struct Request {
    project: String,
    run: String,
    after: u64,
    command: Option<AgentCommand>,
}

fn required(i: &Invocation, name: &'static str) -> Result<String, CliError> {
    i.text(name)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| contract("command_failed", format!("Missing --{name}.")))
}

fn request(i: &Invocation, action: &str) -> Result<Request, CliError> {
    check(i, FLAGS)?;
    if i.has("team") {
        return Err(contract(
            "agents_personal_only",
            "Agents on your computer work only in your personal Projects.",
        ));
    }
    let project = i
        .positionals
        .first()
        .map(|v| v.trim())
        .filter(|v| !v.is_empty());
    let project = project
        .ok_or_else(|| contract("command_failed", "Missing project."))?
        .to_owned();
    let command = match action {
        "start" => {
            let agent = match required(i, "agent")?.as_str() {
                "claude" => AgentKind::Claude,
                "codex" => AgentKind::Codex,
                _ => {
                    return Err(contract(
                        "command_failed",
                        "--agent must be claude or codex.",
                    ));
                }
            };
            Some(AgentCommand::Start {
                agent,
                text: required(i, "message")?,
            })
        }
        "send" => Some(AgentCommand::Send {
            text: required(i, "message")?,
        }),
        "answer" => {
            let (allow, decline) = (i.boolean("allow"), i.boolean("decline"));
            if allow == decline {
                return Err(contract(
                    "command_failed",
                    "Use either --allow or --decline.",
                ));
            }
            Some(AgentCommand::Answer {
                question: required(i, "question")?,
                allow,
            })
        }
        "stop" => Some(AgentCommand::Stop),
        "watch" => None,
        _ => {
            return Err(contract(
                "unknown_projects_agent_command",
                "Use 'projects agent start|send|answer|stop|watch'.",
            ));
        }
    };
    let run = if action == "start" {
        uuid::Uuid::new_v4().to_string()
    } else {
        required(i, "run")?
    };
    let after = match i.text("after") {
        None => 0,
        Some(value) => value
            .parse()
            .map_err(|_| contract("command_failed", "--after must be a number."))?,
    };
    Ok(Request {
        project,
        run,
        after,
        command,
    })
}

fn refused(i: &Invocation, error: RemoteOpError) -> Result<CliOutput, CliError> {
    match error {
        RemoteOpError::Core(error) => Err(CliError::Client(error)),
        RemoteOpError::Host { code, .. } => {
            let code = code.wire();
            refusal_output(i.boolean("json"), code, explain(code))
        }
    }
}

/// Plain words for the refusals a person can act on.
fn explain(code: &str) -> &'static str {
    match code {
        "source_offline" => {
            "The computer is offline. Start 'openmates remote-access --enable-agents' there."
        }
        "source_capability_denied" | "agents_not_enabled" => {
            "Agents are not switched on for this computer. Start 'openmates remote-access --enable-agents' there."
        }
        "agent_not_installed" => "This agent program is not installed on the computer.",
        "agent_busy" => "The agent is still working. Stop it or wait.",
        "agent_run_not_found" => "This run is no longer on the computer. Start a new one.",
        "agent_question_settled" => "This question was already settled.",
        "agent_limit_reached" => "Too many agents are working on this computer.",
        "protocol_timeout" => "The computer did not answer in time.",
        _ => "The computer refused the request.",
    }
}

/// One event as terminal text; agent output is stripped of control characters.
fn line(event: &AgentEvent, run: &str) -> String {
    let clean = super::super::terminal_text;
    match event {
        AgentEvent::User { .. }
        | AgentEvent::Ended {
            outcome: TurnOutcome::Completed,
            ..
        } => "\n".into(),
        AgentEvent::Text { text, .. } => clean(text),
        AgentEvent::Step {
            tool,
            target,
            state,
            ..
        } => {
            let state = match state {
                StepState::Running => "...",
                StepState::Completed => "done",
                StepState::Failed => "failed",
                StepState::Declined => "declined",
            };
            format!("\n[{} {}] {state}\n", clean(tool), clean(target))
        }
        // For the apps; a terminal shows no picture.
        AgentEvent::Picture { .. } => String::new(),
        AgentEvent::Model { model } => format!("[{}]\n", clean(model)),
        AgentEvent::Question {
            question,
            action,
            paths,
            detail,
        } => format!(
            "\nThe agent wants to {}\n{}\nAnswer: openmates projects agent answer <project> --run {run} --question {} --allow (or --decline)\n",
            if action == "run" {
                "run this command:".to_owned()
            } else {
                format!("write: {}", clean(&paths.join(", ")))
            },
            clean(detail),
            clean(question),
        ),
        AgentEvent::Answered { allowed, .. } => {
            format!("\n{}\n", if *allowed { "Allowed." } else { "Not allowed." })
        }
        AgentEvent::Ended {
            outcome, message, ..
        } => {
            let what = match outcome {
                TurnOutcome::Stopped => "Stopped.",
                TurnOutcome::UsageLimit => "The limit of your own subscription is reached.",
                TurnOutcome::RateLimited => "The provider is busy. Try again in a moment.",
                TurnOutcome::SignedOut => "The program is not signed in on that computer.",
                _ => "The agent failed.",
            };
            let message = message
                .as_deref()
                .map(|m| format!(" {}", clean(m)))
                .unwrap_or_default();
            format!("\n{what}{message}\n")
        }
    }
}

fn print(i: &Invocation, record: &AgentEventRecord, run: &str) -> Result<(), CliError> {
    let text = if i.boolean("json") {
        format!(
            "{}\n",
            serde_json::to_string(record).map_err(|_| Error::Protocol)?
        )
    } else {
        line(&record.event, run)
    };
    let mut out = std::io::stdout().lock();
    out.write_all(text.as_bytes())
        .and_then(|()| out.flush())
        .map_err(|_| CliError::Client(Error::Io))
}

/// Exit code once the command may return: the turn ended or a question is open.
fn finished(event: &AgentEvent) -> Option<u8> {
    match event {
        AgentEvent::Ended {
            outcome: TurnOutcome::Completed | TurnOutcome::Stopped,
            ..
        }
        | AgentEvent::Question { .. } => Some(0),
        AgentEvent::Ended { .. } => Some(EXIT_NOT_COMPLETED),
        _ => None,
    }
}

pub(super) async fn execute(
    i: &Invocation,
    service: &mut Projects<'_>,
) -> Result<CliOutput, CliError> {
    let path = i.command_path();
    let action = path.trim_start_matches("projects agent ");
    let Request {
        project,
        run,
        mut after,
        command,
    } = request(i, action)?;
    let source = i.text("source");
    if let Some(command) = &command {
        let id = uuid::Uuid::new_v4().to_string();
        match service
            .agent_command(&project, source, i.text("chat"), &run, &id, command)
            .await
        {
            Err(error) => return refused(i, error),
            // Without --after only the news of this command is shown.
            Ok(status) if action != "start" && !i.has("after") => after = status.last,
            Ok(_) => {}
        }
        if action == "start" {
            if i.boolean("json") {
                println!("{}", json!({"run": run}));
            } else {
                println!("Run {run}");
            }
        }
    }
    loop {
        let read = service.agent_events(&project, source, &run, after, EVENTS_WAIT);
        let page = match read.await {
            Ok(page) => page,
            Err(error) => return refused(i, error),
        };
        let mut exit_code = None;
        for record in &page.events {
            print(i, record, &run)?;
            exit_code = finished(&record.event);
        }
        after = page.next;
        // `watch` of an idle run ends after showing what there is.
        if !page.more && (exit_code.is_some() || !page.status.working) {
            let mut output = CliOutput::text(String::new());
            output.exit_code = exit_code.unwrap_or(0);
            return Ok(output);
        }
    }
}

#[cfg(test)]
#[path = "local_agents_tests.rs"]
mod tests;
