//! Which paths an agent may ask to write.

use super::guard::FolderGuard;
use crate::source_host::reads::HostRoot;

#[test]
fn accepts_only_ordinary_paths_inside_the_folder() {
    let dir = tempfile::tempdir().expect("temp dir");
    let root = dir.path().join("work");
    std::fs::create_dir_all(root.join(".git")).expect("folder");
    std::fs::create_dir_all(dir.path().join("outside")).expect("folder");
    std::fs::write(root.join(".env"), "x").expect("file");
    std::os::unix::fs::symlink(dir.path().join("outside"), root.join("link")).expect("link");
    std::os::unix::fs::symlink(dir.path().join("missing"), root.join("dangling")).expect("link");
    let host = HostRoot {
        root: root.clone(),
        state_dir: dir.path().join("state"),
        policy_source: None,
    };
    let guard = FolderGuard::new(&host).expect("guard");

    assert_eq!(
        guard.writable("src/new/file.rs").expect("relative"),
        "src/new/file.rs"
    );
    let absolute = guard.root().join("a.txt");
    assert_eq!(
        guard
            .writable(&absolute.to_string_lossy())
            .expect("absolute"),
        "a.txt"
    );
    assert_eq!(guard.writable(".").expect("folder"), ".");
    for refused in [
        "/etc/passwd",
        "../x",
        "a/../../x",
        "link/x",
        "dangling",
        ".git/hooks/post-commit",
        ".GIT/config",
        "sub/.git/config",
        ".env",
        "sub/.env",
    ] {
        assert!(
            guard.writable(refused).is_err(),
            "{refused} must be refused"
        );
    }
}
