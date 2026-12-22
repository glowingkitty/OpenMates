//! Chat recovery output producers: registration, claim, completion and resolution
//! of the intents that authorize AI output writes into a chat.
//!
//! Mirrors the output producer operations of the `chat-recovery-transaction`
//! extension. Request shape and field limits are checked here in the extension's
//! order; the actor, owner/Team scope, deletion fence and idempotency rules run in
//! one SQL transaction per call. Encrypted output never leaves its opaque form.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde_json::{Map, Value, json};
use sqlx::PgPool;
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, State as Workload, permits::BoundedAcquire};

type Error = (StatusCode, Json<Value>);
type Checked<T> = Result<T, Error>;

const MAX_CHILDREN: usize = 32;
const MAX_BODY_BYTES: usize = 64 * 1024;

const TASK: [&str; 4] = [
    "protocol_version",
    "task_uuid",
    "task_name",
    "kwargs_binding",
];

fn error(status: StatusCode, code: &str) -> Error {
    (status, Json(json!({"error": {"code": code}})))
}

fn invalid(code: &str) -> Error {
    error(StatusCode::BAD_REQUEST, code)
}

fn unavailable() -> Error {
    error(StatusCode::INTERNAL_SERVER_ERROR, "transaction_failed")
}

/// Extension protocol errors are raised with an `OMxxx` code; anything else is hidden.
fn protocol_error(failure: &sqlx::Error) -> Option<Error> {
    let cause = failure.as_database_error()?;
    let status = match cause.code().as_deref()? {
        "OM400" => StatusCode::BAD_REQUEST,
        "OM404" => StatusCode::NOT_FOUND,
        "OM409" => StatusCode::CONFLICT,
        "OM410" => StatusCode::GONE,
        "OM500" => StatusCode::INTERNAL_SERVER_ERROR,
        _ => return None,
    };
    let message = cause.message();
    let safe = !message.is_empty()
        && message
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_');
    safe.then(|| error(status, message))
}

fn transaction_error(failure: sqlx::Error) -> Error {
    protocol_error(&failure).unwrap_or_else(unavailable)
}

fn string(body: &Value, field: &str, limit: usize, code: &str) -> Checked<String> {
    body[field]
        .as_str()
        .filter(|value| (1..=limit).contains(&value.len()))
        .map(str::to_owned)
        .ok_or_else(|| invalid(code))
}

fn is_uuid(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 36
        && bytes.iter().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => *byte == b'-',
            _ => matches!(byte, b'0'..=b'9' | b'a'..=b'f'),
        })
        && matches!(bytes[14], b'1'..=b'8')
        && matches!(bytes[19], b'8' | b'9' | b'a' | b'b')
}

fn uuid(body: &Value, field: &str, code: &str) -> Checked<String> {
    string(body, field, 36, code).and_then(|value| {
        if is_uuid(&value) {
            Ok(value)
        } else {
            Err(invalid(code))
        }
    })
}

fn hex(body: &Value, field: &str, code: &str) -> Checked<String> {
    string(body, field, 64, code).and_then(|value| {
        if value.len() == 64
            && value
                .bytes()
                .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        {
            Ok(value)
        } else {
            Err(invalid(code))
        }
    })
}

fn integer(body: &Value, field: &str, code: &str) -> Checked<i64> {
    body[field]
        .as_f64()
        .filter(|value| (0.0..=f64::from(i32::MAX)).contains(value) && value.fract() == 0.0)
        .map(|value| value as i64)
        .ok_or_else(|| invalid(code))
}

fn absent(body: &Value, field: &str) -> bool {
    body.get(field).is_none_or(Value::is_null)
}

fn optional_uuid(body: &Value, field: &str, code: &str) -> Checked<Value> {
    if absent(body, field) {
        Ok(Value::Null)
    } else {
        uuid(body, field, code).map(Value::String)
    }
}

fn optional_hex(body: &Value, field: &str, code: &str) -> Checked<Value> {
    if absent(body, field) {
        Ok(Value::Null)
    } else {
        hex(body, field, code).map(Value::String)
    }
}

