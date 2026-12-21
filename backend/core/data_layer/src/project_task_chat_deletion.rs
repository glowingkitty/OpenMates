//! Acknowledge an owner-scoped external chat deletion and release linked tasks.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgPool;
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, State as Workload, permits::BoundedAcquire, valid_owner_hash};

type Error = (StatusCode, Json<Value>);

#[derive(Deserialize)]
struct Deletion {
    scope: String,
    provider: String,
    lookup_hash: String,
    event_id: String,
}

fn error(status: StatusCode, code: &'static str) -> Error {
    (status, Json(json!({ "error": code })))
}

fn invalid() -> Error {
    error(StatusCode::BAD_REQUEST, "task_chat_deletion_deferred")
}

fn unavailable() -> Error {
    error(
        StatusCode::SERVICE_UNAVAILABLE,
        "task_chat_deletion_deferred",
    )
}

/// Register the deletion acknowledgement with its own execute-only role.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route(
            "/internal/v1/project-task-sync/external-chat-deleted",
            post(unlink),
        )
        .layer(DefaultBodyLimit::max(2048))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

async fn unlink(
    State(workload): State<Workload>,
    headers: HeaderMap,
    body: Result<Json<Deletion>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let Json(body) = body.map_err(|_| invalid())?;
    if body.provider != "codex"
        || !body
            .scope
            .split_once(':')
            .is_some_and(|(kind, id)| matches!(kind, "personal" | "team") && valid_owner_hash(id))
        || !valid_owner_hash(&body.lookup_hash)
        || !valid_owner_hash(&body.event_id)
    {
        return Err(invalid());
    }

    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let count = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_scalar::<_, i64>(
            "SELECT public.openmates_unlink_deleted_task_chat($1, $2, $3)",
        )
        .bind(body.scope)
        .bind(body.lookup_hash)
        .bind(&body.event_id)
        .fetch_one(&workload.pool),
    )
    .await
    .map_err(|_| unavailable())?
    .map_err(|_| unavailable())?;
    Ok(Json(
        json!({ "data": { "unlinked_tasks": count, "event_id": body.event_id } }),
    ))
}
