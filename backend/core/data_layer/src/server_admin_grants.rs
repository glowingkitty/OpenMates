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
use serde_json::{Value, json};
use sqlx::PgPool;
use zeroize::Zeroizing;

use crate::{
    REQUEST_TIMEOUT, authorize, postgres::database_error, valid_owner_hash,
    write_accountability::Audit,
};

const COLLECTION: &str = "server_admins";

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

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AdminProjection {
    user_id: String,
    is_admin: bool,
}

/// Register the account flag projection with its own execute-only workload.
pub(crate) fn account_projection(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/server-admin-projection", post(project_flag))
        .layer(DefaultBodyLimit::max(1024))
        .with_state(Writer {
            pool,
            token: Arc::new(token),
        })
}

async fn project_flag(
    State(writer): State<Writer>,
    headers: HeaderMap,
    body: Result<Json<AdminProjection>, JsonRejection>,
) -> Result<StatusCode, StatusCode> {
    authorize(&headers, &writer.token)?;
    let Json(projection) = body.map_err(|rejection| rejection.status())?;
    if !crate::chat_sync_feed::is_uuid(&projection.user_id) {
        return Err(StatusCode::BAD_REQUEST);
    }
    let result = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_scalar::<_, String>(
            "SELECT public.openmates_sync_server_admin_projection($1::text::uuid, $2)",
        )
        .bind(&projection.user_id)
        .bind(projection.is_admin)
        .fetch_one(&writer.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(database_error)?;
    match result.as_str() {
        "updated" => Ok(StatusCode::NO_CONTENT),
        "account_not_found" => Err(StatusCode::NOT_FOUND),
        "grant_mismatch" => Err(StatusCode::CONFLICT),
        _ => Err(StatusCode::INTERNAL_SERVER_ERROR),
    }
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
    tokio::time::timeout(REQUEST_TIMEOUT, async {
        let mut tx = writer.pool.begin().await?;
        let id = sqlx::query_scalar::<_, String>(
            "INSERT INTO public.server_admins (id, hashed_user_id, granted_at, is_active)
             VALUES (gen_random_uuid(), $1, $2, TRUE) RETURNING id::text",
        )
        .bind(&grant.owner_hash)
        .bind(&grant.granted_at)
        .fetch_one(&mut *tx)
        .await?;
        let audit = Audit::load(&mut tx, COLLECTION).await?;
        let delta = json!({
            "hashed_user_id": grant.owner_hash,
            "granted_at": grant.granted_at,
            "is_active": true,
        });
        audit
            .append(&mut tx, COLLECTION, &id, "create", Some((&delta, &delta)))
            .await?;
        tx.commit().await
    })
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
    let updated = tokio::time::timeout(REQUEST_TIMEOUT, async {
        let mut tx = writer.pool.begin().await?;
        let snapshot = sqlx::query_scalar::<_, Value>(
            "UPDATE public.server_admins AS grant_row
             SET is_active = FALSE, revoked_at = $3
             WHERE id = $1::text::uuid AND hashed_user_id = $2
             RETURNING to_jsonb(grant_row)",
        )
        .bind(&revocation.id)
        .bind(&revocation.owner_hash)
        .bind(&revocation.revoked_at)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some(snapshot) = &snapshot {
            let audit = Audit::load(&mut tx, COLLECTION).await?;
            let delta = json!({"is_active": false, "revoked_at": revocation.revoked_at});
            audit
                .append(
                    &mut tx,
                    COLLECTION,
                    &revocation.id,
                    "update",
                    Some((snapshot, &delta)),
                )
                .await?;
        }
        tx.commit().await?;
        Ok::<_, sqlx::Error>(snapshot.is_some())
    })
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(database_error)?;
    if !updated {
        return Err(StatusCode::NOT_FOUND);
    }
    Ok(StatusCode::NO_CONTENT)
}
