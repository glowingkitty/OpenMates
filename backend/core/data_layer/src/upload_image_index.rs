//! Owner-scoped image classification for feature.embed-user-edits.
//! The file index supplies only a boolean before the Python Enhance route checks
//! the requested chat or Project scope, source object and billing.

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
    user_id: String,
    embed_id: String,
}

#[derive(Serialize)]
struct Classification {
    is_image: bool,
}

/// Register a private file type lookup that returns no object or key material.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>, max_connections: usize) -> Router {
    Router::new()
        .route("/internal/v1/upload-image-index/classify", post(classify))
        .layer(DefaultBodyLimit::max(2048))
        .with_state(ReadState {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(max_connections)),
        })
}

async fn classify(
    State(state): State<ReadState>,
    headers: HeaderMap,
    body: Result<Json<Lookup>, JsonRejection>,
) -> Result<Json<Classification>, StatusCode> {
    state.authorize(&headers)?;
    let Json(lookup) = body.map_err(|rejection| rejection.status())?;
    if lookup.user_id.is_empty() || lookup.embed_id.is_empty() {
        return Err(StatusCode::UNPROCESSABLE_ENTITY);
    }

    let _permit = state
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let is_image = tokio::time::timeout(
        REQUEST_TIMEOUT,
        // Classify only an unambiguous owner/embedding pair, as in the Directus path.
        sqlx::query_scalar(
            "SELECT coalesce(count(*) = 1 AND bool_and(content_type LIKE 'image/%'), false)
               FROM (SELECT content_type FROM public.upload_files
                     WHERE user_id = $1 AND embed_id = $2 LIMIT 2) AS matches",
        )
        .bind(lookup.user_id)
        .bind(lookup.embed_id)
        .fetch_one(&state.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(database_error)?;
    Ok(Json(Classification { is_image }))
}
