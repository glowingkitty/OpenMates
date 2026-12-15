//! Checkpoint encryption, scope, revision and retry checks.
use super::tests_support::*;
use super::{json, seal};
use crate::crypto::media::{MEDIA_ENCRYPTION_V2, encrypt_media_v2};
use base64::{Engine as _, engine::general_purpose::STANDARD};

// contract-test: supporting surface=rest_api assertions=projects.sandbox.lifetime
#[test]
fn checkpoint_restores_bounded_npm_dependencies_only_for_current_matching_lock() {
    use std::fs;
    use std::os::unix::fs::symlink;

    let package = r#"{"name":"fixture","dependencies":{"tiny":"1.0.0"}}"#;
    let lock = r#"{"packages":{"":{"name":"fixture"},"node_modules/tiny":{"version":"1.0.0"}}}"#;
    let installed = r#"{"packages":{"node_modules/tiny":{"version":"1.0.0"}}}"#;
    let tracked = [("package.json", package), ("package-lock.json", lock)];
    let old_dir = tempfile::tempdir().unwrap();
    let mut old = new_tree(old_dir.path());
    let heads: Vec<_> = tracked
        .iter()
        .map(|(path, text)| head(path, text, 1))
        .collect();
    assert_eq!(old.apply_heads(&heads).written, 2);
    let modules = old_dir.path().join("node_modules");
    fs::create_dir_all(modules.join(".bin")).unwrap();
    fs::create_dir_all(modules.join("tiny")).unwrap();
    fs::write(modules.join(".package-lock.json"), installed).unwrap();
    fs::write(modules.join("tiny/cli.js"), "module.exports = 42;").unwrap();
    symlink("../tiny/cli.js", modules.join(".bin/tiny")).unwrap();
    let ciphertext = old.checkpoint().unwrap();
    assert!(!ciphertext.contains("module.exports"));

    let links = tracked.map(|(path, _)| json!({
        "item_type": "embed",
        "project_item_id": embed_id(path),
        "target_id_encrypted": seal(&embed_id(path), &project_key()).unwrap(),
        "encrypted_metadata": seal(&json!({"path": path, "source": "hosted"}).to_string(), &project_key()).unwrap(),
    }));
    for changed in [false, true] {
        let fresh_dir = tempfile::tempdir().unwrap();
        let mut fresh = new_tree(fresh_dir.path());
        assert_eq!(fresh.restore_checkpoint(&ciphertext).unwrap(), 2);
        assert!(!fresh_dir.path().join("node_modules").exists());
        assert!(fresh.restore_reconciled_dependencies().is_none());
        fresh.checkpoint_manifest(&json!(links)).unwrap();
        let revision = if changed {
            assert_eq!(
                fresh
                    .apply_heads(&[head("package-lock.json", "{}", 2)])
                    .written,
                1
            );
            2
        } else {
            1
        };
        fresh
            .accept_checkpoint_heads(
                &json!({embed_id("package.json"): 1, embed_id("package-lock.json"): revision}),
            )
            .unwrap();
        if changed {
            assert!(fresh.restore_reconciled_dependencies().is_none());
            assert!(!fresh_dir.path().join("node_modules").exists());
        } else {
            let restored = fresh.restore_reconciled_dependencies().unwrap();
            assert_eq!(
                fs::read_to_string(restored.join(".bin/tiny")).unwrap(),
                "module.exports = 42;"
            );
        }
    }

    symlink("../../package.json", modules.join(".bin/escape")).unwrap();
    assert!(
        old.checkpoint().is_ok(),
        "an unsafe install must not prevent saving Project files"
    );
    let new_dir = tempfile::tempdir().unwrap();
    let mut fresh = new_tree(new_dir.path());
    fresh
        .restore_checkpoint(&old.checkpoint().unwrap())
        .unwrap();
    assert!(
        fresh.pending_dependencies.is_none(),
        "an escaping link excludes the installation"
    );
}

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

// contract-test: supporting surface=rest_api assertions=projects.sandbox.lifetime,projects.sandbox.media-loading
#[test]
fn checkpoint_keeps_only_materialized_media_and_reconciles_changed_heads() {
    let old_dir = tempfile::tempdir().unwrap();
    let mut old = new_tree(old_dir.path());
    let clip = "clips/intro.mp4";
    let unused = "clips/unused.mp4";
    let pdf = "quarter.pdf";
    let key = [17; 32];
    let media_head = |path: &str, mime: &str, revision: u64| {
        let mut row = head(path, "", revision);
        row["embed"]["encrypted_content"] = json!(
            seal(
                &json!({
                    "type": "file", "filename": path, "file_type": mime,
                    "aes_key": STANDARD.encode(key), "encryption": MEDIA_ENCRYPTION_V2,
                })
                .to_string(),
                &EMBED_KEY,
            )
            .unwrap()
        );
        row
    };
    let links = [clip, unused, pdf].map(|path| json!({
        "item_type": "embed",
        "project_item_id": embed_id(path),
        "target_id_encrypted": seal(&embed_id(path), &project_key()).unwrap(),
        "encrypted_metadata": seal(&json!({"path": path, "source": "hosted"}).to_string(), &project_key()).unwrap(),
    }));
    assert!(
        old.apply_heads(&[
            media_head(clip, "video/mp4", 1),
            media_head(unused, "video/mp4", 1),
            media_head(pdf, "application/pdf", 1),
        ])
        .failed
        .is_empty()
    );
    old.media
        .get_mut(clip)
        .unwrap()
        .materialize_ciphertext(
            old_dir.path(),
            clip,
            &encrypt_media_v2(b"selected synthetic clip", &key).unwrap(),
        )
        .unwrap();
    old.media.get_mut(pdf).unwrap().search_pages = vec!["Q3 revenue: 942,000".to_owned()];
    let ciphertext = old.checkpoint().unwrap();
    assert!(!ciphertext.contains("selected synthetic clip") && !ciphertext.contains("Q3 revenue"));

    let new_dir = tempfile::tempdir().unwrap();
    let mut reopened = new_tree(new_dir.path());
    assert_eq!(reopened.restore_checkpoint(&ciphertext).unwrap(), 3);
    assert_eq!(
        std::fs::read(new_dir.path().join(clip)).unwrap(),
        b"selected synthetic clip"
    );
    assert!(!new_dir.path().join(unused).exists());
    assert_eq!(reopened.media[pdf].search_pages, ["Q3 revenue: 942,000"]);
    let plan = reopened.checkpoint_manifest(&json!(links)).unwrap();
    assert_eq!(plan["loaded_versions"][embed_id(clip)], 1);
    assert!(
        reopened
            .apply_heads(&[media_head(clip, "video/mp4", 2)])
            .failed
            .is_empty()
    );
    reopened
        .accept_checkpoint_heads(&json!({
            (embed_id(clip)): 2, (embed_id(unused)): 1, (embed_id(pdf)): 1
        }))
        .unwrap();
    assert!(!new_dir.path().join(clip).exists() && !reopened.media[clip].loaded);
    assert_eq!(reopened.media[clip].revision, 2);
}
