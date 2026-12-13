//! Owner-scoped updates to the opened state of personalized inspirations.
//! The writer touches only cleartext state columns and cannot read ciphertext.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use zeroize::Zeroizing;

use crate::{
    REQUEST_TIMEOUT, authorize, inspiration_write::database_error,
    user_inspirations::valid_owner_hash,
};

#[derive(Clone)]
struct Writer {
    pool: PgPool,
    token: Arc<Zeroizing<String>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Opened {
    owner_hash: String,
    daily_inspiration_id: String,
    opened_chat_id: Option<String>,
    updated_at: i32,
}

#[derive(Serialize)]
struct Outcome {
    updated: u64,
}

/// Register the opened-state writer with its own narrow role and credential.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/user-inspirations/open", post(mark_opened))
        .layer(DefaultBodyLimit::max(4096))
        .with_state(Writer {
            pool,
            token: Arc::new(token),
        })
}

async fn mark_opened(
    State(writer): State<Writer>,
    headers: HeaderMap,
    body: Result<Json<Opened>, JsonRejection>,
) -> Result<Json<Outcome>, StatusCode> {
    authorize(&headers, &writer.token)?;
    let Json(opened) = body.map_err(|rejection| rejection.status())?;
    if !valid_owner_hash(&opened.owner_hash) || opened.daily_inspiration_id.is_empty() {
        return Err(StatusCode::UNPROCESSABLE_ENTITY);
    }

    // An omitted chat ID preserves the old value. As in the legacy lookup,
    // update at most one row, even if an installation contains duplicates.
    let result = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query(
            "UPDATE public.user_daily_inspirations
             SET is_opened = true, updated_at = $3,
                 opened_chat_id = coalesce(nullif($4, ''), opened_chat_id)
             WHERE hashed_user_id = $1 AND daily_inspiration_id = $2 AND id = (
                 SELECT id FROM public.user_daily_inspirations
                 WHERE hashed_user_id = $1 AND daily_inspiration_id = $2 LIMIT 1
             )",
        )
        .bind(opened.owner_hash)
        .bind(opened.daily_inspiration_id)
        .bind(opened.updated_at)
        .bind(opened.opened_chat_id)
        .execute(&writer.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(database_error)?;
    Ok(Json(Outcome {
        updated: result.rows_affected(),
    }))
}
