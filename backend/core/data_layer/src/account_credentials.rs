//! Account credentials writer: email change (email, hashed email, encrypted email copies,
//! password verifier) and the account-deletion vault key clear, written through a
//! separately permissioned database role. The allow-list lives in the
//! `openmates_patch_account_credentials` definer function (migration 0101). Directus
//! hashes `password` with Argon2id on write; this handler does the same before SQL.

use argon2::{
    Algorithm, Argon2, Params, PasswordHasher, Version,
    password_hash::{SaltString, rand_core::OsRng},
};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::patch,
};
use serde_json::Value;
use sqlx::PgPool;
use zeroize::Zeroizing;

use crate::{
    REQUEST_TIMEOUT, State as Workload,
    permits::{BoundedAcquire, BoundedAcquireOwned},
    postgres::database_error,
};

/// Expose a distinct role and token for account credential persistence.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    let workload = crate::account_profile::workload(
        pool,
        token,
        "SELECT public.openmates_patch_account_credentials($1::text::uuid, $2::text::json)",
    );
    Router::new()
        .route("/internal/v1/account-credentials/{id}", patch(update))
        .layer(DefaultBodyLimit::max(64 * 1024))
        .with_state(workload)
}

fn unavailable() -> StatusCode {
    StatusCode::SERVICE_UNAVAILABLE
}

/// Hashes the plaintext password on a bounded blocking task (64 MiB per derivation).
async fn hash_password(
    workload: &Workload,
    password: Zeroizing<String>,
) -> Result<Zeroizing<String>, StatusCode> {
    let permit = workload
        .permits
        .acquire_owned_bounded()
        .await
        .map_err(|_| unavailable())?;
    let (_permit, verifier) = tokio::time::timeout(
        REQUEST_TIMEOUT,
        tokio::task::spawn_blocking(move || {
            let params = Params::new(65_536, 3, 4, Some(32)).map_err(|_| unavailable())?;
            let salt = SaltString::generate(OsRng);
            let verifier = Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
                .hash_password(password.as_bytes(), &salt)
                .map_err(|_| unavailable())?;
            Ok::<_, StatusCode>((permit, Zeroizing::new(verifier.to_string())))
        }),
    )
    .await
    .map_err(|_| unavailable())?
    .map_err(|_| unavailable())??;
    Ok(verifier)
}

async fn update(
    State(crate::account_profile::AccountWriter {
        workload,
        statement,
    }): State<crate::account_profile::AccountWriter>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<StatusCode, StatusCode> {
    workload.authorize(&headers)?;
    let Json(mut fields) = body.map_err(|rejection| rejection.status())?;
    let object = fields.as_object_mut().ok_or(StatusCode::BAD_REQUEST)?;
    if object.is_empty() {
        return Err(StatusCode::BAD_REQUEST);
    }
    if let Some(password) = object.remove("password") {
        let Value::String(password) = password else {
            return Err(StatusCode::BAD_REQUEST);
        };
        let password = Zeroizing::new(password);
        if !(1..=1024).contains(&password.len()) {
            return Err(StatusCode::BAD_REQUEST);
        }
        let verifier = hash_password(&workload, password).await?;
        object.insert("password".to_owned(), Value::String(verifier.to_string()));
    }
    let payload = Zeroizing::new(fields.to_string());

    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let saved = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_scalar::<_, bool>(statement)
            .bind(id)
            .bind(payload.as_str())
            .fetch_one(&workload.pool),
    )
    .await
    .map_err(|_| unavailable())?
    .map_err(|failure| {
        match failure
            .as_database_error()
            .and_then(|error| error.code())
            .as_deref()
        {
            Some("42501") => StatusCode::FORBIDDEN,
            Some("22023") => StatusCode::BAD_REQUEST,
            _ => database_error(failure),
        }
    })?;
    if saved {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(StatusCode::NOT_FOUND)
    }
}
