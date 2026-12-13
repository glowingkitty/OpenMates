//! Transient preview of an authorized Personal Project commit. The editor's replica,
//! pending writes, and version base only change through the durable commit path.

use super::session::{LiveSession, Slot};
use super::session_types::Event;
use super::{LiveItemKind, stored_form::text_from_content};
use crate::{client::toon, crypto::server_fields};
use serde_json::Value;

const MAX_CIPHERTEXT_CHARS: usize = 128 * 1024;
const PREVIEW_TIMEOUT_MS: u64 = 12_000;

pub(super) struct PendingPreview {
    pub(super) operation_id: String,
    pub(super) base_revision: i64,
    pub(super) expires_at: u64,
    /// Highest `seq` accepted so far for this operation (0 for a single complete frame).
    pub(super) seq: u64,
    /// True while only progressive frames arrived; the complete frame ends that phase.
    pub(super) partial: bool,
    /// Built by the client from streamed embed data (`project_preview_stream`); the
    /// server's own preview of the same edit replaces it.
    pub(super) local: bool,
    /// The decrypted text of a complete server preview. Its sealed version number matched
    /// the proposed revision, so it is that revision's committed text if the commit lands.
    pub(super) committed_text: Option<zeroize::Zeroizing<String>>,
}

pub(super) fn emit(
    item_id: &str,
    operation_id: &str,
    text: Option<String>,
    status: &'static str,
) -> Event {
    Event::ProjectPreview {
        item_id: item_id.to_owned(),
        operation_id: operation_id.to_owned(),
        text,
        status,
    }
}

/// Why a pending-save preview frame did or did not produce a preview. Content-free: it
/// only names the gate, so one live run can show which condition dropped the preview.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PreviewGate {
    /// The frame carried no item or operation id.
    BadFrame,
    /// The frame's item is not open in this session.
    NoSlot,
    /// The item is not open inside the frame's Project (set by the driver).
    NoOpenProject,
    /// The item is open in another Project than the frame claims (set by the driver).
    ProjectMismatch,
    /// `base_revision` was missing or not positive.
    BadRevision,
    /// The socket is not connected.
    NotConnected,
    /// A preview is pending or this operation was already previewed.
    Duplicate,
    /// A progressive frame's `seq` did not exceed the newest one already shown.
    StaleSeq,
    /// The item is not a code editor.
    NotCode,
    /// The editor has not subscribed to the item.
    NotSubscribed,
    /// The editor cannot edit the item.
    ReadOnly,
    /// The editor base version differs from the frame's base revision.
    BaseMismatch,
    /// The editor has unsaved local edits.
    Dirty,
    /// A checkpoint write is in flight.
    CheckpointInflight,
    /// The editor outbox holds unsent operations.
    OutboxPending,
    /// `proposed_revision` is not `base_revision + 1`.
    WrongRevision,
    /// The ciphertext is missing or too large.
    BadCiphertext,
    /// The editor holds no content key.
    NoKey,
    /// The ciphertext did not decrypt or decode.
    DecryptFailed,
    /// The decrypted content carries another version number.
    VersionMismatch,
    /// The decrypted content has no code text.
    BadContent,
    /// A streamed edit names a Project path that no open editor has (stream previews).
    NoOpenPath,
    /// The streamed edit was stopped: a diff failed or the server's preview took over.
    StreamStopped,
    /// A server-built preview is already pending for the item (stream previews).
    ServerPreview,
    /// No hunk of the streamed diff is complete yet (stream previews).
    PatchIncomplete,
    /// The streamed diff did not apply to the editor's text (stream previews).
    PatchFailed,
    /// The preview was shown.
    Accepted,
}

