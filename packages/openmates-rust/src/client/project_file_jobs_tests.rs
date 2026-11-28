use super::*;
use crate::work::HostedFileOperation;

const CHAT: &str = "22222222-2222-4222-8222-222222222222";
const PROJECT: &str = "11111111-1111-4111-8111-111111111111";
const NOW: u64 = 1_800_000_000;

/// In-memory runner: counts executions and answers a fixed outcome.
struct Fake {
    focus: Option<Focus>,
    requires_approval: bool,
    outcome: HostedResult<Value>,
    executed: Vec<(String, bool)>,
    files: Vec<(String, Option<String>)>,
    /// Answer of a job relayed to a remote source.
    remote: std::result::Result<Value, ProjectRequesterError>,
    /// `(source, operation_id, mutation path)` of each relayed job.
    relayed: Vec<(String, String, Option<String>)>,
}

impl Fake {
    fn new(requires_approval: bool) -> Self {
        Self {
            focus: Some(Focus {
                project_id: PROJECT.into(),
                team_id: None,
            }),
            requires_approval,
            outcome: Ok(json!({"path": "index.html", "revision": 1, "created": true})),
            executed: Vec::new(),
            files: Vec::new(),
            remote: Ok(json!({"path": "index.html", "created": true})),
            relayed: Vec::new(),
        }
    }
}

impl JobRunner for Fake {
    async fn focus(&mut self, _: &str) -> Result<Option<Focus>> {
        Ok(self.focus.clone())
    }
    async fn proposal(
        &mut self,
        _: &Focus,
        job: &HostedFileJob,
    ) -> HostedResult<Option<HostedProposal>> {
        if !job.operation.is_mutation() {
            return Ok(None);
        }
        Ok(Some(HostedProposal {
            mutation: HostedFileMutation {
                operation: job.operation,
                operation_id: job.operation_id.clone(),
                path: "index.html".into(),
                expected_base: None,
                content: Some("<h1>Recipes</h1>".into()),
                patch: None,
                new_path: None,
            },
            digest: "d".repeat(64),
            requires_approval: self.requires_approval,
        }))
    }
    async fn execute(
        &mut self,
        _: &Focus,
        job: HostedFileJob,
        approved: bool,
        _: bool,
    ) -> HostedResult<Value> {
        self.executed.push((job.operation_id, approved));
        self.outcome.clone()
    }
    async fn commit(&mut self, _: &Focus, _: &str, message: String) -> HostedResult<Value> {
        self.executed.push((format!("commit:{message}"), false));
        Ok(json!({"commit_id": "c1", "message": message, "file_count": 2}))
    }
    async fn snapshot(&mut self, _: &Focus, prefix: Option<String>) -> HostedResult<Value> {
        self.executed.push((format!("snapshot:{prefix:?}"), false));
        let mut source = Files(self.files.clone());
        super::super::snapshot::build_snapshot(&mut source, prefix.as_deref()).await
    }
    async fn execute_remote(
        &mut self,
        _: &Focus,
        source_id: &str,
        job: &HostedFileJob,
        mutation: Option<HostedFileMutation>,
    ) -> std::result::Result<Value, ProjectRequesterError> {
        self.relayed.push((
            source_id.to_owned(),
            job.operation_id.clone(),
            mutation.map(|m| m.path),
        ));
        self.remote.clone()
    }
    async fn commit_remote(
        &mut self,
        _: &Focus,
        source_id: &str,
        _: &str,
        operation_id: &str,
        message: &str,
    ) -> std::result::Result<Value, ProjectRequesterError> {
        self.relayed.push((
            source_id.to_owned(),
            operation_id.to_owned(),
            Some(format!("commit:{message}")),
        ));
        self.remote.clone()
    }
    async fn land_remote(
        &mut self,
        _: &Focus,
        source_id: &str,
        _: &str,
        operation_id: &str,
    ) -> std::result::Result<Value, ProjectRequesterError> {
        self.relayed.push((
            source_id.to_owned(),
            operation_id.to_owned(),
            Some("apply".to_owned()),
        ));
        self.remote.clone()
    }
}

/// In-memory snapshot source: `(path, text)`; a `None` text is binary.
struct Files(Vec<(String, Option<String>)>);

