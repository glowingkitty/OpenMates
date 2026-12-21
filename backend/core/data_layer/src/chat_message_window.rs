//! Read-only hot message window and timeline for one chat (feature.chat-open hot path).
//! The Python API authorizes owner/Team access first; this private workload only reads
//! the fixed ciphertext projection and never interprets it. Mirrors the
//! `hot_message_window` / `hot_message_timeline` operations of
//! `directus/extensions/chat-archive-transaction/src/hot-message-window.js`, including
//! validation, cursor ordering and error codes. Spec: architecture.sync.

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
use sqlx::{PgPool, Row};
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, State as ReadState, pg_json::row_json};

const WINDOW_FIELDS: [&str; 17] = [
    "id",
    "client_message_id",
    "chat_id",
    "encrypted_content",
    "role",
    "hashed_user_id",
    "encrypted_sender_name",
    "encrypted_category",
    "encrypted_model_name",
    "encrypted_thinking_content",
    "encrypted_thinking_signature",
    "has_thinking",
    "thinking_token_count",
    "encrypted_pii_mappings",
    "queue_revision",
    "user_message_id",
    "created_at",
];
const TIMELINE_FIELDS: [&str; 6] = [
    "id",
    "client_message_id",
    "chat_id",
    "created_at",
    "role",
    "user_message_id",
];
const KEYS: [&str; 6] = [
    "chat_id",
    "direction",
    "limit",
    "cursor_timestamp",
    "cursor_message_id",
    "lower_bound_timestamp",
];
/// Legacy rows may lack a client id; the byte-wise "C" collation is the stable tie-break.
const MESSAGE_KEY: &str = "COALESCE(NULLIF(client_message_id, ''), id::text) COLLATE \"C\"";
const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;

/// Error body shape of the Directus extension: `{"error":{"code":...}}`.
#[derive(Debug)]
struct Failure(StatusCode, &'static str);

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": { "code": self.1 } }))).into_response()
    }
}

enum Bind {
    Int(i64),
    Text(String),
}

struct Window {
    chat_id: String,
    descending: bool,
    after: bool,
    limit: i64,
    cursor: Option<i64>,
    message_id: Option<String>,
    lower: Option<i64>,
}

/// Register the private SELECT-only route behind its own credential and pool.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>, max_connections: usize) -> Router {
    Router::new()
        .route("/internal/v1/chat-message-window/read", post(read))
        .layer(DefaultBodyLimit::max(8 * 1024))
        .with_state(ReadState {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(max_connections)),
        })
}

/// A JS `Number.isSafeInteger` equivalent for a JSON value.
fn safe_integer(value: &Value) -> Option<i64> {
    let number = value.as_i64().or_else(|| {
        value
            .as_f64()
            .filter(|float| float.fract() == 0.0 && float.abs() <= MAX_SAFE_INTEGER as f64)
            .map(|float| float as i64)
    })?;
    (number.abs() <= MAX_SAFE_INTEGER).then_some(number)
}

fn is_uuid(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        })
}

/// Validate the window exactly like the extension; the maximum differs per operation.
fn parse_window(data: &Map<String, Value>, maximum: i64) -> Result<Window, Failure> {
    const INVALID: Failure = Failure(StatusCode::BAD_REQUEST, "invalid_hot_message_window");
    if !data.keys().all(|key| KEYS.contains(&key.as_str())) {
        return Err(INVALID);
    }
    let chat_id = data
        .get("chat_id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty() && id.chars().count() <= 256)
        .ok_or(INVALID)?
        .to_owned();
    let direction = data
        .get("direction")
        .and_then(Value::as_str)
        .ok_or(INVALID)?;
    if !["latest", "before", "after"].contains(&direction) {
        return Err(INVALID);
    }
    let limit = data
        .get("limit")
        .and_then(safe_integer)
        .filter(|limit| (1..=maximum).contains(limit))
        .ok_or(INVALID)?;
    let optional_integer = |name: &str| match data.get(name) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => safe_integer(value).map(Some).ok_or(INVALID),
    };
    let cursor = optional_integer("cursor_timestamp")?;
    let lower = optional_integer("lower_bound_timestamp")?;
    let message_id = match data.get("cursor_message_id") {
        None | Some(Value::Null) => None,
        Some(Value::String(id)) if id.chars().count() <= 256 => Some(id.clone()),
        Some(_) => return Err(INVALID),
    };
    // A falsy id (empty string) selects the legacy timestamp-only cursor.
    let message_id = message_id.filter(|id| !id.is_empty());
    let cursor_rule = if direction == "latest" {
        cursor.is_none() && message_id.is_none()
    } else {
        cursor.is_some()
    };
    if !cursor_rule {
        return Err(INVALID);
    }
    Ok(Window {
        chat_id,
        descending: direction != "after",
        after: direction == "after",
        limit,
        cursor,
        message_id,
        lower,
    })
}

fn select_list(fields: &[&str]) -> String {
    fields
        .iter()
        .map(|field| {
            if *field == "id" {
                "id::text AS id".to_owned()
            } else {
                (*field).to_owned()
            }
        })
        .collect::<Vec<_>>()
        .join(", ")
}

