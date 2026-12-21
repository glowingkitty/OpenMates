//! Owner-bound workflow authoring receipts and undo input records.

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

use crate::{REQUEST_TIMEOUT, State as Workload, permits::BoundedAcquire, valid_owner_hash};

type Error = (StatusCode, Json<Value>);

fn error(status: StatusCode, code: &'static str) -> Error {
    (status, Json(json!({"error": {"code": code}})))
}

fn unavailable() -> Error {
    error(StatusCode::INTERNAL_SERVER_ERROR, "transaction_failed")
}

/// Expose only the receipt and operation reads to the workflow repository.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/workflow-authoring/{kind}", post(handle))
        .layer(DefaultBodyLimit::max(4096))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

fn identity(value: &Value) -> Result<(&str, &str, Option<&Value>), Error> {
    let invalid = || error(StatusCode::BAD_REQUEST, "invalid_request");
    let owner = value
        .get("owner_hash")
        .and_then(Value::as_str)
        .ok_or_else(invalid)?;
    let operation = value
        .get("operation_id")
        .and_then(Value::as_str)
        .ok_or_else(invalid)?;
    let request_hash = value.get("request_hash");
    if !owner
        .strip_prefix("user_sha256:")
        .is_some_and(valid_owner_hash)
        || operation.is_empty()
        || operation.len() > 160
        || !operation
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._:-".contains(&byte))
        || request_hash.is_some_and(|hash| {
            !hash
                .as_str()
                .and_then(|text| text.strip_prefix("sha256:"))
                .is_some_and(valid_owner_hash)
        })
    {
        return Err(invalid());
    }
    Ok((owner, operation, request_hash))
}

async fn handle(
    State(workload): State<Workload>,
    headers: HeaderMap,
    Path(kind): Path<String>,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let is_receipt = match kind.as_str() {
        "receipt" => true,
        "operation" => false,
        _ => return Err(error(StatusCode::NOT_FOUND, "unknown_operation")),
    };
    let Json(body) = body.map_err(|_| error(StatusCode::BAD_REQUEST, "invalid_request"))?;
    let (owner, operation, request_hash) = identity(&body)?;
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let data = tokio::time::timeout(
        REQUEST_TIMEOUT,
        read(&workload.pool, owner, operation, request_hash, is_receipt),
    )
    .await
    .map_err(|_| unavailable())??;
    Ok(Json(json!({"data": data})))
}

async fn read(
    pool: &PgPool,
    owner: &str,
    operation: &str,
    request_hash: Option<&Value>,
    is_receipt: bool,
) -> Result<Value, Error> {
    let stored = sqlx::query_scalar::<_, Value>(
        "SELECT jsonb_build_object('operation_id', operation_id, 'owner_hash', hashed_user_id,
                                  'request_hash', request_hash, 'outcomes', outcomes_json)
         FROM public.workflow_authoring_operations
         WHERE operation_id = $1 LIMIT 1",
    )
    .bind(operation)
    .fetch_optional(pool)
    .await
    .map_err(|_| unavailable())?;
    let Some(mut stored) = stored else {
        return Ok(json!({"found": false}));
    };
    let owner_matches = stored["owner_hash"].as_str() == Some(owner);
    if is_receipt && (!owner_matches || stored.get("request_hash") != request_hash) {
        return Err(error(StatusCode::CONFLICT, "operation_conflict"));
    }
    if !owner_matches {
        return Ok(json!({"found": false}));
    }
    if let Some(encoded) = stored["outcomes"].as_str() {
        stored["outcomes"] = serde_json::from_str(encoded).map_err(|_| unavailable())?;
    }
    stored["found"] = Value::Bool(true);
    if !is_receipt {
        stored["mutations"] = sqlx::query_scalar::<_, Value>(
            "SELECT COALESCE(jsonb_agg(to_jsonb(mutation) ORDER BY created_at ASC), '[]'::jsonb)
             FROM public.workflow_input_mutations AS mutation
             WHERE operation_id = $1 AND hashed_user_id = $2",
        )
        .bind(operation)
        .bind(owner)
        .fetch_one(pool)
        .await
        .map_err(|_| unavailable())?;
    }
    Ok(stored)
}
