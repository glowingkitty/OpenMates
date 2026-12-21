//! Private queue metadata and sealed-job receipts for authorized participants.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, PgPool};
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{
    REQUEST_TIMEOUT, State as Workload, chat_sync_feed::is_uuid, permits::BoundedAcquire,
    valid_owner_hash,
};

type Error = (StatusCode, Json<Value>);
const SCOPE_FIELDS: &[&str] = &[
    "protocol_version",
    "chat_id",
    "hashed_user_id",
    "hashed_team_id",
];

fn error(status: StatusCode, code: &'static str) -> Error {
    (status, Json(json!({ "error": { "code": code } })))
}

fn unavailable() -> Error {
    error(StatusCode::INTERNAL_SERVER_ERROR, "transaction_failed")
}

fn rejected(code: &'static str) -> Error {
    error(StatusCode::BAD_REQUEST, code)
}

fn missing() -> Error {
    error(StatusCode::NOT_FOUND, "chat_not_found")
}

struct Request<'a>(&'a Map<String, Value>);

impl<'a> Request<'a> {
    fn validate(fields: &'a Map<String, Value>, options: &[&str]) -> Result<Self, Error> {
        if fields
            .keys()
            .any(|key| !SCOPE_FIELDS.contains(&key.as_str()) && !options.contains(&key.as_str()))
        {
            return Err(rejected("invalid_request"));
        }
        if fields.get("protocol_version").and_then(Value::as_f64) != Some(1.0) {
            return Err(error(
                StatusCode::UPGRADE_REQUIRED,
                "client_update_required",
            ));
        }
        Ok(Self(fields))
    }

    fn string(&self, key: &str, max: usize, code: &'static str) -> Result<&'a str, Error> {
        self.0
            .get(key)
            .and_then(Value::as_str)
            .filter(|value| (1..=max).contains(&value.len()))
            .ok_or_else(|| rejected(code))
    }

    fn uuid(&self, key: &str, code: &'static str) -> Result<&'a str, Error> {
        let value = self.string(key, 36, code)?;
        if !is_uuid(value)
            || value.bytes().any(|byte| byte.is_ascii_uppercase())
            || !matches!(value.as_bytes()[14], b'1'..=b'8')
            || !matches!(value.as_bytes()[19], b'8' | b'9' | b'a' | b'b')
        {
            return Err(rejected(code));
        }
        Ok(value)
    }

    fn hash(&self, key: &str, code: &'static str) -> Result<&'a str, Error> {
        let value = self.string(key, 64, code)?;
        if !valid_owner_hash(value) {
            return Err(rejected(code));
        }
        Ok(value)
    }

    fn optional_team(&self) -> Result<Option<&'a str>, Error> {
        match self.0.get("hashed_team_id") {
            None | Some(Value::Null) => Ok(None),
            Some(_) => self.hash("hashed_team_id", "invalid_team_hash").map(Some),
        }
    }

    fn integer(&self, key: &str, first: i32, last: i32, code: &'static str) -> Result<i32, Error> {
        self.0
            .get(key)
            .and_then(Value::as_f64)
            .filter(|number| {
                (f64::from(first)..=f64::from(last)).contains(number) && number.fract() == 0.0
            })
            .map(|number| number as i32)
            .ok_or_else(|| rejected(code))
    }
}

#[derive(sqlx::FromRow)]
struct ChatScope {
    hashed_user_id: Option<String>,
    hashed_team_id: Option<String>,
    chat_visibility: Option<String>,
    encrypted_chat_key_absent: bool,
    participants: Option<Value>,
    envelopes: Option<Value>,
    messages_v: Option<i32>,
}

fn direct_json(value: Option<Value>) -> Result<Value, Error> {
    match value {
        Some(Value::String(text)) => serde_json::from_str(&text).map_err(|_| missing()),
        Some(value) => Ok(value),
        None => Ok(Value::Null),
    }
}

fn valid_participant_envelope(envelope: &Value) -> bool {
    let Some(fields) = envelope.as_object() else {
        return false;
    };
    const KEYS: &[&str] = &[
        "key_id",
        "encrypted_chat_key",
        "pq_key_id",
        "encrypted_chat_key_v2",
        "pq_confirmed",
    ];
    let has_v2 = fields.contains_key("encrypted_chat_key_v2");
    if fields.keys().any(|name| !KEYS.contains(&name.as_str()))
        || !fields
            .get("key_id")
            .and_then(Value::as_str)
            .is_some_and(|id| {
                (1..=128).contains(&id.len())
                    && id
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || b"_.:-".contains(&byte))
            })
        || has_v2 != fields.contains_key("pq_key_id")
        || fields
            .get("pq_confirmed")
            .is_some_and(|confirmed| !has_v2 || !confirmed.is_boolean())
    {
        return false;
    }
    let validate = |value: &Value, prefix, max, punctuation: &[u8]| {
        value
            .as_str()
            .and_then(|text| text.strip_prefix(prefix))
            .is_some_and(|suffix| {
                (16..=max).contains(&suffix.len())
                    && suffix
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || punctuation.contains(&byte))
            })
    };
    let valid_v1 = match fields.get("encrypted_chat_key") {
        None | Some(Value::Null) => has_v2,
        Some(value) => validate(value, "OMDM1.", 16_378, b"._-"),
    };
    valid_v1
        && (!has_v2
            || (fields["pq_key_id"].as_str().is_some_and(valid_owner_hash)
                && validate(&fields["encrypted_chat_key_v2"], "OMDM2.", 4090, b"_-")))
}