impl super::super::snapshot::SnapshotSource for Files {
    async fn paths(&mut self) -> HostedResult<Vec<String>> {
        Ok(self.0.iter().map(|(path, _)| path.clone()).collect())
    }
    async fn read(&mut self, path: &str) -> HostedResult<Option<(String, Value)>> {
        let found = self.0.iter().find(|(p, _)| p == path);
        Ok(found.and_then(|(_, text)| text.clone().map(|text| (text, json!(7)))))
    }
}

fn request(operation: &str, expires: u64) -> Value {
    json!({"protocol_version": 1, "operation_id": "op-1", "chat_id": CHAT, "project_id": PROJECT,
        "source_id": null, "operation": operation, "arguments": {"path": "index.html", "content": "x"},
        "lease_token": "t".repeat(32), "lease_generation": 1, "lease_expires_at": expires})
}

async fn run(
    fake: &mut Fake,
    kind: &str,
    event: &Value,
    state: &mut FileJobState,
) -> Vec<(&'static str, Value)> {
    job_frames(fake, kind, event, CHAT, NOW, state)
        .await
        .unwrap()
}

const REQUEST: &str = "project_file_operation_request";

#[tokio::test]
async fn available_is_claimed_with_the_scope_and_a_request_completes_with_the_commitment() {
    let (mut fake, mut state) = (Fake::new(false), FileJobState::default());
    let claim = run(
        &mut fake,
        "project_file_operation_available",
        &request("create_file", NOW + 90),
        &mut state,
    )
    .await;
    assert_eq!(claim.len(), 1);
    assert_eq!(claim[0].0, "project_file_operation_claim");
    assert_eq!(
        claim[0].1,
        json!({"protocol_version": 1, "operation_id": "op-1", "chat_id": CHAT, "project_id": PROJECT})
    );
    let sent = run(
        &mut fake,
        REQUEST,
        &request("create_file", NOW + 90),
        &mut state,
    )
    .await;
    assert_eq!(sent.len(), 1);
    let (name, payload) = &sent[0];
    assert_eq!(*name, "project_file_operation_result");
    assert_eq!(
        (
            payload["status"].as_str(),
            payload["lease_generation"].as_u64()
        ),
        (Some("completed"), Some(1))
    );
    assert_eq!(payload["lease_token"], "t".repeat(32));
    assert_eq!(payload["result"]["proposal_commitment"], "d".repeat(64));
    assert!(payload["result"]["source_id"].is_null());
    assert_eq!(fake.executed, vec![("op-1".to_owned(), false)]);
    assert_eq!(
        state.take_notices(),
        vec!["Project file created: index.html".to_owned()]
    );
    // A repeated frame for a finished operation does nothing.
    assert!(run(
        &mut fake,
        REQUEST,
        &request("create_file", NOW + 90),
        &mut state
    )
    .await
    .is_empty());
    assert_eq!(fake.executed.len(), 1);
}

#[tokio::test]
async fn reads_complete_without_a_commitment() {
    let mut fake = Fake::new(false);
    fake.outcome = Ok(json!({"files": []}));
    let sent = run(
        &mut fake,
        REQUEST,
        &request("list", NOW + 90),
        &mut FileJobState::default(),
    )
    .await;
    assert_eq!(sent[0].1["status"], "completed");
    assert!(sent[0].1["result"].get("proposal_commitment").is_none());
}

#[tokio::test]
async fn malformed_frames_and_leases_are_ignored() {
    let mut state = FileJobState::default();
    let mut fake = Fake::new(false);
    for mutate in [
        |v: &mut Value| v["protocol_version"] = json!(2),
        |v: &mut Value| v["chat_id"] = json!("other-chat"),
        |v: &mut Value| v["operation"] = json!("delete_everything"),
        |v: &mut Value| v["lease_token"] = json!("short"),
        |v: &mut Value| v["lease_generation"] = json!(0),
        |v: &mut Value| v["lease_expires_at"] = json!("soon"),
        |v: &mut Value| v["arguments"] = json!([]),
    ] {
        let mut event = request("create_file", NOW + 90);
        mutate(&mut event);
        assert!(
            run(&mut fake, REQUEST, &event, &mut state).await.is_empty(),
            "{event}"
        );
    }
    assert!(fake.executed.is_empty());
}

