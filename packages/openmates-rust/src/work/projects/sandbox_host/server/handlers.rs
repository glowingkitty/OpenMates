//! Endpoint logic of the sandbox host daemon (`docs/plans/hosted-project-sandbox/contracts.md`
//! section 2). Pure `(method, path, body) -> (status, json)`, so it is testable
//! without sockets. Errors never carry file contents or key material: details
//! are fixed strings or stable codes.
use super::super::ocr::OcrPlan;
use super::super::transcription::TranscriptionPlan;
use super::super::{HostedResult, OpOutcome, ProjectTree, Revision};
use super::owner::RunUser;
use crate::Error;
use crate::work::sandbox_key::{
    CODE_BINDING_MISMATCH, CODE_EXPIRED, CODE_OPEN_FAILED, SandboxBinding, SandboxKeyPair,
};
use serde_json::{Value, json};
use std::path::PathBuf;
use std::process::Command;
use std::sync::Mutex;
use zeroize::Zeroizing;

/// A planned read is only offered when no search policy file shapes the scope.
fn policy_ids_empty(answer: &Value) -> bool {
    answer["search_policy_ids"].as_array().is_some_and(Vec::is_empty)
}

/// Identity and settings the daemon starts with (from `OMSH_*` env).
pub struct HostConfig {
    /// Bearer token every request must carry.
    pub token: Zeroizing<String>,
    /// Sandbox id the grant must be bound to.
    pub sandbox_id: String,
    /// Job id the grant must be bound to.
    pub job_id: String,
    /// Project id the grant must be bound to.
    pub project_id: String,
    /// Chat the proposals belong to.
    pub chat_id: String,
    /// Team of the Project, if any.
    pub team_id: Option<String>,
    /// Where the Project files live.
    pub project_dir: PathBuf,
    /// User that runs model commands; files are handed to it.
    pub run_user: Option<RunUser>,
}

struct State {
    keypair: Option<SandboxKeyPair>,
    tree: Option<ProjectTree>,
}

enum MediaTextPlan {
    Ocr(OcrPlan),
    Transcription(TranscriptionPlan),
}

impl MediaTextPlan {
    fn extract(&self) -> HostedResult<Zeroizing<String>> {
        match self {
            Self::Ocr(plan) => plan.extract(),
            Self::Transcription(plan) => plan.extract(),
        }
    }

    fn save(self, tree: &mut ProjectTree, text: &str) -> HostedResult<OpOutcome> {
        match self {
            Self::Ocr(plan) => plan.save(tree, text),
            Self::Transcription(plan) => plan.save(tree, text),
        }
    }
}

/// The daemon: configuration, the key pair until the grant arrives, then the tree.
pub struct Host {
    cfg: HostConfig,
    public_key: String,
    /// X-Wing public key for hybrid v2 grants (plan post-quantum-hybrid D7).
    pq_public_key: String,
    state: Mutex<State>,
}

type Reply = Result<Value, Fail>;

struct Fail {
    status: u16,
    code: String,
    detail: &'static str,
}

fn fail(status: u16, code: &str, detail: &'static str) -> Fail {
    Fail {
        status,
        code: code.to_owned(),
        detail,
    }
}

fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_secs()).unwrap_or(i64::MAX))
}

impl Host {
    /// Creates the daemon with a fresh key pair (memory only).
    pub fn new(cfg: HostConfig) -> Self {
        let keypair = SandboxKeyPair::generate();
        Self {
            public_key: keypair.public_key_b64(),
            pq_public_key: keypair.pq_public_key_b64(),
            state: Mutex::new(State {
                keypair: Some(keypair),
                tree: None,
            }),
            cfg,
        }
    }

    /// Constant-time bearer check.
    pub fn authorized(&self, presented: Option<&str>) -> bool {
        use sha2::{Digest, Sha256};
        let a = Sha256::digest(presented.unwrap_or("").as_bytes());
        let b = Sha256::digest(self.cfg.token.as_bytes());
        let diff = a
            .iter()
            .zip(b.iter())
            .fold(0u8, |acc, (x, y)| acc | (x ^ y));
        diff == 0 && presented.is_some()
    }

    /// Runs one endpoint (bearer already checked).
    pub fn handle(&self, method: &str, path: &str, body: &[u8]) -> (u16, Value) {
        let result = self.route(method, path, body);
        match result {
            Ok(value) => (200, value),
            Err(f) => (f.status, json!({"error": f.code, "detail": f.detail})),
        }
    }

