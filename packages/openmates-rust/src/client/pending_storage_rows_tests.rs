//! Behaviour tests for `pending_storage_rows`: rows received live that no
//! server page has returned yet survive server reloads and join latest pages
//! (saved read and cold view); nothing else is kept. Rows are sealed with a
//! fixed test key, like the core's own history rows.
use super::super::saved_chat_read::{
    SavedChatContentMode, SavedChatMessageMetadata, SavedChatReadMetadata, SavedChatReadPage,
};
use super::*;

const CHAT: &str = "22222222-2222-4222-8222-222222222222";
const KEY: [u8; 32] = [7u8; 32];

fn sealed_row(id: &str, role: &str, text: &str, created_at: i64) -> Value {
    json!({
        "message_id": id, "chat_id": CHAT, "role": role,
        "encrypted_content": crypto::encrypt_combined(text, &KEY).unwrap(),
        "created_at": created_at,
    })
}

fn unstored(ids: &[&str]) -> BTreeSet<String> {
    ids.iter().map(|id| (*id).to_owned()).collect()
}

fn metadata(id: &str, created_at: i64) -> SavedChatMessageMetadata {
    serde_json::from_value(json!({"id": id, "chatId": CHAT, "createdAt": created_at})).unwrap()
}

fn page(rows: &[(&str, &str, i64)]) -> SavedChatRead {
    let messages: Vec<Message> = rows
        .iter()
        .map(|(id, text, _)| Message {
            id: (*id).into(),
            role: "user".into(),
            content: (*text).into(),
            ..Message::default()
        })
        .collect();
    let window = SavedChatReadPage {
        chat: Chat { id: CHAT.into(), messages, ..Chat::default() },
        has_more_before: false,
        has_more_after: false,
        anchor_found: false,
        start_cursor: None,
        end_cursor: None,
        server_message_count: None,
        messages_version: None,
        oversized_message: false,
        oversized_message_cursor: None,
        payload_bytes: 0,
        pii_restoration: "page_local".into(),
        history_complete: false,
    };
    let chat_metadata: SavedChatReadMetadata =
        serde_json::from_value(json!({"id": CHAT})).unwrap();
    SavedChatRead {
        window,
        chat_metadata,
        message_metadata: rows.iter().map(|(id, _, at)| metadata(id, *at)).collect(),
        pii_mappings_by_message_id: Default::default(),
        content_mode: SavedChatContentMode::PageLocal,
        pages_read: 1,
    }
}

fn ids(read: &SavedChatRead) -> Vec<&str> {
    read.window.chat.messages.iter().map(|m| m.id.as_str()).collect()
}

fn row_list(rows: &[Value]) -> Vec<&str> {
    rows.iter().map(|r| r["message_id"].as_str().unwrap()).collect()
}

#[test]
fn latest_read_keeps_reply_the_server_has_not_stored_yet() {
    let mut read = page(&[("m1", "hi", 10), ("m2", "spoken", 20)]);
    let history = vec![sealed_row("m2", "user", "spoken", 20), sealed_row("m3", "assistant", "answer", 30)];
    let kept = merge_pending_rows(&mut read, &history, &unstored(&["m3"]), CHAT, &KEY, 30).unwrap();
    assert_eq!(kept, 1);
    assert_eq!(ids(&read), ["m1", "m2", "m3"]);
    assert_eq!(read.window.chat.messages[2].content, "answer");
    assert_eq!(read.message_metadata.len(), 3);
}

#[test]
fn unstored_reply_stamped_before_a_later_stored_row_is_still_kept() {
    // The server stamps the reply with its task time; the spoken turn it
    // stored afterwards can carry a later time.
    let mut read = page(&[("m1", "hi", 10), ("m2", "spoken", 25)]);
    let history = vec![sealed_row("m3", "assistant", "answer", 20)];
    assert_eq!(merge_pending_rows(&mut read, &history, &unstored(&["m3"]), CHAT, &KEY, 30).unwrap(), 1);
    assert!(ids(&read).contains(&"m3"));
}

#[test]
fn row_the_server_already_returned_is_not_duplicated() {
    let mut read = page(&[("m1", "hi", 10), ("m3", "answer", 30)]);
    let history = vec![sealed_row("m3", "assistant", "answer", 30)];
    assert_eq!(merge_pending_rows(&mut read, &history, &unstored(&["m3"]), CHAT, &KEY, 30).unwrap(), 0);
    assert_eq!(ids(&read), ["m1", "m3"]);
}

#[test]
fn held_row_never_received_live_is_never_kept() {
    // A row deleted on another device is not in `unstored`, so it stays gone.
    let mut read = page(&[("m1", "hi", 10)]);
    let history = vec![sealed_row("gone", "assistant", "deleted elsewhere", 30)];
    assert_eq!(merge_pending_rows(&mut read, &history, &unstored(&[]), CHAT, &KEY, 30).unwrap(), 0);
    assert_eq!(ids(&read), ["m1"]);
}

#[test]
fn held_rows_are_ordered_by_created_at_then_message_id() {
    let mut read = page(&[("m1", "hi", 10)]);
    let history = vec![
        sealed_row("b", "assistant", "third", 40),
        sealed_row("z", "user", "first", 20),
        sealed_row("a", "assistant", "second", 40),
    ];
    merge_pending_rows(&mut read, &history, &unstored(&["a", "b", "z"]), CHAT, &KEY, 30).unwrap();
    assert_eq!(ids(&read), ["m1", "z", "a", "b"]);
}

