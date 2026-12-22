//! Sealed generated chat metadata jobs (create, list, admitted, claim, persist).
//! Mirrors the `chat-recovery-transaction` metadata operations: sealed payloads
//! and encrypted metadata stay opaque, the owner, key and version rules run in
//! one SQL transaction.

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
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, SecondsFormat};
use serde_json::{Value, json};
use sqlx::PgPool;
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, State as Workload, permits::BoundedAcquire};

type Error = (StatusCode, Json<Value>);

const FIELDS: [&str; 4] = [
    "encrypted_title",
    "encrypted_chat_summary",
    "encrypted_category",
    "encrypted_icon",
];
const JOB_TTL_MS: i64 = 7 * 24 * 60 * 60 * 1000;
const MAX_CONTENT_BYTES: usize = 16 * 1024 * 1024;
const MAX_METADATA_BYTES: usize = 90 * 1024;
const XWING_CIPHERTEXT_BYTES: usize = 1120;
const SQL_CODES: &[&str] = &[
    "chat_not_found",
    "invalid_request",
    "invalid_metadata_fields",
    "invalid_metadata_generation",
    "metadata_inference_mismatch",
    "metadata_job_expired",
    "metadata_job_mismatch",
    "metadata_job_not_found",
    "metadata_key_mismatch",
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
    let bytes = value.as_bytes();
    let shaped = bytes.len() == 36
        && bytes.iter().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => *byte == b'-',
            _ => matches!(byte, b'0'..=b'9' | b'a'..=b'f'),
        })
        && matches!(bytes[14], b'1'..=b'8')
        && matches!(bytes[19], b'8' | b'9' | b'a' | b'b');
    if shaped { Ok(()) } else { Err(invalid(code)) }
}

fn integer(body: &Value, field: &str, code: &str) -> Result<i64, Error> {
    body[field]
        .as_f64()
        .filter(|value| (0.0..=f64::from(i32::MAX)).contains(value) && value.fract() == 0.0)
        .map(|value| value as i64)
        .ok_or_else(|| invalid(code))
}

fn exact_keys(body: &Value, allowed: &[&str], required: bool, code: &str) -> Result<(), Error> {
    let fields = body.as_object().ok_or_else(|| invalid(code))?;
    if fields.keys().any(|key| !allowed.contains(&key.as_str()))
        || (required && allowed.iter().any(|key| !fields.contains_key(*key)))
    {
        return Err(invalid(code));
    }
    Ok(())
}

fn base64url(value: &Value, length: usize) -> bool {
    value
        .as_str()
        .filter(|text| !text.is_empty() && text.len() <= length.div_ceil(3) * 4 + 2)
        .and_then(|text| {
            URL_SAFE_NO_PAD
                .decode(text)
                .ok()
                .filter(|bytes| bytes.len() == length && URL_SAFE_NO_PAD.encode(bytes) == text)
        })
        .is_some()
}

/// Count of `"name"` keys (optionally spaced before the colon) in raw JSON text.
fn key_count(text: &str, name: &str) -> usize {
    let needle = format!("\"{name}\"");
    text.match_indices(&needle)
        .filter(|(at, _)| text[at + needle.len()..].trim_start().starts_with(':'))
        .count()
}

/// Sealed envelope v1 (`epk`) or hybrid v3 (`ct`), as the extension validates it.
fn validate_envelope(value: &Value) -> Result<&str, Error> {
    let code = "invalid_sealed_payload";
    let text = value
        .as_str()
        .filter(|text| !text.is_empty() && text.len() <= 24 * 1024 * 1024)
        .ok_or_else(|| invalid(code))?;
    let hybrid = text
        .match_indices("\"ct\"")
        .any(|(at, _)| text[at + 4..].trim_start().starts_with(':'));
    let fields: [&str; 4] = if hybrid {
        ["v", "ct", "nonce", "ciphertext"]
    } else {
        ["v", "epk", "nonce", "ciphertext"]
    };
    if fields.iter().any(|name| key_count(text, name) != 1) {
        return Err(invalid(code));
    }
    let envelope: Value = serde_json::from_str(text).map_err(|_| invalid(code))?;
    exact_keys(&envelope, &fields, true, code)?;
    if envelope["v"].as_f64() != Some(if hybrid { 3.0 } else { 1.0 }) {
        return Err(invalid(code));
    }
    let key_ok = if hybrid {
        base64url(&envelope["ct"], XWING_CIPHERTEXT_BYTES)
    } else {
        base64url(&envelope["epk"], 32)
    };
    let ciphertext = envelope["ciphertext"]
        .as_str()
        .ok_or_else(|| invalid(code))?;
    let sealed_ok = URL_SAFE_NO_PAD.decode(ciphertext).is_ok_and(|bytes| {
        (16..=MAX_CONTENT_BYTES + 16).contains(&bytes.len())
            && URL_SAFE_NO_PAD.encode(&bytes) == ciphertext
    });
    if !key_ok || !base64url(&envelope["nonce"], 12) || !sealed_ok {
        return Err(invalid(code));
    }
    Ok(text)
}

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis() as i64)
}

