//! Messages an account deleted, for devices that were offline (architecture.sync@2).
//! Mirrors `readMessageDeletions` in `directus/extensions/chat-sync/src/operations.js`.
//! The entries are permanent and are written before a message row is removed, so a
//! returning device learns exactly what was deleted and never infers it from a page.
//! Only the chat id and the hash of the message id leave here. Team chats keep no entries.

use serde_json::{Map, Value, json};
use sqlx::{PgConnection, Row};

use crate::chat_sync_feed::{Failure, Owner, is_uuid};

const MAX_LIMIT: i64 = 200;
const DEFAULT_LIMIT: i64 = 100;
/// A deletion that commits late is read again: the cursor stays this far behind the newest entry.
const OVERLAP_US: i64 = 15 * 60 * 1_000_000;
const NIL_ID: &str = "00000000-0000-0000-0000-000000000000";

/// Cursor `microseconds:entry id`; `None` (read from the beginning) when malformed.
fn parse_cursor(value: &Value) -> Option<(i64, String)> {
    let value = value.as_str().filter(|value| value.len() <= 64)?;
    let (time, id) = value.split_once(':')?;
    let digits = (1..=18).contains(&time.len()) && time.bytes().all(|byte| byte.is_ascii_digit());
    if !digits || !is_uuid(id) {
        return None;
    }
    Some((time.parse().ok()?, id.to_lowercase()))
}

/// Read one bounded page after the caller's cursor, oldest deletion first.
///
/// # Errors
/// `Failure::Unavailable` for database failures.
pub(crate) async fn read_message_deletions(
    conn: &mut PgConnection,
    owner: &Owner,
    input: &Map<String, Value>,
) -> Result<Value, Failure> {
    if owner.team {
        return Ok(json!({ "deletions": [], "has_more": false, "next_cursor": null }));
    }
    let limit = input
        .get("limit")
        .and_then(Value::as_i64)
        .map_or(DEFAULT_LIMIT, |limit| limit.clamp(1, MAX_LIMIT));
    let after = input.get("cursor").and_then(parse_cursor);
    let (after_time, after_id) = after.clone().unwrap_or((-1, NIL_ID.to_owned()));
    let rows = sqlx::query(
        "SELECT entry.id, entry.chat_id, entry.hashed_message_id, entry.time FROM (
             SELECT id::text AS id, id AS entry_id, chat_id::text AS chat_id, hashed_message_id,
                    coalesce((extract(epoch FROM fenced_at) * 1000000)::bigint, 0) AS time
               FROM public.chat_recovery_chat_deletion_fences
              WHERE hashed_user_id = $1 AND scope = 'message' AND hashed_team_id IS NULL
                AND chat_id IS NOT NULL AND hashed_message_id IS NOT NULL) AS entry
          WHERE (entry.time, entry.entry_id) > ($2, $3::text::uuid)
          ORDER BY entry.time, entry.entry_id LIMIT $4",
    )
    .bind(&owner.owner_hash)
    .bind(after_time)
    .bind(&after_id)
    .bind(limit + 1)
    .fetch_all(&mut *conn)
    .await?;
    let has_more = rows.len() as i64 > limit;
    let page = &rows[..rows.len().min(limit as usize)];
    let next_cursor = match page.last() {
        Some(last) => {
            let time: i64 = last.try_get("time")?;
            Some(if has_more {
                format!("{time}:{}", last.try_get::<String, _>("id")?)
            } else {
                format!("{}:{NIL_ID}", (time - OVERLAP_US).max(0))
            })
        }
        None => after.map(|(time, id)| format!("{time}:{id}")),
    };
    let deletions = page
        .iter()
        .map(|row| {
            Ok(json!({
                "chat_id": row.try_get::<String, _>("chat_id")?,
                "hashed_message_id": row.try_get::<String, _>("hashed_message_id")?,
            }))
        })
        .collect::<Result<Vec<Value>, sqlx::Error>>()?;
    Ok(json!({ "deletions": deletions, "has_more": has_more, "next_cursor": next_cursor }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_malformed_cursor_reads_from_the_beginning() {
        let id = "0f8fad5b-d9cb-469f-a165-70867728950e";
        assert_eq!(
            parse_cursor(&json!(format!("12:{id}"))),
            Some((12, id.to_owned()))
        );
        for bad in [
            json!(null),
            json!("12"),
            json!("12:x"),
            json!(format!("-1:{id}")),
            json!(format!("12:{id}:3")),
            json!(format!("{}:{id}", "9".repeat(19))),
        ] {
            assert_eq!(parse_cursor(&bad), None);
        }
    }
}
