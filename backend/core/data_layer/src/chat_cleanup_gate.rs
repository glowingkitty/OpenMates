//! Disqualify empty-call cleanup before an authorized chat or Project mutation.
//! Other voice transitions remain in the Directus recovery extension. Both paths
//! share account and chat advisory locks and check the same durable fences.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
};
use serde::Deserialize;
use serde_json::json;
use sqlx::{PgConnection, PgPool};
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, State as WorkloadState, valid_owner_hash};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    protocol_version: u32,
    hashed_user_id: String,
    chat_id: Option<String>,
    hashed_chat_id: Option<String>,
    mode: String,
}

type Failure = (StatusCode, &'static str);
const DATABASE: Failure = (StatusCode::SERVICE_UNAVAILABLE, "transaction_failed");
const NOT_FOUND: Failure = (StatusCode::NOT_FOUND, "chat_not_found");

/// Register the disqualification operation with independent credentials.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/chat-cleanup/disqualify", post(disqualify))
        .layer(DefaultBodyLimit::max(4096))
        .with_state(WorkloadState {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(1)),
        })
}

fn canonical_chat_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    bytes.len() == 36
        && matches!(bytes[14], b'1'..=b'8')
        && matches!(bytes[19], b'8' | b'9' | b'a' | b'b')
        && bytes.iter().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                *byte == b'-'
            } else {
                matches!(byte, b'0'..=b'9' | b'a'..=b'f')
            }
        })
}

fn validate(request: &Request) -> Result<(), Failure> {
    if request.protocol_version != 1 {
        return Err((StatusCode::UPGRADE_REQUIRED, "client_update_required"));
    }
    if !valid_owner_hash(&request.hashed_user_id) {
        return Err((StatusCode::BAD_REQUEST, "invalid_owner_hash"));
    }
    if request
        .chat_id
        .as_deref()
        .is_some_and(|id| !canonical_chat_id(id))
    {
        return Err((StatusCode::BAD_REQUEST, "invalid_chat_id"));
    }
    if request
        .hashed_chat_id
        .as_deref()
        .is_some_and(|hash| !valid_owner_hash(hash))
    {
        return Err((StatusCode::BAD_REQUEST, "invalid_chat_hash"));
    }
    if request.chat_id.is_some() == request.hashed_chat_id.is_some() {
        return Err((StatusCode::BAD_REQUEST, "invalid_cleanup_scope"));
    }
    if request.mode != "disqualify" {
        return Err((StatusCode::BAD_REQUEST, "invalid_cleanup_mode"));
    }
    Ok(())
}

async fn disqualify(
    State(state): State<WorkloadState>,
    headers: HeaderMap,
    body: Result<Json<Request>, JsonRejection>,
) -> Response {
    let result = async {
        state
            .authorize(&headers)
            .map_err(|status| (status, "internal_auth_failed"))?;
        let Json(request) = body.map_err(|_| (StatusCode::BAD_REQUEST, "invalid_request"))?;
        validate(&request)?;
        tokio::time::timeout(REQUEST_TIMEOUT, async {
            let _permit = state.permits.acquire().await.map_err(|_| DATABASE)?;
            let mut transaction = state.pool.begin().await.map_err(|_| DATABASE)?;
            let changed = mark(&mut transaction, request).await?;
            transaction.commit().await.map_err(|_| DATABASE)?;
            Ok(changed)
        })
        .await
        .map_err(|_| DATABASE)?
    }
    .await;
    match result {
        Ok(changed) => Json(json!({"data": {"disqualified": changed}})).into_response(),
        Err((status, code)) => (status, Json(json!({"error": {"code": code}}))).into_response(),
    }
}

async fn lock(connection: &mut PgConnection, key: String) -> Result<(), Failure> {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(key)
        .execute(connection)
        .await
        .map_err(|_| DATABASE)?;
    Ok(())
}

async fn mark(connection: &mut PgConnection, request: Request) -> Result<bool, Failure> {
    let owner = request.hashed_user_id;
    lock(connection, format!("account-recovery:{owner}")).await?;
    let fenced = sqlx::query_scalar(
        "SELECT EXISTS (
        SELECT 1 FROM public.chat_recovery_account_fences WHERE id = $1
    )",
    )
    .bind(&owner)
    .fetch_one(&mut *connection)
    .await
    .map_err(|_| DATABASE)?;
    if fenced {
        return Err((StatusCode::CONFLICT, "account_recovery_fenced"));
    }

    let chat_hash: String = if let Some(chat_id) = request.chat_id {
        lock(connection, format!("chat-recovery-delete:{chat_id}")).await?;
        let deleted = sqlx::query_scalar(
            "SELECT EXISTS (
            SELECT 1 FROM public.chat_recovery_chat_deletion_fences WHERE id = $1::uuid
        )",
        )
        .bind(&chat_id)
        .fetch_one(&mut *connection)
        .await
        .map_err(|_| DATABASE)?;
        if deleted {
            return Err(NOT_FOUND);
        }
        let scope: Option<String> =
            sqlx::query_scalar("SELECT public.openmates_lock_chat_cleanup_scope($1::uuid, $2)")
                .bind(&chat_id)
                .bind(&owner)
                .fetch_one(&mut *connection)
                .await
                .map_err(|_| DATABASE)?;
        match scope.as_deref() {
            Some("shared") => return Ok(false),
            Some("foreign") => return Err(NOT_FOUND),
            Some("personal") | None => {}
            Some(_) => return Err(DATABASE),
        }
        sqlx::query_scalar("SELECT encode(sha256(convert_to($1, 'UTF8')), 'hex')")
            .bind(chat_id)
            .fetch_one(&mut *connection)
            .await
            .map_err(|_| DATABASE)?
    } else {
        request.hashed_chat_id.ok_or(DATABASE)?
    };

    let changed = sqlx::query(
        "INSERT INTO public.chat_call_cleanup_candidates (id, hashed_user_id, state, created_at)
         VALUES ($1, $2, 'DISQUALIFIED', clock_timestamp())
         ON CONFLICT (id) DO UPDATE SET state = 'DISQUALIFIED'
         WHERE chat_call_cleanup_candidates.hashed_user_id = $2
           AND chat_call_cleanup_candidates.state IS DISTINCT FROM 'FENCED'",
    )
    .bind(chat_hash)
    .bind(owner)
    .execute(connection)
    .await
    .map_err(|_| DATABASE)?;
    if changed.rows_affected() != 1 {
        return Err(NOT_FOUND);
    }
    Ok(true)
}
