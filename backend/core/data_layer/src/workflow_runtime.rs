//! Workflow scheduler and event-trigger transactions (claim, start, advance, accept, reconcile).
//!
//! Mirrors the Directus `workflow-runtime-transaction` extension (`operations.js`) behind the
//! `om_data_workflow_runtime` workload role. Only claim hashes and status fields move; Workflow
//! ciphertext references are passed through untouched. Run admission lives in
//! `workflow_run_admission`. Spec: `specifications/architecture/workflows`.

use std::{
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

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

use crate::{REQUEST_TIMEOUT, State as Workload, permits::BoundedAcquire};

type Error = (StatusCode, Json<Value>);

fn error(status: StatusCode, code: &str) -> Error {
    (status, Json(json!({"error": {"code": code}})))
}

fn invalid(code: &str) -> Error {
    error(StatusCode::BAD_REQUEST, code)
}

fn unavailable() -> Error {
    error(StatusCode::INTERNAL_SERVER_ERROR, "transaction_failed")
}

/// Text field with the extension's non-empty, byte-bounded rule.
fn text<'a>(
    body: &'a Map<String, Value>,
    key: &str,
    max: usize,
    code: &str,
) -> Result<&'a str, Error> {
    body.get(key)
        .and_then(Value::as_str)
        .filter(|value| (1..=max).contains(&value.len()))
        .ok_or_else(|| invalid(code))
}

/// Non-negative 31-bit integer; floats and strings are refused like `Number.isSafeInteger`.
fn integer(body: &Map<String, Value>, key: &str, code: &str) -> Result<i64, Error> {
    body.get(key)
        .and_then(Value::as_i64)
        .filter(|value| (0..=2_147_483_647).contains(value))
        .ok_or_else(|| invalid(code))
}

fn now_seconds() -> Result<i64, Error> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|elapsed| i64::try_from(elapsed.as_secs()).ok())
        .ok_or_else(unavailable)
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

fn allowed_keys(operation: &str) -> Option<&'static [&'static str]> {
    Some(match operation {
        "list_due_triggers" => &["now", "limit"],
        "claim_due_trigger" => &["trigger_id"],
        "start_claimed_run" => &["trigger_id", "run_id", "claim_generation", "claim_token"],
        "advance_claimed_trigger" => &[
            "trigger_id",
            "claim_generation",
            "claim_token",
            "next_run_at",
        ],
        "accept_event_trigger" => &[
            "trigger_id",
            "event_id",
            "hashed_user_id",
            "hashed_project_id",
            "source",
            "event_type",
        ],
        "reconcile_stale_workflow_state" => &[
            "now",
            "limit",
            "queued_timeout_seconds",
            "active_timeout_seconds",
            "wait_default_timeout_seconds",
        ],
        _ => return None,
    })
}