#[tokio::test]
async fn an_expired_lease_fails_without_executing() {
    let mut fake = Fake::new(false);
    let sent = run(
        &mut fake,
        REQUEST,
        &request("create_file", NOW - 1),
        &mut FileJobState::default(),
    )
    .await;
    assert_eq!(
        (
            sent[0].1["status"].as_str(),
            sent[0].1["result"]["code"].as_str()
        ),
        (Some("failed"), Some("lease_expired"))
    );
    assert!(fake.executed.is_empty());
}

#[tokio::test]
async fn a_lease_that_runs_out_during_execution_is_failed() {
    struct Slow;
    impl JobRunner for Slow {
        async fn focus(&mut self, _: &str) -> Result<Option<Focus>> {
            Ok(Some(Focus {
                project_id: PROJECT.into(),
                team_id: None,
            }))
        }
        async fn proposal(
            &mut self,
            _: &Focus,
            _: &HostedFileJob,
        ) -> HostedResult<Option<HostedProposal>> {
            Ok(None)
        }
        async fn execute(
            &mut self,
            _: &Focus,
            _: HostedFileJob,
            _: bool,
            _: bool,
        ) -> HostedResult<Value> {
            tokio::time::sleep(Duration::from_secs(30)).await;
            Ok(json!({}))
        }
        async fn commit(&mut self, _: &Focus, _: &str, _: String) -> HostedResult<Value> {
            Ok(json!({}))
        }
        async fn snapshot(&mut self, _: &Focus, _: Option<String>) -> HostedResult<Value> {
            Ok(json!({}))
        }
        async fn execute_remote(
            &mut self,
            _: &Focus,
            _: &str,
            _: &HostedFileJob,
            _: Option<HostedFileMutation>,
        ) -> std::result::Result<Value, ProjectRequesterError> {
            Ok(json!({}))
        }
        async fn commit_remote(
            &mut self,
            _: &Focus,
            _: &str,
            _: &str,
            _: &str,
            _: &str,
        ) -> std::result::Result<Value, ProjectRequesterError> {
            Ok(json!({}))
        }
        async fn land_remote(
            &mut self,
            _: &Focus,
            _: &str,
            _: &str,
            _: &str,
        ) -> std::result::Result<Value, ProjectRequesterError> {
            Ok(json!({}))
        }
    }
    let sent = job_frames(
        &mut Slow,
        REQUEST,
        &request("list", NOW + 1),
        CHAT,
        NOW,
        &mut FileJobState::default(),
    )
    .await
    .unwrap();
    assert_eq!(sent[0].1["result"]["code"], "lease_expired");
}

#[tokio::test]
async fn refusals_map_to_conflict_failed_and_waiting() {
    for (error, status, key, value) in [
        (
            HostedFileError::Refused("stale_base"),
            "conflict",
            "code",
            "stale_base",
        ),
        (
            HostedFileError::Refused("protected_path"),
            "failed",
            "code",
            "protected_path",
        ),
        (
            HostedFileError::Core(Error::Offline),
            "waiting_for_executor",
            "reason",
            "protocol_timeout",
        ),
    ] {
        let mut fake = Fake::new(false);
        fake.outcome = Err(error);
        let sent = run(
            &mut fake,
            REQUEST,
            &request("update_file", NOW + 90),
            &mut FileJobState::default(),
        )
        .await;
        assert_eq!(sent[0].1["status"], status);
        assert_eq!(sent[0].1["result"][key], value);
        if status == "conflict" {
            // Contract "Job payloads": conflicts also name the code as `reason`.
            assert_eq!(sent[0].1["result"]["reason"], value);
        }
    }
}

#[tokio::test]
async fn a_missing_or_other_focus_is_refused() {
    let mut fake = Fake::new(false);
    fake.focus = None;
    let sent = run(
        &mut fake,
        REQUEST,
        &request("list", NOW + 90),
        &mut FileJobState::default(),
    )
    .await;
    assert_eq!(sent[0].1["result"]["code"], "project_focus_required");
    assert!(fake.executed.is_empty());
}

