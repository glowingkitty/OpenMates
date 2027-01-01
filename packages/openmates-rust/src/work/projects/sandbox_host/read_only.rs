//! A bounded read-only command view built from the same authorized Project reads as file tools.
use super::{HostedResult, ProjectTree, Value, json, normalize_path, refused};
use crate::error::Error;
use crate::source_host::{
    command_process::run_bounded,
    command_sandbox::{ConfinementPlan, GitAccess, SandboxTier, detect, linux_system_paths},
    commands::launch_command,
};
use crate::work::projects::hosted::job::HostedFileOperation;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::time::Duration;

const MAX_ARG_BYTES: usize = 8 * 1024;
const MAX_VIEW_BYTES: usize = 16 * 1024 * 1024;
const MAX_OUTPUT_BYTES: usize = 32 * 1024;
const TOOLS: &[&str] = &["rg", "jq", "python3", "python", "node"];

pub(super) struct CommandView {
    root: PathBuf,
    argv: Vec<String>,
    scope: String,
    timeout: Duration,
    file_count: usize,
}

impl Drop for CommandView {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

impl CommandView {
    pub(super) fn stage(tree: &mut ProjectTree, arguments: &Value) -> HostedResult<Self> {
        let argv = arguments["argv"].as_array().ok_or(Error::Protocol)?;
        let argv: Vec<String> = argv
            .iter()
            .map(|part| part.as_str().map(str::to_owned).ok_or(Error::Protocol))
            .collect::<Result<_, _>>()?;
        if argv.len() > 40
            || argv.iter().map(String::len).sum::<usize>() > MAX_ARG_BYTES
            || argv.iter().any(|part| part.contains('\0'))
            || !argv
                .first()
                .is_some_and(|tool| TOOLS.contains(&tool.as_str()))
        {
            return refused("read_only_command_unsupported");
        }
        let scope = match arguments["cwd"].as_str() {
            None if arguments["cwd"].is_null() => ".".to_owned(),
            Some(".") => ".".to_owned(),
            _ => normalize_path(&arguments["cwd"])?,
        };
        let duration = arguments["timeout_seconds"].as_u64().unwrap_or(8);
        if !(1..=10).contains(&duration) {
            return refused("read_only_invalid_deadline");
        }
        if !tree.hydrated {
            return refused("project_view_not_ready");
        }
        let root = std::env::temp_dir()
            .canonicalize()
            .map_err(|_| Error::Protocol)?
            .join(format!("openmates-project-view-{}", uuid::Uuid::new_v4()));
        std::fs::DirBuilder::new()
            .mode(0o700)
            .create(&root)
            .map_err(|_| Error::Protocol)?;
        let mut view = Self {
            root,
            argv,
            scope,
            timeout: Duration::from_secs(duration),
            file_count: 0,
        };
        view.populate(tree)?;
        Ok(view)
    }

    fn populate(&mut self, tree: &mut ProjectTree) -> HostedResult<()> {
        let listing = tree.run_job(
            HostedFileOperation::List,
            json!({"path": self.scope}),
            uuid::Uuid::new_v4().to_string(),
            true,
        )?;
        if listing.result["truncated"] == true {
            return refused("read_only_view_too_large");
        }
        let entries = listing.result["entries"]
            .as_array()
            .ok_or(Error::Protocol)?;
        let mut total_bytes = 0;
        for result in entries {
            let path = normalize_path(&result["path"])?;
            let Some(entry) = tree.files.get(&path) else {
                // Binary placeholders remain available through the media tool.
                continue;
            };
            if entry.base_version.is_none() {
                continue;
            }
            // Use committed bytes held in the daemon. The command workspace can
            // contain symlinks or uncommitted writes that do not belong in this view.
            let content = &entry.base_text;
            let target = self.root.join(path);
            let parent = target.parent().ok_or(Error::Protocol)?;
            self.file_count += 1;
            total_bytes += content.len();
            if total_bytes > MAX_VIEW_BYTES {
                return refused("read_only_view_too_large");
            }
            std::fs::create_dir_all(parent).map_err(|_| Error::Protocol)?;
            std::fs::write(target, content).map_err(|_| Error::Protocol)?;
        }
        if self.scope != "." && !self.root.join(&self.scope).is_dir() {
            return refused("read_only_scope_empty");
        }
        Ok(())
    }

    pub(super) fn run(self) -> HostedResult<Value> {
        let sandbox =
            detect().map_err(|_| super::HostedFileError::Refused("confinement_unavailable"))?;
        if !matches!(
            sandbox.tier,
            SandboxTier::Bubblewrap | SandboxTier::BubblewrapAppArmor
        ) {
            return refused("confinement_unavailable");
        }
        let system = linux_system_paths()
            .into_iter()
            .filter(|entry| entry.path != Path::new("/etc"))
            .collect();
        let plan = ConfinementPlan {
            root: self.root.clone(),
            cwd: self.root.join(&self.scope),
            root_read_only: true,
            git: GitAccess::default(),
            keep: Default::default(),
            masked: Vec::new(),
            system,
            scratch: PathBuf::new(),
        };
        let mut argv = [
            "/usr/bin/prlimit",
            "--as=536870912",
            "--fsize=8388608",
            "--nofile=64",
            "--nproc=64",
            "--",
        ]
        .into_iter()
        .map(str::to_owned)
        .collect::<Vec<_>>();
        argv.extend(self.argv.iter().cloned());
        let command = launch_command(&sandbox, &plan, &argv)
            .map_err(|_| super::HostedFileError::Refused("confinement_unavailable"))?;
        let outcome =
            run_bounded(command, self.timeout, MAX_OUTPUT_BYTES).map_err(|_| Error::Protocol)?;
        Ok(json!({
            "scope": self.scope,
            "file_count": self.file_count,
            "stdout": outcome.stdout.text(), "stderr": outcome.stderr.text(),
            "truncated": outcome.stdout.truncated() || outcome.stderr.truncated(),
            "exit_code": outcome.exit_code, "timed_out": outcome.timed_out,
            "elapsed_ms": outcome.duration.as_millis(), "writeback": false,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::work::projects::sandbox_host::tests_support::{head, new_tree};

    #[test]
    fn stages_only_committed_allowed_text_in_requested_folder() {
        let project = tempfile::tempdir().unwrap();
        let mut tree = new_tree(project.path());
        tree.hydrated = true;
        tree.apply_heads(&[
            head("src/overview.txt", "authorized text", 1),
            head("src/ignored.txt", "ignored text", 1),
            head(".gitignore", "src/ignored.txt", 1),
            head("outside.txt", "outside requested folder", 1),
        ]);
        std::fs::write(project.path().join("src/overview.txt"), "uncommitted").unwrap();
        let view = CommandView::stage(
            &mut tree,
            &json!({
                "argv": ["rg", "authorized"], "cwd": "src", "timeout_seconds": 5,
            }),
        )
        .unwrap();
        assert_eq!(view.file_count, 1);
        assert_eq!(
            std::fs::read_to_string(view.root.join("src/overview.txt")).unwrap(),
            "authorized text"
        );
        assert!(!view.root.join("src/ignored.txt").exists());
        assert!(!view.root.join("outside.txt").exists());
        let discarded = view.root.clone();
        drop(view);
        assert!(!discarded.exists());
        assert!(CommandView::stage(&mut tree, &json!({"argv": ["rg"], "cwd": ".."})).is_err());
        assert!(CommandView::stage(&mut tree, &json!({"argv": ["bash", "-c", "true"]})).is_err());
    }
}
