//! Authenticate a first-party account using its existing encoded password.

use std::{net::SocketAddr, sync::Arc, time::Duration};

use argon2::{Argon2, PasswordHash, PasswordVerifier};
use axum::{
    Json, Router,
    extract::{ConnectInfo, DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode, header},
    routing::post,
};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use tokio::{sync::Semaphore, time::Instant};
use zeroize::Zeroizing;

use crate::{
    REQUEST_TIMEOUT, State as Workload,
    account_session_refresh::{Policy, effective_access},
    permits::BoundedAcquireOwned,
};

const UNAVAILABLE: StatusCode = StatusCode::SERVICE_UNAVAILABLE;
const INVALID: StatusCode = StatusCode::UNAUTHORIZED;
const MINIMUM_RESPONSE_TIME: Duration = Duration::from_millis(500);

#[derive(Deserialize)]
struct Login {
    email: String,
    password: String,
}

#[derive(Deserialize)]
#[serde(tag = "result", rename_all = "snake_case")]
enum Candidate {
    Invalid,
    Unsupported,
    Active {
        id: String,
        password: String,
        otp_required: bool,
    },
}

#[derive(Deserialize)]
#[serde(tag = "result", rename_all = "snake_case")]
enum VerifiedAccount {
    Invalid,
    Unsupported,
    Active {
        role: Option<String>,
        policies: Vec<Policy>,
    },
}

#[derive(Serialize)]
struct OpenedSession {
    id: String,
    role: Option<String>,
    app_access: bool,
    admin_access: bool,
    refresh_token: String,
}

/// Register cookie-mode login behind its own first-party credential.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/account-session-login", post(login))
        .layer(DefaultBodyLimit::max(1024 * 1024))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

async fn login(
    State(workload): State<Workload>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    body: Result<Json<Login>, JsonRejection>,
) -> Result<Json<OpenedSession>, StatusCode> {
    workload.authorize(&headers)?;
    let start = Instant::now();
    let result = tokio::time::timeout(
        REQUEST_TIMEOUT,
        authenticate(&workload, peer, &headers, body),
    )
    .await
    .unwrap_or(Err(UNAVAILABLE));
    tokio::time::sleep_until(start + MINIMUM_RESPONSE_TIME).await;
    result.map(Json)
}

async fn authenticate(
    workload: &Workload,
    peer: SocketAddr,
    headers: &HeaderMap,
    body: Result<Json<Login>, JsonRejection>,
) -> Result<OpenedSession, StatusCode> {
    let Json(Login { email, password }) = body.map_err(|failure| failure.status())?;
    let password = Zeroizing::new(password);
    if email.is_empty() || email.len() > 254 || password.is_empty() {
        return Err(INVALID);
    }
    let permit = workload
        .permits
        .acquire_owned_bounded()
        .await
        .map_err(|_| UNAVAILABLE)?;
    let sqlx::types::Json(candidate) =
        sqlx::query_scalar("SELECT public.openmates_account_login_candidate($1)")
            .bind(&email)
            .fetch_one(&workload.pool)
            .await
            .map_err(|_| UNAVAILABLE)?;
    let (id, verifier, otp_required) = match candidate {
        Candidate::Active {
            id,
            password,
            otp_required,
        } => (id, Zeroizing::new(password), otp_required),
        Candidate::Invalid => return Err(INVALID),
        Candidate::Unsupported => return Err(UNAVAILABLE),
    };

    // Keep the permit with the blocking job so a disconnected caller cannot
    // leave verification running outside the workload's concurrency bound.
    let (_permit, verifier, verified) = tokio::task::spawn_blocking(move || {
        let valid = PasswordHash::new(verifier.as_str()).is_ok_and(|hash| {
            Argon2::default()
                .verify_password(password.as_bytes(), &hash)
                .is_ok()
        });
        (permit, verifier, valid)
    })
    .await
    .map_err(|_| UNAVAILABLE)?;
    if !verified || otp_required {
        return Err(INVALID);
    }

    let mut transaction = workload.pool.begin().await.map_err(|_| UNAVAILABLE)?;
    let sqlx::types::Json(account) = sqlx::query_scalar(
        "SELECT public.openmates_lock_verified_account_login($1::text::uuid, $2, $3)",
    )
    .bind(&id)
    .bind(&email)
    .bind(verifier.as_str())
    .fetch_one(&mut *transaction)
    .await
    .map_err(|_| UNAVAILABLE)?;
    let (role, policies) = match account {
        VerifiedAccount::Active { role, policies } => (role, policies),
        VerifiedAccount::Invalid => return Err(INVALID),
        VerifiedAccount::Unsupported => return Err(UNAVAILABLE),
    };
    let ip = peer.ip().to_canonical();
    let (app_access, admin_access) = effective_access(ip, &policies)?;
    let agent = headers
        .get(header::USER_AGENT)
        .and_then(|value| value.to_str().ok());
    let refresh_token = sqlx::query_scalar::<_, Option<String>>(
        "SELECT public.openmates_issue_account_login($1::text::uuid, $2, $3, $4, $5)",
    )
    .bind(&id)
    .bind(&email)
    .bind(verifier.as_str())
    .bind(ip.to_string())
    .bind(agent)
    .fetch_one(&mut *transaction)
    .await
    .map_err(|_| UNAVAILABLE)?
    .ok_or(INVALID)?;
    transaction.commit().await.map_err(|_| UNAVAILABLE)?;
    Ok(OpenedSession {
        id,
        role,
        app_access,
        admin_access,
        refresh_token,
    })
}
