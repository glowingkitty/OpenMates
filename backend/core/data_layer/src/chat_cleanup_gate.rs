//! Persist one empty-call cleanup transition for an authorized chat or Project.
//! Rust and the legacy recovery extension share advisory lock identities, lock
//! order and durable fences. Call admission and cleanup claims remain separate.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Value, json};
use sqlx::{FromRow, PgConnection, PgPool};
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, State as WorkloadState, valid_owner_hash};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    protocol_version: Option<Value>,
    hashed_user_id: String,
    chat_id: Option<String>,
    hashed_chat_id: Option<String>,
    mode: String,
    cleanup_attempt_id: Option<String>,
    call_id: Option<String>,
    #[serde(default, deserialize_with = "supplied_value")]
    ready_exposed: Option<Value>,
}

fn supplied_value<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(deserializer).map(Some)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    Disqualify,
    Start,
    Finish,
}

#[derive(Serialize)]
#[serde(untagged)]
enum Outcome {
    Disqualified { disqualified: bool },
    Eligible { eligible: bool },
}

#[derive(FromRow)]
struct Candidate {
    hashed_user_id: String,
    attempt_id: Option<String>,
    call_id: Option<String>,
    state: String,
}

/// The legacy recovery protocol's status and stable failure code.
pub(crate) type Failure = (StatusCode, &'static str);
/// Sanitize database failures without exposing identifiers or query text.
pub(crate) const DATABASE: Failure = (StatusCode::SERVICE_UNAVAILABLE, "transaction_failed");
/// Hide absent, deleted and inaccessible chats behind the same response.
pub(crate) const NOT_FOUND: Failure = (StatusCode::NOT_FOUND, "chat_not_found");

/// Register cleanup transitions with an independent credential and database role.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/chat-cleanup/update", post(update))
        .layer(DefaultBodyLimit::max(4096))
        .with_state(WorkloadState {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(1)),
        })
}