fn task_name(body: &Value) -> Checked<String> {
    let name = string(body, "task_name", 160, "invalid_producer_task_name")?;
    let allowed = name
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'.' | b'-'));
    if allowed {
        Ok(name)
    } else {
        Err(invalid("invalid_producer_task_name"))
    }
}

fn producer_kind(kind: &str) -> bool {
    matches!(kind, "embed" | "diff")
}

fn task_triplet(body: &Value, id_field: &str, id_code: &str) -> Checked<Map<String, Value>> {
    let mut out = Map::new();
    out.insert(id_field.into(), uuid(body, id_field, id_code)?.into());
    out.insert("task_name".into(), task_name(body)?.into());
    out.insert(
        "kwargs_binding".into(),
        hex(body, "kwargs_binding", "invalid_producer_binding")?.into(),
    );
    Ok(out)
}

/// Allowed request keys of every operation this module serves.
fn keys(operation: &str) -> Option<&'static [&'static str]> {
    Some(match operation {
        "register_output_producer" => &[
            "protocol_version",
            "task_uuid",
            "task_name",
            "kwargs_binding",
            "hashed_user_id",
            "root_chat_id",
            "target_chat_id",
            "turn_id",
            "preflight_id",
            "inference_task_id",
            "chat_key_version",
            "primary_embed_id",
            "primary_message_id",
            "primary_output_kind",
            "primary_output_version",
            "max_children",
        ],
        "register_legacy_output_producer" => &[
            "protocol_version",
            "task_uuid",
            "task_name",
            "kwargs_binding",
            "actor_user_id",
            "hashed_user_id",
            "legacy_task_identity",
            "root_chat_id",
            "target_chat_id",
            "root_turn_id",
            "root_user_message_id",
            "primary_message_id",
            "primary_embed_id",
        ],
        "verify_volatile_output_actor" => &[
            "protocol_version",
            "actor_user_id",
            "hashed_user_id",
            "target_chat_id",
            "hashed_team_id",
        ],
        "resolve_output_producer"
        | "claim_authorized_direct_producer"
        | "verify_claimed_output_producer" => &TASK,
        "register_output_producer_child" => &[
            "protocol_version",
            "producer_intent_id",
            "task_name",
            "kwargs_binding",
            "ordinal",
            "subject_id",
            "output_kind",
            "output_version",
        ],
        "close_output_producer" => &[
            "protocol_version",
            "producer_intent_id",
            "task_name",
            "kwargs_binding",
            "expected_children",
        ],
        "get_producer_output" => &[
            "protocol_version",
            "producer_intent_id",
            "task_name",
            "kwargs_binding",
            "ordinal",
            "content_commitment",
            "hashed_message_id",
        ],
        "classify_untagged_output_producer" => &[
            "protocol_version",
            "task_uuid",
            "task_name",
            "hashed_user_id",
            "target_chat_id",
            "primary_message_id",
        ],
        "register_authorized_rerender" => &[
            "protocol_version",
            "task_uuid",
            "task_name",
            "kwargs_binding",
            "hashed_user_id",
            "target_chat_id",
            "primary_embed_id",
            "primary_message_id",
            "source_version",
            "expected_embed_version",
        ],
        "register_authorized_direct_skill" => &[
            "protocol_version",
            "task_uuid",
            "task_name",
            "kwargs_binding",
            "actor_user_id",
            "hashed_user_id",
            "hashed_team_id",
            "target_chat_id",
            "primary_message_id",
            "primary_embed_id",
        ],
        "complete_authorized_direct_skill" | "complete_authorized_rerender" => &[
            "protocol_version",
            "task_uuid",
            "task_name",
            "kwargs_binding",
            "completion",
        ],
        "complete_authorized_standalone_asset" => &[
            "protocol_version",
            "task_uuid",
            "task_name",
            "kwargs_binding",
            "asset_id",
        ],
        "complete_authorized_direct_by_embed" => &[
            "protocol_version",
            "hashed_user_id",
            "primary_embed_id",
            "target_chat_id",
            "canonical_version",
            "intent_kind",
        ],
        "reconcile_authorized_direct_completions" => &["protocol_version", "after_id", "limit"],
        _ => return None,
    })
}

