//! Streaming preview of a Project edit, built in the shared client core from the
//! `send_embed_data` code-embed frames the client already receives while the model writes
//! a code fence. The text is shown through the existing `ProjectPreview` event as
//! progressive frames bound to the open file's base revision; the server's complete
//! preview supersedes it. Display only: writes stay server-side and the editor replica
//! is never touched. Spec: `specifications/features/projects/specification.yml`.

use super::project_preview::{PendingPreview, PreviewGate, editor_gate, emit};
use super::session::LiveSession;
use super::session_types::Event;
use crate::client::toon;
use crate::embed_read::patch::apply_project_file_patch;
use serde_json::Value;
use std::collections::HashMap;

const PREVIEW_TIMEOUT_MS: u64 = 12_000;

/// Prefix of the operation id of a client-built preview.
const LOCAL_PREFIX: &str = "local-";

/// Per open file: its Project path and the streaming embed currently followed.
#[derive(Default)]
pub(super) struct StreamState {
    paths: HashMap<String, String>,
    runs: HashMap<String, Run>,
}

struct Run {
    embed_id: String,
    seq: u64,
    /// A diff did not apply, or the server's preview took over: nothing more is emitted.
    dead: bool,
    last_text: Option<String>,
    /// The last outcome reported for this stream; a gate event is sent only on change.
    last_gate: Option<PreviewGate>,
}

/// Normalizes a Project path like the server's `project_file_path`: no leading `./` or
/// `/`, separators collapsed.
pub(super) fn normalize_path(path: &str) -> String {
    path.replace('\\', "/")
        .split('/')
        .filter(|part| !part.is_empty() && *part != ".")
        .collect::<Vec<_>>()
        .join("/")
}

/// `(old, new)` counts of a `@@ -a,b +c,d @@` header.
fn hunk_counts(header: &str) -> Option<(u64, u64)> {
    let rest = header.strip_prefix("@@ -")?;
    let (old, rest) = rest.split_once(" +")?;
    let (new, _) = rest.split_once(" @@")?;
    let count = |range: &str| match range.split_once(',') {
        Some((_, count)) => count.parse::<u64>().ok(),
        None => range.parse::<u64>().ok().map(|_| 1),
    };
    Some((count(old)?, count(new)?))
}

/// The diff reduced to its headers and the hunks received completely; `None` when no hunk
/// is complete yet. A trailing partial line is dropped (frames arrive per newline).
fn complete_hunks(diff: &str) -> Option<String> {
    let mut rows: Vec<&str> = diff.split('\n').collect();
    rows.pop(); // text after the last newline is an unfinished line
    if rows.len() < 3 || !rows[0].starts_with("--- ") || !rows[1].starts_with("+++ ") {
        return None;
    }
    let mut kept = 2;
    let mut row = 2;
    while row < rows.len() {
        let (old, new) = hunk_counts(rows[row])?;
        let (mut old_seen, mut new_seen) = (0, 0);
        let mut end = row + 1;
        while end < rows.len() && !rows[end].starts_with("@@ ") {
            match rows[end].as_bytes().first() {
                Some(b' ') => {
                    old_seen += 1;
                    new_seen += 1;
                }
                Some(b'-') => old_seen += 1,
                Some(b'+') => new_seen += 1,
                _ => {}
            }
            end += 1;
        }
        if old_seen != old || new_seen != new {
            break;
        }
        kept = end;
        row = end;
    }
    (kept > 2).then(|| format!("{}\n", rows[..kept].join("\n")))
}

/// Content-free diagnostic naming the gate that decided a streamed preview frame.
fn gate_event(item_id: &str, operation_id: &str, gate: PreviewGate) -> Event {
    Event::ProjectPreviewGate {
        item_id: item_id.to_owned(),
        operation_id: operation_id.to_owned(),
        reason: gate.as_str(),
    }
}

/// Frame type of the server's speculative Project diff preview (built before the embed exists).
pub(super) const PREVIEW_FRAME: &str = "project_stream_preview";

/// Frame types that can end a streaming Project edit without a commit.
const WITHDRAW_FRAMES: [&str; 3] = [
    "ai_task_cancel_requested",
    "ai_response_storage_failed",
    "error",
];

/// Markers of the line the server writes under a Project diff that was shown but not
/// written (`_project_diff_refusal_note`).
const REFUSAL_MARKERS: [&str; 2] = [
    "waiting for the Project machine._",
    "not applied: check the current Project file and retry the diff._",
];

