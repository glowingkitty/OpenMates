//! Embed version archive routes of the former embed-version-transaction extension:
//! `archive-prepare`, `archive-retire`, `archive-copy`, `archive-activate`, `archive-prune`.
//! Mounted on the embed-version workload token. Validation mirrors `operations.js`
//! (`exactFields`, `boundedString`, `hexDigest`, `safeInteger`, the object-key scope);
//! locks, fences and the archive state machine run in migration 0106's definer function.

use axum::{
    Json, Router,
    extract::{Path, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde_json::{Map, Value, json};

use crate::{
    State as Workload,
    embed_version_revisions::{accept, error, run, sha_hex},
};

type Error = (StatusCode, Json<Value>);

const MAX_SAFE: i64 = 2_147_483_646;

/// Routes merged into the embed-version router.
pub(crate) fn routes() -> Router<Workload> {
    Router::new().route("/internal/v1/embed-version/{operation}", post(transition))
}

fn bad(code: &str) -> Error {
    error(StatusCode::BAD_REQUEST, code)
}

fn bounded<'a>(body: &'a Map<String, Value>, key: &str, code: &str, max: usize) -> Result<&'a str, Error> {
    body.get(key)
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty() && text.len() <= max)
        .ok_or_else(|| bad(code))
}

fn digest<'a>(body: &'a Map<String, Value>, key: &str, code: &str) -> Result<&'a str, Error> {
    let text = bounded(body, key, code, 64)?;
    if text.len() == 64 && text.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        Ok(text)
    } else {
        Err(bad(code))
    }
}

/// Validate one archive request and return the normalized object for SQL.
///
/// Errors carry the extension's codes (`invalid_request`, `invalid_row_id`, ...).
pub(crate) fn validate(operation: &str, raw: &Value) -> Result<Value, Error> {
    let (allowed, required): (&[&str], &[&str]) = match operation {
        "archive-prepare" => (
            &["row_id", "embed_id", "version_number", "source_checksum", "archive_object_key"],
            &["row_id", "embed_id", "version_number", "source_checksum", "archive_object_key"],
        ),
        "archive-retire" => (
            &["row_id", "embed_id", "version_number", "archive_object_key"],
            &["row_id", "embed_id", "version_number", "archive_object_key"],
        ),
        "archive-copy" => (
            &["row_id", "embed_id", "version_number", "source_checksum", "archive_object_key", "archive_regions"],
            &["row_id", "embed_id", "version_number", "source_checksum", "archive_object_key", "archive_regions"],
        ),
        "archive-activate" | "archive-prune" => (
            &["row_id", "embed_id", "version_number", "source_checksum"],
            &["row_id", "embed_id", "version_number", "source_checksum"],
        ),
        _ => return Err(error(StatusCode::NOT_FOUND, "unknown_operation")),
    };
    let body = raw.as_object().ok_or_else(|| bad("invalid_request"))?;
    if body.keys().any(|key| !allowed.contains(&key.as_str()))
        || required.iter().any(|key| !body.contains_key(*key))
    {
        return Err(bad("invalid_request"));
    }
    let row_id = bounded(body, "row_id", "invalid_row_id", 512)?;
    let embed_id = bounded(body, "embed_id", "invalid_embed_id", 512)?;
    let version = body
        .get("version_number")
        .and_then(Value::as_f64)
        .filter(|n| n.fract() == 0.0 && *n >= 0.0 && *n <= MAX_SAFE as f64)
        .ok_or_else(|| bad("invalid_version"))? as i64;
    let mut out = json!({"row_id": row_id, "embed_id": embed_id, "version_number": version});
    if required.contains(&"source_checksum") {
        out["source_checksum"] = json!(digest(body, "source_checksum", "invalid_checksum")?);
    }
    if required.contains(&"archive_object_key") {
        let key = bounded(body, "archive_object_key", "invalid_object_key", 1024)?;
        if operation == "archive-prepare" {
            let checksum = out["source_checksum"].as_str().unwrap_or_default();
            let scope = format!("embed-versions/{}/{version}/{checksum}.json", sha_hex(embed_id));
            if key != scope {
                return Err(bad("invalid_archive_object_scope"));
            }
        }
        out["archive_object_key"] = json!(key);
    }
    if operation == "archive-copy" {
        let regions = body
            .get("archive_regions")
            .and_then(Value::as_array)
            .filter(|list| {
                !list.is_empty()
                    && list.iter().all(|r| r.as_str().is_some_and(|t| !t.is_empty() && t.len() <= 128))
            })
            .ok_or_else(|| bad("invalid_archive_regions"))?;
        out["archive_regions"] = Value::Array(regions.clone());
    }
    Ok(out)
}

async fn transition(
    State(workload): State<Workload>,
    headers: HeaderMap,
    Path(operation): Path<String>,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    let raw = accept(&workload, &headers, body)?;
    let normalized = validate(&operation, &raw)?;
    let query = sqlx::query_scalar::<_, Value>("SELECT public.openmates_embed_archive_transition($1, $2)")
        .bind(operation)
        .bind(normalized);
    run(&workload, query, "archive_transition_failed").await
}

#[cfg(test)]
#[path = "embed_archive_tests.rs"]
mod tests;