    fn route(&self, method: &str, path: &str, body: &[u8]) -> Reply {
        let known = [
            ("GET", "/v1/hello"),
            ("POST", "/v1/key"),
            ("POST", "/v1/file-ids"),
            ("POST", "/v1/search-scope"),
            ("POST", "/v1/sync-in"),
            ("POST", "/v1/baseline"),
            ("POST", "/v1/op"),
            ("POST", "/v1/scan"),
            ("POST", "/v1/committed"),
            ("POST", "/v1/merge"),
            ("POST", "/v1/checkpoint"),
            ("POST", "/v1/restore"),
            ("POST", "/v1/restore-manifest"),
            ("POST", "/v1/restore-heads"),
            ("POST", "/v1/media-plan"),
            ("POST", "/v1/load-media"),
            ("POST", "/v1/read-only-command"),
            ("POST", "/v1/video-edit"),
            ("POST", "/v1/ocr-file"),
            ("POST", "/v1/transcribe-file"),
        ];
        if !known.iter().any(|(_, p)| *p == path) {
            return Err(fail(404, "not_found", "unknown endpoint"));
        }
        if !known.contains(&(method, path)) {
            return Err(fail(405, "method_not_allowed", "wrong method"));
        }
        let args: Value = if method == "POST" {
            serde_json::from_slice(body)
                .map_err(|_| fail(400, "invalid_json", "body is not JSON"))?
        } else {
            Value::Null
        };
        let mut state = self
            .state
            .lock()
            .map_err(|_| fail(500, "state_poisoned", "daemon state unavailable"))?;
        match path {
            "/v1/hello" => Ok(json!({
                "sandbox_public_key": self.public_key,
                "sandbox_pq_public_key": self.pq_public_key,
                "sandbox_id": self.cfg.sandbox_id,
                "job_id": self.cfg.job_id,
                "project_id": self.cfg.project_id,
                "has_key": state.tree.is_some(),
                "checkpoint_format": 1,
                "hydrated": state.tree.as_ref().is_some_and(|tree| tree.hydrated),
                "files": state.tree.as_ref().map_or(0, |t| t.paths().len()),
            })),
            "/v1/key" => self.key(&mut state, &args),
            "/v1/ocr-file" | "/v1/transcribe-file" => {
                let tree = state
                    .tree
                    .as_mut()
                    .ok_or_else(|| fail(409, "no_key", "the Project key was not handed over"))?;
                if tree.needs_reconciliation {
                    return Err(fail(
                        409,
                        "checkpoint_reconciliation_required",
                        "reconcile current heads first",
                    ));
                }
                let plan = if path == "/v1/ocr-file" {
                    OcrPlan::stage(tree, &args).map(MediaTextPlan::Ocr)
                } else {
                    TranscriptionPlan::stage(tree, &args).map(MediaTextPlan::Transcription)
                }
                .map_err(|error| {
                    fail(409, error.code(), "could not prepare the selected source")
                })?;
                drop(state);
                let text = plan.extract().map_err(|error| {
                    fail(409, error.code(), "could not extract text from the source")
                })?;
                let mut state = self
                    .state
                    .lock()
                    .map_err(|_| fail(500, "state_poisoned", "daemon state unavailable"))?;
                let tree = state
                    .tree
                    .as_mut()
                    .ok_or_else(|| fail(409, "no_key", "the Project key was not handed over"))?;
                let outcome = plan.save(tree, &text).map_err(|error| {
                    fail(
                        409,
                        error.code(),
                        "could not prepare the encrypted result file",
                    )
                })?;
                self.own_revisions(tree, &outcome.revisions);
                Ok(json!({"result": outcome.result, "revisions": outcome.revisions}))
            }
            "/v1/video-edit" => {
                let tree = state
                    .tree
                    .as_mut()
                    .ok_or_else(|| fail(409, "no_key", "the Project key was not handed over"))?;
                if tree.needs_reconciliation {
                    return Err(fail(
                        409,
                        "checkpoint_reconciliation_required",
                        "reconcile current heads first",
                    ));
                }
                let plan = crate::work::projects::sandbox_host::media_output::VideoPlan::stage(
                    tree, &args,
                )
                .map_err(|error| {
                    fail(
                        409,
                        error.code(),
                        "could not prepare the requested Project clips",
                    )
                })?;
                drop(state);
                plan.render().map_err(|error| {
                    fail(
                        409,
                        error.code(),
                        "could not render the requested Project video",
                    )
                })
            }
            "/v1/read-only-command" => {
                let tree = state
                    .tree
                    .as_mut()
                    .ok_or_else(|| fail(409, "no_key", "the Project key was not handed over"))?;
                if tree.needs_reconciliation {
                    return Err(fail(
                        409,
                        "checkpoint_reconciliation_required",
                        "reconcile current heads first",
                    ));
                }
                let view =
                    crate::work::projects::sandbox_host::read_only::CommandView::stage(tree, &args)
                        .map_err(|error| {
                            fail(
                                409,
                                error.code(),
                                "could not prepare a read-only Project view",
                            )
                        })?;
                drop(state);
                view.run().map_err(|error| {
                    fail(
                        409,
                        error.code(),
                        "could not run the confined Project command",
                    )
                })
            }
            _ => {
                let tree = state
                    .tree
                    .as_mut()
                    .ok_or_else(|| fail(409, "no_key", "the Project key was not handed over"))?;
                self.tree_endpoint(tree, path, &args)
            }
        }
    }

