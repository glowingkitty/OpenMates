//! npm-compatible chat export layout: YAML, names, paths, code and transcripts.
use super::*;

#[test]
fn yaml_matches_npm_serializer_for_quotes_blocks_and_lists() {
    let yaml = serialize_to_yaml(
        &[
            (
                "chat".into(),
                Yaml::Map(vec![
                    entry("title", json!("Plan: v2")),
                    entry("summary", Value::Null),
                ]),
            ),
            (
                "messages".into(),
                Yaml::List(vec![Yaml::Map(vec![
                    entry("role", json!("user")),
                    entry("content", json!("line one\nline two")),
                ])]),
            ),
        ],
        0,
    );
    assert_eq!(
        yaml,
        "chat:\n  title: \"Plan: v2\"\n  summary: null\nmessages:\n  -\n    role: user\n    content: |\n      line one\n      line two\n"
    );
}

#[test]
fn filename_base_uses_timestamp_and_strips_reserved_characters() {
    assert_eq!(
        filename_base(0.0, Some("a/b:c?")),
        "1970-01-01_00-00-00_abc"
    );
    assert_eq!(
        filename_base(0.0, None),
        "1970-01-01_00-00-00_Untitled Chat"
    );
}

#[test]
fn relative_paths_cannot_leave_the_export_root() {
    assert_eq!(safe_relative("../../etc/./passwd"), "etc/passwd");
    assert_eq!(safe_relative("src\\main.rs"), "src/main.rs");
}

#[test]
fn code_embed_uses_path_then_name_then_language_fallback() {
    let id = "0123456789abcdef";
    let named = code_entry(id, &json!({"code": "x", "file_path": "../src/a.py"})).unwrap();
    assert_eq!(named.path, "code/src/a.py");
    let bare = code_entry(id, &json!({"content": "x", "language": "TypeScript"})).unwrap();
    assert_eq!(bare.path, "code/01234567.ts");
    assert!(code_entry(id, &json!({"code": ""})).is_none());
    assert_eq!(ext_for_lang("Zig"), "zig");
}

#[test]
fn transcript_is_named_after_the_first_video_title() {
    let content = json!({"results": [{"metadata": {"title": "My Talk!"}, "url": "https://v", "transcript": "hello"}]});
    let entry = transcript_entry("abcdef0123", &content).unwrap();
    assert_eq!(entry.path, "transcripts/my_talk__transcript.md");
    assert_eq!(
        entry.content,
        "# My Talk!\n\nSource: https://v\n\nhello\n\n---\n\n"
    );
}

#[test]
fn markdown_drops_fenced_embed_json_only() {
    let text = "Here:\n```json_embed\n{\"type\":\"code\"}\n```\nafter\n```rust\nfn x(){}\n```";
    assert_eq!(
        strip_embed_blocks(text),
        "Here:\n\nafter\n```rust\nfn x(){}\n```"
    );
}
