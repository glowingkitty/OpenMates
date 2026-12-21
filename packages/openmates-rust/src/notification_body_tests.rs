//! Shared-vector and idempotence tests of the notification body formatter.

use super::notification_body_text;
use serde_json::Value;

fn vectors() -> Vec<(String, String, String)> {
    let doc: Value = serde_json::from_str(include_str!("notification_body_vectors.json")).expect("vectors json");
    doc["vectors"]
        .as_array()
        .expect("vectors array")
        .iter()
        .map(|v| {
            let text = |key: &str| v[key].as_str().expect("string field").to_string();
            (text("id"), text("content"), text("body"))
        })
        .collect()
}

#[test]
fn every_shared_vector_matches() {
    for (id, content, body) in vectors() {
        assert_eq!(notification_body_text(&content), body, "vector {id}");
    }
}

#[test]
fn formatting_a_body_twice_changes_nothing() {
    for (id, _, body) in vectors() {
        assert_eq!(notification_body_text(&body), body, "idempotence {id}");
    }
}
