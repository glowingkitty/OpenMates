//! Owner-and-chat scoped reads for feature.ai-model-routing.
//! The Python WebSocket handler authorizes access before using this private workload.
//! The repository returns the stored client ciphertext without interpreting it.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, PgPool};
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, State as ReadState, postgres::database_error, valid_owner_hash};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Lookup {
    owner_hash: String,
    chat_id: String,
}

#[derive(FromRow, Serialize)]
struct Preference {
    id: String,
    hashed_user_id: String,
    chat_id: String,
    encrypted_selected_ai_model: Option<String>,
    preference_v: Option<i32>,
    updated_at: Option<i32>,
}

/// Register the private SELECT-only route behind a dedicated credential and pool.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>, max_connections: usize) -> Router {
    Router::new()
        .route("/internal/v1/chat-model-preferences/get", post(get))
        .layer(DefaultBodyLimit::max(16 * 1024))
        .with_state(ReadState {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(max_connections)),
        })
}

async fn get(
    State(state): State<ReadState>,
    headers: HeaderMap,
    body: Result<Json<Lookup>, JsonRejection>,
) -> Result<Json<Option<Preference>>, StatusCode> {
    state.authorize(&headers)?;
    let Json(lookup) = body.map_err(|rejection| rejection.status())?;
    if !valid_owner_hash(&lookup.owner_hash) || lookup.chat_id.is_empty() {
        return Err(StatusCode::UNPROCESSABLE_ENTITY);
    }

    let _permit = state
        .permits
        .try_acquire()
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let preference = tokio::time::timeout(
        REQUEST_TIMEOUT,
        // Directus defaults to primary key order if duplicate legacy rows exist.
        sqlx::query_as::<_, Preference>(
            "SELECT id::text AS id, hashed_user_id, chat_id, encrypted_selected_ai_model,
                    preference_v, updated_at
               FROM public.user_chat_preferences
              WHERE hashed_user_id = $1 AND chat_id = $2
              ORDER BY id LIMIT 1",
        )
        .bind(lookup.owner_hash)
        .bind(lookup.chat_id)
        .fetch_optional(&state.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(database_error)?;
    Ok(Json(preference))
}
