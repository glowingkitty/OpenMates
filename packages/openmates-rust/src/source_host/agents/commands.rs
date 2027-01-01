//! Runs one shell command the user said yes to, for an agent without a sandbox
//! of its own. Uses the confinement of `run_command` (writable: the allowed
//! folder; private files hidden; no network, home or host environment) and adds
//! two invariants an agent run needs: Git data stays as it was, because a hook
//! or setting written there would later run without any limits, and a private
//! file cannot leave the name it is protected by. There is no unconfined run.
//! spec: specifications/features/projects `projects.local-agents.commands`.

use super::super::HostResult;
use super::super::command_sandbox::{
    BWRAP_HOME, KeepInPlace, Sandbox, SandboxTier, linux_system_paths, macos_system_paths,
};
use super::super::command_scope::{MAX_SCAN_ENTRIES, PlanInputs, plan};
use super::super::command_stream::{ExitStatusKind, StreamEvent, spawn_streaming_capped};
use super::super::commands::{Scratch, launch_command};
use super::super::reads::HostRoot;
use super::guard::FolderGuard;
use crate::source_host::HostError;
use std::collections::{BTreeMap, BTreeSet};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, TryRecvError};
use std::time::Duration;

/// Longest command: it is always shown to the user in full.
const MAX_COMMAND: usize = 4_000;
/// Output kept while the command runs; the agent gets its start and its end.
const MAX_OUTPUT: usize = 1024 * 1024;
const OUTPUT_START: usize = 8_000;
const OUTPUT_END: usize = 20_000;
/// How often a running command looks for a stop.
const STOP_CHECK: Duration = Duration::from_millis(50);

/// What the agent gets back.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct CommandEnd {
    /// Exit state and output as text.
    pub(super) text: String,
    /// The command did not run or did not succeed.
    pub(super) failed: bool,
    /// A limit could not be kept: the whole run must end with this code.
    pub(super) abort: Option<&'static str>,
}

impl CommandEnd {
    fn refused(text: String) -> Self {
        Self {
            text,
            failed: true,
            abort: None,
        }
    }
}

/// Whether the user can judge `command` from what the question shows: it is
/// shown in full, and no character may hide or reorder a part of it.
pub(super) fn can_be_shown(command: &str) -> bool {
    let misleading = |c: char| {
        (c.is_control() && !matches!(c, '\n' | '\t'))
            || matches!(c, '\u{ad}' | '\u{61c}' | '\u{180e}' | '\u{200b}'..='\u{200f}'
                | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}'
                | '\u{fff9}'..='\u{fffb}' | '\u{e0000}'..='\u{e007f}')
    };
    !command.trim().is_empty()
        && command.chars().count() <= MAX_COMMAND
        && !command.contains(misleading)
}

/// A running command. Dropping it stops the command; the checks after it still
/// happen.
pub(super) struct RunningCommand {
    end: Receiver<CommandEnd>,
    stop: Arc<AtomicBool>,
}

impl RunningCommand {
    /// Start `command` in the folder of `host`.
    pub(super) fn start(
        host: HostRoot,
        sandbox: Sandbox,
        command: String,
        limit: Duration,
    ) -> Self {
        let (sender, end) = mpsc::channel();
        let stop = Arc::new(AtomicBool::new(false));
        let stopped = Arc::clone(&stop);
        std::thread::spawn(move || {
            let end = run(&host, &sandbox, &command, limit, &stopped).unwrap_or_else(|error| {
                CommandEnd::refused(format!("The command did not run: {error}"))
            });
            // The run may be gone already; then nobody needs the result.
            let _ = sender.send(end);
        });
        Self { end, stop }
    }

    /// End the command; its result follows shortly.
    pub(super) fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
    }

    /// The result, once there is one.
    pub(super) fn result(&self) -> Option<CommandEnd> {
        match self.end.try_recv() {
            Ok(end) => Some(end),
            Err(TryRecvError::Empty) => None,
            Err(TryRecvError::Disconnected) => Some(CommandEnd {
                // The thread ended without its checks: trust nothing after that.
                abort: Some("agent_command_failed"),
                ..CommandEnd::refused("The command failed inside OpenMates.".into())
            }),
        }
    }
}

