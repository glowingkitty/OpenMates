//! Anonymous shared free-usage accounting on the Rust data layer. This route
//! validates the request like the legacy Directus extension and delegates the
//! budget, reservation and identity transaction to one SQL function so every
//! lock, limit and idempotency check stays in a single database transaction.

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

use crate::{REQUEST_TIMEOUT, State as Workload, permits::BoundedAcquire};

type Error = (StatusCode, Json<Value>);

const MAX_INT: f64 = 2_147_483_647.0;
const MAX_MONTHLY: i64 = 60_000;
const MAX_IDENTITY_DAILY: i64 = 400;
const SQL_ERROR_CODES: &[&str] = &[
    "budget_not_configured",
    "budget_inactive",
    "budget_exhausted",
    "identity_budget_exhausted",
    "request_closed",
    "operation_identity_mismatch",
    "reservation_not_found",
    "operation_checkpoint_mismatch",
    "operation_state_mismatch",
    "checkpoint_exceeds_quote",
    "charge_identity_mismatch",
    "actual_exceeds_quote",
    "actual_exceeds_hold",
    "request_has_reserved_operations",
    "invalid_stored_checkpoint",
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
        _ => return unavailable(),
    };
    match SQL_ERROR_CODES
        .iter()
        .find(|code| **code == cause.message())
    {
        Some(code) => error(status, code),
        None => unavailable(),
    }
}

fn allowed_fields(operation: &str) -> Option<&'static [&'static str]> {
    Some(match operation {
        "health_check" | "get_status" => &["protocol_version"],
        "save_budget" => &[
            "protocol_version",
            "enabled",
            "monthly_budget_credits",
            "daily_hard_cap_percent",
            "weekly_cap_percent",
            "per_identity_daily_cap_credits",
            "updated_by_admin_user_id",
        ],
        "open_request" => &["protocol_version", "request_id", "local_id_hash", "ip_hash"],
        "reserve_operation" => &[
            "protocol_version",
            "parent_request_id",
            "operation_id",
            "charge_id",
            "quoted_credits",
        ],
        "checkpoint_operation" => &["protocol_version", "operation_id", "checkpoint_credits"],
        "get_request_budget" => &["protocol_version", "parent_request_id"],
        "finalize_charge" => &["protocol_version", "charge_id", "actual_credits"],
        "release_operation" => &["protocol_version", "operation_id", "reason"],
        "close_request" => &["protocol_version", "request_id"],
        _ => return None,
    })
}

fn text<'a>(body: &'a Value, field: &str, code: &str, max: usize) -> Result<&'a str, Error> {
    body[field]
        .as_str()
        .filter(|value| !value.is_empty() && value.len() <= max)
        .ok_or_else(|| invalid(code))
}

fn integer(body: &Value, field: &str, code: &str) -> Result<i64, Error> {
    body[field]
        .as_f64()
        .filter(|value| value.fract() == 0.0 && (0.0..=MAX_INT).contains(value))
        .map(|value| value as i64)
        .ok_or_else(|| invalid(code))
}

