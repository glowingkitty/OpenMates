//! Release one specifically authorized inference hold without exposing its payload.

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

use crate::{
    REQUEST_TIMEOUT, State as Workload, chat_sync_feed::is_uuid, permits::BoundedAcquire,
    valid_owner_hash,
};

type Error = (StatusCode, Json<Value>);
const FIELDS: &[&str] = &[
    "protocol_version",
    "hashed_user_id",
    "preflight_id",
    "inference_task_id",
    "outbox_id",
];

fn error(status: StatusCode, code: &str) -> Error {
    (status, Json(json!({"error": {"code": code}})))
}

fn unavailable() -> Error {
    error(StatusCode::INTERNAL_SERVER_ERROR, "transaction_failed")
}

/// Register owner-fenced release independently of dispatch acknowledgements.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/inference-outbox-release", post(release))
        .layer(DefaultBodyLimit::max(2048))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

fn transaction_error(failure: sqlx::Error) -> Error {
    match failure
        .as_database_error()
        .and_then(|cause| cause.code())
        .as_deref()
    {
        Some("OM404") => error(StatusCode::NOT_FOUND, "chat_not_found"),
        Some("OM409") => error(StatusCode::CONFLICT, "outbox_release_conflict"),
        _ => unavailable(),
    }
}

async fn release(
    State(workload): State<Workload>,
    headers: HeaderMap,
    request: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let invalid = || error(StatusCode::BAD_REQUEST, "invalid_request");
    let Json(body) = request.map_err(|_| invalid())?;
    let fields = body.as_object().ok_or_else(invalid)?;
    if fields.keys().any(|key| !FIELDS.contains(&key.as_str())) {
        return Err(invalid());
    }
    if body["protocol_version"].as_f64() != Some(1.0) {
        return Err(error(
            StatusCode::UPGRADE_REQUIRED,
            "client_update_required",
        ));
    }
    let uuid = |field, code| {
        fields
            .get(field)
            .and_then(Value::as_str)
            .filter(|value| {
                is_uuid(value)
                    && !value.bytes().any(|byte| byte.is_ascii_uppercase())
                    && matches!(value.as_bytes()[14], b'1'..=b'8')
                    && matches!(value.as_bytes()[19], b'8' | b'9' | b'a' | b'b')
            })
            .ok_or_else(|| error(StatusCode::BAD_REQUEST, code))
    };
    let preflight = uuid("preflight_id", "invalid_preflight_id")?;
    let task = uuid("inference_task_id", "invalid_task_id")?;
    let outbox = uuid("outbox_id", "invalid_outbox_id")?;
    let actor = body["hashed_user_id"]
        .as_str()
        .filter(|value| valid_owner_hash(value))
        .ok_or_else(|| error(StatusCode::BAD_REQUEST, "invalid_owner_hash"))?;
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let data = tokio::time::timeout(REQUEST_TIMEOUT, sqlx::query_scalar::<_, Value>(
        "SELECT public.openmates_release_inference_outbox($1::text::uuid, $2::text::uuid, $3::text::uuid, $4)",
    ).bind(preflight).bind(task).bind(outbox).bind(actor).fetch_one(&workload.pool))
        .await.map_err(|_| unavailable())?.map_err(transaction_error)?;
    Ok(Json(json!({"data": data})))
}