/// Match the recovery protocol's canonical lowercase UUIDs.
pub(crate) fn canonical_chat_id(id: &str) -> bool {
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

fn validate(request: &Request) -> Result<Mode, Failure> {
    if request.protocol_version.as_ref().and_then(Value::as_f64) != Some(1.0) {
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
    if request.chat_id.is_some() == request.hashed_chat_id.is_some()
        || (request.chat_id.is_none() && request.mode != "disqualify")
    {
        return Err((StatusCode::BAD_REQUEST, "invalid_cleanup_scope"));
    }
    let mode = match request.mode.as_str() {
        "disqualify" => Mode::Disqualify,
        "start" => Mode::Start,
        "finish" => Mode::Finish,
        _ => return Err((StatusCode::BAD_REQUEST, "invalid_cleanup_mode")),
    };
    if request
        .ready_exposed
        .as_ref()
        .is_some_and(|value| mode != Mode::Finish || !value.is_boolean())
    {
        return Err((StatusCode::BAD_REQUEST, "invalid_ready_exposure_proof"));
    }
    if request
        .cleanup_attempt_id
        .as_deref()
        .is_some_and(|id| !canonical_chat_id(id))
    {
        return Err((StatusCode::BAD_REQUEST, "invalid_cleanup_attempt"));
    }
    if request.call_id.as_deref().is_some_and(|id| {
        id.len() != 32
            || !id
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
    }) {
        return Err((StatusCode::BAD_REQUEST, "invalid_call_id"));
    }
    Ok(mode)
}

async fn update(
    State(state): State<WorkloadState>,
    headers: HeaderMap,
    body: Result<Json<Request>, JsonRejection>,
) -> Response {
    let result = async {
        state
            .authorize(&headers)
            .map_err(|status| (status, "internal_auth_failed"))?;
        let Json(request) = body.map_err(|_| (StatusCode::BAD_REQUEST, "invalid_request"))?;
        let mode = validate(&request)?;
        tokio::time::timeout(REQUEST_TIMEOUT, async {
            let _permit = state.permits.acquire().await.map_err(|_| DATABASE)?;
            let mut transaction = state.pool.begin().await.map_err(|_| DATABASE)?;
            let outcome = transition(&mut transaction, request, mode).await?;
            transaction.commit().await.map_err(|_| DATABASE)?;
            Ok(outcome)
        })
        .await
        .map_err(|_| DATABASE)?
    }
    .await;
    match result {
        Ok(outcome) => Json(json!({"data": outcome})).into_response(),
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

/// Lock the actor before inspecting the account fence or taking a chat lock.
pub(crate) async fn require_live_account(
    connection: &mut PgConnection,
    owner: &str,
) -> Result<(), Failure> {
    lock(connection, format!("account-recovery:{owner}")).await?;
    let fenced = sqlx::query_scalar(
        "SELECT EXISTS (
        SELECT 1 FROM public.chat_recovery_account_fences WHERE id = $1
    )",
    )
    .bind(owner)
    .fetch_one(&mut *connection)
    .await
    .map_err(|_| DATABASE)?;
    if fenced {
        return Err((StatusCode::CONFLICT, "account_recovery_fenced"));
    }
    Ok(())
}

/// Lock the chat identity after the actor and reject deletion fences, even for an absent row.
pub(crate) async fn require_live_chat(
    connection: &mut PgConnection,
    chat_id: &str,
) -> Result<(), Failure> {
    lock(connection, format!("chat-recovery-delete:{chat_id}")).await?;
    let deleted = sqlx::query_scalar(
        "SELECT EXISTS (
            SELECT 1 FROM public.chat_recovery_chat_deletion_fences WHERE id = $1::uuid
        )",
    )
    .bind(chat_id)
    .fetch_one(connection)
    .await
    .map_err(|_| DATABASE)?;
    if deleted {
        return Err(NOT_FOUND);
    }
    Ok(())
}

/// Read the same SHA-256 identity that the legacy extension uses for a cleanup candidate.
pub(crate) async fn cleanup_chat_hash(
    connection: &mut PgConnection,
    chat_id: &str,
) -> Result<String, Failure> {
    sqlx::query_scalar("SELECT encode(sha256(convert_to($1, 'UTF8')), 'hex')")
        .bind(chat_id)
        .fetch_one(connection)
        .await
        .map_err(|_| DATABASE)
}

async fn transition(
    connection: &mut PgConnection,
    request: Request,
    mode: Mode,
) -> Result<Outcome, Failure> {
    let owner = &request.hashed_user_id;
    require_live_account(connection, owner).await?;

    let chat_hash: String = if let Some(chat_id) = &request.chat_id {
        require_live_chat(connection, chat_id).await?;
        let scope: Option<String> =
            sqlx::query_scalar("SELECT public.openmates_lock_chat_cleanup_scope($1::uuid, $2)")
                .bind(chat_id)
                .bind(owner)
                .fetch_one(&mut *connection)
                .await
                .map_err(|_| DATABASE)?;
        match scope.as_deref() {
            Some("shared") if mode == Mode::Disqualify => {
                return Ok(Outcome::Disqualified {
                    disqualified: false,
                });
            }
            Some("foreign" | "shared") => return Err(NOT_FOUND),
            Some("personal") | None => {}
            Some(_) => return Err(DATABASE),
        }
        cleanup_chat_hash(connection, chat_id).await?
    } else {
        request.hashed_chat_id.clone().ok_or(DATABASE)?
    };

    if mode != Mode::Disqualify {
        return advance_call(connection, &chat_hash, &request, mode).await;
    }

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
    Ok(Outcome::Disqualified { disqualified: true })
}

async fn advance_call(
    connection: &mut PgConnection,
    chat_hash: &str,
    request: &Request,
    mode: Mode,
) -> Result<Outcome, Failure> {
    let candidate = sqlx::query_as::<_, Candidate>(
        "SELECT hashed_user_id, attempt_id::text AS attempt_id, call_id, state
           FROM public.chat_call_cleanup_candidates WHERE id = $1 FOR UPDATE",
    )
    .bind(chat_hash)
    .fetch_optional(&mut *connection)
    .await
    .map_err(|_| DATABASE)?;
    let Some(candidate) = candidate else {
        return Ok(Outcome::Eligible { eligible: false });
    };
    if candidate.hashed_user_id != request.hashed_user_id || candidate.state == "FENCED" {
        return Err(NOT_FOUND);
    }
    if candidate.state == "DISQUALIFIED" {
        return Ok(Outcome::Eligible { eligible: false });
    }

    let correct_binding = request.cleanup_attempt_id.is_some()
        && request.cleanup_attempt_id == candidate.attempt_id
        && request.call_id.is_some();
    let state_matches = match mode {
        Mode::Start => candidate.state == "CANDIDATE",
        Mode::Finish => candidate.state == "RUNNING" && request.call_id == candidate.call_id,
        Mode::Disqualify => false,
    };
    if !correct_binding || !state_matches {
        sqlx::query(
            "UPDATE public.chat_call_cleanup_candidates SET state = 'DISQUALIFIED'
             WHERE id = $1 AND hashed_user_id = $2",
        )
        .bind(chat_hash)
        .bind(&request.hashed_user_id)
        .execute(connection)
        .await
        .map_err(|_| DATABASE)?;
        return Ok(Outcome::Eligible { eligible: false });
    }
    // Missing proof retains the possibly exposed ID. Only an explicit false
    // from the authorized voice caller clears a matched running call ID.
    let unready = request.ready_exposed.as_ref().and_then(Value::as_bool) == Some(false);
    let (state, call_id) = match (mode, unready) {
        (Mode::Start, _) => ("RUNNING", request.call_id.as_deref()),
        (Mode::Finish, true) => ("FINISHED_UNREADY", None),
        (Mode::Finish, false) => ("FINISHED", request.call_id.as_deref()),
        _ => return Err(DATABASE),
    };
    sqlx::query(
        "UPDATE public.chat_call_cleanup_candidates SET state = $3, call_id = $4
         WHERE id = $1 AND hashed_user_id = $2",
    )
    .bind(chat_hash)
    .bind(&request.hashed_user_id)
    .bind(state)
    .bind(call_id)
    .execute(connection)
    .await
    .map_err(|_| DATABASE)?;
    Ok(Outcome::Eligible { eligible: true })
}
