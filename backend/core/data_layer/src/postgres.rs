//! Connection policy for the server-only Postgres repository.
//! The curated inspiration pilot uses one small read-only pool.

use std::{str::FromStr, time::Duration};

use axum::http::StatusCode;
use sqlx::{
    ConnectOptions, PgPool,
    postgres::{PgConnectOptions, PgPoolOptions},
};

use crate::{MAX_DATABASE_CONNECTIONS, StartupError};

pub(crate) async fn connect(url: &str) -> Result<PgPool, StartupError> {
    connect_with_policy(url, MAX_DATABASE_CONNECTIONS, "on").await
}

/// Open the separately permissioned pool for the optional curation writer.
pub(crate) async fn connect_writer(url: &str) -> Result<PgPool, StartupError> {
    connect_with_policy(url, 2, "off").await
}

/// Open the narrowly permissioned pool used by scheduled content audits.
pub(crate) async fn connect_auditor(url: &str) -> Result<PgPool, StartupError> {
    connect_with_policy(url, 1, "off").await
}

/// Open the narrowly permissioned pool for aggregate interaction increments.
pub(crate) async fn connect_counter(url: &str) -> Result<PgPool, StartupError> {
    connect_with_policy(url, 2, "off").await
}

/// Candidate inserts and retention acquire the same transaction lock.
pub(crate) async fn connect_pool_writer(url: &str) -> Result<PgPool, StartupError> {
    connect_with_policy(url, 1, "off").await
}

/// Open a small SELECT-only pool for an independently permissioned workload.
pub(crate) async fn connect_read_workload(
    url: &str,
    max_connections: u32,
) -> Result<PgPool, StartupError> {
    connect_with_policy(url, max_connections, "on").await
}

/// Open a small write pool for an independently permissioned workload.
pub(crate) async fn connect_write_workload(url: &str) -> Result<PgPool, StartupError> {
    connect_with_policy(url, 1, "off").await
}

async fn connect_with_policy(
    url: &str,
    max_connections: u32,
    read_only: &str,
) -> Result<PgPool, StartupError> {
    connect_with_options(url, max_connections, read_only, "pg_catalog").await
}

async fn connect_with_options(
    url: &str,
    max_connections: u32,
    read_only: &str,
    search_path: &str,
) -> Result<PgPool, StartupError> {
    let connection = PgConnectOptions::from_str(url)
        .map_err(|_| StartupError::Invalid("OPENMATES_DATA_DATABASE_URL"))?
        .application_name("openmates-data-layer")
        .options([
            ("search_path", search_path),
            ("default_transaction_read_only", read_only),
            ("statement_timeout", "3000"),
            ("idle_in_transaction_session_timeout", "5000"),
        ])
        .disable_statement_logging();

    PgPoolOptions::new()
        .max_connections(max_connections)
        .min_connections(0)
        .acquire_timeout(Duration::from_secs(1))
        .idle_timeout(Duration::from_secs(30))
        .max_lifetime(Duration::from_secs(900))
        .connect_with(connection)
        .await
        .map_err(|_| StartupError::Database)
}

/// Report invalid data without disclosing database errors to callers.
pub(crate) fn database_error(error: sqlx::Error) -> StatusCode {
    let database = error.as_database_error();
    let code = database.and_then(|failure| failure.code());
    if code.is_some_and(|code| code.starts_with("22") || code.starts_with("23")) {
        StatusCode::UNPROCESSABLE_ENTITY
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    }
}

/// Open a small pool whose role is limited by grants, for a read workload that must
/// also perform one idempotent insert (the sync feed's per-scope clock row).
pub(crate) async fn connect_read_write_workload(
    url: &str,
    max_connections: u32,
) -> Result<PgPool, StartupError> {
    connect_with_policy(url, max_connections, "off").await
}

/// Open the `/items` gateway's write pool.
///
/// Unlike every other pool this one resolves `public` after `pg_catalog`:
/// the application tables carry invoker-rights triggers (sync clocks, sync
/// changes, embed-key parent checks) written for Directus' default
/// `search_path`, so they name `chats` or `chat_sync_scope(...)` unqualified.
/// With `pg_catalog` listed first, built-ins cannot be shadowed. This is the
/// same resolution Directus uses for these triggers, so it adds no new object
/// a caller could plant: on Postgres 13 `PUBLIC` still holds CREATE on
/// `public` for every role, which the dev switch plan revokes separately.
/// The gateway's own SQL stays schema-qualified.
pub(crate) async fn connect_items_writer(
    url: &str,
    max_connections: u32,
) -> Result<PgPool, StartupError> {
    // No space: sqlx sends these as libpq `-c name=value` startup options,
    // which are split on whitespace.
    connect_with_options(url, max_connections, "off", "pg_catalog,public").await
}

/// Open one of the narrowly permissioned reminder write pools.
///
/// `public.reminders` carries the same invoker-rights sync triggers as the
/// gateway's tables, so these pools resolve names the way
/// [`connect_items_writer`] does. With `pg_catalog` alone every reminder write
/// fails inside the trigger with "function chat_sync_record does not exist".
pub(crate) async fn connect_reminder_writer(url: &str) -> Result<PgPool, StartupError> {
    connect_items_writer(url, 1).await
}

/// Open the write pool for new personal chat drafts.
///
/// Inserting into `public.chats` fires the same invoker-rights sync trigger, so
/// this pool resolves names the way [`connect_items_writer`] does. With
/// `pg_catalog` alone every new draft fails inside the trigger with
/// "function chat_sync_scope does not exist".
pub(crate) async fn connect_personal_draft_writer(url: &str) -> Result<PgPool, StartupError> {
    connect_items_writer(url, 1).await
}
