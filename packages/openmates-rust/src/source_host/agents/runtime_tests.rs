//! Agent runs end to end against the fake agent programs, for both agents.

use super::program::Program;
use super::runtime::{AgentRuntime, Reply, RunScope};
use crate::local_agents::AgentKind;
use crate::source_host::command_sandbox::{Sandbox, SandboxTier};
use crate::source_host::reads::HostRoot;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const BOTH: [AgentKind; 2] = [AgentKind::Claude, AgentKind::Codex];

struct Bench {
    runtime: AgentRuntime,
    host: HostRoot,
    scope: RunScope,
    after: u64,
    commands: u32,
    _dir: tempfile::TempDir,
}

impl Bench {
    fn new(kind: AgentKind) -> Self {
        let dir = tempfile::tempdir().expect("temp dir");
        let root = dir.path().join("work");
        std::fs::create_dir_all(root.join(".git/hooks")).expect("folder");
        std::fs::create_dir(dir.path().join("state")).expect("state");
        std::fs::write(root.join(".env"), "SECRET=1").expect("private file");
        let name = if kind == AgentKind::Claude {
            "claude"
        } else {
            "codex"
        };
        let script = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/fake-agents")
            .join(name);
        let program = Program {
            path: PathBuf::from("/bin/sh"),
            prefix: vec![script.into()],
        };
        let state = dir.path().join("state");
        Self {
            runtime: AgentRuntime::with_program(kind, program, &state),
            host: HostRoot {
                root,
                state_dir: state,
                policy_source: None,
            },
            scope: RunScope {
                project: "p".into(),
                source: "s".into(),
            },
            after: 0,
            commands: 0,
            _dir: dir,
        }
    }

    /// Claude with the command tool, through a stand-in for the sandbox.
    fn with_commands() -> Self {
        let mut bench = Self::new(AgentKind::Claude);
        // Not a repository Git can read; commands are refused in such a folder.
        std::fs::remove_dir_all(bench.host.root.join(".git")).expect("plain folder");
        let runtime = std::mem::take(&mut bench.runtime);
        bench.runtime = runtime.with_sandbox(Sandbox {
            tier: SandboxTier::Bubblewrap,
            executable: Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("tests/fixtures/fake-agents/no-sandbox"),
        });
        bench
    }

    fn answer(&mut self, allow: bool) {
        let events = self.until(|e| e["kind"] == "question");
        let question = last(&events)["question"].clone();
        self.command(json!({"action": "answer", "question": question, "allow": allow}))
            .expect("answer");
    }

