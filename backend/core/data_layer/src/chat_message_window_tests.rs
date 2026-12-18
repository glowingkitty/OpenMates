//! Window validation and SQL cursor construction mirror hot-message-window.js.

use super::*;

fn window(value: Value, maximum: i64) -> Result<Window, Failure> {
    parse_window(
        value.as_object().expect("test fixture is an object"),
        maximum,
    )
}

#[test]
fn latest_rejects_a_cursor() {
    assert!(window(json!({"chat_id":"c","direction":"latest","limit":5}), 101).is_ok());
    assert!(
        window(
            json!({"chat_id":"c","direction":"latest","limit":5,"cursor_timestamp":1}),
            101
        )
        .is_err()
    );
}

#[test]
fn before_requires_a_cursor_and_bounds_the_limit() {
    assert!(window(json!({"chat_id":"c","direction":"before","limit":5}), 101).is_err());
    assert!(
        window(
            json!({"chat_id":"c","direction":"before","limit":102,"cursor_timestamp":1}),
            101
        )
        .is_err()
    );
    assert!(
        window(
            json!({"chat_id":"c","direction":"before","limit":102,"cursor_timestamp":1}),
            201
        )
        .is_ok()
    );
}

#[test]
fn unknown_keys_and_unsafe_integers_are_refused() {
    assert!(
        window(
            json!({"chat_id":"c","direction":"latest","limit":5,"extra":1}),
            101
        )
        .is_err()
    );
    assert!(
        window(json!({"chat_id":"c","direction":"before","limit":5,"cursor_timestamp":9007199254740992_i64}), 101)
            .is_err()
    );
}

#[test]
fn tuple_cursor_uses_byte_order_tie_break() {
    let parsed = window(
        json!({"chat_id":"c","direction":"before","limit":3,"cursor_timestamp":7,"cursor_message_id":"m"}),
        101,
    )
    .expect("valid window");
    let (sql, binds) = window_query(&parsed, &TIMELINE_FIELDS);
    assert!(sql.contains("(created_at, COALESCE(NULLIF(client_message_id, ''), id::text) COLLATE \"C\") < ($2::bigint, $3::text COLLATE \"C\")"));
    assert_eq!(binds.len(), 4);
}

#[test]
fn timestamp_only_cursor_is_inclusive_before_and_strict_after() {
    let before = window(
        json!({"chat_id":"c","direction":"before","limit":3,"cursor_timestamp":7}),
        101,
    )
    .expect("valid");
    assert!(
        window_query(&before, &TIMELINE_FIELDS)
            .0
            .contains("created_at <= $2::bigint")
    );
    let after = window(
        json!({"chat_id":"c","direction":"after","limit":3,"cursor_timestamp":7}),
        101,
    )
    .expect("valid");
    assert!(
        window_query(&after, &TIMELINE_FIELDS)
            .0
            .contains("created_at > $2::bigint")
    );
}
