//! Unauthenticated liveness and database round-trip probe for the data layer.
//!
//! Used by compose healthchecks and `runtime_health_verifier.py`. It answers
//! `GET /health` with 200 when a `SELECT 1` on the read pool succeeds and 503
//! when the pool is unreachable or slow. The body carries no data and no error
//! detail, so the route is safe without a token.

use axum::{Router, extract::State, http::StatusCode, routing::get};
use sqlx::PgPool;
use std::time::Duration;

/// Longest the probe waits for the database before reporting unhealthy.
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);

/// Build the `/health` route around one of the process's database pools.
///
/// The pool is the first workload pool the process connected. A process with
/// no database pool cannot serve any area, so it reports unavailable.
pub(crate) fn router(pool: Option<PgPool>) -> Router {
    Router::new().route("/health", get(check)).with_state(pool)
}

async fn check(State(pool): State<Option<PgPool>>) -> (StatusCode, &'static str) {
    let Some(pool) = pool else {
        return (StatusCode::SERVICE_UNAVAILABLE, "no database pool configured");
    };
    let round_trip = tokio::time::timeout(
        PROBE_TIMEOUT,
        sqlx::query_scalar::<_, i32>("SELECT 1").fetch_one(&pool),
    )
    .await;
    match round_trip {
        Ok(Ok(1)) => (StatusCode::OK, "ok"),
        _ => (StatusCode::SERVICE_UNAVAILABLE, "database unavailable"),
    }
}

#[cfg(test)]
#[path = "health_tests.rs"]
mod health_tests;
