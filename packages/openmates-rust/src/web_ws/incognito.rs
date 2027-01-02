//! What to do when the server refuses an Incognito question for want of a live session.
//!
//! A connection that another one of the same page replaced for a moment loses its
//! live session for good, while everything else on it goes on working. The server
//! refuses an Incognito question on it before doing anything with it, and expects
//! a new connection. The page holds the question in memory for the short time a
//! refusal can arrive; this decides whether the same question leaves again.
//! spec: incognito-chats.send.refused-session, sdk.client.thin-platform-boundary
use serde_json::{json, Value};

use super::{bool_of, parse_object, uint_of, PROTOCOL};

/// How often one question may leave again before the person is told.
pub const MAX_RESENDS: u64 = 3;

/// Refusal decision. Input `{messageId: string|null, held: [{id, resends}], renewing}`:
/// the message the refusal names, the questions the page still holds, and whether
/// a new connection is already being opened for another one.
///
/// `resend` names the question, its new count and whether to open a new connection
/// (`renew`; questions refused together share one). `tell` means the person has to be
/// told; `id` is the question to forget, or null. A refusal that names no message is
/// matched only when a single question is held, never guessed.
///
/// # Errors
/// `protocol` when the input is not that shape.
pub fn refusal_json(input: &str) -> Result<String, String> {
    let input = parse_object(input)?;
    let renewing = bool_of(&input, "renewing")?;
    let named = match input.get("messageId") {
        Some(Value::Null) => None,
        Some(Value::String(id)) => Some(id.as_str()),
        _ => return Err(PROTOCOL.to_string()),
    };
    let mut held = Vec::new();
    for one in input
        .get("held")
        .and_then(Value::as_array)
        .ok_or_else(|| PROTOCOL.to_string())?
    {
        let id = one
            .get("id")
            .and_then(Value::as_str)
            .ok_or_else(|| PROTOCOL.to_string())?;
        held.push((id, uint_of(one, "resends")?));
    }
    let question = match (named, held.as_slice()) {
        (Some(id), all) => all.iter().find(|one| one.0 == id),
        (None, [only]) => Some(only),
        (None, _) => None,
    };
    let plan = match question {
        Some((id, resends)) if *resends < MAX_RESENDS => {
            json!({"kind": "resend", "id": id, "resends": resends + 1, "renew": !renewing})
        }
        Some((id, _)) => json!({"kind": "tell", "id": id}),
        None => json!({"kind": "tell", "id": null}),
    };
    Ok(plan.to_string())
}
