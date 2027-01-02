//! Which chat belongs to which Project, for one owner, in one answer.
//!
//! Private read operation of the data layer behind `GET /v1/projects/chat-links`. The API
//! authenticates the user, checks the Team role and names the owner scope; this module owns
//! the scoping, the paging and the shape of the answer. It returns blind SHA-256 pairs only.
//! Specification: `feature.projects`, assertion `projects.items.chat-links`.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::PgPool;
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, State as Workload, permits::BoundedAcquire, valid_owner_hash};

/// Pairs per answer. One page holds the links of a large account (about 0.8 MB of JSON).
const PAGE_SIZE: usize = 5000;

// A Personal scope requires `hashed_team_id IS NULL`, like every other Project read, so a
// Team row can never surface in a Personal answer. The keyset cursor is the last pair of the
// previous page, so links added or removed between two pages never shift the others.
const PERSONAL_PAGE: &str = "SELECT hashed_project_id, target_id_hash FROM public.project_items \
     WHERE hashed_user_id = $1 AND hashed_team_id IS NULL AND item_type = 'chat' \
       AND ($2::text IS NULL OR (hashed_project_id, target_id_hash) > ($2::text, $3::text)) \
       AND hashed_project_id IS NOT NULL AND target_id_hash IS NOT NULL \
     GROUP BY hashed_project_id, target_id_hash ORDER BY hashed_project_id, target_id_hash LIMIT $4";
const TEAM_PAGE: &str = "SELECT hashed_project_id, target_id_hash FROM public.project_items \
     WHERE hashed_team_id = $1 AND item_type = 'chat' \
       AND ($2::text IS NULL OR (hashed_project_id, target_id_hash) > ($2::text, $3::text)) \
       AND hashed_project_id IS NOT NULL AND target_id_hash IS NOT NULL \
     GROUP BY hashed_project_id, target_id_hash ORDER BY hashed_project_id, target_id_hash LIMIT $4";

type Error = (StatusCode, Json<Value>);

fn error(status: StatusCode, code: &'static str) -> Error {
    (status, Json(json!({ "error": code })))
}

fn unavailable() -> Error {
    error(StatusCode::SERVICE_UNAVAILABLE, "chat_links_read_failed")
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    scope: String,
    cursor: Option<String>,
}

/// One chat in one Project: SHA-256 of the Project id and of the chat id.
#[derive(Serialize, sqlx::FromRow, Clone, Debug, PartialEq)]
struct Link {
    hashed_project_id: String,
    target_id_hash: String,
}

#[derive(Serialize, Debug, PartialEq)]
struct Page {
    links: Vec<Link>,
    next_cursor: Option<String>,
}

/// The page query and owner hash of a `personal:<sha256>` or `team:<sha256>` scope.
fn parse_scope(scope: &str) -> Option<(&'static str, &str)> {
    let (kind, owner) = scope.split_once(':')?;
    let query = match kind {
        "personal" => PERSONAL_PAGE,
        "team" => TEAM_PAGE,
        _ => return None,
    };
    valid_owner_hash(owner).then_some((query, owner))
}

/// The pair a `<project hash>:<chat hash>` cursor continues after.
fn parse_cursor(cursor: &str) -> Option<(&str, &str)> {
    cursor
        .split_once(':')
        .filter(|(project, chat)| valid_owner_hash(project) && valid_owner_hash(chat))
}

/// Cuts the one extra row that proves another page exists and points the cursor at the last kept pair.
fn into_page(mut links: Vec<Link>, size: usize) -> Page {
    let more = links.len() > size;
    links.truncate(size);
    let next_cursor = links
        .last()
        .filter(|_| more)
        .map(|link| format!("{}:{}", link.hashed_project_id, link.target_id_hash));
    Page { links, next_cursor }
}

/// Register the Project chat link reader behind its own workload token.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/project-chat-links", post(read))
        .layer(DefaultBodyLimit::max(1024))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

async fn read(
    State(workload): State<Workload>,
    headers: HeaderMap,
    body: Result<Json<Request>, JsonRejection>,
) -> Result<Json<Page>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let Json(request) = body.map_err(|_| error(StatusCode::BAD_REQUEST, "invalid_request"))?;
    let (query, owner) = parse_scope(&request.scope)
        .ok_or_else(|| error(StatusCode::BAD_REQUEST, "invalid_scope"))?;
    let after = match request.cursor.as_deref() {
        None => None,
        Some(cursor) => Some(
            parse_cursor(cursor).ok_or_else(|| error(StatusCode::BAD_REQUEST, "invalid_cursor"))?,
        ),
    };
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let links = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_as::<_, Link>(query)
            .bind(owner)
            .bind(after.map(|(project, _)| project))
            .bind(after.map(|(_, chat)| chat))
            .bind(PAGE_SIZE as i64 + 1)
            .fetch_all(&workload.pool),
    )
    .await
    .map_err(|_| unavailable())?
    .map_err(|_| unavailable())?;
    Ok(Json(into_page(links, PAGE_SIZE)))
}

#[cfg(test)]
#[path = "project_chat_links_tests.rs"]
mod project_chat_links_tests;
