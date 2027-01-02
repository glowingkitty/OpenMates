//! Owner-scoped reads for reminder settings, skills and sync.
//! Vault ciphertext and decryption policy remain owned by the existing Python callers.

use crate::permits::BoundedAcquire;
use crate::permits::BoundedAcquireOwned;

use std::{io, sync::Arc};

use axum::{
    Json, Router,
    body::Body,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{FromRow, PgPool, Postgres, QueryBuilder, types::Json as SqlJson};
use tokio::sync::{Semaphore, mpsc};
use tokio_stream::{StreamExt, wrappers::ReceiverStream};
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, State as ReadState, postgres::database_error, valid_owner_hash};

const SELECT_REMINDERS: &str = "
    SELECT id::text AS id, hashed_user_id, encrypted_user_id, encrypted_prompt,
           encrypted_chat_history, encrypted_new_chat_title, encrypted_notification_context,
           notification_preview_token_hash, notification_preview_expires_at,
           encrypted_target_chat_id, encrypted_created_in_chat_id, vault_key_id,
           trigger_at, trigger_type, timezone, target_type, repeat_config, random_config,
           status, response_type, occurrence_count, created_at
      FROM public.reminders
";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ById {
    id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Cutoff {
    due_before: i64,
}

#[derive(Serialize)]
struct PendingCount {
    pending: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct List {
    owner_hash: String,
    status: Option<String>,
    limit: u16,
}

/// Existing stored reminder representation with opaque Vault fields.
#[derive(Deserialize, FromRow, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Reminder {
    id: String,
    hashed_user_id: Option<String>,
    encrypted_user_id: Option<String>,
    encrypted_prompt: Option<String>,
    encrypted_chat_history: Option<String>,
    encrypted_new_chat_title: Option<String>,
    encrypted_notification_context: Option<String>,
    notification_preview_token_hash: Option<String>,
    notification_preview_expires_at: Option<i32>,
    encrypted_target_chat_id: Option<String>,
    encrypted_created_in_chat_id: Option<String>,
    vault_key_id: Option<String>,
    trigger_at: Option<i32>,
    trigger_type: Option<String>,
    timezone: Option<String>,
    target_type: Option<String>,
    repeat_config: Option<SqlJson<Value>>,
    random_config: Option<SqlJson<Value>>,
    status: Option<String>,
    response_type: Option<String>,
    occurrence_count: Option<i32>,
    created_at: Option<i32>,
}

impl Reminder {
    /// Require the owner, ciphertext and scheduling metadata supplied by the skill.
    pub(crate) fn valid_creation(&self) -> bool {
        !self.id.is_empty()
            && self.hashed_user_id.as_deref().is_some_and(valid_owner_hash)
            && self
                .encrypted_user_id
                .as_deref()
                .is_some_and(|id| !id.is_empty())
            && self.encrypted_prompt.is_some()
            && self
                .vault_key_id
                .as_deref()
                .is_some_and(|key| !key.is_empty())
            && self.trigger_at.is_some()
            && self.status.is_some()
    }
}

/// Register only the owner-scoped listing with its dedicated reader credentials.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>, max_connections: usize) -> Router {
    Router::new()
        .route("/internal/v1/reminders/list", post(list))
        .layer(DefaultBodyLimit::max(2048))
        .with_state(ReadState {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(max_connections)),
        })
}

/// Register single-record and scheduler lookups separately from the owner listing.
pub(crate) fn system_reader(
    pool: PgPool,
    token: Zeroizing<String>,
    max_connections: usize,
) -> Router {
    Router::new()
        .route("/internal/v1/reminders/record", post(by_id))
        .route("/internal/v1/reminders/overdue", post(overdue))
        .route("/internal/v1/reminders/window", post(window))
        .route("/internal/v1/reminders/pending-count", get(pending_count))
        .layer(DefaultBodyLimit::max(2048))
        .with_state(ReadState {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(max_connections)),
        })
}

async fn by_id(
    State(state): State<ReadState>,
    headers: HeaderMap,
    body: Result<Json<ById>, JsonRejection>,
) -> Result<Json<Vec<Reminder>>, StatusCode> {
    state.authorize(&headers)?;
    let Json(selection) = body.map_err(|rejection| rejection.status())?;
    let mut query = QueryBuilder::new(SELECT_REMINDERS);
    query
        .push(" WHERE id = ")
        .push_bind(selection.id)
        .push("::uuid");
    fetch(&state, &mut query).await
}

