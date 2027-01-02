//! Read-only chat sync feed (architecture.sync@2): clock, opened, recent-modified and
//! overview reads; the cursor page lives in `chat_sync_changes`. Mirrors
//! `directus/extensions/chat-sync/src/operations.js` and its error contract. The Python
//! API authorizes the caller and Team before supplying hashed scopes. The LISTEN hint
//! relay and change-log pruning stay in the extension. Messages, embeds and plaintext
//! are never read here.

use crate::permits::BoundedAcquire;

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
};
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, PgPool, Row};
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{
    REQUEST_TIMEOUT, State as ReadState, chat_sync_changes, message_deletions, pg_json::row_json,
};

pub(crate) const WRAPPER_WINDOW: i64 = 20;
const SAVED_ITEM_LIMIT: i64 = 100;
const CHAT_COLUMNS: [&str; 37] = [
    "id",
    "hashed_user_id",
    "hashed_team_id",
    "chat_visibility",
    "participant_user_hashes",
    "participant_key_envelopes",
    "encrypted_title",
    "unread_count",
    "created_at",
    "updated_at",
    "encrypted_chat_key",
    "encrypted_icon",
    "encrypted_category",
    "encrypted_chat_summary",
    "encrypted_share_cta_text",
    "encrypted_chat_tags",
    "encrypted_follow_up_request_suggestions",
    "encrypted_suggested_followup_message",
    "encrypted_top_recommended_apps_for_chat",
    "encrypted_recommendations",
    "encrypted_shared_short_url",
    "encrypted_active_focus_id",
    "encrypted_focus_phase_state",
    "encrypted_wellbeing_scores",
    "encrypted_auto_speak_response",
    "last_edited_overall_timestamp",
    "messages_v",
    "title_v",
    "metadata_v",
    "pinned",
    "is_shared",
    "is_private",
    "parent_id",
    "is_sub_chat",
    "budget_limit",
    "budget_spent",
    "storage_state",
];

/// Error contract of the extension: 400 `invalid_sync_scope`, 503 `chat_sync_read_failed`.
pub(crate) enum Failure {
    Invalid,
    Unavailable,
    Unauthorized,
}

impl From<sqlx::Error> for Failure {
    fn from(_: sqlx::Error) -> Self {
        Self::Unavailable
    }
}

impl From<StatusCode> for Failure {
    fn from(_: StatusCode) -> Self {
        Self::Unavailable
    }
}

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        let (status, error) = match self {
            Self::Invalid => (StatusCode::BAD_REQUEST, "invalid_sync_scope"),
            Self::Unavailable => (StatusCode::SERVICE_UNAVAILABLE, "chat_sync_read_failed"),
            Self::Unauthorized => (StatusCode::UNAUTHORIZED, "internal_auth_failed"),
        };
        (status, Json(json!({ "error": error }))).into_response()
    }
}

/// Validated caller scopes: `scope` is personal/team, `user_scope` is the user lane.
pub(crate) struct Owner {
    pub(crate) scope: String,
    pub(crate) user_scope: String,
    pub(crate) owner_hash: String,
    pub(crate) user_hash: String,
    pub(crate) team: bool,
}

fn hex64(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// Validate scopes; a personal scope must belong to the same user as the user lane.
pub(crate) fn validate_scopes(input: &Map<String, Value>) -> Result<Owner, Failure> {
    let scope = input.get("scope").and_then(Value::as_str).unwrap_or("");
    let user_scope = input
        .get("user_scope")
        .and_then(Value::as_str)
        .unwrap_or("");
    let (kind, owner_hash) = scope.split_once(':').ok_or(Failure::Invalid)?;
    let user_hash = user_scope.strip_prefix("user:").ok_or(Failure::Invalid)?;
    if !matches!(kind, "personal" | "team") || !hex64(owner_hash) || !hex64(user_hash) {
        return Err(Failure::Invalid);
    }
    if kind == "personal" && owner_hash != user_hash {
        return Err(Failure::Invalid);
    }
    Ok(Owner {
        scope: scope.to_owned(),
        user_scope: user_scope.to_owned(),
        owner_hash: owner_hash.to_owned(),
        user_hash: user_hash.to_owned(),
        team: kind == "team",
    })
}

/// Case-insensitive canonical UUID shape (the extension's `UUID` regular expression).
pub(crate) fn is_uuid(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        })
}

