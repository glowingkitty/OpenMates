//! Writes and bounded retention for the shared Daily Inspiration candidate pool.
//! Python prepares public candidate content. This module owns insert and cap atomicity.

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
    inspiration_pool::{POOL_SELECT, PoolEntry, valid_video_id},
    inspiration_write::database_error,
};

const INSERT_SQL: &str = "
    INSERT INTO public.daily_inspiration_pool (
        id, youtube_id, language, phrase, title, assistant_response, category, content_type,
        video_title, video_description, video_thumbnail_url, video_channel_name, video_view_count,
        video_duration_seconds, video_published_at, wiki_metadata, feature_metadata,
        follow_up_suggestions, interaction_count, generated_at, created_at
    )
    SELECT gen_random_uuid(), youtube_id, language, phrase, title, assistant_response, category,
           content_type, video_title, video_description, video_thumbnail_url, video_channel_name,
           video_view_count, video_duration_seconds, video_published_at, wiki_metadata,
           feature_metadata, follow_up_suggestions, 0, generated_at, created_at
      FROM jsonb_populate_record(NULL::public.daily_inspiration_pool, $1)
    RETURNING id::text
";

#[derive(Clone)]
struct Writer {
    pool: PgPool,
    token: Arc<Zeroizing<String>>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Candidate {
    youtube_id: Option<String>,
    language: String,
    phrase: String,
    title: String,
    assistant_response: String,
    category: String,
    content_type: String,
    video_title: Option<String>,
    video_description: Option<String>,
    video_thumbnail_url: Option<String>,
    video_channel_name: Option<String>,
    video_view_count: Option<i32>,
    video_duration_seconds: Option<i32>,
    video_published_at: Option<String>,
    wiki_metadata: Option<String>,
    feature_metadata: Option<String>,
    follow_up_suggestions: String,
    generated_at: i32,
    created_at: String,
}

#[derive(Serialize)]
struct Retention {
    deleted: u64,
}

/// Register pool mutations with a credential distinct from the counters and audits.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/inspiration-pool/add", post(add))
        .route("/internal/v1/inspiration-pool/prune", post(prune))
        .layer(DefaultBodyLimit::max(256 * 1024))
        .with_state(Writer {
            pool,
            token: Arc::new(token),
        })
}

async fn add(
    State(writer): State<Writer>,
    headers: HeaderMap,
    body: Result<Json<Candidate>, JsonRejection>,
) -> Result<Json<PoolEntry>, StatusCode> {
    authorize(&headers, &writer.token)?;
    let Json(candidate) = body.map_err(|rejection| rejection.status())?;
    if candidate
        .youtube_id
        .as_deref()
        .is_some_and(|id| !valid_video_id(id))
        || candidate.language.is_empty()
        || candidate.phrase.is_empty()
        || candidate.category.is_empty()
        || chrono::DateTime::parse_from_rfc3339(&candidate.created_at).is_err()
    {
        return Err(StatusCode::UNPROCESSABLE_ENTITY);
    }
    tokio::time::timeout(REQUEST_TIMEOUT, add_and_prune(&writer.pool, candidate))
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
        .map(Json)
}

async fn prune(
    State(writer): State<Writer>,
    headers: HeaderMap,
) -> Result<Json<Retention>, StatusCode> {
    authorize(&headers, &writer.token)?;
    tokio::time::timeout(REQUEST_TIMEOUT, prune_only(&writer.pool))
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
        .map(|deleted| Json(Retention { deleted }))
}

async fn lock(pool: &PgPool) -> Result<Transaction<'_, Postgres>, StatusCode> {
    let mut tx = pool.begin().await.map_err(database_error)?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext('openmates.inspiration-pool'), 0)")
        .execute(&mut *tx)
        .await
        .map_err(database_error)?;
    Ok(tx)
}

async fn add_and_prune(pool: &PgPool, candidate: Candidate) -> Result<PoolEntry, StatusCode> {
    let mut tx = lock(pool).await?;
    if candidate.content_type == "video"
        && let Some(id) = candidate.youtube_id.as_deref().filter(|id| !id.is_empty())
    {
        let mut query = QueryBuilder::new(POOL_SELECT);
        query
            .push(" WHERE youtube_id = ")
            .push_bind(id)
            .push(" ORDER BY id LIMIT 1");
        if let Some(record) = query
            .build_query_as::<PoolEntry>()
            .fetch_optional(&mut *tx)
            .await
            .map_err(database_error)?
        {
            tx.commit().await.map_err(database_error)?;
            return Ok(record);
        }
    }
    let id: String = sqlx::query_scalar(INSERT_SQL)
        .bind(SqlJson(candidate))
        .fetch_one(&mut *tx)
        .await
        .map_err(database_error)?;
    let mut query = QueryBuilder::new(POOL_SELECT);
    query.push(" WHERE id = ").push_bind(id).push("::uuid");
    let record = query
        .build_query_as::<PoolEntry>()
        .fetch_one(&mut *tx)
        .await
        .map_err(database_error)?;
    prune_overflow(&mut tx).await?;
    tx.commit().await.map_err(database_error)?;
    Ok(record)
}

async fn prune_only(pool: &PgPool) -> Result<u64, StatusCode> {
    let mut tx = lock(pool).await?;
    let deleted = prune_overflow(&mut tx).await?;
    tx.commit().await.map_err(database_error)?;
    Ok(deleted)
}

async fn prune_overflow(tx: &mut Transaction<'_, Postgres>) -> Result<u64, StatusCode> {
    // Keep the 50-row work bound used by the legacy cap, with a stable tie break.
    let done = sqlx::query(
        "DELETE FROM public.daily_inspiration_pool WHERE id IN (
             SELECT id FROM public.daily_inspiration_pool
             ORDER BY generated_at DESC, id
             LIMIT 50 OFFSET 500
         )",
    )
    .execute(&mut **tx)
    .await
    .map_err(database_error)?;
    Ok(done.rows_affected())
}
