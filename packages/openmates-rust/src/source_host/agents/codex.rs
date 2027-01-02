//! Adapter for the installed Codex program through `codex app-server` (JSON-RPC
//! lines). The run starts read-only in the folder inside Codex's own sandbox;
//! to write, Codex asks for named paths, which the host checks before the user
//! sees the question. Invariants: leaving the sandbox is switched off (Codex's
//! usual "ask me" modes run an approved command without any sandbox), network
//! is off, and the user's own tool servers, which run outside the sandbox, are
//! switched off by name. Checked against codex-cli 0.178.0.
//! spec: specifications/features/projects `projects.local-agents.events`.

use super::adapter::{AgentAdapter, Effect, Launch, clip};
use super::guard::FolderGuard;
use crate::local_agents::{AgentEvent, StepState, TurnOutcome};
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::ffi::OsString;

const INITIALIZE: u64 = 1;
const READ_CONFIG: u64 = 2;
const OPEN_THREAD: u64 = 3;
const FIRST_FREE_ID: u64 = 10;
const MAX_DETAIL: usize = 4_000;
/// Name of the permission profile handed to Codex.
const PROFILE: &str = "openmates";

/// Translator state of one Codex process.
#[derive(Default)]
pub(super) struct CodexAdapter {
    next_id: u64,
    thread: Option<String>,
    turn: Option<String>,
    /// Text waiting until the thread is open.
    waiting: Option<String>,
    /// Stop was asked before Codex named the turn.
    stop_wanted: bool,
    /// `thread/start` or `thread/resume` parameters, completed by the config.
    open: Value,
    resume: bool,
    /// Question id to the JSON-RPC id and the exact permissions to grant.
    questions: HashMap<String, (Value, Value)>,
}

impl CodexAdapter {
    fn call(id: u64, method: &str, params: Value) -> Effect {
        Effect::Write(json!({"id": id, "method": method, "params": params}))
    }

    fn fresh_id(&mut self) -> u64 {
        self.next_id = self.next_id.max(FIRST_FREE_ID) + 1;
        self.next_id
    }

    fn start_turn(&mut self, thread: &str, text: &str) -> Effect {
        let id = self.fresh_id();
        let params = json!({"threadId": thread, "input": [{"type": "text", "text": text}]});
        Self::call(id, "turn/start", params)
    }

    fn failed(message: &Value) -> Vec<Effect> {
        vec![Effect::TurnEnded {
            outcome: TurnOutcome::Failed,
            message: message.as_str().map(|m| clip(m, MAX_DETAIL)),
            resets_at: None,
        }]
    }

    fn response(&mut self, id: u64, line: &Value) -> Vec<Effect> {
        if !line["error"].is_null() {
            return Self::failed(&line["error"]["message"]);
        }
        let result = &line["result"];
        match id {
            INITIALIZE => vec![
                Effect::Write(json!({"method": "initialized"})),
                Self::call(
                    READ_CONFIG,
                    "config/read",
                    json!({"includeLayers": false, "cwd": self.open["cwd"]}),
                ),
            ],
            READ_CONFIG => {
                if !result["config"].is_object() {
                    return vec![Effect::Abort("agent_limits_not_applied")];
                }
                let mut off = Map::new();
                for name in result["config"]["mcp_servers"]
                    .as_object()
                    .into_iter()
                    .flat_map(Map::keys)
                {
                    off.insert(name.clone(), json!({"enabled": false}));
                }
                self.open["config"]["mcp_servers"] = Value::Object(off);
                let method = if self.resume {
                    "thread/resume"
                } else {
                    "thread/start"
                };
                vec![Self::call(OPEN_THREAD, method, self.open.clone())]
            }
            OPEN_THREAD => {
                let Some(thread) = result["thread"]["id"].as_str().map(str::to_owned) else {
                    return vec![Effect::Abort("agent_protocol_error")];
                };
                self.thread = Some(thread.clone());
                let mut effects = vec![Effect::Session(thread.clone())];
                if let Some(model) = result["model"].as_str().filter(|m| !m.is_empty()) {
                    effects.push(Effect::Event(AgentEvent::Model {
                        model: clip(model, 200),
                    }));
                }
                if let Some(text) = self.waiting.take() {
                    effects.push(self.start_turn(&thread, &text));
                }
                effects
            }
            _ => Vec::new(),
        }
    }

