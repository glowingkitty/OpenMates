//! Internal revocation of existing refresh credentials.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgPool;
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{
    REQUEST_TIMEOUT, State as Workload, permits::BoundedAcquire, postgres::database_error,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Credential {
    refresh_token: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Account {
    user_id: String,
}

/// Register revocation operations behind a dedicated internal credential.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/session-revocation/credential", post(revoke))
        .route(
            "/internal/v1/session-revocation/account",
            post(revoke_account),
        )
        .layer(DefaultBodyLimit::max(2048))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(2)),
        })
}

async fn revoke(
    State(workload): State<Workload>,
    headers: HeaderMap,
    body: Result<Json<Credential>, JsonRejection>,
) -> Result<StatusCode, StatusCode> {
    workload.authorize(&headers)?;
    let Json(body) = body.map_err(|rejection| rejection.status())?;
    let token = Zeroizing::new(body.refresh_token);
    if token.is_empty() || token.len() > 256 {
        return Err(StatusCode::BAD_REQUEST);
    }
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let revoked = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_scalar::<_, bool>("SELECT public.openmates_revoke_refresh_session($1)")
            .bind(token.as_str())
            .fetch_one(&workload.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(database_error)?;
    if revoked {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(StatusCode::SERVICE_UNAVAILABLE)
    }
}

async fn revoke_account(
    State(workload): State<Workload>,
    headers: HeaderMap,
    body: Result<Json<Account>, JsonRejection>,
) -> Result<Json<Value>, StatusCode> {
    workload.authorize(&headers)?;
    let Json(body) = body.map_err(|rejection| rejection.status())?;
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let revoked = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_scalar::<_, i64>(
            "SELECT public.openmates_revoke_account_sessions($1::text::uuid)",
        )
        .bind(body.user_id)
        .fetch_one(&workload.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(database_error)?;
    Ok(Json(json!({"data": {"revoked": revoked}})))
}