    fn key(&self, state: &mut State, args: &Value) -> Reply {
        if state.tree.is_some() {
            return Err(fail(409, "already_set", "key already set"));
        }
        let sealed = args["sealed_grant"]
            .as_str()
            .ok_or_else(|| fail(400, CODE_OPEN_FAILED, "grant missing"))?;
        let keypair = state
            .keypair
            .as_ref()
            .ok_or_else(|| fail(409, "already_set", "key already set"))?;
        let binding = SandboxBinding {
            sandbox_id: self.cfg.sandbox_id.clone(),
            job_id: self.cfg.job_id.clone(),
            project_id: self.cfg.project_id.clone(),
        };
        let key = keypair
            .open_grant(sealed, &binding, now_secs())
            .map_err(|e| match e {
                Error::Invalid(CODE_BINDING_MISMATCH) => fail(
                    409,
                    CODE_BINDING_MISMATCH,
                    "grant is bound to another sandbox",
                ),
                Error::Invalid(CODE_EXPIRED) => fail(409, CODE_EXPIRED, "grant expired"),
                _ => fail(400, CODE_OPEN_FAILED, "grant could not be opened"),
            })?;
        std::fs::create_dir_all(&self.cfg.project_dir).map_err(|_| {
            fail(
                500,
                "project_dir_failed",
                "cannot create the Project directory",
            )
        })?;
        if let Some(user) = &self.cfg.run_user {
            user.chown(&self.cfg.project_dir);
        }
        let mut tree = ProjectTree::new(self.cfg.project_dir.clone(), key)
            .map_err(|_| fail(400, CODE_OPEN_FAILED, "grant could not be opened"))?;
        tree.set_project(&self.cfg.project_id, self.cfg.team_id.as_deref());
        // No chat key lives in the sandbox: new files are wrapped for the Project only.
        tree.set_chat(&self.cfg.chat_id, None);
        state.tree = Some(tree);
        // Drop the key pair: the grant cannot be opened a second time.
        state.keypair = None;
        Ok(json!({"ok": true}))
    }

    fn own(&self, paths: &[PathBuf]) {
        if let Some(user) = &self.cfg.run_user {
            for path in paths {
                user.chown_with_parents(&self.cfg.project_dir, path);
            }
        }
    }

    fn own_revisions(&self, tree: &ProjectTree, revisions: &[Revision]) {
        let paths: Vec<PathBuf> = revisions
            .iter()
            .filter_map(|r| tree.resolve(&r.path).ok())
            .collect();
        self.own(&paths);
    }

