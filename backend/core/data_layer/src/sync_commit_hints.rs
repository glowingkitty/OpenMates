//! Forward content-free PostgreSQL commit hints. The durable replay log remains
//! authoritative when a hint is delayed or dropped during reconnection.

use axum::{
    body::Body,
    http::{HeaderValue, Method, Request, header},
};
use hyper::client::conn::http1;
use hyper_util::rt::TokioIo;
use serde_json::{Value, json};
use sqlx::postgres::PgListener;
use std::{collections::BTreeMap, sync::Arc, time::Duration};
use tokio::{
    net::TcpStream,
    time::{Instant, sleep, sleep_until, timeout},
};
use zeroize::Zeroizing;

use super::{StartupError, optional_secret, register_token};

const MAX_PENDING: usize = 10_000;
const MAX_BATCH: usize = 500;
const FIRST_BATCH_DELAY: Duration = Duration::from_millis(50);
const RETRY_DELAY: Duration = Duration::from_secs(2);
const DELIVERY_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Clone, Copy)]
pub(crate) enum Stream {
    Chat,
    ProjectTask,
}

impl Stream {
    fn channel(self) -> &'static str {
        match self {
            Self::Chat => "openmates_chat_sync",
            Self::ProjectTask => "openmates_task_sync",
        }
    }

    fn path(self) -> &'static str {
        match self {
            Self::Chat => "/internal/chat-sync/changed/rust",
            Self::ProjectTask => "/internal/task-sync/changed/rust",
        }
    }

    fn parse(self, payload: &str) -> Option<(&str, u64)> {
        let (scope, revision) = match self {
            Self::Chat => {
                let (scope, revision) = payload.split_once('|')?;
                if revision.is_empty()
                    || revision.len() > 19
                    || !revision.bytes().all(|byte| byte.is_ascii_digit())
                {
                    return None;
                }
                (scope, revision.parse().ok()?)
            }
            Self::ProjectTask => (payload, 0),
        };
        let (kind, hash) = scope.split_once(':')?;
        if !(matches!(kind, "personal" | "team") || matches!(self, Self::Chat) && kind == "user")
            || hash.len() != 64
            || !hash
                .bytes()
                .all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f'))
        {
            return None;
        }
        Some((scope, revision))
    }

    fn body(self, batch: &BTreeMap<String, u64>) -> Value {
        match self {
            Self::Chat => json!({
                "hints": batch.iter().map(|(scope, revision)| json!({
                    "scope": scope, "revision": revision.to_string(),
                })).collect::<Vec<_>>(),
            }),
            Self::ProjectTask => json!({ "scopes": batch.keys().collect::<Vec<_>>() }),
        }
    }
}

struct Destination {
    authority: String,
    token: HeaderValue,
}

/// Start both independent listeners when their database login is provisioned.
pub(crate) async fn configure(
    workload_tokens: &mut Vec<Zeroizing<String>>,
) -> Result<(), StartupError> {
    let Some(url) = optional_secret("OPENMATES_DATA_SYNC_HINTS_DATABASE_URL")? else {
        return Ok(());
    };
    const API_AUTHORITY: &str = "OPENMATES_DATA_SYNC_HINTS_API_AUTHORITY";
    let authority = optional_secret(API_AUTHORITY)?
        .map_or_else(|| "api:8000".to_owned(), |value| value.as_str().to_owned());
    if authority
        .parse::<axum::http::uri::Authority>()
        .ok()
        .and_then(|value| value.port_u16())
        .is_none()
        || authority.contains('@')
    {
        return Err(StartupError::Invalid(API_AUTHORITY));
    }
    const TOKEN: &str = "OPENMATES_DATA_SYNC_HINTS_TOKEN";
    let mut token = HeaderValue::from_str(&register_token(TOKEN, workload_tokens)?)
        .map_err(|_| StartupError::Invalid(TOKEN))?;
    token.set_sensitive(true);
    let destination = Arc::new(Destination { authority, token });
    for stream in [Stream::Chat, Stream::ProjectTask] {
        start(&url, stream, destination.clone())
            .await
            .map_err(|_| StartupError::Database)?;
    }
    Ok(())
}

/// Register one listener before accepting traffic so a bad database role fails startup.
async fn start(
    database_url: &str,
    stream: Stream,
    destination: Arc<Destination>,
) -> Result<(), sqlx::Error> {
    let mut listener = PgListener::connect(database_url).await?;
    listener.listen(stream.channel()).await?;
    tokio::spawn(forward(listener, stream, destination));
    Ok(())
}

fn coalesce(pending: &mut BTreeMap<String, u64>, scope: String, revision: u64) {
    if let Some(previous) = pending.get_mut(&scope) {
        *previous = (*previous).max(revision);
    } else if pending.len() < MAX_PENDING {
        pending.insert(scope, revision);
    }
}

async fn forward(mut listener: PgListener, stream: Stream, destination: Arc<Destination>) {
    let mut pending = BTreeMap::new();
    let mut next_batch = None;
    loop {
        tokio::select! {
            received = listener.recv() => match received {
                Ok(notification) => {
                    if let Some((scope, revision)) = stream.parse(notification.payload()) {
                        coalesce(&mut pending, scope.to_owned(), revision);
                        next_batch.get_or_insert_with(|| Instant::now() + FIRST_BATCH_DELAY);
                    }
                }
                Err(_) => {
                    eprintln!("{} listener reconnecting", stream.channel());
                    sleep(RETRY_DELAY).await;
                }
            },
            () = wait_for_batch(next_batch) => {
                let batch: BTreeMap<_, _> = (0..MAX_BATCH).map_while(|_| pending.pop_first()).collect();
                if !send(&destination, stream, &batch).await {
                    eprintln!("{} hint delivery deferred", stream.channel());
                    for (scope, revision) in batch {
                        coalesce(&mut pending, scope, revision);
                    }
                }
                next_batch = (!pending.is_empty()).then(|| Instant::now() + RETRY_DELAY);
            }
        }
    }
}

async fn wait_for_batch(deadline: Option<Instant>) {
    match deadline {
        Some(deadline) => sleep_until(deadline).await,
        None => std::future::pending().await,
    }
}

async fn send(destination: &Destination, stream: Stream, batch: &BTreeMap<String, u64>) -> bool {
    timeout(DELIVERY_TIMEOUT, async {
        let socket = TcpStream::connect(&destination.authority).await.ok()?;
        let (mut client, connection) = http1::handshake(TokioIo::new(socket)).await.ok()?;
        tokio::spawn(connection);
        let request = Request::builder()
            .method(Method::POST)
            .uri(stream.path())
            .header(header::HOST, &destination.authority)
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::CONNECTION, "close")
            .header("x-sync-hints-token", destination.token.clone())
            .body(Body::from(stream.body(batch).to_string()))
            .ok()?;
        let response = client.send_request(request).await.ok()?;
        Some(response.status().is_success())
    })
    .await
    .ok()
    .flatten()
    .unwrap_or(false)
}