fn register_producer(body: &Value) -> Checked<Value> {
    let mut out = task_triplet(body, "task_uuid", "invalid_task_id")?;
    out.insert(
        "hashed_user_id".into(),
        hex(body, "hashed_user_id", "invalid_owner")?.into(),
    );
    for (field, code) in [
        ("root_chat_id", "invalid_root_chat_id"),
        ("target_chat_id", "invalid_target_chat_id"),
        ("turn_id", "invalid_turn_id"),
        ("preflight_id", "invalid_preflight_id"),
        ("inference_task_id", "invalid_task_id"),
    ] {
        out.insert(field.into(), uuid(body, field, code)?.into());
    }
    let key_version = integer(body, "chat_key_version", "invalid_key_version")?;
    out.insert("chat_key_version".into(), key_version.into());
    out.insert(
        "primary_embed_id".into(),
        uuid(body, "primary_embed_id", "invalid_embed_id")?.into(),
    );
    out.insert(
        "primary_message_id".into(),
        string(body, "primary_message_id", 255, "invalid_message_id")?.into(),
    );
    let kind = string(body, "primary_output_kind", 24, "invalid_output_kind")?;
    let version = integer(body, "primary_output_version", "invalid_output_version")?;
    let children = integer(body, "max_children", "invalid_max_children")?;
    if !producer_kind(&kind) || version < 1 || key_version < 1 || children as usize > MAX_CHILDREN {
        return Err(invalid("invalid_producer_identity"));
    }
    out.insert("primary_output_kind".into(), kind.into());
    out.insert("primary_output_version".into(), version.into());
    out.insert("max_children".into(), children.into());
    Ok(Value::Object(out))
}

fn register_legacy(body: &Value) -> Checked<Value> {
    let mut out = task_triplet(body, "task_uuid", "invalid_task_id")?;
    out.insert(
        "actor_user_id".into(),
        uuid(body, "actor_user_id", "invalid_actor_id")?.into(),
    );
    out.insert(
        "hashed_user_id".into(),
        hex(body, "hashed_user_id", "invalid_owner")?.into(),
    );
    out.insert(
        "legacy_task_identity".into(),
        hex(body, "legacy_task_identity", "invalid_legacy_task_identity")?.into(),
    );
    out.insert(
        "root_chat_id".into(),
        uuid(body, "root_chat_id", "invalid_root_chat_id")?.into(),
    );
    out.insert(
        "target_chat_id".into(),
        uuid(body, "target_chat_id", "invalid_target_chat_id")?.into(),
    );
    out.insert(
        "root_turn_id".into(),
        optional_uuid(body, "root_turn_id", "invalid_turn_id")?,
    );
    for field in ["root_user_message_id", "primary_message_id"] {
        out.insert(
            field.into(),
            string(body, field, 255, "invalid_message_id")?.into(),
        );
    }
    out.insert(
        "primary_embed_id".into(),
        uuid(body, "primary_embed_id", "invalid_embed_id")?.into(),
    );
    Ok(Value::Object(out))
}

fn register_direct(body: &Value) -> Checked<Value> {
    let mut out = task_triplet(body, "task_uuid", "invalid_task_id")?;
    out.insert(
        "actor_user_id".into(),
        uuid(body, "actor_user_id", "invalid_actor_id")?.into(),
    );
    out.insert(
        "hashed_user_id".into(),
        hex(body, "hashed_user_id", "invalid_owner")?.into(),
    );
    out.insert(
        "hashed_team_id".into(),
        optional_hex(body, "hashed_team_id", "invalid_team")?,
    );
    out.insert(
        "target_chat_id".into(),
        optional_uuid(body, "target_chat_id", "invalid_target_chat_id")?,
    );
    let message = if absent(body, "primary_message_id") {
        Value::Null
    } else {
        string(body, "primary_message_id", 255, "invalid_message_id")?.into()
    };
    out.insert(
        "primary_embed_id".into(),
        uuid(body, "primary_embed_id", "invalid_embed_id")?.into(),
    );
    let name = out["task_name"].as_str().unwrap_or_default();
    if !direct_task_name(name) || (out["target_chat_id"].is_null() && !message.is_null()) {
        return Err(invalid("invalid_direct_skill_identity"));
    }
    out.insert("primary_message_id".into(), message);
    Ok(Value::Object(out))
}

