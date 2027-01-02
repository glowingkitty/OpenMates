//! Team key lifecycle routes of the former embed-version-transaction extension
//! (`team-member-removal`, `team-key-rotation`). The route validates the request
//! shape exactly like `team-key-rotation.js` before any transaction; locking,
//! epoch and coverage checks run in the definer functions of migration 0066.
//! Ciphertext is stored byte for byte and never parsed (specifications/features/teams).

use std::{collections::HashSet, sync::Arc};

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde_json::{Map, Value, json};
use sqlx::PgPool;
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, State as Workload, permits::BoundedAcquire, valid_owner_hash};

type Error = (StatusCode, Json<Value>);
const MAX_EPOCH: i64 = 2_147_483_647;

fn error(status: StatusCode, code: &str) -> Error {
    (status, Json(json!({"error": {"code": code}})))
}

fn rejected(code: &str) -> Error {
    error(StatusCode::BAD_REQUEST, code)
}

fn unavailable(code: &str) -> Error {
    error(StatusCode::INTERNAL_SERVER_ERROR, code)
}

/// Map the definer functions' OMxxx SQLSTATEs to the extension's statuses and codes.
fn transaction_error(failure: sqlx::Error, fallback: &str) -> Error {
    let Some(cause) = failure.as_database_error() else {
        return unavailable(fallback);
    };
    let status = match cause.code().as_deref() {
        Some("OM400") => StatusCode::BAD_REQUEST,
        Some("OM403") => StatusCode::FORBIDDEN,
        Some("OM404") => StatusCode::NOT_FOUND,
        Some("OM409") => StatusCode::CONFLICT,
        _ => return unavailable(fallback),
    };
    let message = cause.message();
    let known = matches!(
        message,
        "team_permission_denied"
            | "team_member_not_found"
            | "team_key_epoch_conflict"
            | "team_profile_changed"
            | "invalid_team_profile_rotation"
            | "team_key_member_set_changed"
            | "team_key_project_set_changed"
    );
    if known {
        error(status, message)
    } else {
        unavailable(fallback)
    }
}

/// Register the embed-version workload routes behind their own token.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route(
            "/internal/v1/embed-version/team-member-removal",
            post(remove_member),
        )
        .route(
            "/internal/v1/embed-version/team-key-rotation",
            post(rotate_keys),
        )
        .merge(crate::embed_version_revisions::routes())
        .layer(DefaultBodyLimit::max(64 * 1024 * 1024))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

fn hash(body: &Map<String, Value>, key: &str) -> Option<String> {
    body.get(key)
        .and_then(Value::as_str)
        .filter(|value| valid_owner_hash(value))
        .map(str::to_owned)
}

/// A JSON number that is an integer within the inclusive bounds (JS `Number.isInteger`).
fn integer(body: &Map<String, Value>, key: &str, min: i64) -> Option<i64> {
    let number = body.get(key)?.as_f64()?;
    (number.fract() == 0.0 && number >= min as f64 && number <= MAX_EPOCH as f64)
        .then_some(number as i64)
}

fn units(value: &str) -> usize {
    value.encode_utf16().count()
}

fn is_omtk2(value: &str) -> bool {
    value.strip_prefix("OMTK2.").is_some_and(|rest| {
        rest.len() >= 16
            && rest
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    })
}

fn cipher(value: Option<&Value>, limit: usize) -> Option<String> {
    value
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty() && units(text) <= limit)
        .map(str::to_owned)
}

fn member_wrappers(value: Option<&Value>) -> Result<Vec<Value>, Error> {
    let invalid = || rejected("invalid_rotation_upload");
    let rows = value
        .and_then(Value::as_array)
        .filter(|rows| rows.len() <= 2000)
        .ok_or_else(invalid)?;
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let row = row.as_object().ok_or_else(invalid)?;
        let identity = hash(row, "hashed_user_id").ok_or_else(invalid)?;
        let v1 = row.get("encrypted_team_key").filter(|v| !v.is_null());
        let v2 = row.get("encrypted_team_key_v2").filter(|v| !v.is_null());
        let v1 = v1
            .map(|v| cipher(Some(v), 8192).ok_or_else(invalid))
            .transpose()?;
        let v2 = v2
            .map(|v| {
                v.as_str()
                    .filter(|text| units(text) <= 4096 && is_omtk2(text))
                    .map(str::to_owned)
                    .ok_or_else(invalid)
            })
            .transpose()?;
        if !seen.insert(identity.clone()) || (v1.is_none() && v2.is_none()) {
            return Err(invalid());
        }
        out.push(json!({
            "hashed_user_id": identity, "encrypted_team_key": v1, "encrypted_team_key_v2": v2
        }));
    }
    Ok(out)
}