impl ChatScope {
    fn allows_viewer(&mut self, actor: &str) -> Result<bool, Error> {
        let marked_direct = self
            .chat_visibility
            .as_deref()
            .is_some_and(|value| value != "team")
            || self
                .participants
                .as_ref()
                .is_some_and(|value| !value.is_null())
            || self
                .envelopes
                .as_ref()
                .is_some_and(|value| !value.is_null());
        if !marked_direct {
            return Ok(false);
        }

        let participants = direct_json(self.participants.take())?;
        let envelopes = direct_json(self.envelopes.take())?;
        let people = participants
            .as_array()
            .filter(|items| items.len() == 2)
            .ok_or_else(missing)?;
        let envelopes = envelopes
            .as_object()
            .filter(|items| items.len() == 2)
            .ok_or_else(missing)?;
        let first = people[0]
            .as_str()
            .filter(|hash| valid_owner_hash(hash))
            .ok_or_else(missing)?;
        let second = people[1]
            .as_str()
            .filter(|hash| valid_owner_hash(hash))
            .ok_or_else(missing)?;
        if self.chat_visibility.as_deref() != Some("direct")
            || self.hashed_team_id.as_deref().is_none_or(str::is_empty)
            || !self.encrypted_chat_key_absent
            || first == second
            || (first != actor && second != actor)
            || ![first, second]
                .into_iter()
                .all(|hash| envelopes.get(hash).is_some_and(valid_participant_envelope))
        {
            return Err(missing());
        }
        Ok(true)
    }
}

/// Register metadata-only send-queue reads behind a distinct workload token.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/chat-queue-reads/{operation}", post(read))
        .layer(DefaultBodyLimit::max(2048))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