fn remote_request(operation: &str) -> Value {
    let mut event = request(operation, NOW + 90);
    event["source_id"] = json!("source-1");
    event
}

#[tokio::test]
async fn a_remote_source_read_is_relayed_and_completes_with_the_source() {
    let mut fake = Fake::new(false);
    fake.remote = Ok(json!({"path": "README.md", "content": "# Garden"}));
    let sent = run(
        &mut fake,
        REQUEST,
        &remote_request("read_text"),
        &mut FileJobState::default(),
    )
    .await;
    assert_eq!(sent[0].1["status"], "completed");
    assert_eq!(sent[0].1["result"]["source_id"], "source-1");
    assert!(sent[0].1["result"].get("proposal_commitment").is_none());
    assert_eq!(fake.relayed, vec![("source-1".into(), "op-1".into(), None)]);
    assert!(fake.executed.is_empty(), "never runs as a hosted file job");
}

#[tokio::test]
async fn a_remote_source_create_sends_the_proposal_and_reports_its_commitment() {
    let (mut fake, mut state) = (Fake::new(false), FileJobState::default());
    let sent = run(
        &mut fake,
        REQUEST,
        &remote_request("create_file"),
        &mut state,
    )
    .await;
    assert_eq!(sent[0].1["status"], "completed");
    assert_eq!(sent[0].1["result"]["proposal_commitment"], "d".repeat(64));
    assert_eq!(fake.relayed[0].2.as_deref(), Some("index.html"));
    assert_eq!(state.notices.len(), 1);
    // Finished: a duplicate offer of the same operation is ignored.
    assert!(run(
        &mut fake,
        REQUEST,
        &remote_request("create_file"),
        &mut state
    )
    .await
    .is_empty());
}

#[tokio::test]
async fn an_unreachable_source_keeps_the_job_waiting_and_a_host_refusal_fails_it() {
    for (code, status, key) in [
        ("source_offline", "waiting_for_executor", "reason"),
        ("protocol_timeout", "waiting_for_executor", "reason"),
        ("stale_base", "failed", "code"),
        ("not a code!", "failed", "code"),
    ] {
        let (mut fake, mut state) = (Fake::new(false), FileJobState::default());
        fake.remote = Err(ProjectRequesterError::Remote {
            code: code.into(),
            message: "m".into(),
        });
        let sent = run(
            &mut fake,
            REQUEST,
            &remote_request("update_file"),
            &mut state,
        )
        .await;
        assert_eq!(sent[0].1["status"], status, "{code}");
        let expected = if code.contains(' ') {
            "remote_operation_failed"
        } else {
            code
        };
        assert_eq!(sent[0].1["result"][key], expected);
        // A waiting job may be re-offered and run again; a failed one may not.
        let again = run(
            &mut fake,
            REQUEST,
            &remote_request("update_file"),
            &mut state,
        )
        .await;
        assert_eq!(again.is_empty(), status == "failed", "{code}");
    }
}

#[tokio::test]
async fn an_always_ask_remote_write_is_declined_without_relaying_when_not_approved() {
    let (mut fake, mut state) = (Fake::new(true), FileJobState::default());
    let sent = run(
        &mut fake,
        REQUEST,
        &remote_request("create_file"),
        &mut state,
    )
    .await;
    assert_eq!(sent[0].1["status"], "awaiting_approval");
    assert_eq!(sent[1].0, "project_file_operation_reject");
    assert!(fake.relayed.is_empty());
}

// contract-test: supporting surface=web assertions=projects.sources.chat-worktrees
#[tokio::test]
async fn a_remote_source_apply_lands_on_the_machine_and_reports_the_push() {
    let (mut fake, mut state) = (Fake::new(false), FileJobState::default());
    state.approve_writes = true;
    fake.remote = Ok(json!({"landed": true, "commit": "abcdef1234", "commits": 1,
        "target_branch": "dev", "checked_out": true, "published": true, "upstream": "origin/dev"}));
    let mut event = remote_request("apply");
    event["arguments"] = json!({});
    let sent = run(&mut fake, REQUEST, &event, &mut state).await;
    assert_eq!(sent[0].1["status"], "completed");
    assert_eq!(sent[0].1["result"]["commit"], "abcdef1234");
    assert_eq!(sent[0].1["result"]["source_id"], "source-1");
    assert_eq!(fake.relayed[0].2.as_deref(), Some("apply"));
    assert_eq!(
        state.notices,
        vec!["Changes applied and pushed to origin/dev: abcdef1".to_owned()]
    );
    assert!(fake.executed.is_empty(), "never a hosted operation");
}

