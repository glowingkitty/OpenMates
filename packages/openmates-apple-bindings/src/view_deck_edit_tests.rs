//! `DeckEditSession` and `deck_embed_edit_content` over a small normalised deck.
use super::view_deck_edit::{DeckEditError, DeckEditSession, deck_embed_edit_content};
use serde_json::{Value, json};

const DECK: &str = "<deck title=\"Plan\" aspect=\"16:9\" template=\"builtin:plain\">\n  <slide id=\"s1\">\n    <text id=\"e1\" x=\"80\" y=\"60\" w=\"1200\" h=\"120\">Hello</text>\n  </slide>\n</deck>\n";

fn json_of(text: &str) -> Value {
    serde_json::from_str(text).expect("JSON")
}

fn code(error: DeckEditError) -> String {
    let DeckEditError::Failed { code } = error;
    code
}

#[test]
fn edits_undo_redo_and_markup_round_trip() {
    let session = DeckEditSession::new();
    let handle = session.open(DECK.to_owned()).expect("opens");
    assert_eq!(session.markup(handle).expect("markup"), DECK);

    let set = json!({"op":"set_text_content","slide_id":"s1","element_id":"e1","markup":"<b>Hi</b>"});
    let applied = json_of(&session.apply(handle, set.to_string()).expect("applies"));
    assert_eq!(applied["outcome"]["outcome"], "applied");
    assert_eq!(applied["view"]["can_undo"], true);

    let add = json!({"op":"add_slide","index":null,"layout":null});
    let added = json_of(&session.apply(handle, add.to_string()).expect("adds slide"));
    assert_eq!(added["outcome"]["outcome"], "slide_created");
    assert_eq!(added["view"]["slides"].as_array().expect("slides").len(), 2);

    let edited = session.markup(handle).expect("markup");
    assert!(edited.contains("<b>Hi</b>"));
    let undone = json_of(&session.undo(handle).expect("undo"));
    assert_eq!(undone["changed"], true);
    assert_eq!(undone["view"]["slides"].as_array().expect("slides").len(), 1);
    let redone = json_of(&session.redo(handle).expect("redo"));
    assert_eq!(redone["view"]["slides"].as_array().expect("slides").len(), 2);
    assert_eq!(session.markup(handle).expect("markup"), edited);
    let viewed = json_of(&session.view_json(handle).expect("view"));
    assert_eq!(viewed["view"]["title"], "Plan");

    let reopened = session.open(edited.clone()).expect("reopens");
    assert_eq!(session.markup(reopened).expect("markup"), edited);
    assert!(session.close(handle));
    assert!(!session.close(handle));
}

#[test]
fn error_codes_cross_unchanged() {
    let session = DeckEditSession::new();
    assert_eq!(code(session.markup(7).expect_err("unknown")), "shared_item_unknown_handle");
    let handle = session.open(DECK.to_owned()).expect("opens");
    let bad = json!({"op":"nope"}).to_string();
    assert_eq!(code(session.apply(handle, bad).expect_err("bad op")), "slides_invalid_operation");
    let open = session.open("<deck><slide>".to_owned());
    assert_eq!(code(open.expect_err("not normalised")), "slides_markup_not_normalised");
}

#[test]
fn content_builder_keeps_fields_and_sets_deck_facts() {
    let head = r#"{"type":"slides","embed_ref":"deck-1","title":"Old","slide_count":9,"version_number":1}"#;
    let toon = deck_embed_edit_content(head.to_owned(), DECK.to_owned(), 2).expect("builds");
    assert!(toon.contains("embed_ref"));
    assert!(toon.contains("slide_count: 1"));
    assert!(toon.contains("status: finished"));
    assert!(deck_embed_edit_content(head.to_owned(), DECK.to_owned(), 0).is_err());
    assert!(deck_embed_edit_content("[1]".to_owned(), DECK.to_owned(), 2).is_err());
}
