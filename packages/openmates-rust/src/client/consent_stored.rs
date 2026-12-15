//! Find and answer a stored, unanswered memory request outside a send turn.
//! The live turn answers `request_app_settings_memories` through
//! `memory_consent`; once that turn is gone the request only exists as the
//! `app_settings_memories_request` system message. This module re-reads it from
//! history, rebuilds the same dialog and releases through the SAME core
//! (`memory_consent_core`): same decision, anonymization, confirmed frame and
//! response message. Nothing is released without an explicit key decision.
//! Mirrors web `chatSyncServiceHandlersAppSettings.ts`. Spec `features.app-memories`.
use super::consent::{ConsentAnswer, consent_items};
use super::memory_catalog::{self, MemoryRequestDecision};
use super::plaintext::Plain;
use super::stored_memory_request::{HistoryRow, StoredMemoryRequest, pending_memory_request};
use super::sync_capability::AsyncCryptoScope;
use super::transport::{Socket, send, wait};
use super::*;
use crate::model::Item;
use std::collections::BTreeSet;

const SNAPSHOT_TIMEOUT: Duration = Duration::from_secs(20);

/// A stored request plus the consent dialog the app renders for it.
pub struct PendingMemoryRequest {
    /// The stored request (ids and requested keys).
    pub request: StoredMemoryRequest,
    /// Keys the user may approve: categories plus Ask first `memory-<id>` keys.
    /// An answer's approved keys must be a subset of these.
    pub dialog_keys: Vec<String>,
    /// Dialog items, identical to those of a live `StreamUpdate::Consent`.
    pub items: Vec<Item>,
}

/// Everything one stored-request operation needs, read once.
struct StoredContext {
    ws: Socket,
    scope: AsyncCryptoScope,
    request: StoredMemoryRequest,
    key: crate::crypto::Key,
    memories: Plain<Vec<Value>>,
    mappings: Plain<Vec<Value>>,
    decision: Plain<MemoryRequestDecision>,
    event: Value,
}

impl StoredContext {
    async fn close(mut self) {
        let _ =
            crate::platform::time::timeout(Duration::from_millis(100), self.ws.close(None)).await;
    }
}

impl Client {
    /// The latest unanswered, unexpired memory request of `chat_id` with its
    /// consent dialog, or `None`. Releases nothing.
    ///
    /// # Errors
    /// `Unavailable` in a Team scope; session, key, transport and
    /// cancellation errors; `Offline` when the snapshot does not arrive.
    pub async fn pending_memory_request(
        &mut self,
        chat_id: &str,
    ) -> Result<Option<PendingMemoryRequest>> {
        let Some(context) = self.stored_context(chat_id, None).await? else {
            return Ok(None);
        };
        let dialog = dialog_keys(&context.request, &context.decision);
        let items = consent_items(&dialog, &context.decision.ask, &context.memories);
        let pending = PendingMemoryRequest {
            request: context.request.clone(),
            dialog_keys: dialog.into_iter().collect(),
            items,
        };
        context.close().await;
        Ok(Some(pending))
    }

    /// Answer the stored request `request_id` of `chat_id` with `approved_keys`
    /// (empty declines): sends `app_settings_memories_confirmed` with the
    /// released, anonymized entries and persists one response system message.
    /// The request message already exists, so none is persisted again.
    ///
    /// # Errors
    /// `Forbidden` when a key is outside the request's dialog keys;
    /// `Invalid` when `request_id` is not the pending request (unknown,
    /// answered or older than 7 days); `Unavailable` in a Team scope; session,
    /// transport and cancellation errors.
    pub async fn answer_stored_memory_request(
        &mut self,
        chat_id: &str,
        request_id: &str,
        approved_keys: Vec<String>,
    ) -> Result<SendMemoryRequest> {
        if approved_keys.len() > 64 {
            return Err(Error::Forbidden);
        }
        let Some(mut context) = self.stored_context(chat_id, Some(request_id)).await? else {
            return Err(Error::Invalid("No pending memory request with this id."));
        };
        let approved: BTreeSet<String> = approved_keys.into_iter().collect();
        let (updates, _unused) = mpsc::channel(1);
        let cancel = CancellationToken::new();
        let user_message = context.request.user_message_id.clone();
        let result = self
            .memory_consent_core(
                &mut context.ws,
                &context.scope,
                &context.event,
                chat_id,
                &user_message,
                &context.key,
                &context.memories,
                &context.mappings,
                Plain::new(std::mem::take(&mut *context.decision)),
                &updates,
                &cancel,
                ConsentAnswer::Stored(approved),
            )
            .await;
        context.close().await;
        Ok(result?.1)
    }

