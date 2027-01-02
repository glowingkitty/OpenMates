//! Resolve an API-verified access identity or an existing active static token.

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

use crate::{REQUEST_TIMEOUT, State as Workload, chat_sync_feed::is_uuid, permits::BoundedAcquire};

#[derive(Deserialize)]
#[serde(tag = "credential", rename_all = "snake_case", deny_unknown_fields)]
enum Request {
    Signed {
        account_id: Option<String>,
        share_id: Option<String>,
        session_token: Option<String>,
    },
    Static {
        token: String,
    },
}

/// Register identity-only access behind its own internal credential.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/account-access-identity", post(resolve))
        .layer(DefaultBodyLimit::max(2048))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

async fn resolve(
    State(workload): State<Workload>,
    headers: HeaderMap,
    request: Result<Json<Request>, JsonRejection>,
) -> Result<Json<Value>, StatusCode> {
    workload.authorize(&headers)?;
    let Json(request) = request.map_err(|_| StatusCode::BAD_REQUEST)?;
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let identity = tokio::time::timeout(REQUEST_TIMEOUT, load_identity(&workload.pool, request))
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)??;
    Ok(Json(json!({"data": identity})))
}

async fn load_identity(pool: &PgPool, request: Request) -> Result<Value, StatusCode> {
    let result = match request {
        Request::Signed {
            account_id,
            share_id,
            session_token,
        } => {
            let session = session_token.map(Zeroizing::new);
            if (account_id.is_none() && share_id.is_none())
                || account_id.as_deref().is_some_and(|id| !is_uuid(id))
                || share_id.as_deref().is_some_and(|id| !is_uuid(id))
                || session
                    .as_ref()
                    .is_some_and(|token| !(1..=64).contains(&token.len()))
            {
                return Err(StatusCode::UNAUTHORIZED);
            }
            sqlx::query_scalar::<_, Option<Value>>(
                "SELECT public.openmates_resolve_signed_access_identity($1::text::uuid, $2::text::uuid, $3)",
            ).bind(account_id).bind(share_id).bind(session.as_ref().map(|value| value.as_str()))
                .fetch_one(pool).await
        }
        Request::Static { token } => {
            let token = Zeroizing::new(token);
            if !(1..=255).contains(&token.len()) {
                return Err(StatusCode::UNAUTHORIZED);
            }
            sqlx::query_scalar::<_, Option<Value>>(
                "SELECT public.openmates_resolve_static_access_identity($1)",
            )
            .bind(token.as_str())
            .fetch_one(pool)
            .await
        }
    };
    result
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
        .ok_or(StatusCode::UNAUTHORIZED)
}