// contract-test: supporting surface=web assertions=projects.sources.chat-worktrees
#[tokio::test]
async fn apply_waits_for_explicit_approval_in_every_write_mode() {
    let (mut fake, mut state) = (Fake::new(false), FileJobState::default());
    let mut event = remote_request("apply");
    event["arguments"] = json!({});
    let sent = run(&mut fake, REQUEST, &event, &mut state).await;
    assert_eq!(sent[0].1["status"], "awaiting_approval");
    assert_eq!(sent[1].0, "project_file_operation_reject");
    assert!(fake.relayed.is_empty(), "nothing lands without approval");

    let mut state = FileJobState::default();
    state.approvals.interactive = true;
    event["operation_id"] = json!("op-2");
    let sent = run(&mut fake, REQUEST, &event, &mut state).await;
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].1["status"], "awaiting_approval");
    let prompts = state.approvals.take_prompts();
    assert_eq!(prompts[0]["mutation"]["operation"], "apply");
    assert!(fake.relayed.is_empty());
    state
        .approvals
        .decide("op-2", true)
        .expect("pending prompt");
    fake.remote = Ok(json!({"landed": true, "commit": "abcdef1234", "commits": 1,
        "target_branch": "dev", "checked_out": true}));
    let sent = run(&mut fake, REQUEST, &event, &mut state).await;
    assert_eq!(sent[0].1["status"], "completed");
    assert_eq!(fake.relayed[0].2.as_deref(), Some("apply"));
}

// contract-test: supporting surface=web assertions=projects.sources.chat-worktrees
#[tokio::test]
async fn apply_is_refused_for_hosted_files_and_unexpected_arguments() {
    let (mut fake, mut state) = (Fake::new(false), FileJobState::default());
    let mut hosted = request("apply", NOW + 90);
    hosted["arguments"] = json!({});
    let sent = run(&mut fake, REQUEST, &hosted, &mut state).await;
    assert_eq!(sent[0].1["status"], "failed");
    assert_eq!(sent[0].1["result"]["code"], "apply_requires_machine_source");

    let mut extra = remote_request("apply");
    extra["operation_id"] = json!("op-2");
    let sent = run(&mut fake, REQUEST, &extra, &mut state).await;
    assert_eq!(sent[0].1["status"], "failed");
    assert_eq!(sent[0].1["result"]["code"], "invalid_apply_arguments");
    assert!(fake.relayed.is_empty());
}

#[tokio::test]
async fn a_remote_source_commit_is_relayed_to_the_machine_and_snapshots_wait() {
    let (mut fake, mut state) = (Fake::new(false), FileJobState::default());
    fake.remote = Ok(json!({"commit_id": "abc123", "message": "Add beds", "ahead": 1}));
    let mut event = remote_request("commit");
    event["arguments"] = json!({"message": "Add beds"});
    let sent = run(&mut fake, REQUEST, &event, &mut state).await;
    assert_eq!(sent[0].1["status"], "completed");
    assert_eq!(sent[0].1["result"]["commit_id"], "abc123");
    assert_eq!(sent[0].1["result"]["source_id"], "source-1");
    assert_eq!(fake.relayed[0].2.as_deref(), Some("commit:Add beds"));
    assert_eq!(
        state.notices,
        vec!["Project commit recorded on the machine: Add beds".to_owned()]
    );
    assert!(fake.executed.is_empty(), "never a hosted commit");

    let mut snapshot = remote_request("snapshot");
    snapshot["operation_id"] = json!("op-2");
    let sent = run(&mut fake, REQUEST, &snapshot, &mut state).await;
    assert_eq!(sent[0].1["status"], "waiting_for_executor");
    assert_eq!(fake.relayed.len(), 1);
}