/// Register the independently permissioned monotonic message-version update.
pub(crate) fn version_writer(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/chat-message-version", post(advance_version))
        .layer(DefaultBodyLimit::max(2048))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

async fn advance_version(
    State(workload): State<Workload>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let Json(body) = body.map_err(|_| rejected("invalid_request"))?;
    let input = Request::validate(
        body.as_object()
            .ok_or_else(|| rejected("invalid_request"))?,
        &["message_id", "messages_v", "timestamp"],
    )?;
    let chat = input.uuid("chat_id", "invalid_chat_id")?;
    let message = input.string("message_id", 255, "invalid_message_id")?;
    let actor = input.hash("hashed_user_id", "invalid_owner_hash")?;
    let team = input.optional_team()?;
    let version = input.integer("messages_v", 0, i32::MAX, "invalid_messages_v")?;
    let timestamp = input.integer("timestamp", 0, i32::MAX, "invalid_message_timestamp")?;
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let data = tokio::time::timeout(
        REQUEST_TIMEOUT,
        sqlx::query_scalar::<_, Value>(
            "SELECT public.openmates_advance_message_version($1::text::uuid,$2,$3,$4,$5,$6)",
        )
        .bind(chat)
        .bind(message)
        .bind(actor)
        .bind(team)
        .bind(version)
        .bind(timestamp)
        .fetch_one(&workload.pool),
    )
    .await
    .map_err(|_| unavailable())?
    .map_err(|_| unavailable())?;
    Ok(Json(json!({ "data": data })))
}

enum Query<'a> {
    Pending(i32),
    Revision(&'a str),
    Receipt { task: &'a str, message: &'a str },
}

async fn read(
    State(workload): State<Workload>,
    headers: HeaderMap,
    Path(operation): Path<String>,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let options = match operation.as_str() {
        "list_pending_queued_messages" => &["limit"][..],
        "get_queued_revision_state" => &["message_id"][..],
        "get_sealed_job_receipt" => &["inference_task_id", "assistant_message_id"][..],
        _ => return Err(rejected("unsupported_operation")),
    };
    let Json(body) = body.map_err(|_| rejected("invalid_request"))?;
    let input = Request::validate(
        body.as_object()
            .ok_or_else(|| rejected("invalid_request"))?,
        options,
    )?;
    let chat = input.uuid("chat_id", "invalid_chat_id")?;
    let revision_message = if operation == "get_queued_revision_state" {
        Some(input.string("message_id", 255, "invalid_message_id")?)
    } else {
        None
    };
    let actor = input.hash("hashed_user_id", "invalid_owner_hash")?;
    let team = input.optional_team()?;
    let query = match operation.as_str() {
        "list_pending_queued_messages" => {
            Query::Pending(input.integer("limit", 1, 100, "invalid_limit")?)
        }
        "get_sealed_job_receipt" => Query::Receipt {
            task: input.uuid("inference_task_id", "invalid_task_id")?,
            message: input.string("assistant_message_id", 255, "invalid_message_id")?,
        },
        _ => Query::Revision(revision_message.ok_or_else(|| rejected("invalid_message_id"))?),
    };
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let data = tokio::time::timeout(
        REQUEST_TIMEOUT,
        scoped_query(&workload.pool, chat, actor, team, query),
    )
    .await
    .map_err(|_| unavailable())??;
    Ok(Json(json!({ "data": data })))
}

async fn scoped_query(
    pool: &PgPool,
    chat: &str,
    actor: &str,
    team: Option<&str>,
    query: Query<'_>,
) -> Result<Value, Error> {
    let mut tx = pool
        .begin_with("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .await
        .map_err(|_| unavailable())?;
    let result = read_snapshot(&mut tx, chat, actor, team, query).await?;
    tx.commit().await.map_err(|_| unavailable())?;
    Ok(result)
}

async fn read_snapshot(
    db: &mut PgConnection,
    chat: &str,
    actor: &str,
    team: Option<&str>,
    query: Query<'_>,
) -> Result<Value, Error> {
    let scope = sqlx::query_as::<_, ChatScope>(
        "SELECT hashed_user_id, hashed_team_id, chat_visibility, encrypted_chat_key IS NULL AS encrypted_chat_key_absent,
         participant_user_hashes::jsonb AS participants, participant_key_envelopes::jsonb AS envelopes, messages_v
         FROM public.chats WHERE id = $1::text::uuid",
    ).bind(chat).fetch_optional(&mut *db).await.map_err(|_| unavailable())?;
    let Some(mut scope) = scope else {
        return Ok(
            json!({ "status": if matches!(query, Query::Receipt { .. }) { "not_found" } else { "not_persisted" } }),
        );
    };
    if let Some(team) = team {
        if scope.hashed_team_id.as_deref() != Some(team) {
            return Ok(json!({ "status": "forbidden" }));
        }
        let allow_viewer = scope.allows_viewer(actor)?;
        let authorized = sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS (SELECT 1 FROM public.teams WHERE hashed_team_id=$1 AND status='active')
             AND coalesce((SELECT role IN ('owner','admin','member') OR ($3 AND role='viewer')
             FROM public.team_memberships WHERE hashed_team_id=$1 AND hashed_user_id=$2 AND status='active' LIMIT 1), false)",
        ).bind(team).bind(actor).bind(allow_viewer).fetch_one(&mut *db).await.map_err(|_| unavailable())?;
        if !authorized {
            return Err(missing());
        }
    } else if scope
        .hashed_team_id
        .as_deref()
        .is_some_and(|value| !value.is_empty())
        || scope.hashed_user_id.as_deref() != Some(actor)
    {
        return Ok(json!({ "status": "forbidden" }));
    }

    let messages_v = scope.messages_v.unwrap_or(0);
    match query {
        Query::Pending(limit) => list_pending(db, chat, actor, limit, messages_v).await,
        Query::Revision(message) => revision(db, chat, actor, message, messages_v).await,
        Query::Receipt { task, message } => receipt(db, chat, actor, team, task, message).await,
    }
}

async fn list_pending(
    db: &mut PgConnection,
    chat: &str,
    actor: &str,
    limit: i32,
    version: i32,
) -> Result<Value, Error> {
    let mut messages = sqlx::query_scalar::<_, Value>(
        "SELECT jsonb_build_object('message_id', client_message_id, 'queue_revision', coalesce(queue_revision,1),
           'queue_dispatch_status', queue_dispatch_status, 'queue_mode', queue_dispatch_mode,
           'pause_reason', queue_pause_reason)
         FROM public.messages WHERE chat_id=$1 AND hashed_user_id=$2 AND role='user'
           AND queue_dispatch_status IN ('queued','paused') ORDER BY created_at ASC LIMIT $3",
    ).bind(chat).bind(actor).bind(limit+1).fetch_all(db).await.map_err(|_| unavailable())?;
    let truncated = messages.len() > limit as usize;
    messages.truncate(limit as usize);
    Ok(
        json!({ "status": "found", "messages_v": version, "truncated": truncated, "messages": messages }),
    )
}

