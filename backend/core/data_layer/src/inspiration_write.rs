//! Atomic curation writes for feature.daily-inspiration.
//! A separate workload credential and database role can replace a day's language set.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use chrono::{DateTime, NaiveDate};
use serde::{Deserialize, Serialize};
use sqlx::{PgPool, types::Json as SqlJson};
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, authorize, valid_language};

const REPLACE_SQL: &str = "
    INSERT INTO public.daily_inspiration_defaults (
        id, date, language, position, pool_entry_id, phrase, title, assistant_response,
        category, content_type, youtube_id, video_title, video_description, editorial_review,
        video_thumbnail_url, video_channel_name, video_view_count, video_duration_seconds,
        video_published_at, wiki_metadata, feature_metadata, follow_up_suggestions,
        generated_at, created_at
    )
    SELECT gen_random_uuid(), $1, $2, incoming.ordinality::integer, incoming.pool_entry_id,
           incoming.phrase, incoming.title, incoming.assistant_response, incoming.category,
           incoming.content_type, incoming.youtube_id, incoming.video_title,
           incoming.video_description, incoming.editorial_review, incoming.video_thumbnail_url,
           incoming.video_channel_name, incoming.video_view_count, incoming.video_duration_seconds,
           incoming.video_published_at, incoming.wiki_metadata, incoming.feature_metadata,
           incoming.follow_up_suggestions, incoming.generated_at, incoming.created_at
      FROM jsonb_populate_recordset(NULL::public.daily_inspiration_defaults, $3)
           WITH ORDINALITY AS incoming
";

#[derive(Clone)]
struct Writer {
    pool: PgPool,
    token: Arc<Zeroizing<String>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Batch {
    date: String,
    language: String,
    entries: Vec<Entry>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    pool_entry_id: String,
    phrase: String,
    title: Option<String>,
    assistant_response: Option<String>,
    category: String,
    content_type: Option<String>,
    youtube_id: Option<String>,
    video_title: Option<String>,
    video_description: Option<String>,
    editorial_review: Option<String>,
    video_thumbnail_url: Option<String>,
    video_channel_name: Option<String>,
    video_view_count: Option<i32>,
    video_duration_seconds: Option<i32>,
    video_published_at: Option<String>,
    wiki_metadata: Option<String>,
    feature_metadata: Option<String>,
    follow_up_suggestions: Option<String>,
    generated_at: Option<i32>,
    created_at: String,
}

#[derive(Serialize)]
struct Outcome {
    written: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Retention {
    keep_date: String,
}

#[derive(Serialize)]
struct RetentionOutcome {
    deleted: u64,
}

/// Register the curation write only when its credentials and pool are provisioned.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/inspiration-defaults/replace", post(replace))
        .route("/internal/v1/inspiration-defaults/prune", post(prune))
        .layer(DefaultBodyLimit::max(256 * 1024))
        .with_state(Writer {
            pool,
            token: Arc::new(token),
        })
}

async fn replace(
    State(writer): State<Writer>,
    headers: HeaderMap,
    body: Result<Json<Batch>, JsonRejection>,
) -> Result<Json<Outcome>, StatusCode> {
    authorize(&headers, &writer.token)?;
    let Json(batch) = body.map_err(|rejection| rejection.status())?;
    if utc_date(&batch.date).is_none()
        || !valid_language(&batch.language)
        || batch.entries.len() > 10
        || batch.entries.iter().any(|entry| {
            entry.phrase.is_empty()
                || entry.category.is_empty()
                || DateTime::parse_from_rfc3339(&entry.created_at).is_err()
        })
    {
        return Err(StatusCode::UNPROCESSABLE_ENTITY);
    }

    let operation = replace_set(&writer.pool, batch);
    let written = tokio::time::timeout(REQUEST_TIMEOUT, operation)
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)??;
    Ok(Json(Outcome { written }))
}

fn utc_date(value: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(value, "%Y-%m-%d")
        .ok()
        .filter(|date| value.len() == 10 && date.format("%Y-%m-%d").to_string() == value)
}

async fn prune(
    State(writer): State<Writer>,
    headers: HeaderMap,
    body: Result<Json<Retention>, JsonRejection>,
) -> Result<Json<RetentionOutcome>, StatusCode> {
    authorize(&headers, &writer.token)?;
    let Json(retention) = body.map_err(|rejection| rejection.status())?;
    let yesterday = utc_date(&retention.keep_date)
        .and_then(|date| date.pred_opt())
        .ok_or(StatusCode::UNPROCESSABLE_ENTITY)?
        .to_string();

    // Keep the existing bounded batch. DELETE takes the row locks itself so the
    // retention workload needs no UPDATE grant.
    let result = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query(
            "DELETE FROM public.daily_inspiration_defaults
             WHERE date NOT IN ($1, $2) AND id IN (
                 SELECT id FROM public.daily_inspiration_defaults
                 WHERE date NOT IN ($1, $2)
                 ORDER BY id
                 LIMIT 500
             )",
        )
        .bind(&retention.keep_date)
        .bind(yesterday)
        .execute(&writer.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(database_error)?;
    Ok(Json(RetentionOutcome {
        deleted: result.rows_affected(),
    }))
}

async fn replace_set(pool: &PgPool, batch: Batch) -> Result<u64, StatusCode> {
    let mut tx = pool.begin().await.map_err(database_error)?;
    let scope = format!("{}:{}", batch.date, batch.language);
    sqlx::query(
        "SELECT pg_advisory_xact_lock(hashtext('openmates.inspiration-defaults'), hashtext($1))",
    )
    .bind(scope)
    .execute(&mut *tx)
    .await
    .map_err(database_error)?;

    // The old setter removed at most ten rows. Refuse an inconsistent legacy set
    // rather than discarding extra rows that the old setter would not have selected.
    let existing: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM public.daily_inspiration_defaults WHERE date = $1 AND language = $2",
    )
    .bind(&batch.date)
    .bind(&batch.language)
    .fetch_one(&mut *tx)
    .await
    .map_err(database_error)?;
    if existing > 10 {
        return Err(StatusCode::CONFLICT);
    }
    sqlx::query("DELETE FROM public.daily_inspiration_defaults WHERE date = $1 AND language = $2")
        .bind(&batch.date)
        .bind(&batch.language)
        .execute(&mut *tx)
        .await
        .map_err(database_error)?;
    let written = sqlx::query(REPLACE_SQL)
        .bind(&batch.date)
        .bind(&batch.language)
        .bind(SqlJson(&batch.entries))
        .execute(&mut *tx)
        .await
        .map_err(database_error)?
        .rows_affected();
    tx.commit().await.map_err(database_error)?;
    Ok(written)
}

/// Report invalid data without disclosing database errors to callers.
pub(crate) fn database_error(error: sqlx::Error) -> StatusCode {
    let database = error.as_database_error();
    let code = database.and_then(|failure| failure.code());
    if code.is_some_and(|code| code.starts_with("22") || code.starts_with("23")) {
        StatusCode::UNPROCESSABLE_ENTITY
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    }
}
