//! Typed read of the curated defaults selected by the Daily Inspiration job.
//! The private API mirrors DailyInspirationDefaultsMethods.get_defaults_for_date.
//! The caller retains the feature.daily-inspiration visibility and provenance checks.

use axum::{
    Json,
    extract::{Query, State},
    http::{HeaderMap, StatusCode, header},
};
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use subtle::ConstantTimeEq;

use crate::{REQUEST_TIMEOUT, State as AppState};

#[derive(Deserialize)]
pub(crate) struct Selection {
    date: String,
    language: String,
}

#[derive(FromRow, Serialize)]
pub(crate) struct InspirationDefault {
    id: String,
    date: String,
    language: String,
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
const DEFAULTS_QUERY: &str = r#"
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
     WHERE date = $1 AND language = $2
     ORDER BY position ASC
     LIMIT 10
"#;

pub(crate) async fn list(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Result<Query<Selection>, axum::extract::rejection::QueryRejection>,
) -> Result<Json<Vec<InspirationDefault>>, StatusCode> {
    let supplied = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.as_bytes().strip_prefix(b"Bearer "))
        .ok_or(StatusCode::UNAUTHORIZED)?;
    if !bool::from(supplied.ct_eq(state.read_token.as_bytes())) {
        return Err(StatusCode::UNAUTHORIZED);
    }

    let Query(selection) = query.map_err(|_| StatusCode::BAD_REQUEST)?;
    if !valid_selection(&selection) {
        return Err(StatusCode::BAD_REQUEST);
    }
    let _permit = state
        .permits
        .try_acquire()
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let rows = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_as::<_, InspirationDefault>(DEFAULTS_QUERY)
            .bind(selection.date)
            .bind(selection.language)
            .fetch_all(&state.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    Ok(Json(rows))
}

fn valid_selection(selection: &Selection) -> bool {
    selection.date.len() == 10
        && NaiveDate::parse_from_str(&selection.date, "%Y-%m-%d")
            .is_ok_and(|date| date.format("%Y-%m-%d").to_string() == selection.date)
        && (2..=10).contains(&selection.language.len())
        && selection
            .language
            .bytes()
            .all(|byte| byte.is_ascii_lowercase())
}
