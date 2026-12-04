//! "Reply settled" marker that lets a warm follow-up send skip reply discovery.
//!
//! Shared core, web `sendPrep` unit (one wasm instance in the shared Worker).
//! Replaces the TypeScript condition that ran `discoverRepliesForSend` before
//! every follow-up send. Spec: specifications/features/chats#chats.message.identity-idempotent.
//!
//! Invariant: a marker proves "the latest assistant reply of this chat was
//! delivered live on the current connection and persisted locally at exactly
//! this `messages_v`, and no recovery job was seen for it". Anything that could
//! make a reply exist only on the server (reconnect, restart of the worker,
//! workspace change, a recovery-job signal, a version mismatch) removes the
//! proof, and the shell runs discovery exactly as before. Losing state is safe.
use super::protocol;
use serde_json::{json, Value};
use std::cell::RefCell;
use std::collections::HashMap;

/// Upper bound of tracked chats; beyond it the oldest proofs are dropped.
const MAX_MARKERS: usize = 64;

/// Proof for one chat, see the module doc.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Marker {
    messages_v: i64,
    epoch: u64,
    workspace: String,
    assistant_message_id: String,
    seq: u64,
}

/// Marker store plus the connection epoch it is valid for.
#[derive(Debug, Default)]
pub struct ReplySettled {
    epoch: u64,
    seq: u64,
    markers: HashMap<String, Marker>,
}

impl ReplySettled {
    /// Records that the live-delivered reply `assistant_message_id` was persisted at `messages_v`.
    pub fn mark(
        &mut self,
        chat_id: &str,
        workspace: &str,
        messages_v: i64,
        assistant_message_id: &str,
    ) {
        self.seq += 1;
        if self.markers.len() >= MAX_MARKERS && !self.markers.contains_key(chat_id) {
            if let Some(oldest) = self
                .markers
                .iter()
                .min_by_key(|(_, m)| m.seq)
                .map(|(k, _)| k.clone())
            {
                self.markers.remove(&oldest);
            }
        }
        self.markers.insert(
            chat_id.to_string(),
            Marker {
                messages_v,
                epoch: self.epoch,
                workspace: workspace.to_string(),
                assistant_message_id: assistant_message_id.to_string(),
                seq: self.seq,
            },
        );
    }

    /// A recovery job was observed for the chat: its proof no longer holds.
    pub fn recovery_signal(&mut self, chat_id: &str) {
        self.markers.remove(chat_id);
    }

    /// The connection ended: every proof belonged to it. Starts a new epoch.
    pub fn connection_lost(&mut self) {
        self.epoch += 1;
        self.markers.clear();
    }

    /// Drops everything (logout, workspace change).
    pub fn reset(&mut self) {
        self.markers.clear();
        self.epoch += 1;
    }

    /// True only when a marker of the current epoch and workspace equals the local `messages_v`.
    pub fn may_skip_reply_recovery(
        &self,
        chat_id: &str,
        workspace: &str,
        local_messages_v: i64,
    ) -> bool {
        self.markers.get(chat_id).is_some_and(|m| {
            m.epoch == self.epoch
                && m.workspace == workspace
                && m.messages_v == local_messages_v
                && !m.assistant_message_id.is_empty()
        })
    }
}

thread_local! {
    // One wasm instance serves one Worker thread; native tests get one state per test thread.
    static STATE: RefCell<ReplySettled> = RefCell::new(ReplySettled::default());
}

/// `{op, chatId?, workspace?, messagesV?, assistantMessageId?}` -> `{skip}` (false for every op but `check`).
///
/// Ops: `mark`, `check`, `recoverySignal`, `connectionLost`, `reset`.
///
/// # Errors
/// `protocol` for malformed JSON, an unknown op or a missing field of the op.
pub fn reply_settled_json(input: &str) -> Result<String, String> {
    let value: Value = serde_json::from_str(input).map_err(protocol)?;
    let text = |key: &str| {
        value
            .get(key)
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or("protocol")
    };
    let version = || {
        value
            .get("messagesV")
            .and_then(Value::as_i64)
            .ok_or("protocol")
    };
    let op = text("op")?;
    let skip = STATE.with(|state| -> Result<bool, &'static str> {
        let mut state = state.borrow_mut();
        match op {
            "mark" => state.mark(
                text("chatId")?,
                text("workspace")?,
                version()?,
                text("assistantMessageId")?,
            ),
            "check" => {
                return Ok(state.may_skip_reply_recovery(
                    text("chatId")?,
                    text("workspace")?,
                    version()?,
                ));
            }
            "recoverySignal" => state.recovery_signal(text("chatId")?),
            "connectionLost" => state.connection_lost(),
            "reset" => state.reset(),
            _ => return Err("protocol"),
        }
        Ok(false)
    })?;
    Ok(json!({"skip": skip}).to_string())
}
