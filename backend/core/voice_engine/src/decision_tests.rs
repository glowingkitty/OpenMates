//! Which decisions permit a prepared answer.

use serde_json::{Value, json};

use super::{Decision, questions};

fn decision(change: impl FnOnce(&mut Value)) -> Decision {
    let mut value = json!({"mate_id": "m", "category": "c", "language": "en", "supportive": false, "extra": {
        "direct_needs_tools": 0.1, "needs_detailed_context": 0.1, "needs_related_work": 0.1,
        "china_sensitive": 0.1, "enable_subchats": 0.1, "model_llm": 0.1, "model_image": 0.1,
        "model_video": 0.1, "model_audio": 0.1, "complexity": "low", "preview": "none",
    }});
    change(&mut value);
    serde_json::from_value(value).expect("a decision")
}

#[test]
fn permits_only_simple_questions_with_every_answer_present() {
    assert!(decision(|_| {}).permits());
    let cases: [fn(&mut Value); 9] = [
        |value| value["supportive"] = json!(true),
        |value| value["extra"]["direct_needs_tools"] = json!(0.35),
        |value| value["extra"]["model_image"] = json!(0.6),
        |value| value["extra"]["complexity"] = json!("medium"),
        |value| {
            value["extra"]["complexity"] = json!("medium");
            value["extra"]["direct_needs_reasoning"] = json!(0.35);
        },
        |value| {
            value["extra"]["complexity"] = json!("high");
            value["extra"]["direct_needs_reasoning"] = json!(0.0);
        },
        |value| {
            value["extra"]
                .as_object_mut()
                .map(|extra| extra.remove("complexity"));
        },
        |value| value["extra"]["preview"] = json!("website"),
        |value| {
            value["extra"]
                .as_object_mut()
                .map(|extra| extra.remove("china_sensitive"));
        },
    ];
    for (index, change) in cases.into_iter().enumerate() {
        assert!(!decision(change).permits(), "case {index}");
    }
}

/// "Is it bigger than Porto?" is a comparison, and still one fact.
#[test]
fn a_comparison_of_well_known_facts_is_simple() {
    let comparison = decision(|value| {
        value["extra"]["complexity"] = json!("medium");
        value["extra"]["direct_needs_reasoning"] = json!(0.1);
    });
    assert!(comparison.permits());
}

#[test]
fn names_the_questions_that_refused() {
    assert!(decision(|_| {}).refusals().is_empty());
    let refused = decision(|value| {
        value["extra"]["direct_needs_tools"] = json!(0.9);
        value["extra"]["complexity"] = json!("high");
    });
    assert_eq!(refused.refusals(), ["direct_needs_tools", "complexity"]);
}

#[test]
fn asks_every_question_it_reads() {
    let asked = questions();
    let asked = asked.as_object().expect("an object");
    assert_eq!(asked.len(), 12);
    assert!(asked["direct_needs_tools"]["instructions"].is_string());
    assert!(asked["complexity"].is_null());
}
