//! Append-only transition recording and bounded health event retention.
//! Python decides when to record a transition and parses the legacy cutoff window.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, PgPool, types::Json as SqlJson};
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, authorize, inspiration_write::database_error};

const RETENTION_WINDOW: usize = 1000;

#[derive(Clone)]
struct Writer {
    pool: PgPool,
    token: Arc<Zeroizing<String>>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Event {
    id: String,
    service_type: String,
    service_id: String,
    previous_status: Option<String>,
    new_status: String,
    error_message: Option<String>,
    response_time_ms: Option<f64>,
    duration_seconds: Option<i32>,
    created_at: String,
}

#[derive(FromRow, Serialize)]
struct Oldest {
    id: String,
    created_at: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Expired {
    id: String,
    created_at: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Prune {
    rows: Vec<Expired>,
}

#[derive(Serialize)]
struct Appended {
    inserted: u64,
}

#[derive(Serialize)]
struct Pruned {
    deleted: u64,
}

/// Register write and retention commands for the dedicated health event role.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/health-events/append", post(append))
        .route("/internal/v1/health-events/oldest", get(oldest))
        .route("/internal/v1/health-events/prune", post(prune))
        .layer(DefaultBodyLimit::max(512 * 1024))
        .with_state(Writer {
            pool,
            token: Arc::new(token),
        })
}

async fn append(
    State(writer): State<Writer>,
    headers: HeaderMap,
    body: Result<Json<Event>, JsonRejection>,
) -> Result<Json<Appended>, StatusCode> {
    authorize(&headers, &writer.token)?;
    let Json(event) = body.map_err(|rejection| rejection.status())?;
    if chrono::DateTime::parse_from_rfc3339(&event.created_at).is_err() {
        return Err(StatusCode::UNPROCESSABLE_ENTITY);
    }

    let result = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query(
            "INSERT INTO public.health_events (
                 id, service_type, service_id, previous_status, new_status, error_message,
                 response_time_ms, duration_seconds, created_at
             )
             SELECT id, service_type, service_id, previous_status, new_status, error_message,
                    response_time_ms, duration_seconds, created_at
               FROM jsonb_populate_record(NULL::public.health_events, $1)",
        )
        .bind(SqlJson(event))
        .execute(&writer.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(database_error)?;
    Ok(Json(Appended {
        inserted: result.rows_affected(),
    }))
}

async fn oldest(
    State(writer): State<Writer>,
    headers: HeaderMap,
) -> Result<Json<Vec<Oldest>>, StatusCode> {
    authorize(&headers, &writer.token)?;
    let rows = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_as(
            "SELECT id::text AS id, created_at::text AS created_at
             FROM public.health_events ORDER BY health_events.created_at LIMIT 1000",
        )
        .fetch_all(&writer.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(database_error)?;
    Ok(Json(rows))
}

async fn prune(
    State(writer): State<Writer>,
    headers: HeaderMap,
    body: Result<Json<Prune>, JsonRejection>,
) -> Result<Json<Pruned>, StatusCode> {
    authorize(&headers, &writer.token)?;
    let Json(prune) = body.map_err(|rejection| rejection.status())?;
    if prune.rows.len() > RETENTION_WINDOW {
        return Err(StatusCode::UNPROCESSABLE_ENTITY);
    }
    // Keep the legacy scan limit, and delete only rows whose timestamps still match.
    let result = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query(
            "WITH oldest AS (
                 SELECT id FROM public.health_events ORDER BY created_at LIMIT 1000
             )
             DELETE FROM public.health_events AS stored
             USING jsonb_to_recordset($1) AS eligible(id uuid, created_at text)
             WHERE stored.id = eligible.id AND stored.created_at::text = eligible.created_at
               AND stored.id IN (SELECT id FROM oldest)",
        )
        .bind(SqlJson(prune.rows))
        .execute(&writer.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(database_error)?;
    Ok(Json(Pruned {
        deleted: result.rows_affected(),
    }))
}
