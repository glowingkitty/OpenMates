//! Private transaction adapter for the durable supplier credit ledger.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use chrono::{DateTime, SecondsFormat};
use serde_json::{Map, Value, json};
use sqlx::{PgPool, types::Json as SqlJson};
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, State as Workload, chat_sync_feed::is_uuid, permits::BoundedAcquire};

const MAX_AMOUNT: f64 = 1_000_000_000_000.0;
type Error = (StatusCode, Json<Value>);

fn error(status: StatusCode, code: &str) -> Error {
    (status, Json(json!({ "error": { "code": code } })))
}

fn invalid(code: &str) -> Error {
    error(StatusCode::BAD_REQUEST, code)
}

fn unavailable() -> Error {
    error(StatusCode::INTERNAL_SERVER_ERROR, "transaction_failed")
}

/// Register supplier ledger mutations with the separate writer role.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route(
            "/internal/v1/provider-spend-writes/{operation}",
            post(write),
        )
        .layer(DefaultBodyLimit::max(16 * 1024))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

/// The keys the timeline service may book for. A second one needs confirmed credit there first.
const TIMELINE_KEYS: [&str; 1] = ["anthropic"];

/// Register booking and settling for the timeline service. Its own token opens nothing else of
/// the ledger, and every booking is "credits only", whatever the request says.
pub(crate) fn timeline_router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route(
            "/internal/v1/timeline-credit/{operation}",
            post(write_timeline_credit),
        )
        .layer(DefaultBodyLimit::max(1024))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(2)),
        })
}

/// The request of the timeline service as the ledger may see it, or a refusal.
fn timeline_request(operation: &str, mut body: Value) -> Result<Value, Error> {
    let refused = || error(StatusCode::FORBIDDEN, "not_allowed");
    match operation {
        "reserve" => {
            if !TIMELINE_KEYS.iter().any(|key| body["key_id"] == *key) {
                return Err(refused());
            }
            body["credit_only"] = Value::Bool(true);
        }
        "settle" => {}
        _ => return Err(refused()),
    }
    Ok(body)
}

fn identifier(value: Option<&Value>, uuid: bool) -> Result<Value, Error> {
    let value = value
        .and_then(Value::as_str)
        .ok_or_else(|| invalid("invalid_identifier"))?;
    let valid = if uuid {
        is_uuid(value) && !value.bytes().any(|byte| byte.is_ascii_uppercase())
    } else {
        let mut bytes = value.bytes();
        value.len() <= 64
            && bytes.next().is_some_and(|byte| byte.is_ascii_lowercase())
            && bytes.all(|byte| {
                byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'_' | b'-')
            })
    };
    if !valid {
        return Err(invalid("invalid_identifier"));
    }
    Ok(Value::from(value))
}

fn amount(value: Option<&Value>, minimum: f64) -> Result<Value, Error> {
    value
        .and_then(Value::as_f64)
        .filter(|number| (minimum..=MAX_AMOUNT).contains(number) && number.fract() == 0.0)
        .map(|number| Value::from(number as i64))
        .ok_or_else(|| invalid("invalid_amount"))
}

fn optional(
    value: Option<&Value>,
    parse: impl FnOnce(Option<&Value>) -> Result<Value, Error>,
) -> Result<Value, Error> {
    if value.is_none_or(Value::is_null) {
        Ok(Value::Null)
    } else {
        parse(value)
    }
}

fn timestamp(value: Option<&Value>) -> Result<Value, Error> {
    let value = value
        .and_then(Value::as_str)
        .ok_or_else(|| invalid("invalid_timestamp"))?;
    let parsed = DateTime::parse_from_rfc3339(value).map_err(|_| invalid("invalid_timestamp"))?;
    if parsed.to_rfc3339_opts(SecondsFormat::Millis, true) != value {
        return Err(invalid("invalid_timestamp"));
    }
    Ok(Value::from(value))
}

