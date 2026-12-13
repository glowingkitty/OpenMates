//! Daily aggregation of anonymous app events on the existing Postgres tables.
//! One transaction per UTC date preserves existing summary IDs and serializes retries.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use chrono::{Days, NaiveDate};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, PgPool};
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, authorize, postgres::database_error};

const ROLLUP: &str = "
    WITH grouped AS MATERIALIZED (
        SELECT nullif(app_id, '') AS app_id, nullif(skill_id, '') AS skill_id,
               nullif(model_used, '') AS model_used, nullif(focus_mode_id, '') AS focus_mode_id,
               nullif(settings_memory_type, '') AS settings_memory_type, count(*) AS usage_count
        FROM public.app_analytics
        WHERE timestamp >= $2 AND timestamp < $3
        GROUP BY 1, 2, 3, 4, 5
    ), matched AS MATERIALIZED (
        SELECT grouped.*, existing.id
        FROM grouped
        LEFT JOIN LATERAL (
            SELECT daily.id
            FROM public.app_analytics_daily AS daily
            WHERE daily.date = $1
              AND daily.app_id IS NOT DISTINCT FROM grouped.app_id
              AND daily.skill_id IS NOT DISTINCT FROM grouped.skill_id
              AND daily.model_used IS NOT DISTINCT FROM grouped.model_used
              AND daily.focus_mode_id IS NOT DISTINCT FROM grouped.focus_mode_id
              AND daily.settings_memory_type IS NOT DISTINCT FROM grouped.settings_memory_type
            ORDER BY daily.id LIMIT 1
        ) AS existing ON true
    ), updated AS (
        UPDATE public.app_analytics_daily AS daily
        SET count = matched.usage_count::integer
        FROM matched
        WHERE daily.id = matched.id AND daily.date = $1
        RETURNING 1
    ), inserted AS (
        INSERT INTO public.app_analytics_daily (
            id, date, app_id, skill_id, model_used, focus_mode_id, settings_memory_type, count
        )
        SELECT gen_random_uuid(), $1, app_id, skill_id, model_used, focus_mode_id,
               settings_memory_type, usage_count::integer
        FROM matched WHERE id IS NULL
        RETURNING 1
    )
    SELECT (SELECT coalesce(sum(usage_count), 0)::bigint FROM grouped) AS events,
           (SELECT count(*) FROM updated) + (SELECT count(*) FROM inserted) AS aggregated
";

#[derive(Clone)]
struct Writer {
    pool: PgPool,
    token: Arc<Zeroizing<String>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Day {
    date: String,
}

#[derive(FromRow, Serialize)]
struct Counts {
    events: i64,
    aggregated: i64,
}

/// Register one independently authorized daily-rollup command.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route(
            "/internal/v1/app-analytics/aggregate-day",
            post(aggregate_day),
        )
        .layer(DefaultBodyLimit::max(1024))
        .with_state(Writer {
            pool,
            token: Arc::new(token),
        })
}

async fn aggregate_day(
    State(writer): State<Writer>,
    headers: HeaderMap,
    body: Result<Json<Day>, JsonRejection>,
) -> Result<Json<Counts>, StatusCode> {
    authorize(&headers, &writer.token)?;
    let Json(day) = body.map_err(|rejection| rejection.status())?;
    let date = NaiveDate::parse_from_str(&day.date, "%Y-%m-%d")
        .ok()
        .filter(|date| day.date.len() == 10 && date.format("%Y-%m-%d").to_string() == day.date)
        .ok_or(StatusCode::UNPROCESSABLE_ENTITY)?;
    let start = date
        .and_hms_opt(0, 0, 0)
        .ok_or(StatusCode::UNPROCESSABLE_ENTITY)?
        .and_utc()
        .timestamp();
    let end = date
        .checked_add_days(Days::new(1))
        .and_then(|next| next.and_hms_opt(0, 0, 0))
        .ok_or(StatusCode::UNPROCESSABLE_ENTITY)?
        .and_utc()
        .timestamp();

    tokio::time::timeout(REQUEST_TIMEOUT, rollup(&writer.pool, &day.date, start, end))
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
        .map(Json)
}

async fn rollup(pool: &PgPool, date: &str, start: i64, end: i64) -> Result<Counts, StatusCode> {
    let mut tx = pool.begin().await.map_err(database_error)?;
    sqlx::query(
        "SELECT pg_advisory_xact_lock(hashtext('openmates.app-analytics-rollup'), hashtext($1))",
    )
    .bind(date)
    .execute(&mut *tx)
    .await
    .map_err(database_error)?;
    let counts = sqlx::query_as(ROLLUP)
        .bind(date)
        .bind(start)
        .bind(end)
        .fetch_one(&mut *tx)
        .await
        .map_err(database_error)?;
    tx.commit().await.map_err(database_error)?;
    Ok(counts)
}