#[test]
fn page_limit_gives_way_to_the_oldest_server_rows() {
    let mut read = page(&[("m1", "a", 10), ("m2", "b", 20)]);
    let history = vec![sealed_row("m3", "assistant", "c", 30)];
    merge_pending_rows(&mut read, &history, &unstored(&["m3"]), CHAT, &KEY, 2).unwrap();
    assert_eq!(ids(&read), ["m2", "m3"]);
    assert!(read.window.has_more_before);
}

#[test]
fn cold_view_keeps_held_reply_and_trims_to_the_limit() {
    let mut view = json!({
        "chat": {"id": CHAT, "messages": [
            {"id": "m1", "role": "user", "content": "a"},
            {"id": "m2", "role": "user", "content": "b"}]},
        "messageMetadata": [metadata("m1", 10), metadata("m2", 20)],
        "piiMappingsByMessageId": {},
        "rowDispositions": [
            {"messageId": "m1", "disposition": "retained", "incomingSuppliedWriteFieldsMatch": true, "canonicalIncomingDurablyAcknowledged": false},
            {"messageId": "m2", "disposition": "retained", "incomingSuppliedWriteFieldsMatch": true, "canonicalIncomingDurablyAcknowledged": false}],
    });
    let history = vec![sealed_row("m3", "assistant", "answer", 30)];
    assert_eq!(merge_into_cold_view(&mut view, &history, &unstored(&["m3"]), CHAT, &KEY, 2).unwrap(), 1);
    let ids: Vec<&str> = view["chat"]["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["m2", "m3"]);
    assert_eq!(view["messageMetadata"].as_array().unwrap().len(), 2);
    // The shell requires one disposition per message; the held reply is unconfirmed.
    let dispositions = view["rowDispositions"].as_array().unwrap();
    assert_eq!(dispositions.len(), 2);
    assert_eq!(dispositions[1]["messageId"], "m3");
    assert_eq!(dispositions[1]["disposition"], "merged");
    assert_eq!(dispositions[1]["incomingSuppliedWriteFieldsMatch"], false);
    assert_eq!(view["messageMetadata"][1]["storageId"], "m3");
}

#[test]
fn extended_cold_view_marks_held_reply_inserted_with_its_physical_id() {
    // Shape the web shell's cold-page validator accepts (TASK-5052: an
    // unknown disposition made it reject the page and close the session).
    let mut view = json!({
        "chat": {"id": CHAT, "messages": [{"id": "m1", "role": "user", "content": "a"}]},
        "messageMetadata": [metadata("m1", 10)],
        "piiMappingsByMessageId": {},
        "cacheReadKind": "cold",
        "rowDispositions": [
            {"messageId": "m1", "storedPhysicalMessageId": "m1", "incomingPhysicalMessageId": "m1",
             "disposition": "retained", "incomingSuppliedWriteFieldsMatch": true, "canonicalIncomingDurablyAcknowledged": false}],
    });
    let history = vec![sealed_row("m3", "assistant", "answer", 30)];
    assert_eq!(merge_into_cold_view(&mut view, &history, &unstored(&["m3"]), CHAT, &KEY, 20).unwrap(), 1);
    let held = &view["rowDispositions"][1];
    assert_eq!(held["disposition"], "inserted");
    assert_eq!(held["storedPhysicalMessageId"], "m3");
    assert_eq!(held["incomingPhysicalMessageId"], "m3");
    assert_eq!(held["incomingSuppliedWriteFieldsMatch"], false);
    assert_eq!(view["messageMetadata"][1]["sourceMessageId"], "m3");
}

#[test]
fn held_row_with_bad_ciphertext_fails_instead_of_being_dropped() {
    let mut read = page(&[("m1", "hi", 10)]);
    let mut row = sealed_row("m2", "assistant", "x", 30);
    row["encrypted_content"] = json!("not-ciphertext");
    assert!(merge_pending_rows(&mut read, &[row], &unstored(&["m2"]), CHAT, &KEY, 30).is_err());
}

#[test]
fn server_reload_keeps_unstored_reply_it_does_not_have_yet() {
    let previous = vec![sealed_row("m2", "user", "spoken", 20), sealed_row("m3", "assistant", "answer", 15)];
    let mut incoming = vec![sealed_row("m1", "user", "hi", 10), sealed_row("m2", "user", "spoken", 20)];
    carry_rows(&previous, &unstored(&["m2", "m3"]), &mut incoming);
    assert_eq!(row_list(&incoming), ["m1", "m2", "m3"]);
}

#[test]
fn server_reload_drops_rows_never_received_live() {
    let previous = vec![sealed_row("gone", "assistant", "deleted on the server", 30)];
    let mut incoming = vec![sealed_row("m1", "user", "hi", 10)];
    carry_rows(&previous, &unstored(&[]), &mut incoming);
    assert_eq!(row_list(&incoming), ["m1"]);
}

#[test]
fn server_reload_never_duplicates_a_row_it_already_returned() {
    let previous = vec![sealed_row("m3", "assistant", "answer", 30)];
    let mut incoming = vec![sealed_row("m3", "assistant", "answer", 30)];
    carry_rows(&previous, &unstored(&["m3"]), &mut incoming);
    assert_eq!(incoming.len(), 1);
}

#[test]
fn ids_a_server_page_returned_stop_being_held() {
    let mut held = unstored(&["m2", "m3"]);
    forget_stored(&mut held, ["m2"]);
    assert_eq!(held, unstored(&["m3"]));
}
