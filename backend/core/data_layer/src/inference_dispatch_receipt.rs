//! Acknowledge one previously published inference outbox entry.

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

use crate::{REQUEST_TIMEOUT, State as Workload, chat_sync_feed::is_uuid, permits::BoundedAcquire};

const FIELDS: &[&str] = &["protocol_version", "outbox_id", "inference_task_id"];
type Error = (StatusCode, Json<Value>);

fn error(status: StatusCode, code: &'static str) -> Error {
    (status, Json(json!({ "error": { "code": code } })))
}

fn unavailable() -> Error {
    error(StatusCode::INTERNAL_SERVER_ERROR, "transaction_failed")
}

/// Register one mutation with a receipt-only service credential.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/inference-dispatch-receipt", post(dispatched))
        .layer(DefaultBodyLimit::max(2048))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

async fn dispatched(
    State(workload): State<Workload>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let invalid = || error(StatusCode::BAD_REQUEST, "invalid_request");
    let Json(body) = body.map_err(|_| invalid())?;
    let body = body.as_object().ok_or_else(invalid)?;
    if body.keys().any(|key| !FIELDS.contains(&key.as_str())) {
        return Err(invalid());
    }
    if body.get("protocol_version").and_then(Value::as_f64) != Some(1.0) {
        return Err(error(
            StatusCode::UPGRADE_REQUIRED,
            "client_update_required",
        ));
    }
    let uuid = |field, code| {
        body.get(field)
            .and_then(Value::as_str)
            .filter(|value| {
                is_uuid(value)
                    && !value.bytes().any(|byte| byte.is_ascii_uppercase())
                    && matches!(value.as_bytes()[14], b'1'..=b'8')
                    && matches!(value.as_bytes()[19], b'8' | b'9' | b'a' | b'b')
            })
            .ok_or_else(|| error(StatusCode::BAD_REQUEST, code))
    };
    let outbox = uuid("outbox_id", "invalid_outbox_id")?;
    let task = uuid("inference_task_id", "invalid_task_id")?;
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let data = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_scalar::<_, Value>(
            "SELECT public.openmates_mark_inference_outbox_dispatched($1::text::uuid, $2::text::uuid)",
        )
        .bind(outbox)
        .bind(task)
        .fetch_one(&workload.pool),
    )
    .await
    .map_err(|_| unavailable())?
    .map_err(|_| unavailable())?;
    match data.get("error").and_then(Value::as_str) {
        Some("outbox_not_found") => Err(error(StatusCode::NOT_FOUND, "outbox_not_found")),
        Some("invalid_outbox_state") => Err(error(StatusCode::CONFLICT, "invalid_outbox_state")),
        Some("outbox_dispatch_conflict") => {
            Err(error(StatusCode::CONFLICT, "outbox_dispatch_conflict"))
        }
        Some(_) => Err(unavailable()),
        None => Ok(Json(json!({ "data": data }))),
    }
}
