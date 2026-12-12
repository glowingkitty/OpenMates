//! Answer a consent request of a running turn on `ViewModelCore`
//! (`StreamEvent.consent`), through the core's `ConsentAnswerer`. It does not
//! queue behind the actor: the turn that waits for the answer holds it. Also
//! finds and answers a stored memory request after its turn ended.
//! Bindings only marshal. Spec `client-core`.
use crate::CoreError;
use crate::core::CoreCancellation;
use crate::view_core::{ViewModelCore, lock};
use openmates_sdk::error::Error;
use openmates_sdk::view_model;
use std::sync::Arc;

#[uniffi::export]
impl ViewModelCore {
    /// Answer consent request `request_id` of `chat_id`, approving exactly
    /// the items in `approved_item_ids` (an empty list declines).
    ///
    /// # Errors
    /// `Invalid` for an unknown, already answered or ended request, another
    /// chat's request, an unlisted item or more than 64 items; `Cancelled`
    /// when no turn reads answers any more; `Offline` when signed out.
    pub fn answer_consent(
        &self,
        chat_id: String,
        request_id: String,
        approved_item_ids: Vec<String>,
    ) -> Result<(), CoreError> {
        let answerer = lock(&self.shared.consent).clone().ok_or(Error::Offline)?;
        answerer
            .answer(&chat_id, &request_id, approved_item_ids)
            .map_err(CoreError::from)
    }
}

/// A stored, unanswered memory request with the dialog to render (the same
/// items a live consent prompt carries).
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct StoredMemoryRequestRecord {
    /// Request id; the answer names it.
    pub request_id: String,
    /// User message the request belongs to.
    pub user_message_id: String,
    /// Keys the stored request asked about.
    pub requested_keys: Vec<String>,
    /// Keys the user may approve; others are refused with `Forbidden`.
    pub dialog_keys: Vec<String>,
    /// Consent dialog items.
    pub items: Vec<crate::view_records::EmbedRefRecord>,
    /// Creation time in seconds since the epoch.
    pub created_at: i64,
}

/// What an answered stored memory request released.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct StoredMemoryAnswerRecord {
    /// Answered request id.
    pub request_id: String,
    /// Approved keys, Auto include ones included.
    pub approved_keys: Vec<String>,
    /// Entries sent to the server.
    pub entry_count: u64,
}

#[uniffi::export]
impl ViewModelCore {
    /// The latest unanswered memory request of `chat_id` (at most 7 days
    /// old) with its consent dialog, or `nil`. Releases nothing. Runs on the
    /// actor.
    ///
    /// # Errors
    /// `Authentication` when signed out; `Unavailable` in a Team scope;
    /// `Offline`; `Cancelled`.
    pub async fn pending_memory_request(
        &self,
        chat_id: String,
        cancellation: Option<Arc<CoreCancellation>>,
    ) -> Result<Option<StoredMemoryRequestRecord>, CoreError> {
        let (shared, token) = (self.shared.clone(), self.detached(cancellation));
        self.run(async move {
            let found = shared
                .signed_in(token, move |host, _sink, cancel| {
                    view_model::pending_memory_request(host, chat_id, cancel)
                })
                .await?;
            Ok(found.map(|view| StoredMemoryRequestRecord {
                request_id: view.request_id,
                user_message_id: view.user_message_id,
                requested_keys: view.requested_keys,
                dialog_keys: view.dialog_keys,
                items: view.items.into_iter().map(Into::into).collect(),
                created_at: view.created_at,
            }))
        })
        .await
    }

    /// Answer the stored memory request `request_id` of `chat_id`, approving
    /// exactly `approved_keys` (an empty list declines). Releases through the
    /// same path as a live consent answer. Runs on the actor.
    ///
    /// # Errors
    /// `Forbidden` for a key outside the request's `dialog_keys`; `Invalid`
    /// for an unknown, answered or expired request; `Authentication` when
    /// signed out; `Offline`; `Cancelled`.
    pub async fn answer_stored_memory_request(
        &self,
        chat_id: String,
        request_id: String,
        approved_keys: Vec<String>,
        cancellation: Option<Arc<CoreCancellation>>,
    ) -> Result<StoredMemoryAnswerRecord, CoreError> {
        let (shared, token) = (self.shared.clone(), self.detached(cancellation));
        self.run(async move {
            let answer = shared
                .signed_in(token, move |host, _sink, cancel| {
                    view_model::answer_stored_memory_request(
                        host,
                        chat_id,
                        request_id,
                        approved_keys,
                        cancel,
                    )
                })
                .await?;
            Ok(StoredMemoryAnswerRecord {
                request_id: answer.request_id,
                approved_keys: answer.approved_keys,
                entry_count: answer.entry_count,
            })
        })
        .await
    }
}