fn validated(operation: &str, body: &Value) -> Result<Value, Error> {
    if body.get("protocol_version").and_then(Value::as_f64) != Some(1.0) {
        return Err(invalid("unsupported_protocol"));
    }
    let pool = || identifier(body.get("pool_id"), false);
    let key = || identifier(body.get("key_id"), false);
    let attempt = || identifier(body.get("attempt_id"), true);
    let remaining = || amount(body.get("remaining_microusd"), 0.0);
    let allow_paid = |code| {
        body.get("allow_paid")
            .and_then(Value::as_bool)
            .ok_or_else(|| invalid(code))
    };
    let result = match operation {
        "create_pool" => {
            let pool_id = pool()?;
            let expires_at = timestamp(body.get("expires_at"))?;
            let grant = amount(body.get("grant_microusd"), 0.0)?;
            let remaining = remaining()?;
            let monthly = optional(body.get("monthly_grant_microusd"), |value| {
                amount(value, 1.0)
            })?;
            let source = body.get("balance_source").unwrap_or(&Value::Null);
            if !source.is_null() && source.as_str() != Some("openrouter") {
                return Err(invalid("invalid_balance_source"));
            }
            let paid = allow_paid("invalid_pool")?;
            let budget = optional(body.get("budget_microusd"), |value| amount(value, 0.0))?;
            json!({
                "pool_id": pool_id, "expires_at": expires_at, "grant_microusd": grant,
                "remaining_microusd": remaining, "monthly_grant_microusd": monthly, "balance_source": source,
                "allow_paid": paid, "budget_microusd": budget,
            })
        }
        "bind_key" => json!({
            "key_id": key()?, "pool_id": pool()?,
            "expires_at": optional(body.get("expires_at"), timestamp)?,
        }),
        "reserve" => {
            let key_id = key()?;
            let attempt_id = attempt()?;
            let upper_bound = amount(body.get("upper_bound_microusd"), 1.0)?;
            let finish_by = timestamp(body.get("finish_by"))?;
            let credit_only = match body.get("credit_only") {
                None => false,
                Some(Value::Bool(value)) => *value,
                Some(_) => return Err(invalid("invalid_credit_policy")),
            };
            json!({
                "key_id": key_id, "attempt_id": attempt_id, "upper_bound_microusd": upper_bound,
                "finish_by": finish_by, "credit_only": credit_only,
            })
        }
        "settle" => json!({
            "attempt_id": attempt()?, "actual_microusd": amount(body.get("actual_microusd"), 0.0)?,
        }),
        "set_paid" => {
            json!({ "pool_id": pool()?, "allow_paid": allow_paid("invalid_paid_policy")? })
        }
        "set_budget" => {
            let pool_id = pool()?;
            let budget = match body.get("budget_microusd") {
                Some(Value::Null) => Value::Null,
                value => amount(value, 0.0)?,
            };
            json!({ "pool_id": pool_id, "budget_microusd": budget })
        }
        "reconcile_pool" => {
            let mut values = Map::from_iter([
                ("pool_id".to_owned(), pool()?),
                ("remaining_microusd".to_owned(), remaining()?),
            ]);
            for field in [
                "expected_commitment_microusd",
                "expected_period_end",
                "expected_balance_microusd",
            ] {
                if let Some(value) = body.get(field) {
                    values.insert(field.to_owned(), value.clone());
                }
            }
            Value::Object(values)
        }
        _ => return Err(invalid("invalid_operation")),
    };
    Ok(result)
}

fn transaction_error(failure: sqlx::Error) -> Error {
    if let Some(cause) = failure.as_database_error() {
        let status = match cause.code().as_deref() {
            Some("OM400") => StatusCode::BAD_REQUEST,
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
    }
    unavailable()
}

async fn write(
    State(workload): State<Workload>,
    headers: HeaderMap,
    Path(operation): Path<String>,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let Json(body) = body.map_err(|_| invalid("unsupported_protocol"))?;
    commit(&workload, operation, &body).await
}

async fn write_timeline_credit(
    State(workload): State<Workload>,
    headers: HeaderMap,
    Path(operation): Path<String>,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let Json(body) = body.map_err(|_| invalid("unsupported_protocol"))?;
    if !body.is_object() {
        return Err(invalid("unsupported_protocol"));
    }
    let body = timeline_request(&operation, body)?;
    commit(&workload, operation, &body).await
}

async fn commit(
    workload: &Workload,
    operation: String,
    body: &Value,
) -> Result<Json<Value>, Error> {
    let body = validated(&operation, body)?;
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let result = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_scalar::<_, Value>(
            "SELECT public.openmates_write_provider_spend($1, $2::jsonb)",
        )
        .bind(operation)
        .bind(SqlJson(body))
        .fetch_one(&workload.pool),
    )
    .await
    .map_err(|_| unavailable())?
    .map_err(transaction_error)?;
    Ok(Json(json!({ "data": result })))
}

#[cfg(test)]
mod timeline_credit_tests {
    use super::*;

    // contract-test: direct surface=rest_api assertions=timeline-older-chats.money.provider-credit-only
    #[test]
    fn the_timeline_token_books_credit_only_and_settles_and_nothing_else() {
        for asked in [json!(false), json!("no"), Value::Null] {
            let body = json!({"key_id": "anthropic", "credit_only": asked});
            let body = timeline_request("reserve", body).expect("booking");
            assert_eq!(body["credit_only"], true);
        }
        let other_key = timeline_request("reserve", json!({"key_id": "openrouter"}));
        assert_eq!(other_key.expect_err("another key").0, StatusCode::FORBIDDEN);
        assert!(timeline_request("settle", json!({})).is_ok());
        for operation in [
            "create_pool",
            "bind_key",
            "set_paid",
            "set_budget",
            "reconcile_pool",
            "",
        ] {
            let refused = timeline_request(operation, json!({"key_id": "anthropic"}));
            assert_eq!(refused.expect_err(operation).0, StatusCode::FORBIDDEN);
        }
    }
}
