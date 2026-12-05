//! `apps design embroidery` option parsing: local file checks before any upload.
use super::*;
use std::collections::BTreeMap;

fn invocation(flags: &[(&str, Value)]) -> Invocation {
    Invocation {
        path: vec!["apps".into(), "design".into(), "embroidery".into()],
        positionals: vec![],
        flags: flags
            .iter()
            .map(|(k, v)| ((*k).to_owned(), v.clone()))
            .collect::<BTreeMap<_, _>>(),
    }
}

#[test]
fn parses_a_valid_request_with_default_output_folder() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("my logo.svg");
    std::fs::write(&file, "<svg xmlns=\"http://www.w3.org/2000/svg\"/>").unwrap();
    let request = parse(&invocation(&[
        ("file", json!(file.display().to_string())),
        ("width", json!("90")),
        ("hoop", json!("100x100")),
        ("keep-chat", json!(true)),
    ]))
    .unwrap();
    assert_eq!(request.settings.width_mm, 90.0);
    assert!(request.keep_chat);
    assert!(request.output_dir.ends_with("my logo-embroidery"));
}

#[test]
fn refuses_missing_wrong_type_and_absent_files_before_upload() {
    assert_eq!(
        parse(&invocation(&[])).err().unwrap(),
        "Missing --file <graphic.svg>."
    );
    assert_eq!(
        parse(&invocation(&[("file", json!("/nonexistent/x.svg"))]))
            .err()
            .unwrap(),
        "File not found: /nonexistent/x.svg"
    );
    let dir = tempfile::tempdir().unwrap();
    let png = dir.path().join("photo.png");
    std::fs::write(&png, b"x").unwrap();
    assert!(
        parse(&invocation(&[
            ("file", json!(png.display().to_string())),
            ("width", json!("50"))
        ]))
        .err()
        .unwrap()
        .starts_with("design embroidery needs a vector graphic (.svg).")
    );
}

#[test]
fn whitespace_paths_get_a_private_temp_copy_removed_on_drop() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("a b.svg");
    std::fs::write(&file, "<svg/>").unwrap();
    let mention = MentionFile::new(&file).ok().expect("temp copy");
    assert!(!mention.path.contains(' '));
    assert!(mention.path.ends_with("a-b.svg"));
    let temp = mention.temp_dir.clone().unwrap();
    assert!(temp.join("a-b.svg").is_file());
    drop(mention);
    assert!(!temp.exists());
}

#[test]
fn renders_npm_text_summary() {
    let request = Request {
        file: "/x/logo.svg".into(),
        output_dir: "/x/logo-embroidery".into(),
        keep_chat: true,
        settings: parse_settings(&EmbroideryArgs {
            width: Some("50".into()),
            ..Default::default()
        })
        .unwrap(),
    };
    let outcome = Outcome {
        chat_id: Some("chat-1".into()),
        chat_deleted: false,
        summaries: vec![embroidery_summary(&json!({
            "title": "Logo", "width_mm": 50, "height_mm": 40, "stitch_count": 1200,
            "thread_changes": 2, "estimated_minutes": 9, "hoop": "100x100", "fits_hoop": true,
            "notes": ["Trim jumps"]
        }))],
        saved: vec!["/x/logo-embroidery/logo.dst".into()],
        errors: vec![],
    };
    let out = render(false, &request, &outcome).ok().expect("rendered");
    assert_eq!(
        out.stdout,
        "Embroidery › Logo\n  50 x 40 mm · 1200 stitches · 2 thread changes · ~9 min\n  Hoop 100x100: true\n  · Trim jumps\nSaved /x/logo-embroidery/logo.dst\nTemporary chat kept: chat-1\n"
    );
    assert_eq!(out.exit_code, 0);
}
