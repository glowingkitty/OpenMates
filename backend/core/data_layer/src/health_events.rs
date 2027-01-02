//! Private reads for operational health history and transition checks.
//! Python applies the existing time window and owns public status redaction.

use crate::permits::BoundedAcquire;

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{Query, State, rejection::QueryRejection},
    http::{HeaderMap, StatusCode},
    routing::get,
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, PgPool, Postgres, QueryBuilder, postgres::PgRow};
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, State as ReadState};

const CREATED_AT: &str = r#"
    CASE pg_typeof(created_at)
        WHEN 'timestamp with time zone'::regtype THEN
            to_char(created_at::text::timestamptz AT TIME ZONE 'UTC',
                    'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        WHEN 'timestamp without time zone'::regtype THEN
            to_char(created_at::text::timestamp, 'YYYY-MM-DD"T"HH24:MI:SS.MS')
        ELSE created_at::text
    END AS created_at
"#;

#[derive(Deserialize)]
struct Service {
    service_type: String,
    service_id: String,
}

#[derive(Deserialize)]
struct History {
    service_type: Option<String>,
    service_id: Option<String>,
    #[serde(default)]
    unhealthy_only: bool,
    limit: u16,
}

#[derive(FromRow, Serialize)]
struct LastEvent {
    new_status: Option<String>,
    created_at: Option<String>,
}

#[derive(FromRow, Serialize)]
struct Event {
    id: String,
    service_type: Option<String>,
    service_id: Option<String>,
    previous_status: Option<String>,
    new_status: Option<String>,
    error_message: Option<String>,
    response_time_ms: Option<f64>,
    duration_seconds: Option<i32>,
    created_at: Option<String>,
}

/// Register health event reads under a token scoped to operational monitoring.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>, max_connections: usize) -> Router {
    Router::new()
        .route("/internal/v1/health-events/last", get(last))
        .route("/internal/v1/health-events/history", get(history))
        .with_state(ReadState {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(max_connections)),
        })
}

async fn last(
    State(state): State<ReadState>,
    headers: HeaderMap,
    query: Result<Query<Service>, QueryRejection>,
) -> Result<Json<Vec<LastEvent>>, StatusCode> {
    state.authorize(&headers)?;
    let Query(service) = query.map_err(|_| StatusCode::BAD_REQUEST)?;
    let mut query = QueryBuilder::new("SELECT new_status, ");
    query
        .push(CREATED_AT)
        .push(" FROM public.health_events WHERE service_type = ")
        .push_bind(service.service_type)
        .push(" AND service_id = ")
        .push_bind(service.service_id)
        .push(" ORDER BY health_events.created_at DESC LIMIT 1");
    fetch(&state, &mut query).await
}

async fn history(
    State(state): State<ReadState>,
    headers: HeaderMap,
    query: Result<Query<History>, QueryRejection>,
) -> Result<Json<Vec<Event>>, StatusCode> {
    state.authorize(&headers)?;
    let Query(history) = query.map_err(|_| StatusCode::BAD_REQUEST)?;
    if !(1..=1000).contains(&history.limit) {
        return Err(StatusCode::BAD_REQUEST);
    }

    let mut query = QueryBuilder::new(
        "SELECT id::text AS id, service_type, service_id, previous_status, new_status,
                error_message, response_time_ms::text::double precision AS response_time_ms,
                duration_seconds, ",
    );
    query
        .push(CREATED_AT)
        .push(" FROM public.health_events WHERE true");
    if let Some(service_type) = history.service_type {
        query.push(" AND service_type = ").push_bind(service_type);
    }
    if let Some(service_id) = history.service_id {
        query.push(" AND service_id = ").push_bind(service_id);
    }
    if history.unhealthy_only {
        query.push(" AND new_status = 'unhealthy'");
    }
    query
        .push(" ORDER BY health_events.created_at DESC LIMIT ")
        .push_bind(i64::from(history.limit));
    fetch(&state, &mut query).await
}

async fn fetch<T>(
    state: &ReadState,
    query: &mut QueryBuilder<'_, Postgres>,
) -> Result<Json<Vec<T>>, StatusCode>
where
    T: Send + Unpin + for<'row> FromRow<'row, PgRow>,
{
    let _permit = state
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let rows = tokio::time::timeout(
        REQUEST_TIMEOUT,
        query.build_query_as::<T>().fetch_all(&state.pool),
    )
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    Ok(Json(rows))
}
