//! Start, reclaim and cancel Workflow runs with durable owner and revision fences.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde_json::{Map, Value, json};
use sqlx::PgPool;
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, State as Workload, permits::BoundedAcquire, valid_owner_hash};

type Error = (StatusCode, Json<Value>);
const COMMON: &[&str] = &["protocol_version", "workflow_id", "hashed_user_id"];

fn error(status: StatusCode, code: &str) -> Error {
    (status, Json(json!({"error": {"code": code}})))
}

fn invalid(code: &str) -> Error {
    error(StatusCode::BAD_REQUEST, code)
}

fn unavailable() -> Error {
    error(StatusCode::INTERNAL_SERVER_ERROR, "transaction_failed")
}

fn field<'a>(
    body: &'a Map<String, Value>,
    key: &str,
    max: usize,
    code: &str,
) -> Result<&'a str, Error> {
    body.get(key)
        .and_then(Value::as_str)
        .filter(|text| (1..=max).contains(&text.len()))
        .ok_or_else(|| invalid(code))
}

fn optional<'a>(
    body: &'a Map<String, Value>,
    key: &str,
    max: usize,
    code: &str,
) -> Result<Option<&'a str>, Error> {
    body.contains_key(key)
        .then(|| field(body, key, max, code))
        .transpose()
}

fn transaction_error(failure: sqlx::Error) -> Error {
    let Some(cause) = failure.as_database_error() else {
        return unavailable();
    };
    let status = match cause.code().as_deref() {
        Some("OM400") => StatusCode::BAD_REQUEST,
        Some("OM403") => StatusCode::FORBIDDEN,
        Some("OM404") => StatusCode::NOT_FOUND,
        Some("OM409") => StatusCode::CONFLICT,
        _ => return unavailable(),
    };
    let code = cause.message();
    if code.len() <= 64
        && code
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte == b'_')
    {
        return error(status, code);
    }
    unavailable()
}

async fn transact(
    pool: &PgPool,
    operation: &str,
    body: &Map<String, Value>,
) -> Result<Value, Error> {
    let options: &[&str] = match operation {
        "accept_manual_run" => &[
            "trigger_type",
            "idempotency_key",
            "encrypted_invocation_ref",
            "invocation_hash",
        ],
        "start_accepted_run" => &["run_id", "reclaim_after_seconds"],
        "request_run_cancellation" => &["run_id"],
        _ => return Err(invalid("unsupported_operation")),
    };
    if body.get("protocol_version").and_then(Value::as_f64) != Some(1.0)
        || body
            .keys()
            .any(|key| !COMMON.contains(&key.as_str()) && !options.contains(&key.as_str()))
    {
        return Err(invalid("invalid_request"));
    }
    let workflow = field(body, "workflow_id", 255, "invalid_workflow_id")?;
    if operation == "accept_manual_run" {
        let owner = field(body, "hashed_user_id", 128, "invalid_owner")?;
        let trigger = field(body, "trigger_type", 16, "invalid_trigger_type")?;
        if !matches!(trigger, "manual" | "test") {
            return Err(invalid("invalid_trigger_type"));
        }
        let key = field(body, "idempotency_key", 255, "invalid_idempotency_key")?;
        let reference = optional(
            body,
            "encrypted_invocation_ref",
            255,
            "invalid_invocation_ref",
        )?;
        let hash = optional(body, "invocation_hash", 64, "invalid_invocation_hash")?;
        if reference.is_some() != hash.is_some()
            || hash.is_some_and(|value| !valid_owner_hash(value))
        {
            return Err(invalid("invalid_invocation"));
        }
        return sqlx::query_scalar(
            "SELECT public.openmates_accept_workflow_run($1,$2,$3,$4,$5,$6)",
        )
        .bind(workflow)
        .bind(owner)
        .bind(trigger)
        .bind(key)
        .bind(reference)
        .bind(hash)
        .fetch_one(pool)
        .await
        .map_err(transaction_error);
    }
    let run = field(body, "run_id", 255, "invalid_run_id")?;
    let owner = field(body, "hashed_user_id", 128, "invalid_owner")?;
    if operation == "start_accepted_run" {
        return sqlx::query_scalar(
            "SELECT public.openmates_start_accepted_workflow_run($1,$2,$3,$4::jsonb)",
        )
        .bind(workflow)
        .bind(run)
        .bind(owner)
        .bind(body.get("reclaim_after_seconds"))
        .fetch_one(pool)
        .await
        .map_err(transaction_error);
    }
    sqlx::query_scalar("SELECT public.openmates_request_workflow_run_cancellation($1,$2,$3)")
        .bind(workflow)
        .bind(run)
        .bind(owner)
        .fetch_one(pool)
        .await
        .map_err(transaction_error)
}

/// Register owner-fenced Workflow run admission and cancellation.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route(
            "/internal/v1/workflow-run-admission/{operation}",
            post(admission),
        )
        .layer(DefaultBodyLimit::max(2048))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

async fn admission(
    State(workload): State<Workload>,
    Path(operation): Path<String>,
    headers: HeaderMap,
    request: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let Json(body) = request.map_err(|_| invalid("invalid_request"))?;
    let fields = body.as_object().ok_or_else(|| invalid("invalid_request"))?;
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let data = tokio::time::timeout(
        REQUEST_TIMEOUT,
        transact(&workload.pool, &operation, fields),
    )
    .await
    .map_err(|_| unavailable())??;
    Ok(Json(json!({"data": data})))
}