impl PreviewGate {
    /// Stable lowercase name for diagnostics.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::BadFrame => "bad_frame",
            Self::NoSlot => "no_slot",
            Self::NoOpenProject => "no_open_project",
            Self::ProjectMismatch => "project_mismatch",
            Self::BadRevision => "bad_revision",
            Self::NotConnected => "not_connected",
            Self::Duplicate => "duplicate",
            Self::StaleSeq => "stale_seq",
            Self::NotCode => "not_code",
            Self::NotSubscribed => "not_subscribed",
            Self::ReadOnly => "read_only",
            Self::BaseMismatch => "base_mismatch",
            Self::Dirty => "dirty",
            Self::CheckpointInflight => "checkpoint_inflight",
            Self::OutboxPending => "outbox_pending",
            Self::WrongRevision => "wrong_revision",
            Self::BadCiphertext => "bad_ciphertext",
            Self::NoKey => "no_key",
            Self::DecryptFailed => "decrypt_failed",
            Self::VersionMismatch => "version_mismatch",
            Self::BadContent => "bad_content",
            Self::NoOpenPath => "no_open_path",
            Self::StreamStopped => "stream_stopped",
            Self::ServerPreview => "server_preview",
            Self::PatchIncomplete => "patch_incomplete",
            Self::PatchFailed => "patch_failed",
            Self::Accepted => "accepted",
        }
    }
}

pub(super) fn editor_gate(slot: &Slot, revision: i64) -> Option<PreviewGate> {
    if slot.kind != LiveItemKind::Code {
        Some(PreviewGate::NotCode)
    } else if !slot.subscribed {
        Some(PreviewGate::NotSubscribed)
    } else if slot.can_edit != Some(true) {
        Some(PreviewGate::ReadOnly)
    } else if slot.base_version != Some(revision) {
        Some(PreviewGate::BaseMismatch)
    } else if slot.dirty_since.is_some() {
        Some(PreviewGate::Dirty)
    } else if slot.checkpoint_inflight {
        Some(PreviewGate::CheckpointInflight)
    } else if slot
        .item
        .as_ref()
        .is_some_and(|item| !item.outbox().is_empty())
    {
        Some(PreviewGate::OutboxPending)
    } else if slot.item.is_none() {
        Some(PreviewGate::OutboxPending)
    } else {
        None
    }
}

fn clean_editor(slot: &Slot, revision: i64) -> bool {
    editor_gate(slot, revision).is_none()
}

impl LiveSession {
    pub(super) fn on_project_preview(
        &mut self,
        opening: bool,
        payload: &Value,
        now_ms: u64,
    ) -> Vec<Event> {
        self.project_preview_outcome(opening, payload, now_ms).0
    }

    /// As [`Self::on_project_preview`], also naming the gate that decided the outcome.
    pub(super) fn project_preview_outcome(
        &mut self,
        opening: bool,
        payload: &Value,
        now_ms: u64,
    ) -> (Vec<Event>, PreviewGate) {
        match self.project_preview_inner(opening, payload, now_ms) {
            Ok(events) => {
                if opening {
                    let item = payload["embed_id"].as_str().unwrap_or_default();
                    self.stream_superseded_by_server(item);
                }
                (events, PreviewGate::Accepted)
            }
            Err(gate) => (Vec::new(), gate),
        }
    }

