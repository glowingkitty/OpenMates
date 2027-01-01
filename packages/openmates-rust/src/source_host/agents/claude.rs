//! Adapter for the installed Claude Code program (JSON lines on stdin/stdout).
//! Starts it in its own restricted mode: file tools only, confined to the
//! working folder, without its own shell and the user's tool servers,
//! permission questions over the same lines. Commands go through the one tool in
//! `claude_tool.rs`, offered only when the host has a sandbox for them. Invariant: the arguments never contain a mode that skips or
//! auto-accepts permission checks. Checked against Claude Code 2.1.348.
//! spec: specifications/features/projects `projects.local-agents.events`.

use super::adapter::{AgentAdapter, Effect, Launch, clip};
use super::claude_tool::{CommandTool, SERVER, TOOL};
use super::commands::CommandEnd;
use super::guard::FolderGuard;
use crate::local_agents::{AgentEvent, StepState, TurnOutcome};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::ffi::OsString;

/// Built-in tools the run may use. No shell: Claude Code has no operating
/// system sandbox of its own that the host could rely on everywhere.
const TOOLS: &str = "Read,Edit,Write,Glob,Grep";
const MAX_DETAIL: usize = 4_000;

/// Translator state of one Claude Code process.
#[derive(Default)]
pub(super) struct ClaudeAdapter {
    session: Option<String>,
    /// Current answer message; text pieces are grouped by it.
    message: String,
    /// Question id to the tool input that a yes must return unchanged.
    questions: HashMap<String, Value>,
    /// Steps without a result.
    steps: HashMap<String, (String, String)>,
    /// A rejected limit and its reset time, reported before the turn ends.
    limit: Option<Option<i64>>,
    interrupted: bool,
    interrupts: u64,
    /// The command tool, when the host offers it.
    commands: Option<CommandTool>,
    /// Model of the current answer as the program reports it.
    model: String,
}

/// Said to the agent when the computer has no sandbox for commands.
const NO_COMMANDS: &str = "You cannot run commands here: this computer has no sandbox for them. \
When a command is needed, tell the user which one to run.";

impl ClaudeAdapter {
    fn answer(id: &str, response: Value) -> Effect {
        Effect::Write(json!({
            "type": "control_response",
            "response": {"subtype": "success", "request_id": id, "response": response},
        }))
    }

    fn decline(id: &str, message: &str) -> Effect {
        Self::answer(id, json!({"behavior": "deny", "message": message}))
    }

    fn permission(&mut self, line: &Value, guard: &FolderGuard) -> Vec<Effect> {
        let Some(id) = line["request_id"].as_str() else {
            return Vec::new();
        };
        let request = &line["request"];
        let input = &request["input"];
        if request["subtype"] == "mcp_message" {
            let Some(tool) = &mut self.commands else {
                return vec![Self::decline(id, "This action is not available here.")];
            };
            return vec![tool.message(id, &request["server_name"], &request["message"])];
        }
        if request["subtype"] == "can_use_tool" && request["tool_name"] == TOOL {
            return self.command_question(id, input);
        }
        let writes = matches!(request["tool_name"].as_str(), Some("Write" | "Edit"));
        if request["subtype"] != "can_use_tool" || !writes {
            return vec![Self::decline(id, "This action is not available here.")];
        }
        let checked = input["file_path"].as_str().map(|path| guard.writable(path));
        let Some(Ok(path)) = checked else {
            return vec![Self::decline(
                id,
                "This path is outside the allowed folder or protected.",
            )];
        };
        let detail = input["content"]
            .as_str()
            .or_else(|| input["new_string"].as_str());
        self.questions.insert(id.to_owned(), input.clone());
        vec![Effect::Ask {
            id: id.to_owned(),
            action: "write",
            paths: vec![path],
            detail: clip(detail.unwrap_or_default(), MAX_DETAIL),
        }]
    }

    /// The whole command is the question; what cannot be shown is refused.
    fn command_question(&mut self, id: &str, input: &Value) -> Vec<Effect> {
        let command = self
            .commands
            .as_ref()
            .and_then(|_| CommandTool::question(input));
        let Some(command) = command else {
            return vec![Self::decline(
                id,
                "Only a readable command of at most 4000 characters can be shown to the user.",
            )];
        };
        self.questions.insert(id.to_owned(), input.clone());
        vec![Effect::Ask {
            id: id.to_owned(),
            action: "run",
            paths: Vec::new(),
            detail: command,
        }]
    }

