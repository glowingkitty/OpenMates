//! Deletion of a single rejected Daily Inspiration record.
//! Python evaluates the content policy. Only the audit workload can use these commands.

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

use crate::{REQUEST_TIMEOUT, authorize};

#[derive(Clone)]
struct Auditor {
    pool: PgPool,
    token: Arc<Zeroizing<String>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Target {
    id: String,
}

#[derive(Serialize)]
struct Outcome {
    deleted: u64,
}

/// Register the audit deletes with a dedicated database role and credential.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route(
            "/internal/v1/inspiration-pool/audit/delete",
            post(delete_pool),
        )
        .route(
            "/internal/v1/inspiration-defaults/audit/delete",
            post(delete_default),
        )
        .layer(DefaultBodyLimit::max(1024))
        .with_state(Auditor {
            pool,
            token: Arc::new(token),
        })
}

async fn delete_pool(
    State(auditor): State<Auditor>,
    headers: HeaderMap,
    body: Result<Json<Target>, JsonRejection>,
) -> Result<Json<Outcome>, StatusCode> {
    delete(
        &auditor,
        &headers,
        body,
        "DELETE FROM public.daily_inspiration_pool WHERE id = $1::uuid",
    )
    .await
}

async fn delete_default(
    State(auditor): State<Auditor>,
    headers: HeaderMap,
    body: Result<Json<Target>, JsonRejection>,
) -> Result<Json<Outcome>, StatusCode> {
    delete(
        &auditor,
        &headers,
        body,
        "DELETE FROM public.daily_inspiration_defaults WHERE id = $1::uuid",
    )
    .await
}

async fn delete(
    auditor: &Auditor,
    headers: &HeaderMap,
    body: Result<Json<Target>, JsonRejection>,
    sql: &'static str,
) -> Result<Json<Outcome>, StatusCode> {
    authorize(headers, &auditor.token)?;
    let Json(target) = body.map_err(|rejection| rejection.status())?;
    let result = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query(sql).bind(target.id).execute(&auditor.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(|error| {
        if error
            .as_database_error()
            .and_then(|failure| failure.code())
            .as_deref()
            == Some("22P02")
        {
            StatusCode::UNPROCESSABLE_ENTITY
        } else {
            StatusCode::SERVICE_UNAVAILABLE
        }
    })?;
    Ok(Json(Outcome {
        deleted: result.rows_affected(),
    }))
}
