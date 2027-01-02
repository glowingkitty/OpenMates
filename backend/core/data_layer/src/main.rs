//! Private Rust data service for OpenMates backend workloads.
//! Each enabled workload has a separate credential, permission scope and Postgres pool.
//! Python continues to own public routes, policy, caching and encryption.

mod account_access_identity;
mod account_billing;
mod account_credentials;
mod account_deletion;
mod account_ip_policy;
mod account_profile;
mod account_safety;
mod account_session_login;
mod account_session_refresh;
mod account_settings;
mod account_signup;
mod anonymous_usage;
mod app_analytics;
mod app_analytics_rollup;
mod chat_archive;
mod chat_cleanup_gate;
mod chat_inference_lifecycle;
mod chat_message_window;
mod chat_metadata_recovery;
mod chat_model_preferences;
mod chat_queue_dispatch;
mod chat_queue_reads;
mod chat_queue_revision;
mod chat_recovery_jobs;
mod chat_recovery_legacy;
mod chat_recovery_output_reads;
mod chat_recovery_outputs;
mod chat_recovery_producers;
mod chat_recovery_status;
mod chat_sync_changes;
mod chat_sync_feed;
mod chat_sync_retention;
mod chat_turn_admission;
mod chat_turn_admission_admit;
mod chat_turn_admission_jobs;
mod email_feedback;
mod embed_archive;
mod embed_legacy_write_request;
mod embed_revision_request;
mod embed_scoped_reads;
mod embed_version;
mod embed_version_revisions;
mod health;
mod health_event_write;
mod health_events;
mod inference_dispatch_receipt;
mod inference_outbox_release;
mod inspiration_audit;
mod inspiration_defaults;
mod inspiration_interactions;
mod inspiration_pool;
mod inspiration_pool_write;
mod inspiration_write;
mod items_gateway;
mod js_number;
mod local_agent_messages;
mod message_deletions;
mod onboarding_usecases;
#[cfg(test)]
mod operation_route_tests;
mod orchestrator_conversation;
mod orchestrator_questions;
mod permits;
mod personal_charge_receipt;
mod personal_charge_writer;
mod personal_chat_draft;
mod personal_privacy_snapshot;
mod personal_refund;
mod pg_json;
mod postgres;
mod project_chat_links;
mod project_task_chat_deletion;
mod project_task_sync_snapshot;
mod provider_spend_reads;
mod provider_spend_writer;
mod reminder_create;
mod reminder_owner_write;
mod reminder_system_write;
mod reminders;
mod server_admin_grants;
mod session_revocation;
mod specification_writer;
mod storage_billing;
mod storage_metering;
mod sub_chat_orchestration;
mod sync_commit_hints;
mod timeline_cards;
mod upload_image_index;
mod user_existence;
mod user_inspiration_opened;
mod user_inspiration_write;
mod user_inspirations;
mod workflow_authoring_commit;
mod workflow_authoring_reads;
mod workflow_authoring_write;
mod workflow_run_admission;
mod workflow_run_status;
mod workflow_runtime;
mod workflow_runtime_delivery;
mod write_accountability;

use std::{env, io, net::SocketAddr, sync::Arc, time::Duration};

use axum::{
    Router,
    http::{HeaderMap, StatusCode, header},
    routing::get,
};
use serde::Deserialize;
use subtle::ConstantTimeEq;
use thiserror::Error;
use tokio::{net::TcpListener, signal, sync::Semaphore};
use zeroize::Zeroizing;

const MAX_DATABASE_CONNECTIONS: u32 = 8;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Deserialize)]
struct ReadLimit {
    limit: u16,
}

impl ReadLimit {
    fn checked(self) -> Result<i64, StatusCode> {
        (1..=500)
            .contains(&self.limit)
            .then_some(i64::from(self.limit))
            .ok_or(StatusCode::BAD_REQUEST)
    }
}

#[derive(Clone)]
struct State {
    pool: sqlx::PgPool,
    read_token: Arc<Zeroizing<String>>,
    permits: Arc<Semaphore>,
}