    fn stream(&mut self, event: &Value) -> Vec<Effect> {
        let mut effects = Vec::new();
        if event["type"] == "message_start" {
            let model = event["message"]["model"].as_str().unwrap_or_default();
            if !model.is_empty() && model != self.model {
                self.model = model.to_owned();
                effects.push(Effect::Event(AgentEvent::Model {
                    model: clip(model, 200),
                }));
            }
            self.message = event["message"]["id"]
                .as_str()
                .unwrap_or_default()
                .to_owned();
        }
        let delta = &event["delta"];
        if event["type"] != "content_block_delta" || delta["type"] != "text_delta" {
            return effects;
        }
        if let Some(text) = delta["text"].as_str().filter(|t| !t.is_empty()) {
            effects.push(Effect::Event(AgentEvent::Text {
                item: format!("{}:{}", self.message, event["index"]),
                text: text.to_owned(),
            }));
        }
        effects
    }

    fn step(item: &str, tool: &str, target: &str, state: StepState) -> Effect {
        Effect::Event(AgentEvent::Step {
            item: item.to_owned(),
            tool: tool.to_owned(),
            target: target.to_owned(),
            state,
        })
    }

    fn tools_started(&mut self, line: &Value, guard: &FolderGuard) -> Vec<Effect> {
        let mut effects = Vec::new();
        for block in blocks(line).filter(|b| b["type"] == "tool_use") {
            let (Some(id), Some(tool)) = (block["id"].as_str(), block["name"].as_str()) else {
                continue;
            };
            let input = &block["input"];
            let tool = if tool == TOOL { "command" } else { tool };
            let target = ["command", "file_path", "path", "pattern"]
                .iter()
                .find_map(|key| input[*key].as_str())
                .unwrap_or_default();
            let root = guard.root().to_string_lossy();
            let target = target
                .strip_prefix(&*root)
                .map_or(target, |t| t.trim_start_matches('/'));
            let target = clip(target, 500);
            effects.push(Self::step(id, tool, &target, StepState::Running));
            self.steps.insert(id.to_owned(), (tool.to_owned(), target));
        }
        effects
    }

    fn tools_finished(&mut self, line: &Value) -> Vec<Effect> {
        let declined = |id: &str| {
            line["tool_result_meta"].as_array().is_some_and(|rows| {
                rows.iter()
                    .any(|r| r["id"] == id && r["permission_decision"]["decision"] == "reject")
            })
        };
        let mut effects = Vec::new();
        for block in blocks(line).filter(|b| b["type"] == "tool_result") {
            let Some(id) = block["tool_use_id"].as_str() else {
                continue;
            };
            let Some((tool, target)) = self.steps.remove(id) else {
                continue;
            };
            let state = if block["is_error"] != true {
                StepState::Completed
            } else if declined(id) {
                StepState::Declined
            } else {
                StepState::Failed
            };
            effects.push(Self::step(id, &tool, &target, state));
        }
        effects
    }

    fn ended(&mut self, line: &Value) -> Vec<Effect> {
        if let Some(tool) = &mut self.commands {
            tool.forget();
        }
        let limit = self.limit.take();
        let status = line["api_error_status"].as_u64();
        let outcome = if std::mem::take(&mut self.interrupted) {
            TurnOutcome::Stopped
        } else if line["is_error"] != true {
            TurnOutcome::Completed
        } else if limit.is_some() {
            TurnOutcome::UsageLimit
        } else if status == Some(401) || line["api_error_type"] == "authentication_error" {
            TurnOutcome::SignedOut
        } else if matches!(status, Some(429 | 529)) {
            TurnOutcome::RateLimited
        } else {
            TurnOutcome::Failed
        };
        let silent = matches!(outcome, TurnOutcome::Completed | TurnOutcome::Stopped);
        let message = line["result"]
            .as_str()
            .filter(|_| !silent)
            .map(|m| clip(m, MAX_DETAIL));
        let resets_at = limit
            .flatten()
            .filter(|_| outcome == TurnOutcome::UsageLimit);
        vec![Effect::TurnEnded {
            outcome,
            message,
            resets_at,
        }]
    }
}

/// Content blocks of an assistant or user line.
fn blocks(line: &Value) -> impl Iterator<Item = &Value> {
    line["message"]["content"].as_array().into_iter().flatten()
}

