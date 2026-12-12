//! A bounded checkpoint of an npm installation matching the committed lockfile.
use super::ProjectTree;
use crate::path_rules::{PROJECT_CREDENTIAL_GLOBS, ignore_rules::Matcher};
use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use rustix::fs::{AtFlags, Dir, FileType, Mode, OFlags, fstat, open, openat, readlinkat, statat};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::Read;
use std::os::fd::{AsFd, BorrowedFd};
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Component, Path, PathBuf};

const MAX_FILES: usize = 4096;
const MAX_DEPTH: usize = 32;
const MAX_LOCK_BYTES: usize = 1024 * 1024;
const DIRECTORY: OFlags = OFlags::RDONLY
    .union(OFlags::DIRECTORY)
    .union(OFlags::NOFOLLOW)
    .union(OFlags::CLOEXEC);

#[derive(Serialize, Deserialize)]
pub(super) struct DependencyCheckpoint {
    package_hash: String,
    lock_hash: String,
    files: BTreeMap<String, DependencyFile>,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum DependencyFile {
    File { data: String, executable: bool },
    BinLink { target: String },
}

impl DependencyCheckpoint {
    pub(super) fn capture(tree: &ProjectTree, capacity: usize) -> Option<Self> {
        let package = committed_text(tree, "package.json")?;
        let lockfile = committed_text(tree, "package-lock.json")?;
        let root = open(&tree.root, DIRECTORY, Mode::empty()).ok()?;
        let modules = openat(&root, "node_modules", DIRECTORY, Mode::empty()).ok()?;
        let budget = credential_matcher()?;
        let (installed, _) = read_file(modules.as_fd(), ".package-lock.json", MAX_LOCK_BYTES)?;
        if !matches_installation(lockfile, &installed) {
            return None;
        }
        let mut files = BTreeMap::new();
        let mut remaining = capacity;
        collect(modules.as_fd(), "", &budget, &mut remaining, &mut files)?;
        if !valid_links(&files) {
            return None;
        }
        Some(Self {
            package_hash: super::super::content_hash(package),
            lock_hash: super::super::content_hash(lockfile),
            files,
        })
    }

