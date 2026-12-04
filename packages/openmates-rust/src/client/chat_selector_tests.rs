use super::*;

const A: &str = "aaaaaaaa-1111-4aaa-8aaa-aaaaaaaaaaaa";
const B: &str = "bbbbbbbb-2222-4bbb-8bbb-bbbbbbbbbbbb";

fn chat(id: &str, slug: Option<&str>, title: Option<&str>) -> ChatCandidate {
    ChatCandidate {
        id: id.into(),
        slug: slug.map(Into::into),
        title: title.map(Into::into),
    }
}
fn window() -> Vec<ChatCandidate> {
    vec![
        chat(A, Some("kitchen-renovation-x1"), Some("Kitchen renovation")),
        chat(B, None, Some("Trip to Lisbon")),
    ]
}
fn resolve(raw: &str) -> Result<String, ChatSelectorError> {
    ChatSelector::parse(raw)?.resolve(&window())
}

#[test]
fn full_uuid_needs_no_list_and_is_lowercased() {
    let upper = A.to_uppercase();
    let selector = ChatSelector::parse(&upper).unwrap();
    assert_eq!(selector, ChatSelector::Full(A.into()));
    assert!(!selector.needs_list());
    assert_eq!(selector.resolve(&[]).unwrap(), A);
}

#[test]
fn last_aliases_pick_first_chat_and_empty_window_errors() {
    assert_eq!(resolve("last").unwrap(), A);
    assert_eq!(resolve("LAST").unwrap(), A);
    assert_eq!(resolve("__last__").unwrap(), A);
    let error = ChatSelector::Last.resolve(&[]).unwrap_err();
    assert_eq!(
        error.message(),
        "No chats found. Run 'openmates chats list' to sync."
    );
}

#[test]
fn prefix_slug_exact_and_partial_title_resolve_in_npm_order() {
    assert_eq!(resolve("bbbbbbbb").unwrap(), B);
    assert_eq!(resolve("BBBB").unwrap(), B);
    assert_eq!(resolve("Kitchen Renovation X1").unwrap(), A);
    assert_eq!(resolve("trip to lisbon").unwrap(), B);
    assert_eq!(resolve("lisbon").unwrap(), B);
}

#[test]
fn exact_title_beats_partial_title_of_an_earlier_chat() {
    let chats = vec![
        chat(A, None, Some("Notes on trip")),
        chat(B, None, Some("Trip")),
    ];
    assert_eq!(
        ChatSelector::parse("trip")
            .unwrap()
            .resolve(&chats)
            .unwrap(),
        B
    );
}

#[test]
fn ambiguous_prefix_takes_first_match_like_npm() {
    let chats = vec![
        chat("abcd0000-0000-4000-8000-000000000001", None, None),
        chat("abcd1111-0000-4000-8000-000000000002", None, None),
    ];
    assert_eq!(
        ChatSelector::parse("abcd")
            .unwrap()
            .resolve(&chats)
            .unwrap(),
        chats[0].id
    );
}

#[test]
fn misses_and_blank_input_report_npm_wording() {
    assert_eq!(
        resolve("nothing here").unwrap_err().message(),
        "Chat 'nothing here' not found."
    );
    assert_eq!(
        resolve("nothing here").unwrap_err().code(),
        "chat_not_found"
    );
    assert_eq!(
        ChatSelector::parse("  ").unwrap_err(),
        ChatSelectorError::Empty
    );
}

#[test]
fn item_candidates_use_exact_title_and_slug_fields() {
    let item = Item {
        id: A.into(),
        title: "Draft fallback".into(),
        fields: serde_json::json!({"chat_list_title": null, "slug": "my-slug"}),
        ..Item::default()
    };
    let candidate = ChatCandidate::from_item(&item);
    assert_eq!(candidate.title, None);
    assert_eq!(candidate.slug.as_deref(), Some("my-slug"));
}
