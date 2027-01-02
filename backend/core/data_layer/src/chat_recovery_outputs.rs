//! Recovery output writes (create/prepare sealed outputs, persist output message and summary,
//! acknowledge checkpoint, persist terminal, child lifecycle marks), mirroring the
//! `chat-recovery-transaction` extension. Ciphertext stays opaque. The service validates the
//! field whitelist and protocol version and injects the digests whose input is the extension's
//! `stableJson`/`JSON.stringify` text (`_ciphertext_digest`, `_canonical_digest`, `_batch_bytes`,
//! `_manifest_bytes`); clients cannot send these keys because the whitelist rejects them.
//! `acknowledge_output_embed` has its own SQL entry function (migration 0096) and needs no
//! injected digests.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{
    REQUEST_TIMEOUT, State as Workload, embed_revision_request::stable_json,
    permits::BoundedAcquire,
};

type Error = (StatusCode, Json<Value>);

const MAX_OUTPUT_BATCH_ENTRIES: usize = 32;
const MAX_OUTPUT_BATCH_BYTES: usize = 512 * 1024;
/// A sealed envelope string may be up to 24 MiB before the inline limit refuses it.
const SEALED_BODY_BYTES: usize = 26 * 1024 * 1024;
/// A message carries several ciphertext fields of up to 16 MiB each.
const MESSAGE_BODY_BYTES: usize = 64 * 1024 * 1024;
const BATCH_BODY_BYTES: usize = 2 * 1024 * 1024;
const SMALL_BODY_BYTES: usize = 64 * 1024;

/// Codes the SQL functions may raise; anything else becomes `transaction_failed`.
const SQL_CODES: &[&str] = &[
    "account_recovery_fenced",
    "assistant_source_revision_conflict",
    "canonical_checkpoint_mismatch",
    "canonical_diff_missing",
    "canonical_embed_head_advanced",
    "canonical_embed_key_missing",
    "canonical_embed_missing",
    "canonical_source_mismatch",
    "canonical_output_mismatch",
    "chat_not_found",
    "child_canonical_ack_pending",
    "child_key_not_acknowledged",
    "child_not_completed",
    "child_parent_not_consumed",
    "child_recovery_identity_mismatch",
    "duplicate_output_record",
    "immutable_chat_key_mismatch",
    "inference_not_running",
    "inference_task_mismatch",
    "invalid_canonical_checkpoint",
    "invalid_canonical_digest",
    "invalid_canonical_source",
    "invalid_checkpoint_boundary",
    "invalid_checkpoint_manifest",
    "invalid_child_chat_id",
    "invalid_content_commitment",
    "invalid_continuation_task_id",
    "invalid_device",
    "invalid_encrypted_message",
    "invalid_encrypted_metadata",
    "invalid_encrypted_summary",
    "invalid_job_id",
    "invalid_key_version",
    "invalid_lease_generation",
    "invalid_lease_token",
    "invalid_message_id",
    "invalid_message_role",
    "invalid_message_timestamp",
    "invalid_message_version",
    "invalid_metadata_version",
    "invalid_output_digest",
    "invalid_output_identity",
    "invalid_output_kind",
    "invalid_output_locator",
    "invalid_output_regions",
    "invalid_output_s3_file_keys",
    "invalid_output_size",
    "invalid_output_state",
    "invalid_output_storage",
    "invalid_output_version",
    "invalid_owner",
    "invalid_preflight_id",
    "invalid_producer_binding",
    "invalid_producer_identity",
    "invalid_producer_intent_id",
    "invalid_producer_ordinal",
    "invalid_producer_task_name",
    "invalid_record_id",
    "invalid_request",
    "invalid_root_chat_id",
    "invalid_sealed_payload",
    "invalid_subject_id",
    "invalid_target_chat_id",
    "invalid_task_id",
    "invalid_turn_id",
    "invalid_user_source_revision",
    "message_identity_conflict",
    "message_identity_mismatch",
    "message_output_deleted",
    "message_role_mismatch",
    "metadata_key_mismatch",
    "metadata_source_version_required",
    "missing_assistant_source_revision",
    "missing_child_chat_key",
    "missing_child_chat_title",
    "mixed_output_batch_identity",
    "not_child_chat",
    "output_identity_mismatch",
    "output_kind_mismatch",
    "output_requires_object_storage",
    "producer_child_not_registered",
    "producer_chat_deleted",
    "producer_content_mismatch",
    "producer_inference_task_mismatch",
    "producer_intent_invalidated",
    "producer_intent_not_found",
    "producer_message_mismatch",
    "producer_output_identity_mismatch",
    "producer_output_invalidated",
    "producer_preflight_invalid",
    "producer_registration_closed",
    "producer_team_scope_changed",
    "producer_child_identity_mismatch",
    "recovery_job_not_found",
    "recovery_output_not_found",
    "recovery_team_scope_mismatch",
    "replay_output_mismatch",
    "sealed_child_result_missing",
    "sealed_output_intent_required",
    "sealed_output_invalid_state",
    "sealed_output_invalidated",
    "sealed_output_mismatch",
    "sealed_output_writer_lease_expired",
    "stale_assistant_source_revision",
    "stale_lease",
    "terminal_identity_mismatch",
    "unsupported_operation",
    "version_conflict",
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
    match SQL_CODES.iter().find(|code| **code == cause.message()) {
        Some(code) => error(status, code),
        None => unavailable(),
    }
}