impl Drop for RunningCommand {
    fn drop(&mut self) {
        self.stop();
    }
}

fn run(
    host: &HostRoot,
    sandbox: &Sandbox,
    command: &str,
    limit: Duration,
    stop: &AtomicBool,
) -> HostResult<CommandEnd> {
    let guard = FolderGuard::new(host)?;
    let root = guard.root().to_path_buf();
    if is_bare(&root) {
        // Its settings and hooks lie openly in the folder itself.
        return Err(HostError::new(
            "confinement_unavailable",
            "The folder is a bare Git repository",
        ));
    }
    let git = git_places(&root)?;
    let private = identities(guard.private())?;
    let seatbelt = sandbox.tier == SandboxTier::Seatbelt;
    let scratch = if seatbelt {
        Scratch::new()?
    } else {
        Scratch::none()
    };
    let mut plan = plan(
        host,
        PlanInputs {
            root: &root,
            cwd: &root,
            worktree: false,
            system: if seatbelt {
                macos_system_paths()
            } else {
                linux_system_paths()
            },
            scratch: scratch
                .path()
                .map_or_else(|| PathBuf::from(BWRAP_HOME), Path::to_path_buf),
        },
    )?;
    plan.keep = KeepInPlace {
        pinned: parents(&root, guard.private().iter().chain(git.keys())),
        read_only: git.keys().cloned().collect(),
        no_new_git: true,
    };
    let argv = ["/bin/sh".to_owned(), "-c".to_owned(), command.to_owned()];
    let launch = launch_command(sandbox, &plan, &argv)?;
    let stream = spawn_streaming_capped(launch, limit, &[], MAX_OUTPUT)
        .map_err(|e| HostError::new("launch_failed", format!("sandbox launch: {e:?}")))?;
    let mut output = String::new();
    let mut cut = false;
    let status = loop {
        if stop.load(Ordering::SeqCst) {
            stream.stop();
        }
        match stream.events().recv_timeout(STOP_CHECK) {
            Ok(StreamEvent::Output { text, .. }) => output.push_str(&text),
            Ok(StreamEvent::OutputTruncated { .. }) => cut = true,
            Ok(StreamEvent::Exit { status }) => break status,
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break ExitStatusKind::Failed { code: None },
        }
    };
    drop(scratch);
    let mut text = match status {
        ExitStatusKind::Succeeded => "Exit code 0".to_owned(),
        ExitStatusKind::Failed { code: Some(code) } => format!("Exit code {code}"),
        ExitStatusKind::Failed { code: None } => "Ended by a signal".to_owned(),
        ExitStatusKind::TimedOut => format!("Ended after the limit of {} s", limit.as_secs()),
        ExitStatusKind::Stopped => "Stopped by the user".to_owned(),
    };
    // Kept limits come first: nothing the agent reads next may depend on a
    // private file that lost its protected name.
    let moved = identities(guard.private()).map_or(true, |now| now != private);
    let blocked = block_new_git(&root, &git);
    let abort = if moved {
        Some("agent_private_files_moved")
    } else if blocked.is_err() {
        Some("agent_git_not_blocked")
    } else {
        None
    };
    if blocked.is_ok_and(|count| count > 0) {
        text.push_str(
            "\nCommands cannot create Git repositories here. The new Git data was renamed to end \
             in .blocked; ask the user to run git init.",
        );
    }
    text.push_str("\n\n");
    text.push_str(&shorten(&output, cut));
    Ok(CommandEnd {
        text,
        failed: status != ExitStatusKind::Succeeded,
        abort,
    })
}

/// Start and end of a long output: errors are usually at the end.
fn shorten(output: &str, cut: bool) -> String {
    let count = output.chars().count();
    let note = if cut {
        " Later output was dropped."
    } else {
        ""
    };
    if count <= OUTPUT_START + OUTPUT_END {
        return format!("{output}{note}");
    }
    let start: String = output.chars().take(OUTPUT_START).collect();
    let end: String = output.chars().skip(count - OUTPUT_END).collect();
    let left_out = count - OUTPUT_START - OUTPUT_END;
    format!("{start}\n[… {left_out} characters left out …]\n{end}{note}")
}

