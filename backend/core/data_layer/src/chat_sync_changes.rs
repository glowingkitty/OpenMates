//! Cursor page of the chat sync feed (architecture.sync@2) read from the durable change
//! log: lane cursors `epoch:revision|epoch:revision`, reset for stale or foreign cursors,
//! per-chat aggregation and batched hydration of chats, drafts and key wrappers.
//! Mirrors `readChanges` in `directus/extensions/chat-sync/src/operations.js`. A reset
//! never infers deletions: the client cold-starts instead.

use std::collections::HashSet;

use serde_json::{Map, Value, json};
use sqlx::{PgConnection, Row};

use crate::{
    chat_sync_feed::{
        Failure, Owner, WRAPPER_WINDOW, bind_scope, chat_select, drafts_for, is_uuid, lane_clock,
        saved_items, scope_sql, user_array,
    },
    pg_json::row_json,
};

const KIND_NAMES: [(&str, i32); 10] = [
    ("metadata", 1),
    ("messages", 2),
    ("content", 4),
    ("keys", 8),
    ("draft", 16),
    ("deleted", 32),
    ("revoked", 64),
    ("moved", 128),
    ("last_opened", 256),
    ("due_soon", 512),
];
const KIND_DRAFT: i32 = 16;
const KIND_KEYS_OR_METADATA: i32 = 8 | 1;
const KIND_LAST_OPENED: i32 = 256;
const KIND_DUE_SOON: i32 = 512;
const MAX_LIMIT: i64 = 200;
const DEFAULT_LIMIT: i64 = 100;

/// One change-log row; `key` is the stored or derived SHA-256 of the chat id.
pub(crate) struct ChangeRow {
    pub(crate) revision: i64,
    pub(crate) chat_id: Option<String>,
    pub(crate) key: Option<String>,
    pub(crate) kinds: i32,
}

/// One chat entry of a page with its merged kind bits.
pub(crate) struct Entry {
    pub(crate) chat_id: Option<String>,
    pub(crate) hashed_chat_id: String,
    pub(crate) kinds: i32,
}

/// Aggregated lane page: per-chat entries plus the latest last-opened marker and due-soon flag.
pub(crate) struct Aggregate {
    pub(crate) changes: Vec<Entry>,
    pub(crate) last_opened: Option<Option<String>>,
    pub(crate) due_soon: bool,
}

/// Combine every entry of one page per chat in first-seen order; markers keep the latest row.
pub(crate) fn aggregate(rows: &[ChangeRow]) -> Aggregate {
    let mut changes: Vec<Entry> = Vec::new();
    let mut last_opened = None;
    let mut due_soon = false;
    for row in rows {
        if row.kinds & KIND_LAST_OPENED != 0 {
            last_opened = Some(row.chat_id.clone());
        }
        if row.kinds & KIND_DUE_SOON != 0 {
            due_soon = true;
        }
        let entry_kinds = row.kinds & !(KIND_LAST_OPENED | KIND_DUE_SOON);
        let Some(key) = row.key.as_ref().filter(|_| entry_kinds != 0) else {
            continue;
        };
        let position = changes
            .iter()
            .position(|entry| &entry.hashed_chat_id == key);
        let entry = match position {
            Some(index) => &mut changes[index],
            None => {
                changes.push(Entry {
                    chat_id: None,
                    hashed_chat_id: key.clone(),
                    kinds: 0,
                });
                changes.last_mut().expect("entry was just pushed")
            }
        };
        if entry.chat_id.is_none() {
            entry.chat_id = row.chat_id.clone();
        }
        entry.kinds |= entry_kinds;
    }
    Aggregate {
        changes,
        last_opened,
        due_soon,
    }
}

