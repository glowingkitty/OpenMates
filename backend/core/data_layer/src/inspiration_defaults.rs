//! Typed read of the curated defaults selected by the Daily Inspiration job.
//! The private API mirrors DailyInspirationDefaultsMethods.get_defaults_for_date.
//! The caller retains the feature.daily-inspiration visibility and provenance checks.

use crate::permits::BoundedAcquire;

use axum::{
    Json,
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
};
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, Postgres, QueryBuilder};

use crate::{REQUEST_TIMEOUT, ReadLimit, State as AppState, valid_language};

#[derive(Deserialize)]
pub(crate) struct Selection {
    date: String,
    language: String,
}

#[derive(Deserialize)]
pub(crate) struct HealthDate {
    date: String,
}

#[derive(FromRow, Serialize)]
pub(crate) struct HealthCounts {
    daily_inspiration_today: i64,
    daily_inspiration_total: i64,
}

#[derive(FromRow, Serialize)]
pub(crate) struct InspirationDefault {
    id: String,
    date: Option<String>,
    language: Option<String>,
    position: Option<i32>,
    pool_entry_id: Option<String>,
    phrase: Option<String>,
    title: Option<String>,
    assistant_response: Option<String>,
    category: Option<String>,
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
    created_at: Option<String>,
}

// The Directus YAML setup's "timestamp" fallback stores created_at as text.
// Preserve those bytes. Older schemas may already have a native timestamp.
const DEFAULTS_SELECT: &str = r#"
    SELECT id::text AS id, date, language, position, pool_entry_id::text AS pool_entry_id,
           phrase, title, assistant_response, category, content_type, youtube_id,
           video_title, video_description, editorial_review, video_thumbnail_url,
           video_channel_name, video_view_count, video_duration_seconds,
           video_published_at, wiki_metadata, feature_metadata, follow_up_suggestions,
           generated_at,
           CASE pg_typeof(created_at)
               WHEN 'timestamp with time zone'::regtype THEN
                   to_char(created_at::text::timestamptz AT TIME ZONE 'UTC',
                           'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
               WHEN 'timestamp without time zone'::regtype THEN
                   to_char(created_at::text::timestamp, 'YYYY-MM-DD"T"HH24:MI:SS.MS')
               ELSE created_at::text
           END AS created_at
      FROM public.daily_inspiration_defaults
"#;

pub(crate) async fn list(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Result<Query<Selection>, axum::extract::rejection::QueryRejection>,
) -> Result<Json<Vec<InspirationDefault>>, StatusCode> {
    state.authorize(&headers)?;
    let Query(selection) = query.map_err(|_| StatusCode::BAD_REQUEST)?;
    if !valid_selection(&selection) {
        return Err(StatusCode::BAD_REQUEST);
    }
    let mut query = QueryBuilder::new(DEFAULTS_SELECT);
    query
        .push(" WHERE date = ")
        .push_bind(selection.date)
        .push(" AND language = ")
        .push_bind(selection.language)
        .push(" ORDER BY position ASC LIMIT 10");
    fetch_defaults(&state, &mut query).await
}

/// Read the newest default sets for the existing Python audit.
pub(crate) async fn audit(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Result<Query<ReadLimit>, axum::extract::rejection::QueryRejection>,
) -> Result<Json<Vec<InspirationDefault>>, StatusCode> {
    state.authorize(&headers)?;
    let Query(page) = query.map_err(|_| StatusCode::BAD_REQUEST)?;
    let mut query = QueryBuilder::new(DEFAULTS_SELECT);
    query
        .push(" ORDER BY date DESC, id LIMIT ")
        .push_bind(page.checked()?);
    fetch_defaults(&state, &mut query).await
}

/// Return bounded counts for the existing authenticated admin health report.
pub(crate) async fn health(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Result<Query<HealthDate>, axum::extract::rejection::QueryRejection>,
) -> Result<Json<HealthCounts>, StatusCode> {
    state.authorize(&headers)?;
    let Query(query) = query.map_err(|_| StatusCode::BAD_REQUEST)?;
    if !valid_date(&query.date) {
        return Err(StatusCode::BAD_REQUEST);
    }
    let _permit = state
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let counts = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_as(
            "SELECT
                (SELECT count(*) FROM (
                    SELECT 1 FROM public.daily_inspiration_defaults WHERE date = $1 LIMIT 100
                ) AS daily) AS daily_inspiration_today,
                (SELECT count(*) FROM (
                    SELECT 1 FROM public.daily_inspiration_defaults LIMIT 500
                ) AS all_defaults) AS daily_inspiration_total",
        )
        .bind(query.date)
        .fetch_one(&state.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    Ok(Json(counts))
}

async fn fetch_defaults(
    state: &AppState,
    query: &mut QueryBuilder<'_, Postgres>,
) -> Result<Json<Vec<InspirationDefault>>, StatusCode> {
    let _permit = state
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let rows = tokio::time::timeout(
        REQUEST_TIMEOUT,
        query
            .build_query_as::<InspirationDefault>()
            .fetch_all(&state.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    Ok(Json(rows))
}

fn valid_selection(selection: &Selection) -> bool {
    valid_date(&selection.date) && valid_language(&selection.language)
}

fn valid_date(value: &str) -> bool {
    value.len() == 10
        && NaiveDate::parse_from_str(value, "%Y-%m-%d")
            .is_ok_and(|date| date.format("%Y-%m-%d").to_string() == value)
}
