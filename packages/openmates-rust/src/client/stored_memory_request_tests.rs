//! Detection of pending, answered, expired and malformed stored memory requests.
use super::*;

const NOW: i64 = 1_800_000_000;

fn request(user: &str, id: &str) -> String {
    format!(
        r#"{{"type":"app_settings_memories_request","user_message_id":"{user}","request_id":"{id}","requested_keys":["notes-private","memory-m1"],"auto_memory_ids":["m2"]}}"#
    )
}

fn response(user: &str) -> String {
    format!(
        r#"{{"type":"app_settings_memories_response","user_message_id":"{user}","action":"rejected","categories":[]}}"#
    )
}

fn row<'a>(id: &'a str, content: &'a str, created_at: i64) -> HistoryRow<'a> {
    HistoryRow {
        id,
        content,
        created_at,
    }
}

#[test]
fn an_unanswered_recent_request_is_pending() {
    let content = request("u1", "r1");
    let found =
        pending_memory_request(&[row("u1-memory-request-r1", &content, NOW - 60)], NOW).unwrap();
    assert_eq!(found.request_id, "r1");
    assert_eq!(found.user_message_id, "u1");
    assert_eq!(found.requested_keys, ["notes-private", "memory-m1"]);
    assert_eq!(found.auto_memory_ids, ["m2"]);
}

#[test]
fn a_later_response_of_the_same_user_message_answers_it() {
    let (req, res) = (request("u1", "r1"), response("u1"));
    let rows = [
        row("u1-memory-request-r1", &req, NOW - 60),
        row("u1-memory-response-r1", &res, NOW - 30),
    ];
    assert_eq!(pending_memory_request(&rows, NOW), None);
}

#[test]
fn a_response_for_another_request_or_message_does_not_answer_it() {
    let (req, res) = (request("u1", "r1"), response("u1"));
    let other = response("u2");
    let rows = [
        row("u1-memory-request-r1", &req, NOW - 60),
        row("u1-memory-response-r0", &res, NOW - 30),
        row("u2-memory-response-r1", &other, NOW - 20),
    ];
    assert_eq!(pending_memory_request(&rows, NOW).unwrap().request_id, "r1");
}

#[test]
fn a_response_before_the_request_does_not_answer_it() {
    let (req, res) = (request("u1", "r1"), response("u1"));
    let rows = [
        row("u1-memory-response-r1", &res, NOW - 90),
        row("u1-memory-request-r1", &req, NOW - 60),
    ];
    assert!(pending_memory_request(&rows, NOW).is_some());
}

#[test]
fn the_latest_unanswered_request_wins() {
    let (a, b) = (request("u1", "r1"), request("u2", "r2"));
    let rows = [row("a", &a, NOW - 90), row("b", &b, NOW - 60)];
    assert_eq!(pending_memory_request(&rows, NOW).unwrap().request_id, "r2");
}

#[test]
fn a_request_older_than_seven_days_is_not_answerable() {
    let content = request("u1", "r1");
    let old = NOW - STORED_MEMORY_REQUEST_TTL_SECS - 1;
    assert_eq!(
        pending_memory_request(&[row("a", &content, old)], NOW),
        None
    );
    // Milliseconds are normalized before the check.
    assert!(pending_memory_request(&[row("a", &content, (NOW - 5) * 1000)], NOW).is_some());
}

#[test]
fn malformed_requests_are_ignored() {
    let long_key = "k".repeat(300);
    let bad = [
        "not json".to_owned(),
        r#"{"type":"app_settings_memories_request","user_message_id":"u","request_id":"","requested_keys":[]}"#.to_owned(),
        r#"{"type":"app_settings_memories_request","user_message_id":"u","request_id":"r"}"#.to_owned(),
        r#"{"type":"app_settings_memories_request","request_id":"r","requested_keys":["a"]}"#.to_owned(),
        r#"{"type":"app_settings_memories_request","user_message_id":"u","request_id":"r","requested_keys":[1]}"#.to_owned(),
        format!(r#"{{"type":"app_settings_memories_request","user_message_id":"u","request_id":"r","requested_keys":["{long_key}"]}}"#),
    ];
    for content in &bad {
        assert_eq!(
            pending_memory_request(&[row("a", content, NOW)], NOW),
            None,
            "{content}"
        );
    }
}