/// Select list over `public.chats`; uuid columns become text like the pg driver output.
pub(crate) fn chat_select(startup: bool) -> String {
    let mut columns: Vec<String> = CHAT_COLUMNS
        .iter()
        .filter(|column| **column != "storage_state")
        .map(|column| match *column {
            "id" | "parent_id" => format!("chats.{column}::text AS {column}"),
            _ => format!("chats.{column}"),
        })
        .collect();
    if startup {
        columns.extend(
            [
                "last_message_timestamp",
                "encrypted_slug",
                "slug_lookup_hash",
            ]
            .map(|column| format!("chats.{column}")),
        );
    }
    columns.join(", ")
}

/// Scope predicate with parameters `$1` owner, `$2` user, `$3` the user as a JSON array.
/// The trailing no-op keeps `$2`/`$3` typed for personal scopes, which do not use them.
pub(crate) fn scope_sql(team: bool) -> &'static str {
    if team {
        "chats.hashed_team_id = $1 AND $2::text IS NOT NULL AND $3::text IS NOT NULL"
    } else {
        "chats.hashed_user_id = $1 AND (chats.hashed_team_id IS NULL OR chats.hashed_team_id = '')
         AND $2::text IS NOT NULL AND $3::text IS NOT NULL"
    }
}

/// Deletion and Team direct-chat visibility shared by the list surfaces.
pub(crate) fn visible_sql(team: bool) -> &'static str {
    const COMMON: &str = "chats.storage_state IS DISTINCT FROM 'deleting'
        AND NOT EXISTS (SELECT 1 FROM public.chat_recovery_chat_deletion_fences fence WHERE fence.id = chats.id)";
    if team {
        "chats.storage_state IS DISTINCT FROM 'deleting'
        AND NOT EXISTS (SELECT 1 FROM public.chat_recovery_chat_deletion_fences fence WHERE fence.id = chats.id)
        AND (((chats.chat_visibility IS NULL OR chats.chat_visibility = 'team')
              AND chats.participant_user_hashes IS NULL AND chats.participant_key_envelopes IS NULL)
          OR (chats.chat_visibility = 'direct'
              AND chats.participant_user_hashes::jsonb @> $3::text::jsonb
              AND chats.participant_key_envelopes::jsonb -> $2::text IS NOT NULL))"
    } else {
        COMMON
    }
}

/// Bind the three scope parameters shared by `scope_sql` and `visible_sql`.
pub(crate) fn bind_scope<'q>(
    query: sqlx::query::Query<'q, sqlx::Postgres, sqlx::postgres::PgArguments>,
    owner: &'q Owner,
    user_array: &'q str,
) -> sqlx::query::Query<'q, sqlx::Postgres, sqlx::postgres::PgArguments> {
    query
        .bind(&owner.owner_hash)
        .bind(&owner.user_hash)
        .bind(user_array)
}

/// JSON text of `[user_hash]` for the direct-chat participant containment check.
pub(crate) fn user_array(owner: &Owner) -> String {
    json!([owner.user_hash]).to_string()
}

/// Lock-free clock read; the first read of a scope inserts its row exactly like the extension.
pub(crate) async fn lane_clock(
    conn: &mut PgConnection,
    scope: &str,
) -> Result<(String, i64), Failure> {
    sqlx::query("INSERT INTO public.chat_sync_clocks (scope, revision) VALUES ($1, 0) ON CONFLICT (scope) DO NOTHING")
        .bind(scope)
        .execute(&mut *conn)
        .await?;
    let row = sqlx::query(
        "SELECT epoch::text AS epoch, revision FROM public.chat_sync_clocks WHERE scope = $1",
    )
    .bind(scope)
    .fetch_one(&mut *conn)
    .await?;
    Ok((row.try_get("epoch")?, row.try_get("revision")?))
}

fn rows_json(rows: &[sqlx::postgres::PgRow]) -> Result<Vec<Value>, Failure> {
    Ok(rows.iter().map(row_json).collect::<Result<Vec<_>, _>>()?)
}

/// Saved-item memory candidates for the personal due-soon set.
pub(crate) async fn saved_items(
    conn: &mut PgConnection,
    user_hash: &str,
) -> Result<Vec<Value>, Failure> {
    let rows = sqlx::query(&format!(
        "SELECT m.id::text AS id, m.app_id, m.item_key, m.item_type, m.encrypted_item_json, m.encrypted_app_key,
                m.created_at, m.updated_at, m.item_version, m.sequence_number
           FROM public.user_app_settings_and_memories m
          WHERE m.hashed_user_id = $1 AND (m.hashed_team_id IS NULL OR m.hashed_team_id = '')
            AND ((m.app_id = 'events' AND m.item_type = 'saved_events')
              OR (m.app_id = 'travel' AND m.item_type = 'saved_connections')
              OR (m.app_id = 'travel' AND m.item_type = 'saved_stays')
              OR (m.app_id = 'home' AND m.item_type = 'saved_listings')
              OR (m.app_id = 'health' AND m.item_type = 'appointments'))
          ORDER BY m.updated_at DESC, m.id ASC LIMIT {SAVED_ITEM_LIMIT}"
    ))
    .bind(user_hash)
    .fetch_all(&mut *conn)
    .await?;
    rows_json(&rows)
}