type Identity = (u64, u64);

fn identity(path: &Path) -> HostResult<Identity> {
    std::fs::symlink_metadata(path)
        .map(|m| (m.dev(), m.ino()))
        .map_err(|e| unavailable(&e))
}

fn unavailable(error: &std::io::Error) -> HostError {
    HostError::new(
        "confinement_unavailable",
        format!("Folder check failed: {error}"),
    )
}

fn identities(paths: &[PathBuf]) -> HostResult<Vec<Identity>> {
    paths.iter().map(|path| identity(path)).collect()
}

/// Every folder between `root` and the given paths, outermost first.
fn parents<'a>(root: &Path, paths: impl Iterator<Item = &'a PathBuf>) -> Vec<PathBuf> {
    let mut found = BTreeSet::new();
    for path in paths {
        found.extend(
            path.ancestors()
                .skip(1)
                .take_while(|dir| *dir != root && dir.starts_with(root))
                .map(Path::to_path_buf),
        );
    }
    // Path order puts a folder before everything inside it.
    found.into_iter().collect()
}

/// Whether Git would take `folder` itself for a repository.
fn is_bare(folder: &Path) -> bool {
    std::fs::symlink_metadata(folder.join("HEAD")).is_ok()
        && ["objects", "refs"]
            .iter()
            .all(|name| folder.join(name).is_dir())
}

/// Everything Git would take its settings and hooks from: each `.git` entry and
/// each folder that is laid out like a bare repository. Links are not followed.
fn git_places(root: &Path) -> HostResult<BTreeMap<PathBuf, Identity>> {
    let mut places = BTreeMap::new();
    let mut folders = vec![root.to_path_buf()];
    let mut visited = 0usize;
    while let Some(folder) = folders.pop() {
        if folder != root && is_bare(&folder) {
            places.insert(folder.clone(), identity(&folder)?);
            continue;
        }
        for entry in std::fs::read_dir(&folder).map_err(|e| unavailable(&e))? {
            let entry = entry.map_err(|e| unavailable(&e))?;
            visited += 1;
            if visited > MAX_SCAN_ENTRIES {
                return Err(HostError::new(
                    "confinement_unavailable",
                    "The folder has too many files to check",
                ));
            }
            // Ignoring case: on many disks `.GIT` is the same name.
            if entry.file_name().eq_ignore_ascii_case(".git") {
                places.insert(entry.path(), identity(&entry.path())?);
            } else if entry.file_type().map_err(|e| unavailable(&e))?.is_dir() {
                folders.push(entry.path());
            }
        }
    }
    Ok(places)
}

/// Rename Git data that was not there before, so Git ignores it. Nothing is
/// deleted. Runs after every process of the command has ended.
fn block_new_git(root: &Path, before: &BTreeMap<PathBuf, Identity>) -> HostResult<usize> {
    let mut blocked = 0;
    for (place, id) in git_places(root)? {
        if before.get(&place) == Some(&id) {
            continue;
        }
        let target = if place
            .file_name()
            .is_some_and(|name| name.eq_ignore_ascii_case(".git"))
        {
            place
        } else {
            place.join("HEAD")
        };
        rename_aside(&target).map_err(|e| unavailable(&e))?;
        blocked += 1;
    }
    if is_bare(root) {
        rename_aside(&root.join("HEAD")).map_err(|e| unavailable(&e))?;
        blocked += 1;
    }
    Ok(blocked)
}

fn rename_aside(path: &Path) -> std::io::Result<()> {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let free = (1..)
        .map(|n| path.with_file_name(format!("{name}-{n}.blocked")))
        .find(|candidate| std::fs::symlink_metadata(candidate).is_err());
    match free {
        Some(free) => std::fs::rename(path, free),
        None => Err(std::io::ErrorKind::AlreadyExists.into()),
    }
}