    fn tree_endpoint(&self, tree: &mut ProjectTree, path: &str, args: &Value) -> Reply {
        match path {
            "/v1/checkpoint" => {
                if tree.needs_reconciliation {
                    return Err(fail(
                        409,
                        "checkpoint_reconciliation_required",
                        "reconcile before checkpointing",
                    ));
                }
                let ciphertext = tree.checkpoint().map_err(|error| {
                    fail(
                        409,
                        error.code(),
                        "could not checkpoint the Project workspace",
                    )
                })?;
                Ok(json!({"ciphertext": ciphertext}))
            }
            "/v1/restore" => {
                let ciphertext = args["ciphertext"].as_str().ok_or_else(|| {
                    fail(
                        400,
                        "checkpoint_missing",
                        "checkpoint ciphertext is required",
                    )
                })?;
                let count = tree.restore_checkpoint(ciphertext).map_err(|error| {
                    fail(409, error.code(), "could not restore the Project workspace")
                })?;
                let paths: Vec<PathBuf> = tree
                    .paths()
                    .iter()
                    .filter_map(|path| tree.resolve(path).ok())
                    .collect();
                self.own(&paths);
                Ok(json!({"restored_files": count}))
            }
            "/v1/restore-manifest" => tree.checkpoint_manifest(&args["items"]).map_err(|error| {
                fail(
                    409,
                    error.code(),
                    "could not reconcile the Project manifest",
                )
            }),
            "/v1/restore-heads" => {
                tree.accept_checkpoint_heads(&args["versions"])
                    .map_err(|error| {
                        fail(
                            409,
                            error.code(),
                            "checkpoint requires current file revisions",
                        )
                    })?;
                let dependencies = tree.restore_reconciled_dependencies();
                if let (Some(root), Some(user)) = (&dependencies, &self.cfg.run_user) {
                    user.chown_tree(root);
                }
                Ok(json!({"ok": true, "dependencies_restored": dependencies.is_some()}))
            }
            _ if tree.needs_reconciliation && path != "/v1/sync-in" => Err(fail(
                409,
                "checkpoint_reconciliation_required",
                "reconcile current heads before using the workspace",
            )),
            "/v1/media-plan" => tree.media_plan(args).map_err(|error| {
                fail(
                    409,
                    error.code(),
                    "could not resolve the Project media path",
                )
            }),
            "/v1/load-media" => {
                let mut result = tree.load_media(args).map_err(|error| {
                    fail(
                        409,
                        error.code(),
                        "could not load the encrypted Project media",
                    )
                })?;
                let path = result["path"]
                    .as_str()
                    .ok_or_else(|| fail(500, "protocol_error", "missing loaded media path"))?;
                let absolute = tree.resolve(path).map_err(|error| {
                    fail(409, error.code(), "could not resolve the loaded media path")
                })?;
                self.own(&[absolute]);
                if args.get("path").is_none() {
                    result
                        .as_object_mut()
                        .ok_or_else(|| fail(500, "protocol_error", "missing loaded media result"))?
                        .remove("path");
                }
                Ok(result)
            }
            "/v1/file-ids" => {
                let ids = tree
                    .register_links(&args["items"])
                    .map_err(|_| fail(400, "invalid_items", "item rows could not be read"))?;
                if args["plan_large_search"] == true {
                    let policy_ids = tree.search_policy_ids(&ids);
                    let (file_ids, scoped) = tree.hydration_ids(ids.clone(), &args["target_path"]);
                    let mut answer = json!({
                        "embed_ids": file_ids, "scoped": scoped,
                        "search_manifest_ids": ids, "search_policy_ids": policy_ids,
                    });
                    if policy_ids_empty(&answer) {
                        super::planned_read::attach_planned_read(tree, &args, &mut answer);
                    }
                    return Ok(answer);
                }
                let (ids, scoped) = tree.hydration_ids(ids, &args["target_path"]);
                Ok(json!({"embed_ids": ids, "scoped": scoped}))
            }
            "/v1/search-scope" => {
                let ids: Vec<String> =
                    serde_json::from_value(args["embed_ids"].clone()).map_err(|_| {
                        fail(400, "invalid_items", "expected manifest embed identifiers")
                    })?;
                let result = if args["folder"].is_null() {
                    tree.search_folder_options(&ids)
                } else {
                    tree.search_folder_file_ids(&ids, &args["folder"])
                };
                result
                    .map_err(|error| fail(409, error.code(), "could not scope the Project search"))
            }
            "/v1/sync-in" => {
                let heads = args["heads"]
                    .as_array()
                    .ok_or_else(|| fail(400, "invalid_heads", "heads must be a list"))?;
                let report = if args["keep_loaded"] == true {
                    tree.apply_linked_heads_with_mode(heads, true)
                } else {
                    tree.apply_linked_heads(heads)
                };
                let paths: Vec<PathBuf> = tree
                    .paths()
                    .iter()
                    .filter_map(|p| tree.resolve(p).ok())
                    .collect();
                self.own(&paths);
                let failed: Vec<Value> = report
                    .failed
                    .iter()
                    .map(|(id, reason)| json!({"embed_id": id, "reason": reason}))
                    .collect();
                let eager_media: Vec<_> = heads.iter().filter_map(|head| {
                    let embed_id = head["embed"]["embed_id"].as_str()?;
                    tree.media.values()
                        .find(|media| media.embed_id == embed_id && media.should_load_eagerly())
                        .map(|media| json!({"embed_id": embed_id, "revision": media.revision, "loaded": false}))
                }).collect();
                Ok(
                    json!({"written": report.written, "bytes": report.bytes, "failed": failed,
                    "eager_media": eager_media}),
                )
            }
            "/v1/baseline" => {
                if tree.files.values().any(|entry| entry.pending.is_some()) {
                    return Err(fail(
                        409,
                        "pending_writeback",
                        "cannot baseline during writeback",
                    ));
                }
                let response = self.baseline(tree)?;
                tree.hydrated = true;
                Ok(response)
            }
            "/v1/op" => {
                let operation = args["operation"]
                    .as_str()
                    .ok_or_else(|| fail(400, "invalid_operation", "operation missing"))?;
                let arguments = if args["arguments"].is_null() {
                    json!({})
                } else {
                    args["arguments"].clone()
                };
                match tree.run_op(operation, &arguments) {
                    Ok(outcome) => {
                        self.own_revisions(tree, &outcome.revisions);
                        Ok(json!({"result": outcome.result, "revisions": outcome.revisions}))
                    }
                    // A refusal is a model-facing result (same as the device executor).
                    Err(e) => Ok(json!({
                        "result": {"status": e.status(), "code": e.code(), "reason": e.code()},
                        "revisions": [],
                    })),
                }
            }
            "/v1/scan" => {
                let revisions = tree.scan_changes();
                Ok(json!({"revisions": revisions}))
            }
            "/v1/committed" => {
                let file = args["path"].as_str().unwrap_or_default();
                let embed_id = args["embed_id"].as_str().unwrap_or_default();
                let version = args["version_number"]
                    .as_i64()
                    .ok_or_else(|| fail(400, "invalid_version", "version_number missing"))?;
                tree.mark_committed(file, embed_id, version)
                    .map_err(|_| fail(404, "file_not_found", "file does not match"))?;
                Ok(json!({"ok": true}))
            }
            _ => {
                let file = args["path"]
                    .as_str()
                    .ok_or_else(|| fail(400, "invalid_path", "path missing"))?;
                let outcome = tree
                    .merge_with_head(file, &args["head"])
                    .map_err(|e| fail(400, "merge_failed", leak_free_code(e.code())))?;
                if let Ok(target) = tree.resolve(file) {
                    self.own(&[target]);
                }
                Ok(serde_json::to_value(outcome)
                    .map_err(|_| fail(500, "encode_failed", "cannot encode result"))?)
            }
        }
    }

