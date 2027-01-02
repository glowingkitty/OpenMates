//! Claude Code adapter: start arguments, fail-closed checks and the command tool.

use super::adapter::{AgentAdapter, Effect, Launch};
use super::claude::ClaudeAdapter;
use super::claude_tool::TOOL;
use super::guard::FolderGuard;
use super::program::Program;
use crate::source_host::reads::HostRoot;
use serde_json::{Value, json};

fn guard(dir: &tempfile::TempDir) -> FolderGuard {
    let root = dir.path().join("work");
    std::fs::create_dir_all(&root).expect("folder");
    std::fs::write(root.join(".env"), "x").expect("file");
    FolderGuard::new(&HostRoot {
        root,
        state_dir: dir.path().join("state"),
        policy_source: None,
    })
    .expect("guard")
}

#[test]
fn starts_restricted_with_private_files_denied_and_no_skip_mode() {
    let dir = tempfile::tempdir().expect("temp dir");
    let guard = guard(&dir);
    let program = Program {
        path: "claude".into(),
        prefix: Vec::new(),
    };
    let arguments = ClaudeAdapter::default().arguments(&Launch {
        program: &program,
        guard: &guard,
        resume: Some("s1"),
        commands: false,
    });
    let line: Vec<_> = arguments
        .iter()
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    let line = line.join(" ");
    for needed in [
        "--restricted",
        "--strict-mcp-config",
        "--permission-mode manual",
        "/.env)",
        "--resume s1",
    ] {
        assert!(line.contains(needed), "{needed} missing in {line}");
    }
    for forbidden in [
        "dangerously",
        "bypass",
        "acceptEdits",
        "Bash",
        "--mcp-config",
    ] {
        assert!(!line.contains(forbidden), "{forbidden}");
    }
}

#[test]
fn ends_the_run_when_its_limits_were_not_applied() {
    let dir = tempfile::tempdir().expect("temp dir");
    let guard = guard(&dir);
    let init = |tools: &[&str], mode: &str| {
        json!({
            "type": "system", "subtype": "init", "session_id": "s", "tools": tools,
            "mcp_servers": [], "permissionMode": mode,
        })
    };
    let run = |line| ClaudeAdapter::default().incoming(&line, &guard);
    assert_eq!(
        run(init(&["Read"], "default")),
        vec![Effect::Session("s".into())]
    );
    for line in [
        init(&["Read", "Bash"], "default"),
        init(&["Read", TOOL], "default"),
        init(&["Read"], "bypassPermissions"),
    ] {
        assert_eq!(run(line), vec![Effect::Abort("agent_limits_not_applied")]);
    }
}

fn with_commands(guard: &FolderGuard) -> ClaudeAdapter {
    let program = Program {
        path: "claude".into(),
        prefix: Vec::new(),
    };
    let launch = Launch {
        program: &program,
        guard,
        resume: None,
        commands: true,
    };
    let mut adapter = ClaudeAdapter::default();
    assert!(
        adapter
            .arguments(&launch)
            .contains(&"--mcp-config".to_owned().into())
    );
    adapter.opened(&launch);
    adapter
}

fn wish(id: &str, input: Value) -> Value {
    json!({
        "type": "control_request", "request_id": id,
        "request": {"subtype": "can_use_tool", "tool_name": TOOL, "input": input},
    })
}

fn call(id: &str, input: Value) -> Value {
    json!({
        "type": "control_request", "request_id": id,
        "request": {
            "subtype": "mcp_message", "server_name": "openmates",
            "message": {
                "jsonrpc": "2.0", "id": 4, "method": "tools/call",
                "params": {"name": "run_command", "arguments": input},
            },
        },
    })
}

fn runs(effects: &[Effect]) -> bool {
    effects.iter().any(|e| matches!(e, Effect::Run { .. }))
}

#[test]
fn accepts_only_its_own_tool_server_when_commands_are_offered() {
    let dir = tempfile::tempdir().expect("temp dir");
    let guard = guard(&dir);
    for (server, fine) in [("openmates", true), ("other", false)] {
        let line = json!({
            "type": "system", "subtype": "init", "session_id": "s", "tools": ["Read", TOOL],
            "mcp_servers": [{"name": server}], "permissionMode": "default",
        });
        let effects = with_commands(&guard).incoming(&line, &guard);
        assert_eq!(effects == [Effect::Session("s".into())], fine, "{server}");
    }
}

#[test]
fn a_yes_runs_exactly_the_shown_command_and_only_once() {
    let dir = tempfile::tempdir().expect("temp dir");
    let guard = guard(&dir);
    let mut adapter = with_commands(&guard);
    let input = json!({"command": "npm test"});
    assert!(!runs(&adapter.incoming(&call("a", input.clone()), &guard)));
    let asked = adapter.incoming(&wish("q", input.clone()), &guard);
    assert!(
        matches!(&asked[..], [Effect::Ask { action: "run", detail, .. }] if detail == "npm test")
    );
    adapter.decide("q", true);
    let other = json!({"command": "npm test; id"});
    assert!(!runs(&adapter.incoming(&call("b", other), &guard)));
    assert!(runs(&adapter.incoming(&call("c", input.clone()), &guard)));
    assert!(!runs(&adapter.incoming(&call("d", input), &guard)));
}

#[test]
fn a_no_and_a_stop_leave_nothing_to_run() {
    let dir = tempfile::tempdir().expect("temp dir");
    let guard = guard(&dir);
    let mut adapter = with_commands(&guard);
    let input = json!({"command": "ls"});
    adapter.incoming(&wish("q1", input.clone()), &guard);
    adapter.decide("q1", false);
    assert!(!runs(&adapter.incoming(&call("a", input.clone()), &guard)));
    adapter.incoming(&wish("q2", input.clone()), &guard);
    adapter.decide("q2", true);
    adapter.interrupt();
    assert!(!runs(&adapter.incoming(&call("b", input), &guard)));
}

#[test]
fn a_command_that_cannot_be_shown_honestly_is_never_asked() {
    let dir = tempfile::tempdir().expect("temp dir");
    let guard = guard(&dir);
    for input in [
        json!({"command": "ls \u{202e}gnp"}),
        json!({"command": "ls\rrm x"}),
        json!({"command": "\u{1b}[8mls"}),
        json!({"command": "a".repeat(4_001)}),
        json!({"command": "  "}),
        json!({"command": "ls", "cwd": "/"}),
        json!({}),
    ] {
        let effects = with_commands(&guard).incoming(&wish("q", input.clone()), &guard);
        assert!(matches!(&effects[..], [Effect::Write(_)]), "{input}");
    }
}
