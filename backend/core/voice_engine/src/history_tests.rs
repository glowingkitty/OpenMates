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
    let cases: [fn(&mut Value); 8] = [
        |value| value["failures"] = json!(1),
        |value| value["cached"] = json!(3),
        |value| value["stored"] = json!(3),
        |value| value["archived"] = json!(5),
        |value| value["rows"][1]["role"] = json!("system"),
        |value| value["rows"][0]["content"] = json!(" "),
        |value| value["messages"][1]["tool_calls"] = json!([]),
        |value| value["rows"][0]["id"] = Value::Null,
    ];
    for (index, change) in cases.into_iter().enumerate() {
        assert!(History::accept(loaded(change)).is_none(), "case {index}");
    }
    let unanswered = loaded(|value| {
        value["rows"][1]["role"] = json!("user");
        value["messages"][1]["role"] = json!("user");
    });
    assert!(History::accept(unanswered).is_none());
    assert!(History::accept(Value::Null).is_none());
}