#[tokio::test]
async fn always_ask_is_declined_with_the_proposal_when_not_approved() {
    let (mut fake, mut state) = (Fake::new(true), FileJobState::default());
    let sent = run(
        &mut fake,
        REQUEST,
        &request("create_file", NOW + 90),
        &mut state,
    )
    .await;
    assert_eq!(sent.len(), 2);
    assert_eq!(sent[0].1["status"], "awaiting_approval");
    assert_eq!(sent[0].1["result"]["proposal_commitment"], "d".repeat(64));
    assert_eq!(sent[0].1["result"]["proposal"]["path"], "index.html");
    assert_eq!(
        sent[0].1["result"]["proposal"]["operation"],
        json!(HostedFileOperation::CreateFile)
    );
    assert_eq!(sent[1].0, "project_file_operation_reject");
    assert_eq!(
        sent[1].1,
        json!({"protocol_version": 1, "operation_id": "op-1", "chat_id": CHAT, "project_id": PROJECT})
    );
    assert!(fake.executed.is_empty());
    assert!(state.take_notices()[0].contains("--auto-approve"));
}

#[tokio::test]
async fn always_ask_runs_when_the_shell_approves() {
    let (mut fake, mut state) = (
        Fake::new(true),
        FileJobState {
            approve_writes: true,
            ..Default::default()
        },
    );
    let sent = run(
        &mut fake,
        REQUEST,
        &request("create_file", NOW + 90),
        &mut state,
    )
    .await;
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].1["status"], "completed");
    assert_eq!(fake.executed, vec![("op-1".to_owned(), true)]);
}

#[tokio::test]
async fn a_commit_job_records_the_message_and_reports_id_and_file_count() {
    let mut fake = Fake::new(false);
    let mut event = request("commit", NOW + 60);
    event["arguments"] = json!({"message": " Add recipes page "});
    let sent = run(&mut fake, REQUEST, &event, &mut FileJobState::default()).await;
    assert_eq!(sent[0].1["status"], "completed");
    assert_eq!(sent[0].1["result"]["commit_id"], "c1");
    assert_eq!(sent[0].1["result"]["file_count"], 2);
    assert_eq!(fake.executed[0].0, "commit:Add recipes page");
}

#[tokio::test]
async fn a_commit_job_with_a_bad_message_is_refused_without_committing() {
    for arguments in [
        json!({}),
        json!({"message": ""}),
        json!({"message": "two\nlines"}),
        json!({"message": "x".repeat(201)}),
        json!({"message": "ok", "extra": 1}),
    ] {
        let mut fake = Fake::new(false);
        let mut event = request("commit", NOW + 60);
        event["arguments"] = arguments;
        let sent = run(&mut fake, REQUEST, &event, &mut FileJobState::default()).await;
        assert_eq!(sent[0].1["status"], "failed");
        assert_eq!(sent[0].1["result"]["code"], "invalid_commit_arguments");
        assert!(fake.executed.is_empty());
    }
}

fn snapshot_event(arguments: Value) -> Value {
    let mut event = request("snapshot", NOW + 60);
    event["arguments"] = arguments;
    event
}

fn text(path: &str, code: &str) -> (String, Option<String>) {
    (path.to_owned(), Some(code.to_owned()))
}

#[tokio::test]
async fn a_snapshot_lists_prefixed_text_files_sorted_and_skips_binary() {
    let mut fake = Fake::new(false);
    fake.files = vec![
        text("web-app/src/b.js", "b"),
        text("web-app/src/App.jsx", "app"),
        ("web-app/logo.png".to_owned(), None),
        text("docs/readme.md", "doc"),
    ];
    let event = snapshot_event(json!({"prefix": "web-app/"}));
    let sent = run(&mut fake, REQUEST, &event, &mut FileJobState::default()).await;
    assert_eq!(sent[0].1["status"], "completed");
    assert_eq!(
        sent[0].1["result"],
        json!({"files": [
            {"path": "web-app/src/App.jsx", "code": "app", "revision": 7},
            {"path": "web-app/src/b.js", "code": "b", "revision": 7}],
            "truncated": false, "source_id": null})
    );
    let mut other = request("snapshot", NOW + 60);
    other["operation_id"] = json!("op-2");
    other["arguments"] = json!({});
    let sent = run(&mut fake, REQUEST, &other, &mut FileJobState::default()).await;
    assert_eq!(sent[0].1["result"]["files"].as_array().unwrap().len(), 3);
}

