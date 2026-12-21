//! Read authoritative aggregate storage totals without returning object references.

use std::{
    collections::{BTreeMap, HashSet},
    sync::Arc,
};

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde_json::{Value, json};
use sqlx::{PgPool, types::Json as PgJson};
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, State as Workload, permits::BoundedAcquire, valid_owner_hash};

type Error = (StatusCode, Json<Value>);
const MAX_OWNERS: usize = 100;
const MAX_SAFE_INT: i64 = 9_007_199_254_740_991;

fn error(status: StatusCode, code: &str) -> Error {
    (status, Json(json!({"error": {"code": code}})))
}

fn invalid_page() -> Error {
    error(StatusCode::BAD_REQUEST, "invalid_owner_page")
}

fn unavailable() -> Error {
    error(StatusCode::INTERNAL_SERVER_ERROR, "storage_metering_failed")
}

fn incomplete() -> Error {
    error(StatusCode::CONFLICT, "storage_usage_incomplete")
}

fn valid_personal(owner: &str) -> bool {
    (1..=128).contains(&owner.len())
        && owner
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn owners(input: Option<&Value>, validate: fn(&str) -> bool) -> Result<Vec<&str>, Error> {
    let rows = match input {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(Value::Array(rows)) if rows.len() <= MAX_OWNERS => rows,
        _ => return Err(invalid_page()),
    };
    let mut seen = HashSet::with_capacity(rows.len());
    rows.iter()
        .map(|value| {
            value
                .as_str()
                .filter(|owner| validate(owner) && seen.insert(*owner))
                .ok_or_else(invalid_page)
        })
        .collect()
}

fn safe(value: i64) -> Result<i64, Error> {
    (0..=MAX_SAFE_INT)
        .contains(&value)
        .then_some(value)
        .ok_or_else(incomplete)
}

fn parse_amount(value: &str) -> Result<i64, Error> {
    safe(value.parse().map_err(|_| incomplete())?)
}

#[derive(sqlx::FromRow)]
struct Quote {
    owner_kind: String,
    owner_id: String,
    measurement_at: i64,
    categories: PgJson<BTreeMap<String, String>>,
    incomplete: bool,
}

impl Quote {
    fn response(self, legacy: bool) -> Result<Value, Error> {
        if self.incomplete || safe(self.measurement_at)? == 0 {
            return Err(incomplete());
        }
        let mut categories = BTreeMap::new();
        let mut uploads = 0;
        let mut logical = 0;
        for (category, bytes) in self.categories.0 {
            let bytes = parse_amount(&bytes)?;
            match category.as_str() {
                "legacy_uploads" => uploads = bytes,
                "chat_pages" | "chat_oversized" | "cold_chat_graphs" | "sealed_recovery"
                | "embed_versions" => {
                    logical = safe(logical + bytes)?;
                }
                _ => return Err(incomplete()),
            }
            categories.insert(category, bytes);
        }
        let policy_version = match (self.owner_kind.as_str(), legacy) {
            ("personal", true) => "legacy-upload-storage-1gb-3credits-week-v1",
            ("personal", false) => "personal-storage-1gb-3credits-week-v1",
            ("team", false) => "team-storage-1gb-3credits-week-v1",
            _ => return Err(incomplete()),
        };
        Ok(json!({
            "owner_kind": self.owner_kind, "owner_id": self.owner_id, "policy_version": policy_version,
            "source_version": if legacy { "legacy-upload-files-v1" } else { "logical-s3-v1" },
            "complete": true, "measurement_at": self.measurement_at, "categories": categories,
            "legacy_upload_bytes": uploads, "logical_s3_bytes": logical, "total_bytes": safe(uploads + logical)?,
        }))
    }
}

async fn quote(pool: &PgPool, request: &Value) -> Result<Vec<Value>, Error> {
    let users = owners(request.get("user_ids"), valid_personal)?;
    let teams = owners(request.get("team_hashes"), valid_owner_hash)?;
    let legacy = request.get("legacy_only").and_then(Value::as_bool) == Some(true);
    if legacy && !teams.is_empty() {
        return Err(error(StatusCode::BAD_REQUEST, "invalid_legacy_owner_scope"));
    }
    if users.is_empty() && teams.is_empty() {
        return Ok(Vec::new());
    }
    let columns = "owner_kind, owner_id, measurement_at, categories, incomplete";
    let rows = if legacy {
        sqlx::query_as::<_, Quote>(&format!(
            "SELECT {columns} FROM public.openmates_legacy_storage_quote($1)"
        ))
        .bind(&users)
        .fetch_all(pool)
        .await
    } else {
        sqlx::query_as::<_, Quote>(&format!(
            "SELECT {columns} FROM public.openmates_storage_quote($1, $2)"
        ))
        .bind(&users)
        .bind(&teams)
        .fetch_all(pool)
        .await
    }
    .map_err(|_| unavailable())?;
    if rows.len() != users.len() + teams.len() {
        return Err(incomplete());
    }
    rows.into_iter().map(|row| row.response(legacy)).collect()
}

#[derive(sqlx::FromRow)]
struct Breakdown {
    category: String,
    file_count: String,
    bytes_used: String,
    incomplete: bool,
}

async fn breakdown(pool: &PgPool, request: &Value) -> Result<Vec<Value>, Error> {
    let user = request
        .get("user_id")
        .and_then(Value::as_str)
        .filter(|value| valid_personal(value))
        .ok_or_else(invalid_page)?;
    let rows = sqlx::query_as::<_, Breakdown>(
        "SELECT * FROM public.openmates_storage_upload_breakdown($1)",
    )
    .bind(user)
    .fetch_all(pool)
    .await
    .map_err(|_| unavailable())?;
    let mut seen = HashSet::new();
    let mut result = Vec::with_capacity(rows.len());
    for row in rows {
        let file_count = parse_amount(&row.file_count)?;
        if row.incomplete
            || file_count == 0
            || !matches!(
                row.category.as_str(),
                "images"
                    | "videos"
                    | "audio"
                    | "pdf"
                    | "code"
                    | "docs"
                    | "sheets"
                    | "archives"
                    | "other"
            )
            || !seen.insert(row.category.clone())
        {
            return Err(incomplete());
        }
        result.push(json!({"category": row.category, "file_count": file_count, "bytes_used": parse_amount(&row.bytes_used)?}));
    }
    Ok(result)
}

async fn personal_owners(pool: &PgPool, request: &Value) -> Result<Vec<Value>, Error> {
    let after = match request.get("after_user_id") {
        None | Some(Value::Null) => "",
        Some(value) => value
            .as_str()
            .filter(|owner| owner.is_empty() || valid_personal(owner))
            .ok_or_else(invalid_page)?,
    };
    let limit = match request.get("limit") {
        None | Some(Value::Null) => MAX_OWNERS as i64,
        Some(value) => value
            .as_f64()
            .filter(|value| (1.0..=MAX_OWNERS as f64).contains(value) && value.fract() == 0.0)
            .map(|value| value as i64)
            .ok_or_else(invalid_page)?,
    };
    let users = sqlx::query_scalar::<_, String>(
        "SELECT user_id FROM public.openmates_storage_personal_owners($1, $2)",
    )
    .bind(after)
    .bind(limit)
    .fetch_all(pool)
    .await
    .map_err(|_| unavailable())?;
    Ok(users.into_iter().map(Value::String).collect())
}

/// Register the aggregate-only storage metering workload.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/storage-usage-metering", post(meter))
        .layer(DefaultBodyLimit::max(1024 * 1024))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

async fn meter(
    State(workload): State<Workload>,
    headers: HeaderMap,
    request: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let Json(request) = request.map_err(|failure| error(failure.status(), "invalid_operation"))?;
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let data = tokio::time::timeout(REQUEST_TIMEOUT, async {
        match request.get("operation").and_then(Value::as_str) {
            Some("quote") => quote(&workload.pool, &request).await,
            Some("upload_breakdown") => breakdown(&workload.pool, &request).await,
            Some("list_personal_owners") => personal_owners(&workload.pool, &request).await,
            _ => Err(error(StatusCode::BAD_REQUEST, "invalid_operation")),
        }
    })
    .await
    .map_err(|_| unavailable())??;
    Ok(Json(json!({"data": data})))
}
