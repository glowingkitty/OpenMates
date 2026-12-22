//! Workflow run-owned delivery membership and website change state transactions.
//!
//! Mirrors the Directus `workflow-runtime-transaction` extension (`delivery_history.js` and
//! `website_changes.js`) behind the existing `om_data_workflow_runtime` workload role. Delivery
//! ciphertext, chat metadata and website blobs pass through the SQL functions untouched; this
//! module only authenticates, bounds the request and maps typed refusals to HTTP statuses.
//! Spec: `specifications/architecture/workflows`.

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

/// Largest accepted request: several 4 MB client ciphertext fields or one 8 MB website blob.
const BODY_LIMIT: usize = 32 * 1024 * 1024;

fn error(status: StatusCode, code: &str) -> Error {
    (status, Json(json!({"error": {"code": code}})))
}

fn unavailable() -> Error {
    error(StatusCode::INTERNAL_SERVER_ERROR, "transaction_failed")
}

/// Map the SQL functions' `OMxxx` sqlstates to the statuses the extension returned.
fn transaction_error(failure: sqlx::Error) -> Error {
    let Some(cause) = failure.as_database_error() else {
        return unavailable();
    };
    let status = match cause.code().as_deref() {
        Some("OM400") => StatusCode::BAD_REQUEST,
        Some("OM403") => StatusCode::FORBIDDEN,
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

/// Register the delivery-history and website-change operations of the Workflow runtime area.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route(
            "/internal/v1/workflow-runtime/delivery_history",
            post(delivery_history),
        )
        .route(
            "/internal/v1/workflow-runtime/website_changes",
            post(website_changes),
        )
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

async fn delivery_history(
    workload: State<Workload>,
    headers: HeaderMap,
    request: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    run(
        workload.0,
        headers,
        request,
        "SELECT public.openmates_workflow_delivery_history($1::jsonb)",
    )
    .await
}

async fn website_changes(
    workload: State<Workload>,
    headers: HeaderMap,
    request: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    run(
        workload.0,
        headers,
        request,
        "SELECT public.openmates_workflow_website_changes($1::jsonb)",
    )
    .await
}

async fn run(
    workload: Workload,
    headers: HeaderMap,
    request: Result<Json<Value>, JsonRejection>,
    statement: &'static str,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let Json(body) = request.map_err(|_| error(StatusCode::BAD_REQUEST, "invalid_request"))?;
    if !body.is_object() {
        return Err(error(StatusCode::BAD_REQUEST, "invalid_request"));
    }
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let data: Value = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_scalar(statement)
            .bind(&body)
            .fetch_one(&workload.pool),
    )
    .await
    .map_err(|_| unavailable())?
    .map_err(transaction_error)?;
    Ok(Json(json!({"data": data})))
}
