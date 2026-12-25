//! The one-time, revocable consent of the conversation that may know which chats a person has
//! (docs/plans/timeline-interface/wire-contract.md, section 3).
//!
//! Which account is switched on, what counts as a decision and whose row is read, stored or exported
//! is decided here; the API only passes things on. The row holds ids and a decision, never content,
//! and is read fresh for every use, so declining takes effect at once. It leaves with its account
//! (migration 0116). Every failure means "no consent". Using the consent for a question is in
//! `orchestrator_questions.rs`.

use std::{path::PathBuf, sync::Arc};

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use zeroize::Zeroizing;

const SWITCH: &str = "timeline_orchestrator";
/// Private host file `{"<switch>": ["<sha256 of the user id>"]}`; set on the dev stack only.
const ACCOUNTS_FILE: &str = "OPENMATES_TIMELINE_ACCOUNTS_FILE";
const READ: &str = "SELECT state, orchestrator_chat_id::text AS orchestrator_chat_id, decided_at \
     FROM public.orchestrator_consents WHERE hashed_user_id = $1";
const STORE: &str = "INSERT INTO public.orchestrator_consents \
     (id, user_id, hashed_user_id, orchestrator_chat_id, state, decided_at) \
     VALUES (gen_random_uuid(), $4::uuid, $1, $2::uuid, $3, (extract(epoch FROM clock_timestamp()) * 1000)::bigint) \
     ON CONFLICT (hashed_user_id) DO UPDATE SET orchestrator_chat_id = excluded.orchestrator_chat_id, \
     state = excluded.state, decided_at = excluded.decided_at \
     RETURNING state, orchestrator_chat_id::text AS orchestrator_chat_id, decided_at";
type Error = (StatusCode, Json<Value>);

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Decision {
    Granted,
    Declined,
}

impl Decision {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Granted => "granted",
            Self::Declined => "declined",
        }
    }
}

/// The canonical text of a UUID; nothing else gets into a query as an id.
#[derive(Deserialize)]
#[serde(try_from = "String")]
struct ChatId(String);

impl ChatId {
    fn parse(value: &str) -> Option<Self> {
        let shaped = value.len() == 36
            && value.bytes().enumerate().all(|(index, byte)| match index {
                8 | 13 | 18 | 23 => byte == b'-',
                _ => byte.is_ascii_hexdigit(),
            });
        shaped.then(|| Self(value.to_ascii_lowercase()))
    }
}

impl TryFrom<String> for ChatId {
    type Error = &'static str;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        Self::parse(&value).ok_or("not a chat id")
    }
}

