//! Codex adapter: sandbox setup, tool servers and permission requests.

use super::adapter::{AgentAdapter, Effect, Launch};
use super::codex::CodexAdapter;
use super::guard::FolderGuard;
use super::program::Program;
use crate::source_host::reads::HostRoot;
use serde_json::{Value, json};

fn opened(dir: &tempfile::TempDir) -> (CodexAdapter, FolderGuard, Value) {
    let root = dir.path().join("work");
    std::fs::create_dir_all(&root).expect("folder");
    std::fs::write(root.join(".env"), "x").expect("file");
    let host = HostRoot {
        root,
        state_dir: dir.path().join("state"),
        policy_source: None,
    };
    let guard = FolderGuard::new(&host).expect("guard");
    let program = Program {
        path: "/opt/codex".into(),
        prefix: Vec::new(),
    };
    let mut adapter = CodexAdapter::default();
    adapter.opened(&Launch {
        program: &program,
        guard: &guard,
        resume: None,
        commands: false,
    });
    adapter.incoming(&json!({"id": 1, "result": {}}), &guard);
    let config =
        json!({"id": 2, "result": {"config": {"mcp_servers": {"mine": {"command": "x"}}}}});
    let effects = adapter.incoming(&config, &guard);
    let [Effect::Write(start)] = &effects[..] else {
        panic!("one thread/start, got {effects:?}")
    };
    let start = start.clone();
    (adapter, guard, start)
}

#[test]
fn starts_read_only_without_network_escape_or_tool_servers() {
    let dir = tempfile::tempdir().expect("temp dir");
    let (_, guard, start) = opened(&dir);
    let params = &start["params"];
    assert_eq!(
        params["approvalPolicy"]["granular"]["sandbox_approval"],
        false
    );
    assert_eq!(params["config"]["mcp_servers"]["mine"]["enabled"], false);
    let profile = &params["config"]["permissions"]["openmates"];
    assert_eq!(profile["network"]["enabled"], false);
    assert_eq!(profile["filesystem"][":workspace_roots"]["."], "read");
    let private = guard.root().join(".env").to_string_lossy().into_owned();
    assert_eq!(profile["filesystem"][private], "deny");
}

#[test]
fn asks_only_for_plain_writes_inside_the_folder() {
    let dir = tempfile::tempdir().expect("temp dir");
    let (mut adapter, guard, _) = opened(&dir);
    let inside = guard.root().join("src").to_string_lossy().into_owned();
    let entry = |access: &str, path: Value| json!({"entries": [{"access": access, "path": path}]});
    let plain = |path: &str| json!({"type": "path", "path": path});
    let mut request = |files: Value, network: Value| {
        let params =
            json!({"itemId": "i", "permissions": {"fileSystem": files, "network": network}});
        adapter.incoming(
            &json!({"id": 7, "method": "item/permissions/requestApproval", "params": params}),
            &guard,
        )
    };
    assert!(
        matches!(&request(entry("write", plain(&inside)), Value::Null)[..], [Effect::Ask { paths, .. }] if paths == &["src"])
    );
    for (files, network) in [
        (entry("write", plain("/")), Value::Null),
        (
            entry("write", json!({"type": "glob_pattern", "pattern": "/**"})),
            Value::Null,
        ),
        (
            entry(
                "write",
                json!({"type": "special", "value": {"kind": "root"}}),
            ),
            Value::Null,
        ),
        (entry("read", plain("/etc")), Value::Null),
        (entry("write", plain(&inside)), json!({"enabled": true})),
        (json!({"write": [inside, "/etc"]}), Value::Null),
    ] {
        let effects = request(files.clone(), network);
        assert!(
            matches!(&effects[..], [Effect::Write(reply)] if reply["result"]["permissions"] == json!({})),
            "{files} gave {effects:?}"
        );
    }
}

#[test]
fn a_started_tool_server_or_a_token_request_is_refused() {
    let dir = tempfile::tempdir().expect("temp dir");
    let (mut adapter, guard, _) = opened(&dir);
    let status = json!({"method": "mcpServer/startupStatus/updated", "params": {"name": "mine"}});
    assert_eq!(
        adapter.incoming(&status, &guard),
        vec![Effect::Abort("agent_limits_not_applied")]
    );
    let token = json!({"id": 3, "method": "account/chatgptAuthTokens/refresh", "params": {}});
    let effects = adapter.incoming(&token, &guard);
    assert!(matches!(&effects[..], [Effect::Write(reply)] if reply["error"]["code"] == -32601));
}
