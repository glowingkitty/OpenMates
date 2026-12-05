//! `apps skill-info` run hints for typed commands and chat-only skills.
use super::*;
use serde_json::json;

#[test]
fn typed_command_wins_over_chat_route() {
    let hint = run_hint("design", "embroidery", &json!({"rest_api": false})).unwrap();
    assert!(hint.contains("openmates apps design embroidery --file"));
}

#[test]
fn chat_only_skill_points_to_chats_new_and_rest_skill_has_no_hint() {
    let hint = run_hint(
        "design",
        "author",
        &json!({"rest_api": false, "name": "Author"}),
    )
    .unwrap();
    assert!(hint.ends_with("openmates chats new \"<request that needs Author>\""));
    assert!(run_hint("web", "search", &json!({"name": "Search"})).is_none());
}
