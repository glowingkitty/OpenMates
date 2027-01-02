//! Persist roleless first-party accounts after the API verifies signup proof.
//! Keep the existing Directus verifier and revision format for account rollback
//! and the signup contracts in specifications/features/auth.

use std::sync::Arc;

use argon2::{
    Algorithm, Argon2, Params, PasswordHasher, Version,
    password_hash::{SaltString, rand_core::OsRng},
};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde::Deserialize;
use serde_json::{Value, json, value::RawValue};
use sqlx::PgPool;
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{
    REQUEST_TIMEOUT, State as Workload, permits::BoundedAcquireOwned, postgres::database_error,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Signup {
    password: String,
    profile: Box<RawValue>,
}

/// Register signup separately from login and other account mutations.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/account-signup", post(signup))
        .layer(DefaultBodyLimit::max(64 * 1024))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(2)),
        })
}

fn unavailable() -> StatusCode {
    StatusCode::SERVICE_UNAVAILABLE
}

fn database_failure(failure: sqlx::Error) -> StatusCode {
    match failure
        .as_database_error()
        .and_then(|error| error.code())
        .as_deref()
    {
        Some("OM400") => StatusCode::BAD_REQUEST,
        Some("OM409" | "23505") => StatusCode::CONFLICT,
        _ => database_error(failure),
    }
}

async fn signup(
    State(workload): State<Workload>,
    headers: HeaderMap,
    request: Result<Json<Signup>, JsonRejection>,
) -> Result<Json<Value>, StatusCode> {
    workload.authorize(&headers)?;
    let Json(Signup { password, profile }) = request.map_err(|error| error.status())?;
    let password = Zeroizing::new(password);
    if !(1..=1024).contains(&password.len()) {
        return Err(StatusCode::BAD_REQUEST);
    }
    let fields =
        serde_json::from_str::<Value>(profile.get()).map_err(|_| StatusCode::BAD_REQUEST)?;
    if !fields.is_object() || fields["is_admin"] != Value::Bool(false) || !fields["role"].is_null()
    {
        return Err(StatusCode::BAD_REQUEST);
    }

    // The blocking task owns the permit, so cancelling HTTP cannot allow
    // arbitrarily many concurrent 64 MiB verifier derivations.
    let permit = workload
        .permits
        .acquire_owned_bounded()
        .await
        .map_err(|_| unavailable())?;
    let (permit, verifier) = tokio::time::timeout(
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
    let _permit = permit;
    let result = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_scalar::<_, Value>(
            "SELECT public.openmates_create_signup_account($1::text::json,$2)",
        )
        .bind(profile.get())
        .bind(verifier.as_str())
        .fetch_one(&workload.pool),
    )
    .await
    .map_err(|_| unavailable())?
    .map_err(database_failure)?;
    Ok(Json(json!({"data": result})))
}
