//! Owner-and-chat scoped persistence for feature.ai-model-routing.
//! The Python WebSocket handler authorizes access before using this private workload.
//! The repository returns the stored client ciphertext without interpreting it.

use crate::permits::BoundedAcquire;

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
};
use base64::{Engine as _, alphabet, engine::general_purpose};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, PgConnection, PgPool};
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

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    owner_hash: String,
    chat_id: String,
    encrypted_selected_ai_model: String,
    expected_preference_v: Option<i64>,
    updated_at: i32,
}

enum Outcome {
    Saved(Preference),
    Conflict(Option<Preference>),
}

const LOCK_PREFERENCE: &str = "SELECT id::text AS id, hashed_user_id, chat_id,
     encrypted_selected_ai_model, preference_v, updated_at
     FROM public.user_chat_preferences
     WHERE hashed_user_id = $1 AND chat_id = $2
     ORDER BY id LIMIT 1 FOR UPDATE";

const FORMAT_D_BASE64: general_purpose::GeneralPurpose = general_purpose::GeneralPurpose::new(
    &alphabet::STANDARD,
    general_purpose::NO_PAD.with_decode_allow_trailing_bits(true),
);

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

/// Register changes behind a separate token and role with no delete access.
pub(crate) fn writer(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/chat-model-preferences/upsert", post(upsert))
        .layer(DefaultBodyLimit::max(24 * 1024))
        .with_state(ReadState {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(1)),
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
        .acquire_bounded()
        .await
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

async fn upsert(
    State(state): State<ReadState>,
    headers: HeaderMap,
    body: Result<Json<Change>, JsonRejection>,
) -> Result<Response, StatusCode> {
    state.authorize(&headers)?;
    let Json(change) = body.map_err(|rejection| rejection.status())?;
    let envelope = &change.encrypted_selected_ai_model;
    if !valid_owner_hash(&change.owner_hash) || change.chat_id.is_empty() || envelope.len() > 8192 {
        return Err(StatusCode::UNPROCESSABLE_ENTITY);
    }
    let data = envelope.trim_end_matches('=');
    let padding = envelope.len() - data.len();
    if !matches!((data.len() % 4, padding), (0, _) | (2, 2) | (3, 1)) {
        return Err(StatusCode::UNPROCESSABLE_ENTITY);
    }
    let Ok(decoded) = FORMAT_D_BASE64.decode(data) else {
        return Err(StatusCode::UNPROCESSABLE_ENTITY);
    };
    if decoded.len() < 28 || decoded.starts_with(b"OM") {
        return Err(StatusCode::UNPROCESSABLE_ENTITY);
    }

    let outcome = tokio::time::timeout(REQUEST_TIMEOUT, async {
        let _permit = state
            .permits
            .acquire()
            .await
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
        let mut transaction = state.pool.begin().await.map_err(database_error)?;
        let outcome = save(&mut transaction, change).await?;
        transaction.commit().await.map_err(database_error)?;
        Ok::<_, StatusCode>(outcome)
    })
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)??;
    Ok(match outcome {
        Outcome::Saved(record) => Json(record).into_response(),
        Outcome::Conflict(record) => (StatusCode::CONFLICT, Json(record)).into_response(),
    })
}

async fn lock_preference(
    connection: &mut PgConnection,
    change: &Change,
) -> Result<Option<Preference>, StatusCode> {
    sqlx::query_as(LOCK_PREFERENCE)
        .bind(&change.owner_hash)
        .bind(&change.chat_id)
        .fetch_optional(connection)
        .await
        .map_err(database_error)
}

async fn save(connection: &mut PgConnection, change: Change) -> Result<Outcome, StatusCode> {
    let mut existing = lock_preference(connection, &change).await?;
    if existing.is_none() {
        if !matches!(change.expected_preference_v, None | Some(0)) {
            return Ok(Outcome::Conflict(None));
        }
        let inserted = sqlx::query_as(
            "INSERT INTO public.user_chat_preferences
                 (id, hashed_user_id, chat_id, encrypted_selected_ai_model, preference_v, updated_at)
             VALUES (gen_random_uuid(), $1, $2, $3, 1, $4)
             ON CONFLICT (hashed_user_id, chat_id) DO NOTHING
             RETURNING id::text AS id, hashed_user_id, chat_id,
                       encrypted_selected_ai_model, preference_v, updated_at",
        )
        .bind(&change.owner_hash)
        .bind(&change.chat_id)
        .bind(&change.encrypted_selected_ai_model)
        .bind(change.updated_at)
        .fetch_optional(&mut *connection)
        .await
        .map_err(database_error)?;
        if let Some(record) = inserted {
            return Ok(Outcome::Saved(record));
        }
        // The unique index also arbitrates an insert from the old adapter.
        existing = lock_preference(connection, &change).await?;
    }
    let current = existing.ok_or(StatusCode::SERVICE_UNAVAILABLE)?;
    if let Some(expected) = change.expected_preference_v
        && current.preference_v.map(i64::from) != Some(expected)
    {
        // Legacy null versions read as 0 but do not match a CAS filter of 0.
        return Ok(Outcome::Conflict(Some(current)));
    }
    let saved = sqlx::query_as(
        "UPDATE public.user_chat_preferences
            SET encrypted_selected_ai_model = $4, preference_v = coalesce(preference_v, 0) + 1,
                updated_at = $5
          WHERE hashed_user_id = $1 AND chat_id = $2 AND id = $3::uuid
          RETURNING id::text AS id, hashed_user_id, chat_id,
                    encrypted_selected_ai_model, preference_v, updated_at",
    )
    .bind(change.owner_hash)
    .bind(change.chat_id)
    .bind(current.id)
    .bind(change.encrypted_selected_ai_model)
    .bind(change.updated_at)
    .fetch_one(connection)
    .await
    .map_err(database_error)?;
    Ok(Outcome::Saved(saved))
}
