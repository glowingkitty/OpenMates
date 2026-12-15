//! Web shell entry for a Project turn's context inside `chat_turn_admit`
//! (server capability `chat_turn_admit_inline_context_v1`, proposal
//! `docs/proposals/project-edit-latency.md` step 1). The web page still builds
//! the routing and details values (Projects are shell-owned there); the core
//! decides how they travel in the admit frame and how each
//! `chat_turn_context_ack` is settled, with the same code as its own send
//! (`client/send_inline_context.rs`). Spec: `chats.send.immediate-admission`.
use super::protocol;
use crate::client::{admit_with_inline_phases, inline_ack_step, InlineAck};
use serde_json::{json, Value};

/// `{op: "attach", payload, details, routing?}` -> `{payload}` (the admit payload
/// with `inline_context`, or `null` when the phases do not fit one frame; without
/// `routing` the server derives it from the focus it confirms), or
/// `{op: "ack", ack, settled: [phase]}` -> `{action, phase}` with `action`
/// `stored`, `resend` (send that phase as `chat_turn_context_ready`) or
/// `rejected`.
///
/// The values are plaintext inside TLS, as in the separate details frame; the
/// core never logs them.
///
/// # Errors
/// `protocol` for malformed input, an unknown op, phase or status, or a phase
/// that was already settled.
pub fn inline_context_json(input: &str) -> Result<String, String> {
    let mut value: Value = serde_json::from_str(input).map_err(protocol)?;
    match value.get("op").and_then(Value::as_str) {
        Some("attach") => {
            let mut take = |key: &str| value.get_mut(key).map(Value::take).filter(|v| !v.is_null());
            let (payload, routing, details) = (take("payload"), take("routing"), take("details"));
            let (Some(payload), Some(details)) = (payload.filter(Value::is_object), details) else {
                return Err(protocol(()));
            };
            if !details.is_object() || routing.as_ref().is_some_and(|r| !r.is_object()) {
                return Err(protocol(()));
            }
            Ok(json!({"payload": admit_with_inline_phases(payload, routing, details)}).to_string())
        }
        Some("ack") => {
            let ack = value.get("ack").filter(|ack| ack.is_object()).ok_or("protocol")?;
            let settled = value
                .get("settled")
                .and_then(Value::as_array)
                .ok_or("protocol")?
                .iter()
                .map(Value::as_str)
                .collect::<Option<Vec<&str>>>()
                .ok_or("protocol")?;
            let (action, phase) = match inline_ack_step(ack, &settled).map_err(protocol)? {
                InlineAck::Stored(phase) => ("stored", phase),
                InlineAck::Resend(phase) => ("resend", phase),
                InlineAck::Rejected(phase) => ("rejected", phase),
            };
            Ok(json!({"action": action, "phase": phase}).to_string())
        }
        _ => Err(protocol(())),
    }
}

#[cfg(test)]
#[path = "inline_context_tests.rs"]
mod tests;
