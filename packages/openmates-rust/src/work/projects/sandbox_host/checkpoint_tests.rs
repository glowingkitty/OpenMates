//! Checkpoint encryption, scope, revision and retry checks.
use super::tests_support::*;

// contract-test: supporting surface=rest_api assertions=projects.sandbox.lifetime,projects.keys.sandbox-sealed-handover
#[test]
fn checkpoint_restores_working_text_only_with_a_matching_project_and_chat_key_scope() {
    let old_dir = tempfile::tempdir().unwrap();
    let mut old = new_tree(old_dir.path());
    assert_eq!(
        old.apply_heads(&[head("notes/quarter.txt", "Q3 revenue", 1)])
            .written,
        1
    );
    let first = old.checkpoint().unwrap();
    let second = old.checkpoint().unwrap();
    assert_ne!(first, second, "each checkpoint must use a fresh nonce");

    let new_dir = tempfile::tempdir().unwrap();
    let mut new = new_tree(new_dir.path());
    new.set_chat("another-chat", None);
    assert!(new.restore_checkpoint(&first).is_err());
    assert!(new.paths().is_empty());
    new.set_chat(CHAT, None);

    let mut tampered = second.into_bytes();
    tampered[10] = if tampered[10] == b'a' { b'b' } else { b'a' };
    assert!(
        new.restore_checkpoint(std::str::from_utf8(&tampered).unwrap())
            .is_err()
    );
    assert!(new.paths().is_empty());
    assert_eq!(new.restore_checkpoint(&first).unwrap(), 1);
    assert_eq!(
        std::fs::read_to_string(new_dir.path().join("notes/quarter.txt")).unwrap(),
        "Q3 revenue"
    );
    assert_eq!(new.revision_map()["notes/quarter.txt"]["version"], 1);
    assert!(
        new.restore_checkpoint(&first).is_err(),
        "restore must start empty"
    );

    let updated = head("notes/quarter.txt", "Q4 revenue", 2);
    assert_eq!(new.apply_heads(&[updated]).written, 1);
    assert_eq!(
        std::fs::read_to_string(new_dir.path().join("notes/quarter.txt")).unwrap(),
        "Q4 revenue"
    );
    assert_eq!(new.revision_map()["notes/quarter.txt"]["version"], 2);

    old.files.get_mut("notes/quarter.txt").unwrap().pending = Some("uncommitted value".to_owned());
    assert!(
        old.checkpoint().is_err(),
        "in-flight writes cannot be snapshotted as committed files"
    );
}
