//! Publish one encrypted Specification revision and its Project-scoped head.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde_json::{Value, json, value::RawValue};
use sqlx::PgPool;
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{
    REQUEST_TIMEOUT, State as Workload, chat_sync_feed::is_uuid, permits::BoundedAcquire,
    valid_owner_hash,
};

type Error = (StatusCode, Json<Value>);
const CONTENT_FIELDS: &[&str] = &[
    "content_hash",
    "project_surface_catalog_revision_id",
    "encrypted_title",
    "encrypted_summary",
    "encrypted_specification_document",
];
const WRAPPER_FIELDS: &[&str] = &[
    "key_type",
    "encrypted_specification_key",
    "hashed_project_id",
    "hashed_team_id",
    "team_key_epoch",
];

fn error(status: StatusCode, code: &str) -> Error {
    (status, Json(json!({ "error": { "code": code } })))
}

fn invalid(code: &str) -> Error {
    error(StatusCode::BAD_REQUEST, code)
}

fn unavailable() -> Error {
    error(StatusCode::INTERNAL_SERVER_ERROR, "transaction_failed")
}

fn present(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null | Value::Bool(false)) => false,
        Some(Value::String(value)) => !value.is_empty(),
        Some(Value::Number(value)) => value.as_f64() != Some(0.0),
        Some(_) => true,
    }
}

fn valid_wrappers(body: &Value) -> Result<(), Error> {
    let bad_wrapper = || invalid("invalid_key_wrappers");
    let wrappers = body
        .get("key_wrappers")
        .and_then(Value::as_array)
        .filter(|value| (1..=20).contains(&value.len()))
        .ok_or_else(bad_wrapper)?;
    let mut has_project = false;
    for wrapper in wrappers {
        let wrapper = wrapper.as_object().ok_or_else(bad_wrapper)?;
        if wrapper
            .keys()
            .any(|field| !WRAPPER_FIELDS.contains(&field.as_str()))
        {
            return Err(bad_wrapper());
        }
        let key = wrapper
            .get("encrypted_specification_key")
            .and_then(Value::as_str);
        if key.is_none_or(|key| key.is_empty() || key.encode_utf16().count() > 16384) {
            return Err(bad_wrapper());
        }
        let project = wrapper.get("hashed_project_id");
        let team = wrapper.get("hashed_team_id");
        let epoch = wrapper.get("team_key_epoch");
        match wrapper.get("key_type").and_then(Value::as_str) {
            Some("project") => {
                if project != body.get("home_project_hash") || present(team) || epoch.is_some() {
                    return Err(bad_wrapper());
                }
                has_project = true;
            }
            Some("master") => {
                if !present(body.get("hashed_user_id"))
                    || present(project)
                    || present(team)
                    || epoch.is_some()
                {
                    return Err(bad_wrapper());
                }
            }
            Some("team") => {
                let valid_epoch = epoch.and_then(Value::as_f64).is_some_and(|number| {
                    (1.0..=9_007_199_254_740_991.0).contains(&number) && number.fract() == 0.0
                });
                if !present(body.get("hashed_team_id"))
                    || team != body.get("hashed_team_id")
                    || present(project)
                    || !valid_epoch
                {
                    return Err(bad_wrapper());
                }
            }
            _ => return Err(bad_wrapper()),
        }
    }
    if !has_project {
        return Err(invalid("missing_project_key_wrapper"));
    }
    Ok(())
}

fn validate(body: &Value) -> Result<(), Error> {
    let uuid = |field| body.get(field).and_then(Value::as_str).is_some_and(is_uuid);
    let hash = |field| {
        body.get(field)
            .and_then(Value::as_str)
            .is_some_and(valid_owner_hash)
    };
    let null = |field| body.get(field).is_some_and(Value::is_null);
    let operation = body.get("operation").and_then(Value::as_str);
    if !matches!(operation, Some("create" | "revise" | "approve"))
        || !uuid("project_id")
        || !uuid("specification_id")
        || !hash("home_project_hash")
        || !hash("actor_hash")
        || !((hash("hashed_user_id") && null("hashed_team_id"))
            || (null("hashed_user_id") && hash("hashed_team_id")))
    {
        return Err(invalid("invalid_request"));
    }
    if !uuid("revision_id") {
        return Err(invalid("invalid_revision"));
    }
    if !hash("content_hash") {
        return Err(invalid("invalid_content_hash"));
    }
    if operation == Some("approve") {
        return Ok(());
    }
    for field in CONTENT_FIELDS {
        let limit = if *field == "encrypted_specification_document" {
            4 * 1024 * 1024
        } else {
            16384
        };
        if body
            .get(field)
            .and_then(Value::as_str)
            .is_none_or(|value| value.is_empty() || value.len() > limit)
        {
            return Err(invalid("invalid_revision"));
        }
    }
    if operation == Some("revise") && !uuid("base_revision_id") {
        return Err(invalid("invalid_base_revision"));
    }
    if operation == Some("create") {
        valid_wrappers(body)?;
    }
    Ok(())
}

/// Register the project/revision transaction with a Specification-only credential.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/specification-transaction", post(write))
        .layer(DefaultBodyLimit::max(1024 * 1024))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

fn transaction_error(failure: sqlx::Error) -> Error {
    if let Some(cause) = failure.as_database_error() {
        let status = match cause.code().as_deref() {
            Some("23505") => return error(StatusCode::CONFLICT, "revision_conflict"),
            Some("OM400") => StatusCode::BAD_REQUEST,
            Some("OM404") => StatusCode::NOT_FOUND,
            Some("OM409") => StatusCode::CONFLICT,
            _ => return unavailable(),
        };
        let code = cause.message();
        if code.len() <= 64
            && code
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte == b'_')
        {
            return error(status, code);
        }
    }
    unavailable()
}

async fn write(
    State(workload): State<Workload>,
    headers: HeaderMap,
    body: Result<Json<Box<RawValue>>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let Json(body) = body.map_err(|failure| {
        if failure.status() == StatusCode::PAYLOAD_TOO_LARGE {
            error(StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large")
        } else {
            invalid("invalid_request")
        }
    })?;
    let requested =
        serde_json::from_str::<Value>(body.get()).map_err(|_| invalid("invalid_request"))?;
    validate(&requested)?;
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let result = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_scalar::<_, Value>(
            "SELECT public.openmates_write_specification($1::text::json)",
        )
        .bind(body.get())
        .fetch_one(&workload.pool),
    )
    .await
    .map_err(|_| unavailable())?
    .map_err(transaction_error)?;
    Ok(Json(json!({ "data": result })))
}
