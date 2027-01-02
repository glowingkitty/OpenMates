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

/// "And how many people live there?" needs what was said in this call, and nothing saved elsewhere.
#[test]
fn a_question_about_what_was_just_said_stays_in_the_call() {
    let follow_up = |saved: Option<f64>| {
        decision(|value| {
            value["extra"]["needs_detailed_context"] = json!(0.8);
            if let Some(saved) = saved {
                value["extra"]["direct_needs_saved"] = json!(saved);
            }
        })
    };
    assert!(follow_up(Some(0.1)).permits());
    for saved in [Some(0.2), Some(0.9), None] {
        assert_eq!(follow_up(saved).refusals(), ["needs_detailed_context"]);
    }
}

#[test]
fn slow_facts_are_answered_and_current_ones_looked_up() {
    let asked = questions();
    let tools = asked["direct_needs_tools"]["instructions"].as_str();
    let tools = tools.expect("a question");
    for current in [
        "weather",
        "prices",
        "news",
        "opening hours",
        "holds an office",
        "personal data",
    ] {
        let place = tools.find(current).expect(current);
        assert!(place < tools.find("so no:").expect("the line"), "{current}");
    }
    assert!(tools.contains("how many people live") && tools.ends_with("When unsure, answer yes."));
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
    assert_eq!(asked.len(), 13);
    assert!(asked["direct_needs_tools"]["instructions"].is_string());
    assert!(asked["complexity"].is_null());
}
