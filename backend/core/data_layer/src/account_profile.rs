//! Private writes for ordinary account profile fields.
//! The Python account service owns the caller's authorization and cache state.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::patch,
};
use serde_json::Value;
use sqlx::{PgPool, types::Json as SqlJson};
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{
    REQUEST_TIMEOUT, State as Workload, permits::BoundedAcquire, postgres::database_error,
};

/// Expose a distinct role and token for ordinary account profile persistence.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/account-profiles/{id}", patch(update))
        .layer(DefaultBodyLimit::max(64 * 1024))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(2)),
        })
}

async fn update(
    State(workload): State<Workload>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<StatusCode, StatusCode> {
    workload.authorize(&headers)?;
    let Json(changes) = body.map_err(|rejection| rejection.status())?;
    if changes.as_object().is_none_or(|fields| fields.is_empty()) {
        return Err(StatusCode::BAD_REQUEST);
    }

    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let saved = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_scalar::<_, bool>(
            "SELECT public.openmates_patch_account_profile($1::text::uuid, $2::jsonb)",
        )
        .bind(id)
        .bind(SqlJson(changes))
        .fetch_one(&workload.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(|failure| {
        if failure
            .as_database_error()
            .and_then(|error| error.code())
            .as_deref()
            == Some("42501")
        {
            StatusCode::FORBIDDEN
        } else {
            database_error(failure)
        }
    })?;
    if saved {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(StatusCode::NOT_FOUND)
    }
}
