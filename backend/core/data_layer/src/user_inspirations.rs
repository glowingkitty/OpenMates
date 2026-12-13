//! Owner-scoped, bounded reads of encrypted records for feature.daily-inspiration.
//! The Python API or sync worker derives the owner from its trusted user context.
//! SQL binds that owner's existing hash and returns the content ciphertext verbatim.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, PgPool, QueryBuilder};
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, State as ReadState};

const MAX_RECORDS: u16 = 30;

/// Same opaque fields on both the read path and committed write receipts.
pub(crate) const SELECT_ENCRYPTED: &str = "
    SELECT id::text AS id, daily_inspiration_id, hashed_user_id, embed_id, encrypted_phrase,
           encrypted_assistant_response, encrypted_title, encrypted_category, encrypted_icon,
           encrypted_video_metadata, encrypted_wiki_metadata, encrypted_feature_metadata,
           encrypted_follow_up_suggestions, is_opened, opened_chat_id, generated_at, content_type,
           created_at, updated_at
      FROM public.user_daily_inspirations
";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Selection {
    owner_hash: String,
    since: Option<i64>,
    limit: u16,
}

#[derive(FromRow, Serialize)]
pub(crate) struct EncryptedInspiration {
    id: String,
    daily_inspiration_id: Option<String>,
    hashed_user_id: Option<String>,
    embed_id: Option<String>,
    encrypted_phrase: Option<String>,
    encrypted_assistant_response: Option<String>,
    encrypted_title: Option<String>,
    encrypted_category: Option<String>,
    encrypted_icon: Option<String>,
    encrypted_video_metadata: Option<String>,
    encrypted_wiki_metadata: Option<String>,
    encrypted_feature_metadata: Option<String>,
    encrypted_follow_up_suggestions: Option<String>,
    is_opened: Option<bool>,
    opened_chat_id: Option<String>,
    generated_at: Option<i32>,
    content_type: Option<String>,
    created_at: Option<i32>,
    updated_at: Option<i32>,
}

/// Keep encrypted reads behind a different token and SQL role from public content.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>, max_connections: usize) -> Router {
    Router::new()
        .route("/internal/v1/user-inspirations/list", post(list))
        .layer(DefaultBodyLimit::max(1024))
        .with_state(ReadState {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(max_connections)),
        })
}

async fn list(
    State(state): State<ReadState>,
    headers: HeaderMap,
    body: Result<Json<Selection>, JsonRejection>,
) -> Result<Json<Vec<EncryptedInspiration>>, StatusCode> {
    state.authorize(&headers)?;
    let Json(selection) = body.map_err(|rejection| rejection.status())?;
    if !valid_owner_hash(&selection.owner_hash) || !(1..=MAX_RECORDS).contains(&selection.limit) {
        return Err(StatusCode::UNPROCESSABLE_ENTITY);
    }

    let mut query = QueryBuilder::new(SELECT_ENCRYPTED);
    query
        .push(" WHERE hashed_user_id = ")
        .push_bind(selection.owner_hash);
    if let Some(since) = selection.since {
        query.push(" AND generated_at >= ").push_bind(since);
    }
    query
        .push(" ORDER BY generated_at DESC LIMIT ")
        .push_bind(i64::from(selection.limit));
    let _permit = state
        .permits
        .try_acquire()
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let rows = tokio::time::timeout(
        REQUEST_TIMEOUT,
        query
            .build_query_as::<EncryptedInspiration>()
            .fetch_all(&state.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    Ok(Json(rows))
}

/// Accept the lowercase SHA-256 representation already used by the Python adapters.
pub(crate) fn valid_owner_hash(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}