/// Drafts of the user for the given chat ids.
pub(crate) async fn drafts_for(
    conn: &mut PgConnection,
    user_hash: &str,
    ids: &[String],
) -> Result<Vec<Value>, Failure> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let rows = sqlx::query(
        "SELECT chat_id, encrypted_content, version FROM public.drafts
          WHERE hashed_user_id = $1 AND chat_id = ANY($2::text[])",
    )
    .bind(user_hash)
    .bind(ids)
    .fetch_all(&mut *conn)
    .await?;
    rows_json(&rows)
}

async fn read_clock(conn: &mut PgConnection, owner: &Owner) -> Result<Value, Failure> {
    let (scope_epoch, scope_revision) = lane_clock(conn, &owner.scope).await?;
    let (user_epoch, user_revision) = lane_clock(conn, &owner.user_scope).await?;
    Ok(json!({ "cursor": format!("{scope_epoch}:{scope_revision}|{user_epoch}:{user_revision}") }))
}

async fn read_opened(conn: &mut PgConnection, owner: &Owner) -> Result<Value, Failure> {
    let opened: Vec<String> = sqlx::query(
        "SELECT chat_id FROM public.chat_sync_opened_chats WHERE user_scope = $1 AND chat_scope = $2
          ORDER BY revision DESC, chat_id LIMIT 32",
    )
    .bind(&owner.user_scope)
    .bind(&owner.scope)
    .fetch_all(&mut *conn)
    .await?
    .iter()
    .map(|row| row.try_get("chat_id"))
    .collect::<Result<_, _>>()?;
    // A non-UUID id cannot name a chat; it is skipped instead of failing the cast.
    let ids: Vec<String> = opened.iter().filter(|id| is_uuid(id)).cloned().collect();
    let mut by_id = std::collections::HashMap::new();
    if !ids.is_empty() {
        let array = user_array(owner);
        let sql = format!(
            "SELECT {} FROM public.chats WHERE {} AND {} AND chats.id = ANY($4::text[]::uuid[])",
            chat_select(true),
            scope_sql(owner.team),
            visible_sql(owner.team)
        );
        let rows = bind_scope(sqlx::query(&sql), owner, &array)
            .bind(&ids)
            .fetch_all(&mut *conn)
            .await?;
        for row in rows_json(&rows)? {
            if let Some(id) = row.get("id").and_then(Value::as_str) {
                by_id.insert(id.to_owned(), row.clone());
            }
        }
    }
    let chats: Vec<Value> = opened
        .iter()
        .filter_map(|id| by_id.get(id).cloned())
        .collect();
    Ok(json!({ "chats": chats }))
}

fn paging(input: &Map<String, Value>) -> Result<(i64, i64), Failure> {
    let integer = |name: &str| {
        input
            .get(name)
            .and_then(Value::as_i64)
            .filter(|n| n.abs() <= 9_007_199_254_740_991)
    };
    match (integer("offset"), integer("limit")) {
        (Some(offset), Some(limit)) if offset >= 0 && (1..=100).contains(&limit) => {
            Ok((offset, limit))
        }
        _ => Err(Failure::Invalid),
    }
}

async fn read_recent_modified(
    conn: &mut PgConnection,
    owner: &Owner,
    input: &Map<String, Value>,
) -> Result<Value, Failure> {
    let (offset, limit) = paging(input)?;
    let array = user_array(owner);
    let predicate = format!("{} AND {}", scope_sql(owner.team), visible_sql(owner.team));
    let total: i64 = bind_scope(
        sqlx::query(&format!(
            "SELECT count(*) AS total FROM public.chats WHERE {predicate}"
        )),
        owner,
        &array,
    )
    .fetch_one(&mut *conn)
    .await?
    .try_get("total")?;
    let rows = bind_scope(
        sqlx::query(&format!(
            "SELECT {} FROM public.chats WHERE {predicate}
              ORDER BY chats.last_edited_overall_timestamp DESC NULLS LAST, chats.id LIMIT $4 OFFSET $5",
            chat_select(true)
        )),
        owner,
        &array,
    )
    .bind(limit)
    .bind(offset)
    .fetch_all(&mut *conn)
    .await?;
    let chats = rows_json(&rows)?;
    let ids: Vec<String> = chats
        .iter()
        .filter_map(|row| row.get("id").and_then(Value::as_str).map(str::to_owned))
        .collect();
    let drafts = drafts_for(conn, &owner.user_hash, &ids).await?;
    Ok(json!({ "chats": chats, "drafts": drafts, "total_count": total }))
}

