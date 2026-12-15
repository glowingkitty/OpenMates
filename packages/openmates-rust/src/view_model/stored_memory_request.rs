//! View-model flows for a stored, unanswered memory request: the app finds it
//! after the live turn is gone (restart, sign-out, timeout) and answers it
//! through the same core release path. Wraps `Client::pending_memory_request`
//! and `Client::answer_stored_memory_request`; shells only render and marshal.
//! Native only; spec `features.app-memories`.
use super::actor_host::ViewHost;
use super::convert::embed_ref_from_item;
use super::records::EmbedRef;
use crate::{
    error::{Error, Result},
    local_cache::ByteStore,
};
use futures_util::future::BoxFuture;
use tokio_util::sync::CancellationToken;

/// A pending request with the dialog the shell renders (same items as the
/// live `StreamEvent::Consent`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StoredMemoryRequestView {
    /// Server request id; the answer names it.
    pub request_id: String,
    /// User message the request belongs to.
    pub user_message_id: String,
    /// Keys the stored request asked about.
    pub requested_keys: Vec<String>,
    /// Keys the user may approve; an answer outside them is `Forbidden`.
    pub dialog_keys: Vec<String>,
    /// Consent dialog items.
    pub items: Vec<EmbedRef>,
    /// Creation time in seconds since the epoch.
    pub created_at: i64,
}

/// What an answered stored request released.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StoredMemoryAnswer {
    /// Answered request id.
    pub request_id: String,
    /// Keys that were approved, Auto include ones included.
    pub approved_keys: Vec<String>,
    /// Number of entries sent to the server.
    pub entry_count: u64,
}

/// The latest unanswered memory request of `chat_id` (at most 7 days old), or
/// `None`. Releases nothing.
///
/// # Errors
/// `Unavailable` in a Team scope; session, transport and `Cancelled` errors.
pub fn pending_memory_request<'a, S: ByteStore + 'static, H: ViewHost<S>>(
    host: &'a mut H,
    chat_id: String,
    cancel: &'a CancellationToken,
) -> BoxFuture<'a, Result<Option<StoredMemoryRequestView>>> {
    Box::pin(async move {
        host.core_mut().begin_client_operation(cancel);
        let pending = host
            .core_mut()
            .client_mut()
            .pending_memory_request(&chat_id)
            .await?;
        host.core_mut().persist().await?;
        let Some(pending) = pending else {
            return Ok(None);
        };
        let items = pending
            .items
            .iter()
            .map(embed_ref_from_item)
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(|_| Error::Protocol)?;
        Ok(Some(StoredMemoryRequestView {
            request_id: pending.request.request_id,
            user_message_id: pending.request.user_message_id,
            requested_keys: pending.request.requested_keys,
            dialog_keys: pending.dialog_keys,
            items,
            created_at: pending.request.created_at,
        }))
    })
}

/// Answer the stored request `request_id` of `chat_id` with `approved_keys`
/// (an empty list declines).
///
/// # Errors
/// `Forbidden` for a key outside the request's dialog keys; `Invalid` when the
/// request is unknown, answered or expired; `Unavailable` in a Team scope;
/// session, transport and `Cancelled` errors.
pub fn answer_stored_memory_request<'a, S: ByteStore + 'static, H: ViewHost<S>>(
    host: &'a mut H,
    chat_id: String,
    request_id: String,
    approved_keys: Vec<String>,
    cancel: &'a CancellationToken,
) -> BoxFuture<'a, Result<StoredMemoryAnswer>> {
    Box::pin(async move {
        host.core_mut().begin_client_operation(cancel);
        let record = host
            .core_mut()
            .client_mut()
            .answer_stored_memory_request(&chat_id, &request_id, approved_keys)
            .await?;
        host.core_mut().persist().await?;
        Ok(StoredMemoryAnswer {
            request_id,
            approved_keys: record.approved_keys,
            entry_count: record.entry_count,
        })
    })
}
