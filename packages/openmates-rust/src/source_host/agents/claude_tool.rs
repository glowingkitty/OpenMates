//! The one command tool OpenMates offers to Claude Code, spoken over the same
//! JSON lines as everything else (Claude Code calls it a tool server of its
//! host). Claude Code's own shell stays off because it has no sandbox the host
//! could rely on. Invariant: a call runs only if the user said yes to exactly
//! its input, and each yes counts once. Checked against Claude Code 2.1.348.
//! spec: specifications/features/projects `projects.local-agents.commands`.

use super::adapter::Effect;
use super::commands::{CommandEnd, can_be_shown};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::time::Duration;

/// Name of the tool server.
pub(super) const SERVER: &str = "openmates";
/// Name of the tool as Claude Code lists it.
pub(super) const TOOL: &str = "mcp__openmates__run_command";
const DEFAULT_SECONDS: u64 = 120;
const MAX_SECONDS: u64 = 600;
const DESCRIPTION: &str = "Run one shell command (/bin/sh) in the project folder. The user sees \
the exact command and has to allow it every time, so combine steps that belong together and keep \
it readable. It runs in a sandbox: only the project folder can be written, private files such as \
.env look empty, Git data is read-only, and there is no network. Everything the command started \
ends with it: a server can only be reached from within the same command, so tell the user how to \
start the finished program themselves.";

/// State of the tool in one Claude Code process.
#[derive(Default)]
pub(super) struct CommandTool {
    /// Inputs with a yes that did not run yet.
    allowed: Vec<Value>,
    /// Running calls: request id to the id inside the tool protocol.
    calls: HashMap<String, Value>,
}

/// Command and time limit of a tool input; nothing else may be in it, because
/// the question shows nothing else.
fn parse(input: &Value) -> Option<(String, Duration)> {
    let fields = input.as_object()?;
    if fields
        .keys()
        .any(|key| !matches!(key.as_str(), "command" | "timeout_seconds"))
    {
        return None;
    }
    let command = input["command"].as_str().filter(|c| can_be_shown(c))?;
    let seconds = match fields.get("timeout_seconds") {
        None => DEFAULT_SECONDS,
        Some(value) => value.as_u64()?.clamp(1, MAX_SECONDS),
    };
    Some((command.to_owned(), Duration::from_secs(seconds)))
}

fn reply(request: &str, id: &Value, result: Value) -> Effect {
    let message = if id.is_null() {
        // A notification has no answer, but the line itself needs one.
        json!({"jsonrpc": "2.0", "id": 0, "result": {}})
    } else {
        json!({"jsonrpc": "2.0", "id": id, "result": result})
    };
    Effect::Write(json!({
        "type": "control_response",
        "response": {
            "subtype": "success", "request_id": request, "response": {"mcp_response": message},
        },
    }))
}

fn outcome(text: &str, failed: bool) -> Value {
    json!({"content": [{"type": "text", "text": text}], "isError": failed})
}

impl CommandTool {
    /// The value of the start argument that names this tool server.
    pub(super) fn server_config() -> String {
        json!({"mcpServers": {SERVER: {"type": "sdk", "name": SERVER}}}).to_string()
    }

    /// The command to show in the question, or `None` when it cannot be judged.
    pub(super) fn question(input: &Value) -> Option<String> {
        parse(input).map(|(command, _)| command)
    }

    /// The user said yes to exactly this input.
    pub(super) fn allow(&mut self, input: Value) {
        self.allowed.push(input);
    }

    /// The turn is over or is being stopped: an unused yes is void.
    pub(super) fn forget(&mut self) {
        self.allowed.clear();
    }

    /// Answer one message of the tool protocol.
    pub(super) fn message(&mut self, request: &str, server: &Value, message: &Value) -> Effect {
        let id = &message["id"];
        if server != SERVER {
            return reply(request, id, outcome("Unknown tool server.", true));
        }
        match message["method"].as_str() {
            Some("initialize") => reply(
                request,
                id,
                json!({
                    "protocolVersion": message["params"]["protocolVersion"],
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": SERVER, "version": env!("CARGO_PKG_VERSION")},
                }),
            ),
            Some("tools/list") => reply(
                request,
                id,
                json!({"tools": [{
                    "name": "run_command",
                    "description": DESCRIPTION,
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "command": {"type": "string", "description": "The shell command"},
                            "timeout_seconds": {
                                "type": "integer", "minimum": 1, "maximum": MAX_SECONDS,
                                "description": "Time limit, 120 without a value",
                            },
                        },
                        "required": ["command"],
                        "additionalProperties": false,
                    },
                }]}),
            ),
            Some("tools/call") => self.call(request, id, &message["params"]),
            _ => reply(request, id, json!({})),
        }
    }

    fn call(&mut self, request: &str, id: &Value, params: &Value) -> Effect {
        let input = &params["arguments"];
        let allowed = self.allowed.iter().position(|a| a == input);
        let (Some(index), Some((command, limit)), "run_command") = (
            allowed,
            parse(input),
            params["name"].as_str().unwrap_or_default(),
        ) else {
            return reply(
                request,
                id,
                outcome("The user did not allow this command.", true),
            );
        };
        self.allowed.remove(index);
        self.calls.insert(request.to_owned(), id.clone());
        Effect::Run {
            id: request.to_owned(),
            command,
            limit,
        }
    }

    /// Claude Code no longer waits for `request`.
    pub(super) fn cancelled(&mut self, request: &str) -> Option<Effect> {
        self.calls
            .remove(request)
            .map(|_| Effect::CancelRun(request.to_owned()))
    }

    /// Hand the result of a command back.
    pub(super) fn ran(&mut self, request: &str, end: &CommandEnd) -> Option<Effect> {
        let id = self.calls.remove(request)?;
        Some(reply(request, &id, outcome(&end.text, end.failed)))
    }
}
