//! Folding agent events into what clients show.

use super::*;
use serde_json::json;

fn page(events: serde_json::Value, working: bool) -> AgentEventPage {
    let last = events.as_array().map_or(0, Vec::len);
    serde_json::from_value(json!({
        "agent": "claude", "working": working, "last": last, "events": events,
        "next": last, "more": false, "gap": false,
    }))
    .expect("page")
}

#[test]
fn shows_text_steps_answers_and_the_end_and_ignores_a_repeated_page() {
    let page = page(
        json!([
            {"seq": 1, "kind": "user", "text": "hi"},
            {"seq": 2, "kind": "model", "model": "m-1"},
            {"seq": 3, "kind": "text", "item": "a", "text": "Hel"},
            {"seq": 4, "kind": "text", "item": "a", "text": "lo"},
            {"seq": 5, "kind": "step", "item": "s", "tool": "Write", "target": "a.txt", "state": "running"},
            {"seq": 6, "kind": "question", "question": "q", "action": "write", "paths": ["a.txt"], "detail": ""},
            {"seq": 7, "kind": "answered", "question": "q", "allowed": true},
            {"seq": 8, "kind": "step", "item": "s", "tool": "Write", "target": "a.txt", "state": "completed"},
            {"seq": 9, "kind": "ended", "outcome": "usage_limit", "resets_at": 5},
        ]),
        false,
    );
    let mut view = AgentView::default();
    view.apply(&page);
    let once = view.clone();
    view.apply(&page);
    assert_eq!(view, once);
    assert!(!view.working);
    assert_eq!(view.parts.len(), 5);
    assert!(
        matches!(&view.parts[1], AgentPart::Text { text, model: Some(model), .. }
        if text == "Hello" && model == "m-1")
    );
    assert!(matches!(
        &view.parts[2],
        AgentPart::Step {
            state: StepState::Completed,
            ..
        }
    ));
    assert!(matches!(
        &view.parts[3],
        AgentPart::Question {
            allowed: Some(true),
            ..
        }
    ));
    assert!(matches!(
        &view.parts[4],
        AgentPart::Notice {
            outcome: TurnOutcome::UsageLimit,
            resets_at: Some(5),
            ..
        }
    ));
}

fn turn(answer: &str, picture: serde_json::Value) -> AgentView {
    let mut view = AgentView::default();
    view.apply(&page(
        json!([
            {"seq": 1, "kind": "user", "text": "What is the capital of Australia?"},
            {"seq": 2, "kind": "text", "item": "a", "text": answer},
            {"seq": 3, "kind": "picture", "data": picture},
            {"seq": 4, "kind": "ended", "outcome": "completed"},
        ]),
        false,
    ));
    view
}

#[test]
fn shows_a_picture_only_after_the_strict_check() {
    let good = json!({"template": "fact", "answer": "Canberra", "emoji": "\u{1f998}"});
    let view = turn("It is Canberra.", good);
    let picture = view.picture("en").expect("picture");
    assert_eq!(picture["answer"], "Canberra");
    // Only the checked form may reach a shell.
    let shown = serde_json::to_string(&view).expect("view");
    assert!(!shown.contains("template"));

    for bad in [
        json!({"template": "script", "answer": "x"}),
        json!({"template": "fact", "answer": "453 000 people"}),
        json!("text"),
    ] {
        assert_eq!(turn("It is Canberra.", bad).picture("en"), None);
    }
}

#[test]
fn a_new_question_drops_the_old_picture() {
    let data = json!({"template": "fact", "answer": "Canberra", "emoji": "\u{1f998}"});
    let mut view = turn("It is Canberra.", data);
    let next = json!({
        "agent": "claude", "working": true, "last": 5, "next": 5, "more": false, "gap": false,
        "events": [{"seq": 5, "kind": "user", "text": "And of Peru?"}],
    });
    view.apply(&serde_json::from_value(next).expect("page"));
    assert_eq!(view.picture("en"), None);
}
