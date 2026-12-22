//! Inference task lifecycle of the chat recovery transaction: claim, skill
//! pause and resume, failure marking and Team message commit verification.
//! Ciphertext never reaches this process; the database compares digests and
//! enforces owner, Team and deletion checks (specifications/features/chats).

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

use crate::{
    REQUEST_TIMEOUT, State as Workload, chat_sync_feed::is_uuid, permits::BoundedAcquire,
    valid_owner_hash,
};

type Error = (StatusCode, Json<Value>);
const CLAIM: &str = "claim_inference";
const PAUSE: &str = "pause_inference_for_skill";
const RESUME: &str = "resume_inference_for_skill";
const FAILED: &str = "mark_inference_failed";
const VERIFY: &str = "verify_committed_team_message";

fn error(status: StatusCode, code: &str) -> Error {
    (status, Json(json!({"error": {"code": code}})))
}

fn invalid(code: &str) -> Error {
    error(StatusCode::BAD_REQUEST, code)
}

fn unavailable() -> Error {
    error(StatusCode::INTERNAL_SERVER_ERROR, "transaction_failed")
}

/// Map the refusal codes raised by the lifecycle functions to HTTP statuses.
fn transaction_error(failure: sqlx::Error) -> Error {
    let Some(cause) = failure.as_database_error() else {
        return unavailable();
    };
    let status = match cause.code().as_deref() {
        Some("OM400") => StatusCode::BAD_REQUEST,
        Some("OM404") => StatusCode::NOT_FOUND,
        Some("OM409") => StatusCode::CONFLICT,
        // cutover_state_corrupt: the extension answers a malformed protocol singleton with 500.
        Some("OM500") => StatusCode::INTERNAL_SERVER_ERROR,
        Some("OM503") => StatusCode::SERVICE_UNAVAILABLE,
        _ => return unavailable(),
    };
    let code = cause.message();
    if code.len() > 64
        || !code
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte == b'_')
    {
        return unavailable();
    }
    error(status, code)
}

fn allowed(operation: &str) -> Option<&'static [&'static str]> {
    Some(match operation {
        CLAIM => &[
            "inference_task_id",
            "expected_preflight_id",
            "expected_chat_id",
            "expected_owner_hash",
            "expected_turn_id",
            "expected_outbox_id",
        ],
        PAUSE => &[
            "inference_task_id",
            "delivery_task_id",
            "step_id",
            "deadline_seconds",
        ],
        RESUME => &["inference_task_id", "delivery_task_id", "step_id"],
        FAILED => &[
            "inference_task_id",
            "failure_category",
            "delivery_task_id",
            "step_id",
            "turn_id",
        ],
        VERIFY => &[
            "preflight_id",
            "hashed_user_id",
            "hashed_team_id",
            "chat_id",
            "user_message_id",
            "encrypted_content_digest",
        ],
        _ => return None,
    })
}

fn text<'a>(
    fields: &'a Map<String, Value>,
    field: &str,
    limit: usize,
    code: &str,
) -> Result<&'a str, Error> {
    fields
        .get(field)
        .and_then(Value::as_str)
        .filter(|value| (1..=limit).contains(&value.len()))
        .ok_or_else(|| invalid(code))
}

fn uuid(fields: &Map<String, Value>, field: &str, code: &str) -> Result<(), Error> {
    let value = text(fields, field, 36, code)?;
    if !is_uuid(value)
        || value.bytes().any(|byte| byte.is_ascii_uppercase())
        || !matches!(value.as_bytes()[14], b'1'..=b'8')
        || !matches!(value.as_bytes()[19], b'8' | b'9' | b'a' | b'b')
    {
        return Err(invalid(code));
    }
    Ok(())
}

fn hex_digest(fields: &Map<String, Value>, field: &str, code: &str) -> Result<(), Error> {
    if !valid_owner_hash(text(fields, field, 64, code)?) {
        return Err(invalid(code));
    }
    Ok(())
}

/// An optional field that the extension treats as absent when falsy.
fn present(fields: &Map<String, Value>, field: &str) -> bool {
    match fields.get(field) {
        None | Some(Value::Null | Value::Bool(false)) => false,
        Some(Value::String(value)) => !value.is_empty(),
        Some(_) => true,
    }
}

