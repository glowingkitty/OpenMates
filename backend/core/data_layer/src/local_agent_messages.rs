//! Stores messages of a chat answered by an agent on the user's own computer.
//!
//! Spec: projects.local-agents.regular-chat. The WebSocket handler authenticates the user and
//! checks the feature switch; this workload checks everything about the message and the chat.
//! It accepts ciphertext only, and its login may call one SQL function and nothing else, so
//! storing can never start a model call, a job or credit use.

use std::{
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::PgPool;
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{
    REQUEST_TIMEOUT, State as Workload, chat_sync_feed::is_uuid, permits::BoundedAcquire,
    valid_owner_hash,
};

type Error = (StatusCode, Json<Value>);

/// Only ids with this start are accepted, so a message of another path can never be changed here.
const ID_PREFIX: &str = "local-agent-";
const MAX_CONTENT: usize = 128_000;
/// Width of the columns for the name, category and model ciphertext.
const MAX_ATTRIBUTION: usize = 255;
const MAX_REVISION: i32 = 64;
const MAX_CLOCK_LEAD_SECONDS: u64 = 300;
/// Nonce, tag and one byte of text: the shortest ciphertext a client can make.
const MIN_CIPHERTEXT_BYTES: usize = 29;

const INVALID: &str = "invalid_local_agent_message";
const INVALID_CIPHERTEXT: &str = "invalid_local_agent_ciphertext";
const STORAGE_FAILED: &str = "local_agent_message_storage_failed";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    owner_hash: String,
    message: Message,
}

#[derive(Clone, Copy, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Role {
    User,
    Assistant,
}

/// One message as the client sends it; an unknown field (for example plain text) is refused.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Message {
    chat_id: String,
    message_id: String,
    role: Role,
    encrypted_content: String,
    encrypted_category: Option<String>,
    encrypted_model_name: Option<String>,
    encrypted_sender_name: Option<String>,
    user_message_id: Option<String>,
    created_at: i32,
    revision: i32,
}

fn refused(status: StatusCode, code: &str) -> Error {
    (status, Json(json!({"error": {"code": code}})))
}

fn valid_id(id: &str) -> bool {
    (8..=128).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

/// The non-secret mark of the key this ciphertext was made with; older formats have none.
fn key_mark(ciphertext: &str) -> Result<Option<String>, &'static str> {
    let bytes = STANDARD
        .decode(ciphertext)
        .map_err(|_| INVALID_CIPHERTEXT)?;
    if bytes.len() < MIN_CIPHERTEXT_BYTES {
        return Err(INVALID_CIPHERTEXT);
    }
    Ok(bytes
        .strip_prefix(b"OM")
        .map(|rest| rest[..4].iter().map(|byte| format!("{byte:02x}")).collect()))
}

/// Check one message and return the mark of its key.
fn validate(message: &Message, now: u64) -> Result<Option<String>, &'static str> {
    let assistant = message.role == Role::Assistant;
    let question = message.user_message_id.as_deref();
    let sent_at = u64::try_from(message.created_at).unwrap_or(0);
    if !is_uuid(&message.chat_id)
        || !valid_id(&message.message_id)
        || !message.message_id.starts_with(ID_PREFIX)
        || question.is_some_and(|id| !assistant || !valid_id(id))
        || sent_at == 0
        || sent_at > now + MAX_CLOCK_LEAD_SECONDS
        || !(1..=MAX_REVISION).contains(&message.revision)
    {
        return Err(INVALID);
    }
    if message.encrypted_content.len() > MAX_CONTENT {
        return Err(INVALID_CIPHERTEXT);
    }
    let mut mark = key_mark(&message.encrypted_content)?;
    let attribution = [
        &message.encrypted_category,
        &message.encrypted_model_name,
        &message.encrypted_sender_name,
    ];
    for value in attribution.into_iter().flatten() {
        if !assistant || value.len() > MAX_ATTRIBUTION {
            return Err(INVALID_CIPHERTEXT);
        }
        let other = key_mark(value)?;
        if mark.is_some() && other.is_some() && mark != other {
            return Err("chat_key_mismatch");
        }
        mark = mark.or(other);
    }
    Ok(mark)
}

/// Expose the one store operation behind its own token and login.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/local-agent-messages/store", post(store))
        .layer(DefaultBodyLimit::max(MAX_CONTENT + 8 * 1024))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

async fn store(
    State(workload): State<Workload>,
    headers: HeaderMap,
    request: Result<Json<Request>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| refused(status, "internal_auth_failed"))?;
    let Json(request) = request.map_err(|_| refused(StatusCode::BAD_REQUEST, INVALID))?;
    if !valid_owner_hash(&request.owner_hash) {
        return Err(refused(StatusCode::BAD_REQUEST, INVALID));
    }
    let failed = || refused(StatusCode::INTERNAL_SERVER_ERROR, STORAGE_FAILED);
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| failed())?
        .as_secs();
    let mark =
        validate(&request.message, now).map_err(|code| refused(StatusCode::BAD_REQUEST, code))?;
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| failed())?;
    let query = sqlx::query_scalar::<_, Value>(
        "SELECT public.openmates_store_local_agent_message($1, $2, $3)",
    )
    .bind(request.owner_hash)
    .bind(sqlx::types::Json(request.message))
    .bind(mark);
    let answer = tokio::time::timeout(REQUEST_TIMEOUT, query.fetch_one(&workload.pool))
        .await
        .map_err(|_| failed())?
        .map_err(|_| failed())?;
    if answer.get("code").is_some() {
        return Err((StatusCode::CONFLICT, Json(json!({"error": answer}))));
    }
    Ok(Json(answer))
}

#[cfg(test)]
#[path = "local_agent_messages_tests.rs"]
mod tests;