async fn read_overview(
    conn: &mut PgConnection,
    owner: &Owner,
    input: &Map<String, Value>,
) -> Result<Value, Failure> {
    let opened = input
        .get("last_opened_chat_id")
        .and_then(Value::as_str)
        .filter(|id| is_uuid(id))
        .map(str::to_lowercase);
    let chat = match opened {
        Some(id) => {
            let array = user_array(owner);
            let sql = format!(
                "SELECT {} FROM public.chats WHERE {} AND chats.id = $4::text::uuid LIMIT 1",
                chat_select(false),
                scope_sql(owner.team)
            );
            let row = bind_scope(sqlx::query(&sql), owner, &array)
                .bind(id)
                .fetch_optional(&mut *conn)
                .await?;
            row.as_ref()
                .map(row_json)
                .transpose()?
                .unwrap_or(Value::Null)
        }
        None => Value::Null,
    };
    let items = if owner.team {
        Value::Null
    } else {
        Value::Array(saved_items(conn, &owner.user_hash).await?)
    };
    Ok(json!({ "chat": chat, "saved_items": items }))
}

/// Operations behind the six private routes.
#[derive(Clone, Copy)]
enum Operation {
    Changes,
    Clock,
    Overview,
    Opened,
    RecentModified,
    MessageDeletions,
}

async fn dispatch(
    state: ReadState,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
    operation: Operation,
) -> Result<Json<Value>, Failure> {
    state
        .authorize(&headers)
        .map_err(|_| Failure::Unauthorized)?;
    let Json(body) = body.map_err(|_| Failure::Invalid)?;
    let input = body.as_object().ok_or(Failure::Invalid)?;
    let owner = validate_scopes(input)?;
    let _permit = state
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| Failure::Unavailable)?;
    let data = tokio::time::timeout(REQUEST_TIMEOUT, async {
        // READ COMMITTED like the extension: every read is bounded by the clock values read first.
        let mut tx = state.pool.begin().await?;
        let value = match operation {
            Operation::Clock => read_clock(&mut tx, &owner).await?,
            Operation::Opened => read_opened(&mut tx, &owner).await?,
            Operation::RecentModified => read_recent_modified(&mut tx, &owner, input).await?,
            Operation::Overview => read_overview(&mut tx, &owner, input).await?,
            Operation::MessageDeletions => {
                message_deletions::read_message_deletions(&mut tx, &owner, input).await?
            }
            Operation::Changes => chat_sync_changes::read_changes(&mut tx, &owner, input).await?,
        };
        tx.commit().await?;
        Ok::<_, Failure>(value)
    })
    .await
    .map_err(|_| Failure::Unavailable)??;
    Ok(Json(json!({ "data": data })))
}

macro_rules! route {
    ($name:ident, $operation:expr) => {
        async fn $name(
            State(state): State<ReadState>,
            headers: HeaderMap,
            body: Result<Json<Value>, JsonRejection>,
        ) -> Result<Json<Value>, Failure> {
            dispatch(state, headers, body, $operation).await
        }
    };
}
route!(changes, Operation::Changes);
route!(clock, Operation::Clock);
route!(overview, Operation::Overview);
route!(opened, Operation::Opened);
route!(recent_modified, Operation::RecentModified);
route!(message_deletions_page, Operation::MessageDeletions);

/// Register the private routes behind their own credential and a small pool.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>, max_connections: usize) -> Router {
    Router::new()
        .route("/internal/v1/chat-sync-feed/changes", post(changes))
        .route("/internal/v1/chat-sync-feed/clock", post(clock))
        .route("/internal/v1/chat-sync-feed/overview", post(overview))
        .route("/internal/v1/chat-sync-feed/opened", post(opened))
        .route(
            "/internal/v1/chat-sync-feed/message-deletions",
            post(message_deletions_page),
        )
        .route(
            "/internal/v1/chat-sync-feed/recent-modified",
            post(recent_modified),
        )
        .layer(DefaultBodyLimit::max(16 * 1024))
        .with_state(ReadState {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(max_connections)),
        })
}
