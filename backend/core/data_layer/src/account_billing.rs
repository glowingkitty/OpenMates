//! Account billing writer: credit balance, subscription, auto top-up, spending, chargeback and
//! invoice fields of one account, written through a separately permissioned database role.
//! Mirrors the Directus `PATCH /users/<id>` billing fields; the allow-list lives in the
//! `openmates_patch_account_billing` definer function (migration 0098).

use axum::{Router, routing::patch};
use sqlx::PgPool;
use zeroize::Zeroizing;

use crate::account_profile::{update, workload};

/// Expose a distinct role and token for account billing persistence.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/account-billing/{id}", patch(update))
        .layer(axum::extract::DefaultBodyLimit::max(256 * 1024))
        .with_state(workload(
            pool,
            token,
            "SELECT public.openmates_patch_account_billing($1::text::uuid, $2::text::json)",
        ))
}