    /// A permission request names paths; everything that is not a plain write
    /// inside the folder is declined without asking.
    fn permissions(&mut self, rpc: &Value, params: &Value, guard: &FolderGuard) -> Vec<Effect> {
        let decline = || {
            vec![Effect::Write(
                json!({"id": rpc, "result": {"permissions": {}, "scope": "turn"}}),
            )]
        };
        let wanted = &params["permissions"];
        let files = &wanted["fileSystem"];
        if wanted["network"]["enabled"] == true {
            return decline();
        }
        let mut paths = Vec::new();
        for entry in files["entries"].as_array().into_iter().flatten() {
            if entry["access"] == "read" && entry["path"]["type"] == "path" {
                // Reading inside the folder is already allowed; outside it is not granted.
                continue;
            }
            match entry["path"]["path"].as_str() {
                Some(path) if entry["access"] == "write" && entry["path"]["type"] == "path" => {
                    paths.push(path.to_owned());
                }
                _ => return decline(),
            }
        }
        for path in files["write"].as_array().into_iter().flatten() {
            match path.as_str() {
                Some(path) if !paths.iter().any(|p| p == path) => paths.push(path.to_owned()),
                Some(_) => {}
                None => return decline(),
            }
        }
        let Ok(relative) = paths
            .iter()
            .map(|p| guard.writable(p))
            .collect::<Result<Vec<_>, _>>()
        else {
            return decline();
        };
        if relative.is_empty() {
            return decline();
        }
        let granted: Vec<_> = relative.iter().map(|p| guard.absolute(p)).collect();
        let id = params["itemId"]
            .as_str()
            .map_or_else(|| rpc.to_string(), str::to_owned);
        self.questions.insert(
            id.clone(),
            (rpc.clone(), json!({"fileSystem": {"write": granted}})),
        );
        vec![Effect::Ask {
            id,
            action: "write",
            paths: relative,
            detail: clip(params["reason"].as_str().unwrap_or_default(), MAX_DETAIL),
        }]
    }

    fn server_request(
        &mut self,
        rpc: &Value,
        method: &str,
        params: &Value,
        guard: &FolderGuard,
    ) -> Vec<Effect> {
        let reply = |result: Value| vec![Effect::Write(json!({"id": rpc, "result": result}))];
        match method {
            "item/permissions/requestApproval" => self.permissions(rpc, params, guard),
            // Never expected in this setup. A yes would run outside the sandbox.
            "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => {
                reply(json!({"decision": "decline"}))
            }
            "mcpServer/elicitation/request" => reply(json!({"action": "decline"})),
            // Includes sign-in token requests: OpenMates never handles them.
            _ => vec![Effect::Write(json!({
                "id": rpc,
                "error": {"code": -32601, "message": "Not available through OpenMates"},
            }))],
        }
    }

    fn step(item: &Value, finished: bool) -> Vec<Effect> {
        let (tool, target) = match item["type"].as_str() {
            Some("commandExecution") => {
                let shown = item["commandActions"][0]["command"]
                    .as_str()
                    .or(item["command"].as_str());
                ("command", shown.unwrap_or_default().to_owned())
            }
            Some("fileChange") => {
                let paths = item["changes"].as_array().into_iter().flatten();
                (
                    "edit",
                    paths
                        .filter_map(|c| c["path"].as_str())
                        .collect::<Vec<_>>()
                        .join(", "),
                )
            }
            Some("webSearch") => (
                "search",
                item["query"].as_str().unwrap_or_default().to_owned(),
            ),
            _ => return Vec::new(),
        };
        let state = match item["status"].as_str() {
            _ if !finished => StepState::Running,
            Some("failed") => StepState::Failed,
            Some("declined") => StepState::Declined,
            _ => StepState::Completed,
        };
        vec![Effect::Event(AgentEvent::Step {
            item: item["id"].as_str().unwrap_or_default().to_owned(),
            tool: tool.to_owned(),
            target: clip(&target, 500),
            state,
        })]
    }

    fn turn_ended(&mut self, turn: &Value) -> Vec<Effect> {
        self.turn = None;
        self.stop_wanted = false;
        let error = &turn["error"];
        let code = error["codexErrorInfo"].as_str().unwrap_or_default();
        let outcome = match (turn["status"].as_str(), code) {
            (Some("completed"), _) => TurnOutcome::Completed,
            (Some("interrupted"), _) => TurnOutcome::Stopped,
            (_, "usageLimitExceeded") => TurnOutcome::UsageLimit,
            (_, "rateLimitExceeded" | "serverOverloaded") => TurnOutcome::RateLimited,
            (_, "unauthorized") => TurnOutcome::SignedOut,
            _ => TurnOutcome::Failed,
        };
        // Codex puts the reset time into its message text only.
        let message = error["message"].as_str().map(|m| clip(m, MAX_DETAIL));
        vec![Effect::TurnEnded {
            outcome,
            message,
            resets_at: None,
        }]
    }
}

