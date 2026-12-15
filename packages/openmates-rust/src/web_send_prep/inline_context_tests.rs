//! Web `inlineContext` op: admit payload fitting and per-phase ack decisions.
use super::*;

fn call(input: Value) -> Result<Value, String> {
    inline_context_json(&input.to_string()).map(|out| serde_json::from_str(&out).expect("json"))
}

#[test]
fn attach_puts_both_phases_into_the_admit_payload() {
    let out = call(json!({"op": "attach", "payload": {"chat_id": "c"},
        "routing": {}, "details": {"custom_memory_documents": []}}))
    .expect("attach");
    assert_eq!(out["payload"]["chat_id"], "c");
    assert_eq!(out["payload"]["inline_context"]["routing"], json!({}));
    assert_eq!(out["payload"]["inline_context"]["details"]["custom_memory_documents"], json!([]));
}

#[test]
fn attach_without_routing_carries_only_details() {
    let out = call(json!({"op": "attach", "payload": {"chat_id": "c"},
        "details": {"memory_catalog": []}}))
    .expect("attach");
    assert!(out["payload"]["inline_context"].get("routing").is_none());
    assert_eq!(out["payload"]["inline_context"]["details"]["memory_catalog"], json!([]));
}

#[test]
fn attach_returns_null_when_the_frame_would_be_too_large() {
    let big = "x".repeat(200 * 1024);
    let out = call(json!({"op": "attach", "payload": {"chat_id": "c"},
        "routing": {}, "details": {"project_context_documents": [big]}}))
    .expect("attach");
    assert!(out["payload"].is_null());
}

#[test]
fn attach_refuses_non_object_phases() {
    assert!(call(json!({"op": "attach", "payload": {}, "routing": [], "details": {}})).is_err());
}

#[test]
fn ack_maps_each_status_to_an_action() {
    for (status, action) in [("accepted", "stored"), ("duplicate", "stored"),
        ("not_applied", "resend"), ("rejected", "rejected")] {
        let out = call(json!({"op": "ack", "settled": [],
            "ack": {"phase": "details", "status": status}})).expect("ack");
        assert_eq!(out, json!({"action": action, "phase": "details"}));
    }
}

#[test]
fn ack_refuses_a_repeated_phase_and_an_unknown_status() {
    assert!(call(json!({"op": "ack", "settled": ["routing"],
        "ack": {"phase": "routing", "status": "accepted"}})).is_err());
    assert!(call(json!({"op": "ack", "settled": [],
        "ack": {"phase": "details", "status": "maybe"}})).is_err());
    assert!(call(json!({"op": "nope"})).is_err());
}