    fn command(&mut self, mut arguments: Value) -> Result<Value, &'static str> {
        self.commands += 1;
        arguments["run_id"] = json!("run");
        arguments["command_id"] = json!(format!("c{}", self.commands));
        self.runtime
            .command(&self.scope, &self.host, &arguments)
            .map_err(|e| e.code)
    }

    fn start(&mut self, kind: AgentKind, text: &str) {
        self.command(json!({"action": "start", "agent": kind, "text": text}))
            .expect("start");
    }

    /// Read events until one matches; returns all of them.
    fn until(&mut self, wanted: impl Fn(&Value) -> bool) -> Vec<Value> {
        let deadline = Instant::now() + Duration::from_secs(20);
        let mut all = Vec::new();
        loop {
            self.runtime.tick();
            let arguments = json!({"run_id": "run", "after": self.after});
            if let Reply::Now(answer) = self.runtime.events(&self.scope, &arguments) {
                let answer = answer.expect("read");
                self.after = answer["next"].as_u64().expect("cursor");
                let events = answer["events"].as_array().expect("events").clone();
                let found = events.iter().any(&wanted);
                all.extend(events);
                if found {
                    return all;
                }
            }
            assert!(Instant::now() < deadline, "not seen in {all:#?}");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    fn ended(&mut self) -> Vec<Value> {
        self.until(|e| e["kind"] == "ended")
    }
}

fn text(events: &[Value]) -> String {
    events
        .iter()
        .filter(|e| e["kind"] == "text")
        .filter_map(|e| e["text"].as_str())
        .collect()
}

fn last(events: &[Value]) -> &Value {
    events.last().expect("an event")
}

#[test]
fn streams_text_and_continues_the_same_session() {
    for kind in BOTH {
        let mut bench = Bench::new(kind);
        bench.start(kind, "hi");
        let events = bench.ended();
        assert!(
            events.iter().filter(|e| e["kind"] == "text").count() > 3,
            "{kind:?} streams pieces"
        );
        assert!(text(&events).contains("Turn 1, continued: no"));
        bench
            .command(json!({"action": "send", "text": "again"}))
            .expect("send");
        assert!(
            text(&bench.ended()).contains("Turn 2"),
            "{kind:?} keeps its process"
        );
    }
}

#[test]
fn a_crashed_program_ends_the_turn_and_resumes_on_the_next_message() {
    for kind in BOTH {
        let mut bench = Bench::new(kind);
        bench.start(kind, "crash");
        assert_eq!(last(&bench.ended())["outcome"], "failed");
        bench
            .command(json!({"action": "send", "text": "again"}))
            .expect("send");
        assert!(text(&bench.ended()).contains("continued: yes"), "{kind:?}");
    }
}

#[test]
fn writes_only_after_the_user_said_yes() {
    for kind in BOTH {
        for allow in [false, true] {
            let mut bench = Bench::new(kind);
            let file = bench.host.root.join("hello.txt");
            bench.start(kind, "write a file");
            let events = bench.until(|e| e["kind"] == "question");
            let question = events
                .iter()
                .find(|e| e["kind"] == "question")
                .expect("question")
                .clone();
            assert!(!file.exists(), "{kind:?} waits for the answer");
            let answer =
                json!({"action": "answer", "question": question["question"], "allow": allow});
            bench.command(answer.clone()).expect("answer");
            bench.ended();
            assert_eq!(file.exists(), allow, "{kind:?} allow={allow}");
            assert_eq!(bench.command(answer).unwrap_err(), "agent_question_settled");
        }
    }
}

#[test]
fn never_asks_about_paths_outside_the_folder_or_git_data() {
    for kind in BOTH {
        for wish in ["outside", "hook"] {
            let mut bench = Bench::new(kind);
            bench.start(kind, wish);
            let events = bench.ended();
            assert!(
                !events.iter().any(|e| e["kind"] == "question"),
                "{kind:?} {wish}"
            );
            assert!(text(&events).contains("did not write"), "{kind:?} {wish}");
        }
    }
}

#[test]
fn leaving_the_sandbox_is_always_refused() {
    let mut bench = Bench::new(AgentKind::Codex);
    bench.start(AgentKind::Codex, "escape");
    assert!(text(&bench.ended()).contains("refused"));
}

#[test]
fn stop_ends_the_turn_and_settles_an_open_question() {
    for kind in BOTH {
        let mut bench = Bench::new(kind);
        bench.start(kind, "slow");
        bench.until(|e| e["kind"] == "text");
        bench.command(json!({"action": "stop"})).expect("stop");
        assert_eq!(last(&bench.ended())["outcome"], "stopped", "{kind:?}");

        bench
            .command(json!({"action": "send", "text": "write"}))
            .expect("send");
        bench.until(|e| e["kind"] == "question");
        bench.command(json!({"action": "stop"})).expect("stop");
        let events = bench.ended();
        assert!(
            events
                .iter()
                .any(|e| e["kind"] == "answered" && e["allowed"] == false),
            "{kind:?}"
        );
        assert!(!bench.host.root.join("hello.txt").exists());
    }
}

#[test]
fn reports_a_reached_limit_and_a_missing_sign_in_as_own_states() {
    for kind in BOTH {
        for (wish, outcome) in [("limit", "usage_limit"), ("signed-out", "signed_out")] {
            let mut bench = Bench::new(kind);
            bench.start(kind, wish);
            let events = bench.ended();
            assert_eq!(last(&events)["outcome"], outcome, "{kind:?}");
            if kind == AgentKind::Claude && wish == "limit" {
                assert_eq!(last(&events)["resets_at"], 1_900_000_000);
            }
        }
    }
}

#[test]
fn passes_no_unexpected_variables_to_the_program() {
    for kind in BOTH {
        let mut bench = Bench::new(kind);
        bench.start(kind, "env-names");
        let names = text(&bench.ended());
        // PWD, OLDPWD, SHLVL and _ are set by the shell of the fake program.
        let known = [
            "PATH",
            "HOME",
            "USER",
            "LOGNAME",
            "SHELL",
            "LANG",
            "LC_ALL",
            "TMPDIR",
            "XDG_RUNTIME_DIR",
            "CODEX_HOME",
            "CLAUDE_CONFIG_DIR",
            "PWD",
            "OLDPWD",
            "SHLVL",
            "_",
        ];
        for name in names.split_whitespace() {
            assert!(known.contains(&name), "{kind:?} got {name}");
        }
    }
}

#[test]
fn a_repeated_command_acts_once_and_a_busy_agent_refuses_more_text() {
    let mut bench = Bench::new(AgentKind::Claude);
    let start = json!({"run_id": "run", "command_id": "same", "action": "start", "agent": "claude", "text": "slow"});
    for _ in 0..2 {
        bench
            .runtime
            .command(&bench.scope, &bench.host, &start)
            .expect("start");
    }
    let events = bench.until(|e| e["kind"] == "text");
    assert_eq!(events.iter().filter(|e| e["kind"] == "user").count(), 1);
    assert_eq!(
        bench
            .command(json!({"action": "send", "text": "x"}))
            .unwrap_err(),
        "agent_busy"
    );
}

#[test]
fn another_source_cannot_read_or_control_a_run() {
    let mut bench = Bench::new(AgentKind::Claude);
    bench.start(AgentKind::Claude, "hi");
    bench.scope.source = "other".into();
    assert_eq!(
        bench.command(json!({"action": "stop"})).unwrap_err(),
        "agent_run_not_found"
    );
    let Reply::Now(Err(error)) = bench
        .runtime
        .events(&bench.scope, &json!({"run_id": "run", "after": 0}))
    else {
        panic!("foreign read must be refused");
    };
    assert_eq!(error.code, "agent_run_not_found");
}

// contract-test: supporting surface=sdks.rust assertions=projects.local-agents.settings
#[test]
fn disconnecting_ends_what_runs_in_this_folder_and_nothing_else() {
    let mut bench = Bench::new(AgentKind::Claude);
    bench.start(AgentKind::Claude, "write a file");
    bench.until(|e| e["kind"] == "question");
    let own = bench.scope.clone();
    bench.runtime.leave(&RunScope {
        project: "p".into(),
        source: "other".into(),
    });
    bench.runtime.tick();
    assert_eq!(
        bench.command(json!({"action": "send", "text": "more"})).unwrap_err(),
        "agent_busy",
        "another folder goes on"
    );
    bench.runtime.leave(&own);
    let events = bench.ended();
    assert_eq!(last(&events)["outcome"], "stopped");
    assert!(!bench.host.root.join("hello.txt").exists());
}

#[test]
fn a_read_without_news_waits_and_a_lost_answer_can_be_read_again() {
    let mut bench = Bench::new(AgentKind::Codex);
    bench.start(AgentKind::Codex, "hi");
    let first = bench.ended();
    let waiting = json!({"run_id": "run", "after": bench.after, "wait_ms": 5_000});
    assert!(matches!(
        bench.runtime.events(&bench.scope, &waiting),
        Reply::Wait(_)
    ));
    assert!(
        bench
            .runtime
            .read(&bench.scope, &waiting, Instant::now())
            .is_some(),
        "answers at its deadline"
    );
    bench.after = 0;
    assert_eq!(
        bench.ended(),
        first,
        "the same events again from the same position"
    );
}

#[test]
fn a_command_runs_only_after_a_yes_and_its_result_reaches_the_agent() {
    for allow in [false, true] {
        let mut bench = Bench::with_commands();
        bench.start(AgentKind::Claude, "command");
        bench.answer(allow);
        let events = bench.ended();
        let wanted = if allow { "It ran" } else { "did not run" };
        assert!(text(&events).contains(wanted), "{events:#?}");
        assert_eq!(bench.host.root.join("out.txt").exists(), allow);
    }
}

#[test]
fn a_command_nobody_allowed_never_runs() {
    let mut bench = Bench::with_commands();
    bench.start(AgentKind::Claude, "unasked");
    assert!(text(&bench.ended()).contains("refused"));
    bench
        .command(json!({"action": "send", "text": "swapped"}))
        .expect("send");
    bench.answer(true);
    assert!(text(&bench.ended()).contains("refused"));
    assert!(!bench.host.root.join("out.txt").exists());
}

#[test]
fn stop_ends_a_running_command() {
    let mut bench = Bench::with_commands();
    bench.start(AgentKind::Claude, "long-command");
    bench.answer(true);
    let started = Instant::now();
    std::thread::sleep(Duration::from_millis(300));
    bench.runtime.tick();
    bench.command(json!({"action": "stop"})).expect("stop");
    assert_eq!(last(&bench.ended())["outcome"], "stopped");
    assert!(started.elapsed() < Duration::from_secs(10));
}

#[test]
fn names_the_model_the_program_reports() {
    let mut bench = Bench::new(AgentKind::Claude);
    bench.start(AgentKind::Claude, "hi");
    let events = bench.ended();
    let models: Vec<_> = events.iter().filter(|e| e["kind"] == "model").collect();
    assert_eq!(models.len(), 1);
    assert_eq!(models[0]["model"], "fake-model-1");
}

#[test]
fn the_picture_data_is_an_event_of_its_own_and_never_part_of_the_text() {
    let mut bench = Bench::new(AgentKind::Claude);
    bench.start(AgentKind::Claude, "picture please");
    let events = bench.ended();
    assert_eq!(text(&events).trim_end(), "The capital is Canberra.");
    let pictures: Vec<_> = events.iter().filter(|e| e["kind"] == "picture").collect();
    assert_eq!(pictures.len(), 1, "{events:#?}");
    assert_eq!(pictures[0]["data"]["answer"], "Canberra");
}

/// The same computer after a restart: a new host process with the same state.
fn restarted(bench: &mut Bench, kind: AgentKind) {
    let fresh = Bench::new(kind);
    bench.runtime = fresh.runtime;
    bench.runtime.remember_in(&bench.host.state_dir);
}

// contract-test: supporting surface=rest_api assertions=projects.local-agents.resume
#[test]
fn a_run_goes_on_after_a_restart_of_the_computer_with_new_positions() {
    for kind in BOTH {
        let mut bench = Bench::new(kind);
        bench.start(kind, "hi");
        let before = last(&bench.ended())["seq"].as_u64();
        restarted(&mut bench, kind);
        bench
            .command(json!({"action": "send", "text": "again"}))
            .expect("send");
        let events = bench.ended();
        assert!(text(&events).contains("continued: yes"), "{kind:?}");
        assert!(events[0]["seq"].as_u64() > before, "{kind:?}");
    }
}

// contract-test: supporting surface=rest_api assertions=projects.local-agents.resume
#[test]
fn a_turn_cut_off_by_a_restart_is_over_and_a_repeated_start_does_nothing() {
    let mut bench = Bench::new(AgentKind::Claude);
    bench.start(AgentKind::Claude, "slow");
    bench.until(|e| e["kind"] == "text");
    restarted(&mut bench, AgentKind::Claude);
    bench.commands = 0;
    bench.start(AgentKind::Claude, "slow");
    let events = bench.ended();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0]["outcome"], "failed");
}

