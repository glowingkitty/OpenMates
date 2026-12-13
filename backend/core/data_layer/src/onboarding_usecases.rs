//! Write-only storage for anonymous onboarding feedback.
//! The Python skill owns validation, language fallback and notification after commit.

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

use crate::{REQUEST_TIMEOUT, authorize, inspiration_write::database_error};

const MAX_SUMMARY_LENGTH: usize = 3000;

#[derive(Clone)]
struct Writer {
    pool: PgPool,
    token: Arc<Zeroizing<String>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Submission {
    summary: String,
    language: String,
    timestamp: i32,
}

#[derive(Serialize)]
struct Outcome {
    inserted: u64,
}

/// Register anonymous feedback insertion using an INSERT-only database role.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/onboarding-usecases", post(insert))
        .layer(DefaultBodyLimit::max(32 * 1024))
        .with_state(Writer {
            pool,
            token: Arc::new(token),
        })
}

async fn insert(
    State(writer): State<Writer>,
    headers: HeaderMap,
    body: Result<Json<Submission>, JsonRejection>,
) -> Result<Json<Outcome>, StatusCode> {
    authorize(&headers, &writer.token)?;
    let Json(submission) = body.map_err(|rejection| rejection.status())?;
    if submission.summary.trim().is_empty()
        || submission.summary.chars().count() > MAX_SUMMARY_LENGTH
        || submission.language.len() != 2
        || !submission
            .language
            .bytes()
            .all(|byte| byte.is_ascii_lowercase())
    {
        return Err(StatusCode::UNPROCESSABLE_ENTITY);
    }

    let result = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query(
            "INSERT INTO public.onboarding_usecases (id, summary, language, timestamp)
             VALUES (gen_random_uuid(), $1, $2, $3)",
        )
        .bind(submission.summary)
        .bind(submission.language)
        .bind(submission.timestamp)
        .execute(&writer.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(database_error)?;
    Ok(Json(Outcome {
        inserted: result.rows_affected(),
    }))
}