/// `apps.<app>.tasks.<task>` with `[a-z0-9_]` app and `[a-z0-9_-]` task segments.
fn direct_task_name(name: &str) -> bool {
    let parts: Vec<&str> = name.split('.').collect();
    let segment = |text: &str, dash: bool| {
        !text.is_empty()
            && text.bytes().all(|b| {
                b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || (dash && b == b'-')
            })
    };
    parts.len() == 4
        && parts[0] == "apps"
        && segment(parts[1], false)
        && parts[2] == "tasks"
        && segment(parts[3], true)
}

fn completion(body: &Value) -> Checked<Map<String, Value>> {
    let mut out = task_triplet(body, "task_uuid", "invalid_task_id")?;
    let value = string(body, "completion", 16, "invalid_completion")?;
    if !matches!(value.as_str(), "published" | "failed") {
        return Err(invalid("invalid_completion"));
    }
    out.insert("completion".into(), value.into());
    Ok(out)
}

fn by_embed(body: &Value) -> Checked<Value> {
    let mut out = Map::new();
    out.insert(
        "hashed_user_id".into(),
        hex(body, "hashed_user_id", "invalid_owner")?.into(),
    );
    out.insert(
        "primary_embed_id".into(),
        uuid(body, "primary_embed_id", "invalid_embed_id")?.into(),
    );
    out.insert(
        "target_chat_id".into(),
        optional_uuid(body, "target_chat_id", "invalid_target_chat_id")?,
    );
    let version = integer(body, "canonical_version", "invalid_embed_version")?;
    let kind = string(body, "intent_kind", 16, "invalid_intent_kind")?;
    if !matches!(kind.as_str(), "direct_skill" | "rerender") {
        return Err(invalid("invalid_intent_kind"));
    }
    if version < 1 {
        return Err(invalid("invalid_embed_version"));
    }
    out.insert("canonical_version".into(), version.into());
    out.insert("intent_kind".into(), kind.into());
    Ok(Value::Object(out))
}

fn child(body: &Value) -> Checked<Value> {
    let mut out = task_triplet(body, "producer_intent_id", "invalid_producer_intent_id")?;
    let ordinal = match body.get("ordinal") {
        None => Value::Null,
        Some(_) => integer(body, "ordinal", "invalid_producer_ordinal")?.into(),
    };
    out.insert("ordinal".into(), ordinal);
    out.insert(
        "subject_id".into(),
        uuid(body, "subject_id", "invalid_subject_id")?.into(),
    );
    let kind = string(body, "output_kind", 24, "invalid_output_kind")?;
    let version = integer(body, "output_version", "invalid_output_version")?;
    if !producer_kind(&kind) || version < 1 {
        return Err(invalid("invalid_output_identity"));
    }
    out.insert("output_kind".into(), kind.into());
    out.insert("output_version".into(), version.into());
    Ok(Value::Object(out))
}

