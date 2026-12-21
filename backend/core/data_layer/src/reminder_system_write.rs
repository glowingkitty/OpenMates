//! Scheduler and delivery updates to existing reminder metadata.
//! Vault data is owned by the separate creation and owner-edit paths.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, authorize, postgres::database_error};

#[derive(Clone)]
struct Writer {
    pool: PgPool,
    token: Arc<Zeroizing<String>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    id: String,
    patch: Patch,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Patch {
    status: Option<String>,
    trigger_at: Option<i32>,
    occurrence_count: Option<i32>,
    notification_preview_expires_at: Option<i32>,
}

#[derive(Serialize)]
struct Outcome {
    updated: u64,
}

/// Register scheduler and email metadata updates with their dedicated credential.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/reminders/update-system", post(update))
        .layer(DefaultBodyLimit::max(2048))
        .with_state(Writer {
            pool,
            token: Arc::new(token),
        })
}

async fn update(
    State(writer): State<Writer>,
    headers: HeaderMap,
    body: Result<Json<Request>, JsonRejection>,
) -> Result<Json<Outcome>, StatusCode> {
    authorize(&headers, &writer.token)?;
    let Json(request) = body.map_err(|rejection| rejection.status())?;
    let patch = request.patch;
    if patch
        .status
        .as_deref()
        .is_some_and(|status| !matches!(status, "pending" | "fired" | "failed" | "cancelled"))
    {
        return Err(StatusCode::UNPROCESSABLE_ENTITY);
    }

    let result = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query(
            "UPDATE public.reminders
             SET status = coalesce($2, status),
                 trigger_at = coalesce($3, trigger_at),
                 occurrence_count = coalesce($4, occurrence_count),
                 notification_preview_expires_at = coalesce($5, notification_preview_expires_at)
             WHERE id = $1::uuid",
        )
        .bind(request.id)
        .bind(patch.status)
        .bind(patch.trigger_at)
        .bind(patch.occurrence_count)
        .bind(patch.notification_preview_expires_at)
        .execute(&writer.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(database_error)?;
    Ok(Json(Outcome {
        updated: result.rows_affected(),
    }))
}
