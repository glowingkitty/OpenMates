//! Owner-bound lookup of a committed personal credit charge.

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

const FIELDS: &[&str] = &[
    "protocol_version",
    "charge_id",
    "hashed_user_id",
    "app_id",
    "skill_id",
    "requested_credits",
];
type Error = (StatusCode, Json<Value>);

fn error(status: StatusCode, code: &'static str) -> Error {
    (status, Json(json!({ "error": { "code": code } })))
}

fn unavailable() -> Error {
    error(StatusCode::INTERNAL_SERVER_ERROR, "transaction_failed")
}

/// Expose a charge's recorded receipt through a read-only private credential.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/personal-charge-receipt", post(read))
        .layer(DefaultBodyLimit::max(2048))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

async fn read(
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
    let string = |key, max, code| {
        body.get(key)
            .and_then(Value::as_str)
            .filter(|value| (1..=max).contains(&value.len()))
            .ok_or_else(|| error(StatusCode::BAD_REQUEST, code))
    };
    let charge = string("charge_id", 255, "invalid_charge_id")?;
    let owner = string("hashed_user_id", 128, "invalid_owner")?;
    let app = string("app_id", 100, "invalid_app_id")?;
    let skill = string("skill_id", 100, "invalid_skill_id")?;
    let credits = body
        .get("requested_credits")
        .and_then(Value::as_f64)
        .filter(|number| (0.0..=f64::from(i32::MAX)).contains(number) && number.fract() == 0.0)
        .map(|number| number as i32)
        .ok_or_else(|| error(StatusCode::BAD_REQUEST, "invalid_requested_credits"))?;
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let result = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_as::<_, (bool, Option<Value>)>(
            "SELECT binding_matches, receipt FROM public.openmates_read_personal_charge($1, $2, $3, $4, $5)",
        ).bind(charge).bind(owner).bind(app).bind(skill).bind(credits).fetch_optional(&workload.pool),
    ).await.map_err(|_| unavailable())?.map_err(|_| unavailable())?;
    let data = match result {
        Some((true, Some(receipt))) => receipt,
        Some((false, _)) => return Err(error(StatusCode::CONFLICT, "charge_identity_mismatch")),
        Some((true, None)) => return Err(unavailable()),
        None => json!({ "found": false, "charge_id": charge }),
    };
    Ok(Json(json!({ "data": data })))
}
