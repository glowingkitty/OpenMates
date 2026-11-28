//! `git_land` of a `--publish-landed` host against a real bare upstream: push, rebase onto a moved upstream, refusals.
use super::git_ops;
use super::git_publish::land_and_publish;
use super::worktrees::{ChatWorktree, WorktreeArea};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

const SOURCE: &str = "src_alpha";
const CHAT: &str = "0b7e2c1a-4f4e-4b8e-9a51-2f7d0d3c9e11";

struct Fixture {
    _dirs: Vec<tempfile::TempDir>,
    upstream: PathBuf,
    root: PathBuf,
    state: PathBuf,
}

fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args(["-c", "commit.gpgsign=false", "-C"])
        .arg(dir)
        .args(args)
        .output()
        .expect("git runs");
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8(out.stdout)
        .expect("utf8")
        .trim_end()
        .to_owned()
}

fn identity(dir: &Path) {
    git(dir, &["config", "user.name", "Test"]);
    git(dir, &["config", "user.email", "test@example.org"]);
}

fn commit_file(dir: &Path, name: &str, content: &str) -> String {
    fs::write(dir.join(name), content).expect("write");
    git(dir, &["add", name]);
    git(dir, &["commit", "-q", "-m", name]);
    git(dir, &["rev-parse", "HEAD"])
}

/// A bare upstream with one `dev` commit and a clone of it tracking `dev`.
fn fixture() -> Fixture {
    let dirs: Vec<_> = (0..4)
        .map(|_| tempfile::tempdir().expect("tempdir"))
        .collect();
    let canonical = |i: usize| fs::canonicalize(dirs[i].path()).expect("canonical");
    let (upstream, seed, root, state) = (canonical(0), canonical(1), canonical(2), canonical(3));
    git(&upstream, &["init", "-q", "--bare", "-b", "dev"]);
    git(&seed, &["init", "-q", "-b", "dev"]);
    identity(&seed);
    commit_file(&seed, "README.md", "hello\n");
    git(
        &seed,
        &["push", "-q", upstream.to_str().expect("utf8"), "dev"],
    );
    git(
        &root,
        &[
            "clone",
            "-q",
            "-b",
            "dev",
            upstream.to_str().expect("utf8"),
            ".",
        ],
    );
    identity(&root);
    Fixture {
        _dirs: dirs,
        upstream,
        root,
        state,
    }
}

impl Fixture {
    fn worktree(&self) -> ChatWorktree {
        WorktreeArea::new(&self.state)
            .ensure(&self.root, SOURCE, CHAT, None, 0)
            .expect("ensure")
            .expect("git source")
    }
    /// Someone else pushes `name` to the upstream `dev` branch.
    fn push_elsewhere(&self, name: &str) {
        let other = tempfile::tempdir().expect("tempdir");
        git(
            other.path(),
            &[
                "clone",
                "-q",
                "-b",
                "dev",
                self.upstream.to_str().expect("utf8"),
                ".",
            ],
        );
        identity(other.path());
        commit_file(other.path(), name, "theirs\n");
        git(other.path(), &["push", "-q", "origin", "dev"]);
    }
    fn upstream_dev(&self) -> String {
        git(&self.upstream, &["rev-parse", "dev"])
    }
}

fn code(result: Result<Value, super::HostError>) -> &'static str {
    result.expect_err("refused").code
}

// contract-test: supporting surface=cli assertions=projects.sources.chat-worktrees
#[test]
fn publishes_landed_commits_and_fast_forwards_the_clean_checkout() {
    let f = fixture();
    let wt = f.worktree();
    fs::write(wt.path.join("feature.txt"), "x\n").expect("write");
    let commit = git_ops::commit(&wt, "feature").expect("commit")["commit"].clone();
    let answer = land_and_publish(&wt).expect("land");
    assert_eq!(answer["landed"], true);
    assert_eq!(answer["published"], true);
    assert_eq!(answer["upstream"], "origin/dev");
    assert_eq!(answer["commit"], commit);
    assert_eq!(answer["commits"], 1);
    assert_eq!(f.upstream_dev(), commit.as_str().expect("str"));
    assert_eq!(git(&f.root, &["rev-parse", "dev"]), f.upstream_dev());
    assert_eq!(
        fs::read_to_string(f.root.join("feature.txt")).expect("read"),
        "x\n"
    );
}

// contract-test: supporting surface=cli assertions=projects.sources.chat-worktrees
#[test]
fn rebases_onto_an_upstream_that_moved_before_pushing() {
    let f = fixture();
    let wt = f.worktree();
    fs::write(wt.path.join("feature.txt"), "x\n").expect("write");
    git_ops::commit(&wt, "feature").expect("commit");
    f.push_elsewhere("other.txt");
    let answer = land_and_publish(&wt).expect("land");
    assert_eq!(answer["published"], true);
    assert_eq!(answer["commits"], 1);
    let tip = f.upstream_dev();
    assert_eq!(answer["commit"], tip.as_str());
    assert_eq!(git(&f.upstream, &["show", "dev:other.txt"]), "theirs");
    assert_eq!(git(&f.upstream, &["show", "dev:feature.txt"]), "x");
    assert_eq!(git(&f.root, &["rev-parse", "dev"]), tip);
}

// contract-test: supporting surface=cli assertions=projects.sources.chat-worktrees
#[test]
fn refuses_a_target_without_upstream_and_pushes_nothing() {
    let f = fixture();
    git(&f.root, &["branch", "--unset-upstream", "dev"]);
    let wt = f.worktree();
    fs::write(wt.path.join("feature.txt"), "x\n").expect("write");
    git_ops::commit(&wt, "feature").expect("commit");
    let before = f.upstream_dev();
    assert_eq!(code(land_and_publish(&wt)), "publish_upstream_missing");
    assert_eq!(f.upstream_dev(), before);
}

// contract-test: supporting surface=cli assertions=projects.sources.chat-worktrees
#[test]
fn refuses_a_local_target_with_unpublished_commits() {
    let f = fixture();
    let wt = f.worktree();
    fs::write(wt.path.join("feature.txt"), "x\n").expect("write");
    git_ops::commit(&wt, "feature").expect("commit");
    commit_file(&f.root, "local.txt", "mine\n");
    let before = f.upstream_dev();
    assert_eq!(code(land_and_publish(&wt)), "publish_diverged");
    assert_eq!(f.upstream_dev(), before);
}

// contract-test: supporting surface=cli assertions=projects.sources.chat-worktrees
#[test]
fn refuses_a_dirty_worktree_before_fetching() {
    let f = fixture();
    let wt = f.worktree();
    fs::write(wt.path.join("feature.txt"), "x\n").expect("write");
    assert_eq!(code(land_and_publish(&wt)), "worktree_dirty");
}