const CREATE_FIELDS: &[&str] = &[
    "record_id",
    "hashed_user_id",
    "root_chat_id",
    "target_chat_id",
    "turn_id",
    "preflight_id",
    "inference_task_id",
    "subject_id",
    "output_kind",
    "output_version",
    "chat_key_version",
    "message_role",
    "sealed_payload",
    "payload_s3_key",
    "payload_size_bytes",
    "sealed_payload_digest",
    "payload_verified_regions",
    "s3_file_keys",
    "hashed_message_id",
    "producer_intent_id",
    "producer_ordinal",
    "producer_task_name",
    "producer_kwargs_binding",
    "content_commitment",
];

/// `prepare_sealed_output` takes the create fields without the inline payload and regions.
fn prepare_allows(field: &str) -> bool {
    !matches!(field, "sealed_payload" | "payload_verified_regions")
}

/// Allowed request fields per operation (the extension's `OPERATION_FIELDS`), excluding
/// `protocol_version`; `None` for an operation this workload does not serve.
fn allows(operation: &str, field: &str) -> Option<bool> {
    let list: &[&str] = match operation {
        "create_sealed_output" => return Some(CREATE_FIELDS.contains(&field)),
        "prepare_sealed_output" => {
            return Some(CREATE_FIELDS.contains(&field) && prepare_allows(field));
        }
        "create_sealed_outputs" => &["outputs"],
        "persist_output_message" => &[
            "hashed_user_id",
            "device_hash",
            "record_id",
            "expected_messages_v",
            "encrypted_assistant_message",
            "encrypted_user_message",
            "encrypted_chat_key",
            "encrypted_title",
        ],
        "persist_output_summary" => &[
            "hashed_user_id",
            "device_hash",
            "record_id",
            "expected_metadata_v",
            "encrypted_summary",
            "encrypted_title",
            "encrypted_category",
            "encrypted_icon",
            "source_metadata_v",
        ],
        "acknowledge_output_checkpoint" => &[
            "hashed_user_id",
            "device_hash",
            "record_id",
            "encrypted_summary",
            "compressed_up_to_message_id",
            "covered_message_ids",
        ],
        "acknowledge_output_embed" => &[
            "hashed_user_id",
            "device_hash",
            "record_id",
            "canonical_digest",
            "canonical_source",
        ],
        "mark_child_result_delivered" => &["hashed_user_id", "child_chat_id", "root_chat_id"],
        "mark_child_parent_consumed" => &[
            "hashed_user_id",
            "child_chat_id",
            "root_chat_id",
            "continuation_task_id",
        ],
        "mark_child_canonical_acknowledged" => &["hashed_user_id", "child_chat_id"],
        "persist_terminal" => &[
            "job_id",
            "hashed_user_id",
            "device_hash",
            "lease_generation",
            "lease_token",
            "expected_messages_v",
            "encrypted_assistant_message",
            "personal_chat_id",
            "personal_turn_id",
        ],
        _ => return None,
    };
    Some(list.contains(&field))
}

