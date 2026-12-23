//! Private existence check for workers that must distinguish deleted users from outages.
//! The role can read only the existing Directus user table's primary key.

use crate::permits::BoundedAcquire;

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, State as ReadState, postgres::database_error};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Lookup {
    id: String,
}

#[derive(Serialize)]
struct Presence {
    exists: bool,
}

/// Register one private account existence probe without returning user rows.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>, max_connections: usize) -> Router {
    Router::new()
        .route("/internal/v1/users/exists", post(exists))
        .layer(DefaultBodyLimit::max(1024))
        .with_state(ReadState {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(max_connections)),
        })
}

async fn exists(
    State(state): State<ReadState>,
    headers: HeaderMap,
    body: Result<Json<Lookup>, JsonRejection>,
) -> Result<Json<Presence>, StatusCode> {
    state.authorize(&headers)?;
    let Json(lookup) = body.map_err(|rejection| rejection.status())?;
    let _permit = state
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let exists = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM public.directus_users WHERE id = $1::uuid)",
        )
        .bind(lookup.id)
        .fetch_one(&state.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(database_error)?;
    Ok(Json(Presence { exists }))
}