async fn overdue(
    State(state): State<ReadState>,
    headers: HeaderMap,
    body: Result<Json<Cutoff>, JsonRejection>,
) -> Result<Json<Vec<Reminder>>, StatusCode> {
    state.authorize(&headers)?;
    let Json(selection) = body.map_err(|rejection| rejection.status())?;
    let mut query = QueryBuilder::new(SELECT_REMINDERS);
    query
        .push(" WHERE status = 'pending' AND trigger_at <= ")
        .push_bind(selection.due_before)
        .push(" ORDER BY trigger_at ASC LIMIT 500");
    fetch(&state, &mut query).await
}

async fn window(
    State(state): State<ReadState>,
    headers: HeaderMap,
    body: Result<Json<Cutoff>, JsonRejection>,
) -> Result<Response, StatusCode> {
    state.authorize(&headers)?;
    let Json(selection) = body.map_err(|rejection| rejection.status())?;
    let permit = state
        .permits
        .acquire_owned_bounded()
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let (sender, receiver) = mpsc::channel(16);
    tokio::spawn(async move {
        let _permit = permit;
        let result = tokio::time::timeout(
            REQUEST_TIMEOUT,
            stream_window(&state.pool, selection.due_before, &sender),
        )
        .await;
        if !matches!(result, Ok(Ok(()))) {
            let _ = sender.try_send(Err(io::Error::other("Reminder snapshot unavailable")));
        }
    });
    Ok((
        [(header::CONTENT_TYPE, "application/x-ndjson")],
        Body::from_stream(ReceiverStream::new(receiver)),
    )
        .into_response())
}

async fn pending_count(
    State(state): State<ReadState>,
    headers: HeaderMap,
) -> Result<Json<PendingCount>, StatusCode> {
    state.authorize(&headers)?;
    let _permit = state
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let pending = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_scalar("SELECT count(*) FROM public.reminders WHERE status = 'pending'")
            .fetch_one(&state.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(database_error)?;
    Ok(Json(PendingCount { pending }))
}

async fn stream_window(
    pool: &PgPool,
    due_before: i64,
    sender: &mpsc::Sender<Result<Vec<u8>, io::Error>>,
) -> Result<(), ()> {
    let mut query = QueryBuilder::new(SELECT_REMINDERS);
    query
        .push(" WHERE status = 'pending' AND trigger_at <= ")
        .push_bind(due_before)
        .push(" ORDER BY trigger_at ASC");
    let mut rows = query.build_query_as::<Reminder>().fetch(pool);
    let mut count = 0u64;
    while let Some(row) = rows.next().await {
        let mut line = serde_json::to_vec(&row.map_err(|_| ())?).map_err(|_| ())?;
        line.push(b'\n');
        sender.send(Ok(line)).await.map_err(|_| ())?;
        count += 1;
    }
    // The consumer checks the final count before using a snapshot.
    let done = format!("{{\"complete\":{count}}}\n");
    sender.send(Ok(done.into_bytes())).await.map_err(|_| ())
}

async fn list(
    State(state): State<ReadState>,
    headers: HeaderMap,
    body: Result<Json<List>, JsonRejection>,
) -> Result<Json<Vec<Reminder>>, StatusCode> {
    state.authorize(&headers)?;
    let Json(selection) = body.map_err(|rejection| rejection.status())?;
    if !valid_owner_hash(&selection.owner_hash) || !(1..=1000).contains(&selection.limit) {
        return Err(StatusCode::UNPROCESSABLE_ENTITY);
    }

    let mut query = QueryBuilder::new(SELECT_REMINDERS);
    query
        .push(" WHERE hashed_user_id = ")
        .push_bind(selection.owner_hash);
    if let Some(status) = selection.status {
        query.push(" AND status = ").push_bind(status);
    }
    query
        .push(" ORDER BY trigger_at ASC LIMIT ")
        .push_bind(i64::from(selection.limit));

    fetch(&state, &mut query).await
}

async fn fetch(
    state: &ReadState,
    query: &mut QueryBuilder<'_, Postgres>,
) -> Result<Json<Vec<Reminder>>, StatusCode> {
    let _permit = state
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let rows = tokio::time::timeout(
        REQUEST_TIMEOUT,
        query.build_query_as::<Reminder>().fetch_all(&state.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(database_error)?;
    Ok(Json(rows))
}