    /// `git init` and one commit of the synced files, so commands see a clean tree.
    fn baseline(&self, tree: &ProjectTree) -> Reply {
        let dir = &self.cfg.project_dir;
        let git = |args: &[&str]| -> bool {
            Command::new("git")
                .current_dir(dir)
                .args([
                    "-c",
                    "user.name=OpenMates",
                    "-c",
                    "user.email=sandbox@localhost",
                ])
                .args(["-c", "safe.directory=*"])
                .args(args)
                .output()
                .is_ok_and(|o| o.status.success())
        };
        let ok = (dir.join(".git").exists() || git(&["init", "-q"]))
            && git(&["add", "-A"])
            && git(&["commit", "-q", "--allow-empty", "-m", "baseline"]);
        if let Some(user) = &self.cfg.run_user {
            user.chown_tree(dir);
        }
        if !ok {
            return Err(fail(500, "baseline_failed", "git baseline failed"));
        }
        Ok(json!({"files": tree.paths().len(), "revision_map": tree.revision_map()}))
    }
}

/// Executor codes are stable identifiers; anything else is hidden.
fn leak_free_code(code: &str) -> &'static str {
    match code {
        "file_not_found" => "file_not_found",
        "merge_unavailable" => "merge_unavailable",
        _ => "merge_failed",
    }
}