impl AgentAdapter for CodexAdapter {
    fn arguments(&self, _launch: &Launch<'_>) -> Vec<OsString> {
        vec!["app-server".into()]
    }

    fn opened(&mut self, launch: &Launch<'_>) -> Vec<Effect> {
        let mut files = Map::new();
        files.insert(":minimal".into(), json!("read"));
        let install = launch.program.install_location();
        files.insert(install.to_string_lossy().into_owned(), json!("read"));
        files.insert(":workspace_roots".into(), json!({".": "read"}));
        for path in launch.guard.private() {
            files.insert(path.to_string_lossy().into_owned(), json!("deny"));
        }
        self.open = json!({
            "cwd": launch.guard.root(),
            "developerInstructions": openmates_answer_picture::instruction_in_answer(),
            "approvalPolicy": {"granular": {
                "sandbox_approval": false, "rules": false, "skill_approval": false,
                "request_permissions": true, "mcp_elicitations": false,
            }},
            "config": {
                "default_permissions": PROFILE,
                "permissions": {PROFILE: {"filesystem": files, "network": {"enabled": false}}},
                "web_search": "disabled",
                "features": {
                    "exec_permission_approvals": true, "request_permissions_tool": true,
                    "apps": false, "plugins": false,
                },
            },
        });
        if let Some(thread) = launch.resume {
            self.resume = true;
            self.open["threadId"] = json!(thread);
        }
        vec![Self::call(
            INITIALIZE,
            "initialize",
            json!({
                "clientInfo": {"name": "openmates", "title": "OpenMates", "version": env!("CARGO_PKG_VERSION")},
                "capabilities": {"experimentalApi": true},
            }),
        )]
    }

    fn send(&mut self, text: &str) -> Vec<Effect> {
        self.stop_wanted = false;
        match self.thread.clone() {
            Some(thread) => vec![self.start_turn(&thread, text)],
            None => {
                self.waiting = Some(text.to_owned());
                Vec::new()
            }
        }
    }

    fn incoming(&mut self, line: &Value, guard: &FolderGuard) -> Vec<Effect> {
        let params = &line["params"];
        let Some(method) = line["method"].as_str() else {
            return line["id"]
                .as_u64()
                .map_or_else(Vec::new, |id| self.response(id, line));
        };
        if !line["id"].is_null() {
            return self.server_request(&line["id"], method, params, guard);
        }
        // Another thread would be a sub-agent; only the run itself is shown.
        if let (Some(own), Some(thread)) = (&self.thread, params["threadId"].as_str())
            && own != thread
        {
            return Vec::new();
        }
        match method {
            "mcpServer/startupStatus/updated" => vec![Effect::Abort("agent_limits_not_applied")],
            "turn/started" => {
                self.turn = params["turn"]["id"].as_str().map(str::to_owned);
                if std::mem::take(&mut self.stop_wanted) {
                    self.interrupt()
                } else {
                    Vec::new()
                }
            }
            "item/agentMessage/delta" => match params["delta"].as_str() {
                Some(text) if !text.is_empty() => vec![Effect::Event(AgentEvent::Text {
                    item: params["itemId"].as_str().unwrap_or_default().to_owned(),
                    text: text.to_owned(),
                })],
                _ => Vec::new(),
            },
            "item/started" => Self::step(&params["item"], false),
            "item/completed" => Self::step(&params["item"], true),
            "turn/completed" => self.turn_ended(&params["turn"]),
            _ => Vec::new(),
        }
    }

    fn decide(&mut self, id: &str, allow: bool) -> Vec<Effect> {
        let Some((rpc, granted)) = self.questions.remove(id) else {
            return Vec::new();
        };
        let permissions = if allow { granted } else { json!({}) };
        vec![Effect::Write(
            json!({"id": rpc, "result": {"permissions": permissions, "scope": "turn"}}),
        )]
    }

    fn interrupt(&mut self) -> Vec<Effect> {
        let (Some(thread), Some(turn)) = (self.thread.clone(), self.turn.clone()) else {
            self.stop_wanted = true;
            return Vec::new();
        };
        let id = self.fresh_id();
        vec![Self::call(
            id,
            "turn/interrupt",
            json!({"threadId": thread, "turnId": turn}),
        )]
    }
}