    pub(super) fn restore(self, tree: &ProjectTree) -> Option<PathBuf> {
        if super::super::content_hash(committed_text(tree, "package.json")?) != self.package_hash
            || super::super::content_hash(committed_text(tree, "package-lock.json")?)
                != self.lock_hash
            || self.files.len() > MAX_FILES
            || !valid_links(&self.files)
        {
            return None;
        }
        let destination = tree.root.join("node_modules");
        if destination.symlink_metadata().is_ok() {
            return None;
        }
        let scratch = tree
            .root
            .join(format!(".openmates-deps-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&scratch).ok()?;
        let result = self.restore_into(&scratch).and_then(|()| {
            fs::rename(&scratch, &destination).ok()?;
            Some(destination)
        });
        if result.is_none() {
            let _ = fs::remove_dir_all(&scratch);
        }
        result
    }

    fn restore_into(self, scratch: &Path) -> Option<()> {
        let policy = credential_matcher()?;
        for (path, entry) in self.files {
            if !valid_path(&path, &policy) {
                return None;
            }
            let target = scratch.join(&path);
            fs::create_dir_all(target.parent()?).ok()?;
            match entry {
                DependencyFile::File { data, executable } => {
                    let bytes = B64.decode(data).ok()?;
                    fs::write(&target, bytes).ok()?;
                    if executable {
                        fs::set_permissions(&target, fs::Permissions::from_mode(0o755)).ok()?;
                    }
                }
                DependencyFile::BinLink { target: relative } => symlink(relative, target).ok()?,
            }
        }
        Some(())
    }
}

fn committed_text<'a>(tree: &'a ProjectTree, path: &str) -> Option<&'a str> {
    let entry = tree.files.get(path)?;
    if entry.base_version.is_none()
        || entry.pending.is_some()
        || entry.base_text.len() > MAX_LOCK_BYTES
    {
        return None;
    }
    let disk = tree.disk_text(path)?;
    (disk == entry.base_text).then_some(entry.base_text.as_str())
}

fn matches_installation(lock: &str, installed: &[u8]) -> bool {
    let (Ok(lock), Ok(installed)) = (
        serde_json::from_str::<Value>(lock),
        serde_json::from_slice::<Value>(installed),
    ) else {
        return false;
    };
    let (Some(expected), Some(actual)) = (
        lock["packages"].as_object(),
        installed["packages"].as_object(),
    ) else {
        return false;
    };
    !actual.is_empty()
        && expected.iter().all(|(path, package)| {
            path.is_empty()
                || actual.contains_key(path)
                || package["optional"] == true
                || package["dev"] == true
        })
        && actual.iter().all(|(path, package)| {
            path.starts_with("node_modules/")
                && expected.get(path).is_some_and(|candidate| {
                    ["version", "resolved", "integrity", "link"]
                        .iter()
                        .all(|field| candidate.get(*field) == package.get(*field))
                })
        })
}

fn credential_matcher() -> Option<Matcher> {
    Matcher::new(PROJECT_CREDENTIAL_GLOBS.iter().copied(), true).ok()
}

fn valid_path(path: &str, policy: &Matcher) -> bool {
    !path.is_empty()
        && path.len() <= 1024
        && !path.contains('\\')
        && path.split('/').count() <= MAX_DEPTH
        && path.split('/').all(|segment| {
            !matches!(segment, "" | "." | "..") && !segment.chars().any(char::is_control)
        })
        && !policy.ignores(path)
}

fn collect(
    dir: BorrowedFd<'_>,
    prefix: &str,
    policy: &Matcher,
    remaining: &mut usize,
    files: &mut BTreeMap<String, DependencyFile>,
) -> Option<()> {
    for entry in Dir::read_from(dir).ok()? {
        let entry = entry.ok()?;
        let name = entry.file_name().to_str().ok()?;
        if matches!(name, "." | "..") {
            continue;
        }
        let path = if prefix.is_empty() {
            name.to_owned()
        } else {
            format!("{prefix}/{name}")
        };
        *remaining = remaining.checked_sub(path.len().saturating_mul(6).saturating_add(64))?;
        if !valid_path(&path, policy) || files.len() == MAX_FILES {
            return None;
        }
        let info = statat(dir, name, AtFlags::SYMLINK_NOFOLLOW).ok()?;
        let saved = match FileType::from_raw_mode(info.st_mode) {
            FileType::Directory => {
                let child = openat(dir, name, DIRECTORY, Mode::empty()).ok()?;
                collect(child.as_fd(), &path, policy, remaining, files)?;
                continue;
            }
            FileType::RegularFile => {
                let (data, executable) = read_file(dir, name, *remaining / 4 * 3)?;
                let data = B64.encode(data);
                *remaining = remaining.checked_sub(data.len())?;
                DependencyFile::File { data, executable }
            }
            FileType::Symlink if prefix.rsplit('/').next() == Some(".bin") => {
                let target = readlinkat(dir, name, Vec::new()).ok()?.into_string().ok()?;
                *remaining = remaining.checked_sub(target.len().saturating_mul(6))?;
                DependencyFile::BinLink { target }
            }
            _ => return None,
        };
        files.insert(path, saved);
    }
    Some(())
}

fn read_file(dir: BorrowedFd<'_>, name: &str, limit: usize) -> Option<(Vec<u8>, bool)> {
    let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC;
    let file = openat(dir, name, flags, Mode::empty()).ok()?;
    let info = fstat(&file).ok()?;
    if FileType::from_raw_mode(info.st_mode) != FileType::RegularFile || info.st_nlink != 1 {
        return None;
    }
    let size = usize::try_from(info.st_size).ok()?;
    if size > limit {
        return None;
    }
    let mut bytes = Vec::with_capacity(size);
    File::from(file)
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    (bytes.len() == size).then_some((bytes, info.st_mode & 0o100 != 0))
}

fn valid_links(files: &BTreeMap<String, DependencyFile>) -> bool {
    files.iter().all(|(path, entry)| match entry {
        DependencyFile::File { .. } => true,
        DependencyFile::BinLink { target } => bin_destination(path, target)
            .is_some_and(|name| matches!(files.get(&name), Some(DependencyFile::File { .. }))),
    })
}

fn bin_destination(path: &str, target: &str) -> Option<String> {
    let (parent, _) = path.rsplit_once('/')?;
    if parent.rsplit('/').next()? != ".bin" {
        return None;
    }
    let mut stack: Vec<&str> = parent.split('/').collect();
    for part in Path::new(target).components() {
        match part {
            Component::Normal(name) => stack.push(name.to_str()?),
            Component::CurDir => {}
            Component::ParentDir => {
                stack.pop()?;
            }
            _ => return None,
        }
    }
    Some(stack.join("/"))
}