fn validate(operation: &str, body: &Value) -> Result<(), Error> {
    let fields = body.as_object().ok_or_else(|| invalid("invalid_request"))?;
    let options = allowed(operation).ok_or_else(|| invalid("unsupported_operation"))?;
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
    if operation != VERIFY {
        uuid(fields, "inference_task_id", "invalid_task_id")?;
    }
    match operation {
        CLAIM if fields.keys().any(|key| key.starts_with("expected_")) => {
            uuid(fields, "expected_preflight_id", "invalid_preflight_id")?;
            uuid(fields, "expected_chat_id", "invalid_chat_id")?;
            hex_digest(fields, "expected_owner_hash", "invalid_owner_hash")?;
            uuid(fields, "expected_turn_id", "invalid_turn_id")?;
            uuid(fields, "expected_outbox_id", "invalid_outbox_id")?;
        }
        PAUSE | RESUME => {
            uuid(fields, "delivery_task_id", "invalid_delivery_task_id")?;
            text(fields, "step_id", 128, "invalid_step_id")?;
            if operation == PAUSE {
                let seconds = fields.get("deadline_seconds").and_then(Value::as_f64);
                if !seconds
                    .is_some_and(|value| value.fract() == 0.0 && (1.0..=5400.0).contains(&value))
                {
                    return Err(invalid("invalid_deadline_seconds"));
                }
            }
        }
        FAILED => {
            let category = text(fields, "failure_category", 64, "invalid_failure_category")?;
            let mut chars = category.bytes();
            let edge = |byte: u8| byte.is_ascii_lowercase() || byte.is_ascii_digit();
            if !chars.next().is_some_and(edge)
                || !chars.all(|byte| edge(byte) || matches!(byte, b'_' | b':' | b'-'))
            {
                return Err(invalid("invalid_failure_category"));
            }
            let mut authorities = 0;
            for (field, code) in [
                ("delivery_task_id", "invalid_delivery_task_id"),
                ("step_id", "invalid_step_id"),
                ("turn_id", "invalid_turn_id"),
            ] {
                if present(fields, field) {
                    match field {
                        "step_id" => drop(text(fields, field, 128, code)?),
                        _ => uuid(fields, field, code)?,
                    }
                    authorities += 1;
                }
            }
            if authorities > 1 {
                return Err(invalid("conflicting_failure_authority"));
            }
        }
        VERIFY => {
            uuid(fields, "preflight_id", "invalid_preflight_id")?;
            hex_digest(fields, "hashed_user_id", "invalid_owner")?;
            hex_digest(fields, "hashed_team_id", "invalid_team")?;
            uuid(fields, "chat_id", "invalid_chat_id")?;
            text(fields, "user_message_id", 255, "invalid_message_id")?;
            hex_digest(fields, "encrypted_content_digest", "invalid_content_digest")?;
        }
        _ => {}
    }
    Ok(())
}

/// Expose only the inference lifecycle transitions to their workload.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route(
            "/internal/v1/chat-inference-lifecycle/{operation}",
            post(lifecycle),
        )
        .layer(DefaultBodyLimit::max(4096))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(8)),
        })
}

async fn lifecycle(
    State(workload): State<Workload>,
    Path(operation): Path<String>,
    headers: HeaderMap,
    request: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let Json(mut body) = request.map_err(|_| invalid("invalid_request"))?;
    validate(&operation, &body)?;
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let query = if operation == VERIFY {
        let field = |name: &str| body[name].as_str().unwrap_or_default().to_owned();
        sqlx::query_scalar::<_, Value>(
            "SELECT public.openmates_verify_committed_team_message($1::text::uuid, $2, $3, $4::text::uuid, $5, $6)",
        )
        .bind(field("preflight_id"))
        .bind(field("hashed_user_id"))
        .bind(field("hashed_team_id"))
        .bind(field("chat_id"))
        .bind(field("user_message_id"))
        .bind(field("encrypted_content_digest"))
    } else {
        if let Some(fields) = body.as_object_mut() {
            fields.remove("protocol_version");
        }
        sqlx::query_scalar::<_, Value>("SELECT public.openmates_chat_inference_lifecycle($1, $2)")
            .bind(operation)
            .bind(body)
    };
    let data = tokio::time::timeout(REQUEST_TIMEOUT, query.fetch_one(&workload.pool))
        .await
        .map_err(|_| unavailable())?
        .map_err(transaction_error)?;
    Ok(Json(json!({"data": data})))
}
