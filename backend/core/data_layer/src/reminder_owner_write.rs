//! Owner-authorized reminder changes from settings and cancellation.
//! Vault data stays opaque. Ownership and the caller's expected state are checked at write time.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use sqlx::{PgPool, QueryBuilder, types::Json as SqlJson};
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, authorize, postgres::database_error, valid_owner_hash};

const ASSIGNMENTS: [(&str, &str); 8] = [
    ("trigger_at", "trigger_at = patch.trigger_at"),
    ("timezone", "timezone = patch.timezone"),
    (
        "encrypted_prompt",
        "encrypted_prompt = patch.encrypted_prompt",
    ),
    (
        "encrypted_new_chat_title",
        "encrypted_new_chat_title = patch.encrypted_new_chat_title",
    ),
    ("target_type", "target_type = patch.target_type"),
    ("response_type", "response_type = patch.response_type"),
    ("repeat_config", "repeat_config = patch.repeat_config"),
    ("status", "status = patch.status"),
];

#[derive(Clone)]
struct Writer {
    pool: PgPool,
    token: Arc<Zeroizing<String>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    id: String,
    owner_hash: String,
    expected_status: Option<String>,
    patch: Patch,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Patch {
    #[serde(skip_serializing_if = "Option::is_none")]
    trigger_at: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    timezone: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    encrypted_prompt: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    encrypted_new_chat_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    target_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    response_type: Option<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    repeat_config: Option<Option<Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<String>,
}

fn present<'de, D, T>(value: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(value).map(Some)
}

#[derive(Serialize)]
struct Outcome {
    updated: u64,
}

/// Register owner edits with independently scoped credentials.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/reminders/update-owner", post(update))
        .layer(DefaultBodyLimit::max(2 * 1024 * 1024))
        .with_state(Writer {
            pool,
            token: Arc::new(token),
        })
}

async fn update(
    State(writer): State<Writer>,
    headers: HeaderMap,
    body: Result<Json<Request>, JsonRejection>,
) -> Result<Json<Outcome>, StatusCode> {
    authorize(&headers, &writer.token)?;
    let Json(request) = body.map_err(|rejection| rejection.status())?;
    if !valid_owner_hash(&request.owner_hash)
        || request
            .patch
            .status
            .as_deref()
            .is_some_and(|status| status != "cancelled")
    {
        return Err(StatusCode::UNPROCESSABLE_ENTITY);
    }

    let patch =
        serde_json::to_value(request.patch).map_err(|_| StatusCode::UNPROCESSABLE_ENTITY)?;
    let assignments: Vec<_> = ASSIGNMENTS
        .iter()
        .filter_map(|(field, assignment)| patch.get(*field).map(|_| *assignment))
        .collect();
    if assignments.is_empty() {
        return Err(StatusCode::UNPROCESSABLE_ENTITY);
    }

    // Constant assignments and bound data let the writer leave omitted columns untouched.
    let mut query = QueryBuilder::new("UPDATE public.reminders AS stored SET ");
    query
        .push(assignments.join(", "))
        .push(" FROM jsonb_populate_record(NULL::public.reminders, ")
        .push_bind(SqlJson(patch))
        .push(") AS patch WHERE stored.id = ")
        .push_bind(request.id)
        .push("::uuid AND stored.hashed_user_id = ")
        .push_bind(request.owner_hash);
    if let Some(status) = request.expected_status {
        query.push(" AND stored.status = ").push_bind(status);
    }

    let result = tokio::time::timeout(REQUEST_TIMEOUT, query.build().execute(&writer.pool))
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
        .map_err(database_error)?;
    Ok(Json(Outcome {
        updated: result.rows_affected(),
    }))
}