/// Whether the host should pass this frame type to [`stream_frame_withdraws`] or the
/// stream router (`send_embed_data` builds previews, the others may withdraw them).
pub(super) fn is_stream_frame(message_type: &str) -> bool {
    message_type == "send_embed_data"
        || message_type == PREVIEW_FRAME
        || message_type == "ai_message_update"
        || message_type == "ai_message_ready"
        || WITHDRAW_FRAMES.contains(&message_type)
}

/// Whether a turn frame ends the streamed edit unsuccessfully: a cancel or error frame, or
/// final assistant content that carries the diff refusal note.
pub(super) fn stream_frame_withdraws(message_type: &str, payload: &Value) -> bool {
    if WITHDRAW_FRAMES.contains(&message_type) {
        return true;
    }
    if message_type != "ai_message_update" && message_type != "ai_message_ready" {
        return false;
    }
    ["full_content_so_far", "content"]
        .into_iter()
        .filter_map(|key| payload[key].as_str())
        .any(|text| REFUSAL_MARKERS.iter().any(|marker| text.contains(marker)))
}

impl LiveSession {
    /// Registers the Project path of the file open as `item_id` (the owner calls it with
    /// `open`); streamed embeds are matched to the editor by this path.
    pub fn set_item_path(&mut self, item_id: &str, path: &str) {
        self.stream
            .paths
            .insert(item_id.to_owned(), normalize_path(path));
    }

    /// One `send_embed_data` frame. A code embed still being written whose path is the
    /// open file's yields a local progressive preview; anything else yields nothing.
    pub(super) fn on_project_stream_embed(&mut self, frame: &Value, now_ms: u64) -> Vec<Event> {
        let row = frame.get("payload").unwrap_or(frame);
        let Some(content) = row["content"]
            .as_str()
            .filter(|_| row["type"].as_str() == Some("code") && row["already_encrypted"] != true)
        else {
            return Vec::new();
        };
        let Ok(content) = toon::decode(content) else {
            return Vec::new();
        };
        if content["status"].as_str() != Some("processing") {
            return Vec::new();
        }
        let embed_id = row["embed_id"].as_str().unwrap_or_default();
        let path = [
            &content["filename"],
            &content["project_path"],
            &row["project_path"],
        ]
        .into_iter()
        .filter_map(Value::as_str)
        .map(normalize_path)
        .find(|path| !path.is_empty());
        let Some(path) = path else {
            return Vec::new();
        };
        let Some(code) = content["code"].as_str() else {
            return Vec::new();
        };
        let is_diff = content["language"].as_str() == Some("diff");
        self.project_stream_preview(embed_id, &path, code, is_diff, now_ms)
    }

    /// One `project_stream_preview` frame: the server's cumulative diff body of an edit whose
    /// embed does not exist yet (`processing`), or its withdrawal (`withdrawn`).
    pub(super) fn on_project_preview_frame(&mut self, payload: &Value, now_ms: u64) -> Vec<Event> {
        let Some(preview_id) = payload["preview_id"].as_str().filter(|id| !id.is_empty()) else {
            return Vec::new();
        };
        match payload["status"].as_str() {
            Some("processing") => {
                let (Some(path), Some(code)) =
                    (payload["project_path"].as_str(), payload["code"].as_str())
                else {
                    return Vec::new();
                };
                let is_diff = payload["language"].as_str() == Some("diff");
                self.project_stream_preview(
                    preview_id,
                    &normalize_path(path),
                    code,
                    is_diff,
                    now_ms,
                )
            }
            Some("withdrawn") => self.withdraw_project_stream_preview(preview_id),
            _ => Vec::new(),
        }
    }

    /// Clears only the client-built preview of `embed_id` and ends its run.
    fn withdraw_project_stream_preview(&mut self, embed_id: &str) -> Vec<Event> {
        let operation_id = format!("{LOCAL_PREFIX}{embed_id}");
        let mut events = Vec::new();
        for (id, slot) in &mut self.slots {
            if slot
                .project_preview
                .as_ref()
                .is_some_and(|pending| pending.local && pending.operation_id == operation_id)
            {
                slot.project_preview = None;
                events.push(emit(id, &operation_id, None, "cleared"));
                if let Some(run) = self.stream.runs.get_mut(id) {
                    run.dead = true;
                }
            }
        }
        events
    }