/// One thing the API asks for. Fields it did not check itself arrive unread.
#[derive(Deserialize)]
#[serde(tag = "name", rename_all = "snake_case", deny_unknown_fields)]
enum Operation {
    /// Whether the account may see this part at all.
    Switch {},
    ReadConsent {},
    /// The person's own copy of the stored decision, also while the part is switched off.
    ExportConsent {},
    StoreConsent {
        decision: Decision,
        orchestrator_chat_id: ChatId,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    /// The account's switch as the server configuration has it.
    enabled: bool,
    user_id: String,
    operation: Operation,
}

struct Workload {
    token: Zeroizing<String>,
    /// The pool that may write the consent; without one nothing can be read or stored.
    pool: Option<PgPool>,
    accounts: Option<PathBuf>,
}

#[derive(sqlx::FromRow)]
struct Row {
    state: String,
    orchestrator_chat_id: String,
    decided_at: i64,
}

fn error(status: StatusCode, code: &'static str) -> Error {
    (status, Json(json!({ "error": { "code": code } })))
}

fn unreadable() -> Error {
    error(StatusCode::SERVICE_UNAVAILABLE, "consent_unreadable")
}

/// This account is named for the switch in the operator's private file. Read at every check, so
/// removing an account switches it off at once. Only single accounts count, "*" does not; a
/// missing or malformed file means off.
fn privately_on(accounts: Option<&PathBuf>, owner: &str) -> bool {
    let Some(text) = accounts.and_then(|path| std::fs::read_to_string(path).ok()) else {
        return false;
    };
    serde_json::from_str::<Value>(&text)
        .ok()
        .and_then(|file| file.get(SWITCH)?.as_array().cloned())
        .is_some_and(|named| named.iter().any(|entry| entry.as_str() == Some(owner)))
}

/// The decision in wire shape; "unknown" when the person never decided or the row is not readable
/// as one of the two decisions.
fn wire(row: Option<&Row>) -> Value {
    match row {
        Some(row) if row.state == "granted" || row.state == "declined" => json!({
            "state": row.state,
            "orchestrator_chat_id": row.orchestrator_chat_id,
            "decided_at": row.decided_at,
        }),
        _ => json!({ "state": "unknown", "orchestrator_chat_id": null, "decided_at": null }),
    }
}

/// Register the consent's rules behind an existing workload token.
pub(crate) fn router(token: Zeroizing<String>, pool: Option<PgPool>) -> Router {
    let accounts = std::env::var_os(ACCOUNTS_FILE).map(PathBuf::from);
    Router::new()
        .route("/internal/v1/orchestrator-conversation", post(answer))
        .layer(DefaultBodyLimit::max(4 * 1024))
        .with_state(Arc::new(Workload {
            token,
            pool,
            accounts,
        }))
}

async fn answer(
    State(workload): State<Arc<Workload>>,
    headers: HeaderMap,
    body: Result<Json<Request>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    crate::authorize(&headers, &workload.token)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let Json(request) = body.map_err(|_| error(StatusCode::BAD_REQUEST, "invalid_request"))?;
    let owner = format!("{:x}", Sha256::digest(request.user_id.as_bytes()));
    let on = request.enabled || privately_on(workload.accounts.as_ref(), &owner);
    if let Operation::Switch {} = request.operation {
        return Ok(Json(json!({ "enabled": on })));
    }
    let own_data = matches!(request.operation, Operation::ExportConsent {});
    if !on && !own_data {
        return Err(error(StatusCode::FORBIDDEN, "switched_off"));
    }
    // Where a consent was never possible there is nothing to export; any other failure is told, so
    // that no export passes over a stored row.
    let Some(pool) = workload.pool.as_ref() else {
        return if own_data {
            Ok(Json(Value::Null))
        } else {
            Err(unreadable())
        };
    };
    let done = tokio::time::timeout(
        crate::REQUEST_TIMEOUT,
        perform(pool, &request.user_id, &owner, request.operation),
    )
    .await
    .map_err(|_| unreadable())?;
    match done {
        Ok(answer) => Ok(Json(answer)),
        Err(failure) if own_data && table_missing(&failure) => Ok(Json(Value::Null)),
        Err(failure) => {
            note_failure(&failure);
            Err(unreadable())
        }
    }
}

/// The migration that creates the consent table has not run on this server.
fn table_missing(failure: &sqlx::Error) -> bool {
    const UNDEFINED_TABLE: &str = "42P01";
    failure
        .as_database_error()
        .and_then(|error| error.code())
        .is_some_and(|code| code == UNDEFINED_TABLE)
}

/// Only the kind of a database failure is logged, never a value of the request.
fn note_failure(failure: &sqlx::Error) {
    let code = failure
        .as_database_error()
        .and_then(|error| error.code().map(|code| code.into_owned()));
    eprintln!("orchestrator conversation: database failure code={code:?}");
}

async fn perform(
    pool: &PgPool,
    user_id: &str,
    owner: &str,
    operation: Operation,
) -> Result<Value, sqlx::Error> {
    match operation {
        Operation::Switch {} => Ok(json!({ "enabled": true })),
        Operation::ExportConsent {} => Ok(read(pool, owner)
            .await?
            .map_or(Value::Null, |row| wire(Some(&row)))),
        Operation::ReadConsent {} => Ok(wire(read(pool, owner).await?.as_ref())),
        Operation::StoreConsent {
            decision,
            orchestrator_chat_id,
        } => {
            let row: Row = sqlx::query_as(STORE)
                .bind(owner)
                .bind(orchestrator_chat_id.0)
                .bind(decision.as_str())
                .bind(user_id)
                .fetch_one(pool)
                .await?;
            Ok(wire(Some(&row)))
        }
    }
}

async fn read(pool: &PgPool, owner: &str) -> Result<Option<Row>, sqlx::Error> {
    sqlx::query_as(READ).bind(owner).fetch_optional(pool).await
}

#[cfg(test)]
#[path = "orchestrator_conversation_tests.rs"]
mod orchestrator_conversation_tests;