async fn revision(
    db: &mut PgConnection,
    chat: &str,
    actor: &str,
    message: &str,
    version: i32,
) -> Result<Value, Error> {
    let result = sqlx::query_scalar::<_, Value>(
        "SELECT CASE WHEN m.role IS DISTINCT FROM 'user' OR m.hashed_user_id IS DISTINCT FROM $2
           THEN jsonb_build_object('status','forbidden')
           ELSE jsonb_build_object(
             'status','found','queue_revision',coalesce(m.queue_revision,1),'pending_revision',m.queue_pending_revision,
             'pending_token',m.queue_pending_token,'last_committed_stage_token',m.queue_last_committed_stage_token,
             'last_aborted_stage_token',m.queue_last_aborted_stage_token,'queue_dispatch_status',m.queue_dispatch_status,
             'queue_dispatch_mode',m.queue_dispatch_mode,'recovery_preflight_id',m.queue_recovery_preflight_id,
             'recovery_task_id',m.queue_recovery_task_id,'recovery_preflight_state',p.state,'recovery_outbox_state',o.state,
             'inference_commitment',p.inference_commitment,'messages_v',$4::integer) END
         FROM public.messages m LEFT JOIN public.chat_turn_preflights p ON p.id=m.queue_recovery_preflight_id
           LEFT JOIN public.chat_inference_outbox o ON o.id=p.outbox_id
         WHERE m.chat_id=$1 AND m.client_message_id=$3 LIMIT 1",
    ).bind(chat).bind(actor).bind(message).bind(version).fetch_optional(db).await.map_err(|_| unavailable())?;
    Ok(result.unwrap_or_else(|| json!({ "status": "not_persisted" })))
}

async fn receipt(
    db: &mut PgConnection,
    chat: &str,
    actor: &str,
    team: Option<&str>,
    task: &str,
    message: &str,
) -> Result<Value, Error> {
    let result = sqlx::query_scalar::<_, Value>(
        "SELECT CASE WHEN invalidated_at IS NOT NULL OR (NOT $5 AND hashed_user_id IS DISTINCT FROM $2)
           THEN jsonb_build_object('status','not_found')
           ELSE jsonb_build_object('status','found','job_id',id,'state',state,'preflight_id',preflight_id,
             'chat_id',$1::text,'inference_task_id',$3::text,'assistant_message_id',$4::text,
             'sealed_payload_digest',sealed_payload_digest) END
         FROM public.chat_completion_recovery_jobs WHERE chat_id=$1::text::uuid AND inference_task_id=$3::text::uuid
           AND assistant_message_id=$4 LIMIT 1",
    ).bind(chat).bind(actor).bind(task).bind(message).bind(team.is_some()).fetch_optional(db)
        .await.map_err(|_| unavailable())?;
    Ok(result.unwrap_or_else(|| json!({ "status": "not_found" })))
}
