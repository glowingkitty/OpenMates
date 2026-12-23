//! Chat turn admission, atomic half: `admit_first_personal`, `admit_saved_personal`,
//! `enqueue_inference` and `verify_routing_admission` of the chat-recovery-transaction
//! extension. A sibling of `chat_turn_admission`, whose router consults this module for
//! these operations; the SQL lives in migration 0094 (`openmates_write_chat_turn_admit`).
//!
//! Named deviations from the extension: ids of new rows (`gen_random_uuid`) and the
//! prepared/expiry clock come from the database, so parity compares them by structure.
//! Reply shapes, error codes and lock order follow `operations.js` and `saved_admission.js`.

/// Operations served through `openmates_write_chat_turn_admit`.
pub(crate) const OPERATIONS: &[&str] = &[
    "admit_first_personal",
    "admit_saved_personal",
    "enqueue_inference",
    "verify_routing_admission",
];

/// SQL entry point of this module's operations.
pub(crate) const ENTRY_SQL: &str = "SELECT public.openmates_write_chat_turn_admit($1,$2)";

/// Error codes the 0094 functions raise in addition to the ones of `chat_turn_admission`.
pub(crate) const SQL_CODES: &[&str] = &[
    "client_update_required",
    "enqueue_identity_mismatch",
    "invalid_billing_identity",
    "invalid_first_personal_admission",
    "invalid_outbox_id",
    "invalid_owner_hash",
    "invalid_preflight_id",
    "invalid_preflight_state",
    "invalid_projection_request",
    "invalid_saved_personal_admission",
    "invalid_task_id",
    "invalid_team_hash",
    "preflight_invalidated",
    "preflight_not_found",
];

/// Request fields per operation (the extension's `OPERATION_FIELDS`), excluding
/// `protocol_version`; `None` for operations of another module.
pub(crate) fn allowed_fields(operation: &str) -> Option<&'static [&'static str]> {
    Some(match operation {
        "admit_first_personal" => &[
            "hashed_user_id",
            "chat_id",
            "turn_id",
            "user_message_id",
            "device_hash",
            "chat_key_version",
            "wrapped_chat_key",
            "recovery_public_key",
            "inference_commitment",
            "commitment_version",
            "expected_messages_v",
            "encrypted_user_message",
            "encrypted_chat_metadata",
        ],
        "admit_saved_personal" => &[
            "hashed_user_id",
            "chat_id",
            "turn_id",
            "user_message_id",
            "device_hash",
            "chat_key_version",
            "wrapped_chat_key",
            "recovery_public_key",
            "inference_commitment",
            "commitment_version",
            "expected_messages_v",
            "encrypted_user_message",
        ],
        "enqueue_inference" => &[
            "preflight_id",
            "hashed_user_id",
            "device_hash",
            "inference_commitment",
            "inference_task_id",
            "billing_identity",
            "outbox_id",
            "include_first_personal_projection",
            "expected_wrapped_chat_key",
        ],
        "verify_routing_admission" => &[
            "preflight_id",
            "inference_task_id",
            "hashed_user_id",
            "hashed_team_id",
            "chat_id",
            "message_id",
            "turn_id",
        ],
        _ => return None,
    })
}
