//! Sub-chat orchestration and billing reservation transactions.
//!
//! One endpoint takes the extension's `{operation, data}` envelope and runs the
//! matching `openmates_sco_<operation>` function. Every function validates its
//! own input and refuses with `OM<status>` and the extension's refusal code, so
//! this module only maps those refusals back to the extension's error body.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde_json::{Value, json};
use sqlx::{PgPool, postgres::PgDatabaseError};
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, State as Workload, permits::BoundedAcquire};

/// Operations served here; each name is also the suffix of its SQL function.
pub(crate) const OPERATIONS: &[&str] = &[
    "health_check",
    "create_root",
    "approve_root_limits",
    "prepare_batch",
    "claim_child",
    "transition_child",
    "transition_root",
    "claim_parent_continuation",
    "fail_research_verification",
    "mark_parent_continuation_dispatched",
    "get_root_state",
    "reserve_operation",
    "checkpoint_ai_operation",
    "fail_operation",
    "cleanup_expired_reservations",
    "reserve_personal_credits",
    "reserve_team_credits",
    "record_billing_reservation_intent",
    "release_billing_reservation",
    "reconcile_billing_reservations",
    "create_or_reuse_pending_settlement",
    "get_pending_settlement",
    "replay_pending_settlement",
    "complete_pending_settlement",
    "transition_pending_settlement_to_manual_review",
    "commit_team_charge",
    "commit_team_credit_add",
];

/// Runs per reservation rather than as one `openmates_sco_*` call (see [`reconcile`]).
const RECONCILE: &str = "reconcile_billing_reservations";

type Error = (StatusCode, Json<Value>);

fn error(status: StatusCode, code: &str) -> Error {
    (status, Json(json!({ "error": { "code": code } })))
}

fn unavailable() -> Error {
    error(StatusCode::INTERNAL_SERVER_ERROR, "transaction_failed")
}

/// Register the orchestration transaction with its own service credential.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/sub-chat-orchestration", post(execute))
        .layer(DefaultBodyLimit::max(2 * 1024 * 1024))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

/// Map a refusal raised by a transaction function to the extension's response.
fn transaction_error(failure: sqlx::Error) -> Error {
    let Some(cause) = failure.as_database_error() else {
        return unavailable();
    };
    let status = match cause.code().as_deref() {
        Some("OM400") => StatusCode::BAD_REQUEST,
        Some("OM402") => StatusCode::PAYMENT_REQUIRED,
        Some("OM403") => StatusCode::FORBIDDEN,
        Some("OM404") => StatusCode::NOT_FOUND,
        Some("OM409") => StatusCode::CONFLICT,
        Some("OM426") => StatusCode::UPGRADE_REQUIRED,
        _ => return unavailable(),
    };
    let code = cause.message();
    if code.is_empty()
        || code.len() > 64
        || !code
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte == b'_')
    {
        return unavailable();
    }
    let mut body = json!({ "code": code });
    // A refused quote reports the largest quote that would still fit.
    if let Some(limit) = cause
        .try_downcast_ref::<PgDatabaseError>()
        .and_then(PgDatabaseError::detail)
        .and_then(|detail| detail.parse::<i64>().ok())
        .filter(|_| code == "reservation_budget_exceeded")
    {
        body["max_quotable_credits"] = json!(limit);
    }
    (status, Json(json!({ "error": body })))
}

async fn execute(
    State(workload): State<Workload>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let Json(body) = body.map_err(|failure| error(failure.status(), "invalid_request"))?;
    let operation = body
        .get("operation")
        .and_then(Value::as_str)
        .filter(|name| OPERATIONS.contains(name))
        .ok_or_else(|| error(StatusCode::BAD_REQUEST, "invalid_request"))?;
    let data = body.get("data").cloned().unwrap_or(Value::Null);
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let result = tokio::time::timeout(REQUEST_TIMEOUT, async {
        if operation == RECONCILE {
            return reconcile(&workload.pool, data).await;
        }
        // The name comes from the fixed allowlist above, never from the request.
        let statement = format!("SELECT public.openmates_sco_{operation}($1::jsonb)");
        sqlx::query_scalar::<_, Value>(&statement)
            .bind(data)
            .fetch_one(&workload.pool)
            .await
    })
    .await
    .map_err(|_| unavailable())?
    .map_err(transaction_error)?;
    Ok(Json(json!({ "data": result })))
}

/// `reconcile_billing_reservations` the way the extension runs it: read up to 50 due
/// candidates, then settle or flag each one in its own transaction (each statement
/// below autocommits), all at one request time. A personal candidate holds its
/// owner's billing lock only for its own transaction, and a refused candidate leaves
/// the ones before it committed; the rest of the batch waits for the next run.
async fn reconcile(pool: &PgPool, data: Value) -> Result<Value, sqlx::Error> {
    let at: String = sqlx::query_scalar("SELECT now()::text")
        .fetch_one(pool)
        .await?;
    let candidates: Vec<String> = sqlx::query_scalar(
        "SELECT public.openmates_sco_reconcile_candidates($1::jsonb, $2::timestamptz)::text[]",
    )
    .bind(data)
    .bind(&at)
    .fetch_one(pool)
    .await?;
    let (mut settled, mut reviews) = (0_u64, Vec::new());
    for candidate in &candidates {
        let outcome: Option<Value> = sqlx::query_scalar(
            "SELECT public.openmates_sco_reconcile_reservation($1::uuid, $2::timestamptz)",
        )
        .bind(candidate)
        .bind(&at)
        .fetch_one(pool)
        .await?;
        match outcome.as_ref().and_then(|value| value["state"].as_str()) {
            Some("settled") => settled += 1,
            Some("review") => reviews.extend(outcome),
            _ => {}
        }
    }
    Ok(json!({
        "examined": candidates.len(),
        "settled": settled,
        "review_requested": reviews.len(),
        "reviews": reviews,
    }))
}
