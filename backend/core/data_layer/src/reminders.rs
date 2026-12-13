//! Owner-scoped reads for reminder settings, skills and sync.
//! Vault ciphertext and decryption policy remain owned by the existing Python callers.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{FromRow, PgPool, QueryBuilder, types::Json as SqlJson};
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, State as ReadState, valid_owner_hash};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct List {
    owner_hash: String,
    status: Option<String>,
    limit: u16,
}

#[derive(FromRow, Serialize)]
struct Reminder {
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

    let mut query = QueryBuilder::new(
        "SELECT id::text AS id, hashed_user_id, encrypted_user_id, encrypted_prompt,
                encrypted_chat_history, encrypted_new_chat_title, encrypted_notification_context,
                notification_preview_token_hash, notification_preview_expires_at,
                encrypted_target_chat_id, encrypted_created_in_chat_id, vault_key_id,
                trigger_at, trigger_type, timezone, target_type, repeat_config, random_config,
                status, response_type, occurrence_count, created_at
         FROM public.reminders WHERE hashed_user_id = ",
    );
    query.push_bind(selection.owner_hash);
    if let Some(status) = selection.status {
        query.push(" AND status = ").push_bind(status);
    }
    query
        .push(" ORDER BY trigger_at ASC LIMIT ")
        .push_bind(i64::from(selection.limit));

    let _permit = state
        .permits
        .try_acquire()
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let rows = tokio::time::timeout(
        REQUEST_TIMEOUT,
        query.build_query_as::<Reminder>().fetch_all(&state.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    Ok(Json(rows))
}
