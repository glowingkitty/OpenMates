//! Everyday account settings writer.
//!
//! One PATCH per request writes settings, notification, consent and counter
//! fields (plus ordinary profile fields) through a definer function that holds
//! the field allow-list, so a mixed request stays atomic and the workload has
//! no table privileges. Values are never logged, only statuses.

use axum::{Router, routing::patch};
use sqlx::PgPool;
use zeroize::Zeroizing;

use crate::account_profile::{update, workload};

/// Expose a distinct role and token for account settings persistence.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/account-settings/{id}", patch(update))
        .layer(axum::extract::DefaultBodyLimit::max(256 * 1024))
        .with_state(workload(
            pool,
            token,
            "SELECT public.openmates_patch_account_settings($1::text::uuid, $2::text::json)",
        ))
}