impl AgentAdapter for ClaudeAdapter {
    fn arguments(&self, launch: &Launch<'_>) -> Vec<OsString> {
        // `//` starts an absolute path in Claude Code's permission rules.
        let deny: Vec<String> = launch
            .guard
            .private()
            .iter()
            .flat_map(|path| {
                let path = path.to_string_lossy().trim_start_matches('/').to_owned();
                ["Read", "Edit"]
                    .map(|tool| [format!("{tool}(//{path})"), format!("{tool}(//{path}/**)")])
            })
            .flatten()
            .collect();
        let settings = json!({"permissions": {"deny": deny}}).to_string();
        let mut arguments: Vec<OsString> = [
            "-p",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--verbose",
            "--include-partial-messages",
            "--permission-prompt-tool",
            "stdio",
            "--permission-mode",
            "manual",
            "--restricted",
            "--strict-mcp-config",
            "--tools",
            TOOLS,
            "--settings",
            &settings,
        ]
        .into_iter()
        .map(OsString::from)
        .collect();
        if launch.commands {
            arguments.extend(["--mcp-config".into(), CommandTool::server_config().into()]);
        }
        let mut told = openmates_answer_picture::instruction_in_answer();
        if !launch.commands {
            told = format!("{NO_COMMANDS}\n\n{told}");
        }
        arguments.extend(["--append-system-prompt".into(), told.into()]);
        if let Some(session) = launch.resume {
            arguments.extend(["--resume".into(), session.into()]);
        }
        arguments
    }

    fn opened(&mut self, launch: &Launch<'_>) -> Vec<Effect> {
        self.commands = launch.commands.then(CommandTool::default);
        Vec::new()
    }

    fn send(&mut self, text: &str) -> Vec<Effect> {
        self.limit = None;
        self.interrupted = false;
        vec![Effect::Write(json!({
            "type": "user",
            "message": {"role": "user", "content": [{"type": "text", "text": text}]},
        }))]
    }

    fn incoming(&mut self, line: &Value, guard: &FolderGuard) -> Vec<Effect> {
        // Only the run's own conversation is shown.
        if !line["parent_tool_use_id"].is_null() {
            return Vec::new();
        }
        match line["type"].as_str() {
            Some("system") if line["subtype"] == "init" => {
                let offered = self.commands.is_some();
                let servers = line["mcp_servers"]
                    .as_array()
                    .is_some_and(|servers| servers.iter().any(|s| !offered || s["name"] != SERVER));
                let allowed = |t: &Value| {
                    t.as_str()
                        .is_some_and(|t| TOOLS.split(',').any(|a| a == t) || (offered && t == TOOL))
                };
                let tools = line["tools"]
                    .as_array()
                    .is_some_and(|t| t.iter().all(allowed));
                if servers || !tools || line["permissionMode"] != "default" {
                    return vec![Effect::Abort("agent_limits_not_applied")];
                }
                match line["session_id"].as_str() {
                    Some(id) if self.session.as_deref() != Some(id) => {
                        self.session = Some(id.to_owned());
                        vec![Effect::Session(id.to_owned())]
                    }
                    _ => Vec::new(),
                }
            }
            Some("stream_event") => self.stream(&line["event"]),
            Some("assistant") => self.tools_started(line, guard),
            Some("user") => self.tools_finished(line),
            Some("control_request") => self.permission(line, guard),
            Some("control_cancel_request") => {
                let id = line["request_id"].as_str().unwrap_or_default();
                let running = self.commands.as_mut().and_then(|tool| tool.cancelled(id));
                match self.questions.remove(id) {
                    _ if running.is_some() => running.into_iter().collect(),
                    Some(_) => vec![Effect::Event(AgentEvent::Answered {
                        question: id.to_owned(),
                        allowed: false,
                    })],
                    None => Vec::new(),
                }
            }
            Some("rate_limit_event") => {
                let info = &line["rate_limit_info"];
                if info["status"] == "rejected" {
                    self.limit = Some(info["resetsAt"].as_i64());
                }
                Vec::new()
            }
            Some("result") => self.ended(line),
            _ => Vec::new(),
        }
    }

    fn decide(&mut self, id: &str, allow: bool) -> Vec<Effect> {
        match self.questions.remove(id) {
            Some(input) if allow => {
                // Only the command tool looks at this; a file input never
                // equals a command input.
                if let Some(tool) = &mut self.commands {
                    tool.allow(input.clone());
                }
                vec![Self::answer(
                    id,
                    json!({"behavior": "allow", "updatedInput": input}),
                )]
            }
            Some(_) => vec![Self::decline(id, "The user declined.")],
            None => Vec::new(),
        }
    }

    fn ran(&mut self, id: &str, end: &CommandEnd) -> Vec<Effect> {
        let tool = self.commands.as_mut();
        tool.and_then(|tool| tool.ran(id, end))
            .into_iter()
            .collect()
    }

    fn interrupt(&mut self) -> Vec<Effect> {
        if let Some(tool) = &mut self.commands {
            tool.forget();
        }
        self.interrupted = true;
        self.interrupts += 1;
        vec![Effect::Write(json!({
            "type": "control_request",
            "request_id": format!("openmates-stop-{}", self.interrupts),
            "request": {"subtype": "interrupt"},
        }))]
    }
}
