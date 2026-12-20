//! Private writes for the existing server administrator grant table.
//! The Python admin service retains caller authorization and updates the account
//! and session cache only after this repository confirms the grant mutation.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde::Deserialize;
use sqlx::PgPool;
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, authorize, postgres::database_error, valid_owner_hash};

#[derive(Clone)]
struct Writer {
    pool: PgPool,
    token: Arc<Zeroizing<String>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Grant {
    owner_hash: String,
    granted_at: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Revocation {
    id: String,
    owner_hash: String,
    revoked_at: String,
}

/// Expose only grant and revoke operations to the internal admin workload.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/server-admin-grants/grant", post(grant))
        .route("/internal/v1/server-admin-grants/revoke", post(revoke))
        .layer(DefaultBodyLimit::max(1024))
        .with_state(Writer {
            pool,
            token: Arc::new(token),
        })
}

async fn grant(
    State(writer): State<Writer>,
    headers: HeaderMap,
    body: Result<Json<Grant>, JsonRejection>,
) -> Result<StatusCode, StatusCode> {
    authorize(&headers, &writer.token)?;
    let Json(grant) = body.map_err(|rejection| rejection.status())?;
    if !valid_owner_hash(&grant.owner_hash) {
        return Err(StatusCode::BAD_REQUEST);
    }

    // Keep the unique owner constraint as the arbiter for competing grants.
    // A prior revoked row must remain intact when a duplicate grant is refused.
    tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query(
            "INSERT INTO public.server_admins (id, hashed_user_id, granted_at, is_active)
             VALUES (gen_random_uuid(), $1, $2::text::timestamptz, TRUE)",
        )
        .bind(grant.owner_hash)
        .bind(grant.granted_at)
        .execute(&writer.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(database_error)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn revoke(
    State(writer): State<Writer>,
    headers: HeaderMap,
    body: Result<Json<Revocation>, JsonRejection>,
) -> Result<StatusCode, StatusCode> {
    authorize(&headers, &writer.token)?;
    let Json(revocation) = body.map_err(|rejection| rejection.status())?;
    if !valid_owner_hash(&revocation.owner_hash) {
        return Err(StatusCode::BAD_REQUEST);
    }

    // Bind the owner and grant identity together so a stale lookup cannot
    // accidentally revoke a row associated with another account.
    let result = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query(
            "UPDATE public.server_admins
             SET is_active = FALSE, revoked_at = $3::text::timestamptz
             WHERE id = $1::text::uuid AND hashed_user_id = $2",
        )
        .bind(revocation.id)
        .bind(revocation.owner_hash)
        .bind(revocation.revoked_at)
        .execute(&writer.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(database_error)?;
    if result.rows_affected() != 1 {
        return Err(StatusCode::NOT_FOUND);
    }
    Ok(StatusCode::NO_CONTENT)
}