/// Sorted manifest entries plus the exact text the extension stores for them.
fn close(body: &Value) -> Checked<Value> {
    let mut out = task_triplet(body, "producer_intent_id", "invalid_producer_intent_id")?;
    let manifest = body["expected_children"]
        .as_array()
        .filter(|list| list.len() <= MAX_CHILDREN)
        .ok_or_else(|| invalid("invalid_producer_manifest"))?;
    let mut entries: Vec<(String, String, i64)> = Vec::with_capacity(manifest.len());
    for entry in manifest {
        let fields = entry.as_object().filter(|map| {
            map.len() == 3
                && ["subject_id", "output_kind", "output_version"]
                    .iter()
                    .all(|k| map.contains_key(*k))
        });
        if fields.is_none() {
            return Err(invalid("invalid_producer_manifest"));
        }
        let subject = uuid(entry, "subject_id", "invalid_subject_id")?;
        let kind = string(entry, "output_kind", 24, "invalid_output_kind")?;
        let version = integer(entry, "output_version", "invalid_output_version")?;
        if !producer_kind(&kind) || version < 1 {
            return Err(invalid("invalid_producer_manifest"));
        }
        entries.push((subject, kind, version));
    }
    entries.sort_by(|left, right| {
        (&left.0, &left.1, left.2.to_string()).cmp(&(&right.0, &right.1, right.2.to_string()))
    });
    if entries.windows(2).any(|pair| pair[0] == pair[1]) {
        return Err(invalid("invalid_producer_manifest"));
    }
    let list: Vec<Value> = entries
        .iter()
        .map(|(subject, kind, version)| {
            json!({"subject_id": subject, "output_kind": kind, "output_version": version})
        })
        .collect();
    let text = format!(
        "[{}]",
        entries
            .iter()
            .map(|(subject, kind, version)| format!(
                "{{\"subject_id\":\"{subject}\",\"output_kind\":\"{kind}\",\"output_version\":{version}}}"
            ))
            .collect::<Vec<_>>()
            .join(",")
    );
    out.insert("expected_children".into(), Value::Array(list));
    out.insert("manifest_text".into(), text.into());
    Ok(Value::Object(out))
}

fn classify(body: &Value) -> Checked<Value> {
    uuid(body, "task_uuid", "invalid_task_id")?;
    task_name(body)?;
    let mut out = Map::new();
    out.insert(
        "hashed_user_id".into(),
        hex(body, "hashed_user_id", "invalid_owner")?.into(),
    );
    out.insert(
        "target_chat_id".into(),
        uuid(body, "target_chat_id", "invalid_target_chat_id")?.into(),
    );
    out.insert(
        "primary_message_id".into(),
        string(body, "primary_message_id", 255, "invalid_message_id")?.into(),
    );
    Ok(Value::Object(out))
}

fn get_output(body: &Value) -> Checked<Value> {
    let mut out = task_triplet(body, "producer_intent_id", "invalid_producer_intent_id")?;
    out.insert(
        "ordinal".into(),
        integer(body, "ordinal", "invalid_producer_ordinal")?.into(),
    );
    if body.get("content_commitment").is_some() {
        out.insert(
            "content_commitment".into(),
            hex(body, "content_commitment", "invalid_content_commitment")?.into(),
        );
    }
    out.insert(
        "hashed_message_id".into(),
        optional_hex(body, "hashed_message_id", "invalid_message_id")?,
    );
    Ok(Value::Object(out))
}

fn volatile(body: &Value) -> Checked<Value> {
    let mut out = Map::new();
    out.insert(
        "actor_user_id".into(),
        uuid(body, "actor_user_id", "invalid_actor_id")?.into(),
    );
    out.insert(
        "hashed_user_id".into(),
        hex(body, "hashed_user_id", "invalid_owner")?.into(),
    );
    out.insert(
        "target_chat_id".into(),
        optional_uuid(body, "target_chat_id", "invalid_target_chat_id")?,
    );
    out.insert(
        "hashed_team_id".into(),
        optional_hex(body, "hashed_team_id", "invalid_team")?,
    );
    Ok(Value::Object(out))
}