fn window_query(window: &Window, fields: &[&str]) -> (String, Vec<Bind>) {
    let mut clauses = vec!["chat_id = $1".to_owned()];
    let mut binds = vec![Bind::Text(window.chat_id.clone())];
    if let Some(cursor) = window.cursor {
        let operator = if window.after { ">" } else { "<" };
        if let Some(message_id) = &window.message_id {
            clauses.push(format!(
                "(created_at, {MESSAGE_KEY}) {operator} (${}::bigint, ${}::text COLLATE \"C\")",
                binds.len() + 1,
                binds.len() + 2
            ));
            binds.push(Bind::Int(cursor));
            binds.push(Bind::Text(message_id.clone()));
        } else {
            // Timestamp-only cursors keep the old semantics: before inclusive, after strict.
            let operator = if window.after { ">" } else { "<=" };
            clauses.push(format!(
                "created_at {operator} ${}::bigint",
                binds.len() + 1
            ));
            binds.push(Bind::Int(cursor));
        }
    }
    if let Some(lower) = window.lower {
        clauses.push(format!("created_at > ${}::bigint", binds.len() + 1));
        binds.push(Bind::Int(lower));
    }
    let order = if window.descending { "DESC" } else { "ASC" };
    let sql = format!(
        "SELECT {} FROM public.messages WHERE {} ORDER BY created_at {order}, {MESSAGE_KEY} {order} LIMIT ${}::bigint",
        select_list(fields),
        clauses.join(" AND "),
        binds.len() + 1
    );
    binds.push(Bind::Int(window.limit));
    (sql, binds)
}

async fn read(
    State(state): State<ReadState>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Failure> {
    state
        .authorize(&headers)
        .map_err(|status| Failure(status, "internal_auth_failed"))?;
    let invalid = || Failure(StatusCode::BAD_REQUEST, "invalid_request");
    let Json(body) = body.map_err(|_| invalid())?;
    let body = body.as_object().ok_or_else(invalid)?;
    let (fields, maximum): (&[&str], i64) = match body.get("operation").and_then(Value::as_str) {
        Some("hot_message_window") => (&WINDOW_FIELDS, 101),
        Some("hot_message_timeline") => (&TIMELINE_FIELDS, 201),
        _ => return Err(invalid()),
    };
    let data = body
        .get("data")
        .and_then(Value::as_object)
        .ok_or_else(invalid)?;
    let chat_id = data
        .get("chat_id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty() && id.chars().count() <= 256)
        .ok_or(Failure(StatusCode::BAD_REQUEST, "invalid_identity"))?;
    let _permit = state.permits.acquire_bounded().await.map_err(|_| {
        Failure(
            StatusCode::SERVICE_UNAVAILABLE,
            "hot_message_window_query_failed",
        )
    })?;
    tokio::time::timeout(
        REQUEST_TIMEOUT,
        run(&state.pool, chat_id, data, fields, maximum),
    )
    .await
    .map_err(|_| {
        Failure(
            StatusCode::SERVICE_UNAVAILABLE,
            "hot_message_window_query_failed",
        )
    })?
}

/// One repeatable-read snapshot covers the chat check and the message page.
async fn run(
    pool: &PgPool,
    chat_id: &str,
    data: &Map<String, Value>,
    fields: &[&str],
    maximum: i64,
) -> Result<Json<Value>, Failure> {
    let unavailable = |_: sqlx::Error| {
        Failure(
            StatusCode::SERVICE_UNAVAILABLE,
            "hot_message_window_query_failed",
        )
    };
    // The extension cast the id in SQL, so a non-UUID id surfaced as a generic 500.
    if !is_uuid(chat_id) {
        return Err(Failure(
            StatusCode::INTERNAL_SERVER_ERROR,
            "archive_transaction_failed",
        ));
    }
    // Same as the extension: READ COMMITTED, lock the chat row FOR UPDATE, then read.
    let mut tx = pool.begin().await.map_err(unavailable)?;
    let chat = sqlx::query(
        "SELECT storage_state, owned
           FROM public.openmates_lock_chat_for_message_window($1::text::uuid)",
    )
    .bind(chat_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(unavailable)?;
    let Some(chat) = chat else {
        return Err(Failure(StatusCode::NOT_FOUND, "chat_unavailable"));
    };
    let storage_state: Option<String> = chat.try_get("storage_state").map_err(unavailable)?;
    if storage_state.as_deref() == Some("deleting") {
        return Err(Failure(StatusCode::NOT_FOUND, "chat_unavailable"));
    }
    if !chat.try_get::<bool, _>("owned").map_err(unavailable)? {
        return Err(Failure(StatusCode::CONFLICT, "archive_owner_missing"));
    }
    let window = parse_window(data, maximum)?;
    let (sql, binds) = window_query(&window, fields);
    let mut query = sqlx::query(&sql);
    for bind in binds {
        query = match bind {
            Bind::Int(value) => query.bind(value),
            Bind::Text(value) => query.bind(value),
        };
    }
    let rows = query.fetch_all(&mut *tx).await.map_err(unavailable)?;
    tx.commit().await.map_err(unavailable)?;
    if rows.len() as i64 > window.limit {
        return Err(Failure(
            StatusCode::SERVICE_UNAVAILABLE,
            "hot_message_window_query_failed",
        ));
    }
    let messages = rows
        .iter()
        .map(row_json)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|status| Failure(status, "hot_message_window_query_failed"))?;
    Ok(Json(json!({ "data": { "messages": messages } })))
}

#[cfg(test)]
#[path = "chat_message_window_tests.rs"]
mod tests;
