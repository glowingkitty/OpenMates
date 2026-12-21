//! Owner-scoped updates to the workflow head's latest run status.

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
    (status, Json(json!({ "error": { "code": code } })))
}

fn invalid() -> Error {
    error(StatusCode::BAD_REQUEST, "invalid_request")
}

fn unavailable() -> Error {
    error(StatusCode::INTERNAL_SERVER_ERROR, "transaction_failed")
}

/// Register the run-status projection writer with its own scoped service token.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/workflow-run-status", post(update))
        .layer(DefaultBodyLimit::max(4096))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(2)),
        })
}

async fn update(
    State(workload): State<Workload>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let Json(body) = body.map_err(|_| invalid())?;
    let string = |key, limit| {
        body.get(key)
            .and_then(Value::as_str)
            .filter(|value| (1..=limit).contains(&value.len()))
            .ok_or_else(invalid)
    };
    let owner = string("owner_hash", 80)?;
    if !owner
        .strip_prefix("user_sha256:")
        .is_some_and(valid_owner_hash)
    {
        return Err(error(StatusCode::BAD_REQUEST, "invalid_owner"));
    }
    let workflow = string("workflow_id", 255)?;
    let run = string("run_id", 255)?;
    let status = string("status", 64)?;
    let timestamp = body
        .get("updated_at")
        .and_then(Value::as_f64)
        .filter(|number| (0.0..=f64::from(i32::MAX)).contains(number) && number.fract() == 0.0)
        .map(|number| number as i32)
        .ok_or_else(invalid)?;
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let updated = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_scalar::<_, bool>(
            "SELECT public.openmates_set_workflow_run_status($1, $2, $3, $4, $5)",
        )
        .bind(owner)
        .bind(workflow)
        .bind(run)
        .bind(status)
        .bind(timestamp)
        .fetch_one(&workload.pool),
    )
    .await
    .map_err(|_| unavailable())?
    .map_err(|_| unavailable())?;
    if !updated {
        return Err(error(StatusCode::NOT_FOUND, "workflow_not_found"));
    }
    Ok(Json(json!({ "data": { "updated": true } })))
}
