//! Chat recovery output reads and legacy output asset references.
//!
//! Mirrors the `chat-recovery-transaction` operations `list_pending_outputs`,
//! `get_pending_output`, `get_output_status`, `get_replay_output(s)`,
//! `register_legacy_output_asset_references`, `get_legacy_output_asset_binding`,
//! `inspect_output_asset_references` and `release_output_asset_references`.
//! Request shape and field limits are checked here in the extension's order; owner
//! scope, fences, locks and writes run in one SQL transaction per call. Encrypted
//! output and S3 locators stay opaque.
//!
//! Named deviations: `after_created_at` is parsed by PostgreSQL (ISO forms and
//! timestamps with a zone) instead of JavaScript `Date`, so free-form dates the
//! extension tolerates are refused with `invalid_output_cursor`; a legacy claim's
//! `output_asset_references` is rewritten as normalised JSON (same content, other
//! key order and spacing); a batch replay with an invalid later output runs the
//! earlier outputs first, like the extension's single transaction.

use std::{collections::HashSet, sync::Arc};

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

const MAX_BODY_BYTES: usize = 1024 * 1024;
const MAX_BATCH_ENTRIES: usize = 32;
const MAX_JSON_BYTES: usize = 512 * 1024;
const TASK_FIELDS: [&str; 14] = [
    "task_identity",
    "actor_user_id",
    "hashed_user_id",
    "root_chat_id",
    "root_turn_id",
    "root_user_message_id",
    "target_chat_id",
    "primary_message_id",
    "embed_id",
    "output_version",
    "parent_embed_id",
    "content_commitment",
    "s3_file_keys",
    "protocol_version",
];
const REPLAY_FIELDS: [&str; 11] = [
    "protocol_version",
    "record_id",
    "hashed_user_id",
    "preflight_id",
    "root_chat_id",
    "target_chat_id",
    "subject_id",
    "output_kind",
    "output_version",
    "content_commitment",
    "hashed_message_id",
];
const IDENTITY_FIELDS: [&str; 4] = [
    "hashed_user_id",
    "root_chat_id",
    "target_chat_id",
    "preflight_id",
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
fn transaction_error(failure: sqlx::Error) -> Error {
    let Some(cause) = failure.as_database_error() else {
        return unavailable();
    };
    let status = match cause.code().as_deref() {
        Some("OM400") => StatusCode::BAD_REQUEST,
        Some("OM404") => StatusCode::NOT_FOUND,
        Some("OM409") => StatusCode::CONFLICT,
        Some("OM413") => StatusCode::PAYLOAD_TOO_LARGE,
        Some("OM500") => StatusCode::INTERNAL_SERVER_ERROR,
        _ => return unavailable(),
    };
    let message = cause.message();
    let safe = !message.is_empty()
        && message
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_');
    if safe {
        error(status, message)
    } else {
        unavailable()
    }
}

/// Allowed request fields per operation (the extension's `OPERATION_FIELDS`).
fn allowed_fields(operation: &str) -> Option<&'static [&'static str]> {
    Some(match operation {
        "list_pending_outputs" => &[
            "hashed_user_id",
            "device_hash",
            "after_created_at",
            "after_record_id",
        ],
        "get_pending_output" | "get_output_status" => {
            &["hashed_user_id", "device_hash", "record_id"]
        }
        "get_replay_output" => &REPLAY_FIELDS,
        "get_replay_outputs" => &["outputs"],
        "register_legacy_output_asset_references" => &TASK_FIELDS,
        "get_legacy_output_asset_binding" => &[
            "hashed_user_id",
            "target_chat_id",
            "embed_id",
            "output_version",
            "hashed_message_id",
            "parent_embed_id",
        ],
        "inspect_output_asset_references" => &[
            "hashed_user_id",
            "embed_ids",
            "target_chat_ids",
            "after",
            "hashed_message_id",
        ],
        "release_output_asset_references" => &["hashed_user_id", "slots"],
        _ => return None,
    })
}

