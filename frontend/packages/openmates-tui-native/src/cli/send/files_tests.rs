use super::*;

#[test]
fn mention_tokens_are_removed_and_text_trimmed() {
    let paths = vec!["./a.svg".to_owned()];
    assert_eq!(
        strip_file_mentions("make this @./a.svg please", &paths),
        "make this  please"
    );
    assert_eq!(strip_file_mentions("@./a.svg", &paths), "");
    assert_eq!(strip_file_mentions("look @./a.svg", &paths), "look");
}

#[test]
fn missing_file_and_directory_are_refused_before_any_upload() {
    let (blocked, message) = check("./definitely-missing-file.png").err().unwrap();
    assert!(!blocked);
    assert_eq!(message, "File not found");
    let dir = std::env::temp_dir();
    let (_, message) = check(&dir.to_string_lossy()).err().unwrap();
    assert_eq!(message, "Is a directory, not a file");
}

#[test]
fn credential_files_are_reported_as_blocked() {
    let dir = std::env::temp_dir().join(format!("om-files-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let key = dir.join("server.pem");
    std::fs::write(&key, b"secret").unwrap();
    let (blocked, message) = check(&key.to_string_lossy()).err().unwrap();
    assert!(blocked);
    assert!(message.starts_with("Blocked: .pem files"));
    let png = dir.join("a.png");
    std::fs::write(&png, b"x").unwrap();
    let ok = check(&png.to_string_lossy()).ok().unwrap();
    assert_eq!(ok.filename, "a.png");
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn home_prefix_resolves_against_home() {
    if let Some(home) = std::env::var_os("HOME") {
        assert_eq!(
            resolve_path("~/x/y.png"),
            PathBuf::from(home).join("x/y.png")
        );
    }
    assert_eq!(resolve_path("./y.png"), PathBuf::from("./y.png"));
}
