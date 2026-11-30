//! `git_land` with publishing (shared core, native source host only): when the
//! machine owner starts `openmates remote-access --publish-landed`, landing a
//! chat's commits also pushes them to the target branch's configured
//! upstream, so an approved change reaches the shared branch (for example a
//! repository whose `dev` branch deploys itself). Nothing is ever forced: the
//! push is a plain fast-forward, and the local branch moves only after the
//! upstream accepted it. spec: specifications/features/projects
//! `projects.sources.chat-worktrees` (publish-landed).

use super::git_ops::{checked_out_at, is_ancestor, rebase, require_identity};
use super::worktrees::{ChatWorktree, area_lock, record_head};
use super::worktrees_git::{branch_commit, git, head_commit, is_dirty, run};
use super::{HostError, HostResult};
use serde_json::{Value, json};
use std::ffi::OsStr;
use std::path::Path;

/// Push attempts before `publish_rejected`: the upstream may move between our
/// fetch and push when other people push to it at the same time.
const PUSH_ATTEMPTS: usize = 3;

/// The upstream of `target`: `(remote, merge_ref)` from `branch.<target>.*`.
fn upstream(repo: &Path, target: &str) -> HostResult<(String, String)> {
    let get = |key: String| -> HostResult<Option<String>> {
        let args: [&OsStr; 3] = ["config".as_ref(), "--get".as_ref(), key.as_ref()];
        let (code, value) = run(repo, &args)?;
        let value = value.trim().to_owned();
        Ok((code == Some(0) && !value.is_empty()).then_some(value))
    };
    let missing = || {
        HostError::new(
            "publish_upstream_missing",
            "The target branch has no upstream branch to publish to",
        )
    };
    let remote = get(format!("branch.{target}.remote"))?.ok_or_else(missing)?;
    let merge = get(format!("branch.{target}.merge"))?.ok_or_else(missing)?;
    // A remote of "." is a local branch: there is nothing to publish to.
    if remote == "." || remote.starts_with('-') || !merge.starts_with("refs/heads/") {
        return Err(missing());
    }
    Ok((remote, merge))
}

/// Fetch the upstream tip of `merge` from `remote`.
fn fetch(repo: &Path, remote: &str, merge: &str) -> HostResult<String> {
    git(
        repo,
        "fetch",
        &[
            "fetch".as_ref(),
            "--quiet".as_ref(),
            "--no-tags".as_ref(),
            remote.as_ref(),
            merge.as_ref(),
        ],
    )
    .map_err(|e| HostError::new("publish_failed", e.to_string()))?;
    Ok(git(
        repo,
        "rev-parse FETCH_HEAD",
        &["rev-parse".as_ref(), "FETCH_HEAD".as_ref()],
    )?
    .trim()
    .to_owned())
}

/// `Ok(true)` once pushed, `Ok(false)` when the upstream moved first.
fn push(repo: &Path, remote: &str, head: &str, merge: &str) -> HostResult<bool> {
    let refspec = format!("{head}:{merge}");
    match git(
        repo,
        "push",
        &[
            "push".as_ref(),
            "--quiet".as_ref(),
            "--porcelain".as_ref(),
            remote.as_ref(),
            refspec.as_ref(),
        ],
    ) {
        Ok(_) => Ok(true),
        Err(error) => {
            let detail = error.to_string();
            if ["rejected", "non-fast-forward", "fetch first"]
                .iter()
                .any(|needle| detail.contains(needle))
            {
                Ok(false)
            } else {
                Err(HostError::new("publish_failed", detail))
            }
        }
    }
}

/// `git_land` of a publishing host: fetch the target's upstream, rebase the
/// chat's commits onto it, push them without force (retrying when the
/// upstream moved meanwhile), then fast-forward the local target branch and
/// its clean checkout.
///
/// Success adds `published:true` and `upstream` to the `git_ops::land`
/// answer; a rebase conflict is the same `land_conflict` answer.
///
/// # Errors
/// `worktree_dirty`, `target_branch_unavailable`, `target_checked_out_dirty`,
/// `publish_upstream_missing`, `publish_diverged` (the local target has
/// commits the upstream lacks), `publish_rejected` (the upstream kept moving),
/// `publish_failed` (fetch/push failed, e.g. no credentials or network),
/// `identity_missing`, `land_failed`, `operation_failed`.
pub(crate) fn land_and_publish(worktree: &ChatWorktree) -> HostResult<Value> {
    let _guard = area_lock();
    let dir = &worktree.path;
    let repo = &worktree.source_root;
    let target = &worktree.target_branch;
    if is_dirty(dir)? {
        return Err(HostError::new(
            "worktree_dirty",
            "Commit the worktree changes before landing",
        ));
    }
    let local = branch_commit(repo, target)?
        .ok_or_else(|| HostError::new("target_branch_unavailable", "The target branch is gone"))?;
    let checkout = checked_out_at(dir, target)?;
    if let Some(path) = &checkout
        && is_dirty(path)?
    {
        return Err(HostError::new(
            "target_checked_out_dirty",
            "The target branch is checked out with uncommitted changes",
        ));
    }
    let (remote, merge) = upstream(repo, target)?;
    let mut pushed = None;
    for _ in 0..PUSH_ATTEMPTS {
        let tip = fetch(repo, &remote, &merge)?;
        if !is_ancestor(repo, &local, &tip)? {
            return Err(HostError::new(
                "publish_diverged",
                "The target branch has local commits that its upstream does not have",
            ));
        }
        let head = head_commit(dir)?;
        if !is_ancestor(dir, &tip, &head)? {
            require_identity(dir)?;
            if let Some(conflict) = rebase(dir, &tip, &head)? {
                return Ok(conflict);
            }
        }
        let head = record_head(worktree)?;
        if head == tip || push(repo, &remote, &head, &merge)? {
            pushed = Some((head, tip));
            break;
        }
    }
    let Some((head, tip)) = pushed else {
        return Err(HostError::new(
            "publish_rejected",
            "The upstream branch kept moving; try again",
        ));
    };
    // The upstream holds `head` now; the local branch follows by fast-forward
    // (its old tip is an ancestor of the fetched upstream, hence of `head`).
    let moved = match &checkout {
        Some(path) => git(
            path,
            "merge --ff-only",
            &[
                "merge".as_ref(),
                "--ff-only".as_ref(),
                "--quiet".as_ref(),
                head.as_ref(),
            ],
        ),
        None => {
            let name = format!("refs/heads/{target}");
            git(
                repo,
                "update-ref",
                &[
                    "update-ref".as_ref(),
                    name.as_ref(),
                    head.as_ref(),
                    local.as_ref(),
                ],
            )
        }
    };
    moved.map_err(|e| HostError::new("land_failed", e.to_string()))?;
    let commits = git(
        repo,
        "rev-list --count",
        &[
            "rev-list".as_ref(),
            "--count".as_ref(),
            format!("{tip}..{head}").as_ref(),
        ],
    )?
    .trim()
    .parse::<u64>()
    .map_err(|_| HostError::failed("rev-list did not return a number"))?;
    Ok(json!({
        "landed": true,
        "commit": head,
        "commits": commits,
        "target_branch": target,
        "checked_out": checkout.is_some(),
        "published": true,
        "upstream": format!("{remote}/{}", merge.trim_start_matches("refs/heads/")),
    }))
}