/// Same order as `operationBody`: unknown field is 400, then the protocol version is 426.
fn operation_body(operation: &str, body: &Value) -> Checked<()> {
    let options = allowed_fields(operation).ok_or_else(|| invalid("unsupported_operation"))?;
    let fields = body.as_object().ok_or_else(|| invalid("invalid_request"))?;
    if fields
        .keys()
        .any(|key| key != "protocol_version" && !options.contains(&key.as_str()))
    {
        return Err(invalid("invalid_request"));
    }
    if body["protocol_version"].as_f64() != Some(1.0) {
        return Err(error(
            StatusCode::UPGRADE_REQUIRED,
            "client_update_required",
        ));
    }
    Ok(())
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

fn is_hex(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn uuid(body: &Value, field: &str, code: &str) -> Checked<String> {
    string(body, field, 36, code).and_then(|v| {
        if is_uuid(&v) {
            Ok(v)
        } else {
            Err(invalid(code))
        }
    })
}

fn hex(body: &Value, field: &str, code: &str) -> Checked<String> {
    string(body, field, 64, code).and_then(|v| {
        if is_hex(&v) {
            Ok(v)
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

/// `outputS3FileKeys`: `None` for an absent list, else the normalised bucket/key entries.
fn s3_file_keys(raw: &Value) -> Checked<Option<Value>> {
    const CODE: &str = "invalid_output_s3_file_keys";
    if raw.is_null() {
        return Ok(None);
    }
    let list = raw
        .as_array()
        .filter(|l| l.len() <= 64)
        .ok_or_else(|| invalid(CODE))?;
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in list {
        let entry = item
            .as_object()
            .filter(|o| o.len() == 2 && o.contains_key("bucket") && o.contains_key("key"))
            .ok_or_else(|| invalid(CODE))?;
        let key = entry["key"].as_str().filter(|k| {
            entry["bucket"] == "chatfiles"
                && !k.trim().is_empty()
                && k.chars().count() <= 4096
                && !seen.contains(*k)
        });
        let key = key.ok_or_else(|| invalid(CODE))?;
        seen.insert(key.to_owned());
        out.push(json!({"bucket": "chatfiles", "key": key}));
    }
    Ok(Some(Value::Array(out)))
}

fn validate_replay(body: &Value) -> Checked<Value> {
    let record = uuid(body, "record_id", "invalid_record_id")?;
    let owner = hex(body, "hashed_user_id", "invalid_owner")?;
    let preflight = uuid(body, "preflight_id", "invalid_preflight_id")?;
    let root = uuid(body, "root_chat_id", "invalid_root_chat_id")?;
    let target = uuid(body, "target_chat_id", "invalid_target_chat_id")?;
    let subject = string(body, "subject_id", 255, "invalid_subject_id")?;
    let kind = string(body, "output_kind", 24, "invalid_output_kind")?;
    let version = integer(body, "output_version", "invalid_output_version")?;
    let commitment = hex(body, "content_commitment", "invalid_content_commitment")?;
    let message = optional_hex(body, "hashed_message_id", "invalid_message_id")?;
    Ok(json!({
        "record_id": record, "hashed_user_id": owner, "preflight_id": preflight,
        "root_chat_id": root, "target_chat_id": target, "subject_id": subject,
        "output_kind": kind, "output_version": version, "content_commitment": commitment,
        "hashed_message_id": message,
    }))
}

fn validate_register(body: &Value) -> Checked<Value> {
    let identity = hex(body, "task_identity", "invalid_task_identity")?;
    let actor = uuid(body, "actor_user_id", "invalid_actor_id")?;
    let owner = hex(body, "hashed_user_id", "invalid_owner")?;
    let root = uuid(body, "root_chat_id", "invalid_root_chat_id")?;
    let target = uuid(body, "target_chat_id", "invalid_target_chat_id")?;
    let root_message = string(body, "root_user_message_id", 255, "invalid_message_id")?;
    let primary = string(body, "primary_message_id", 255, "invalid_message_id")?;
    let turn = optional_uuid(body, "root_turn_id", "invalid_turn_id")?;
    let keys = s3_file_keys(&body["s3_file_keys"])?
        .ok_or_else(|| invalid("invalid_output_s3_file_keys"))?;
    let embed = uuid(body, "embed_id", "invalid_embed_id")?;
    let version = integer(body, "output_version", "invalid_output_version")?;
    let parent = optional_uuid(body, "parent_embed_id", "invalid_parent_embed_id")?;
    let commitment = hex(body, "content_commitment", "invalid_content_commitment")?;
    Ok(json!({
        "task_identity": identity, "actor_user_id": actor, "hashed_user_id": owner,
        "root_chat_id": root, "target_chat_id": target, "root_user_message_id": root_message,
        "primary_message_id": primary, "root_turn_id": turn, "s3_file_keys": keys,
        "embed_id": embed, "output_version": version, "parent_embed_id": parent,
        "content_commitment": commitment,
    }))
}

fn validate_binding(body: &Value) -> Checked<Value> {
    let owner = hex(body, "hashed_user_id", "invalid_owner")?;
    let embed = uuid(body, "embed_id", "invalid_embed_id")?;
    let version = integer(body, "output_version", "invalid_output_version")?;
    let target = uuid(body, "target_chat_id", "invalid_target_chat_id")?;
    let message = hex(body, "hashed_message_id", "invalid_message_id")?;
    let parent = optional_uuid(body, "parent_embed_id", "invalid_parent_embed_id")?;
    if version < 1 {
        return Err(invalid("invalid_output_version"));
    }
    Ok(json!({
        "hashed_user_id": owner, "embed_id": embed, "output_version": version,
        "target_chat_id": target, "hashed_message_id": message, "parent_embed_id": parent,
    }))
}

fn validate_inspect(body: &Value) -> Checked<Value> {
    const SELECTOR: &str = "invalid_asset_reference_selector";
    const CURSOR: &str = "invalid_asset_reference_cursor";
    let owner = hex(body, "hashed_user_id", "invalid_owner")?;
    if body.get("embed_ids").is_some() == body.get("target_chat_ids").is_some() {
        return Err(invalid(SELECTOR));
    }
    let by_embed = !absent(body, "embed_ids");
    let field = if by_embed {
        "embed_ids"
    } else {
        "target_chat_ids"
    };
    let ids = body[field]
        .as_array()
        .filter(|ids| (1..=128).contains(&ids.len()))
        .ok_or_else(|| invalid(SELECTOR))?;
    let unique = ids.iter().map(Value::to_string).collect::<HashSet<_>>();
    if unique.len() != ids.len() || ids.iter().any(|v| !v.as_str().is_some_and(is_uuid)) {
        return Err(invalid(SELECTOR));
    }
    let message = optional_hex(body, "hashed_message_id", "invalid_message_id")?;
    if !message.is_null() && (by_embed || ids.len() != 1) {
        return Err(invalid(SELECTOR));
    }
    let after = if absent(body, "after") {
        Value::Null
    } else {
        let cursor = &body["after"];
        let exact = cursor.as_object().filter(|o| {
            o.len() == 4
                && ["source", "record_id", "embed_id", "output_version"]
                    .iter()
                    .all(|k| o.contains_key(*k))
        });
        exact.ok_or_else(|| invalid(CURSOR))?;
        if !matches!(cursor["source"].as_str(), Some("legacy" | "sealed")) {
            return Err(invalid(CURSOR));
        }
        uuid(cursor, "record_id", CURSOR)?;
        uuid(cursor, "embed_id", CURSOR)?;
        if integer(cursor, "output_version", CURSOR)? < 1 {
            return Err(invalid(CURSOR));
        }
        cursor.clone()
    };
    Ok(json!({
        "hashed_user_id": owner, "field": if by_embed { "embed_id" } else { "target_chat_id" },
        "ids": ids, "hashed_message_id": message, "after": after,
    }))
}

/// `outputAssetSlots`: normalised, unique inventory slots.
fn validate_release(body: &Value) -> Checked<Value> {
    const SLOTS: &str = "invalid_asset_reference_slots";
    let owner = hex(body, "hashed_user_id", "invalid_owner")?;
    let list = body["slots"]
        .as_array()
        .filter(|l| l.len() <= 128 && body["slots"].to_string().len() <= MAX_JSON_BYTES)
        .ok_or_else(|| invalid(SLOTS))?;
    let mut seen = HashSet::new();
    let mut slots = Vec::new();
    for slot in list {
        let exact = slot.as_object().filter(|o| {
            o.len() == 7
                && [
                    "source",
                    "record_id",
                    "embed_id",
                    "output_version",
                    "target_chat_id",
                    "content_commitment",
                    "s3_file_keys",
                ]
                .iter()
                .all(|k| o.contains_key(*k))
        });
        exact.ok_or_else(|| invalid(SLOTS))?;
        if !matches!(slot["source"].as_str(), Some("sealed" | "legacy")) {
            return Err(invalid(SLOTS));
        }
        for field in ["record_id", "embed_id", "target_chat_id"] {
            uuid(slot, field, SLOTS)?;
        }
        if integer(slot, "output_version", SLOTS)? < 1 {
            return Err(invalid(SLOTS));
        }
        if !slot["content_commitment"].is_null() {
            hex(slot, "content_commitment", SLOTS)?;
        }
        let keys = s3_file_keys(&slot["s3_file_keys"])?.ok_or_else(|| invalid(SLOTS))?;
        let id = format!(
            "{}:{}:{}:{}",
            slot["source"], slot["record_id"], slot["embed_id"], slot["output_version"]
        );
        if !seen.insert(id) {
            return Err(invalid(SLOTS));
        }
        let mut normalized: Map<String, Value> = slot.as_object().cloned().unwrap_or_default();
        normalized.insert("s3_file_keys".into(), keys);
        slots.push(Value::Object(normalized));
    }
    Ok(json!({"hashed_user_id": owner, "slots": slots}))
}

fn validate_list(body: &Value) -> Checked<Value> {
    const CURSOR: &str = "invalid_output_cursor";
    let owner = string(body, "hashed_user_id", 64, "invalid_owner")?;
    string(body, "device_hash", 128, "invalid_device")?;
    if body.get("after_created_at").is_some() != body.get("after_record_id").is_some() {
        return Err(invalid(CURSOR));
    }
    let (at, id) = if body.get("after_created_at").is_some() {
        let at = string(body, "after_created_at", 64, CURSOR)?;
        (json!(at), json!(uuid(body, "after_record_id", CURSOR)?))
    } else {
        (Value::Null, Value::Null)
    };
    Ok(json!({"hashed_user_id": owner, "after_created_at": at, "after_record_id": id}))
}

fn validate_by_record(body: &Value) -> Checked<Value> {
    let owner = string(body, "hashed_user_id", 64, "invalid_owner")?;
    string(body, "device_hash", 128, "invalid_device")?;
    let record = uuid(body, "record_id", "invalid_record_id")?;
    Ok(json!({"hashed_user_id": owner, "record_id": record}))
}

async fn call(workload: &Workload, operation: &str, input: &Value) -> Checked<Value> {
    let query = sqlx::query_scalar::<_, Value>(
        "SELECT public.openmates_read_chat_recovery_output_reads($1,$2)",
    )
    .bind(operation)
    .bind(input);
    tokio::time::timeout(REQUEST_TIMEOUT, query.fetch_one(&workload.pool))
        .await
        .map_err(|_| unavailable())?
        .map_err(transaction_error)
}

/// `outputBatch`, then the per-output validation the extension runs inside its
/// transaction: earlier outputs run first, so their state refusals win.
async fn replay_batch(workload: &Workload, body: &Value) -> Checked<Value> {
    let outputs = body["outputs"]
        .as_array()
        .filter(|o| (1..=MAX_BATCH_ENTRIES).contains(&o.len()))
        .ok_or_else(|| invalid("invalid_output_batch"))?;
    if body.to_string().len() > MAX_JSON_BYTES {
        return Err(error(
            StatusCode::PAYLOAD_TOO_LARGE,
            "output_batch_too_large",
        ));
    }
    for output in outputs {
        operation_body("get_replay_output", output)?;
    }
    let mut ids = HashSet::new();
    for output in outputs {
        let id = uuid(output, "record_id", "invalid_record_id")?;
        if !ids.insert(id) {
            return Err(invalid("duplicate_output_record"));
        }
        if IDENTITY_FIELDS
            .iter()
            .any(|f| output.get(*f) != outputs[0].get(*f))
        {
            return Err(invalid("mixed_output_batch_identity"));
        }
    }
    let mut prepared = Vec::new();
    for output in outputs {
        match validate_replay(output) {
            Ok(value) => prepared.push(value),
            Err(failure) => {
                if !prepared.is_empty() {
                    call(
                        workload,
                        "get_replay_outputs",
                        &json!({"outputs": prepared}),
                    )
                    .await?;
                }
                return Err(failure);
            }
        }
    }
    call(
        workload,
        "get_replay_outputs",
        &json!({"outputs": prepared}),
    )
    .await
}

/// Expose only the output read and asset reference operations to this workload.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route(
            "/internal/v1/chat-recovery-output-reads/{operation}",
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
    operation_body(&operation, &body)?;
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let data = match operation.as_str() {
        "get_replay_outputs" => replay_batch(&workload, &body).await?,
        name => {
            let input = match name {
                "list_pending_outputs" => validate_list(&body)?,
                "get_pending_output" | "get_output_status" => validate_by_record(&body)?,
                "get_replay_output" => validate_replay(&body)?,
                "register_legacy_output_asset_references" => validate_register(&body)?,
                "get_legacy_output_asset_binding" => validate_binding(&body)?,
                "inspect_output_asset_references" => validate_inspect(&body)?,
                _ => validate_release(&body)?,
            };
            call(&workload, name, &input).await?
        }
    };
    Ok(Json(json!({"data": data})))
}
