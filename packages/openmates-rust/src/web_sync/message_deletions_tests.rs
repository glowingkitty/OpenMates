//! What a returning device removes, and what it always keeps.
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::plan_json;

fn hash(id: &str) -> String {
    format!("{:x}", Sha256::digest(id.as_bytes()))
}

fn row(chat: &str, id: &str, role: &str, status: &str) -> Value {
    json!({"chat_id": chat, "message_id": id, "role": role, "status": status})
}

fn plan(cursor: Value, page: Value, rows: Vec<Value>) -> Result<Value, String> {
    plan_json(&json!({"cursor": cursor, "page": page, "rows": rows}).to_string())
        .map(|text| serde_json::from_str(&text).unwrap())
}

fn page(deleted: &[(&str, &str)], more: bool, next: Value) -> Value {
    let deletions: Vec<Value> = deleted
        .iter()
        .map(|(chat, id)| json!({"chat_id": chat, "hashed_message_id": hash(id)}))
        .collect();
    json!({"deletions": deletions, "has_more": more, "next_cursor": next})
}

// contract-test: supporting surface=web assertions=sync.deletion.offline-device-catches-up
#[test]
fn only_named_messages_leave_and_a_missing_one_stays() {
    let rows = vec![
        row("c1", "deleted", "assistant", "synced"),
        row("c1", "not named", "assistant", "synced"),
        row("c2", "deleted", "assistant", "synced"),
        row("c1", "own", "user", "synced"),
    ];
    let out = plan(
        json!(null),
        page(&[("c1", "deleted"), ("c1", "own")], true, json!("5:a")),
        rows,
    )
    .unwrap();
    assert_eq!(
        out,
        json!({"remove": [{"chatId": "c1", "messageId": "deleted"}, {"chatId": "c1", "messageId": "own"}],
               "cursor": "5:a", "more": true})
    );
    let empty = plan(
        json!("5:a"),
        page(&[], false, json!(null)),
        vec![row("c1", "own", "user", "synced")],
    )
    .unwrap();
    assert_eq!(empty, json!({"remove": [], "cursor": "5:a", "more": false}));
}

// contract-test: supporting surface=web assertions=sync.deletion.offline-device-catches-up
#[test]
fn a_message_that_still_has_to_be_sent_is_never_removed() {
    for status in [
        "sending",
        "waiting_for_internet",
        "waiting_for_upload",
        "failed",
    ] {
        let out = plan(
            json!(null),
            page(&[("c1", "m")], false, json!("5:a")),
            vec![row("c1", "m", "user", status)],
        );
        assert_eq!(out.unwrap()["remove"], json!([]), "{status}");
    }
    let unknown = json!({"chat_id": "c1", "message_id": "m"});
    let out = plan(
        json!(null),
        page(&[("c1", "m")], false, json!("5:a")),
        vec![unknown],
    )
    .unwrap();
    assert_eq!(out["remove"], json!([]));
    // An answer cut off by the closed device is not the person's unsent text.
    let cut = vec![row("c1", "m", "assistant", "streaming")];
    let out = plan(json!(null), page(&[("c1", "m")], false, json!("5:a")), cut).unwrap();
    assert_eq!(out["remove"][0]["messageId"], "m");
}

// contract-test: supporting surface=web assertions=sync.deletion.offline-device-catches-up
#[test]
fn an_unclear_page_removes_nothing() {
    let rows = || vec![row("c1", "m", "assistant", "synced")];
    for bad in [
        json!(null),
        json!({"deletions": [], "has_more": false, "next_cursor": 5}),
        json!({"deletions": [{"chat_id": "c1"}], "has_more": false, "next_cursor": null}),
        page(&[("c1", "m")], true, json!(null)),
        page(&[("c1", "m")], true, json!("5:a")),
    ] {
        assert_eq!(plan(json!("5:a"), bad, rows()), Err("protocol".to_string()));
    }
}
