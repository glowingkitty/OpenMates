//! Private typed-UUID continuation for API-authorized chat and embed scopes.

use std::{collections::HashSet, sync::Arc};

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde::Serialize;
use serde_json::{Map, Value, json};
use sqlx::{PgPool, Postgres, postgres::PgArguments, query::QueryScalar};
use tokio::sync::Semaphore;
use tokio_stream::StreamExt;
use zeroize::Zeroizing;

use crate::{
    REQUEST_TIMEOUT, State as Workload, chat_sync_feed::is_uuid, permits::BoundedAcquire,
    valid_owner_hash,
};

const EMBEDS: &str = "id,embed_id,hashed_embed_id,hashed_chat_id,hashed_message_id,hashed_task_id,encrypted_type,status,hashed_user_id,app_id,skill_id,hashed_team_id,workspace_origin,root_embed_id,is_private,is_shared,shared_with_users,embed_ids,encrypted_content,encrypted_text_preview,parent_embed_id,version_number,encrypted_diff,file_path,content_hash,encryption_mode,vault_key_id,created_at,updated_at";
const KEYS: &str = "id,hashed_embed_id,key_type,hashed_chat_id,hashed_project_id,hashed_team_id,encrypted_embed_key,hashed_user_id,created_at";
const MAX_BYTES: usize = 256 * 1024 * 1024;
type Error = (StatusCode, Json<Value>);
type Sql<'a> = QueryScalar<'a, Postgres, Value, PgArguments>;

fn error(status: StatusCode, code: &'static str) -> Error {
    (status, Json(json!({ "error": { "code": code } })))
}

fn invalid() -> Error {
    error(StatusCode::BAD_REQUEST, "invalid_scoped_read")
}

fn unavailable() -> Error {
    error(StatusCode::INTERNAL_SERVER_ERROR, "scoped_read_failed")
}

/// Register one independently authenticated continuation reader.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/embed-scoped-read", post(read))
        .layer(DefaultBodyLimit::max(16 * 1024))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

struct Page<'a>(&'a Map<String, Value>);

#[derive(Serialize)]
struct Response {
    data: Vec<Value>,
}

impl<'a> Page<'a> {
    fn fields(&self, required: &[&str], optional: &[&str]) -> Result<(), Error> {
        if required.iter().all(|key| self.0.contains_key(*key))
            && self.0.keys().all(|key| {
                key == "operation"
                    || required.contains(&key.as_str())
                    || optional.contains(&key.as_str())
            })
        {
            Ok(())
        } else {
            Err(invalid())
        }
    }

    fn hash(&self, key: &str) -> Result<&'a str, Error> {
        self.0
            .get(key)
            .and_then(Value::as_str)
            .filter(|hash| valid_owner_hash(hash))
            .ok_or_else(invalid)
    }

    fn uuid(&self, key: &str) -> Result<&'a str, Error> {
        self.0
            .get(key)
            .and_then(Value::as_str)
            .filter(|id| is_uuid(id) && !id.bytes().any(|byte| byte.is_ascii_uppercase()))
            .ok_or_else(invalid)
    }

    fn integer(&self, key: &str, bounds: std::ops::RangeInclusive<i32>) -> Result<i32, Error> {
        self.0
            .get(key)
            .and_then(Value::as_f64)
            .filter(|number| {
                (f64::from(*bounds.start())..=f64::from(*bounds.end())).contains(number)
                    && number.fract() == 0.0
            })
            .map(|number| number as i32)
            .ok_or_else(invalid)
    }

    fn limit(&self, fallback: i32, maximum: i32) -> Result<i32, Error> {
        if self.0.contains_key("limit") {
            self.integer("limit", 2..=maximum)
        } else {
            Ok(fallback)
        }
    }

    fn hashes(&self, max: usize) -> Result<Vec<&'a str>, Error> {
        let selected = self
            .0
            .get("hashed_embed_ids")
            .and_then(Value::as_array)
            .filter(|items| (1..=max).contains(&items.len()))
            .ok_or_else(invalid)?;
        let mut seen = HashSet::with_capacity(selected.len());
        selected
            .iter()
            .map(|value| {
                value
                    .as_str()
                    .filter(|hash| valid_owner_hash(hash) && seen.insert(*hash))
                    .ok_or_else(invalid)
            })
            .collect()
    }
}

async fn read(
    State(workload): State<Workload>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Response>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let Json(body) = body.map_err(|_| invalid())?;
    let page = Page(body.as_object().ok_or_else(invalid)?);
    let operation = page
        .0
        .get("operation")
        .and_then(Value::as_str)
        .ok_or_else(invalid)?;
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let rows = tokio::time::timeout(REQUEST_TIMEOUT, query(&workload.pool, &page, operation))
        .await
        .map_err(|_| unavailable())??;
    Ok(Json(Response { data: rows }))
}

