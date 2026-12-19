//! Cursor parsing and page aggregation mirror chat-sync operations.test.js.

use super::*;

fn row(revision: i64, chat: Option<&str>, key: Option<&str>, kinds: i32) -> ChangeRow {
    ChangeRow {
        revision,
        chat_id: chat.map(str::to_owned),
        key: key.map(str::to_owned),
        kinds,
    }
}

#[test]
fn lane_cursor_requires_matching_epoch_and_digits() {
    assert_eq!(parse_lane_cursor("e1:42", "e1"), Some(42));
    assert_eq!(parse_lane_cursor("e2:42", "e1"), None);
    assert_eq!(parse_lane_cursor("e1:4:2", "e1"), None);
    assert_eq!(parse_lane_cursor("e1:-4", "e1"), None);
    assert_eq!(parse_lane_cursor("e1:", "e1"), None);
}

#[test]
fn aggregate_merges_kinds_per_chat_and_keeps_markers() {
    let rows = [
        row(1, Some("a"), Some("ha"), 1),
        row(2, Some("a"), Some("ha"), 8),
        row(3, Some("b"), Some("hb"), 256),
        row(4, None, None, 512),
    ];
    let page = aggregate(&rows);
    assert_eq!(page.changes.len(), 1);
    assert_eq!(page.changes[0].kinds, 9);
    assert_eq!(page.last_opened, Some(Some("b".to_owned())));
    assert!(page.due_soon);
}

#[test]
fn kind_names_follow_bit_order() {
    assert_eq!(kind_names(1 | 16 | 128), ["metadata", "draft", "moved"]);
}
