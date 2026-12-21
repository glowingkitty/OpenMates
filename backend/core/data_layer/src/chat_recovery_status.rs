//! Owner-bound status checks for committed turns and pending encrypted recovery.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde_json::{Value, json};
use sqlx::PgPool;
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, State as Workload, chat_sync_feed::is_uuid, permits::BoundedAcquire};

const PENDING: &str = "
    SELECT EXISTS (SELECT 1 FROM public.chat_recovery_outputs
      WHERE hashed_user_id = $1 AND target_chat_id = $2::text::uuid AND state IN ('PREPARING','PENDING')
        AND deleted_at IS NULL)
    OR EXISTS (SELECT 1 FROM public.chat_completion_recovery_jobs
      WHERE hashed_user_id = $1 AND chat_id = $2::text::uuid AND state IN ('AVAILABLE','LEASED')
        AND invalidated_at IS NULL)
    OR EXISTS (SELECT 1 FROM public.chat_turn_preflights
      WHERE hashed_user_id = $1 AND chat_id = $2::text::uuid AND state = 'RUNNING'
        AND deletion_invalidated_at IS NULL)";

const FINISHED: &str = "
    WITH selected AS (
      SELECT id, state, turn_id, inference_task_id
      FROM public.chat_turn_preflights
      WHERE hashed_user_id = $1 AND chat_id = $2::text::uuid AND user_message_id = $3
        AND state IN ('TERMINAL','CONSUMED') AND deletion_invalidated_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM public.chat_recovery_chat_deletion_fences WHERE id = $2::text::uuid)
      ORDER BY prepared_at DESC, id DESC LIMIT 1
    )
    SELECT jsonb_build_object(
      'finished', true, 'state', selected.state, 'preflight_id', selected.id,
      'turn_id', selected.turn_id, 'inference_task_id', selected.inference_task_id,
      'assistant_message_id', job.assistant_message_id,
      'committed_messages_v', chat.messages_v,
      'recovery_job', CASE WHEN job.id IS NULL THEN NULL
        ELSE jsonb_build_object('job_id', job.id, 'state', job.state) END)
    FROM selected
    LEFT JOIN public.chats AS chat ON chat.id = $2::text::uuid
      AND (chat.hashed_user_id = $1 OR chat.hashed_team_id IS NOT NULL)
    LEFT JOIN LATERAL (
      SELECT id, assistant_message_id, state FROM public.chat_completion_recovery_jobs
      WHERE preflight_id = selected.id AND state = 'TERMINAL' AND invalidated_at IS NULL
      ORDER BY id DESC LIMIT 1
    ) AS job ON true";

type Error = (StatusCode, Json<Value>);

fn error(status: StatusCode, code: &'static str) -> Error {
    (status, Json(json!({ "error": { "code": code } })))
}

fn unavailable() -> Error {
    error(StatusCode::INTERNAL_SERVER_ERROR, "transaction_failed")
}

/// Scope credentials to recovery-status checks. No sealed payload is selected.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/chat-recovery-status/{operation}", post(read))
        .layer(DefaultBodyLimit::max(2048))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

async fn read(
    State(workload): State<Workload>,
    headers: HeaderMap,
    Path(operation): Path<String>,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let (keys, chat_key, invalid_chat) = match operation.as_str() {
        "has_pending_chat_outputs" => (
            &["protocol_version", "hashed_user_id", "target_chat_id"][..],
            "target_chat_id",
            "invalid_target_chat_id",
        ),
        "get_finished_turn" => (
            &[
                "protocol_version",
                "hashed_user_id",
                "chat_id",
                "user_message_id",
            ][..],
            "chat_id",
            "invalid_chat",
        ),
        _ => return Err(error(StatusCode::BAD_REQUEST, "unsupported_operation")),
    };
    let invalid = || error(StatusCode::BAD_REQUEST, "invalid_request");
    let Json(body) = body.map_err(|_| invalid())?;
    let body = body.as_object().ok_or_else(invalid)?;
    if body.keys().any(|key| !keys.contains(&key.as_str())) {
        return Err(invalid());
    }
    if body.get("protocol_version").and_then(Value::as_f64) != Some(1.0) {
        return Err(error(
            StatusCode::UPGRADE_REQUIRED,
            "client_update_required",
        ));
    }
    let string = |key, max, code| {
        body.get(key)
            .and_then(Value::as_str)
            .filter(|value| (1..=max).contains(&value.len()))
            .ok_or_else(|| error(StatusCode::BAD_REQUEST, code))
    };
    let owner = string("hashed_user_id", 64, "invalid_owner")?;
    let chat = string(chat_key, 36, invalid_chat)?;
    if !is_uuid(chat)
        || chat.bytes().any(|byte| byte.is_ascii_uppercase())
        || !matches!(chat.as_bytes()[14], b'1'..=b'8')
        || !matches!(chat.as_bytes()[19], b'8' | b'9' | b'a' | b'b')
    {
        return Err(error(StatusCode::BAD_REQUEST, invalid_chat));
    }
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let data = tokio::time::timeout(REQUEST_TIMEOUT, async {
        if operation == "has_pending_chat_outputs" {
            let pending = sqlx::query_scalar::<_, bool>(PENDING)
                .bind(owner)
                .bind(chat)
                .fetch_one(&workload.pool)
                .await
                .map_err(|_| unavailable())?;
            Ok(json!({ "has_pending": pending }))
        } else {
            let message = string("user_message_id", 255, "invalid_message")?;
            let result = sqlx::query_scalar::<_, Value>(FINISHED)
                .bind(owner)
                .bind(chat)
                .bind(message)
                .fetch_optional(&workload.pool)
                .await
                .map_err(|_| unavailable())?;
            Ok(result.unwrap_or_else(|| json!({ "finished": false })))
        }
    })
    .await
    .map_err(|_| unavailable())??;
    Ok(Json(json!({ "data": data })))
}
