//! Queued-message edit staging (revise, commit, abort) and the consumed-steer pause.
//! Mirrors the `chat-recovery-transaction` extension: ciphertext stays opaque,
//! revision, owner and recovery-binding checks run in one SQL transaction.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use sqlx::PgPool;
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{
    REQUEST_TIMEOUT, State as Workload, chat_sync_feed::is_uuid, permits::BoundedAcquire,
    valid_owner_hash,
};

type Error = (StatusCode, Json<Value>);

const REVISE: &str = "revise_queued_message_ciphertext";
const COMMIT: &str = "commit_queued_message_revision";
const ABORT: &str = "abort_queued_message_revision";
const PAUSE: &str = "pause_consumed_steers_for_task";
/// Same ceiling as the extension for one client ciphertext string.
const MAX_CONTENT_BYTES: usize = 16 * 1024 * 1024;
const SCOPE: &[&str] = &[
    "protocol_version",
    "chat_id",
    "hashed_user_id",
    "hashed_team_id",
];
/// Codes the SQL function may raise; anything else becomes `transaction_failed`.
const SQL_CODES: &[&str] = &[
    "chat_not_found",
    "invalid_request",
    "queued_abort_fence_invalid",
    "queued_abort_fence_limit",
    "queued_revision_conflict",
    "queued_recovery_commitment_conflict",
    "queued_steer_pause_conflict",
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
        _ => return unavailable(),
    };
    match SQL_CODES.iter().find(|code| **code == cause.message()) {
        Some(code) => error(status, code),
        None => unavailable(),
    }
}

fn string<'a>(body: &'a Value, field: &str, limit: usize, code: &str) -> Result<&'a str, Error> {
    body[field]
        .as_str()
        .filter(|value| (1..=limit).contains(&value.len()))
        .ok_or_else(|| invalid(code))
}

fn uuid(body: &Value, field: &str, code: &str) -> Result<(), Error> {
    let value = string(body, field, 36, code)?;
    if !is_uuid(value)
        || value.bytes().any(|byte| byte.is_ascii_uppercase())
        || !matches!(value.as_bytes()[14], b'1'..=b'8')
        || !matches!(value.as_bytes()[19], b'8' | b'9' | b'a' | b'b')
    {
        return Err(invalid(code));
    }
    Ok(())
}

fn hash(body: &Value, field: &str, code: &str) -> Result<(), Error> {
    if !valid_owner_hash(string(body, field, 64, code)?) {
        return Err(invalid(code));
    }
    Ok(())
}

fn optional_hash(body: &Value, field: &str, code: &str) -> Result<(), Error> {
    if body[field].is_null() {
        return Ok(());
    }
    hash(body, field, code)
}

/// Base64 client ciphertext: canonical encoding of at least 29 bytes.
fn ciphertext(body: &Value, field: &str, code: &str) -> Result<(), Error> {
    let value = string(body, field, MAX_CONTENT_BYTES, code)?;
    match STANDARD.decode(value) {
        Ok(bytes) if bytes.len() >= 29 => Ok(()),
        _ => Err(invalid(code)),
    }
}

fn integer(body: &Value, field: &str, code: &str) -> Result<i64, Error> {
    body[field]
        .as_f64()
        .filter(|value| (0.0..=f64::from(i32::MAX)).contains(value) && value.fract() == 0.0)
        .map(|value| value as i64)
        .ok_or_else(|| invalid(code))
}

fn stage_token(body: &Value) -> Result<(), Error> {
    let token = string(body, "stage_token", 64, "invalid_stage_token")?;
    if token.len() != 32 || !valid_owner_hash(&format!("{token}{token}")) {
        return Err(invalid("invalid_stage_token"));
    }
    Ok(())
}

fn recovery_binding(body: &Value) -> Result<bool, Error> {
    let preflight = !body["recovery_preflight_id"].is_null();
    let task = !body["recovery_task_id"].is_null();
    if preflight {
        uuid(
            body,
            "recovery_preflight_id",
            "invalid_recovery_preflight_id",
        )?;
    }
    if task {
        uuid(body, "recovery_task_id", "invalid_recovery_task_id")?;
    }
    if preflight != task {
        return Err(invalid("invalid_recovery_binding"));
    }
    Ok(preflight)
}

