//! Which chats an orchestrator turn names, and that a record never carries more than allowed.
use super::*;

fn chat(id: &str, title: &str, summary: &str, state: RecordState, last: i64) -> ChatCandidate {
    ChatCandidate {
        chat_id: id.into(),
        title: title.into(),
        line: None,
        summary: Some(summary.into()),
        state,
        project_id: None,
        last_activity: last,
    }
}

fn ids(records: &[ChatRecord]) -> Vec<&str> {
    records.iter().map(|r| r.chat_id.as_str()).collect()
}

#[test]
fn named_chat_beats_newer_and_open_chats() {
    let chats = [
        chat("new", "Weekend trip", "Hotels", RecordState::Done, 900),
        chat(
            "open",
            "Tax return",
            "A question",
            RecordState::NeedsYou,
            800,
        ),
        chat(
            "logo",
            "Bakery logo",
            "Three variants",
            RecordState::Done,
            1,
        ),
    ];
    let records = rank_chats("Make the bakery logos blue", &chats);
    assert_eq!(ids(&records), ["logo", "open", "new"]);
}

#[test]
fn without_a_match_open_chats_come_first_then_recent_ones() {
    let chats = [
        chat("old", "A chat", "", RecordState::Done, 1),
        chat("recent", "B chat", "", RecordState::Done, 5),
        chat("working", "C chat", "", RecordState::Running, 2),
        chat("waiting", "D chat", "", RecordState::NeedsYou, 0),
    ];
    let records = rank_chats("what is up?", &chats);
    assert_eq!(ids(&records), ["waiting", "working", "recent", "old"]);
}

#[test]
fn at_most_eight_bounded_records_and_no_untitled_chat() {
    let long = "ü".repeat(500);
    let mut chats: Vec<ChatCandidate> = (0..20)
        .map(|i| chat(&format!("c{i:02}"), &long, &long, RecordState::Done, i))
        .collect();
    chats.push(chat("blank", "  ", "bakery", RecordState::NeedsYou, 99));
    let records = rank_chats("bakery", &chats);
    assert_eq!(records.len(), MAX_CHAT_RECORDS);
    assert!(
        records
            .iter()
            .all(|r| r.chat_id != "blank" && r.title.chars().count() == 200 && r.line.is_empty())
    );
}

#[test]
fn the_summary_finds_a_chat_but_never_leaves_the_device() {
    let chats = [
        chat("trip", "Weekend trip", "", RecordState::Done, 9),
        chat("logo", "Drafts", "Bakery sign", RecordState::Done, 1),
    ];
    let records = rank_chats("the bakery", &chats);
    assert_eq!(ids(&records), ["logo", "trip"]);
    let sent = serde_json::to_string(&records).unwrap();
    assert!(!sent.contains("Bakery"));
}

#[test]
fn record_has_exactly_the_wire_fields() {
    let mut one = chat("a", "Bakery logo", "Summary", RecordState::NeedsYou, 1);
    one.line = Some("Three variants ready".into());
    let value = serde_json::to_value(rank_chats("", &[one])).unwrap();
    assert_eq!(
        value,
        serde_json::json!([{"chat_id": "a", "title": "Bakery logo", "line": "Three variants ready",
            "state": "needs_you", "project_id": null}])
    );
}
