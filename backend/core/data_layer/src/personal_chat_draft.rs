//! Register the immutable personal chat key shell before voice bootstrap.
//! The recovery lock order and cleanup candidate rules are shared with Directus
//! during rollout. The SQL role can compare a key without returning it.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{FromRow, PgConnection, PgPool};
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{
    REQUEST_TIMEOUT, State as WorkloadState,
    chat_cleanup_gate::{
        DATABASE, Failure, NOT_FOUND, canonical_chat_id, cleanup_chat_hash, require_live_account,
        require_live_chat,
    },
    valid_owner_hash,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Draft {
    protocol_version: Option<Value>,
    hashed_user_id: String,
    chat_id: String,
    encrypted_chat_key: String,
    created_at: i32,
    cleanup_attempt_id: Option<String>,
}

#[derive(Serialize)]
struct Receipt {
    chat_id: String,
    created: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    cleanup_attempt_id: Option<String>,
}

#[derive(FromRow)]
struct Candidate {
    hashed_user_id: String,
    attempt_id: Option<String>,
    state: String,
}

/// Register one private draft command with a separate database role and credential.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/personal-chat-draft/register", post(register))
        .layer(DefaultBodyLimit::max(128 * 1024))
        .with_state(WorkloadState {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(1)),
        })
}

fn validate(draft: &Draft) -> Result<(), Failure> {
    if draft.protocol_version.as_ref().and_then(Value::as_f64) != Some(1.0) {
        return Err((StatusCode::UPGRADE_REQUIRED, "client_update_required"));
    }
    if !valid_owner_hash(&draft.hashed_user_id) {
        return Err((StatusCode::BAD_REQUEST, "invalid_owner_hash"));
    }
    if !canonical_chat_id(&draft.chat_id) {
        return Err((StatusCode::BAD_REQUEST, "invalid_chat_id"));
    }
    if draft.encrypted_chat_key.is_empty() || draft.encrypted_chat_key.len() > 16_384 {
        return Err((StatusCode::BAD_REQUEST, "invalid_wrapped_chat_key"));
    }
    if draft.created_at < 0 {
        return Err((StatusCode::BAD_REQUEST, "invalid_chat_timestamp"));
    }
    if draft
        .cleanup_attempt_id
        .as_deref()
        .is_some_and(|id| !canonical_chat_id(id))
    {
        return Err((StatusCode::BAD_REQUEST, "invalid_cleanup_attempt"));
    }
    Ok(())
}

async fn register(
    State(state): State<WorkloadState>,
    headers: HeaderMap,
    body: Result<Json<Draft>, JsonRejection>,
) -> Response {
    let result = async {
        state
            .authorize(&headers)
            .map_err(|status| (status, "internal_auth_failed"))?;
        let Json(draft) = body.map_err(|_| (StatusCode::BAD_REQUEST, "invalid_request"))?;
        validate(&draft)?;
        tokio::time::timeout(REQUEST_TIMEOUT, async {
            let _permit = state.permits.acquire().await.map_err(|_| DATABASE)?;
            let mut transaction = state.pool.begin().await.map_err(|_| DATABASE)?;
            let receipt = write(&mut transaction, draft).await?;
            transaction.commit().await.map_err(|_| DATABASE)?;
            Ok(receipt)
        })
        .await
        .map_err(|_| DATABASE)?
    }
    .await;
    match result {
        Ok(receipt) => Json(json!({"data": receipt})).into_response(),
        Err((status, code)) => (status, Json(json!({"error": {"code": code}}))).into_response(),
    }
}

