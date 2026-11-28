//! Rows this client holds that the server has not stored yet.
//!
//! The server stores a call's user turn through a background task and the
//! assistant reply a moment after streaming it, so a server read right after a
//! reply can lack the newest row(s). The core keeps every such row as
//! ciphertext in `Client::history` (the voice user row from
//! `remember_voice_user_row`, live replies from frame ingest) and records its id
//! in `Client::unstored_rows` until a server page returns it. This module keeps
//! exactly those rows across server reloads of the history and merges them
//! into latest pages (saved read and cold view); it adds no parallel store, so
//! the existing fences (logout, owner change, `chat_deleted`, message deletion,
//! `forget_loaded_history`) still drop them. Spec: `video-call` background turns.
use super::message_window::MessageWindowCursor;
use super::saved_chat_read::{SavedChatMessageMetadata, SavedChatRead, metadata as row_metadata};
use super::sync::{decode_chat_message, decrypt_optional};
use super::*;
use std::collections::{BTreeSet, HashSet};

/// Every id a stored or held row can be known by.
fn row_ids(row: &Value) -> Vec<&str> {
    ["client_message_id", "message_id", "id"]
        .into_iter()
        .filter_map(|field| row[field].as_str())
        .filter(|id| !id.is_empty())
        .collect()
}

/// One held row, decoded through the canonical decoder.
pub(super) struct HeldRow {
    pub message: Message,
    pub meta: SavedChatMessageMetadata,
    pub mappings: Option<Vec<Value>>,
}

/// Held rows a latest page does not carry: rows whose id is in `unstored`
/// (received live, never returned by a server page) and absent from the page,
/// ordered by `created_at` (rows without one last), then message id. Keying on
/// `unstored` instead of timestamps matters: the server stamps a reply with
/// its task's time, so a reply can be "older" than a row the server stored
/// later, and a row deleted elsewhere is never in `unstored`, so it never
/// comes back.
fn pending_rows<'a>(
    history: &'a [Value],
    unstored: &BTreeSet<String>,
    page: &[SavedChatMessageMetadata],
) -> Vec<&'a Value> {
    let known = page_ids(page);
    let mut rows: Vec<(i64, &str, &Value)> = history
        .iter()
        .filter_map(|row| {
            let ids = row_ids(row);
            let id = *ids.first()?;
            let held = ids.iter().any(|id| unstored.contains(*id));
            let created = row["created_at"].as_i64().unwrap_or(i64::MAX);
            (held && !ids.iter().any(|id| known.contains(id))).then_some((created, id, row))
        })
        .collect();
    rows.sort_by(|a, b| (a.0, a.1).cmp(&(b.0, b.1)));
    rows.into_iter().map(|(_, _, row)| row).collect()
}

/// Every id the rows of a server page are known by.
fn page_ids(page: &[SavedChatMessageMetadata]) -> HashSet<&str> {
    let mut known = HashSet::new();
    for meta in page {
        for id in [
            Some(&meta.id),
            meta.storage_id.as_ref(),
            meta.source_message_id.as_ref(),
            meta.client_message_id.as_ref(),
        ]
        .into_iter()
        .flatten()
        {
            known.insert(id.as_str());
        }
    }
    known
}

/// Drop from `unstored` every id a server page or reload returned: the server
/// has the row now, so it is no longer this client's to keep.
fn forget_stored<'a>(unstored: &mut BTreeSet<String>, stored: impl IntoIterator<Item = &'a str>) {
    for id in stored {
        unstored.remove(id);
    }
}

/// Decode the held rows a latest page lacks. This is the one shared helper for
/// the server-page read and the cold read; both only append the result.
///
/// # Errors
/// A held row that fails the canonical decoder (wrong chat, bad ciphertext):
/// held rows are the core's own ciphertext, so this is never swallowed.
pub(super) fn held_rows(
    history: &[Value],
    unstored: &BTreeSet<String>,
    page: &[SavedChatMessageMetadata],
    chat_id: &str,
    key: &[u8; 32],
) -> Result<Vec<HeldRow>> {
    let mut seen: HashSet<String> = page.iter().map(|meta| meta.id.clone()).collect();
    let mut out = Vec::new();
    for row in pending_rows(history, unstored, page) {
        let (raw, message) = decode_chat_message(row, chat_id, key, &mut seen)?;
        let meta = row_metadata::message_from_decoded(&raw, &message, chat_id, key)?;
        let mappings = decrypt_optional(&raw, "encrypted_pii_mappings", key)?;
        let mappings = if mappings.is_empty() {
            None
        } else {
            Some(serde_json::from_str::<Vec<Value>>(&mappings)?)
        };
        out.push(HeldRow { message, meta, mappings });
    }
    Ok(out)
}

