//! Commit an encrypted Personal debit, usage row and reservation receipt together.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde_json::{Map, Value, json};
use sqlx::PgPool;
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, State as Workload, chat_sync_feed::is_uuid, permits::BoundedAcquire};

type Error = (StatusCode, Json<Value>);
const FIELDS: &[&str] = &[
    "protocol_version",
    "charge_id",
    "user_id",
    "hashed_user_id",
    "app_id",
    "skill_id",
    "requested_credits",
    "charged_credits",
    "expected_encrypted_balance",
    "new_encrypted_balance",
    "usage_entry",
    "current_credits",
    "reservation_required",
];
const USAGE_FIELDS: &[&str] = &[
    "id",
    "user_id_hash",
    "app_id",
    "skill_id",
    "type",
    "source",
    "created_at",
    "updated_at",
    "encrypted_credits_costs_total",
    "chat_id",
    "root_chat_id",
    "actual_chat_id",
    "root_turn_id",
    "orchestration_id",
    "depth",
    "charge_id",
    "operation_id",
    "message_id",
    "api_key_hash",
    "device_hash",
    "encrypted_model_used",
    "encrypted_llm_usage_breakdown",
    "encrypted_input_tokens",
    "encrypted_output_tokens",
    "encrypted_user_input_tokens",
    "encrypted_system_prompt_tokens",
    "encrypted_credits_costs_system_prompt",
    "encrypted_credits_costs_history",
    "encrypted_credits_costs_response",
    "encrypted_server_provider",
    "encrypted_server_region",
    "encrypted_code_run_filenames",
    "encrypted_code_run_duration_seconds",
    "tool_inference_iterations",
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

fn string<'a>(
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

fn uuid(body: &Map<String, Value>, key: &str, code: &str) -> Result<(), Error> {
    let value = string(body, key, 36, code)?;
    if !is_uuid(value)
        || value.bytes().any(|byte| byte.is_ascii_uppercase())
        || !matches!(value.as_bytes()[14], b'1'..=b'8')
        || !matches!(value.as_bytes()[19], b'8' | b'9' | b'a' | b'b')
    {
        return Err(invalid(code));
    }
    Ok(())
}

fn integer(value: &Value, low: i32, code: &str) -> Result<(), Error> {
    value
        .as_f64()
        .filter(|value| {
            (f64::from(low)..=f64::from(i32::MAX)).contains(value) && value.fract() == 0.0
        })
        .map(|_| ())
        .ok_or_else(|| invalid(code))
}

fn validate(input: &Value) -> Result<(), Error> {
    let body = input
        .as_object()
        .ok_or_else(|| invalid("invalid_request"))?;
    if body.keys().any(|key| !FIELDS.contains(&key.as_str())) {
        return Err(invalid("invalid_request"));
    }
    if input["protocol_version"].as_f64() != Some(1.0) {
        return Err(error(
            StatusCode::UPGRADE_REQUIRED,
            "client_update_required",
        ));
    }
    string(body, "charge_id", 255, "invalid_charge_id")?;
    uuid(body, "user_id", "invalid_user_id")?;
    string(body, "hashed_user_id", 128, "invalid_owner")?;
    string(body, "app_id", 100, "invalid_app_id")?;
    string(body, "skill_id", 100, "invalid_skill_id")?;
    integer(&input["requested_credits"], 0, "invalid_requested_credits")?;
    integer(&input["charged_credits"], 0, "invalid_charged_credits")?;
    if !matches!(input["reservation_required"], Value::Null | Value::Bool(_)) {
        return Err(invalid("invalid_reservation_required"));
    }
    if !input["current_credits"].is_null() {
        integer(&input["current_credits"], -500, "invalid_current_credits")?;
    }
    string(
        body,
        "expected_encrypted_balance",
        16384,
        "invalid_expected_balance",
    )?;
    string(body, "new_encrypted_balance", 16384, "invalid_new_balance")?;
    let entry = &input["usage_entry"];
    let usage = entry
        .as_object()
        .ok_or_else(|| invalid("invalid_request"))?;
    if usage
        .keys()
        .any(|key| !USAGE_FIELDS.contains(&key.as_str()))
    {
        return Err(invalid("invalid_usage_entry"));
    }
    uuid(usage, "id", "invalid_usage_id")?;
    for (usage_key, request_key) in [
        ("charge_id", "charge_id"),
        ("user_id_hash", "hashed_user_id"),
        ("app_id", "app_id"),
        ("skill_id", "skill_id"),
    ] {
        if entry[usage_key] != input[request_key] {
            return Err(error(StatusCode::CONFLICT, "usage_identity_mismatch"));
        }
    }
    string(
        usage,
        "encrypted_credits_costs_total",
        16384,
        "invalid_usage_credits",
    )?;
    integer(&entry["created_at"], 0, "invalid_usage_timestamp")?;
    integer(&entry["updated_at"], 0, "invalid_usage_timestamp")?;
    Ok(())
}

fn transaction_error(failure: sqlx::Error) -> Error {
    let Some(cause) = failure.as_database_error() else {
        return unavailable();
    };
    let status = match cause.code().as_deref() {
        Some("OM400") => StatusCode::BAD_REQUEST,
        Some("OM402") => StatusCode::PAYMENT_REQUIRED,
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

/// Register Personal charge commit behind its own service credential.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/personal-charge", post(commit))
        .layer(DefaultBodyLimit::max(1024 * 1024))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

async fn commit(
    State(workload): State<Workload>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let Json(body) = body.map_err(|failure| error(failure.status(), "invalid_request"))?;
    validate(&body)?;
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let result = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_scalar::<_, Value>(
            "SELECT public.openmates_commit_personal_charge($1::text::json)",
        )
        .bind(body.to_string())
        .fetch_one(&workload.pool),
    )
    .await
    .map_err(|_| unavailable())?
    .map_err(transaction_error)?;
    Ok(Json(json!({"data": result})))
}
