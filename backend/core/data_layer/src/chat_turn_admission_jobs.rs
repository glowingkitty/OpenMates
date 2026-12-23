//! Sealed recovery job creation and recovery invalidation (`create_sealed_job`,
//! `invalidate_deletion`, `invalidate_rewind`) for the chat turn admission workload.
//! This module only holds the allowlists and the SQL entry; the router in
//! `chat_turn_admission` consults it. Migration 0095 implements the operations and mirrors the
//! extension's `createSealedJob`, `invalidateDeletion` and `invalidateRewind`.
//!
//! Named deviation: the operational event id and the clock values come from the database.

/// Operations served through the jobs entry function.
pub(crate) const OPERATIONS: &[&str] = &[
    "create_sealed_job",
    "invalidate_deletion",
    "invalidate_rewind",
];

/// SQL entry for the operations above (one call is one extension transaction).
pub(crate) const ENTRY_SQL: &str = "SELECT public.openmates_write_chat_turn_jobs($1,$2)";

// The router's 64 MiB body limit already fits a sealed payload (24 MiB string, escaped quotes).

/// Error codes the jobs SQL functions may raise, in addition to the admission codes.
pub(crate) const SQL_CODES: &[&str] = &[
    "empty_call_cleanup_not_eligible",
    "inference_not_running",
    "invalid_cleanup_attempt",
    "invalid_device",
    "invalid_invalidation_scope",
    "invalid_job_id",
    "invalid_messages_version",
    "invalid_preflight_id",
    "invalid_sealed_payload",
    "invalid_task_id",
    "message_deletion_fence_mismatch",
    "pending_team_recovery",
    "sealed_job_mismatch",
];

/// Request fields per operation (the extension's `OPERATION_FIELDS`), excluding
/// `protocol_version`.
pub(crate) fn allowed_fields(operation: &str) -> Option<&'static [&'static str]> {
    Some(match operation {
        "create_sealed_job" => &[
            "job_id",
            "hashed_user_id",
            "chat_id",
            "turn_id",
            "preflight_id",
            "inference_task_id",
            "assistant_message_id",
            "chat_key_version",
            "sealed_payload",
        ],
        "invalidate_deletion" => &[
            "hashed_user_id",
            "scope",
            "chat_id",
            "device_hash",
            "empty_call_cleanup",
            "message_id",
        ],
        "invalidate_rewind" => &["hashed_user_id", "chat_id"],
        _ => return None,
    })
}
