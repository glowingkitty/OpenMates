//! Only a certainly complete, plain conversation is accepted.

use serde_json::{Value, json};

use super::History;

fn loaded(change: impl FnOnce(&mut Value)) -> Value {
    let mut value = json!({
        "rows": [{"id": "m1", "role": "user", "content": "Hi", "category": null},
                 {"id": "m2", "role": "assistant", "content": "Hello", "category": "cooking"}],
        "messages": [{"role": "user", "content": "Hi"}, {"role": "assistant", "content": "Hello"}],
        "failures": 0, "cached": 2, "stored": 2, "archived": 0, "clock": "Now",
    });
    change(&mut value);
    value
}

#[test]
fn accepts_the_whole_dialogue_and_notices_changes() {
    let history = History::accept(loaded(|_| {})).expect("a complete conversation");
    assert_eq!(history.category.as_deref(), Some("cooking"));
    assert!(history.unchanged(&json!(["m1", "m2", "turn"]), "turn"));
    assert!(!history.unchanged(&json!(["m1", "m2", "other"]), "turn"));
    assert!(!history.unchanged(&Value::Null, "turn"));
    let rows = history.decision_rows("Next");
    assert_eq!(rows[1]["message_id"], "m2");
    assert_eq!(rows[2], json!({"role": "user", "content": "Next"}));
}

#[test]
fn refuses_everything_that_may_be_incomplete() {
    type Change = fn(&mut Value);
    let cases: [(&str, Change); 8] = [
        ("undecrypted", |value| value["failures"] = json!(1)),
        ("unmatched", |value| value["cached"] = json!(3)),
        ("not_cached", |value| value["stored"] = json!(3)),
        ("archived", |value| value["archived"] = json!(5)),
        ("unusual", |value| {
            value["rows"][1]["role"] = json!("system")
        }),
        ("unusual", |value| value["rows"][0]["content"] = json!(" ")),
        ("unusual", |value| {
            value["messages"][1]["tool_calls"] = json!([])
        }),
        ("unusual", |value| value["rows"][0]["id"] = Value::Null),
    ];
    let problem = |value| History::accept(value).err().unwrap_or("accepted");
    for (index, (name, change)) in cases.into_iter().enumerate() {
        let expected = format!("voice_direct_history_{name}");
        assert_eq!(problem(loaded(change)), expected, "case {index}");
    }
    let unanswered = loaded(|value| {
        value["rows"][1]["role"] = json!("user");
        value["messages"][1]["role"] = json!("user");
    });
    assert_eq!(problem(unanswered), "voice_direct_history_unanswered");
    assert_eq!(problem(Value::Null), "voice_direct_history_unreadable");
}