async fn query(pool: &PgPool, page: &Page<'_>, operation: &str) -> Result<Vec<Value>, Error> {
    match operation {
        "embed_window" => {
            page.fields(
                &["hashed_chat_id", "before_created_at", "before_id"],
                &["limit"],
            )?;
            let statement = format!(
                "SELECT to_jsonb(row) FROM (SELECT {EMBEDS} FROM public.embeds
                WHERE hashed_chat_id = $1 AND (created_at, id) < ($2, $3::text::uuid)
                ORDER BY created_at DESC, id DESC LIMIT $4) AS row"
            );
            let request = sqlx::query_scalar(&statement)
                .bind(page.hash("hashed_chat_id")?)
                .bind(page.integer("before_created_at", 0..=i32::MAX)?)
                .bind(page.uuid("before_id")?)
                .bind(page.limit(31, 101)?);
            collect(pool, request).await
        }
        "embed_changes" => {
            page.fields(
                &[
                    "hashed_chat_id",
                    "after_updated_at",
                    "after_embed_id",
                    "limit",
                ],
                &[],
            )?;
            let after = match page.0.get("after_embed_id") {
                Some(Value::Null) => None,
                Some(Value::String(id)) if (1..=128).contains(&id.encode_utf16().count()) => {
                    Some(id.as_str())
                }
                _ => return Err(invalid()),
            };
            let statement = format!("SELECT to_jsonb(row) FROM (SELECT {EMBEDS} FROM public.embeds
                WHERE hashed_chat_id = $1 AND (updated_at > $2 OR (updated_at = $2 AND embed_id > $3))
                ORDER BY updated_at ASC, embed_id ASC LIMIT $4) AS row");
            let request = sqlx::query_scalar(&statement)
                .bind(page.hash("hashed_chat_id")?)
                .bind(page.integer("after_updated_at", 0..=i32::MAX)?)
                .bind(after)
                .bind(page.integer("limit", 1..=101)?);
            collect(pool, request).await
        }
        "embed_key_window" => {
            page.fields(
                &[
                    "hashed_chat_id",
                    "hashed_user_id",
                    "hashed_embed_ids",
                    "include_master_keys",
                    "after_id",
                ],
                &["limit"],
            )?;
            let owner = match page.0.get("include_master_keys").and_then(Value::as_bool) {
                Some(true) => Some(page.hash("hashed_user_id")?),
                Some(false) if page.0["hashed_user_id"].is_null() => None,
                _ => return Err(invalid()),
            };
            let statement = format!("SELECT to_jsonb(row) FROM (SELECT {KEYS} FROM public.embed_keys
                WHERE hashed_embed_id = ANY($1) AND id > $2::text::uuid
                  AND ((key_type = 'chat' AND hashed_chat_id = $3) OR (key_type = 'master' AND hashed_user_id = $4))
                ORDER BY id ASC LIMIT $5) AS row");
            let request = sqlx::query_scalar(&statement)
                .bind(page.hashes(100)?)
                .bind(page.uuid("after_id")?)
                .bind(page.hash("hashed_chat_id")?)
                .bind(owner)
                .bind(page.limit(61, 201)?);
            collect(pool, request).await
        }
        "complete_embeds" | "complete_embed_keys" => {
            complete(pool, page, operation == "complete_embed_keys").await
        }
        _ => Err(invalid()),
    }
}

async fn complete(pool: &PgPool, page: &Page<'_>, keys: bool) -> Result<Vec<Value>, Error> {
    let chat_scope = page.0.contains_key("hashed_chat_id");
    let scope_field = if chat_scope {
        "hashed_chat_id"
    } else {
        "hashed_embed_ids"
    };
    let allowed_key_type = if chat_scope { "chat" } else { "master" };
    let (columns, table, key_predicate) = if keys {
        page.fields(&[scope_field, "after_id", "key_type"], &[])?;
        if page.0.get("key_type").and_then(Value::as_str) != Some(allowed_key_type) {
            return Err(invalid());
        }
        (
            KEYS,
            "embed_keys",
            if chat_scope {
                "AND key_type = 'chat'"
            } else {
                "AND key_type = 'master'"
            },
        )
    } else {
        page.fields(&[scope_field, "after_id"], &[])?;
        (EMBEDS, "embeds", "")
    };
    let scope_predicate = if chat_scope {
        "hashed_chat_id = $2"
    } else {
        "hashed_embed_id = ANY($2)"
    };
    let statement = format!(
        "SELECT to_jsonb(row) FROM (SELECT {columns} FROM public.{table}
          WHERE id > $1::text::uuid AND {scope_predicate} {key_predicate}
          ORDER BY id ASC LIMIT 20) AS row"
    );
    let request = sqlx::query_scalar(&statement).bind(page.uuid("after_id")?);
    let request = if chat_scope {
        request.bind(page.hash(scope_field)?)
    } else {
        request.bind(page.hashes(20)?)
    };
    collect(pool, request).await
}

async fn collect(pool: &PgPool, query: Sql<'_>) -> Result<Vec<Value>, Error> {
    let mut stream = query.fetch(pool);
    let mut rows = Vec::new();
    let mut bytes = 2;
    while let Some(row) = stream.next().await {
        let row = row.map_err(|_| unavailable())?;
        bytes += serde_json::to_vec(&row).map_err(|_| unavailable())?.len();
        bytes += usize::from(!rows.is_empty());
        if bytes > MAX_BYTES {
            return Err(error(
                StatusCode::PAYLOAD_TOO_LARGE,
                "scoped_read_too_large",
            ));
        }
        rows.push(row);
    }
    Ok(rows)
}