/// Validate one request and return the normalized SQL input.
fn validate(operation: &str, body: &Value) -> Checked<Value> {
    let allowed = keys(operation).ok_or_else(|| invalid("unsupported_operation"))?;
    let fields = body.as_object().ok_or_else(|| invalid("invalid_request"))?;
    if fields.keys().any(|key| !allowed.contains(&key.as_str())) {
        return Err(invalid("invalid_request"));
    }
    if body["protocol_version"].as_f64() != Some(1.0) {
        return Err(error(
            StatusCode::from_u16(426).unwrap_or(StatusCode::BAD_REQUEST),
            "client_update_required",
        ));
    }
    match operation {
        "register_output_producer" => register_producer(body),
        "register_legacy_output_producer" => register_legacy(body),
        "verify_volatile_output_actor" => volatile(body),
        "register_authorized_rerender" => Err(invalid("invalid_rerender_identity")),
        "register_authorized_direct_skill" => register_direct(body),
        "complete_authorized_direct_skill" | "complete_authorized_rerender" => {
            completion(body).map(Value::Object)
        }
        "complete_authorized_standalone_asset" => {
            let mut out = task_triplet(body, "task_uuid", "invalid_task_id")?;
            out.insert(
                "asset_id".into(),
                uuid(body, "asset_id", "invalid_asset_id")?.into(),
            );
            Ok(Value::Object(out))
        }
        "complete_authorized_direct_by_embed" => by_embed(body),
        "claim_authorized_direct_producer"
        | "verify_claimed_output_producer"
        | "resolve_output_producer" => {
            task_triplet(body, "task_uuid", "invalid_task_id").map(Value::Object)
        }
        "register_output_producer_child" => child(body),
        "close_output_producer" => close(body),
        "classify_untagged_output_producer" => classify(body),
        "get_producer_output" => get_output(body),
        _ => reconcile_input(body),
    }
}

fn reconcile_input(body: &Value) -> Checked<Value> {
    let limit = integer(body, "limit", "invalid_reconcile_limit")?;
    let after = optional_uuid(body, "after_id", "invalid_reconcile_cursor")?;
    if !(1..=100).contains(&limit) {
        return Err(invalid("invalid_reconcile_limit"));
    }
    Ok(json!({"limit": limit, "after_id": after}))
}

async fn call(workload: &Workload, operation: &str, input: &Value) -> Result<Value, sqlx::Error> {
    let query = sqlx::query_scalar::<_, Value>(
        "SELECT public.openmates_write_chat_recovery_producers($1,$2)",
    )
    .bind(operation)
    .bind(input);
    match tokio::time::timeout(REQUEST_TIMEOUT, query.fetch_one(&workload.pool)).await {
        Ok(result) => result,
        Err(_) => Err(sqlx::Error::PoolTimedOut),
    }
}

/// Scan one page of running direct intents; each item commits in its own
/// transaction so one blocked owner never stops the page.
async fn reconcile(workload: &Workload, input: &Value) -> Result<Value, Error> {
    let page = call(workload, "reconcile_candidates", input)
        .await
        .map_err(transaction_error)?;
    let candidates = page.as_array().cloned().unwrap_or_default();
    let (mut completed, mut pending, mut blocked) = (0, 0, 0);
    for candidate in &candidates {
        match call(workload, "reconcile_item", candidate).await {
            Ok(outcome) => match outcome["outcome"].as_str() {
                Some("completed") => completed += 1,
                Some("pending") => pending += 1,
                _ => {}
            },
            Err(failure) if protocol_error(&failure).is_some() => blocked += 1,
            Err(_) => return Err(unavailable()),
        }
    }
    Ok(json!({
        "scanned": candidates.len(), "completed": completed, "pending": pending,
        "blocked": blocked,
        "next_cursor": candidates.last().map_or(Value::Null, |last| last["id"].clone()),
    }))
}

/// Expose only the output producer operations to the producers workload.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route(
            "/internal/v1/chat-recovery-producers/{operation}",
            post(write).layer(DefaultBodyLimit::max(MAX_BODY_BYTES)),
        )
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

async fn write(
    State(workload): State<Workload>,
    Path(operation): Path<String>,
    headers: HeaderMap,
    request: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let Json(body) = request.map_err(|_| invalid("invalid_request"))?;
    let input = validate(&operation, &body)?;
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let data = if operation == "reconcile_authorized_direct_completions" {
        reconcile(&workload, &input).await?
    } else {
        call(&workload, &operation, &input)
            .await
            .map_err(transaction_error)?
    };
    Ok(Json(json!({"data": data})))
}
