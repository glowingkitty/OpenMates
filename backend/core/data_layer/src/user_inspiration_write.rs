//! Owner-scoped upserts and bounded retention for personalized inspirations.
//! Each operation holds the same per-owner lock. Ciphertext is stored as supplied.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde::{Deserialize, Serialize};
use sqlx::{PgPool, Postgres, QueryBuilder, Transaction, types::Json as SqlJson};
use zeroize::Zeroizing;

use crate::{
    REQUEST_TIMEOUT, authorize,
    inspiration_write::database_error,
    user_inspirations::{EncryptedInspiration, SELECT_ENCRYPTED, valid_owner_hash},
};

const INSERT_SQL: &str = "
    INSERT INTO public.user_daily_inspirations (
        id, daily_inspiration_id, hashed_user_id, embed_id, encrypted_phrase,
        encrypted_assistant_response, encrypted_title, encrypted_category, encrypted_icon,
        encrypted_video_metadata, encrypted_wiki_metadata, encrypted_feature_metadata,
        encrypted_follow_up_suggestions, is_opened, opened_chat_id, generated_at, content_type,
        created_at, updated_at
    )
    SELECT gen_random_uuid(), $1, $2, incoming.embed_id, incoming.encrypted_phrase,
           incoming.encrypted_assistant_response, incoming.encrypted_title,
           incoming.encrypted_category, incoming.encrypted_icon, incoming.encrypted_video_metadata,
           incoming.encrypted_wiki_metadata, incoming.encrypted_feature_metadata,
           incoming.encrypted_follow_up_suggestions, incoming.is_opened, incoming.opened_chat_id,
           incoming.generated_at, incoming.content_type, incoming.updated_at, incoming.updated_at
      FROM jsonb_populate_record(NULL::public.user_daily_inspirations, $3) AS incoming
    RETURNING id::text
";

const UPDATE_SQL: &str = "
    UPDATE public.user_daily_inspirations AS stored
       SET embed_id = incoming.embed_id,
           encrypted_phrase = incoming.encrypted_phrase,
           encrypted_assistant_response = incoming.encrypted_assistant_response,
           encrypted_title = incoming.encrypted_title,
           encrypted_category = incoming.encrypted_category,
           encrypted_icon = incoming.encrypted_icon,
           encrypted_video_metadata = incoming.encrypted_video_metadata,
           encrypted_wiki_metadata = incoming.encrypted_wiki_metadata,
           encrypted_feature_metadata = incoming.encrypted_feature_metadata,
           encrypted_follow_up_suggestions = incoming.encrypted_follow_up_suggestions,
           is_opened = incoming.is_opened,
           opened_chat_id = incoming.opened_chat_id,
           generated_at = incoming.generated_at,
           content_type = incoming.content_type,
           updated_at = incoming.updated_at
      FROM jsonb_populate_record(NULL::public.user_daily_inspirations, $3) AS incoming
     WHERE stored.id = $1::uuid AND stored.hashed_user_id = $2
    RETURNING stored.id::text
";

