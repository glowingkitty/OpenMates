//! Chat message archive transactions (feature.chat-archive): claim, copy, verify, activate and
//! prune client-encrypted message segments, plus the archive mutation and Team transfer
//! operations. Mirrors every operation of the `chat-archive-transaction` Directus extension
//! except `hot_message_window` / `hot_message_timeline` (see `chat_message_window`). All
//! checks, locks and error codes live in `openmates_chat_archive_transaction`; this module
//! authorizes the caller, bounds the request and forwards the body together with the process
//! settings the extension read from its environment. Ciphertext is never inspected here.
//! Spec: architecture.storage.

use std::{
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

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

use crate::{State as Workload, permits::BoundedAcquire};

type Error = (StatusCode, Json<Value>);

/// Archive transactions scan and lock up to a page of rows, so they get more time than reads.
const ARCHIVE_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_BODY_BYTES: usize = 4 * 1024 * 1024;
const OPERATIONS: &[&str] = &[
    "transfer_chat_to_team",
    "policy_candidates",
    "progress_candidates",
    "checkpoint_candidates",
    "resolve_chat_hashes",
    "lookup_message",
    "window_locators",
    "claim_segment",
    "source_page",
    "prepare_page",
    "publish_page",
    "verify_segment",
    "record_reader_verification",
    "activate_segment",
    "prune_page",
    "finish_pruning",
    "lookup_mutation_page",
    "abort_unpublished_page",
    "restore_and_retire_page",
];

fn error(status: StatusCode, code: &str) -> Error {
    (status, Json(json!({"error": {"code": code}})))
}

fn failed() -> Error {
    error(
        StatusCode::INTERNAL_SERVER_ERROR,
        "archive_transaction_failed",
    )
}

fn positive(name: &str, fallback: i64) -> Option<i64> {
    let value = match std::env::var(name) {
        Ok(text) => text.trim().parse::<i64>().ok()?,
        Err(_) => fallback,
    };
    (value > 0 && value <= 9_007_199_254_740_991).then_some(value)
}

/// Mirrors `limits()` of warm-policy.js: `None` when any warm limit is invalid.
fn warm_policy() -> Value {
    let recent_main = positive("CHAT_WARM_RECENT_MAIN_COUNT", 10);
    let messages = positive("CHAT_WARM_MESSAGES_PER_CHAT", 100);
    let bytes = positive("CHAT_WARM_ENCRYPTED_BYTES_PER_CHAT", 2 * 1024 * 1024);
    let inactive_days = positive("CHAT_WARM_INACTIVE_DAYS", 30);
    match (recent_main, messages, bytes, inactive_days) {
        (Some(recent_main), Some(messages), Some(bytes), Some(inactive_days)) if messages < 101 => {
            json!({"recent_main": recent_main, "messages": messages, "bytes": bytes, "inactive_days": inactive_days})
        }
        _ => Value::Null,
    }
}

/// Mirrors `teamArchiveFinancialReady` of team-storage-readiness.js for a Team-owned chat.
fn team_ready() -> bool {
    let var = |name: &str| std::env::var(name).ok();
    if var("OPENMATES_DEPLOYMENT_MODE").as_deref() == Some("self_host")
        && var("OPENMATES_CLOUD_OVERLAY_ENABLED").as_deref() != Some("true")
        && var("OPENMATES_CLOUD_OVERLAY_PACKAGE").as_deref() != Some("OpenMatesCloud")
    {
        return true;
    }
    var("TEAM_STORAGE_BILLING_ENABLED").as_deref() == Some("1")
}

fn settings() -> Result<Value, Error> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| failed())?
        .as_secs();
    Ok(json!({"now": now, "team_ready": team_ready(), "policy": warm_policy()}))
}

fn transaction_error(failure: sqlx::Error) -> Error {
    let Some(cause) = failure.as_database_error() else {
        return failed();
    };
    let status = match cause.code().as_deref() {
        Some("OM400") => StatusCode::BAD_REQUEST,
        Some("OM404") => StatusCode::NOT_FOUND,
        Some("OM409") => StatusCode::CONFLICT,
        _ => return failed(),
    };
    let code = cause.message();
    if code.is_empty()
        || !code
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte == b'_')
    {
        return failed();
    }
    error(status, code)
}

/// Expose only the archive transaction operations to the archive workload.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/chat-archive/{operation}", post(transaction))
        .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

async fn transaction(
    State(workload): State<Workload>,
    Path(operation): Path<String>,
    headers: HeaderMap,
    request: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    if !OPERATIONS.contains(&operation.as_str()) {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "unsupported_archive_operation",
        ));
    }
    let Json(body) = request.map_err(|_| error(StatusCode::BAD_REQUEST, "invalid_request"))?;
    if !body.is_object() {
        return Err(error(StatusCode::BAD_REQUEST, "invalid_request"));
    }
    let settings = settings()?;
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| failed())?;
    let query = sqlx::query_scalar::<_, Value>(
        "SELECT public.openmates_chat_archive_transaction($1,$2,$3)",
    )
    .bind(operation)
    .bind(body)
    .bind(settings);
    let data = tokio::time::timeout(ARCHIVE_TIMEOUT, query.fetch_one(&workload.pool))
        .await
        .map_err(|_| failed())?
        .map_err(transaction_error)?;
    Ok(Json(json!({"data": data})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_operation_is_listed_once() {
        let mut seen = std::collections::HashSet::new();
        assert!(OPERATIONS.iter().all(|operation| seen.insert(*operation)));
        assert_eq!(OPERATIONS.len(), 19);
    }

    #[test]
    fn invalid_warm_limits_disable_the_policy() {
        assert!(positive("OM_ARCHIVE_TEST_UNSET_LIMIT", 5) == Some(5));
        assert!(positive("OM_ARCHIVE_TEST_UNSET_LIMIT", 0).is_none());
    }
}