/// Lane cursor `epoch:revision`; `None` for another epoch or a malformed value.
pub(crate) fn parse_lane_cursor(value: &str, epoch: &str) -> Option<i128> {
    let mut parts = value.split(':');
    let (generation, revision, extra) = (parts.next()?, parts.next()?, parts.next());
    let digits =
        (1..=19).contains(&revision.len()) && revision.bytes().all(|byte| byte.is_ascii_digit());
    (extra.is_none() && generation == epoch && digits)
        .then(|| revision.parse().ok())
        .flatten()
}

fn split_cursor(cursor: &Value) -> Option<(&str, &str)> {
    let cursor = cursor.as_str().filter(|cursor| cursor.len() <= 160)?;
    let mut parts = cursor.split('|');
    let (scope, user, extra) = (parts.next()?, parts.next()?, parts.next());
    extra.is_none().then_some((scope, user))
}

fn kind_names(kinds: i32) -> Vec<&'static str> {
    KIND_NAMES
        .iter()
        .filter(|(_, bit)| kinds & bit != 0)
        .map(|(name, _)| *name)
        .collect()
}

async fn lane_floor(conn: &mut PgConnection, scope: &str, current: i128) -> Result<i128, Failure> {
    let earliest: Option<i64> = sqlx::query(
        "SELECT min(revision) AS revision FROM public.chat_sync_changes WHERE scope = $1",
    )
    .bind(scope)
    .fetch_one(&mut *conn)
    .await?
    .try_get("revision")?;
    Ok(earliest.map_or(current, |revision| i128::from(revision) - 1))
}

async fn lane_rows(
    conn: &mut PgConnection,
    scope: &str,
    after: i128,
    current: i128,
    limit: i64,
) -> Result<Vec<ChangeRow>, Failure> {
    // The hash is derived in SQL for legacy rows without a stored hashed id.
    let rows = sqlx::query(
        "SELECT revision, chat_id, kinds::int4 AS kinds,
                COALESCE(hashed_chat_id, CASE WHEN chat_id IS NOT NULL AND chat_id <> ''
                         THEN encode(sha256(convert_to(chat_id, 'UTF8')), 'hex') END) AS key
           FROM public.chat_sync_changes
          WHERE scope = $1 AND revision > $2 AND revision <= $3
          ORDER BY revision LIMIT $4",
    )
    .bind(scope)
    .bind(after as i64)
    .bind(current as i64)
    .bind(limit)
    .fetch_all(&mut *conn)
    .await?;
    rows.iter()
        .map(|row| {
            Ok(ChangeRow {
                revision: row.try_get("revision")?,
                chat_id: row.try_get("chat_id")?,
                key: row.try_get("key")?,
                kinds: row.try_get("kinds")?,
            })
        })
        .collect::<Result<_, sqlx::Error>>()
        .map_err(Failure::from)
}

fn reset_page() -> Value {
    json!({ "reset": true, "has_more": false, "next_cursor": null, "changes": [], "chats": [],
            "drafts": [], "wrappers": [], "existing_chat_ids": [], "last_opened": null,
            "due_soon_changed": false, "saved_items": null })
}

fn unique(ids: impl Iterator<Item = String>) -> Vec<String> {
    let mut seen = HashSet::new();
    ids.filter(|id| seen.insert(id.clone())).collect()
}