    fn project_preview_inner(
        &mut self,
        opening: bool,
        payload: &Value,
        now_ms: u64,
    ) -> Result<Vec<Event>, PreviewGate> {
        let Some((item_id, operation_id)) = payload["embed_id"].as_str().zip(
            payload["operation_id"]
                .as_str()
                .filter(|id| !id.is_empty() && id.len() <= 128),
        ) else {
            return Err(PreviewGate::BadFrame);
        };
        let connected = self.connected;
        let Some(slot) = self.slots.get_mut(item_id) else {
            return Err(PreviewGate::NoSlot);
        };
        if !opening {
            let status = match payload["status"].as_str() {
                Some("superseded") => "superseded",
                Some("failed") => "failed",
                Some("unconfirmed") => "unconfirmed",
                _ => return Ok(Vec::new()),
            };
            if slot
                .project_preview
                .as_ref()
                .is_some_and(|preview| preview.operation_id == operation_id)
            {
                slot.project_preview = None;
                return Ok(vec![emit(item_id, operation_id, None, status)]);
            }
            return Ok(Vec::new());
        }
        let Some(revision) = payload["base_revision"]
            .as_i64()
            .filter(|revision| *revision > 0)
        else {
            return Err(PreviewGate::BadRevision);
        };
        let Some(proposed_revision) = revision.checked_add(1) else {
            return Err(PreviewGate::BadRevision);
        };
        if !connected {
            return Err(PreviewGate::NotConnected);
        }
        let partial = payload["partial"].as_bool() == Some(true);
        let seq = payload["seq"].as_u64();
        if partial && seq.is_none() {
            return Err(PreviewGate::BadFrame);
        }
        let seq = seq.unwrap_or(0);
        match slot.project_preview.as_ref() {
            // A client-built streaming preview yields to the server's frame.
            Some(pending) if pending.local => {}
            // Progressive frames of the pending operation: newer text replaces older text.
            Some(pending) if pending.operation_id == operation_id && pending.partial => {
                if partial && seq <= pending.seq {
                    return Err(PreviewGate::StaleSeq);
                }
            }
            Some(_) => return Err(PreviewGate::Duplicate),
            None if slot.last_project_preview.as_deref() == Some(operation_id) => {
                return Err(PreviewGate::Duplicate);
            }
            None => {}
        }
        if let Some(gate) = editor_gate(slot, revision) {
            return Err(gate);
        }
        if Some(proposed_revision) != payload["proposed_revision"].as_i64() {
            return Err(PreviewGate::WrongRevision);
        }
        let Some(sealed) = payload["encrypted_content"]
            .as_str()
            .filter(|value| value.len() <= MAX_CIPHERTEXT_CHARS)
        else {
            return Err(PreviewGate::BadCiphertext);
        };
        let Some(key) = slot.key.as_ref() else {
            return Err(PreviewGate::NoKey);
        };
        let Ok(plaintext) = server_fields::decrypt_bytes(sealed, key, &[]) else {
            return Err(PreviewGate::DecryptFailed);
        };
        let Ok(plaintext) = std::str::from_utf8(&plaintext) else {
            return Err(PreviewGate::DecryptFailed);
        };
        let Ok(content) = toon::decode(plaintext) else {
            return Err(PreviewGate::DecryptFailed);
        };
        if content["version_number"].as_i64() != Some(proposed_revision) {
            return Err(PreviewGate::VersionMismatch);
        }
        let Ok(text) = text_from_content(slot.kind, &content) else {
            return Err(PreviewGate::BadContent);
        };
        slot.last_project_preview = Some(operation_id.to_owned());
        slot.project_preview = Some(PendingPreview {
            operation_id: operation_id.to_owned(),
            base_revision: revision,
            expires_at: now_ms.saturating_add(PREVIEW_TIMEOUT_MS),
            seq,
            partial,
            local: false,
            committed_text: (!partial).then(|| zeroize::Zeroizing::new(text.clone())),
        });
        let status = if partial { "pending" } else { "saving" };
        Ok(vec![emit(item_id, operation_id, Some(text), status)])
    }

    /// The base revision and text of `operation_id`'s complete server preview when it
    /// proposed exactly `revision`: what the durable commit of that operation stored.
    pub(super) fn previewed_commit(
        &self,
        item_id: &str,
        operation_id: &str,
        revision: i64,
    ) -> Option<(i64, String)> {
        let preview = self.slots.get(item_id)?.project_preview.as_ref()?;
        let text = preview.committed_text.as_ref()?;
        let proposed = preview.base_revision.checked_add(1);
        if preview.operation_id != operation_id || proposed != Some(revision) {
            return None;
        }
        Some((preview.base_revision, text.to_string()))
    }

    pub(super) fn expire_project_previews(
        &mut self,
        now_ms: u64,
        visible_changes: &[Event],
    ) -> Vec<Event> {
        let connected = self.connected;
        self.slots.iter_mut().filter_map(|(id, slot)| {
            let preview = slot.project_preview.as_ref()?;
            let expired = now_ms >= preview.expires_at;
            let replica_changed = visible_changes.iter().any(|event| matches!(event,
                Event::RemoteUpdate { item_id, .. } | Event::VersionWritten { item_id, .. } if item_id == id
            ));
            if !expired && connected && clean_editor(slot, preview.base_revision) && !replica_changed {
                return None;
            }
            let event = emit(id, &preview.operation_id, None, if expired { "unconfirmed" } else { "cleared" });
            slot.project_preview = None;
            Some(event)
        }).collect()
    }
}