/// `operationBody`: unknown field is 400, then the protocol version is 426.
fn operation_body(operation: &str, body: &Value) -> Result<(), Error> {
    let fields = body.as_object().ok_or_else(|| invalid("invalid_request"))?;
    if fields
        .keys()
        .any(|key| key != "protocol_version" && !allows(operation, key).unwrap_or(false))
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

fn sha256_hex(text: &str) -> String {
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn set(body: &mut Value, key: &str, value: Value) {
    if let Some(fields) = body.as_object_mut() {
        fields.insert(key.to_owned(), value);
    }
}

/// Batch checks in the extension's order: entry count, serialized size, then each entry's body.
fn validate_batch(body: &mut Value) -> Result<(), Error> {
    match body["outputs"].as_array() {
        Some(items) if (1..=MAX_OUTPUT_BATCH_ENTRIES).contains(&items.len()) => {}
        _ => return Err(invalid("invalid_output_batch")),
    }
    let bytes = serde_json::to_string(body)
        .map_err(|_| unavailable())?
        .len();
    if bytes > MAX_OUTPUT_BATCH_BYTES {
        return Err(error(
            StatusCode::PAYLOAD_TOO_LARGE,
            "output_batch_too_large",
        ));
    }
    for item in body["outputs"].as_array().into_iter().flatten() {
        operation_body("create_sealed_output", item)?;
    }
    Ok(())
}

/// `JSON.stringify({metadata, source_metadata_v})` for the summary digest, or the plain
/// summary digest when nothing but the summary is sent. `None` leaves validation to SQL.
fn summary_digest(body: &Value) -> Option<String> {
    let summary = body["encrypted_summary"].as_str()?;
    let mut parts = vec![format!(
        "\"encrypted_chat_summary\":{}",
        serde_json::to_string(summary).ok()?
    )];
    for field in ["encrypted_title", "encrypted_category", "encrypted_icon"] {
        if body.get(field).is_some() {
            let text = body[field].as_str()?;
            parts.push(format!("\"{field}\":{}", serde_json::to_string(text).ok()?));
        }
    }
    let source = match body.get("source_metadata_v") {
        None => None,
        Some(value) => Some(value),
    };
    if source.is_none() && parts.len() == 1 {
        return Some(sha256_hex(summary));
    }
    // JSON.stringify prints a number such as 3.0 as "3"; serde would print "3.0".
    let source = match source.unwrap_or(&Value::Null) {
        Value::Number(number) => crate::js_number::js_number_text(number),
        other => serde_json::to_string(other).ok()?,
    };
    Some(sha256_hex(&format!(
        "{{\"metadata\":{{{}}},\"source_metadata_v\":{source}}}",
        parts.join(",")
    )))
}

/// Per-operation request preparation: batch checks and injected digests.
fn prepare(operation: &str, body: &mut Value) -> Result<(), Error> {
    match operation {
        "create_sealed_outputs" => validate_batch(body)?,
        "persist_output_message" => {
            let message = if body["encrypted_user_message"].is_null() {
                body["encrypted_assistant_message"].clone()
            } else {
                body["encrypted_user_message"].clone()
            };
            if message.is_object() {
                set(
                    body,
                    "_ciphertext_digest",
                    json!(sha256_hex(&stable_json(&message))),
                );
            }
        }
        "persist_terminal" => {
            let message = body["encrypted_assistant_message"].clone();
            if message.is_object() {
                set(
                    body,
                    "_ciphertext_digest",
                    json!(sha256_hex(&stable_json(&message))),
                );
            }
        }
        "persist_output_summary" => {
            if let Some(digest) = summary_digest(body) {
                set(body, "_canonical_digest", json!(digest));
            }
        }
        "acknowledge_output_checkpoint" => {
            if let Some(items) = body["covered_message_ids"].as_array() {
                let bytes = serde_json::to_string(items)
                    .map_err(|_| unavailable())?
                    .len();
                set(body, "_manifest_bytes", json!(bytes));
            }
        }
        _ => {}
    }
    Ok(())
}

/// Expose only the recovery output write operations.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    let big = |limit: usize| post(write).layer(DefaultBodyLimit::max(limit));
    Router::new()
        .route(
            "/internal/v1/chat-recovery-outputs/create_sealed_output",
            big(SEALED_BODY_BYTES),
        )
        .route(
            "/internal/v1/chat-recovery-outputs/create_sealed_outputs",
            big(BATCH_BODY_BYTES),
        )
        .route(
            "/internal/v1/chat-recovery-outputs/persist_output_message",
            big(MESSAGE_BODY_BYTES),
        )
        .route(
            "/internal/v1/chat-recovery-outputs/persist_output_summary",
            big(MESSAGE_BODY_BYTES),
        )
        .route(
            "/internal/v1/chat-recovery-outputs/acknowledge_output_checkpoint",
            big(MESSAGE_BODY_BYTES),
        )
        .route(
            "/internal/v1/chat-recovery-outputs/persist_terminal",
            big(MESSAGE_BODY_BYTES),
        )
        .route(
            "/internal/v1/chat-recovery-outputs/{operation}",
            big(SMALL_BODY_BYTES),
        )
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(4)),
        })
}

async fn write(
    State(workload): State<Workload>,
    // Routes with their own body limit are literal paths without an `{operation}` segment,
    // so the operation is the last path segment rather than a `Path` parameter.
    uri: axum::http::Uri,
    headers: HeaderMap,
    request: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    let operation = crate::operation_from_path(uri.path());
    workload
        .authorize(&headers)
        .map_err(|status| error(status, "internal_auth_failed"))?;
    let Json(mut body) = request.map_err(|_| invalid("invalid_request"))?;
    if allows(&operation, "").is_none() {
        return Err(invalid("unsupported_operation"));
    }
    operation_body(&operation, &body)?;
    prepare(&operation, &mut body)?;
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| unavailable())?;
    let query = if operation == "acknowledge_output_embed" {
        sqlx::query_scalar::<_, Value>(
            "SELECT public.openmates_write_chat_recovery_output_embed_ack($1)",
        )
        .bind(body)
    } else {
        sqlx::query_scalar::<_, Value>("SELECT public.openmates_write_chat_recovery_outputs($1,$2)")
            .bind(operation)
            .bind(body)
    };
    let data = tokio::time::timeout(REQUEST_TIMEOUT, query.fetch_one(&workload.pool))
        .await
        .map_err(|_| unavailable())?
        .map_err(transaction_error)?;
    Ok(Json(json!({"data": data})))
}