#[tokio::test]
async fn a_snapshot_stops_at_the_file_and_byte_limits_and_marks_truncated() {
    let mut fake = Fake::new(false);
    fake.files = (0..201)
        .map(|i| text(&format!("f/{i:03}.txt"), "x"))
        .collect();
    let event = snapshot_event(json!({}));
    let sent = run(&mut fake, REQUEST, &event, &mut FileJobState::default()).await;
    assert_eq!(sent[0].1["result"]["files"].as_array().unwrap().len(), 200);
    assert_eq!(sent[0].1["result"]["truncated"], true);

    let mut fake = Fake::new(false);
    let big = "y".repeat(300_000);
    fake.files = vec![text("a", &big), text("b", &big)];
    let sent = run(&mut fake, REQUEST, &event, &mut FileJobState::default()).await;
    assert_eq!(sent[0].1["result"]["files"].as_array().unwrap().len(), 1);
    assert_eq!(sent[0].1["result"]["truncated"], true);
}

#[tokio::test]
async fn a_snapshot_with_invalid_arguments_is_refused_without_reading() {
    for arguments in [
        json!({"prefix": 3}),
        json!({"prefix": "/abs"}),
        json!({"prefix": "a/../b"}),
        json!({"prefix": "x".repeat(513)}),
        json!({"prefix": "a", "extra": 1}),
        json!({"other": 1}),
    ] {
        let mut fake = Fake::new(false);
        let event = snapshot_event(arguments);
        let sent = run(&mut fake, REQUEST, &event, &mut FileJobState::default()).await;
        assert_eq!(sent[0].1["status"], "failed");
        assert_eq!(sent[0].1["result"]["code"], "invalid_snapshot_arguments");
        assert!(fake.executed.is_empty());
    }
}

const PII_TOKEN: &str = "[OM_PII_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA]";

fn write_job(operation: HostedFileOperation, path: &str) -> HostedFileJob {
    HostedFileJob {
        operation_id: "op".into(),
        chat_id: CHAT.into(),
        operation,
        arguments: json!({"path": path, "content": format!("Media contact: {PII_TOKEN}")}),
    }
}

#[test]
fn project_file_writes_store_real_details_like_the_web() {
    let mappings = vec![json!({"placeholder": PII_TOKEN, "original": "press@example.org"})];
    let memory = ".openmates/memories/press-style-ab2bd.md";
    for operation in [
        HostedFileOperation::CreateFile,
        HostedFileOperation::UpdateFile,
    ] {
        let restored = restore_write(write_job(operation, memory), &mappings).unwrap();
        assert_eq!(
            restored.arguments["content"],
            "Media contact: press@example.org"
        );
        assert_eq!(restored.arguments["path"], memory);
    }
    let read = restore_write(write_job(HostedFileOperation::ReadText, memory), &mappings).unwrap();
    assert_eq!(
        read.arguments["content"],
        format!("Media contact: {PII_TOKEN}")
    );
    let unmapped = restore_write(write_job(HostedFileOperation::CreateFile, memory), &[]).unwrap();
    assert_eq!(
        unmapped.arguments["content"],
        format!("Media contact: {PII_TOKEN}")
    );
}

#[tokio::test]
async fn a_core_failure_keeps_the_stable_code_on_the_wire_and_names_the_kind_locally() {
    let (mut fake, mut state) = (Fake::new(false), FileJobState::default());
    fake.outcome = Err(HostedFileError::Core(Error::Crypto));
    let sent = run(&mut fake, REQUEST, &request("create_file", NOW + 90), &mut state).await;
    assert_eq!(sent[0].1["status"], "failed");
    assert_eq!(sent[0].1["result"]["code"], "client_execution_failed");
    assert!(!sent[0].1.to_string().contains("Crypto"));
    assert_eq!(
        state.take_notices(),
        vec!["Project file create_file failed: client_execution_failed (core Crypto)".to_owned()]
    );
}
