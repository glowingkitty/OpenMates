//! Persist queue transitions through the Rust data layer for the chat send queue.
//! The legacy recovery transaction and this route share the same rows,
//! revision fences, and ciphertext commitments (specifications/features/chats).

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

use crate::{
    REQUEST_TIMEOUT, State as Workload, chat_sync_feed::is_uuid, permits::BoundedAcquire,
    valid_owner_hash,
};

type Error = (StatusCode, Json<Value>);
const SCOPE: &[&str] = &[
    "protocol_version",
    "chat_id",
    "message_id",
    "hashed_user_id",
    "hashed_team_id",
    "queue_revision",
];
const PENDING: &str = "mark_queued_message_pending";
const PAUSED: &str = "mark_queued_message_paused";
const STARTED: &str = "mark_queued_message_started";
const RESTORE: &str = "restore_queued_message_pending";

fn error(status: StatusCode, code: &str) -> Error {
    (status, Json(json!({"error": {"code": code}})))
}

fn invalid(code: &str) -> Error {
    error(StatusCode::BAD_REQUEST, code)
}

fn unavailable() -> Error {
    error(StatusCode::INTERNAL_SERVER_ERROR, "transaction_failed")
}

fn transaction_error(failure: sqlx::Error) -> Error {
    let Some(cause) = failure.as_database_error() else {
        return unavailable();
    };
    match (cause.code().as_deref(), cause.message()) {
        (Some("OM404"), "chat_not_found") => error(StatusCode::NOT_FOUND, "chat_not_found"),
        (
            Some("OM409"),
            code @ ("queued_pause_conflict"
            | "queued_pending_conflict"
            | "queued_outbox_hold_conflict"
            | "queued_dispatch_conflict"
            | "queued_recovery_consume_conflict"
            | "queued_recovery_outbox_conflict"
            | "queued_recovery_restore_conflict"),
        ) => error(StatusCode::CONFLICT, code),
        (Some("OM400"), "invalid_request") => invalid("invalid_request"),
        _ => unavailable(),
    }
}

fn validate(operation: &str, body: &Value) -> Result<(), Error> {
    let options: &[&str] = match operation {
        PENDING => &["queue_mode", "recovery_preflight_id", "recovery_task_id"],
        PAUSED => &["reason", "queue_mode"],
        STARTED | RESTORE => &[
            "task_id",
            "mode",
            "recovery_preflight_id",
            "recovery_task_id",
            "expected_inference_commitment",
        ],
        _ => return Err(invalid("unsupported_operation")),
    };
    let fields = body.as_object().ok_or_else(|| invalid("invalid_request"))?;
    if fields
        .keys()
        .any(|key| !SCOPE.contains(&key.as_str()) && !options.contains(&key.as_str()))
    {
        return Err(invalid("invalid_request"));
    }
    if body["protocol_version"].as_f64() != Some(1.0) {
        return Err(error(
            StatusCode::UPGRADE_REQUIRED,
            "client_update_required",
        ));
    }
    let string = |field, limit, code| {
        body[field]
            .as_str()
            .filter(|value| (1..=limit).contains(&value.len()))
            .ok_or_else(|| invalid(code))
    };
    let uuid = |field, code| {
        let value = string(field, 36, code)?;
        if !is_uuid(value)
            || value.bytes().any(|byte| byte.is_ascii_uppercase())
            || !matches!(value.as_bytes()[14], b'1'..=b'8')
            || !matches!(value.as_bytes()[19], b'8' | b'9' | b'a' | b'b')
        {
            return Err(invalid(code));
        }
        Ok(())
    };
    let hash = |field, code| {
        if !valid_owner_hash(string(field, 64, code)?) {
            return Err(invalid(code));
        }
        Ok(())
    };
    uuid("chat_id", "invalid_chat_id")?;
    string("message_id", 255, "invalid_message_id")?;
    hash("hashed_user_id", "invalid_owner_hash")?;
    if !body["hashed_team_id"].is_null() {
        hash("hashed_team_id", "invalid_team_hash")?;
    }
    if !body["queue_revision"]
        .as_f64()
        .is_some_and(|value| (1.0..=f64::from(i32::MAX)).contains(&value) && value.fract() == 0.0)
    {
        return Err(invalid("invalid_queue_revision"));
    }
    let starts_or_restores = matches!(operation, STARTED | RESTORE);
    if starts_or_restores {
        string("task_id", 255, "invalid_task_id")?;
    }
    if operation == PAUSED
        && !matches!(
            body["reason"].as_str(),
            Some("queue_lost" | "dispatch_failed" | "queued_status_unavailable")
        )
    {
        return Err(invalid("invalid_pause_reason"));
    }
    let mode_field = if starts_or_restores {
        "mode"
    } else {
        "queue_mode"
    };
    if !(matches!(body[mode_field].as_str(), Some("steer" | "follow_up"))
        || operation == PAUSED && body[mode_field].is_null())
    {
        return Err(invalid("invalid_queue_mode"));
    }
    let preflight = !body["recovery_preflight_id"].is_null();
    let task = !body["recovery_task_id"].is_null();
    if preflight {
        uuid("recovery_preflight_id", "invalid_recovery_preflight_id")?;
    }
    if task {
        uuid("recovery_task_id", "invalid_recovery_task_id")?;
    }
    if preflight != task {
        return Err(invalid("invalid_recovery_binding"));
    }
    if starts_or_restores {
        let commitment = !body["expected_inference_commitment"].is_null();
        if commitment {
            hash(
                "expected_inference_commitment",
                "invalid_inference_commitment",
            )?;
        }
        if preflight != commitment {
            return Err(invalid("invalid_recovery_commitment"));
        }
    }
    Ok(())
}

/// Expose only queue dispatch transitions to the queue workload.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route(
            "/internal/v1/chat-queue-dispatch/{operation}",
            post(dispatch),
        )
        .layer(DefaultBodyLimit::max(2048))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

async fn dispatch(
    State(workload): State<Workload>,
    Path(operation): Path<String>,
    headers: HeaderMap,
    request: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let Json(body) = request.map_err(|_| invalid("invalid_request"))?;
    validate(&operation, &body)?;
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let query =
        sqlx::query_scalar::<_, Value>("SELECT public.openmates_write_chat_queue_dispatch($1,$2)")
            .bind(operation)
            .bind(body);
    let data = tokio::time::timeout(REQUEST_TIMEOUT, query.fetch_one(&workload.pool))
        .await
        .map_err(|_| unavailable())?
        .map_err(transaction_error)?;
    Ok(Json(json!({"data": data})))
}
