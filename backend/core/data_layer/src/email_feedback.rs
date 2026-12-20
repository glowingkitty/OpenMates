//! Private compare-and-swap for mail delivery suppression decisions.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use chrono::{DateTime, FixedOffset};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgPool, types::Json as SqlJson};
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, State as Workload, permits::BoundedAcquire, valid_owner_hash};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    id: String,
    expected_version: i32,
    data: Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Suppression {
    id: String,
    recipient_hash: String,
    environment: String,
    status: String,
    reason_code: String,
    last_event_at: String,
    last_event_hash: String,
    suppressed_until: Option<String>,
    recent_failures: Vec<Failure>,
    version: i32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Failure {
    hash: String,
    at: String,
}

type Error = (StatusCode, Json<Value>);

fn error(status: StatusCode, code: &'static str) -> Error {
    (status, Json(json!({"error": {"code": code}})))
}

fn invalid(code: &'static str) -> Error {
    error(StatusCode::BAD_REQUEST, code)
}

/// Expose only suppression updates, with the feedback workload's own credential.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/email-delivery-feedback", post(update))
        .layer(DefaultBodyLimit::max(4096))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(2)),
        })
}

fn timestamp(value: &str) -> Option<DateTime<FixedOffset>> {
    if value.len() > 32
        || !(value.ends_with('Z') || value.ends_with("+00:00"))
        || !value.as_bytes().get(10).is_some_and(|byte| *byte == b'T')
        || value.as_bytes().get(17..19) == Some(b"60")
    {
        return None;
    }
    DateTime::parse_from_rfc3339(value).ok()
}

fn validate(request: &Request) -> Result<Suppression, Error> {
    if request
        .data
        .as_object()
        .is_none_or(|fields| fields.len() != 10)
    {
        return Err(invalid("invalid_fields"));
    }
    let row: Suppression =
        serde_json::from_value(request.data.clone()).map_err(|_| invalid("invalid_fields"))?;
    if request.expected_version < 1 || request.expected_version.checked_add(1) != Some(row.version)
    {
        return Err(invalid("invalid_version"));
    }
    if row.id != request.id
        || !valid_owner_hash(&row.recipient_hash)
        || !matches!(
            row.environment.as_str(),
            "development" | "production" | "staging" | "self-host" | "ci" | "other"
        )
    {
        return Err(invalid("invalid_identity"));
    }
    let event_time = timestamp(&row.last_event_at).ok_or_else(|| invalid("invalid_state"))?;
    if !matches!(row.status.as_str(), "clear" | "temporary" | "permanent")
        || !matches!(
            row.reason_code.as_str(),
            "recipient_disabled"
                | "recipient_invalid"
                | "delivered"
                | "mailbox_full"
                | "temporary_failure"
                | "unknown_failure"
        )
        || !valid_owner_hash(&row.last_event_hash)
    {
        return Err(invalid("invalid_state"));
    }
    if row.status == "temporary" {
        let until = row
            .suppressed_until
            .as_deref()
            .and_then(timestamp)
            .ok_or_else(|| invalid("invalid_cooldown"))?;
        let elapsed_ms = until.timestamp_millis() - event_time.timestamp_millis();
        if !(1..=24 * 60 * 60 * 1000).contains(&elapsed_ms) {
            return Err(invalid("invalid_cooldown"));
        }
    } else if row.suppressed_until.is_some() {
        return Err(invalid("invalid_cooldown"));
    }
    if row.recent_failures.len() > 3
        || row.recent_failures.iter().any(|failure| {
            !valid_owner_hash(&failure.hash)
                || timestamp(&failure.at)
                    .is_none_or(|at| at.timestamp_millis() > event_time.timestamp_millis())
        })
    {
        return Err(invalid("invalid_failures"));
    }
    Ok(row)
}

async fn update(
    State(workload): State<Workload>,
    headers: HeaderMap,
    body: Result<Json<Request>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|_| error(StatusCode::FORBIDDEN, "admin_required"))?;
    let Json(request) = body.map_err(|_| invalid("invalid_request"))?;
    let row = validate(&request)?;
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| error(StatusCode::SERVICE_UNAVAILABLE, "update_failed"))?;
    tokio::time::timeout(REQUEST_TIMEOUT, save(&workload.pool, &request, &row))
        .await
        .map_err(|_| error(StatusCode::SERVICE_UNAVAILABLE, "update_failed"))?
}

async fn save(pool: &PgPool, request: &Request, row: &Suppression) -> Result<Json<Value>, Error> {
    let update_failed = |_| error(StatusCode::INTERNAL_SERVER_ERROR, "update_failed");
    let valid_id = sqlx::query_scalar::<_, bool>(
        "SELECT public.openmates_email_suppression_id($1, $2)::text = $3",
    )
    .bind(&row.environment)
    .bind(&row.recipient_hash)
    .bind(&row.id)
    .fetch_one(pool)
    .await
    .map_err(update_failed)?;
    if !valid_id {
        return Err(invalid("invalid_identity"));
    }
    let saved = sqlx::query_scalar::<_, Value>(
        r#"UPDATE public.email_delivery_suppressions
         SET status = $5, reason_code = $6, last_event_at = $7::text::timestamp,
             last_event_hash = $8, suppressed_until = $9::text::timestamp,
             recent_failures = $10::json, version = $11
         WHERE id = $1::text::uuid AND environment = $2 AND recipient_hash = $3
           AND version = $4 AND last_event_at <= $7::text::timestamp
           AND ($5 = 'permanent' OR status <> 'permanent')
         RETURNING jsonb_build_object(
            'id', id, 'recipient_hash', recipient_hash, 'environment', environment,
            'status', status, 'reason_code', reason_code, 'last_event_hash', last_event_hash,
            'last_event_at', to_char(last_event_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'suppressed_until', to_char(suppressed_until, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'recent_failures', recent_failures, 'version', version)"#,
    )
    .bind(&row.id)
    .bind(&row.environment)
    .bind(&row.recipient_hash)
    .bind(request.expected_version)
    .bind(&row.status)
    .bind(&row.reason_code)
    .bind(&row.last_event_at)
    .bind(&row.last_event_hash)
    .bind(&row.suppressed_until)
    .bind(SqlJson(&request.data["recent_failures"]))
    .bind(row.version)
    .fetch_optional(pool)
    .await
    .map_err(update_failed)?
    .ok_or_else(|| error(StatusCode::CONFLICT, "version_conflict"))?;
    Ok(Json(json!({"data": saved})))
}
