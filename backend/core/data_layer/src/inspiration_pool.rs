//! Language-scoped candidate reads for feature.daily-inspiration.
//! Python still checks whether a candidate may be published or used for provenance.

use crate::permits::BoundedAcquire;

use axum::{
    Json,
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, Postgres, QueryBuilder};

use crate::{REQUEST_TIMEOUT, ReadLimit, State as AppState, valid_language};

#[derive(Deserialize)]
pub(crate) struct Selection {
    language: String,
    limit: u16,
}

#[derive(Deserialize)]
pub(crate) struct VideoLookup {
    youtube_id: String,
}

#[derive(FromRow, Serialize)]
pub(crate) struct PoolEntry {
    id: String,
    youtube_id: Option<String>,
    language: Option<String>,
    phrase: Option<String>,
    title: Option<String>,
    assistant_response: Option<String>,
    category: Option<String>,
    content_type: Option<String>,
    video_title: Option<String>,
    video_description: Option<String>,
    video_thumbnail_url: Option<String>,
    video_channel_name: Option<String>,
    video_view_count: Option<i32>,
    video_duration_seconds: Option<i32>,
    video_published_at: Option<String>,
    wiki_metadata: Option<String>,
    feature_metadata: Option<String>,
    follow_up_suggestions: Option<String>,
    interaction_count: Option<i32>,
    generated_at: Option<i32>,
    created_at: Option<String>,
}

#[derive(FromRow, Serialize)]
pub(crate) struct PoolLanguage {
    language: String,
}

/// Native timestamp columns in older installations retain the legacy millisecond wire representation.
pub(crate) const POOL_SELECT: &str = r#"
    SELECT id::text AS id, youtube_id, language, phrase, title, assistant_response,
           category, content_type, video_title, video_description, video_thumbnail_url,
           video_channel_name, video_view_count, video_duration_seconds, video_published_at,
           wiki_metadata, feature_metadata, follow_up_suggestions, interaction_count,
           generated_at,
           CASE pg_typeof(created_at)
               WHEN 'timestamp with time zone'::regtype THEN
                   to_char(created_at::text::timestamptz AT TIME ZONE 'UTC',
                           'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
               WHEN 'timestamp without time zone'::regtype THEN
                   to_char(created_at::text::timestamp, 'YYYY-MM-DD"T"HH24:MI:SS.MS')
               ELSE created_at::text
           END AS created_at
      FROM public.daily_inspiration_pool
"#;

/// Read a bounded set of candidates for one exact language.
pub(crate) async fn list(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Result<Query<Selection>, axum::extract::rejection::QueryRejection>,
) -> Result<Json<Vec<PoolEntry>>, StatusCode> {
    state.authorize(&headers)?;
    let Query(selection) = query.map_err(|_| StatusCode::BAD_REQUEST)?;
    if !valid_language(&selection.language) {
        return Err(StatusCode::BAD_REQUEST);
    }
    let mut query = QueryBuilder::new(POOL_SELECT);
    query
        .push(" WHERE language = ")
        .push_bind(selection.language)
        .push(" ORDER BY generated_at DESC LIMIT ")
        .push_bind(
            ReadLimit {
                limit: selection.limit,
            }
            .checked()?,
        );
    fetch_pool(&state, &mut query).await
}

/// Read the record with this video ID for deduplication and interaction tracking.
pub(crate) async fn by_video(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Result<Query<VideoLookup>, axum::extract::rejection::QueryRejection>,
) -> Result<Json<Vec<PoolEntry>>, StatusCode> {
    state.authorize(&headers)?;
    let Query(video) = query.map_err(|_| StatusCode::BAD_REQUEST)?;
    if !valid_video_id(&video.youtube_id) {
        return Err(StatusCode::BAD_REQUEST);
    }
    let mut query = QueryBuilder::new(POOL_SELECT);
    query
        .push(" WHERE youtube_id = ")
        .push_bind(video.youtube_id)
        .push(" ORDER BY id LIMIT 1");
    fetch_pool(&state, &mut query).await
}

/// Match the widest video ID column in the captured catalog and reject NUL for Postgres text.
pub(crate) fn valid_video_id(id: &str) -> bool {
    id.chars().count() <= 255 && !id.contains('\0')
}

/// Read the newest pool candidates for the existing Python audit.
pub(crate) async fn audit(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Result<Query<ReadLimit>, axum::extract::rejection::QueryRejection>,
) -> Result<Json<Vec<PoolEntry>>, StatusCode> {
    state.authorize(&headers)?;
    let Query(page) = query.map_err(|_| StatusCode::BAD_REQUEST)?;
    let mut query = QueryBuilder::new(POOL_SELECT);
    query
        .push(" ORDER BY generated_at DESC, id LIMIT ")
        .push_bind(page.checked()?);
    fetch_pool(&state, &mut query).await
}

async fn fetch_pool(
    state: &AppState,
    query: &mut QueryBuilder<'_, Postgres>,
) -> Result<Json<Vec<PoolEntry>>, StatusCode> {
    let _permit = state
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let rows = tokio::time::timeout(
        REQUEST_TIMEOUT,
        query.build_query_as::<PoolEntry>().fetch_all(&state.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    Ok(Json(rows))
}

/// List languages with stock for the Daily Inspiration curation job.
pub(crate) async fn languages(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<PoolLanguage>>, StatusCode> {
    state.authorize(&headers)?;
    let _permit = state
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let rows = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_as::<_, PoolLanguage>(
            "SELECT DISTINCT language FROM public.daily_inspiration_pool
             WHERE language IS NOT NULL AND language <> ''
             ORDER BY language LIMIT 100",
        )
        .fetch_all(&state.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    Ok(Json(rows))
}