impl State {
    fn authorize(&self, headers: &HeaderMap) -> Result<(), StatusCode> {
        authorize(headers, &self.read_token)
    }
}

fn authorize(headers: &HeaderMap, token: &str) -> Result<(), StatusCode> {
    let supplied = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.as_bytes().strip_prefix(b"Bearer "))
        .ok_or(StatusCode::UNAUTHORIZED)?;
    if !bool::from(supplied.ct_eq(token.as_bytes())) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    Ok(())
}

/// The operation of an `/internal/v1/<area>/<operation>` request: its last path segment.
///
/// Areas give large-body operations their own literal route (each with its own body limit)
/// next to the `{operation}` route, so handlers read the operation from the path itself;
/// a `Path` extractor fails with 500 on the literal routes.
pub(crate) fn operation_from_path(path: &str) -> String {
    path.rsplit('/').next().unwrap_or_default().to_owned()
}

fn valid_language(language: &str) -> bool {
    (2..=10).contains(&language.len()) && language.bytes().all(|byte| byte.is_ascii_lowercase())
}

/// Validate the canonical lowercase SHA-256 form shared by the existing owner lookups.
fn valid_owner_hash(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

#[derive(Error, Debug)]
enum StartupError {
    #[error("required configuration {0} is missing")]
    Missing(&'static str),
    #[error("invalid configuration {0}")]
    Invalid(&'static str),
    #[error("no data layer workloads are configured")]
    NoWorkloads,
    #[error("Postgres is unavailable to the configured data role")]
    Database,
    #[error("data layer listener failed: {0}")]
    Listener(#[from] io::Error),
}

fn env_secret(name: &'static str) -> Result<Zeroizing<String>, StartupError> {
    env::var(name)
        .map(Zeroizing::new)
        .map_err(|_| StartupError::Missing(name))
}

fn scoped_token(name: &'static str) -> Result<Zeroizing<String>, StartupError> {
    let token = env_secret(name)?;
    if token.len() != 64 || !token.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(StartupError::Invalid(name));
    }
    Ok(token)
}

fn optional_secret(name: &'static str) -> Result<Option<Zeroizing<String>>, StartupError> {
    match env::var(name) {
        Ok(value) => Ok(Some(Zeroizing::new(value))),
        Err(env::VarError::NotPresent) => Ok(None),
        Err(env::VarError::NotUnicode(_)) => Err(StartupError::Invalid(name)),
    }
}

#[tokio::main(worker_threads = 2)]
async fn main() {
    if let Err(error) = run().await {
        eprintln!("{error}");
        std::process::exit(1);
    }
}

async fn run() -> Result<(), StartupError> {
    let bind: SocketAddr = match env::var("OPENMATES_DATA_BIND") {
        Ok(value) => value
            .parse()
            .map_err(|_| StartupError::Invalid("OPENMATES_DATA_BIND"))?,
        Err(env::VarError::NotPresent) => SocketAddr::from(([127, 0, 0, 1], 8073)),
        Err(env::VarError::NotUnicode(_)) => {
            return Err(StartupError::Invalid("OPENMATES_DATA_BIND"));
        }
    };
    let mut router = Router::new();
    let mut workload_tokens = Vec::new();
    let mut health_pool: Option<sqlx::PgPool> = None;
    let mut questions_token = None;
    if let Some(url) = optional_secret("OPENMATES_DATA_DATABASE_URL")? {
        let token = register_token("OPENMATES_DATA_INSPIRATIONS_TOKEN", &mut workload_tokens)?;
        let pool = postgres::connect(&url).await?;
        health_pool.get_or_insert_with(|| pool.clone());
        router = router.merge(public_inspirations(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_WRITER_DATABASE_URL")? {
        let write_token = register_token(
            "OPENMATES_DATA_INSPIRATIONS_WRITE_TOKEN",
            &mut workload_tokens,
        )?;
        let writer_pool = postgres::connect_writer(&url).await?;
        health_pool.get_or_insert_with(|| writer_pool.clone());
        router = router.merge(inspiration_write::router(writer_pool, write_token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_AUDIT_DATABASE_URL")? {
        let audit_token = register_token(
            "OPENMATES_DATA_INSPIRATIONS_AUDIT_TOKEN",
            &mut workload_tokens,
        )?;
        let audit_pool = postgres::connect_auditor(&url).await?;
        health_pool.get_or_insert_with(|| audit_pool.clone());
        router = router.merge(inspiration_audit::router(audit_pool, audit_token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_COUNTER_DATABASE_URL")? {
        let counter_token = register_token(
            "OPENMATES_DATA_INSPIRATIONS_COUNTER_TOKEN",
            &mut workload_tokens,
        )?;
        let counter_pool = postgres::connect_counter(&url).await?;
        health_pool.get_or_insert_with(|| counter_pool.clone());
        router = router.merge(inspiration_interactions::router(
            counter_pool,
            counter_token,
        ));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_POOL_WRITER_DATABASE_URL")? {
        let pool_token = register_token(
            "OPENMATES_DATA_INSPIRATIONS_POOL_WRITE_TOKEN",
            &mut workload_tokens,
        )?;
        let pool_writer = postgres::connect_pool_writer(&url).await?;
        health_pool.get_or_insert_with(|| pool_writer.clone());
        router = router.merge(inspiration_pool_write::router(pool_writer, pool_token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_USER_INSPIRATIONS_DATABASE_URL")? {
        const USER_INSPIRATIONS_CONNECTIONS: u32 = 2;
        let token = register_token(
            "OPENMATES_DATA_USER_INSPIRATIONS_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_workload(&url, USER_INSPIRATIONS_CONNECTIONS).await?;
        router = router.merge(user_inspirations::router(
            pool,
            token,
            USER_INSPIRATIONS_CONNECTIONS as usize,
        ));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_USER_INSPIRATIONS_OPEN_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_USER_INSPIRATIONS_OPEN_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_write_workload(&url).await?;
        health_pool.get_or_insert_with(|| pool.clone());
        router = router.merge(user_inspiration_opened::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_USER_INSPIRATIONS_WRITE_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_USER_INSPIRATIONS_WRITE_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_write_workload(&url).await?;
        health_pool.get_or_insert_with(|| pool.clone());
        router = router.merge(user_inspiration_write::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_HEALTH_DATABASE_URL")? {
        const HEALTH_CONNECTIONS: u32 = 2;
        let token = register_token("OPENMATES_DATA_HEALTH_READ_TOKEN", &mut workload_tokens)?;
        let pool = postgres::connect_read_workload(&url, HEALTH_CONNECTIONS).await?;
        router = router.merge(health_events::router(
            pool,
            token,
            HEALTH_CONNECTIONS as usize,
        ));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_HEALTH_WRITE_DATABASE_URL")? {
        let token = register_token("OPENMATES_DATA_HEALTH_WRITE_TOKEN", &mut workload_tokens)?;
        let pool = postgres::connect_write_workload(&url).await?;
        health_pool.get_or_insert_with(|| pool.clone());
        router = router.merge(health_event_write::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_ONBOARDING_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_ONBOARDING_WRITE_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_write_workload(&url).await?;
        health_pool.get_or_insert_with(|| pool.clone());
        router = router.merge(onboarding_usecases::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_ANALYTICS_READ_DATABASE_URL")? {
        const ANALYTICS_CONNECTIONS: u32 = 2;
        let token = register_token("OPENMATES_DATA_ANALYTICS_READ_TOKEN", &mut workload_tokens)?;
        let pool = postgres::connect_read_workload(&url, ANALYTICS_CONNECTIONS).await?;
        router = router.merge(app_analytics::reader(
            pool,
            token,
            ANALYTICS_CONNECTIONS as usize,
        ));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_ANALYTICS_WRITE_DATABASE_URL")? {
        let token = register_token("OPENMATES_DATA_ANALYTICS_WRITE_TOKEN", &mut workload_tokens)?;
        let pool = postgres::connect_write_workload(&url).await?;
        health_pool.get_or_insert_with(|| pool.clone());
        router = router.merge(app_analytics::writer(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_ANALYTICS_ROLLUP_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_ANALYTICS_ROLLUP_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_write_workload(&url).await?;
        health_pool.get_or_insert_with(|| pool.clone());
        router = router.merge(app_analytics_rollup::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_REMINDERS_READ_DATABASE_URL")? {
        const REMINDER_CONNECTIONS: u32 = 2;
        let token = register_token("OPENMATES_DATA_REMINDERS_READ_TOKEN", &mut workload_tokens)?;
        let pool = postgres::connect_read_workload(&url, REMINDER_CONNECTIONS).await?;
        router = router.merge(reminders::router(
            pool,
            token,
            REMINDER_CONNECTIONS as usize,
        ));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_REMINDERS_SYSTEM_DATABASE_URL")? {
        const REMINDER_SYSTEM_CONNECTIONS: u32 = 2;
        let token = register_token(
            "OPENMATES_DATA_REMINDERS_SYSTEM_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_workload(&url, REMINDER_SYSTEM_CONNECTIONS).await?;
        router = router.merge(reminders::system_reader(
            pool,
            token,
            REMINDER_SYSTEM_CONNECTIONS as usize,
        ));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_REMINDERS_CREATE_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_REMINDERS_CREATE_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_reminder_writer(&url).await?;
        health_pool.get_or_insert_with(|| pool.clone());
        router = router.merge(reminder_create::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_REMINDERS_OWNER_WRITE_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_REMINDERS_OWNER_WRITE_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_reminder_writer(&url).await?;
        health_pool.get_or_insert_with(|| pool.clone());
        router = router.merge(reminder_owner_write::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_REMINDERS_SYSTEM_WRITE_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_REMINDERS_SYSTEM_WRITE_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_reminder_writer(&url).await?;
        health_pool.get_or_insert_with(|| pool.clone());
        router = router.merge(reminder_system_write::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_USER_EXISTENCE_DATABASE_URL")? {
        const USER_EXISTENCE_CONNECTIONS: u32 = 2;
        let token = register_token("OPENMATES_DATA_USER_EXISTENCE_TOKEN", &mut workload_tokens)?;
        let pool = postgres::connect_read_workload(&url, USER_EXISTENCE_CONNECTIONS).await?;
        router = router.merge(user_existence::router(
            pool,
            token,
            USER_EXISTENCE_CONNECTIONS as usize,
        ));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_SERVER_ADMIN_DATABASE_URL")? {
        let token = register_token("OPENMATES_DATA_SERVER_ADMIN_TOKEN", &mut workload_tokens)?;
        let pool = postgres::connect_write_workload(&url).await?;
        health_pool.get_or_insert_with(|| pool.clone());
        router = router.merge(server_admin_grants::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_SERVER_ADMIN_PROJECTION_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_SERVER_ADMIN_PROJECTION_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 2).await?;
        router = router.merge(server_admin_grants::account_projection(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_EMAIL_FEEDBACK_DATABASE_URL")? {
        let token = register_token("OPENMATES_DATA_EMAIL_FEEDBACK_TOKEN", &mut workload_tokens)?;
        let pool = postgres::connect_read_write_workload(&url, 2).await?;
        router = router.merge(email_feedback::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_ACCOUNT_PROFILE_DATABASE_URL")? {
        let token = register_token("OPENMATES_DATA_ACCOUNT_PROFILE_TOKEN", &mut workload_tokens)?;
        let pool = postgres::connect_read_write_workload(&url, 2).await?;
        router = router.merge(account_profile::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_WORKFLOW_AUTHORING_READ_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_WORKFLOW_AUTHORING_READ_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_workload(&url, 4).await?;
        router = router.merge(workflow_authoring_reads::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_WORKFLOW_RUN_STATUS_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_WORKFLOW_RUN_STATUS_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 2).await?;
        router = router.merge(workflow_run_status::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_SESSION_REVOCATION_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_SESSION_REVOCATION_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 2).await?;
        router = router.merge(session_revocation::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_EMBED_SCOPED_READ_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_EMBED_SCOPED_READ_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_workload(&url, 4).await?;
        router = router.merge(embed_scoped_reads::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_CHAT_RECOVERY_STATUS_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_CHAT_RECOVERY_STATUS_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_workload(&url, 4).await?;
        router = router.merge(chat_recovery_status::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_CHAT_QUEUE_READ_DATABASE_URL")? {
        let token = register_token("OPENMATES_DATA_CHAT_QUEUE_READ_TOKEN", &mut workload_tokens)?;
        let pool = postgres::connect_read_workload(&url, 4).await?;
        router = router.merge(chat_queue_reads::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_CHAT_MESSAGE_VERSION_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_CHAT_MESSAGE_VERSION_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        router = router.merge(chat_queue_reads::version_writer(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_PERSONAL_CHARGE_READ_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_PERSONAL_CHARGE_READ_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_workload(&url, 4).await?;
        router = router.merge(personal_charge_receipt::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_PERSONAL_CHARGE_WRITE_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_PERSONAL_CHARGE_WRITE_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        router = router.merge(personal_charge_writer::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_PERSONAL_REFUND_DATABASE_URL")? {
        let token = register_token("OPENMATES_DATA_PERSONAL_REFUND_TOKEN", &mut workload_tokens)?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        router = router.merge(personal_refund::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_SUB_CHAT_ORCHESTRATION_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_SUB_CHAT_ORCHESTRATION_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        questions_token = Some(token.clone());
        router = router.merge(sub_chat_orchestration::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_ACCOUNT_SESSION_REFRESH_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_ACCOUNT_SESSION_REFRESH_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        router = router.merge(account_session_refresh::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_ACCOUNT_SESSION_LOGIN_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_ACCOUNT_SESSION_LOGIN_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        router = router.merge(account_session_login::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_ACCOUNT_SECURITY_METADATA_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_ACCOUNT_SECURITY_METADATA_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 2).await?;
        router = router.merge(account_profile::security_metadata_router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_ACCOUNT_SETTINGS_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_ACCOUNT_SETTINGS_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 2).await?;
        router = router.merge(account_settings::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_ACCOUNT_BILLING_DATABASE_URL")? {
        let token = register_token("OPENMATES_DATA_ACCOUNT_BILLING_TOKEN", &mut workload_tokens)?;
        let pool = postgres::connect_read_write_workload(&url, 2).await?;
        router = router.merge(account_billing::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_ACCOUNT_SAFETY_DATABASE_URL")? {
        let token = register_token("OPENMATES_DATA_ACCOUNT_SAFETY_TOKEN", &mut workload_tokens)?;
        let pool = postgres::connect_read_write_workload(&url, 2).await?;
        router = router.merge(account_safety::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_ACCOUNT_CREDENTIALS_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_ACCOUNT_CREDENTIALS_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 2).await?;
        router = router.merge(account_credentials::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_ACCOUNT_DELETION_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_ACCOUNT_DELETION_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 2).await?;
        router = router.merge(account_deletion::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_INFERENCE_DISPATCH_RECEIPT_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_INFERENCE_DISPATCH_RECEIPT_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        router = router.merge(inference_dispatch_receipt::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_CHAT_INFERENCE_LIFECYCLE_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_CHAT_INFERENCE_LIFECYCLE_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        router = router.merge(chat_inference_lifecycle::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_PROJECT_TASK_CHAT_DELETION_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_PROJECT_TASK_CHAT_DELETION_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        router = router.merge(project_task_chat_deletion::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_TIMELINE_CARDS_DATABASE_URL")? {
        let token = register_token("OPENMATES_DATA_TIMELINE_CARDS_TOKEN", &mut workload_tokens)?;
        let limits = timeline_cards::Limits::read(|name| env::var(name).ok())
            .map_err(StartupError::Invalid)?;
        let pool = postgres::connect_read_write_workload(&url, 2).await?;
        router = router.merge(timeline_cards::router(pool, token, limits));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_LOCAL_AGENT_MESSAGES_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_LOCAL_AGENT_MESSAGES_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        router = router.merge(local_agent_messages::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_PROJECT_CHAT_LINKS_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_PROJECT_CHAT_LINKS_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_workload(&url, 4).await?;
        router = router.merge(project_chat_links::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_PROJECT_TASK_SYNC_SNAPSHOT_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_PROJECT_TASK_SYNC_SNAPSHOT_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        router = router.merge(project_task_sync_snapshot::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_PROVIDER_SPEND_READ_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_PROVIDER_SPEND_READ_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_workload(&url, 4).await?;
        router = router.merge(provider_spend_reads::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_PROVIDER_SPEND_WRITE_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_PROVIDER_SPEND_WRITE_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        if optional_secret("OPENMATES_DATA_TIMELINE_CREDIT_TOKEN")?.is_some() {
            let token =
                register_token("OPENMATES_DATA_TIMELINE_CREDIT_TOKEN", &mut workload_tokens)?;
            router = router.merge(provider_spend_writer::timeline_router(pool.clone(), token));
        }
        router = router.merge(provider_spend_writer::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_SPECIFICATION_WRITE_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_SPECIFICATION_WRITE_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        router = router.merge(specification_writer::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_STORAGE_METERING_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_STORAGE_METERING_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_workload(&url, 4).await?;
        router = router.merge(storage_metering::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_STORAGE_BILLING_DATABASE_URL")? {
        let token = register_token("OPENMATES_DATA_STORAGE_BILLING_TOKEN", &mut workload_tokens)?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        router = router.merge(storage_billing::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_INFERENCE_OUTBOX_RELEASE_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_INFERENCE_OUTBOX_RELEASE_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        router = router.merge(inference_outbox_release::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_ACCOUNT_ACCESS_IDENTITY_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_ACCOUNT_ACCESS_IDENTITY_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_workload(&url, 4).await?;
        router = router.merge(account_access_identity::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_ACCOUNT_SIGNUP_DATABASE_URL")? {
        let token = register_token("OPENMATES_DATA_ACCOUNT_SIGNUP_TOKEN", &mut workload_tokens)?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        router = router.merge(account_signup::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_WORKFLOW_RUN_ADMISSION_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_WORKFLOW_RUN_ADMISSION_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        router = router.merge(workflow_run_admission::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_WORKFLOW_RUNTIME_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_WORKFLOW_RUNTIME_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        router = router.merge(workflow_runtime::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_WORKFLOW_AUTHORING_WRITE_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_WORKFLOW_AUTHORING_WRITE_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        router = router.merge(workflow_authoring_write::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_CHAT_ARCHIVE_DATABASE_URL")? {
        let token = register_token("OPENMATES_DATA_CHAT_ARCHIVE_TOKEN", &mut workload_tokens)?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        router = router.merge(chat_archive::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_CHAT_QUEUE_DISPATCH_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_CHAT_QUEUE_DISPATCH_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        router = router.merge(chat_queue_dispatch::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_CHAT_QUEUE_REVISION_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_CHAT_QUEUE_REVISION_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        router = router.merge(chat_queue_revision::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_CHAT_RECOVERY_JOBS_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_CHAT_RECOVERY_JOBS_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        router = router.merge(chat_recovery_jobs::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_CHAT_RECOVERY_OUTPUTS_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_CHAT_RECOVERY_OUTPUTS_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        router = router.merge(chat_recovery_outputs::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_CHAT_RECOVERY_LEGACY_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_CHAT_RECOVERY_LEGACY_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        router = router.merge(chat_recovery_legacy::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_CHAT_TURN_ADMISSION_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_CHAT_TURN_ADMISSION_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        router = router.merge(chat_turn_admission::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_CHAT_METADATA_RECOVERY_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_CHAT_METADATA_RECOVERY_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        router = router.merge(chat_metadata_recovery::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_CHAT_RECOVERY_PRODUCERS_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_CHAT_RECOVERY_PRODUCERS_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        router = router.merge(chat_recovery_producers::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_CHAT_RECOVERY_OUTPUT_READS_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_CHAT_RECOVERY_OUTPUT_READS_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        router = router.merge(chat_recovery_output_reads::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_EMBED_VERSION_DATABASE_URL")? {
        let token = register_token("OPENMATES_DATA_EMBED_VERSION_TOKEN", &mut workload_tokens)?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        router = router.merge(embed_version::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_ANONYMOUS_USAGE_DATABASE_URL")? {
        let token = register_token("OPENMATES_DATA_ANONYMOUS_USAGE_TOKEN", &mut workload_tokens)?;
        let pool = postgres::connect_read_write_workload(&url, 4).await?;
        router = router.merge(anonymous_usage::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_PRIVACY_SNAPSHOT_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_PRIVACY_SNAPSHOT_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, 2).await?;
        router = router.merge(personal_privacy_snapshot::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_CHAT_PREFERENCES_DATABASE_URL")? {
        const CHAT_PREFERENCE_CONNECTIONS: u32 = 2;
        let token = register_token(
            "OPENMATES_DATA_CHAT_PREFERENCES_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_workload(&url, CHAT_PREFERENCE_CONNECTIONS).await?;
        router = router.merge(chat_model_preferences::router(
            pool,
            token,
            CHAT_PREFERENCE_CONNECTIONS as usize,
        ));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_UPLOAD_IMAGE_INDEX_DATABASE_URL")? {
        const UPLOAD_IMAGE_CONNECTIONS: u32 = 2;
        let token = register_token(
            "OPENMATES_DATA_UPLOAD_IMAGE_INDEX_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_workload(&url, UPLOAD_IMAGE_CONNECTIONS).await?;
        router = router.merge(upload_image_index::router(
            pool,
            token,
            UPLOAD_IMAGE_CONNECTIONS as usize,
        ));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_CHAT_PREFERENCES_WRITE_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_CHAT_PREFERENCES_WRITE_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_write_workload(&url).await?;
        health_pool.get_or_insert_with(|| pool.clone());
        router = router.merge(chat_model_preferences::writer(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_CHAT_CLEANUP_DATABASE_URL")? {
        let token = register_token("OPENMATES_DATA_CHAT_CLEANUP_TOKEN", &mut workload_tokens)?;
        let pool = postgres::connect_write_workload(&url).await?;
        health_pool.get_or_insert_with(|| pool.clone());
        router = router.merge(chat_cleanup_gate::router(pool, token));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_PERSONAL_CHAT_DRAFT_DATABASE_URL")? {
        let token = register_token(
            "OPENMATES_DATA_PERSONAL_CHAT_DRAFT_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_personal_draft_writer(&url).await?;
        health_pool.get_or_insert_with(|| pool.clone());
        router = router.merge(personal_chat_draft::router(pool, token));
    }
    let mut consents = None;
    let mut consent_writer = None;
    let items_url = optional_secret("OPENMATES_DATA_ITEMS_DATABASE_URL")?;
    let billing_url = optional_secret("OPENMATES_DATA_BILLING_ITEMS_WRITE_DATABASE_URL")?;
    if billing_url.is_some() && items_url.is_none() {
        return Err(StartupError::Missing("OPENMATES_DATA_ITEMS_DATABASE_URL"));
    }
    if let Some(url) = items_url {
        let token = register_token("OPENMATES_DATA_ITEMS_TOKEN", &mut workload_tokens)?;
        let default_limit = match optional_secret("OPENMATES_DATA_ITEMS_LIMIT_DEFAULT")? {
            Some(value) => value
                .parse::<i64>()
                .ok()
                .filter(|limit| *limit >= 0)
                .ok_or(StartupError::Invalid("OPENMATES_DATA_ITEMS_LIMIT_DEFAULT"))?,
            // Directus QUERY_LIMIT_DEFAULT.
            None => 100,
        };
        let pool = postgres::connect_read_workload(&url, items_gateway::CONNECTIONS).await?;
        consents = Some(pool.clone());
        // Mutations are a separate workload: own login, pool and token.
        let writer = match optional_secret("OPENMATES_DATA_ITEMS_WRITE_DATABASE_URL")? {
            Some(write_url) => {
                let write_token =
                    register_token("OPENMATES_DATA_ITEMS_WRITE_TOKEN", &mut workload_tokens)?;
                let write_pool =
                    postgres::connect_items_writer(&write_url, items_gateway::WRITE_CONNECTIONS)
                        .await?;
                consent_writer = Some(write_pool.clone());
                Some((write_pool, write_token))
            }
            None => None,
        };
        let billing_writer = match billing_url {
            Some(url) => {
                let token = register_token(
                    "OPENMATES_DATA_BILLING_ITEMS_WRITE_TOKEN",
                    &mut workload_tokens,
                )?;
                let pool =
                    postgres::connect_items_writer(&url, items_gateway::WRITE_CONNECTIONS).await?;
                Some((pool, token))
            }
            None => None,
        };
        router = router.merge(
            items_gateway::router(pool, token, default_limit, writer, billing_writer).await?,
        );
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_CHAT_MESSAGE_WINDOW_DATABASE_URL")? {
        const MESSAGE_WINDOW_CONNECTIONS: u32 = 4;
        let token = register_token(
            "OPENMATES_DATA_CHAT_MESSAGE_WINDOW_TOKEN",
            &mut workload_tokens,
        )?;
        let pool = postgres::connect_read_write_workload(&url, MESSAGE_WINDOW_CONNECTIONS).await?;
        router = router.merge(chat_message_window::router(
            pool,
            token,
            MESSAGE_WINDOW_CONNECTIONS as usize,
        ));
    }
    if let Some(url) = optional_secret("OPENMATES_DATA_CHAT_SYNC_FEED_DATABASE_URL")? {
        const SYNC_FEED_CONNECTIONS: u32 = 4;
        let token = register_token("OPENMATES_DATA_CHAT_SYNC_FEED_TOKEN", &mut workload_tokens)?;
        // Not a read-only pool: the first read of a scope inserts its clock row (grant-limited).
        let pool = postgres::connect_read_write_workload(&url, SYNC_FEED_CONNECTIONS).await?;
        router = router.merge(chat_sync_feed::router(
            pool,
            token,
            SYNC_FEED_CONNECTIONS as usize,
        ));
    }
    if let Some(token) = questions_token {
        router = router
            .merge(orchestrator_questions::router(token.clone(), consents))
            .merge(orchestrator_conversation::router(token, consent_writer));
    }
    router = router.merge(health::router(health_pool));
    sync_commit_hints::configure(&mut workload_tokens).await?;
    chat_sync_retention::configure().await?;
    if workload_tokens.is_empty() {
        return Err(StartupError::NoWorkloads);
    }
    drop(workload_tokens);
    let listener = TcpListener::bind(bind).await?;
    axum::serve(
        listener,
        router.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown())
    .await?;
    Ok(())
}

fn public_inspirations(pool: sqlx::PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route(
            "/internal/v1/inspiration-defaults",
            get(inspiration_defaults::list),
        )
        .route("/internal/v1/inspiration-pool", get(inspiration_pool::list))
        .route(
            "/internal/v1/inspiration-pool/by-video",
            get(inspiration_pool::by_video),
        )
        .route(
            "/internal/v1/inspiration-pool/audit",
            get(inspiration_pool::audit),
        )
        .route(
            "/internal/v1/inspiration-defaults/audit",
            get(inspiration_defaults::audit),
        )
        .route(
            "/internal/v1/inspiration-defaults/health",
            get(inspiration_defaults::health),
        )
        .route(
            "/internal/v1/inspiration-pool/languages",
            get(inspiration_pool::languages),
        )
        .with_state(State {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(MAX_DATABASE_CONNECTIONS as usize)),
        })
}

fn register_token(
    name: &'static str,
    existing: &mut Vec<Zeroizing<String>>,
) -> Result<Zeroizing<String>, StartupError> {
    let token = scoped_token(name)?;
    if existing
        .iter()
        .any(|other| bool::from(other.as_bytes().ct_eq(token.as_bytes())))
    {
        return Err(StartupError::Invalid(name));
    }
    existing.push(token.clone());
    Ok(token)
}

async fn shutdown() {
    #[cfg(unix)]
    if let Ok(mut term) = signal::unix::signal(signal::unix::SignalKind::terminate()) {
        tokio::select! {
            _ = term.recv() => {}
            _ = signal::ctrl_c() => {}
        }
        return;
    }
    let _ = signal::ctrl_c().await;
}
