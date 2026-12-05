//! Chat-only skill metadata fallback (`cli.apps.skill-info-chat-only`).
use super::*;

#[test]
fn chat_only_skill_comes_from_app_metadata_without_rest_route() {
    let app = json!({"id": "design", "skills": [
        {"id": "author", "name": "Author"},
        {"id": "embroidery", "name": "Embroidery", "providers": []}
    ]});
    let skill = chat_only_skill(&app, "embroidery").unwrap();
    assert_eq!(skill["name"], "Embroidery");
    assert_eq!(skill["rest_api"], false);
    assert!(chat_only_skill(&app, "missing").is_none());
    assert!(chat_only_skill(&json!({}), "author").is_none());
}
