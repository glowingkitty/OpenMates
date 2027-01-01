//! Folder limits of one agent run, checked by the host in addition to the
//! agent program's own limits. Protects the invariant that a user is never even
//! asked to approve something outside the allowed folder, a private file
//! (`path_policy.rs`) or Git's own data: a written Git hook or setting would run
//! later without any limits.
//! spec: specifications/features/projects `projects.local-agents.folder`.

use super::super::command_scope::private_paths;
use super::super::path_policy::PathPolicy;
use super::super::reads::HostRoot;
use super::super::{HostError, HostResult};
use std::ffi::OsStr;
use std::path::{Component, Path, PathBuf};

/// Checked folder of one run.
pub(super) struct FolderGuard {
    root: PathBuf,
    policy: PathPolicy,
    private: Vec<PathBuf>,
}

impl FolderGuard {
    /// Resolve the folder and its private files.
    ///
    /// # Errors
    /// An unavailable folder, or `confinement_unavailable` when its private
    /// files cannot be listed: then the agent must not start.
    pub(super) fn new(host: &HostRoot) -> HostResult<Self> {
        let root = host.canonical()?;
        let policy = host.policy(&root, &[], false)?;
        let private = private_paths(&root, &policy)?;
        Ok(Self {
            root,
            policy,
            private,
        })
    }

    /// Canonical allowed folder.
    pub(super) fn root(&self) -> &Path {
        &self.root
    }

    /// Existing private files and folders (absolute) the agent must not see.
    pub(super) fn private(&self) -> &[PathBuf] {
        &self.private
    }

    /// Check a path the agent wants to write; returns it relative to the folder.
    ///
    /// # Errors
    /// `invalid_path` outside the folder (also through a link), and
    /// `protected_path` for private files and Git data.
    pub(super) fn writable(&self, requested: &str) -> HostResult<String> {
        let outside = || HostError::invalid_path("Path is outside the allowed folder");
        let mut lexical = self.root.clone();
        for part in Path::new(requested).components() {
            match part {
                Component::RootDir => lexical = PathBuf::from("/"),
                Component::CurDir => {}
                Component::Normal(name) => lexical.push(name),
                // `..` after a link means something else to the kernel than to
                // a text comparison, so it is refused instead of resolved.
                Component::ParentDir | Component::Prefix(_) => return Err(outside()),
            }
        }
        let resolved = resolve(&lexical).ok_or_else(outside)?;
        let relative = resolved.strip_prefix(&self.root).map_err(|_| outside())?;
        if relative.components().any(|c| {
            c.as_os_str()
                .to_str()
                .is_none_or(|name| name.eq_ignore_ascii_case(".git"))
        }) {
            return Err(HostError::protected("Git data is not writable"));
        }
        if self
            .private
            .iter()
            .any(|private| resolved.starts_with(private))
        {
            return Err(HostError::protected("Private file"));
        }
        let text = relative.to_str().ok_or_else(outside)?;
        if text.is_empty() {
            return Ok(".".into());
        }
        if self.policy.is_private(text, resolved.is_dir())? {
            return Err(HostError::protected("Private file"));
        }
        Ok(text.to_owned())
    }

    /// Absolute form of a path returned by [`Self::writable`].
    pub(super) fn absolute(&self, relative: &str) -> PathBuf {
        if relative == "." {
            self.root.clone()
        } else {
            self.root.join(relative)
        }
    }
}

/// Resolve links in the longest existing part of `path` and append the rest.
/// A dangling link counts as existing and fails, so it cannot be written through.
fn resolve(path: &Path) -> Option<PathBuf> {
    let mut missing: Vec<&OsStr> = Vec::new();
    let mut current = path;
    while std::fs::symlink_metadata(current).is_err() {
        missing.push(current.file_name()?);
        current = current.parent()?;
    }
    let mut resolved = std::fs::canonicalize(current).ok()?;
    resolved.extend(missing.iter().rev());
    Some(resolved)
}