async fn transact(
    pool: &PgPool,
    operation: &str,
    body: &Map<String, Value>,
) -> Result<Value, Error> {
    let allowed = allowed_keys(operation).ok_or_else(|| invalid("unsupported_operation"))?;
    if body.get("protocol_version").and_then(Value::as_f64) != Some(1.0)
        || body
            .keys()
            .any(|key| key != "protocol_version" && !allowed.contains(&key.as_str()))
    {
        return Err(invalid("invalid_request"));
    }
    match operation {
        "list_due_triggers" => {
            let current = if body.contains_key("now") {
                integer(body, "now", "invalid_now")?
            } else {
                now_seconds()?
            };
            let limit = integer(body, "limit", "invalid_limit")?;
            query_one(
                sqlx::query_scalar("SELECT public.openmates_list_due_workflow_triggers($1,$2)")
                    .bind(current)
                    .bind(i32::try_from(limit).map_err(|_| invalid("invalid_limit"))?),
                pool,
            )
            .await
        }
        "claim_due_trigger" => {
            let trigger = text(body, "trigger_id", 255, "invalid_trigger_id")?;
            query_one(
                sqlx::query_scalar("SELECT public.openmates_claim_due_workflow_trigger($1)")
                    .bind(trigger),
                pool,
            )
            .await
        }
        "start_claimed_run" => {
            let trigger = text(body, "trigger_id", 255, "invalid_trigger_id")?;
            let run = text(body, "run_id", 255, "invalid_run_id")?;
            let generation = integer(body, "claim_generation", "invalid_claim_generation")?;
            let token = text(body, "claim_token", 64, "invalid_claim_token")?;
            query_one(
                sqlx::query_scalar(
                    "SELECT public.openmates_start_claimed_workflow_run($1,$2,$3,$4)",
                )
                .bind(trigger)
                .bind(run)
                .bind(i32::try_from(generation).map_err(|_| invalid("invalid_claim_generation"))?)
                .bind(token),
                pool,
            )
            .await
        }
        "advance_claimed_trigger" => {
            let trigger = text(body, "trigger_id", 255, "invalid_trigger_id")?;
            let generation = integer(body, "claim_generation", "invalid_claim_generation")?;
            let token = text(body, "claim_token", 64, "invalid_claim_token")?;
            let next = integer(body, "next_run_at", "invalid_next_run_at")?;
            query_one(
                sqlx::query_scalar(
                    "SELECT public.openmates_advance_claimed_workflow_trigger($1,$2,$3,$4)",
                )
                .bind(trigger)
                .bind(i32::try_from(generation).map_err(|_| invalid("invalid_claim_generation"))?)
                .bind(token)
                .bind(i32::try_from(next).map_err(|_| invalid("invalid_next_run_at"))?),
                pool,
            )
            .await
        }
        "accept_event_trigger" => {
            let trigger = text(body, "trigger_id", 255, "invalid_trigger_id")?;
            let event = text(body, "event_id", 255, "invalid_event_id")?;
            let owner = text(body, "hashed_user_id", 128, "invalid_owner")?;
            let project = text(body, "hashed_project_id", 128, "invalid_project")?;
            let source = text(body, "source", 64, "invalid_source")?;
            let kind = text(body, "event_type", 128, "invalid_event_type")?;
            query_one(
                sqlx::query_scalar(
                    "SELECT public.openmates_accept_workflow_event_trigger($1,$2,$3,$4,$5,$6)",
                )
                .bind(trigger)
                .bind(event)
                .bind(owner)
                .bind(project)
                .bind(source)
                .bind(kind),
                pool,
            )
            .await
        }
        _ => reconcile(pool, body).await,
    }
}

async fn reconcile(pool: &PgPool, body: &Map<String, Value>) -> Result<Value, Error> {
    let current = if body.contains_key("now") {
        integer(body, "now", "invalid_now")?
    } else {
        now_seconds()?
    };
    let limit = integer(body, "limit", "invalid_limit")?;
    let queued = integer(body, "queued_timeout_seconds", "invalid_timeout")?;
    let active = integer(body, "active_timeout_seconds", "invalid_timeout")?;
    let wait = integer(body, "wait_default_timeout_seconds", "invalid_timeout")?;
    if limit == 0 || limit > 500 || queued == 0 || active == 0 || wait == 0 {
        return Err(invalid("invalid_limit"));
    }
    let narrow = |value: i64| i32::try_from(value).map_err(|_| invalid("invalid_timeout"));
    query_one(
        sqlx::query_scalar(
            "SELECT public.openmates_reconcile_stale_workflow_state($1,$2,$3,$4,$5)",
        )
        .bind(current)
        .bind(narrow(limit)?)
        .bind(narrow(queued)?)
        .bind(narrow(active)?)
        .bind(narrow(wait)?),
        pool,
    )
    .await
}

async fn query_one<'q>(
    query: sqlx::query::QueryScalar<'q, sqlx::Postgres, Value, sqlx::postgres::PgArguments>,
    pool: &PgPool,
) -> Result<Value, Error> {
    query.fetch_one(pool).await.map_err(transaction_error)
}

/// Register the scheduler and event-trigger Workflow runtime operations.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    // Delivery and website state carry client ciphertext, so they get their own larger body limit.
    let delivery = crate::workflow_runtime_delivery::router(pool.clone(), token.clone());
    Router::new()
        .route("/internal/v1/workflow-runtime/{operation}", post(runtime))
        .layer(DefaultBodyLimit::max(4096))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
        .merge(delivery)
}

async fn runtime(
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
