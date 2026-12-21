//! Owner-scoped Project Task snapshots and cursor-based replay.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde_json::{Value, json};
use sqlx::PgPool;
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, State as Workload, permits::BoundedAcquire, valid_owner_hash};

type Error = (StatusCode, Json<Value>);

fn error(status: StatusCode, code: &'static str) -> Error {
    (status, Json(json!({ "error": code })))
}

fn unavailable() -> Error {
    error(StatusCode::SERVICE_UNAVAILABLE, "task_sync_read_failed")
}

/// Register journal replay for the private Project Task sync client.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/project-task-sync", post(read))
        .layer(DefaultBodyLimit::max(2048))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

async fn read(
    State(workload): State<Workload>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let invalid = || error(StatusCode::BAD_REQUEST, "invalid_sync_scope");
    let Json(body) = body.map_err(|_| invalid())?;
    let scope = body
        .get("scope")
        .and_then(Value::as_str)
        .filter(|value| {
            value.split_once(':').is_some_and(|(kind, id)| {
                matches!(kind, "personal" | "team") && valid_owner_hash(id)
            })
        })
        .ok_or_else(invalid)?;
    let project = body
        .get("project_hash")
        .and_then(Value::as_str)
        .filter(|value| valid_owner_hash(value))
        .ok_or_else(invalid)?;
    let cursor = body.get("cursor").and_then(Value::as_str);
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let result = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_scalar::<_, Value>(
            "SELECT public.openmates_read_project_task_changes($1, $2, $3)",
        )
        .bind(scope)
        .bind(project)
        .bind(cursor)
        .fetch_one(&workload.pool),
    )
    .await
    .map_err(|_| unavailable())?
    .map_err(|_| unavailable())?;
    Ok(Json(json!({ "data": result })))
}