    /// Read history, find the pending request (`wanted` pins its id), then
    /// load keys, memories and the device's decision exactly like a send turn.
    async fn stored_context(
        &mut self,
        chat_id: &str,
        wanted: Option<&str>,
    ) -> Result<Option<StoredContext>> {
        let scope = AsyncCryptoScope::begin(self)?;
        self.require_browser_owner_guards()?;
        scope.check_chat(self, chat_id)?;
        if self.team()?.is_some() {
            return Err(Error::Unavailable {
                code: "stored_memory_request_team_scope_unavailable",
                reason: "PERSONAL_MEMORIES_ONLY",
            });
        }
        let read = self
            .read_chat_details(
                chat_id,
                chat_details::ChatDetailsOptions {
                    history: chat_details::ChatDetailsHistory::Latest { limit: 100 },
                    ..Default::default()
                },
            )
            .await?;
        read.check(self)?;
        let rows: Vec<HistoryRow<'_>> = read
            .messages
            .iter()
            .filter(|m| m.role == "system")
            .map(|m| HistoryRow {
                id: if m.client_message_id.is_empty() {
                    &m.id
                } else {
                    &m.client_message_id
                },
                content: &m.content,
                created_at: m.created_at.as_i64().unwrap_or(0),
            })
            .collect();
        let now = i64::try_from(now_ms() / 1000).unwrap_or(i64::MAX);
        let Some(request) = pending_memory_request(&rows, now) else {
            return Ok(None);
        };
        if wanted.is_some_and(|id| id != request.request_id) {
            return Ok(None);
        }
        // Earlier placeholders keep a released body consistent with the chat.
        let mut mappings = Plain::new(Vec::<Value>::new());
        for message in &read.messages {
            if let Some(encoded) = message.pii_mappings.as_ref() {
                if let Value::Array(items) =
                    serde_json::from_str::<Value>(&encoded.encoded_json()?)?
                {
                    mappings.extend(items);
                }
            }
        }
        let key = self.edit_chat_key(chat_id).await?;
        scope.check_chat(self, chat_id)?;
        self.active_chat = Some(chat_id.to_owned());
        let mut ws = self.socket_with_task_jobs(false).await?;
        send(&mut ws, "set_active_chat", json!({"chat_id": chat_id})).await?;
        let turn = uuid::Uuid::new_v4().to_string();
        let (snapshot_id, frame) = super::send::turn_stages::personal_snapshot_request(&turn);
        send(&mut ws, "personal_send_context_snapshot", frame).await?;
        let result = crate::platform::time::timeout(
            SNAPSHOT_TIMEOUT,
            wait(
                &mut ws,
                "personal_send_context_snapshot_result",
                "request_id",
                &snapshot_id,
            ),
        )
        .await
        .map_err(|_| Error::Offline)??;
        let snapshot = super::send::turn_stages::accept_personal_snapshot(&turn, result)?;
        let ctx = self
            .turn_snapshot_context(chat_id, None, snapshot, &scope)
            .await?;
        // Auto include Memories of the request are decided from this device's
        // stored load mode like in the live turn; the server's claims never are.
        let mut keys = request.requested_keys.clone();
        keys.extend(
            request
                .auto_memory_ids
                .iter()
                .map(|id| format!("memory-{id}")),
        );
        let event = json!({"request_id": request.request_id, "requested_keys": keys});
        let memory_keys = keys
            .iter()
            .filter(|key| memory_catalog::is_memory_request_key(key))
            .cloned()
            .collect::<BTreeSet<_>>();
        let decision = Plain::new(self.memory_request_decision(chat_id, &memory_keys).await?);
        scope.check_chat(self, chat_id)?;
        let memories = Plain::new(ctx.memories.to_vec());
        Ok(Some(StoredContext {
            ws,
            scope,
            request,
            key,
            memories,
            mappings,
            decision,
            event,
        }))
    }
}

/// Dialog keys of a stored request: its category keys plus the Ask first
/// Memories this device now decides to ask about (same rule as the live turn).
fn dialog_keys(
    request: &StoredMemoryRequest,
    decision: &MemoryRequestDecision,
) -> BTreeSet<String> {
    let mut keys: BTreeSet<String> = request
        .requested_keys
        .iter()
        .filter(|key| !memory_catalog::is_memory_request_key(key))
        .cloned()
        .collect();
    keys.extend(decision.ask.iter().map(|memory| memory.key()));
    keys
}
