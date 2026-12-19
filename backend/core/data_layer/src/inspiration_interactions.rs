//! Atomic increments for the public Daily Inspiration pool's aggregate counter.
//! Python authenticates the user. The internal request carries only a pool or video ID.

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

use crate::{REQUEST_TIMEOUT, authorize, inspiration_pool::valid_video_id};

#[derive(Clone)]
struct Counter {
    pool: PgPool,
    token: Arc<Zeroizing<String>>,
}

#[derive(Deserialize)]
#[serde(
    tag = "by",
    content = "id",
    rename_all = "snake_case",
    deny_unknown_fields
)]
enum Target {
    Row(String),
    Video(String),
}

#[derive(Serialize)]
struct Outcome {
    updated: u64,
}

/// Register the counter with an independent, column-scoped database role.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/inspiration-pool/increment", post(increment))
        .layer(DefaultBodyLimit::max(1024))
        .with_state(Counter {
            pool,
            token: Arc::new(token),
        })
}

async fn increment(
    State(counter): State<Counter>,
    headers: HeaderMap,
    body: Result<Json<Target>, JsonRejection>,
) -> Result<Json<Outcome>, StatusCode> {
    authorize(&headers, &counter.token)?;
    let Json(target) = body.map_err(|rejection| rejection.status())?;
    let (sql, id) = match target {
        Target::Row(id) => (
            "UPDATE public.daily_inspiration_pool SET interaction_count = coalesce(interaction_count, 0) + 1
             WHERE id = $1::uuid",
            id,
        ),
        Target::Video(id) if valid_video_id(&id) => (
            "UPDATE public.daily_inspiration_pool SET interaction_count = coalesce(interaction_count, 0) + 1
             WHERE id = (SELECT id FROM public.daily_inspiration_pool WHERE youtube_id = $1 ORDER BY id LIMIT 1)",
            id,
        ),
        Target::Video(_) => return Err(StatusCode::UNPROCESSABLE_ENTITY),
    };
    let result = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query(sql).bind(id).execute(&counter.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(|error| {
        if error
            .as_database_error()
            .and_then(|failure| failure.code())
            .as_deref()
            == Some("22P02")
        {
            StatusCode::UNPROCESSABLE_ENTITY
        } else {
            StatusCode::SERVICE_UNAVAILABLE
        }
    })?;
    Ok(Json(Outcome {
        updated: result.rows_affected(),
    }))
}
