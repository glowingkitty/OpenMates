//! Write anonymous app events and read bounded popularity counts from Postgres.
//! Python retains public caching, rate limits and the fallback app list.

use crate::permits::BoundedAcquire;

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{
        DefaultBodyLimit, Query, State, rejection::JsonRejection, rejection::QueryRejection,
    },
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, PgPool};
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, ReadLimit, State as ReadState, authorize, postgres::database_error};

#[derive(Clone)]
struct Writer {
    pool: PgPool,
    token: Arc<Zeroizing<String>>,
}

#[derive(Deserialize)]
struct Popularity {
    since: i64,
    limit: u16,
}

#[derive(FromRow, Serialize)]
struct AppCount {
    app_id: String,
    usage_count: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Event {
    app_id: String,
    skill_id: String,
    model_used: Option<String>,
    focus_mode_id: Option<String>,
    settings_memory_type: Option<String>,
    timestamp: i32,
}

#[derive(Serialize)]
struct Stored {
    id: String,
}

/// Register count-only access with a separate read credential and SQL role.
pub(crate) fn reader(pool: PgPool, token: Zeroizing<String>, max_connections: usize) -> Router {
    Router::new()
        .route("/internal/v1/app-analytics/most-used", get(most_used))
        .with_state(ReadState {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(max_connections)),
        })
}

/// Register anonymous app-event insertion with its own write credential.
pub(crate) fn writer(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/app-analytics/events", post(insert))
        .layer(DefaultBodyLimit::max(16 * 1024))
        .with_state(Writer {
            pool,
            token: Arc::new(token),
        })
}

async fn most_used(
    State(state): State<ReadState>,
    headers: HeaderMap,
    query: Result<Query<Popularity>, QueryRejection>,
) -> Result<Json<Vec<AppCount>>, StatusCode> {
    state.authorize(&headers)?;
    let Query(query) = query.map_err(|_| StatusCode::BAD_REQUEST)?;
    let limit = ReadLimit { limit: query.limit }.checked()?;
    let _permit = state
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    // The legacy query returns rows in primary-key order. Its stable sort puts
    // tied apps in order of their first row after filtering by the same cutoff.
    let rows = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_as(
            r#"SELECT app_id, count(*) AS usage_count
               FROM public.app_analytics
               WHERE timestamp >= $1 AND app_id IS NOT NULL AND app_id <> ''
               GROUP BY app_id
               ORDER BY usage_count DESC, min(id::text COLLATE "C")
               LIMIT $2"#,
        )
        .bind(query.since)
        .bind(limit)
        .fetch_all(&state.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    Ok(Json(rows))
}

async fn insert(
    State(writer): State<Writer>,
    headers: HeaderMap,
    body: Result<Json<Event>, JsonRejection>,
) -> Result<Json<Stored>, StatusCode> {
    authorize(&headers, &writer.token)?;
    let Json(event) = body.map_err(|rejection| rejection.status())?;
    let id = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_scalar(
            "INSERT INTO public.app_analytics (
                 id, app_id, skill_id, model_used, focus_mode_id, settings_memory_type, timestamp
             )
             VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6) RETURNING id::text",
        )
        .bind(event.app_id)
        .bind(event.skill_id)
        .bind(event.model_used)
        .bind(event.focus_mode_id)
        .bind(event.settings_memory_type)
        .bind(event.timestamp)
        .fetch_one(&writer.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(database_error)?;
    Ok(Json(Stored { id }))
}
