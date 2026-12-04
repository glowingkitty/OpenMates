//! Skip decision of the reply-settled marker: matching proof skips, every invalidation does not.
use super::reply_settled::{reply_settled_json, ReplySettled};

fn marked() -> ReplySettled {
    let mut s = ReplySettled::default();
    s.mark("chat", "ws", 4, "assistant");
    s
}

#[test]
fn skips_with_matching_marker() {
    assert!(marked().may_skip_reply_recovery("chat", "ws", 4));
}

#[test]
fn does_not_skip_without_marker() {
    assert!(!ReplySettled::default().may_skip_reply_recovery("chat", "ws", 4));
    assert!(!marked().may_skip_reply_recovery("other", "ws", 4));
}

#[test]
fn does_not_skip_after_reconnect() {
    let mut s = marked();
    s.connection_lost();
    assert!(!s.may_skip_reply_recovery("chat", "ws", 4));
}

#[test]
fn does_not_skip_on_version_or_workspace_mismatch() {
    let s = marked();
    assert!(!s.may_skip_reply_recovery("chat", "ws", 5));
    assert!(!s.may_skip_reply_recovery("chat", "ws", 3));
    assert!(!s.may_skip_reply_recovery("chat", "team", 4));
}

#[test]
fn does_not_skip_after_recovery_signal_or_reset() {
    let mut s = marked();
    s.recovery_signal("chat");
    assert!(!s.may_skip_reply_recovery("chat", "ws", 4));
    let mut s = marked();
    s.reset();
    assert!(!s.may_skip_reply_recovery("chat", "ws", 4));
}

#[test]
fn json_ops_round_trip_and_refuse_bad_input() {
    let mark =
        r#"{"op":"mark","chatId":"j1","workspace":"ws","messagesV":2,"assistantMessageId":"a"}"#;
    reply_settled_json(mark).expect("mark");
    let check = r#"{"op":"check","chatId":"j1","workspace":"ws","messagesV":2}"#;
    assert_eq!(
        reply_settled_json(check).expect("check"),
        r#"{"skip":true}"#
    );
    reply_settled_json(r#"{"op":"connectionLost"}"#).expect("lost");
    assert_eq!(
        reply_settled_json(check).expect("check"),
        r#"{"skip":false}"#
    );
    assert!(reply_settled_json(r#"{"op":"nope"}"#).is_err());
    assert!(reply_settled_json(r#"{"op":"check","chatId":"j1"}"#).is_err());
}

#[test]
fn bounded_marker_count_drops_oldest() {
    let mut s = ReplySettled::default();
    for i in 0..70 {
        s.mark(&format!("c{i}"), "ws", 2, "a");
    }
    assert!(!s.may_skip_reply_recovery("c0", "ws", 2));
    assert!(s.may_skip_reply_recovery("c69", "ws", 2));
}
