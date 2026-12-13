//! Private Rust data service for OpenMates backend workloads.
//! The first read serves curated defaults for feature.daily-inspiration.
//! Python continues to own the public route, policy, caching and writes.

mod inspiration_defaults;
mod postgres;

use std::{env, io, net::SocketAddr, sync::Arc, time::Duration};

use axum::{Router, routing::get};
use thiserror::Error;
use tokio::{net::TcpListener, signal, sync::Semaphore};
use zeroize::Zeroizing;

const MAX_DATABASE_CONNECTIONS: u32 = 8;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Clone)]
struct State {
    pool: sqlx::PgPool,
    read_token: Arc<Zeroizing<String>>,
    permits: Arc<Semaphore>,
}

#[derive(Error, Debug)]
enum StartupError {
    #[error("required configuration {0} is missing")]
    Missing(&'static str),
    #[error("invalid configuration {0}")]
    Invalid(&'static str),
    #[error("Postgres is unavailable to the read role")]
    Database,
    #[error("data layer listener failed: {0}")]
    Listener(#[from] io::Error),
}

fn env_secret(name: &'static str) -> Result<Zeroizing<String>, StartupError> {
    env::var(name)
        .map(Zeroizing::new)
        .map_err(|_| StartupError::Missing(name))
}

#[tokio::main(worker_threads = 2)]
async fn main() {
    if let Err(error) = run().await {
        eprintln!("{error}");
        std::process::exit(1);
    }
}

async fn run() -> Result<(), StartupError> {
    let token = env_secret("OPENMATES_DATA_INSPIRATIONS_TOKEN")?;
    if token.len() != 64 || !token.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(StartupError::Invalid("OPENMATES_DATA_INSPIRATIONS_TOKEN"));
    }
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
    let router = Router::new()
        .route(
            "/internal/v1/inspiration-defaults",
            get(inspiration_defaults::list),
        )
        .with_state(State {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(MAX_DATABASE_CONNECTIONS as usize)),
        });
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
