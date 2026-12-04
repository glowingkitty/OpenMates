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
    operation_id: String,
    base_revision: i64,
    expires_at: u64,
}

fn emit(item_id: &str, operation_id: &str, text: Option<String>, status: &'static str) -> Event {
    Event::ProjectPreview {
        item_id: item_id.to_owned(),
        operation_id: operation_id.to_owned(),
        text,
        status,
    }
}

fn clean_editor(slot: &Slot, revision: i64) -> bool {
    slot.kind == LiveItemKind::Code
        && slot.subscribed
        && slot.can_edit == Some(true)
        && slot.base_version == Some(revision)
        && slot.dirty_since.is_none()
        && !slot.checkpoint_inflight
        && slot
            .item
            .as_ref()
            .is_some_and(|item| item.outbox().is_empty())
}

impl LiveSession {
    pub(super) fn on_project_preview(
        &mut self,
        opening: bool,
        payload: &Value,
        now_ms: u64,
    ) -> Vec<Event> {
        let Some((item_id, operation_id)) = payload["embed_id"].as_str().zip(
            payload["operation_id"]
                .as_str()
                .filter(|id| !id.is_empty() && id.len() <= 128),
        ) else {
            return Vec::new();
        };
        let Some(slot) = self.slots.get_mut(item_id) else {
            return Vec::new();
        };
        if !opening {
            let status = match payload["status"].as_str() {
                Some("superseded") => "superseded",
                Some("failed") => "failed",
                Some("unconfirmed") => "unconfirmed",
                // Keep displaying until the stored change arrives or the preview expires.
                _ => return Vec::new(),
            };
            if slot
                .project_preview
                .as_ref()
                .is_some_and(|preview| preview.operation_id == operation_id)
            {
                slot.project_preview = None;
                return vec![emit(item_id, operation_id, None, status)];
            }
            return Vec::new();
        }
        let Some(revision) = payload["base_revision"]
            .as_i64()
            .filter(|revision| *revision > 0)
        else {
            return Vec::new();
        };
        let Some(proposed_revision) = revision.checked_add(1) else {
            return Vec::new();
        };
        if !self.connected
            || slot.project_preview.is_some()
            || slot.last_project_preview.as_deref() == Some(operation_id)
            || !clean_editor(slot, revision)
            || Some(proposed_revision) != payload["proposed_revision"].as_i64()
        {
            return Vec::new();
        }
        let Some(sealed) = payload["encrypted_content"]
            .as_str()
            .filter(|value| value.len() <= MAX_CIPHERTEXT_CHARS)
        else {
            return Vec::new();
        };
        let Some(key) = slot.key.as_ref() else {
            return Vec::new();
        };
        let Ok(plaintext) = server_fields::decrypt_bytes(sealed, key, &[]) else {
            return Vec::new();
        };
        let Ok(plaintext) = std::str::from_utf8(&plaintext) else {
            return Vec::new();
        };
        let Ok(content) = toon::decode(plaintext) else {
            return Vec::new();
        };
        if content["version_number"].as_i64() != Some(proposed_revision) {
            return Vec::new();
        }
        let Ok(text) = text_from_content(slot.kind, &content) else {
            return Vec::new();
        };
        slot.last_project_preview = Some(operation_id.to_owned());
        slot.project_preview = Some(PendingPreview {
            operation_id: operation_id.to_owned(),
            base_revision: revision,
            expires_at: now_ms.saturating_add(PREVIEW_TIMEOUT_MS),
        });
        vec![emit(item_id, operation_id, Some(text), "saving")]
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