/// Validate a create request in the extension's order; returns the sorted fields.
fn validate_create(body: &Value) -> Result<Value, Error> {
    string(body, "hashed_user_id", 64, "invalid_owner")?;
    for (field, code) in [
        ("chat_id", "invalid_chat_id"),
        ("task_id", "invalid_task_id"),
        ("inference_task_id", "invalid_task_id"),
        ("preflight_id", "invalid_preflight_id"),
    ] {
        uuid(body, field, code)?;
    }
    integer(body, "chat_key_version", "invalid_key_version")?;
    if !matches!(body["stage"].as_str(), Some("initial" | "postprocessing"))
        || integer(body, "chat_key_version", "invalid_key_version")? < 1
    {
        return Err(invalid("invalid_metadata_stage"));
    }
    let listed = body["encrypted_fields"]
        .as_array()
        .filter(|list| !list.is_empty())
        .ok_or_else(|| invalid("invalid_metadata_fields"))?;
    let mut fields = Vec::with_capacity(listed.len());
    for item in listed {
        match item.as_str().filter(|name| FIELDS.contains(name)) {
            Some(name) if !fields.contains(&name) => fields.push(name),
            _ => return Err(invalid("invalid_metadata_fields")),
        }
    }
    fields.sort_unstable();
    integer(body, "source_metadata_v", "invalid_metadata_version")?;
    let generated = body["generated_at"]
        .as_str()
        .and_then(|text| DateTime::parse_from_rfc3339(text).ok().map(|at| (text, at)))
        .filter(|(text, at)| at.to_utc().to_rfc3339_opts(SecondsFormat::Millis, true) == *text)
        .map(|(_, at)| at.timestamp_millis())
        .ok_or_else(|| invalid("invalid_metadata_generation"))?;
    let now = now_millis();
    if generated > now {
        return Err(invalid("invalid_metadata_generation"));
    }
    if generated + JOB_TTL_MS <= now {
        return Err(error(StatusCode::GONE, "metadata_job_expired"));
    }
    uuid(body, "job_id", "invalid_job_id")?;
    let sealed = validate_envelope(&body["sealed_payload"])?;
    if sealed.len() > MAX_METADATA_BYTES {
        return Err(invalid("invalid_sealed_payload"));
    }
    Ok(json!(fields))
}

fn validate_persist(body: &Value) -> Result<(), Error> {
    exact_keys(
        &body["encrypted_metadata"],
        &FIELDS,
        false,
        "invalid_metadata_fields",
    )?;
    let values = body["encrypted_metadata"].as_object().into_iter().flatten();
    for (_, value) in values {
        if !value
            .as_str()
            .is_some_and(|text| (1..=MAX_METADATA_BYTES).contains(&text.len()))
        {
            return Err(invalid("invalid_metadata_ciphertext"));
        }
    }
    integer(body, "chat_key_version", "invalid_key_version")?;
    string(body, "wrapped_chat_key", 4096, "invalid_wrapped_chat_key")?;
    Ok(())
}

/// Returns the request keys for an operation, or `None` when it is unsupported.
fn keys(operation: &str) -> Option<&'static [&'static str]> {
    Some(match operation {
        "create_metadata_job" => &[
            "protocol_version",
            "job_id",
            "hashed_user_id",
            "chat_id",
            "task_id",
            "inference_task_id",
            "preflight_id",
            "chat_key_version",
            "stage",
            "source_metadata_v",
            "generated_at",
            "encrypted_fields",
            "sealed_payload",
        ],
        "list_metadata_jobs" => &["protocol_version", "hashed_user_id"],
        "metadata_job_admitted" => &["protocol_version", "hashed_user_id", "chat_id", "task_id"],
        "claim_metadata_job" => &["protocol_version", "job_id", "hashed_user_id"],
        "persist_metadata_job" => &[
            "protocol_version",
            "job_id",
            "hashed_user_id",
            "chat_key_version",
            "wrapped_chat_key",
            "encrypted_metadata",
        ],
        _ => return None,
    })
}

fn validate(operation: &str, body: &mut Value) -> Result<(), Error> {
    let allowed = keys(operation).ok_or_else(|| invalid("unsupported_operation"))?;
    exact_keys(body, allowed, true, "invalid_metadata_request")?;
    if body["protocol_version"].as_f64() != Some(1.0) {
        return Err(invalid("unsupported_metadata_protocol"));
    }
    match operation {
        "create_metadata_job" => {
            let fields = validate_create(body)?;
            body["encrypted_fields"] = fields;
        }
        "list_metadata_jobs" => {
            string(body, "hashed_user_id", 64, "invalid_owner")?;
        }
        "metadata_job_admitted" => {
            string(body, "hashed_user_id", 64, "invalid_owner")?;
            uuid(body, "chat_id", "invalid_chat_id")?;
            uuid(body, "task_id", "invalid_task_id")?;
        }
        "claim_metadata_job" => {
            uuid(body, "job_id", "invalid_job_id")?;
            string(body, "hashed_user_id", 64, "invalid_owner")?;
        }
        _ => {
            validate_persist(body)?;
            uuid(body, "job_id", "invalid_job_id")?;
            string(body, "hashed_user_id", 64, "invalid_owner")?;
        }
    }
    Ok(())
}

/// Expose only metadata recovery jobs to the metadata recovery workload.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route(
            "/internal/v1/chat-metadata-recovery/{operation}",
            post(write).layer(DefaultBodyLimit::max(MAX_METADATA_BYTES * 3)),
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
    let Json(mut body) = request.map_err(|_| invalid("invalid_request"))?;
    validate(&operation, &mut body)?;
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let query = sqlx::query_scalar::<_, Value>(
        "SELECT public.openmates_write_chat_metadata_recovery($1,$2)",
    )
    .bind(operation)
    .bind(body);
    let data = tokio::time::timeout(REQUEST_TIMEOUT, query.fetch_one(&workload.pool))
        .await
        .map_err(|_| unavailable())?
        .map_err(transaction_error)?;
    Ok(Json(json!({"data": data})))
}
