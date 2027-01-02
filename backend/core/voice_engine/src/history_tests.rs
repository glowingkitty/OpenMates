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

/// A call writes its own line into the chat, so every follow-up in a call has one.
#[test]
fn a_line_about_the_call_is_not_part_of_the_dialogue() {
    let with_line = |content: Value, stored: u64| {
        loaded(|value| {
            let line = json!({"id": "c0", "role": "system", "content": content, "category": null});
            value["rows"]
                .as_array_mut()
                .unwrap()
                .insert(0, line.clone());
            value["rows"][0]["id"] = json!("c0");
            value["rows"].as_array_mut().unwrap().push(line);
            value["rows"][3]["id"] = json!("c1");
            let sent = json!({"role": "system", "content": content});
            value["messages"]
                .as_array_mut()
                .unwrap()
                .insert(0, sent.clone());
            value["messages"].as_array_mut().unwrap().push(sent);
            value["cached"] = json!(4);
            value["stored"] = json!(stored);
        })
    };
    let event = |kind: &str, action: &str| {
        json!(json!({"schema_version": 1, "type": kind, "action": action}).to_string())
    };
    let history = History::accept(with_line(event("voice_call", "started"), 2))
        .unwrap_or_else(|problem| panic!("{problem}"));
    assert_eq!(history.messages.len(), 2);
    assert_eq!(history.category.as_deref(), Some("cooking"));
    assert!(history.unchanged(&json!(["c0", "m1", "m2", "c1", "turn"]), "turn"));
    assert!(!history.unchanged(&json!(["m1", "m2", "turn"]), "turn"));
    let rows = history.decision_rows("Next");
    assert_eq!(rows[0]["role"], "system");
    assert_eq!(rows[4], json!({"role": "user", "content": "Next"}));
    // A line never stands in for a message that is missing in the cache.
    let missing = History::accept(with_line(event("voice_call", "started"), 3)).err();
    assert_eq!(missing, Some("voice_direct_history_not_cached"));
    for other in [
        event("rules_loaded", "started"),
        event("voice_call", "other"),
        json!("Be kind"),
    ] {
        let problem = History::accept(with_line(other, 2)).err();
        assert_eq!(problem, Some("voice_direct_history_unusual"));
    }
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
