//! Epoch-zero (legacy) inference protocol and recovery cleanup workload.
//!
//! Serves `POST /internal/v1/chat-recovery-legacy/{operation}` for the chat-recovery
//! extension operations `cleanup_expired`, `acknowledge_failure_alert`,
//! `admit_legacy_inference`, `bind_ordinary_legacy_dispatch`,
//! `claim_legacy_inference_start`, `prepare_legacy_batch`, `claim_legacy_batch`,
//! `mark_legacy_inference_completed`, `acknowledge_legacy_persistence`,
//! `authorize_legacy_completion`, `release_legacy_inference` and
//! `activate_protocol_epoch`. Each operation is one SQL function call (one extension
//! transaction); the SQL reproduces validation order, locks and error codes.
//!
//! Named deviations from the extension: claim row ids for ordinary admissions come from
//! `gen_random_uuid()`, timestamps from `clock_timestamp()`, and stored admissions are
//! compared by JSON value equality instead of JSON text (key order is still preserved on
//! every write).

use std::sync::Arc;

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

use crate::{REQUEST_TIMEOUT, State as Workload, permits::BoundedAcquire};

type Error = (StatusCode, Json<Value>);

/// Codes the SQL functions may raise; anything else becomes `transaction_failed`.
const SQL_CODES: &[&str] = &[
    "account_recovery_fenced",
    "chat_not_found",
    "client_update_required",
    "cutover_state_corrupt",
    "failure_alert_ack_conflict",
    "failure_alert_not_found",
    "failure_alert_state_mismatch",
    "inference_temporarily_paused",
    "invalid_actor_id",
    "invalid_batch_commitment",
    "invalid_broker_task_id",
    "invalid_chat_id",
    "invalid_ciphertext_digest",
    "invalid_dispatch_binding",
    "invalid_failure_category",
    "invalid_legacy_admission",
    "invalid_legacy_batch",
    "invalid_message_id",
    "invalid_owner",
    "invalid_payload_commitment",
    "invalid_preflight_id",
    "invalid_protocol_epoch",
    "invalid_request",
    "invalid_task_id",
    "invalid_task_identity",
    "invalid_team",
    "legacy_admission_closed",
    "legacy_admission_identity_mismatch",
    "legacy_admission_mismatch",
    "legacy_admission_not_running",
    "legacy_batch_epoch_changed",
    "legacy_batch_expired",
    "legacy_batch_invalidated",
    "legacy_batch_member_mismatch",
    "legacy_batch_mismatch",
    "legacy_batch_scope_mismatch",
    "legacy_batch_state_corrupt",
    "legacy_batches_pending",
    "legacy_completion_expired",
    "legacy_completion_not_found",
    "legacy_completion_not_ready",
    "legacy_dispatch_mismatch",
    "legacy_in_flight",
    "legacy_output_producers_pending",
    "legacy_output_receipt_mismatch",
    "legacy_producer_actor_not_found",
    "legacy_task_identity_reserved",
    "legacy_task_invalidated",
    "producer_chat_deleted",
    "producer_team_scope_changed",
    "protocol_epoch_rollback",
    "sends_not_paused",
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
    match SQL_CODES.iter().find(|code| **code == cause.message()) {
        Some(code) => error(status, code),
        None => unavailable(),
    }
}

/// Allowed request fields per operation (the extension's `OPERATION_FIELDS`), excluding
/// `protocol_version`; `None` for an operation this workload does not serve.
fn allowed_fields(operation: &str) -> Option<&'static [&'static str]> {
    Some(match operation {
        "cleanup_expired" => &["failure_alerts_enabled"],
        "acknowledge_failure_alert" => &["preflight_id", "inference_task_id", "failure_category"],
        "admit_legacy_inference" => &[
            "task_identity",
            "actor_user_id",
            "hashed_user_id",
            "chat_id",
            "first_message_id",
            "hashed_team_id",
        ],
        "claim_legacy_inference_start" | "bind_ordinary_legacy_dispatch" => &[
            "task_identity",
            "actor_user_id",
            "hashed_user_id",
            "chat_id",
            "first_message_id",
            "hashed_team_id",
            "broker_task_id",
            "dispatch_binding",
        ],
        "prepare_legacy_batch" | "claim_legacy_batch" => &[
            "actor_user_id",
            "hashed_user_id",
            "chat_id",
            "first_message_id",
            "hashed_team_id",
            "task_identity",
            "celery_task_id",
            "members",
            "batch_commitment",
        ],
        "mark_legacy_inference_completed"
        | "authorize_legacy_completion"
        | "release_legacy_inference" => &["task_identity"],
        "acknowledge_legacy_persistence" => &[
            "task_identity",
            "chat_id",
            "hashed_user_id",
            "assistant_message_id",
            "ciphertext_digest",
        ],
        "activate_protocol_epoch" => &["target_epoch"],
        _ => return None,
    })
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

/// Expose only the legacy protocol and cleanup operations.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route(
            "/internal/v1/chat-recovery-legacy/{operation}",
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
    let query =
        sqlx::query_scalar::<_, Value>("SELECT public.openmates_write_chat_recovery_legacy($1,$2)")
            .bind(operation)
            .bind(body);
    let data = tokio::time::timeout(REQUEST_TIMEOUT, query.fetch_one(&workload.pool))
        .await
        .map_err(|_| unavailable())?
        .map_err(transaction_error)?;
    Ok(Json(json!({"data": data})))
}
