//! Workflow authoring maintenance writes: legacy head metadata, temporary expiry, chat-embed
//! purge and mutation-snapshot pruning.
//!
//! Mirrors the Directus `workflow-authoring-transaction` extension (`operations.js`) behind the
//! `om_data_workflow_authoring_write` workload role. Ciphertext references are deleted by name
//! and never read. Receipts and run status live in `workflow_authoring_reads` / `workflow_run_status`.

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

/// Owner hash in the `user_sha256:<64 hex>` form the extension enforces.
fn valid_owner(value: &str) -> bool {
    value.strip_prefix("user_sha256:").is_some_and(|hex| {
        hex.len() == 64
            && hex
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
    })
}

fn owner<'a>(body: &'a Map<String, Value>) -> Result<&'a str, Error> {
    body.get("owner_hash")
        .and_then(Value::as_str)
        .filter(|value| valid_owner(value))
        .ok_or_else(|| invalid("invalid_owner"))
}

fn text<'a>(body: &'a Map<String, Value>, key: &str) -> Result<&'a str, Error> {
    body.get(key)
        .and_then(Value::as_str)
        .filter(|value| (1..=255).contains(&value.len()))
        .ok_or_else(|| invalid("invalid_request"))
}

fn integer(body: &Map<String, Value>, key: &str) -> Result<i32, Error> {
    body.get(key)
        .and_then(Value::as_i64)
        .and_then(|value| i32::try_from(value).ok())
        .filter(|value| *value >= 0)
        .ok_or_else(|| invalid("invalid_request"))
}

/// Name of the sqlx failure kind, for logs that must never carry values.
fn failure_kind(failure: &sqlx::Error) -> &'static str {
    match failure {
        sqlx::Error::Database(_) => "database",
        sqlx::Error::Io(_) => "io",
        sqlx::Error::Protocol(_) => "protocol",
        sqlx::Error::RowNotFound => "row_not_found",
        sqlx::Error::ColumnDecode { .. } => "column_decode",
        sqlx::Error::Decode(_) => "decode",
        sqlx::Error::Encode(_) => "encode",
        sqlx::Error::PoolTimedOut => "pool_timed_out",
        sqlx::Error::PoolClosed => "pool_closed",
        _ => "other",
    }
}

fn transaction_error(failure: sqlx::Error) -> Error {
    let Some(cause) = failure.as_database_error() else {
        eprintln!(
            "workflow authoring write failed: {}",
            failure_kind(&failure)
        );
        return unavailable();
    };
    let status = match cause.code().as_deref() {
        Some("OM400") => StatusCode::BAD_REQUEST,
        Some("OM404") => StatusCode::NOT_FOUND,
        Some("OM409") => StatusCode::CONFLICT,
        other => {
            // SQLSTATE only: the message can quote row values.
            eprintln!(
                "workflow authoring write failed: sqlstate {}",
                other.unwrap_or("none")
            );
            return unavailable();
        }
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
    match operation {
        "legacy-head" => {
            let owner = owner(body)?;
            let workflow = text(body, "workflow_id")?;
            let expected = integer(body, "expected_version")?;
            if expected < 1 {
                return Err(invalid("invalid_version"));
            }
            let candidate = body
                .get("record")
                .filter(|value| value.is_object())
                .ok_or_else(|| invalid("invalid_request"))?;
            sqlx::query_scalar(
                "SELECT public.openmates_update_workflow_legacy_head($1,$2,$3,$4::jsonb)",
            )
            .bind(owner)
            .bind(workflow)
            .bind(expected)
            .bind(candidate)
            .fetch_one(pool)
            .await
            .map_err(transaction_error)
        }
        "expire-temporary" | "purge-chat-embed" => {
            let chat_owned = operation == "purge-chat-embed";
            let owner = owner(body)?;
            let workflow = text(body, "workflow_id")?;
            let expected = integer(body, "expected_version")?;
            let cutoff = integer(body, "cutoff")?;
            let source_chat = if chat_owned {
                Some(text(body, "source_chat_id")?)
            } else {
                None
            };
            // The extension treats any falsy team hash as "no team".
            let team = body
                .get("hashed_team_id")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty());
            sqlx::query_scalar("SELECT public.openmates_expire_workflow($1,$2,$3,$4,$5,$6,$7)")
                .bind(owner)
                .bind(workflow)
                .bind(expected)
                .bind(cutoff)
                .bind(team)
                .bind(source_chat)
                .bind(chat_owned)
                .fetch_one(pool)
                .await
                .map_err(transaction_error)
        }
        "prune-mutations" => {
            let cutoff = integer(body, "cutoff")?;
            let owner = match body.get("owner_hash") {
                None | Some(Value::Null) => None,
                Some(_) => Some(self::owner(body)?),
            };
            sqlx::query_scalar("SELECT public.openmates_prune_workflow_mutations($1,$2)")
                .bind(cutoff)
                .bind(owner)
                .fetch_one(pool)
                .await
                .map_err(transaction_error)
        }
        _ => Err(error(StatusCode::NOT_FOUND, "unknown_operation")),
    }
}

/// Register the owner-scoped Workflow authoring maintenance writes.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    // The commit carries staged ciphertext blobs, so it has its own larger body limit.
    let commit = crate::workflow_authoring_commit::router(pool.clone(), token.clone());
    Router::new()
        .route(
            "/internal/v1/workflow-authoring-write/{operation}",
            post(handle),
        )
        .layer(DefaultBodyLimit::max(1_048_576))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
        .merge(commit)
}

async fn handle(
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
