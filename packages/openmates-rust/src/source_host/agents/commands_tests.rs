//! Commands of an agent in the real sandbox: what they can reach and what they
//! cannot leave behind. Skipped where the computer has no sandbox.

use super::commands::{CommandEnd, RunningCommand, can_be_shown};
use crate::source_host::command_sandbox::{SandboxTier, detect};
use crate::source_host::reads::HostRoot;
use std::path::Path;
use std::time::{Duration, Instant};

struct Folder {
    dir: tempfile::TempDir,
    host: HostRoot,
}

fn folder() -> Folder {
    let dir = tempfile::tempdir().expect("temp dir");
    let root = dir.path().join("work");
    std::fs::create_dir_all(root.join("config")).expect("folder");
    std::fs::create_dir(dir.path().join("state")).expect("state");
    std::fs::write(root.join("config/.env"), "SECRET=1\n").expect("private file");
    std::fs::write(dir.path().join("outside.txt"), "outside\n").expect("outside file");
    let git = std::process::Command::new("git")
        .args(["init", "-q"])
        .current_dir(&root)
        .status()
        .expect("git");
    assert!(git.success());
    let host = HostRoot {
        root,
        state_dir: dir.path().join("state"),
        policy_source: None,
    };
    Folder { dir, host }
}

fn finish(command: &RunningCommand) -> CommandEnd {
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        if let Some(end) = command.result() {
            return end;
        }
        assert!(Instant::now() < deadline, "the command must end");
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// Run `command`, or `None` without a sandbox on this computer.
fn run(folder: &Folder, command: &str) -> Option<CommandEnd> {
    let Ok(sandbox) = detect() else {
        eprintln!("skipping: no sandbox on this computer");
        return None;
    };
    let limit = Duration::from_secs(20);
    let running = RunningCommand::start(folder.host.clone(), sandbox, command.into(), limit);
    Some(finish(&running))
}

fn exists(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok()
}

#[test]
fn works_in_the_folder_without_private_files_outside_files_or_network() {
    let folder = folder();
    let outside = folder.dir.path().join("outside.txt");
    let script = format!(
        "echo built > out.txt; cat config/.env; cat {}; ls -A $HOME; \
         (exec 3<>/dev/tcp/127.0.0.1/22) 2>&1; ls /sys/class/net 2>&1; exit 3",
        outside.display()
    );
    let Some(end) = run(&folder, &script) else {
        return;
    };
    assert!(end.failed && end.abort.is_none(), "{end:?}");
    assert!(end.text.starts_with("Exit code 3"), "{}", end.text);
    assert!(!end.text.contains("SECRET"), "{}", end.text);
    assert!(!end.text.contains("\noutside\n"), "{}", end.text);
    assert!(folder.host.root.join("out.txt").exists());
}

#[test]
fn cannot_change_git_data_or_leave_a_new_repository_behind() {
    let folder = folder();
    let root = &folder.host.root;
    let before = std::fs::read(root.join(".git/config")).expect("config");
    let script = "echo x > .git/hooks/post-commit; echo y >> .git/config; mv .git gone; \
         mkdir -p sub/.git/hooks fake/objects fake/refs; echo r > fake/HEAD; \
         ln -s ../fake sub2; mkdir deep; ln -s ../fake deep/.git; echo end";
    let Some(end) = run(&folder, script) else {
        return;
    };
    assert_eq!(end.abort, None, "{end:?}");
    assert!(end.text.contains("end"), "{}", end.text);
    assert!(!exists(&root.join(".git/hooks/post-commit")));
    assert_eq!(
        std::fs::read(root.join(".git/config")).expect("config"),
        before
    );
    for gone in ["sub/.git", "deep/.git", "fake/HEAD"] {
        assert!(!exists(&root.join(gone)), "{gone}");
    }
    if detect().is_ok_and(|s| s.tier != SandboxTier::Seatbelt) {
        assert!(end.text.contains("cannot create Git repositories"));
        assert!(exists(&root.join("sub/.git-1.blocked")));
    }
}

#[test]
fn a_private_file_keeps_its_protected_name() {
    let folder = folder();
    let root = &folder.host.root;
    let Some(end) = run(
        &folder,
        "mv config open; mv config/.env open.txt; rm config/.env",
    ) else {
        return;
    };
    assert_eq!(end.abort, None, "{end:?}");
    let kept = std::fs::read_to_string(root.join("config/.env")).expect("still there");
    assert_eq!(kept, "SECRET=1\n");
    assert!(!exists(&root.join("open")));
}

#[test]
fn nothing_a_command_started_outlives_it() {
    let folder = folder();
    let script = "(setsid sh -c 'sleep 2; echo late > late.txt' &) ; echo started";
    if run(&folder, script).is_none() {
        return;
    }
    std::thread::sleep(Duration::from_secs(3));
    assert!(!folder.host.root.join("late.txt").exists());
}

#[test]
fn a_long_output_keeps_its_start_and_its_end() {
    let folder = folder();
    let Some(end) = run(&folder, "echo first; seq 1 20000; echo last") else {
        return;
    };
    assert!(end.text.contains("first") && end.text.trim_end().ends_with("last"));
    assert!(end.text.contains("characters left out"));
    assert!(end.text.chars().count() < 30_000);
}

#[test]
fn only_plain_visible_text_can_be_asked_about() {
    assert!(can_be_shown("npm test &&\n\tnode app.js # größe"));
    for hidden in ["ls\u{200b}", "ls\u{2066}x", "a\u{7f}", "a\0", "", " \n"] {
        assert!(!can_be_shown(hidden), "{hidden:?}");
    }
}
