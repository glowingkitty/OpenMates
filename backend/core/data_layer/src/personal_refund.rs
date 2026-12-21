//! Commit an idempotent refund and update the same account balance atomically.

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

use crate::{REQUEST_TIMEOUT, State as Workload, chat_sync_feed::is_uuid, permits::BoundedAcquire};

const FIELDS: &[&str] = &[
    "protocol_version",
    "refund_id",
    "user_id",
    "hashed_user_id",
    "app_id",
    "skill_id",
    "credits_to_refund",
    "expected_encrypted_balance",
    "new_encrypted_balance",
];
type Error = (StatusCode, Json<Value>);

fn error(status: StatusCode, code: &'static str) -> Error {
    (status, Json(json!({ "error": { "code": code } })))
}

fn unavailable() -> Error {
    error(StatusCode::INTERNAL_SERVER_ERROR, "transaction_failed")
}

/// Register the refund transaction with a refund-only service credential.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/personal-refund", post(refund))
        .layer(DefaultBodyLimit::max(256 * 1024))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

async fn refund(
    State(workload): State<Workload>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let invalid = || error(StatusCode::BAD_REQUEST, "invalid_request");
    let Json(body) = body.map_err(|_| invalid())?;
    let body = body.as_object().ok_or_else(invalid)?;
    if body.keys().any(|key| !FIELDS.contains(&key.as_str())) {
        return Err(invalid());
    }
    if body.get("protocol_version").and_then(Value::as_f64) != Some(1.0) {
        return Err(error(
            StatusCode::UPGRADE_REQUIRED,
            "client_update_required",
        ));
    }
    let string = |key, limit, code| {
        body.get(key)
            .and_then(Value::as_str)
            .filter(|value| (1..=limit).contains(&value.len()))
            .ok_or_else(|| error(StatusCode::BAD_REQUEST, code))
    };
    let id = string("refund_id", 255, "invalid_refund_id")?;
    let account = string("user_id", 36, "invalid_user_id")?;
    if !is_uuid(account)
        || account.bytes().any(|byte| byte.is_ascii_uppercase())
        || !matches!(account.as_bytes()[14], b'1'..=b'8')
        || !matches!(account.as_bytes()[19], b'8' | b'9' | b'a' | b'b')
    {
        return Err(error(StatusCode::BAD_REQUEST, "invalid_user_id"));
    }
    let owner = string("hashed_user_id", 128, "invalid_owner")?;
    let app = string("app_id", 100, "invalid_app_id")?;
    let skill = string("skill_id", 100, "invalid_skill_id")?;
    let credits = body
        .get("credits_to_refund")
        .and_then(Value::as_f64)
        .filter(|number| (0.0..=f64::from(i32::MAX)).contains(number) && number.fract() == 0.0)
        .map(|number| number as i32)
        .ok_or_else(|| error(StatusCode::BAD_REQUEST, "invalid_refund_credits"))?;
    let expected = string(
        "expected_encrypted_balance",
        16384,
        "invalid_expected_balance",
    )?;
    let replacement = string("new_encrypted_balance", 16384, "invalid_new_balance")?;
    if credits == 0 {
        return Err(error(StatusCode::BAD_REQUEST, "invalid_refund_credits"));
    }

    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let data = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_scalar::<_, Value>(
            "SELECT public.openmates_commit_personal_refund($1, $2::text::uuid, $3, $4, $5, $6, $7, $8)",
        )
        .bind(id)
        .bind(account)
        .bind(owner)
        .bind(app)
        .bind(skill)
        .bind(credits)
        .bind(expected)
        .bind(replacement)
        .fetch_one(&workload.pool),
    )
    .await
    .map_err(|_| unavailable())?
    .map_err(|_| unavailable())?;
    match data.get("error").and_then(Value::as_str) {
        Some("billing_user_not_found") => {
            Err(error(StatusCode::NOT_FOUND, "billing_user_not_found"))
        }
        Some("refund_identity_mismatch") => {
            Err(error(StatusCode::CONFLICT, "refund_identity_mismatch"))
        }
        Some("stale_credit_balance") => Err(error(StatusCode::CONFLICT, "stale_credit_balance")),
        Some(_) => Err(unavailable()),
        None => Ok(Json(json!({ "data": data }))),
    }
}