#[derive(Clone)]
struct Writer {
    pool: PgPool,
    token: Arc<Zeroizing<String>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Upsert {
    owner_hash: String,
    daily_inspiration_id: String,
    entry: Entry,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    embed_id: Option<String>,
    encrypted_phrase: Option<String>,
    encrypted_assistant_response: Option<String>,
    encrypted_title: Option<String>,
    encrypted_category: Option<String>,
    encrypted_icon: Option<String>,
    encrypted_video_metadata: Option<String>,
    encrypted_wiki_metadata: Option<String>,
    encrypted_feature_metadata: Option<String>,
    encrypted_follow_up_suggestions: Option<String>,
    is_opened: Option<bool>,
    opened_chat_id: Option<String>,
    generated_at: Option<i32>,
    content_type: Option<String>,
    updated_at: i32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Retention {
    owner_hash: String,
    max_count: u16,
}

#[derive(Serialize)]
struct Outcome {
    deleted: u64,
}

/// Register private writes and retention as one switchable owner-scoped workload.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/user-inspirations/upsert", post(upsert))
        .route("/internal/v1/user-inspirations/prune", post(prune))
        .layer(DefaultBodyLimit::max(2 * 1024 * 1024))
        .with_state(Writer {
            pool,
            token: Arc::new(token),
        })
}

async fn upsert(
    State(writer): State<Writer>,
    headers: HeaderMap,
    body: Result<Json<Upsert>, JsonRejection>,
) -> Result<Json<EncryptedInspiration>, StatusCode> {
    authorize(&headers, &writer.token)?;
    let Json(request) = body.map_err(|rejection| rejection.status())?;
    if !valid_owner_hash(&request.owner_hash) || request.daily_inspiration_id.is_empty() {
        return Err(StatusCode::UNPROCESSABLE_ENTITY);
    }

    tokio::time::timeout(REQUEST_TIMEOUT, upsert_one(&writer.pool, request))
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
        .map(Json)
}

async fn upsert_one(pool: &PgPool, request: Upsert) -> Result<EncryptedInspiration, StatusCode> {
    let mut tx = lock_owner(pool, &request.owner_hash).await?;
    // Some supported catalogs have no uniqueness constraint on the client ID.
    // Serialize by owner, and use the exact legacy owner-and-client-ID lookup.
    let existing: Option<String> = sqlx::query_scalar(
        "SELECT id::text FROM public.user_daily_inspirations
         WHERE hashed_user_id = $1 AND daily_inspiration_id = $2 LIMIT 1",
    )
    .bind(&request.owner_hash)
    .bind(&request.daily_inspiration_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(database_error)?;
    let (sql, identity) = match existing.as_deref() {
        Some(id) => (UPDATE_SQL, id),
        None => (INSERT_SQL, request.daily_inspiration_id.as_str()),
    };
    let id: String = sqlx::query_scalar(sql)
        .bind(identity)
        .bind(&request.owner_hash)
        .bind(SqlJson(request.entry))
        .fetch_one(&mut *tx)
        .await
        .map_err(database_error)?;
    let mut query = QueryBuilder::new(SELECT_ENCRYPTED);
    query
        .push(" WHERE hashed_user_id = ")
        .push_bind(&request.owner_hash)
        .push(" AND id = ")
        .push_bind(id)
        .push("::uuid");
    let record = query
        .build_query_as::<EncryptedInspiration>()
        .fetch_one(&mut *tx)
        .await
        .map_err(database_error)?;
    tx.commit().await.map_err(database_error)?;
    Ok(record)
}

async fn prune(
    State(writer): State<Writer>,
    headers: HeaderMap,
    body: Result<Json<Retention>, JsonRejection>,
) -> Result<Json<Outcome>, StatusCode> {
    authorize(&headers, &writer.token)?;
    let Json(request) = body.map_err(|rejection| rejection.status())?;
    if !valid_owner_hash(&request.owner_hash) || request.max_count > 100 {
        return Err(StatusCode::UNPROCESSABLE_ENTITY);
    }
    tokio::time::timeout(REQUEST_TIMEOUT, prune_owner(&writer.pool, request))
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
        .map(|deleted| Json(Outcome { deleted }))
}

async fn prune_owner(pool: &PgPool, request: Retention) -> Result<u64, StatusCode> {
    let mut tx = lock_owner(pool, &request.owner_hash).await?;
    let deleted = sqlx::query(
        "DELETE FROM public.user_daily_inspirations
         WHERE hashed_user_id = $1 AND id IN (
             SELECT id FROM public.user_daily_inspirations
             WHERE hashed_user_id = $1 ORDER BY generated_at DESC
             OFFSET $2 LIMIT $3
         )",
    )
    .bind(&request.owner_hash)
    .bind(i64::from(request.max_count))
    .bind(i64::from(100 - request.max_count))
    .execute(&mut *tx)
    .await
    .map_err(database_error)?
    .rows_affected();
    tx.commit().await.map_err(database_error)?;
    Ok(deleted)
}

async fn lock_owner<'a>(
    pool: &'a PgPool,
    owner: &str,
) -> Result<Transaction<'a, Postgres>, StatusCode> {
    let mut tx = pool.begin().await.map_err(database_error)?;
    sqlx::query(
        "SELECT pg_advisory_xact_lock(hashtext('openmates.user-daily-inspirations'), hashtext($1))",
    )
    .bind(owner)
    .execute(&mut *tx)
    .await
    .map_err(database_error)?;
    Ok(tx)
}
