//! Private read projections for the provider spend ledger.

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

fn error(status: StatusCode, code: &'static str) -> Error {
    (status, Json(json!({ "error": { "code": code } })))
}

fn unavailable() -> Error {
    error(StatusCode::INTERNAL_SERVER_ERROR, "transaction_failed")
}

/// Expose only supplier pool and history projections behind the reader token.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/provider-spend-reads/{operation}", post(read))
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
    Path(operation): Path<String>,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let unsupported = || error(StatusCode::BAD_REQUEST, "unsupported_protocol");
    let Json(body) = body.map_err(|_| unsupported())?;
    if body.get("protocol_version").and_then(Value::as_f64) != Some(1.0) {
        return Err(unsupported());
    }
    let query = match operation.as_str() {
        "list" => "SELECT public.openmates_list_provider_spend_pools()",
        "spend_history" => "SELECT public.openmates_read_provider_spend_history()",
        _ => return Err(error(StatusCode::BAD_REQUEST, "invalid_operation")),
    };
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let data = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_scalar::<_, Value>(query).fetch_one(&workload.pool),
    )
    .await
    .map_err(|_| unavailable())?
    .map_err(|_| unavailable())?;
    Ok(Json(json!({ "data": data })))
}
