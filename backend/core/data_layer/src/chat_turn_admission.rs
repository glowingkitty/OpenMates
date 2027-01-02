//! Chat turn admission workload: Rust port of the extension's preflight admission
//! (`prepare_preflight`, `prepare_personal_voice_preflight`). One request is one SQL call,
//! i.e. one extension database transaction.
//!
//! The router serves `POST /internal/v1/chat-turn-admission/{operation}` over a fixed
//! operation allowlist. New operations are added to `allowed_fields` and `SQL_CODES` and as
//! a branch of `openmates_write_chat_turn_admission` (migration 0090 and later).
//!
//! Named deviations from the extension:
//! - The extension logs 23 `*_ms` phase timings and event loop fields; this service logs
//!   only the coarse total and failure flag around the SQL call, when
//!   `CHAT_RECOVERY_ADMISSION_TIMING_ENABLED` is set and not `false`.
//! - Ids (`gen_random_uuid`) and timestamps come from the database clock, so parity checks
//!   compare them by structure.

use std::{sync::Arc, time::Instant};

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde_json::{Value, json};
use sqlx::PgPool;
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::chat_turn_admission_admit as admit;
use crate::chat_turn_admission_jobs as jobs;
use crate::{REQUEST_TIMEOUT, State as Workload, permits::BoundedAcquire};

type Error = (StatusCode, Json<Value>);

/// A turn carries a message and chat metadata of up to 16 MiB per ciphertext field.
const MAX_BODY_BYTES: usize = 64 * 1024 * 1024;
const TIMING_ENV: &str = "CHAT_RECOVERY_ADMISSION_TIMING_ENABLED";
/// Codes the SQL functions may raise; anything else becomes `transaction_failed`.
const SQL_CODES: &[&str] = &[
    "account_recovery_fenced",
    "chat_not_found",
    "cutover_state_corrupt",
    "existing_chat_metadata_forbidden",
    "immutable_chat_key_mismatch",
    "inference_temporarily_paused",
    "invalid_chat_id",
    "invalid_chat_timestamp",
    "invalid_commitment_version",
    "invalid_device",
    "invalid_encrypted_chat_metadata",
    "invalid_encrypted_message",
    "invalid_inference_commitment",
    "invalid_key_version",
    "invalid_message_id",
    "invalid_message_timestamp",
    "invalid_message_version",
    "invalid_owner",
    "invalid_queued_after_task_id",
    "invalid_recovery_public_key",
    "invalid_team",
    "invalid_turn_id",
    "invalid_wrapped_chat_key",
    "message_identity_conflict",
    "message_identity_mismatch",
    "new_chat_metadata_required",
    "preflight_expired",
    "preflight_mismatch",
    "recovery_key_mismatch",
    "unsupported_operation",
    "version_conflict",
];

fn error(status: StatusCode, code: &str) -> Error {
    (status, Json(json!({"error": {"code": code}})))
}

fn invalid(code: &str) -> Error {
    error(StatusCode::BAD_REQUEST, code)
}

fn unavailable() -> Error {
    error(StatusCode::INTERNAL_SERVER_ERROR, "transaction_failed")
}

fn transaction_error(failure: sqlx::Error) -> Error {
    let Some(cause) = failure.as_database_error() else {
        return unavailable();
    };
    let status = match cause.code().as_deref() {
        Some("OM400") => StatusCode::BAD_REQUEST,
        Some("OM404") => StatusCode::NOT_FOUND,
        Some("OM409") => StatusCode::CONFLICT,
        Some("OM410") => StatusCode::GONE,
        Some("OM426") => StatusCode::UPGRADE_REQUIRED,
        Some("OM500") => StatusCode::INTERNAL_SERVER_ERROR,
        Some("OM503") => StatusCode::SERVICE_UNAVAILABLE,
        _ => return unavailable(),
    };
    let known = SQL_CODES
        .iter()
        .chain(admit::SQL_CODES)
        .chain(jobs::SQL_CODES);
    match known.into_iter().find(|code| **code == cause.message()) {
        Some(code) => error(status, code),
        None => unavailable(),
    }
}

/// Request fields per operation (the extension's `OPERATION_FIELDS`), excluding
/// `protocol_version`. The voice operation validates with the `prepare_preflight` fields,
/// like the extension's `parsePreflightData`.
fn allowed_fields(operation: &str) -> Option<&'static [&'static str]> {
    Some(match operation {
        "prepare_preflight" | "prepare_personal_voice_preflight" => &[
            "hashed_user_id",
            "chat_id",
            "turn_id",
            "user_message_id",
            "device_hash",
            "chat_key_version",
            "wrapped_chat_key",
            "recovery_public_key",
            "inference_commitment",
            "commitment_version",
            "expected_messages_v",
            "encrypted_user_message",
            "encrypted_chat_metadata",
            "hashed_team_id",
            "queued_after_task_id",
        ],
        _ => return None,
    })
}

/// Same order as `operationBody`: unknown field is 400, then the protocol version is 426.
fn validate(operation: &str, body: &Value) -> Result<(), Error> {
    let options = allowed_fields(operation)
        .or_else(|| admit::allowed_fields(operation))
        .or_else(|| jobs::allowed_fields(operation))
        .ok_or_else(|| invalid("unsupported_operation"))?;
    let fields = body.as_object().ok_or_else(|| invalid("invalid_request"))?;
    if fields
        .keys()
        .any(|key| key != "protocol_version" && !options.contains(&key.as_str()))
    {
        return Err(invalid("invalid_request"));
    }
    if body["protocol_version"].as_f64() != Some(1.0) {
        return Err(error(
            StatusCode::UPGRADE_REQUIRED,
            "client_update_required",
        ));
    }
    Ok(())
}

fn timing_enabled() -> bool {
    std::env::var(TIMING_ENV).is_ok_and(|value| value != "false")
}

/// Expose only chat turn admission operations.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route(
            "/internal/v1/chat-turn-admission/{operation}",
            post(write).layer(DefaultBodyLimit::max(MAX_BODY_BYTES)),
        )
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

async fn write(
    State(workload): State<Workload>,
    Path(operation): Path<String>,
    headers: HeaderMap,
    request: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let Json(body) = request.map_err(|_| invalid("invalid_request"))?;
    validate(&operation, &body)?;
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let started = Instant::now();
    let timing = timing_enabled();
    let label = operation.clone();
    let sql = if admit::OPERATIONS.contains(&operation.as_str()) {
        admit::ENTRY_SQL
    } else if jobs::OPERATIONS.contains(&operation.as_str()) {
        jobs::ENTRY_SQL
    } else {
        "SELECT public.openmates_write_chat_turn_admission($1,$2)"
    };
    let query = sqlx::query_scalar::<_, Value>(sql)
        .bind(operation)
        .bind(body);
    let outcome = tokio::time::timeout(REQUEST_TIMEOUT, query.fetch_one(&workload.pool))
        .await
        .map_err(|_| unavailable())
        .and_then(|result| result.map_err(transaction_error));
    if timing {
        eprintln!(
            "chat turn admission {label} total_ms={} failed={}",
            started.elapsed().as_millis(),
            outcome.is_err()
        );
    }
    Ok(Json(json!({"data": outcome?})))
}