fn project_wrappers(value: Option<&Value>) -> Result<Vec<Value>, Error> {
    let invalid = || rejected("invalid_rotation_upload");
    let rows = value
        .and_then(Value::as_array)
        .filter(|rows| rows.len() <= 20_000)
        .ok_or_else(invalid)?;
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let row = row.as_object().ok_or_else(invalid)?;
        let identity = hash(row, "hashed_project_id").ok_or_else(invalid)?;
        let key = cipher(row.get("encrypted_project_key"), 8192).ok_or_else(invalid)?;
        if !seen.insert(identity.clone()) {
            return Err(invalid());
        }
        out.push(json!({"hashed_project_id": identity, "encrypted_project_key": key}));
    }
    Ok(out)
}

async fn run(
    workload: &Workload,
    query: sqlx::query::QueryScalar<'_, sqlx::Postgres, Value, sqlx::postgres::PgArguments>,
    fallback: &str,
) -> Result<Json<Value>, Error> {
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable(fallback))?;
    let data = tokio::time::timeout(REQUEST_TIMEOUT, query.fetch_one(&workload.pool))
        .await
        .map_err(|_| unavailable(fallback))?
        .map_err(|failure| transaction_error(failure, fallback))?;
    Ok(Json(json!({"data": data})))
}

async fn remove_member(
    State(workload): State<Workload>,
    headers: HeaderMap,
    request: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let invalid = || rejected("invalid_team_member_removal");
    let Json(body) = request.map_err(|_| invalid())?;
    let body = body.as_object().ok_or_else(invalid)?;
    let (team, actor, target) = (
        hash(body, "team_hash").ok_or_else(invalid)?,
        hash(body, "actor_user_hash").ok_or_else(invalid)?,
        hash(body, "target_user_hash").ok_or_else(invalid)?,
    );
    let removed_at = integer(body, "removed_at", 0).ok_or_else(invalid)?;
    let query =
        sqlx::query_scalar::<_, Value>("SELECT public.openmates_remove_team_member($1,$2,$3,$4)")
            .bind(team)
            .bind(actor)
            .bind(target)
            .bind(removed_at as i32);
    run(&workload, query, "team_member_removal_failed").await
}

async fn rotate_keys(
    State(workload): State<Workload>,
    headers: HeaderMap,
    request: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let invalid = || rejected("invalid_rotation_upload");
    let Json(body) = request.map_err(|_| invalid())?;
    let body = body.as_object().ok_or_else(invalid)?;
    let team = hash(body, "team_hash").ok_or_else(invalid)?;
    let actor = hash(body, "actor_user_hash").ok_or_else(invalid)?;
    let epoch = integer(body, "team_key_epoch", 2).ok_or_else(invalid)?;
    let previous = cipher(body.get("encrypted_previous_team_keys"), 65_536).ok_or_else(invalid)?;
    let wrappers = member_wrappers(body.get("wrappers"))?;
    let projects = project_wrappers(body.get("project_key_wrappers"))?;
    let profile = body.get("profile").cloned().unwrap_or(Value::Null);
    let query = sqlx::query_scalar::<_, Value>(
        "SELECT public.openmates_apply_team_key_rotation($1,$2,$3,$4,$5,$6,$7)",
    )
    .bind(team)
    .bind(actor)
    .bind(epoch as i32)
    .bind(previous)
    .bind(Value::Array(wrappers))
    .bind(Value::Array(projects))
    .bind(profile);
    run(&workload, query, "team_key_rotation_failed").await
}