/// Append held rows to a latest saved read, keeping at most `limit` rows (the
/// oldest server rows give way). Returns the number of rows kept.
///
/// # Errors
/// See [`held_rows`].
fn merge_pending_rows(
    read: &mut SavedChatRead,
    history: &[Value],
    unstored: &BTreeSet<String>,
    chat_id: &str,
    key: &[u8; 32],
    limit: usize,
) -> Result<usize> {
    let held = held_rows(history, unstored, &read.message_metadata, chat_id, key)?;
    let kept = held.len();
    if kept == 0 {
        return Ok(0);
    }
    for row in held {
        if let Some(list) = row.mappings {
            read.pii_mappings_by_message_id
                .insert(row.message.id.clone(), list);
        }
        read.window.payload_bytes = read
            .window
            .payload_bytes
            .saturating_add(row.message.content.len());
        read.window.chat.messages.push(row.message);
        read.message_metadata.push(row.meta);
    }
    let excess = read.window.chat.messages.len().saturating_sub(limit);
    if excess > 0 {
        read.window.chat.messages.drain(..excess);
        read.message_metadata.drain(..excess);
        read.window.has_more_before = true;
    }
    let cursor_of = |read: &SavedChatRead, last: bool, like: &MessageWindowCursor| {
        let meta = if last {
            read.message_metadata.last()
        } else {
            read.message_metadata.first()
        }?;
        Some(MessageWindowCursor {
            chat_id: like.chat_id.clone(),
            scope: like.scope.clone(),
            created_at: meta.created_at,
            message_id: meta.id.clone(),
        })
    };
    if let Some(like) = read.window.end_cursor.clone() {
        read.window.end_cursor = cursor_of(read, true, &like).or(Some(like));
    }
    if excess > 0
        && let Some(like) = read.window.start_cursor.clone()
    {
        read.window.start_cursor = cursor_of(read, false, &like).or(Some(like));
    }
    Ok(kept)
}

/// Append held rows to the JSON of a cold retained view (camelCase wire form
/// of the same page), each with a `retained_local` disposition.
///
/// # Errors
/// See [`held_rows`]; also a view that is not the expected shape.
pub(super) fn merge_into_cold_view(
    output: &mut Value,
    history: &[Value],
    unstored: &BTreeSet<String>,
    chat_id: &str,
    key: &[u8; 32],
    limit: usize,
) -> Result<usize> {
    let page: Vec<SavedChatMessageMetadata> =
        serde_json::from_value(output["messageMetadata"].clone())?;
    let held = held_rows(history, unstored, &page, chat_id, key)?;
    let kept = held.len();
    if kept == 0 {
        return Ok(0);
    }
    for row in held {
        if let Some(list) = row.mappings {
            output["piiMappingsByMessageId"][row.message.id.as_str()] = json!(list);
        }
        output["chat"]["messages"]
            .as_array_mut()
            .ok_or(Error::Protocol)?
            .push(serde_json::to_value(&row.message)?);
        // The held row is its own physical row: the shell joins metadata and
        // dispositions by that id (`storageId`, or `sourceMessageId` on an
        // extended cold page).
        let id = row.message.id.clone();
        let extended = output.get("cacheReadKind").is_some();
        let mut meta = row.meta;
        meta.storage_id.get_or_insert_with(|| id.clone());
        if extended {
            meta.source_message_id.get_or_insert_with(|| id.clone());
        }
        output["messageMetadata"]
            .as_array_mut()
            .ok_or(Error::Protocol)?
            .push(serde_json::to_value(&meta)?);
        // One disposition per message, in the page's shape. The cold-page
        // contract allows `inserted` (extended) or `merged` (plain); the row
        // is unconfirmed by the server (`incomingSuppliedWriteFieldsMatch:
        // false`), so the shell never treats the page as fully stored.
        let disposition = if extended {
            json!({"messageId": id, "storedPhysicalMessageId": id, "incomingPhysicalMessageId": id,
                "disposition": "inserted", "incomingSuppliedWriteFieldsMatch": false,
                "canonicalIncomingDurablyAcknowledged": false})
        } else {
            json!({"messageId": id, "disposition": "merged",
                "incomingSuppliedWriteFieldsMatch": false, "canonicalIncomingDurablyAcknowledged": false})
        };
        output["rowDispositions"]
            .as_array_mut()
            .ok_or(Error::Protocol)?
            .push(disposition);
    }
    let total = output["messageMetadata"].as_array().map_or(0, Vec::len);
    let excess = total.saturating_sub(limit);
    if excess > 0 {
        output["chat"]["messages"]
            .as_array_mut()
            .ok_or(Error::Protocol)?
            .drain(..excess);
        output["messageMetadata"]
            .as_array_mut()
            .ok_or(Error::Protocol)?
            .drain(..excess);
        output["rowDispositions"]
            .as_array_mut()
            .ok_or(Error::Protocol)?
            .drain(..excess);
    }
    Ok(kept)
}

