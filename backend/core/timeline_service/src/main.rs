//! Start the timeline service: read the settings, connect the two steps, serve.

use std::{collections::HashSet, env, process::ExitCode, sync::Arc, time::Duration};

use openmates_timeline_service::{
    cards::{self, Cards, OpenCalls},
    money::Money,
    pace::Pace,
    written::WrittenPictures,
};
use zeroize::Zeroizing;

const MAX_OUTPUT_TOKENS: u32 = 2_500;
const REQUESTS_PER_MINUTE: u32 = 20;
const REQUESTS_PER_MINUTE_TOGETHER: u32 = 120;
const BOOKING_TIMEOUT: Duration = Duration::from_secs(15);

/// The service does not start with a missing or broken setting. The value is never shown.
#[derive(thiserror::Error, Debug)]
enum StartupError {
    #[error("the setting {0} is missing")]
    Missing(&'static str),
    #[error("the setting {0} cannot be used")]
    Invalid(&'static str),
    #[error("the built-in {0} cannot be read")]
    BuiltIn(&'static str),
    #[error(transparent)]
    Http(#[from] reqwest::Error),
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

fn setting(name: &'static str) -> Result<String, StartupError> {
    env::var(name)
        .ok()
        .filter(|value| !value.is_empty())
        .ok_or(StartupError::Missing(name))
}

fn secret(name: &'static str) -> Result<Zeroizing<String>, StartupError> {
    let value = Zeroizing::new(setting(name)?);
    if value.len() < 32 {
        return Err(StartupError::Invalid(name));
    }
    Ok(value)
}

/// The accounts of a switch; nobody when it is not set.
fn listed(name: &'static str) -> Result<HashSet<String>, StartupError> {
    cards::accounts(&env::var(name).unwrap_or_default()).map_err(|_| StartupError::Invalid(name))
}

fn cards() -> Result<Cards, StartupError> {
    let accounts = listed("OPENMATES_TIMELINE_CARDS_ACCOUNTS")?;
    let older_accounts = listed("OPENMATES_TIMELINE_CARDS_OLDER_ACCOUNTS")?;
    println!(
        "timeline cards: on for {} accounts, older chats for {}",
        accounts.len(),
        older_accounts.intersection(&accounts).count()
    );
    Ok(Cards {
        pace: Pace::new(REQUESTS_PER_MINUTE, REQUESTS_PER_MINUTE_TOGETHER),
        accounts,
        older_accounts,
        money: Money {
            http: reqwest::Client::builder()
                .timeout(BOOKING_TIMEOUT)
                .redirect(reqwest::redirect::Policy::none())
                .no_proxy()
                .build()?,
            address: setting("OPENMATES_TIMELINE_DATA_URL")?,
            limits_token: secret("OPENMATES_DATA_TIMELINE_CARDS_TOKEN")?,
            ledger_token: secret("OPENMATES_DATA_TIMELINE_CREDIT_TOKEN")?,
        },
        model: serde_json::from_str(include_str!("../config/model.json"))
            .map_err(|_| StartupError::BuiltIn("model"))?,
        max_output_tokens: MAX_OUTPUT_TOKENS,
        open: OpenCalls::default(),
        written: WrittenPictures::default(),
        credit_ended: false.into(),
    })
}

#[tokio::main]
async fn main() -> ExitCode {
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("timeline service: {error}");
            ExitCode::FAILURE
        }
    }
}

async fn run() -> Result<(), StartupError> {
    let token = secret("OPENMATES_TIMELINE_SERVICE_TOKEN")?;
    let steps = cards::router(Arc::new(cards()?), &token);
    let listener = tokio::net::TcpListener::bind(setting("OPENMATES_TIMELINE_BIND")?).await?;
    axum::serve(listener, steps)
        .with_graceful_shutdown(async {
            let mut stop =
                match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
                    Ok(stop) => stop,
                    Err(_) => return std::future::pending().await,
                };
            stop.recv().await;
        })
        .await?;
    Ok(())
}
