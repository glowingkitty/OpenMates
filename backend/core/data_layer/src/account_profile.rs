//! Private writes for profile and separately permissioned security metadata.
//! The Python account service owns the caller's authorization and cache state.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::patch,
};
use serde_json::{Value, value::RawValue};
use sqlx::PgPool;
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
        .with_state(workload(
            pool,
            token,
            "SELECT public.openmates_patch_account_profile($1::text::uuid, $2::text::jsonb)",
        ))
}

/// Register the dedicated workload for security metadata and mixed profile patches.
pub(crate) fn security_metadata_router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/account-security-metadata/{id}", patch(update))
        .layer(DefaultBodyLimit::max(1024 * 1024))
        .with_state(workload(
            pool,
            token,
            "SELECT public.openmates_patch_account_security_metadata($1::text::uuid, $2::text::json)",
        ))
}

#[derive(Clone)]
pub(crate) struct AccountWriter {
    pub(crate) workload: Workload,
    pub(crate) statement: &'static str,
}

pub(crate) fn workload(
    pool: PgPool,
    token: Zeroizing<String>,
    statement: &'static str,
) -> AccountWriter {
    AccountWriter {
        workload: Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(2)),
        },
        statement,
    }
}

pub(crate) async fn update(
    State(AccountWriter {
        workload,
        statement,
    }): State<AccountWriter>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Result<Json<Box<RawValue>>, JsonRejection>,
) -> Result<StatusCode, StatusCode> {
    workload.authorize(&headers)?;
    let Json(changes) = body.map_err(|rejection| rejection.status())?;
    let fields =
        serde_json::from_str::<Value>(changes.get()).map_err(|_| StatusCode::BAD_REQUEST)?;
    if fields.as_object().is_none_or(|fields| fields.is_empty()) {
        return Err(StatusCode::BAD_REQUEST);
    }

    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let saved = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_scalar::<_, bool>(statement)
            .bind(id)
            // Directus parses the body with JSON.parse, so nested 3.0 arrives as 3; store
            // and audit the same values by printing every number as JavaScript would.
            .bind(crate::js_number::js_normalize_number_tokens(changes.get()).as_ref())
            .fetch_one(&workload.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(|failure| {
        match failure
            .as_database_error()
            .and_then(|error| error.code())
            .as_deref()
        {
            Some("42501") => StatusCode::FORBIDDEN,
            // The settings writer reports a field that is no account column.
            Some("22023") => StatusCode::BAD_REQUEST,
            _ => database_error(failure),
        }
    })?;
    if saved {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(StatusCode::NOT_FOUND)
    }
}