// contract-test: supporting surface=rest_api assertions=projects.local-agents.resume
#[test]
fn only_ids_are_remembered_and_only_for_the_same_folder() {
    let mut bench = Bench::new(AgentKind::Claude);
    bench.start(AgentKind::Claude, "a private sentence");
    bench.ended();
    let file = bench.host.state_dir.join("agent-runs.json");
    let noted = std::fs::read_to_string(file).expect("remembered");
    assert!(noted.contains("fake-claude-session") && !noted.contains("private sentence"));
    restarted(&mut bench, AgentKind::Claude);
    bench.host.root = bench.host.root.join(".git");
    let refused = bench.command(json!({"action": "send", "text": "again"}));
    assert_eq!(refused.expect_err("another folder"), "agent_run_not_found");
}

// contract-test: supporting surface=rest_api assertions=projects.local-agents.limits
#[test]
fn goes_on_by_itself_at_the_agreed_time_and_not_after_a_stop() {
    let mut bench = Bench::new(AgentKind::Claude);
    bench.start(AgentKind::Claude, "limit");
    assert_eq!(last(&bench.ended())["outcome"], "usage_limit");
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("time")
        .as_secs();
    let status = bench
        .command(json!({"action": "go_on", "at": now + 3600}))
        .expect("agreed");
    assert_eq!(status["later"], now + 3600);
    let status = bench.command(json!({"action": "stop"})).expect("stop");
    assert!(status.get("later").is_none());
    bench
        .command(json!({"action": "go_on", "at": now}))
        .expect("agreed");
    let events = bench.ended();
    assert_eq!(events[0]["text"], "Go on.");
    assert_eq!(last(&events)["outcome"], "completed");
    let far = bench.command(json!({"action": "go_on", "at": now * 2}));
    assert_eq!(far.expect_err("too far"), "invalid_request");
}