/// Validate the request like the extension and return the normalized SQL arguments.
fn validate(operation: &str, body: &Value) -> Result<Value, Error> {
    let allowed = allowed_fields(operation).ok_or_else(|| invalid("unsupported_operation"))?;
    let fields = body.as_object().ok_or_else(|| invalid("invalid_request"))?;
    if fields.keys().any(|key| !allowed.contains(&key.as_str())) {
        return Err(invalid("invalid_request"));
    }
    if body["protocol_version"].as_f64() != Some(1.0) {
        return Err(error(
            StatusCode::UPGRADE_REQUIRED,
            "client_update_required",
        ));
    }
    let mut args = Map::new();
    let mut put = |field: &str, value: Value| {
        args.insert(field.to_owned(), value);
    };
    match operation {
        "save_budget" => {
            let enabled = body["enabled"]
                .as_bool()
                .ok_or_else(|| invalid("invalid_enabled"))?;
            let monthly = integer(body, "monthly_budget_credits", "invalid_monthly_budget")?;
            let daily = integer(body, "daily_hard_cap_percent", "invalid_daily_percent")?;
            let weekly = integer(body, "weekly_cap_percent", "invalid_weekly_percent")?;
            let identity = integer(
                body,
                "per_identity_daily_cap_credits",
                "invalid_identity_cap",
            )?;
            if monthly > MAX_MONTHLY
                || daily > 100
                || weekly > 100
                || identity > MAX_IDENTITY_DAILY
                || (enabled && identity < 1)
            {
                return Err(invalid("budget_limit_invalid"));
            }
            let admin = if body["updated_by_admin_user_id"].is_null() {
                Value::Null
            } else {
                json!(text(
                    body,
                    "updated_by_admin_user_id",
                    "invalid_admin_id",
                    128
                )?)
            };
            put("enabled", json!(enabled));
            put("monthly_budget_credits", json!(monthly));
            put("daily_hard_cap_percent", json!(daily));
            put("weekly_cap_percent", json!(weekly));
            put("per_identity_daily_cap_credits", json!(identity));
            put("updated_by_admin_user_id", admin);
        }
        "open_request" => {
            put(
                "request_id",
                json!(text(body, "request_id", "invalid_request_id", 255)?),
            );
            put(
                "local_id_hash",
                json!(text(body, "local_id_hash", "invalid_identity_hash", 128)?),
            );
            put(
                "ip_hash",
                json!(text(body, "ip_hash", "invalid_identity_hash", 128)?),
            );
        }
        "reserve_operation" => {
            put(
                "parent_request_id",
                json!(text(
                    body,
                    "parent_request_id",
                    "invalid_parent_request_id",
                    255
                )?),
            );
            put(
                "operation_id",
                json!(text(body, "operation_id", "invalid_operation_id", 255)?),
            );
            put(
                "charge_id",
                json!(text(body, "charge_id", "invalid_charge_id", 255)?),
            );
            let quoted = integer(body, "quoted_credits", "invalid_quoted_credits")?;
            if quoted == 0 {
                return Err(invalid("invalid_quoted_credits"));
            }
            put("quoted_credits", json!(quoted));
        }
        "checkpoint_operation" => {
            put(
                "operation_id",
                json!(text(body, "operation_id", "invalid_operation_id", 255)?),
            );
            put(
                "checkpoint_credits",
                json!(integer(
                    body,
                    "checkpoint_credits",
                    "invalid_checkpoint_credits"
                )?),
            );
        }
        "get_request_budget" => {
            put(
                "parent_request_id",
                json!(text(
                    body,
                    "parent_request_id",
                    "invalid_parent_request_id",
                    255
                )?),
            );
        }
        "finalize_charge" => {
            put(
                "charge_id",
                json!(text(body, "charge_id", "invalid_charge_id", 255)?),
            );
            put(
                "actual_credits",
                json!(integer(body, "actual_credits", "invalid_actual_credits")?),
            );
        }
        "release_operation" => {
            put(
                "operation_id",
                json!(text(body, "operation_id", "invalid_operation_id", 255)?),
            );
            put(
                "reason",
                json!(text(body, "reason", "invalid_release_reason", 128)?),
            );
        }
        "close_request" => {
            put(
                "request_id",
                json!(text(body, "request_id", "invalid_request_id", 255)?),
            );
        }
        _ => {}
    }
    Ok(Value::Object(args))
}

/// Expose only the anonymous usage transaction to its workload.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/anonymous-usage/{operation}", post(execute))
        .layer(DefaultBodyLimit::max(4096))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(8)),
        })
}

async fn execute(
    State(workload): State<Workload>,
    Path(operation): Path<String>,
    headers: HeaderMap,
    request: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let Json(body) = request.map_err(|_| invalid("invalid_request"))?;
    let args = validate(&operation, &body)?;
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let query = sqlx::query_scalar::<_, Value>("SELECT public.openmates_anonymous_usage($1,$2)")
        .bind(operation)
        .bind(args);
    let data = tokio::time::timeout(REQUEST_TIMEOUT, query.fetch_one(&workload.pool))
        .await
        .map_err(|_| unavailable())?
        .map_err(transaction_error)?;
    Ok(Json(json!({"data": data})))
}