    /// Shared preview builder: `code` (a whole file or a cumulative diff) of the streaming
    /// edit `embed_id` for Project file `path`; nothing when no open file has that path.
    /// A content-free [`Event::ProjectPreviewGate`] names each change of outcome, so a run
    /// shows which condition held a preview back (or that it was shown).
    fn project_stream_preview(
        &mut self,
        embed_id: &str,
        path: &str,
        code: &str,
        is_diff: bool,
        now_ms: u64,
    ) -> Vec<Event> {
        let operation_id = format!("{LOCAL_PREFIX}{embed_id}");
        let Some(item_id) = self
            .stream
            .paths
            .iter()
            .find(|(_, open)| open.as_str() == path)
            .map(|(id, _)| id.clone())
        else {
            // Only a session with open Project files reports it: the other tabs stay quiet.
            if self.stream.paths.is_empty() {
                return Vec::new();
            }
            return vec![gate_event("", &operation_id, PreviewGate::NoOpenPath)];
        };
        let outcome = self.stream_preview_text(&item_id, embed_id, code, is_diff);
        let run = self
            .stream
            .runs
            .get_mut(&item_id)
            .expect("stream_preview_text inserts the item's run");
        let reason = match &outcome {
            Ok(Some(_)) => PreviewGate::Accepted,
            Ok(None) => return Vec::new(),
            Err(gate) => *gate,
        };
        let mut events = Vec::new();
        if run.last_gate != Some(reason) {
            run.last_gate = Some(reason);
            events.push(gate_event(&item_id, &operation_id, reason));
        }
        let Ok(Some((text, base))) = outcome else {
            return events;
        };
        run.seq += 1;
        run.last_text = Some(text.clone());
        let seq = run.seq;
        if let Some(slot) = self.slots.get_mut(&item_id) {
            slot.project_preview = Some(PendingPreview {
                operation_id: operation_id.clone(),
                base_revision: base,
                expires_at: now_ms.saturating_add(PREVIEW_TIMEOUT_MS),
                seq,
                partial: true,
                local: true,
                committed_text: None,
            });
        }
        events.push(emit(&item_id, &operation_id, Some(text), "pending"));
        events
    }

    /// The text to show for the stream's latest frame and the base it is bound to;
    /// `Ok(None)` when it is unchanged, `Err` names the gate that held it back.
    fn stream_preview_text(
        &mut self,
        item_id: &str,
        embed_id: &str,
        code: &str,
        is_diff: bool,
    ) -> Result<Option<(String, i64)>, PreviewGate> {
        let run = self.stream.runs.entry(item_id.to_owned()).or_insert(Run {
            embed_id: embed_id.to_owned(),
            seq: 0,
            dead: false,
            last_text: None,
            last_gate: None,
        });
        if run.embed_id != embed_id {
            // A new stream takes over the item: the sequence keeps growing.
            *run = Run {
                embed_id: embed_id.to_owned(),
                seq: run.seq,
                dead: false,
                last_text: None,
                last_gate: None,
            };
        }
        if run.dead {
            return Err(PreviewGate::StreamStopped);
        }
        let slot = self.slots.get(item_id).ok_or(PreviewGate::NoSlot)?;
        if slot
            .project_preview
            .as_ref()
            .is_some_and(|pending| !pending.local)
        {
            return Err(PreviewGate::ServerPreview);
        }
        let base = slot
            .base_version
            .filter(|base| *base > 0)
            .ok_or(PreviewGate::BadRevision)?;
        if !self.connected {
            return Err(PreviewGate::NotConnected);
        }
        if let Some(gate) = editor_gate(slot, base) {
            return Err(gate);
        }
        let text = if is_diff {
            let original = slot
                .item
                .as_ref()
                .and_then(|item| item.text_form().ok())
                .ok_or(PreviewGate::BadContent)?;
            let patch = complete_hunks(code).ok_or(PreviewGate::PatchIncomplete)?;
            match apply_project_file_patch(&original, &patch) {
                Ok(text) => text,
                Err(_) => {
                    run.dead = true;
                    return Err(PreviewGate::PatchFailed);
                }
            }
        } else {
            code.to_owned()
        };
        if run.last_text.as_deref() == Some(text.as_str()) {
            return Ok(None);
        }
        Ok(Some((text, base)))
    }

    /// The server's own preview of `item_id` took over: stop following the stream.
    pub(super) fn stream_superseded_by_server(&mut self, item_id: &str) {
        if let Some(run) = self.stream.runs.get_mut(item_id) {
            run.dead = true;
        }
    }

    /// Withdraws every client-built preview: the turn errored or was cancelled, or a
    /// refusal note arrived. Server previews are left to their own settlement frames.
    pub fn withdraw_project_stream_previews(&mut self) -> Vec<Event> {
        self.stream.runs.clear();
        self.slots
            .iter_mut()
            .filter_map(|(id, slot)| {
                let pending = slot.project_preview.as_ref().filter(|p| p.local)?;
                let event = emit(id, &pending.operation_id, None, "cleared");
                slot.project_preview = None;
                Some(event)
            })
            .collect()
    }
}
