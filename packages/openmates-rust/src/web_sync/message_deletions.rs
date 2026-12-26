//! Messages deleted while this device was away (shared core, served to the web
//! shell by the `sync` Worker unit). The server keeps a permanent, content-free
//! list of the messages an account deleted; a returning device reads it in pages
//! from its last known point. This module decides which local rows that list
//! removes. A message that is merely missing from a page or a chat window is
//! never treated as deleted. Spec: `architecture.sync`
//! (sync.deletion.offline-device-catches-up,
//! sync.deletion.partial-window-not-authoritative).
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::{field, parse, PROTOCOL};

/// Own messages that may not have reached the server yet. They always stay.
const UNSENT: [&str; 4] = [
    "sending",
    "waiting_for_internet",
    "waiting_for_upload",
    "failed",
];

fn protocol() -> String {
    PROTOCOL.to_string()
}

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    field(value, key).and_then(Value::as_str)
}

/// A user message in an unsent state, or a row whose role or state is unknown.
fn may_be_unsent(row: &Value) -> bool {
    match (text(row, "role"), text(row, "status")) {
        (Some("assistant" | "system"), _) => false,
        (Some(_), Some(status)) => UNSENT.contains(&status),
        _ => true,
    }
}

/// Decides one page: `{cursor, page: {deletions: [{chat_id, hashed_message_id}],
/// has_more, next_cursor}, rows: [{chat_id, message_id, role, status}]}`, where
/// `cursor` is the point that was asked for (null: from the beginning) and `rows`
/// are the local messages of the chats the page names. Returns `{remove:
/// [{chatId, messageId}], cursor, more}`; the shell stores `cursor` only after it
/// removed every listed message, so an interrupted page is read again.
///
/// # Errors
/// `protocol` when a field is missing or mistyped, or when the server announces
/// more pages without moving its cursor.
pub fn plan_json(input: &str) -> Result<String, String> {
    let input = parse(input)?;
    let page = field(&input, "page").ok_or_else(protocol)?;
    let entries = field(page, "deletions")
        .and_then(Value::as_array)
        .ok_or_else(protocol)?;
    let rows = field(&input, "rows")
        .and_then(Value::as_array)
        .ok_or_else(protocol)?;
    let more = field(page, "has_more")
        .and_then(Value::as_bool)
        .ok_or_else(protocol)?;
    let asked = text(&input, "cursor");
    let next = match field(page, "next_cursor") {
        None | Some(Value::Null) => None,
        Some(Value::String(next)) => Some(next.as_str()),
        Some(_) => return Err(protocol()),
    };
    if more && (next.is_none() || next == asked) {
        return Err(protocol());
    }
    let deleted = entries
        .iter()
        .map(|entry| text(entry, "chat_id").zip(text(entry, "hashed_message_id")))
        .collect::<Option<std::collections::HashSet<_>>>()
        .ok_or_else(protocol)?;
    let mut remove = Vec::new();
    for row in rows {
        let Some((chat_id, message_id)) = text(row, "chat_id").zip(text(row, "message_id")) else {
            continue;
        };
        let hash = format!("{:x}", Sha256::digest(message_id.as_bytes()));
        if deleted.contains(&(chat_id, hash.as_str())) && !may_be_unsent(row) {
            remove.push(json!({"chatId": chat_id, "messageId": message_id}));
        }
    }
    Ok(json!({"remove": remove, "cursor": next.or(asked), "more": more}).to_string())
}

#[cfg(test)]
#[path = "message_deletions_tests.rs"]
mod tests;
