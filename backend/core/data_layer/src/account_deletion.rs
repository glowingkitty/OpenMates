//! Account deletion writer: removes one role-less account through the definer function,
//! with a role and token apart from every other account workload.

use axum::{
    Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    routing::delete,
};
use sqlx::PgPool;
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, permits::BoundedAcquire, postgres::database_error};

/// Expose a distinct role and token for account deletion.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    let workload = crate::account_profile::workload(
        pool,
        token,
        "SELECT public.openmates_delete_account($1::text::uuid)",
    );
    Router::new()
        .route("/internal/v1/account-deletion/{id}", delete(remove))
        .with_state(workload)
}

async fn remove(
    State(crate::account_profile::AccountWriter {
        workload,
        statement,
    }): State<crate::account_profile::AccountWriter>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<StatusCode, StatusCode> {
    workload.authorize(&headers)?;
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let deleted = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_scalar::<_, bool>(statement)
            .bind(id)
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
            Some("22P02") => StatusCode::BAD_REQUEST,
            Some("23503") => StatusCode::CONFLICT,
            _ => database_error(failure),
        }
    })?;
    if deleted {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(StatusCode::NOT_FOUND)
    }
}
