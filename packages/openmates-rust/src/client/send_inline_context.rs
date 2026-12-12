//! One-frame Project turn: the routing and details context travel inside
//! `chat_turn_admit` instead of two `chat_turn_context_ready` frames.
//! Shared client core (CLI, SDK, Apple, and the web binding later); the server
//! side is `chat_turn_admit_inline_context_v1`. Plan: `docs/proposals/project-edit-latency.md`
//! step 1. Without the capability, or when the context cannot be built or fits no
//! frame, the three-frame path in `send_project_binding` runs unchanged.
use super::plaintext::Plain;
use super::sync_capability::AsyncCryptoScope;
use super::transport::{send, send_plaintext, wait_any, Socket};
use super::*;

/// Server capability announced in the `server_capabilities` startup frame.
pub(in crate::client) const INLINE_CONTEXT_CAPABILITY: &str = "chat_turn_admit_inline_context_v1";

/// Largest serialised admit payload that may carry inline context. The server
/// frame limit is 256 kB; the margin covers the frame envelope and the
/// encrypted copies the server derives from the same frame.
pub(in crate::client) const MAX_INLINE_ADMIT_BYTES: usize = 192 * 1024;

const PHASES: [&str; 2] = ["routing", "details"];

/// What one `chat_turn_context_ack` of an inline phase asks the client to do.
/// Shared by the core's own socket loop and the web shell (`sendPrep`
/// `inlineContext`), so both settle inline phases the same way.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum InlineAck {
    /// `accepted` or `duplicate`: the phase is stored.
    Stored(&'static str),
    /// `not_applied`: send this phase as an ordinary `chat_turn_context_ready`.
    Resend(&'static str),
    /// `rejected`: stop; the turn's own terminal reports the refusal.
    Rejected(&'static str),
}

/// Decide one ack (its `payload`) given the phases already settled.
///
/// # Errors
/// [`Error::Protocol`] for an unknown phase or status, or a repeated phase.
pub(crate) fn inline_ack_step(ack: &Value, seen: &[&str]) -> Result<InlineAck> {
    let phase = PHASES
        .iter()
        .copied()
        .find(|name| ack["phase"] == *name)
        .ok_or(Error::Protocol)?;
    if seen.contains(&phase) {
        return Err(Error::Protocol);
    }
    match ack["status"].as_str() {
        Some("accepted" | "duplicate") => Ok(InlineAck::Stored(phase)),
        Some("not_applied") => Ok(InlineAck::Resend(phase)),
        Some("rejected") => Ok(InlineAck::Rejected(phase)),
        _ => Err(Error::Protocol),
    }
}

/// Context built before admission and still owed to the server if it answers
/// `not_applied`. The values are plaintext inside TLS, exactly like the
/// details frame; never log or `Debug` them.
pub(in crate::client) struct InlineContext {
    pub(in crate::client) routing: Plain<Value>,
    pub(in crate::client) details: Plain<Value>,
}

/// Remove fields the server derives itself and cap the memory catalogue to the
/// rows the details frame carries. Shared by the inline and the framed path so
/// both send the identical `context`.
///
/// # Errors
/// [`Error::Protocol`] when `context` is not an object.
pub(in crate::client) fn trim_details_context(context: &mut Plain<Value>) -> Result<()> {
    let fields = context.as_object_mut().ok_or(Error::Protocol)?;
    fields.remove("active_focus_id");
    if let Some(Value::Array(rows)) = fields.remove("project_memory_catalog") {
        let rows = rows
            .into_iter()
            .take(24)
            .map(|row| {
                json!({
                    "id":row["id"], "title":row["title"], "when_to_use":row["when_to_use"],
                    "load_mode":row["load_mode"], "source":row["source"],
                })
            })
            .collect::<Vec<_>>();
        fields.insert("memory_catalog".into(), Value::Array(rows));
    }
    Ok(())
}

/// Put `{"routing", "details"}` into `payload["inline_context"]` when the
/// result stays within `limit` serialised bytes; otherwise leave `payload`
/// untouched and return `None`. Routing is always `{}` because the Project
/// focus is already active.
pub(in crate::client) fn attach_within_limit(
    payload: &mut Plain<Value>,
    details: Plain<Value>,
    limit: usize,
) -> Option<InlineContext> {
    let routing = Plain::new(json!({}));
    let inline = Plain::new(json!({"routing": *routing, "details": *details}));
    let size =
        serde_json::to_vec(&**payload).ok()?.len() + serde_json::to_vec(&*inline).ok()?.len();
    if size > limit {
        return None;
    }
    payload["inline_context"] = inline.into_inner();
    Some(InlineContext { routing, details })
}

/// Shell entry (web `sendPrep` `inlineContext`): the admit `payload` with
/// `inline_context` holding `details` (and `routing` when given) within
/// [`MAX_INLINE_ADMIT_BYTES`], or `None` when it does not fit or a phase is not
/// an object, so the shell keeps the separate context frames. Without
/// `routing` the server stores `{}` only when it confirms the chat's Project
/// focus at admission, otherwise it acks both phases `not_applied`.
/// Inputs and dropped copies are wiped on drop like every other plaintext.
pub(crate) fn admit_with_inline_phases(payload: Value, routing: Option<Value>, details: Value) -> Option<Value> {
    let mut payload = Plain::new(payload);
    let mut inline = Plain::new(json!({"details": details}));
    if let Some(routing) = routing {
        inline["routing"] = routing;
    }
    if inline.as_object()?.values().any(|phase| !phase.is_object()) {
        return None;
    }
    let size = serde_json::to_vec(&*payload).ok()?.len() + serde_json::to_vec(&*inline).ok()?.len();
    if size > MAX_INLINE_ADMIT_BYTES {
        return None;
    }
    payload["inline_context"] = inline.into_inner();
    Some(payload.into_inner())
}

impl Client {
    /// Core entry point for shells: given the chat, the turn text and the admit
    /// `payload` built by the turn preparation (its `inference_request` carries
    /// `explicit_project_activation`), add `inline_context` when the server
    /// advertises the capability, the chat's active focus is the one being
    /// admitted, the context can be built now and the frame stays small enough.
    ///
    /// Returns the context to settle after admission with
    /// [`Client::settle_inline_phases`], or `None` when the old three-frame path
    /// must run. A build failure never blocks the send.
    ///
    /// # Errors
    /// [`Error::Cancelled`] on cancellation or a changed chat scope.
    pub(in crate::client) async fn attach_inline_project_context(
        &mut self,
        ws: &Socket,
        chat: &str,
        text: &str,
        payload: &mut Plain<Value>,
        scope: &AsyncCryptoScope,
        cancel: &CancellationToken,
    ) -> Result<Option<InlineContext>> {
        if !ws.advertised(INLINE_CONTEXT_CAPABILITY)? {
            return Ok(None);
        }
        // The turn preparation puts the activation inside the inference request
        // (send_turn_stages), which is where the server reads it as well.
        let activation_request = &payload["inference_request"]["explicit_project_activation"];
        let (Some(project_id), Some(focus_id)) = (
            activation_request["project_id"].as_str().map(str::to_owned),
            activation_request["focus_id"].as_str().map(str::to_owned),
        ) else {
            return Ok(None);
        };
        let active = match self.current_project_focus(scope, chat).await {
            Ok(active) => active,
            Err(Error::Cancelled) => return Err(Error::Cancelled),
            Err(_) => return Ok(None),
        };
        let activation = active["activation_id"].as_str().map(str::to_owned);
        // A turn that would create a new activation keeps the three-frame path.
        let Some(activation) = activation.filter(|_| {
            active["project_id"] == project_id.as_str() && active["focus_id"] == focus_id.as_str()
        }) else {
            return Ok(None);
        };
        let loaded = self
            .scoped_project_context(chat, text, Some((&project_id, &activation)))
            .await;
        scope.check_chat(self, chat)?;
        if cancel.is_cancelled() {
            return Err(Error::Cancelled);
        }
        let mut details = match loaded {
            Ok(value) => Plain::new(value),
            Err(Error::Cancelled) => return Err(Error::Cancelled),
            Err(_) => return Ok(None),
        };
        if trim_details_context(&mut details).is_err() {
            return Ok(None);
        }
        Ok(attach_within_limit(
            payload,
            details,
            MAX_INLINE_ADMIT_BYTES,
        ))
    }

    /// Wait for the `chat_turn_context_ack` of each inline phase. `accepted` and
    /// `duplicate` finish a phase; `not_applied` sends that phase as an ordinary
    /// `chat_turn_context_ready` frame with the context built before admission;
    /// `rejected` ends delivery the way a refused frame does today (the turn's
    /// own terminal reports it, the client does not invent a second signal).
    ///
    /// `identity` holds `chat_id`, `turn_id`, `message_id`, `request_id`, `team_id`.
    ///
    /// # Errors
    /// [`Error::Cancelled`] on cancellation, [`Error::Protocol`] on an unknown
    /// status or a repeated phase.
    pub(in crate::client) async fn settle_inline_phases(
        &mut self,
        ws: &mut Socket,
        identity: &Value,
        inline: &InlineContext,
        scope: &AsyncCryptoScope,
        cancel: &CancellationToken,
    ) -> Result<()> {
        let chat = required(identity, "chat_id")?;
        let request_id = required(identity, "request_id")?;
        let mut seen: Vec<String> = Vec::new();
        while seen.len() < PHASES.len() {
            let (_, ack) = tokio::select! {
                biased;
                _ = cancel.cancelled() => return Err(Error::Cancelled),
                ack = wait_any(ws, &["chat_turn_context_ack"], "request_id", request_id) => ack?,
            };
            scope.check_chat(self, chat)?;
            let ack = ack.get("payload").unwrap_or(&ack);
            let step = {
                let settled: Vec<&str> = seen.iter().map(String::as_str).collect();
                inline_ack_step(ack, &settled)?
            };
            match step {
                InlineAck::Stored(phase) => seen.push(phase.to_owned()),
                InlineAck::Rejected(_) => return Ok(()),
                InlineAck::Resend(phase) => {
                    seen.push(phase.to_owned());
                    let mut frame = identity.clone();
                    frame["phase"] = json!(phase);
                    if phase == "routing" {
                        frame["context"] = (*inline.routing).clone();
                        send(ws, "chat_turn_context_ready", frame).await?;
                    } else {
                        frame["context"] = (*inline.details).clone();
                        send_plaintext(ws, "chat_turn_context_ready", frame).await?;
                    }
                }
            }
        }
        Ok(())
    }
}
