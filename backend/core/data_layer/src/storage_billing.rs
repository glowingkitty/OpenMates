//! Personal and Team storage billing operations (freeze, debt, charge, warnings, receipts, unit selection, expiry, close).
//!
//! Port of the storage billing operations of the sub-chat orchestration Directus
//! extension. All validation, locking and billing rules live in the SECURITY
//! DEFINER SQL functions of migrations 0070 (personal), 0071 (Team) and 0088 (warning
//! unit selection and storage expiry, both owner kinds); this module only authenticates the
//! caller, picks the function from a fixed allowlist and maps `OMxxx` errors.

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

use crate::{REQUEST_TIMEOUT, State as Workload, permits::BoundedAcquire};

type Error = (StatusCode, Json<Value>);

/// Extension operation name to SQL function, the only functions this workload may call.
const OPERATIONS: &[(&str, &str)] = &[
    (
        "freeze_storage_period",
        "SELECT public.openmates_freeze_storage_period($1)",
    ),
    (
        "list_storage_debt",
        "SELECT public.openmates_list_storage_debt($1)",
    ),
    (
        "mark_storage_period_paid",
        "SELECT public.openmates_mark_storage_period_paid($1)",
    ),
    (
        "claim_storage_warning",
        "SELECT public.openmates_claim_storage_warning($1)",
    ),
    (
        "acknowledge_storage_warning",
        "SELECT public.openmates_acknowledge_storage_warning($1)",
    ),
    (
        "record_storage_delivery_receipt",
        "SELECT public.openmates_record_storage_delivery_receipt($1)",
    ),
    (
        "inspect_storage_expiry",
        "SELECT public.openmates_inspect_storage_expiry($1)",
    ),
    (
        "close_storage_billing_for_deleted_account",
        "SELECT public.openmates_close_storage_billing_for_deleted_account($1)",
    ),
    (
        "mark_storage_warning_manual_review",
        "SELECT public.openmates_mark_storage_warning_manual_review($1)",
    ),
    (
        "freeze_team_storage_period",
        "SELECT public.openmates_freeze_team_storage_period($1)",
    ),
    (
        "list_team_storage_debt",
        "SELECT public.openmates_list_team_storage_debt($1)",
    ),
    (
        "commit_team_storage_charge",
        "SELECT public.openmates_commit_team_storage_charge($1)",
    ),
    (
        "claim_team_storage_warning",
        "SELECT public.openmates_claim_team_storage_warning($1)",
    ),
    (
        "list_team_storage_recipients",
        "SELECT public.openmates_list_team_storage_recipients($1)",
    ),
    (
        "list_team_storage_warning_units",
        "SELECT public.openmates_list_team_storage_warning_units($1)",
    ),
    (
        "acknowledge_team_storage_warning",
        "SELECT public.openmates_acknowledge_team_storage_warning($1)",
    ),
    (
        "record_team_storage_delivery_receipt",
        "SELECT public.openmates_record_team_storage_delivery_receipt($1)",
    ),
    (
        "mark_team_storage_warning_manual_review",
        "SELECT public.openmates_mark_team_storage_warning_manual_review($1)",
    ),
    (
        "set_team_storage_notice_hold",
        "SELECT public.openmates_set_team_storage_notice_hold($1)",
    ),
    (
        "inspect_team_storage_expiry",
        "SELECT public.openmates_inspect_team_storage_expiry($1)",
    ),
    (
        "freeze_storage_warning_units",
        "SELECT public.openmates_freeze_storage_warning_units($1)",
    ),
    (
        "list_storage_warning_units",
        "SELECT public.openmates_list_storage_warning_units($1)",
    ),
    (
        "apply_storage_expiry",
        "SELECT public.openmates_apply_storage_expiry($1)",
    ),
    (
        "freeze_team_storage_warning_units",
        "SELECT public.openmates_freeze_team_storage_warning_units($1)",
    ),
    (
        "apply_team_storage_expiry",
        "SELECT public.openmates_apply_team_storage_expiry($1)",
    ),
];

fn error(status: StatusCode, code: &str) -> Error {
    (status, Json(json!({"error": {"code": code}})))
}

fn unavailable() -> Error {
    error(StatusCode::INTERNAL_SERVER_ERROR, "transaction_failed")
}

/// Map an `OMxxx` SQLSTATE (message = extension error code) to its HTTP status.
fn transaction_error(failure: sqlx::Error) -> Error {
    let Some(cause) = failure.as_database_error() else {
        return unavailable();
    };
    let status = match cause.code().as_deref() {
        Some("OM400") => StatusCode::BAD_REQUEST,
        Some("OM403") => StatusCode::FORBIDDEN,
        Some("OM402") => StatusCode::PAYMENT_REQUIRED,
        Some("OM404") => StatusCode::NOT_FOUND,
        Some("OM409") => StatusCode::CONFLICT,
        Some("OM426") => StatusCode::UPGRADE_REQUIRED,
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

/// Register the personal storage billing workload behind its own credential.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/storage-billing", post(execute))
        .layer(DefaultBodyLimit::max(1024 * 1024))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

async fn execute(
    State(workload): State<Workload>,
    headers: HeaderMap,
    request: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let Json(request) = request.map_err(|failure| error(failure.status(), "invalid_request"))?;
    let statement = request
        .get("operation")
        .and_then(Value::as_str)
        .and_then(|name| OPERATIONS.iter().find(|(known, _)| *known == name))
        .map(|(_, sql)| *sql)
        .ok_or_else(|| error(StatusCode::BAD_REQUEST, "invalid_operation"))?;
    let data = request.get("data").cloned().unwrap_or(Value::Null);
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let result = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_scalar::<_, Value>(statement)
            .bind(data)
            .fetch_one(&workload.pool),
    )
    .await
    .map_err(|_| unavailable())?
    .map_err(transaction_error)?;
    Ok(Json(json!({"data": result})))
}
