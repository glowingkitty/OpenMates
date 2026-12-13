//! Private Rust data service for OpenMates backend workloads.
//! Internal reads serve curated defaults and candidate selection for feature.daily-inspiration.
//! Python continues to own the public route, policy, caching and writes.

mod inspiration_audit;
mod inspiration_defaults;
mod inspiration_pool;
mod inspiration_write;
mod postgres;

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

fn valid_language(language: &str) -> bool {
    (2..=10).contains(&language.len()) && language.bytes().all(|byte| byte.is_ascii_lowercase())
}

#[derive(Error, Debug)]
enum StartupError {
    #[error("required configuration {0} is missing")]
    Missing(&'static str),
    #[error("invalid configuration {0}")]
    Invalid(&'static str),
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
    let token = Arc::new(scoped_token("OPENMATES_DATA_INSPIRATIONS_TOKEN")?);
    let bind: SocketAddr = match env::var("OPENMATES_DATA_BIND") {
        Ok(value) => value
            .parse()
            .map_err(|_| StartupError::Invalid("OPENMATES_DATA_BIND"))?,
        Err(env::VarError::NotPresent) => SocketAddr::from(([127, 0, 0, 1], 8073)),
        Err(env::VarError::NotUnicode(_)) => {
            return Err(StartupError::Invalid("OPENMATES_DATA_BIND"));
        }
    };
    let database_url = env_secret("OPENMATES_DATA_DATABASE_URL")?;
    let pool = postgres::connect(&database_url).await?;
    let listener = TcpListener::bind(bind).await?;
    let mut router = Router::new()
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
            "/internal/v1/inspiration-pool/languages",
            get(inspiration_pool::languages),
        )
        .with_state(State {
            pool,
            read_token: token.clone(),
            permits: Arc::new(Semaphore::new(MAX_DATABASE_CONNECTIONS as usize)),
        });
    let mut writer_token = None;
    if let Some(url) = optional_secret("OPENMATES_DATA_WRITER_DATABASE_URL")? {
        let write_token = scoped_token("OPENMATES_DATA_INSPIRATIONS_WRITE_TOKEN")?;
        if bool::from(token.as_bytes().ct_eq(write_token.as_bytes())) {
            return Err(StartupError::Invalid(
                "OPENMATES_DATA_INSPIRATIONS_WRITE_TOKEN",
            ));
        }
        let writer_pool = postgres::connect_writer(&url).await?;
        writer_token = Some(write_token.clone());
        router = router.merge(inspiration_write::router(writer_pool, write_token));
    }
    const AUDIT_TOKEN: &str = "OPENMATES_DATA_INSPIRATIONS_AUDIT_TOKEN";
    if let Some(url) = optional_secret("OPENMATES_DATA_AUDIT_DATABASE_URL")? {
        let audit_token = scoped_token(AUDIT_TOKEN)?;
        if bool::from(token.as_bytes().ct_eq(audit_token.as_bytes()))
            || writer_token
                .as_ref()
                .is_some_and(|writer| bool::from(writer.as_bytes().ct_eq(audit_token.as_bytes())))
        {
            return Err(StartupError::Invalid(AUDIT_TOKEN));
        }
        let audit_pool = postgres::connect_auditor(&url).await?;
        router = router.merge(inspiration_audit::router(audit_pool, audit_token));
    }
    axum::serve(listener, router)
        .with_graceful_shutdown(shutdown())
        .await?;
    Ok(())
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