/// Read one bounded page after the caller's cursor.
///
/// # Errors
/// `Failure::Invalid` for bad scopes, `Failure::Unavailable` for database failures.
pub(crate) async fn read_changes(
    conn: &mut PgConnection,
    owner: &Owner,
    input: &Map<String, Value>,
) -> Result<Value, Failure> {
    let limit = input
        .get("limit")
        .and_then(Value::as_i64)
        .map_or(DEFAULT_LIMIT, |limit| limit.clamp(1, MAX_LIMIT));
    let (scope_epoch, scope_current) = lane_clock(conn, &owner.scope).await?;
    let (user_epoch, user_current) = lane_clock(conn, &owner.user_scope).await?;
    let (scope_current, user_current) = (i128::from(scope_current), i128::from(user_current));
    let parts = input.get("cursor").and_then(split_cursor);
    let mut scope_after = parts.and_then(|(scope, _)| parse_lane_cursor(scope, &scope_epoch));
    let mut user_after = parts.and_then(|(_, user)| parse_lane_cursor(user, &user_epoch));
    if let Some(after) = scope_after
        && (after > scope_current || after < lane_floor(conn, &owner.scope, scope_current).await?)
    {
        scope_after = None;
    }
    if let Some(after) = user_after
        && (after > user_current
            || after < lane_floor(conn, &owner.user_scope, user_current).await?)
    {
        user_after = None;
    }
    let (Some(scope_after), Some(user_after)) = (scope_after, user_after) else {
        return Ok(reset_page());
    };
    // The small user lane (drafts, last opened, due-soon) is read first so the overview
    // converges before large Team backlogs.
    let user_rows = lane_rows(conn, &owner.user_scope, user_after, user_current, limit + 1).await?;
    let user_page = &user_rows[..user_rows.len().min(limit as usize)];
    let remaining = limit - user_page.len() as i64;
    let scope_rows = if remaining > 0 {
        lane_rows(
            conn,
            &owner.scope,
            scope_after,
            scope_current,
            remaining + 1,
        )
        .await?
    } else {
        Vec::new()
    };
    let scope_page = &scope_rows[..scope_rows.len().min(remaining.max(0) as usize)];
    let user_next = user_page
        .last()
        .map_or(user_after, |row| i128::from(row.revision));
    let scope_next = scope_page
        .last()
        .map_or(scope_after, |row| i128::from(row.revision));
    let has_more = user_next < user_current || scope_next < scope_current;

    let scoped = aggregate(scope_page);
    let user = aggregate(user_page);
    let draft_chat_ids: Vec<String> = user
        .changes
        .iter()
        .filter(|entry| entry.kinds & KIND_DRAFT != 0)
        .filter_map(|entry| entry.chat_id.clone().filter(|id| !id.is_empty()))
        .collect();
    let last_opened_chat = user.last_opened.clone().flatten();
    let chat_ids = unique(
        scoped
            .changes
            .iter()
            .filter_map(|entry| entry.chat_id.clone())
            .chain(draft_chat_ids.iter().cloned())
            .chain(last_opened_chat.clone())
            .filter(|id| is_uuid(id)),
    );

    // Batched hydration: chats in this context, existence of draft targets, the user's
    // drafts and the caller's key wrappers.
    let array = user_array(owner);
    let chats = if chat_ids.is_empty() {
        Vec::new()
    } else {
        let sql = format!(
            "SELECT {} FROM public.chats WHERE {} AND chats.id = ANY($4::text[]::uuid[])",
            chat_select(false),
            scope_sql(owner.team)
        );
        let rows = bind_scope(sqlx::query(&sql), owner, &array)
            .bind(&chat_ids)
            .fetch_all(&mut *conn)
            .await?;
        rows.iter().map(row_json).collect::<Result<Vec<_>, _>>()?
    };
    let chat_row_ids: Vec<String> = chats
        .iter()
        .filter_map(|row| row["id"].as_str().map(str::to_owned))
        .collect();
    let in_context: HashSet<&String> = chat_row_ids.iter().collect();
    let outside: Vec<String> = draft_chat_ids
        .iter()
        .filter(|id| is_uuid(id) && !in_context.contains(id))
        .cloned()
        .collect();
    let existing: Vec<String> = if outside.is_empty() {
        Vec::new()
    } else {
        sqlx::query("SELECT id::text AS id FROM public.chats WHERE id = ANY($1::text[]::uuid[])")
            .bind(&outside)
            .fetch_all(&mut *conn)
            .await?
            .iter()
            .map(|row| row.try_get("id"))
            .collect::<Result<_, _>>()?
    };
    let draft_ids = unique(
        draft_chat_ids
            .iter()
            .cloned()
            .chain(chat_row_ids.iter().cloned()),
    );
    let drafts = drafts_for(conn, &owner.user_hash, &draft_ids).await?;
    let keyed: Vec<String> = chat_row_ids
        .iter()
        .filter(|id| {
            scoped
                .changes
                .iter()
                .find(|entry| entry.chat_id.as_deref() == Some(id.as_str()))
                .is_some_and(|entry| entry.kinds & KIND_KEYS_OR_METADATA != 0)
        })
        .cloned()
        .collect();
    let wrappers = read_wrappers(conn, owner, &keyed).await?;
    let due_soon_changed = user.due_soon && !owner.team;
    let saved = if due_soon_changed {
        Value::Array(saved_items(conn, &owner.user_hash).await?)
    } else {
        Value::Null
    };
    let entry_json = |entry: &Entry, lane: &str| {
        json!({ "chat_id": entry.chat_id, "hashed_chat_id": entry.hashed_chat_id,
                "kinds": kind_names(entry.kinds), "lane": lane })
    };
    let changes: Vec<Value> = scoped
        .changes
        .iter()
        .map(|entry| entry_json(entry, "scope"))
        .chain(user.changes.iter().map(|entry| entry_json(entry, "user")))
        .collect();
    Ok(json!({
        "reset": false,
        "has_more": has_more,
        "next_cursor": format!("{scope_epoch}:{scope_next}|{user_epoch}:{user_next}"),
        "changes": changes,
        "chats": chats,
        "drafts": drafts,
        "wrappers": wrappers,
        "existing_chat_ids": existing,
        "last_opened": user.last_opened.map(|chat_id| json!({ "chat_id": chat_id })),
        "due_soon_changed": due_soon_changed,
        "saved_items": saved,
    }))
}

