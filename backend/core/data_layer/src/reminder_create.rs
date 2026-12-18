//! Insert Vault-encrypted reminder records supplied by the existing Python skill.
//! The caller remains responsible for encryption and hot-cache admission.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde::Serialize;
use sqlx::{PgPool, types::Json as SqlJson};
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, authorize, postgres::database_error, reminders::Reminder};

#[derive(Clone)]
struct Writer {
    pool: PgPool,
    token: Arc<Zeroizing<String>>,
}

#[derive(Serialize)]
struct Outcome {
    inserted: u64,
}

/// Register creation with a role that can insert but cannot read reminder content.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/reminders/create", post(create))
        .layer(DefaultBodyLimit::max(2 * 1024 * 1024))
        .with_state(Writer {
            pool,
            token: Arc::new(token),
        })
}

async fn create(
    State(writer): State<Writer>,
    headers: HeaderMap,
    body: Result<Json<Reminder>, JsonRejection>,
) -> Result<Json<Outcome>, StatusCode> {
    authorize(&headers, &writer.token)?;
    let Json(reminder) = body.map_err(|rejection| rejection.status())?;
    if !reminder.valid_creation() {
        return Err(StatusCode::UNPROCESSABLE_ENTITY);
    }

    let result = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query(
            "INSERT INTO public.reminders (
                 id, hashed_user_id, encrypted_user_id, encrypted_prompt, encrypted_chat_history,
                 encrypted_new_chat_title, encrypted_notification_context,
                 notification_preview_token_hash, notification_preview_expires_at,
                 encrypted_target_chat_id, encrypted_created_in_chat_id, vault_key_id,
                 trigger_at, trigger_type, timezone, target_type, repeat_config, random_config,
                 status, response_type, occurrence_count, created_at
             )
             SELECT id, hashed_user_id, encrypted_user_id, encrypted_prompt, encrypted_chat_history,
                    encrypted_new_chat_title, encrypted_notification_context,
                    notification_preview_token_hash, notification_preview_expires_at,
                    encrypted_target_chat_id, encrypted_created_in_chat_id, vault_key_id,
                    trigger_at, trigger_type, timezone, target_type, repeat_config, random_config,
                    status, response_type, occurrence_count, created_at
               FROM jsonb_populate_record(NULL::public.reminders, $1)",
        )
        .bind(SqlJson(reminder))
        .execute(&writer.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(database_error)?;
    Ok(Json(Outcome {
        inserted: result.rows_affected(),
    }))
}