fn validate_revise(body: &Value) -> Result<(), Error> {
    let mode_only = body["encrypted_content"].is_null() && body.get("encrypted_content").is_some();
    if !mode_only {
        ciphertext(body, "encrypted_content", "invalid_encrypted_message")?;
    }
    if !body["encrypted_pii_mappings"].is_null() {
        ciphertext(
            body,
            "encrypted_pii_mappings",
            "invalid_encrypted_pii_mappings",
        )?;
    }
    let expected = integer(body, "expected_revision", "invalid_queue_revision")?;
    if !(1..i64::from(i32::MAX)).contains(&expected) {
        return Err(invalid("invalid_queue_revision"));
    }
    string(body, "queue_mode", 32, "invalid_queue_mode")?;
    if !matches!(body["queue_mode"].as_str(), Some("steer" | "follow_up")) {
        return Err(invalid("invalid_queue_mode"));
    }
    stage_token(body)?;
    if mode_only && !body["encrypted_pii_mappings"].is_null() {
        return Err(invalid("invalid_request"));
    }
    let bound = recovery_binding(body)?;
    for field in ["expected_inference_commitment", "next_inference_commitment"] {
        if !body[field].is_null() {
            hash(body, field, "invalid_inference_commitment")?;
        }
    }
    let old = !body["expected_inference_commitment"].is_null();
    let next = !body["next_inference_commitment"].is_null();
    if bound != (old && next) || (!bound && (old || next)) {
        return Err(invalid("invalid_recovery_commitment"));
    }
    Ok(())
}

fn validate(operation: &str, body: &Value) -> Result<(), Error> {
    let options: &[&str] = match operation {
        REVISE => &[
            "message_id",
            "encrypted_content",
            "encrypted_pii_mappings",
            "expected_revision",
            "queue_mode",
            "stage_token",
            "recovery_preflight_id",
            "recovery_task_id",
            "expected_inference_commitment",
            "next_inference_commitment",
        ],
        COMMIT | ABORT => &["message_id", "expected_revision", "stage_token"],
        PAUSE => &["task_id"],
        _ => return Err(invalid("unsupported_operation")),
    };
    let fields = body.as_object().ok_or_else(|| invalid("invalid_request"))?;
    if fields
        .keys()
        .any(|key| !SCOPE.contains(&key.as_str()) && !options.contains(&key.as_str()))
    {
        return Err(invalid("invalid_request"));
    }
    if body["protocol_version"].as_f64() != Some(1.0) {
        return Err(error(
            StatusCode::UPGRADE_REQUIRED,
            "client_update_required",
        ));
    }
    uuid(body, "chat_id", "invalid_chat_id")?;
    if operation != PAUSE {
        string(body, "message_id", 255, "invalid_message_id")?;
    }
    hash(body, "hashed_user_id", "invalid_owner_hash")?;
    optional_hash(body, "hashed_team_id", "invalid_team_hash")?;
    match operation {
        REVISE => validate_revise(body),
        PAUSE => string(body, "task_id", 255, "invalid_task_id").map(|_| ()),
        _ => {
            if integer(body, "expected_revision", "invalid_queue_revision")? < 1 {
                return Err(invalid("invalid_queue_revision"));
            }
            stage_token(body)
        }
    }
}

/// Expose only queued-edit staging to the queue revision workload.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    // Only the revise route carries ciphertext, so only it gets the large body limit.
    Router::new()
        .route(
            "/internal/v1/chat-queue-revision/revise_queued_message_ciphertext",
            post(write_revision).layer(DefaultBodyLimit::max(2 * MAX_CONTENT_BYTES + 4096)),
        )
        .route(
            "/internal/v1/chat-queue-revision/{operation}",
            post(write_operation).layer(DefaultBodyLimit::max(2048)),
        )
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

/// The ciphertext route is a literal path (it needs its own body limit), so it has no
/// `{operation}` segment to extract and names its operation here.
async fn write_revision(
    State(workload): State<Workload>,
    headers: HeaderMap,
    request: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    write(
        workload,
        "revise_queued_message_ciphertext".to_owned(),
        headers,
        request,
    )
    .await
}

async fn write_operation(
    State(workload): State<Workload>,
    // Routes with their own body limit are literal paths without an `{operation}` segment,
    // so the operation is the last path segment rather than a `Path` parameter.
    uri: axum::http::Uri,
    headers: HeaderMap,
    request: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    let operation = crate::operation_from_path(uri.path());
    write(workload, operation, headers, request).await
}

async fn write(
    workload: Workload,
    operation: String,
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
    let query =
        sqlx::query_scalar::<_, Value>("SELECT public.openmates_write_chat_queue_revision($1,$2)")
            .bind(operation)
            .bind(body);
    let data = tokio::time::timeout(REQUEST_TIMEOUT, query.fetch_one(&workload.pool))
        .await
        .map_err(|_| unavailable())?
        .map_err(transaction_error)?;
    Ok(Json(json!({"data": data})))
}
