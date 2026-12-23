//! Account safety writer: safety-strike suspension state and the suspended account status
//! of one account, written through a separately permissioned database role.
//! The allow-list lives in the `openmates_patch_account_safety` definer function
//! (migration 0100); `status` accepts only the value `suspended`.

use axum::{Router, routing::patch};
use sqlx::PgPool;
use zeroize::Zeroizing;

use crate::account_profile::{update, workload};

/// Expose a distinct role and token for account billing persistence.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/account-safety/{id}", patch(update))
        .layer(axum::extract::DefaultBodyLimit::max(256 * 1024))
        .with_state(workload(
            pool,
            token,
            "SELECT public.openmates_patch_account_safety($1::text::uuid, $2::text::json)",
        ))
}
