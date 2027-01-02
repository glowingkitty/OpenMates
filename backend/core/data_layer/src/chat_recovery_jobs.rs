//! Recovery job delivery (list, lease, renew), chat deletion fence lookup, the voice call
//! lifecycle message, call cleanup disqualification and the recovery cutover controls.
//! Mirrors the `chat-recovery-transaction` extension: sealed payloads and ciphertext stay
//! opaque, lease tokens are generated here and stored only as a digest by the SQL function.

use std::sync::Arc;

use argon2::password_hash::rand_core::{OsRng, RngCore};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde_json::{Value, json};
use sqlx::PgPool;
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, State as Workload, permits::BoundedAcquire};

type Error = (StatusCode, Json<Value>);

/// Same ceiling as the extension for one client ciphertext string.
const MAX_CONTENT_BYTES: usize = 16 * 1024 * 1024;
const LIFECYCLE: &str = "persist_call_lifecycle";
const LEASE: &str = "lease_job";
/// Codes the SQL functions may raise; anything else becomes `transaction_failed`.
const SQL_CODES: &[&str] = &[
    "account_recovery_fenced",
    "call_lifecycle_conflict",
    "chat_not_found",
    "cutover_state_corrupt",
    "duplicate_chat_id",
    "invalid_call_lifecycle",
    "invalid_chat",
    "invalid_chat_id",
    "invalid_chat_ids",
    "invalid_chat_timestamp",
    "invalid_device",
    "invalid_encrypted_message",
    "invalid_job_id",
    "invalid_lease_generation",
    "invalid_lease_token",
    "invalid_message_id",
    "invalid_messages_version",
    "invalid_owner",
    "invalid_owner_hash",
    "invalid_pause_state",
    "invalid_turn",
    "lease_conflict",
    "lease_tenure_exhausted",
    "recovery_job_not_found",
    "stale_lease",
    "unsupported_operation",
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
        Some("OM500") => StatusCode::INTERNAL_SERVER_ERROR,
        _ => return unavailable(),
    };
    match SQL_CODES.iter().find(|code| **code == cause.message()) {
        Some(code) => error(status, code),
        None => unavailable(),
    }
}

/// Allowed request fields per operation (the extension's `OPERATION_FIELDS`), excluding
/// `protocol_version`; `None` for an operation this workload does not serve.
fn allowed_fields(operation: &str) -> Option<&'static [&'static str]> {
    Some(match operation {
        "list_available_jobs" => &["hashed_user_id", "device_hash"],
        LEASE => &[
            "job_id",
            "hashed_user_id",
            "device_hash",
            "personal_chat_id",
            "personal_turn_id",
        ],
        "renew_lease" => &[
            "job_id",
            "hashed_user_id",
            "device_hash",
            "lease_generation",
            "lease_token",
        ],
        "lookup_chat_deletion_fences" => &["hashed_user_id", "chat_ids"],
        "disqualify_call_cleanup_owner" => &["hashed_user_id"],
        LIFECYCLE => &[
            "hashed_user_id",
            "chat_id",
            "message_id",
            "encrypted_content",
            "created_at",
        ],
        "get_cutover_state" => &[],
        "set_sends_paused" => &["sends_paused"],
        _ => return None,
    })
}

/// SQL entry point for an operation: recovery jobs or the protocol control singleton.
fn sql_function(operation: &str) -> &'static str {
    match operation {
        "get_cutover_state" | "set_sends_paused" => {
            "SELECT public.openmates_write_chat_recovery_control($1,$2)"
        }
        _ => "SELECT public.openmates_write_chat_recovery_jobs($1,$2)",
    }
}

/// Same order as `operationBody`: unknown field is 400, then the protocol version is 426.
fn validate(operation: &str, body: &Value) -> Result<(), Error> {
    let options = allowed_fields(operation).ok_or_else(|| invalid("unsupported_operation"))?;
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

/// A fresh 32-byte lease token in the extension's base64url encoding.
fn lease_token() -> Result<String, Error> {
    let mut bytes = Zeroizing::new([0u8; 32]);
    OsRng
        .try_fill_bytes(bytes.as_mut_slice())
        .map_err(|_| unavailable())?;
    Ok(URL_SAFE_NO_PAD.encode(bytes.as_slice()))
}

/// Expose only recovery job delivery, call lifecycle and cutover controls.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    // Only the call lifecycle route carries ciphertext, so only it gets the large body limit.
    Router::new()
        .route(
            "/internal/v1/chat-recovery-jobs/persist_call_lifecycle",
            post(write).layer(DefaultBodyLimit::max(MAX_CONTENT_BYTES + 4096)),
        )
        .route(
            "/internal/v1/chat-recovery-jobs/{operation}",
            post(write).layer(DefaultBodyLimit::max(64 * 1024)),
        )
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

async fn write(
    State(workload): State<Workload>,
    // Routes with their own body limit are literal paths without an `{operation}` segment,
    // so the operation is the last path segment rather than a `Path` parameter.
    uri: axum::http::Uri,
    headers: HeaderMap,
    request: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    let operation = crate::operation_from_path(uri.path());
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let Json(mut body) = request.map_err(|_| invalid("invalid_request"))?;
    validate(&operation, &body)?;
    if operation == LEASE
        && let Some(fields) = body.as_object_mut()
    {
        fields.insert("lease_token".to_owned(), Value::String(lease_token()?));
    }
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let query = sqlx::query_scalar::<_, Value>(sql_function(&operation))
        .bind(operation)
        .bind(body);
    let data = tokio::time::timeout(REQUEST_TIMEOUT, query.fetch_one(&workload.pool))
        .await
        .map_err(|_| unavailable())?
        .map_err(transaction_error)?;
    Ok(Json(json!({"data": data})))
}
