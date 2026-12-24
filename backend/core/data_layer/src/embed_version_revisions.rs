//! Embed revision routes of the former embed-version-transaction extension: `/` (commit
//! embed revision), `/chat-diagram-revision`, `/snapshots`, `/legacy-embed-key-write` and
//! `/legacy-embed-diff-write`. Mounted on the embed-version workload token (see
//! `embed_version.rs`). Validation lives in `embed_revision_request.rs`; locks, owner and
//! Team checks, version CAS and history rows run in the definer functions of migration 0067.
//! Ciphertext is stored and returned byte for byte and never parsed.

use axum::{
    Json, Router,
    extract::{State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::{
    REQUEST_TIMEOUT, State as Workload, embed_legacy_write_request as legacy,
    embed_revision_request::{self as request, Fail},
    permits::BoundedAcquire,
};

type Error = (StatusCode, Json<Value>);
pub(crate) type Query<'q> =
    sqlx::query::QueryScalar<'q, sqlx::Postgres, Value, sqlx::postgres::PgArguments>;

pub(crate) fn error(status: StatusCode, code: &str) -> Error {
    (status, Json(json!({"error": {"code": code}})))
}

fn refused(failure: Fail) -> Error {
    error(failure.0, failure.1)
}

pub(crate) fn sha_hex(value: &str) -> String {
    Sha256::digest(value.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// Map the definer functions' OMxxx SQLSTATEs to the extension's statuses; the message is its code.
fn transaction_error(failure: sqlx::Error, fallback: &str) -> Error {
    let Some(cause) = failure.as_database_error() else {
        return error(StatusCode::INTERNAL_SERVER_ERROR, fallback);
    };
    let status = match cause.code().as_deref() {
        Some("OM400") => StatusCode::BAD_REQUEST,
        Some("OM403") => StatusCode::FORBIDDEN,
        Some("OM404") => StatusCode::NOT_FOUND,
        Some("OM409") => StatusCode::CONFLICT,
        _ => return error(StatusCode::INTERNAL_SERVER_ERROR, fallback),
    };
    let message = cause.message();
    if !message.is_empty()
        && message
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte == b'_')
    {
        error(status, message)
    } else {
        error(StatusCode::INTERNAL_SERVER_ERROR, fallback)
    }
}

pub(crate) async fn run(
    workload: &Workload,
    query: Query<'_>,
    fallback: &str,
) -> Result<Json<Value>, Error> {
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| error(StatusCode::INTERNAL_SERVER_ERROR, fallback))?;
    let data = tokio::time::timeout(REQUEST_TIMEOUT, query.fetch_one(&workload.pool))
        .await
        .map_err(|_| error(StatusCode::INTERNAL_SERVER_ERROR, fallback))?
        .map_err(|failure| transaction_error(failure, fallback))?;
    Ok(Json(json!({"data": data})))
}

/// Authenticate and take the JSON body; an unreadable body is `invalid_request`.
pub(crate) fn accept(
    workload: &Workload,
    headers: &HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Value, Error> {
    workload
        .authorize(headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    body.map(|Json(value)| value)
        .map_err(|_| error(StatusCode::BAD_REQUEST, "invalid_request"))
}

/// Routes merged into the embed-version router.
pub(crate) fn routes() -> Router<Workload> {
    Router::new()
        .route("/internal/v1/embed-version/commit", post(commit))
        .route(
            "/internal/v1/embed-version/chat-diagram-revision",
            post(diagram),
        )
        .route("/internal/v1/embed-version/snapshots", post(snapshot))
        .route(
            "/internal/v1/embed-version/legacy-embed-key-write",
            post(key_write),
        )
        .route(
            "/internal/v1/embed-version/legacy-embed-diff-write",
            post(diff_write),
        )
        .route(
            "/internal/v1/embed-version/legacy-embed-write",
            post(legacy_write),
        )
        .merge(crate::embed_archive::routes())
}

async fn commit(
    State(workload): State<Workload>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    let raw = accept(&workload, &headers, body)?;
    let normalized = request::commit_request(&raw, &sha_hex).map_err(refused)?;
    let canonical = request::stable_json(&normalized);
    let query =
        sqlx::query_scalar::<_, Value>("SELECT public.openmates_commit_embed_revision($1, $2)")
            .bind(normalized)
            .bind(canonical);
    run(&workload, query, "transaction_failed").await
}

async fn diagram(
    State(workload): State<Workload>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    let raw = accept(&workload, &headers, body)?;
    let normalized = request::diagram_request(&raw).map_err(refused)?;
    let canonical = request::stable_json(&normalized);
    let query = sqlx::query_scalar::<_, Value>(
        "SELECT public.openmates_commit_chat_diagram_revision($1, $2)",
    )
    .bind(normalized)
    .bind(canonical);
    run(&workload, query, "transaction_failed").await
}

async fn snapshot(
    State(workload): State<Workload>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    let raw = accept(&workload, &headers, body)?;
    let input = request::snapshot_request(&raw).map_err(refused)?;
    let query = sqlx::query_scalar::<_, Value>(
        "SELECT public.openmates_publish_embed_snapshot($1,$2,$3,$4,$5,$6,$7,$8)",
    )
    .bind(input.embed)
    .bind(input.version as i32)
    .bind(input.expected as i32)
    .bind(input.cipher)
    .bind(input.operation)
    .bind(input.actor)
    .bind(input.project)
    .bind(input.team);
    run(&workload, query, "snapshot_transaction_failed").await
}

async fn key_write(
    State(workload): State<Workload>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    let raw = accept(&workload, &headers, body)?;
    let input = request::key_request(&raw, &sha_hex).map_err(refused)?;
    let query = sqlx::query_scalar::<_, Value>(
        "SELECT public.openmates_write_legacy_embed_key($1,$2,$3,$4,$5,$6,$7)",
    )
    .bind(input.embed)
    .bind(input.actor)
    .bind(input.hashed_embed)
    .bind(input.key_type)
    .bind(input.hashed_chat)
    .bind(input.key)
    .bind(input.created as i32);
    run(&workload, query, "key_transaction_failed").await
}

async fn legacy_write(
    State(workload): State<Workload>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    let raw = accept(&workload, &headers, body)?;
    let input = legacy::legacy_write_request(&raw, &sha_hex).map_err(refused)?;
    let query = sqlx::query_scalar::<_, Value>(
        "SELECT public.openmates_write_legacy_embed($1,$2,$3,$4,$5,$6,$7,$8)",
    )
    .bind(input.embed)
    .bind(input.actor)
    .bind(input.payload)
    .bind(input.bundle)
    .bind(input.enrichment)
    .bind(input.precondition)
    .bind(input.binding)
    .bind(input.refresh);
    run(&workload, query, "transaction_failed").await
}

async fn diff_write(
    State(workload): State<Workload>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    let raw = accept(&workload, &headers, body)?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs() as i64)
        .map_err(|_| {
            error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "history_transaction_failed",
            )
        })?;
    let input = request::diff_request(&raw, now).map_err(refused)?;
    let query = sqlx::query_scalar::<_, Value>(
        "SELECT public.openmates_write_legacy_embed_diff($1,$2,$3,$4,$5,$6,$7,$8)",
    )
    .bind(input.embed)
    .bind(input.actor)
    .bind(input.version as i32)
    .bind(input.snapshot)
    .bind(input.patch)
    .bind(input.created as i32)
    .bind(input.created_given)
    .bind(input.canonical);
    run(&workload, query, "history_transaction_failed").await
}