async fn write(connection: &mut PgConnection, draft: Draft) -> Result<Receipt, Failure> {
    require_live_account(connection, &draft.hashed_user_id).await?;
    require_live_chat(connection, &draft.chat_id).await?;
    let scope: Option<String> =
        sqlx::query_scalar("SELECT public.openmates_lock_personal_draft($1::uuid, $2, $3)")
            .bind(&draft.chat_id)
            .bind(&draft.hashed_user_id)
            .bind(&draft.encrypted_chat_key)
            .fetch_one(&mut *connection)
            .await
            .map_err(|_| DATABASE)?;
    let created = match scope.as_deref() {
        Some("same") => false,
        Some("denied") => return Err(NOT_FOUND),
        Some("mismatch") => return Err((StatusCode::CONFLICT, "immutable_chat_key_mismatch")),
        Some(_) => return Err(DATABASE),
        None => {
            insert_chat(connection, &draft).await?;
            true
        }
    };
    let chat_hash = cleanup_chat_hash(connection, &draft.chat_id).await?;
    let eligible = update_candidate(connection, &draft, &chat_hash, created).await?;
    Ok(Receipt {
        chat_id: draft.chat_id,
        created,
        cleanup_attempt_id: if eligible {
            draft.cleanup_attempt_id
        } else {
            None
        },
    })
}

async fn insert_chat(connection: &mut PgConnection, draft: &Draft) -> Result<(), Failure> {
    sqlx::query(
        "WITH time AS (SELECT floor(extract(epoch FROM statement_timestamp()))::integer AS seconds)
         INSERT INTO public.chats
           (id, hashed_user_id, hashed_team_id, encrypted_chat_key, created_at, updated_at, messages_v,
            title_v, metadata_v, last_message_timestamp, last_edited_overall_timestamp, unread_count,
            pinned, is_private, is_shared, chat_visibility, participant_user_hashes, participant_key_envelopes,
            parent_id, is_sub_chat, budget_limit, budget_spent, share_with_community, share_pii, share_highlights)
         SELECT $1::uuid, $2, NULL, $3, $4, seconds, 0, 0, 0, NULL, seconds, 0,
                 false, true, false, NULL, NULL, NULL, NULL, false, NULL, 0, false, false, true FROM time",
    ).bind(&draft.chat_id).bind(&draft.hashed_user_id).bind(&draft.encrypted_chat_key).bind(draft.created_at)
    .execute(connection).await.map_err(|_| DATABASE)?;
    Ok(())
}

async fn update_candidate(
    connection: &mut PgConnection,
    draft: &Draft,
    chat_hash: &str,
    created: bool,
) -> Result<bool, Failure> {
    let candidate = sqlx::query_as::<_, Candidate>(
        "SELECT hashed_user_id, attempt_id::text AS attempt_id, state
           FROM public.chat_call_cleanup_candidates WHERE id = $1 FOR UPDATE",
    )
    .bind(chat_hash)
    .fetch_optional(&mut *connection)
    .await
    .map_err(|_| DATABASE)?;
    if let Some(candidate) = candidate {
        let eligible = !created
            && candidate.hashed_user_id == draft.hashed_user_id
            && draft.cleanup_attempt_id.is_some()
            && candidate.attempt_id == draft.cleanup_attempt_id
            && candidate.state == "CANDIDATE";
        if !created && !eligible && candidate.state != "FENCED" {
            sqlx::query("UPDATE public.chat_call_cleanup_candidates SET state = 'DISQUALIFIED' WHERE id = $1")
                .bind(chat_hash).execute(connection).await.map_err(|_| DATABASE)?;
        }
        return Ok(eligible);
    }
    if !created || draft.cleanup_attempt_id.is_none() {
        return Ok(false);
    }
    // A previous draft admission is a permanent exclusion even if it has no ciphertext.
    let has_draft: bool = sqlx::query_scalar(
        "SELECT EXISTS (
        SELECT 1 FROM public.drafts WHERE chat_id = $1
    )",
    )
    .bind(&draft.chat_id)
    .fetch_one(&mut *connection)
    .await
    .map_err(|_| DATABASE)?;
    if has_draft {
        return Ok(false);
    }
    sqlx::query(
        "INSERT INTO public.chat_call_cleanup_candidates
        (id, hashed_user_id, attempt_id, state, created_at)
        VALUES ($1, $2, $3::uuid, 'CANDIDATE', clock_timestamp())",
    )
    .bind(chat_hash)
    .bind(&draft.hashed_user_id)
    .bind(&draft.cleanup_attempt_id)
    .execute(connection)
    .await
    .map_err(|_| DATABASE)?;
    Ok(true)
}
