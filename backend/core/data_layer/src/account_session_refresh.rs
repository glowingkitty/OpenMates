//! Rotate a first-party account's existing cookie-mode session.

use std::{
    net::{IpAddr, SocketAddr},
    sync::Arc,
};

use axum::{
    Json, Router,
    extract::{ConnectInfo, DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, State as Workload, account_ip_policy, permits::BoundedAcquire};

#[derive(Deserialize)]
struct Refresh {
    refresh_token: String,
}

#[derive(Deserialize)]
#[serde(tag = "result", rename_all = "snake_case")]
enum Account {
    Invalid,
    Suspended,
    Unsupported,
    Active {
        id: String,
        role: Option<String>,
        policies: Vec<Policy>,
    },
}

#[derive(Deserialize)]
pub(crate) struct Policy {
    app_access: bool,
    admin_access: bool,
    ip_access: Option<String>,
}

#[derive(Serialize)]
struct Rotation {
    id: String,
    role: Option<String>,
    app_access: bool,
    admin_access: bool,
    refresh_token: String,
}

/// Register session rotation behind a refresh-only service credential.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/account-session-refresh", post(refresh))
        .layer(DefaultBodyLimit::max(2048))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

/// Apply the pinned provider's role and user application permissions for this peer.
pub(crate) fn effective_access(
    ip: IpAddr,
    policies: &[Policy],
) -> Result<(bool, bool), StatusCode> {
    let mut app_access = false;
    for policy in policies {
        if let Some(restrictions) = policy
            .ip_access
            .as_deref()
            .filter(|value| !value.is_empty())
        {
            let mut can_visit = false;
            for pattern in restrictions
                .split(',')
                .map(str::trim)
                .filter(|pattern| !pattern.is_empty())
            {
                if account_ip_policy::matches(ip, pattern)
                    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
                {
                    can_visit = true;
                    break;
                }
            }
            if !can_visit {
                continue;
            }
        }
        if policy.admin_access {
            return Ok((true, true));
        }
        app_access |= policy.app_access;
    }
    Ok((app_access, false))
}

async fn refresh(
    State(workload): State<Workload>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    body: Result<Json<Refresh>, JsonRejection>,
) -> Result<Json<Rotation>, StatusCode> {
    workload.authorize(&headers)?;
    let Json(body) = body.map_err(|_| StatusCode::BAD_REQUEST)?;
    let credential = Zeroizing::new(body.refresh_token);
    if credential.is_empty() || credential.len() > 64 {
        return Err(StatusCode::UNAUTHORIZED);
    }
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    tokio::time::timeout(
        REQUEST_TIMEOUT,
        rotate(&workload.pool, peer.ip(), credential.as_str()),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map(Json)
}

async fn rotate(pool: &PgPool, peer: IpAddr, credential: &str) -> Result<Rotation, StatusCode> {
    let unavailable = |_| StatusCode::SERVICE_UNAVAILABLE;
    let mut transaction = pool.begin().await.map_err(unavailable)?;
    let sqlx::types::Json(account) =
        sqlx::query_scalar("SELECT public.openmates_lock_account_refresh($1)")
            .bind(credential)
            .fetch_one(&mut *transaction)
            .await
            .map_err(unavailable)?;
    let (id, role, policies) = match account {
        Account::Active { id, role, policies } => (id, role, policies),
        Account::Unsupported => return Err(StatusCode::SERVICE_UNAVAILABLE),
        Account::Invalid | Account::Suspended => {
            transaction.commit().await.map_err(unavailable)?;
            return Err(StatusCode::UNAUTHORIZED);
        }
    };
    let (app_access, admin_access) = effective_access(peer, &policies)?;
    let refresh_token = sqlx::query_scalar::<_, Option<String>>(
        "SELECT public.openmates_rotate_account_refresh($1, $2::text::uuid)",
    )
    .bind(credential)
    .bind(&id)
    .fetch_one(&mut *transaction)
    .await
    .map_err(unavailable)?
    .ok_or(StatusCode::UNAUTHORIZED)?;
    transaction.commit().await.map_err(unavailable)?;
    Ok(Rotation {
        id,
        role,
        app_access,
        admin_access,
        refresh_token,
    })
}
