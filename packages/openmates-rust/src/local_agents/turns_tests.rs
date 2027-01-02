//! A run as the questions, answers and steps of an ordinary chat.

use super::super::AgentEventPage;
use super::*;
use serde_json::{Value, json};

fn view(events: Value, working: bool) -> AgentView {
    let last = events
        .as_array()
        .and_then(|all| all.last()?["seq"].as_u64())
        .unwrap_or(0);
    let page: AgentEventPage = serde_json::from_value(json!({
        "agent": "claude", "working": working, "last": last, "events": events,
        "next": last, "more": false, "gap": false,
    }))
    .expect("page");
    let mut view = AgentView::default();
    view.apply(&page);
    view
}

fn first() -> Vec<Value> {
    vec![
        json!({"seq": 1, "kind": "user", "text": "Build it"}),
        json!({"seq": 2, "kind": "model", "model": "m-1"}),
        json!({"seq": 3, "kind": "text", "item": "a", "text": "I start."}),
        json!({"seq": 4, "kind": "step", "item": "s", "tool": "Write", "target": "a.js", "state": "completed"}),
        json!({"seq": 5, "kind": "text", "item": "b", "text": "Done."}),
        json!({"seq": 6, "kind": "ended", "outcome": "completed"}),
    ]
}

// contract-test: supporting surface=rest_api assertions=projects.local-agents.regular-chat
#[test]
fn gives_question_answer_steps_and_the_reported_model() {
    let turns = view(json!(first()), false).turns("run");
    let [turn] = turns.as_slice() else {
        panic!("one turn")
    };
    assert_eq!(turn.question_id, "local-agent-run-1-question");
    assert_eq!(turn.answer_id, "local-agent-run-1-answer");
    assert_eq!(turn.answered_by.as_deref(), Some("m-1 via Claude Code"));
    assert!(turn.finished && turn.outcome.is_none());
    assert_eq!(turn.steps[0].kind, StepKind::Write);
    let embed = &turn.steps[0].embed;
    assert_eq!(
        turn.answer,
        format!(
            "I start.\n\n```json\n{{\"type\":\"app_skill_use\",\"embed_id\":\"{embed}\"}}\n```\n\nDone."
        )
    );
}

// contract-test: supporting surface=rest_api assertions=projects.local-agents.regular-chat
#[test]
fn keeps_every_id_when_the_beginning_is_gone_and_while_it_goes_on() {
    let mut events = first();
    events.push(json!({"seq": 7, "kind": "user", "text": "And now?"}));
    events.push(json!({"seq": 8, "kind": "step", "item": "t", "tool": "Bash", "target": "ls", "state": "running"}));
    let whole = view(json!(events), true).turns("run");
    let rest = view(json!(events[3..]), true).turns("run");
    assert_eq!(whole.len(), 2);
    assert!(whole[0].finished && !whole[1].finished);
    assert_eq!(rest.len(), 1, "an answer without its question is left out");
    assert_eq!(rest[0].question_id, whole[1].question_id);
    assert_eq!(rest[0].steps[0].embed, whole[1].steps[0].embed);
    assert_eq!(rest[0].answered_by, None, "a model is never guessed");
}

// contract-test: supporting surface=rest_api assertions=projects.local-agents.regular-chat
#[test]
fn says_how_a_turn_ended_that_did_not_complete() {
    let events = json!([
        {"seq": 1, "kind": "user", "text": "Go"},
        {"seq": 2, "kind": "ended", "outcome": "usage_limit", "resets_at": 5},
    ]);
    let turns = view(events, false).turns("run");
    assert_eq!(turns[0].outcome, Some(TurnOutcome::UsageLimit));
    assert!(turns[0].answer.is_empty());
}

// contract-test: supporting surface=rest_api assertions=projects.local-agents.limits
#[test]
fn says_nothing_was_changed_only_when_that_is_certain() {
    let turns = |tool: &str, state: &str| {
        let events = json!([
            {"seq": 1, "kind": "user", "text": "Go"},
            {"seq": 2, "kind": "step", "item": "s", "tool": tool, "target": "a", "state": state},
            {"seq": 3, "kind": "ended", "outcome": "usage_limit", "resets_at": 5},
            {"seq": 4, "kind": "user", "text": "Go on."},
            {"seq": 5, "kind": "ended", "outcome": "usage_limit", "resets_at": 9},
        ]);
        view(events, false).turns("run")
    };
    for (tool, state, changed) in [
        ("Read", "completed", false),
        ("Write", "declined", false),
        ("Write", "completed", true),
        ("Bash", "failed", true),
        ("Unknown", "completed", true),
    ] {
        let turns = turns(tool, state);
        assert_eq!(turns[0].changed, changed, "{tool} {state}");
        assert_eq!(turns[1].changed, changed, "the next turn goes on with it");
        assert_eq!(turns[1].resets_at, Some(9));
    }
}