/// Caller-scoped key wrappers, newest first, bounded to the wrapper window plus one per chat.
async fn read_wrappers(
    conn: &mut PgConnection,
    owner: &Owner,
    chat_ids: &[String],
) -> Result<Vec<Value>, Failure> {
    if chat_ids.is_empty() {
        return Ok(Vec::new());
    }
    let owner_column = if owner.team {
        "hashed_team_id"
    } else {
        "hashed_user_id"
    };
    let owner_value = if owner.team {
        &owner.owner_hash
    } else {
        &owner.user_hash
    };
    // Qualified `ranked.id` orders by the uuid, not by the text alias in the select list.
    let sql = format!(
        "SELECT ranked.id::text AS id, ranked.hashed_chat_id, ranked.hashed_user_id, ranked.key_type,
                ranked.hashed_project_id, ranked.hashed_plan_id, ranked.hashed_team_id, ranked.team_key_epoch,
                ranked.encrypted_chat_key, ranked.wrapper_version, ranked.expires_at, ranked.created_at,
                ranked.window_position
           FROM (SELECT id, hashed_chat_id, hashed_user_id, key_type, hashed_project_id, hashed_plan_id,
                        hashed_team_id, team_key_epoch, encrypted_chat_key, wrapper_version, expires_at, created_at,
                        row_number() OVER (PARTITION BY hashed_chat_id ORDER BY id DESC) AS window_position
                   FROM public.chat_key_wrappers
                  WHERE hashed_chat_id IN (SELECT encode(sha256(convert_to(wanted, 'UTF8')), 'hex') FROM unnest($1::text[]) AS wanted)
                    AND {owner_column} = $2) AS ranked
          WHERE ranked.window_position <= {}
          ORDER BY ranked.hashed_chat_id, ranked.id DESC",
        WRAPPER_WINDOW + 1
    );
    let rows = sqlx::query(&sql)
        .bind(chat_ids)
        .bind(owner_value)
        .fetch_all(&mut *conn)
        .await?;
    Ok(rows.iter().map(row_json).collect::<Result<Vec<_>, _>>()?)
}

#[cfg(test)]
#[path = "chat_sync_changes_tests.rs"]
mod tests;