/// Append to `incoming` (a server reload of a chat's history) the held rows
/// of `previous` whose id is in `unstored` and that `incoming` lacks, in
/// `created_at`, then message-id order. Every server reload of a chat (open,
/// sync, canonical read) overwrites `Client::history`; without this a reply
/// that arrived by frame while the server was still storing it vanished
/// before the next latest read could keep it (TASK-5052).
fn carry_rows(previous: &[Value], unstored: &BTreeSet<String>, incoming: &mut Vec<Value>) {
    let known: HashSet<&str> = incoming.iter().flat_map(row_ids).collect();
    let mut kept: Vec<(i64, String, Value)> = previous
        .iter()
        .filter_map(|row| {
            let ids = row_ids(row);
            let id = (*ids.first()?).to_owned();
            let held = ids.iter().any(|id| unstored.contains(*id));
            let created = row["created_at"].as_i64().unwrap_or(i64::MAX);
            (held && !ids.iter().any(|id| known.contains(id))).then(|| (created, id, row.clone()))
        })
        .collect();
    drop(known);
    kept.sort_by(|a, b| (a.0, &a.1).cmp(&(b.0, &b.1)));
    incoming.extend(kept.into_iter().map(|(_, _, row)| row));
}

impl Client {
    /// Record that a `history` row of `chat_id` arrived live and the server may
    /// not have stored it yet.
    pub(super) fn note_unstored_row(&mut self, chat_id: &str, message_id: &str) {
        self.unstored_rows
            .entry(chat_id.to_owned())
            .or_default()
            .insert(message_id.to_owned());
    }

    /// Prepare a server reload of `chat_id`'s history before it replaces
    /// `Client::history`: rows the reload returns stop being held, rows it
    /// still lacks are carried over (see [`carry_rows`]).
    pub(super) fn carry_pending_rows(&mut self, chat_id: &str, incoming: &mut Vec<Value>) {
        let Some(unstored) = self.unstored_rows.get_mut(chat_id) else { return };
        forget_stored(unstored, incoming.iter().flat_map(row_ids));
        if let Some(previous) = self.history.get(chat_id) {
            carry_rows(previous, unstored, incoming);
        }
    }

    /// Keep rows this client holds but the server page lacks in a `latest`
    /// saved read (see the module docs). Never called for before/after/around
    /// reads: an older page never receives held rows.
    pub(super) async fn keep_pending_storage_rows(
        &mut self,
        chat_id: &str,
        read: &mut SavedChatRead,
        limit: usize,
    ) -> Result<()> {
        let Some(unstored) = self.unstored_rows.get_mut(chat_id) else { return Ok(()) };
        forget_stored(unstored, page_ids(&read.message_metadata));
        let unstored = unstored.clone();
        let held = self.history.get(chat_id).cloned().unwrap_or_default();
        if pending_rows(&held, &unstored, &read.message_metadata).is_empty() {
            return Ok(());
        }
        let Some(row) = self.chats.get(chat_id).cloned() else {
            return Ok(());
        };
        let wrapping = self.wrapping_capability().await?;
        let key = self.chat_key_with_capability(&row, &wrapping).await?;
        merge_pending_rows(read, &held, &unstored, chat_id, &key, limit)?;
        Ok(())
    }
}

#[cfg(test)]
#[path = "pending_storage_rows_tests.rs"]
mod tests;
