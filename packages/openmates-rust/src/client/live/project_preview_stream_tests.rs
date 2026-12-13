//! Streaming Project edit preview built from code-embed frames: whole files, diffs, path
//! matching, withdrawal, server supersession and the dirty-editor gate.

use super::LiveItemKind;
use super::session::LiveSession;
use super::session_types::Event;
use super::support::{ID, KEY, create, snapshot_of};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::{Value, json};

const BASE: &str = "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n";

fn session() -> LiveSession {
    let peer = create(LiveItemKind::Code, BASE);
    let mut session = LiveSession::default();
    session.set_connected(true);
    session.open(ID, LiveItemKind::Code);
    session
        .provide_keys(
            ID,
            super::driver::LiveKeys {
                epoch: 1,
                current: zeroize::Zeroizing::new(KEY),
                previous: vec![],
            },
            Vec::new(),
        )
        .expect("key");
    let snap = snapshot_of(&peer);
    let body = json!({"item_id": ID, "role": "edit", "updates": [], "head_seq": snap.seq,
        "snapshot": {"seq": snap.seq, "epoch": 1, "payload": STANDARD.encode(&snap.sealed)}});
    session.on_frame("live_item_state", &body, 0).unwrap();
    session.set_base_version(ID, Some(3));
    session.set_item_path(ID, "src/app.rs");
    session
}

/// The display events of a frame; the content-free gate diagnostics are checked apart.
trait Shown {
    fn stream(&mut self, frame: &Value, now_ms: u64) -> Vec<Event>;
    fn spec(&mut self, frame: &Value, now_ms: u64) -> Vec<Event>;
}

fn without_gates(events: Vec<Event>) -> Vec<Event> {
    events
        .into_iter()
        .filter(|event| !matches!(event, Event::ProjectPreviewGate { .. }))
        .collect()
}

fn gates(events: &[Event]) -> Vec<&'static str> {
    events
        .iter()
        .filter_map(|event| match event {
            Event::ProjectPreviewGate { reason, .. } => Some(*reason),
            _ => None,
        })
        .collect()
}

impl Shown for LiveSession {
    fn stream(&mut self, frame: &Value, now_ms: u64) -> Vec<Event> {
        without_gates(self.on_project_stream_embed(frame, now_ms))
    }
    fn spec(&mut self, frame: &Value, now_ms: u64) -> Vec<Event> {
        without_gates(self.on_project_preview_frame(frame, now_ms))
    }
}

fn frame(language: &str, path: &str, code: &str, status: &str) -> Value {
    let content = json!({"type": "code", "language": language, "filename": path,
        "code": code, "status": status});
    json!({"embed_id": "stream-embed", "type": "code", "content": content.to_string()})
}

fn shown(events: Vec<Event>) -> Option<(String, &'static str)> {
    match events.as_slice() {
        [
            Event::ProjectPreview {
                text: Some(text),
                status,
                ..
            },
        ] => Some((text.clone(), *status)),
        _ => None,
    }
}

const DIFF_HEAD: &str = "--- a/src/app.rs\n+++ b/src/app.rs\n";

#[test]
fn whole_file_partial_grows_with_each_frame() {
    let mut s = session();
    let a = shown(s.stream(
        &frame("rust", "./src//app.rs", "fn a() {}\n", "processing"),
        1,
    ));
    assert_eq!(a, Some(("fn a() {}\n".into(), "pending")));
    let b = shown(s.stream(
        &frame("rust", "src/app.rs", "fn a() {}\nfn b() {}\n", "processing"),
        2,
    ));
    assert_eq!(b, Some(("fn a() {}\nfn b() {}\n".into(), "pending")));
    // An unchanged frame shows nothing again; a finished embed is left to the expiry.
    assert!(
        s.stream(
            &frame("rust", "src/app.rs", "fn a() {}\nfn b() {}\n", "processing"),
            3
        )
        .is_empty()
    );
    assert!(
        s.stream(&frame("rust", "src/app.rs", "x\n", "finished"), 4)
            .is_empty()
    );
    let expired = s.expire_project_previews(2 + 12_000, &[]);
    assert!(matches!(
        expired.as_slice(),
        [Event::ProjectPreview {
            status: "unconfirmed",
            ..
        }]
    ));
}

#[test]
fn diff_partial_applies_complete_hunks_only() {
    let mut s = session();
    let first = format!("{DIFF_HEAD}@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n");
    let got = shown(s.stream(&frame("diff", "src/app.rs", &first, "processing"), 1));
    assert_eq!(
        got,
        Some((
            "one\nTWO\nthree\nfour\nfive\nsix\nseven\neight\n".into(),
            "pending"
        ))
    );
    // The second hunk is still incomplete (and ends mid-line): the shown text is unchanged.
    let second = format!("{first}@@ -7,2 +7,2 @@\n seven\n-eig");
    assert!(
        s.stream(&frame("diff", "src/app.rs", &second, "processing"), 2)
            .is_empty()
    );
    let done = format!("{first}@@ -7,2 +7,2 @@\n seven\n-eight\n+EIGHT\n");
    let got = shown(s.stream(&frame("diff", "src/app.rs", &done, "processing"), 3));
    assert_eq!(
        got.map(|g| g.0),
        Some("one\nTWO\nthree\nfour\nfive\nsix\nseven\nEIGHT\n".into())
    );
}

#[test]
fn diff_that_does_not_apply_stops_the_preview() {
    let mut s = session();
    let bad = format!("{DIFF_HEAD}@@ -1,2 +1,2 @@\n one\n-nope\n+x\n");
    assert!(
        s.stream(&frame("diff", "src/app.rs", &bad, "processing"), 1)
            .is_empty()
    );
    let good = format!("{bad}@@ -7,2 +7,2 @@\n seven\n-eight\n+EIGHT\n");
    assert!(
        s.stream(&frame("diff", "src/app.rs", &good, "processing"), 2)
            .is_empty()
    );
}

#[test]
fn other_path_is_ignored() {
    let mut s = session();
    assert!(
        s.stream(&frame("rust", "src/other.rs", "x\n", "processing"), 1)
            .is_empty()
    );
}

#[test]
fn turn_end_or_refusal_withdraws_the_local_preview() {
    let mut s = session();
    s.stream(&frame("rust", "src/app.rs", "x\n", "processing"), 1);
    let events = s.withdraw_project_stream_previews();
    assert!(matches!(
        events.as_slice(),
        [Event::ProjectPreview {
            text: None,
            status: "cleared",
            ..
        }]
    ));
    assert!(s.withdraw_project_stream_previews().is_empty());
}

#[test]
fn server_preview_supersedes_the_local_one() {
    use super::stored_form::stored_with_text;
    use crate::crypto::server_fields;
    let mut s = session();
    s.stream(&frame("rust", "src/app.rs", "x\n", "processing"), 1);
    let content = stored_with_text(LiveItemKind::Code, &json!({}), "server text\n", 4).unwrap();
    let server = json!({"embed_id": ID, "operation_id": "op-1", "base_revision": 3,
        "proposed_revision": 4,
        "encrypted_content": server_fields::encrypt_text(&content, &KEY, &[]).unwrap()});
    assert_eq!(
        shown(s.project_preview_outcome(true, &server, 2).0),
        Some(("server text\n".into(), "saving"))
    );
    // Later streamed frames of that edit no longer show.
    assert!(
        s.stream(&frame("rust", "src/app.rs", "x\ny\n", "processing"), 3)
            .is_empty()
    );
}

#[test]
fn dirty_editor_blocks_the_preview() {
    let mut s = session();
    s.slots.get_mut(ID).unwrap().dirty_since = Some(1);
    assert!(
        s.stream(&frame("rust", "src/app.rs", "x\n", "processing"), 2)
            .is_empty()
    );
}

#[test]
fn turn_frames_that_withdraw_are_recognised() {
    use super::project_preview_stream::{is_stream_frame, stream_frame_withdraws};
    let none = json!({});
    assert!(is_stream_frame("send_embed_data"));
    assert!(is_stream_frame("project_stream_preview"));
    assert!(!is_stream_frame("chat_message"));
    assert!(stream_frame_withdraws("ai_task_cancel_requested", &none));
    assert!(stream_frame_withdraws("error", &none));
    assert!(!stream_frame_withdraws("send_embed_data", &none));
    let note = json!({"full_content_so_far": "_src/a.rs: not applied: check the current Project file and retry the diff._\n\n"});
    assert!(stream_frame_withdraws("ai_message_update", &note));
    let waiting = json!({"content": "_a.rs: waiting for the Project machine._"});
    assert!(stream_frame_withdraws("ai_message_ready", &waiting));
    assert!(!stream_frame_withdraws(
        "ai_message_update",
        &json!({"full_content_so_far": "done"})
    ));
}

fn spec_frame(path: &str, code: &str, status: &str) -> Value {
    json!({"chat_id": "c", "message_id": "m1", "preview_id": "spec-m1", "project_path": path,
        "language": "diff", "code": code, "status": status})
}

fn spec_diff(lines: &str) -> String {
    format!("{DIFF_HEAD}@@ -1,2 +1,3 @@\n one\n+added\n two\n{lines}")
}

#[test]
fn speculative_frames_build_a_preview_for_the_open_path() {
    let mut s = session();
    let first = spec_diff("");
    let (text, status) =
        shown(s.spec(&spec_frame("./src/app.rs", &first, "processing"), 1)).expect("preview");
    assert_eq!(status, "pending");
    assert!(text.starts_with("one\nadded\ntwo\n"));
    assert!(
        s.spec(&spec_frame("src/other.rs", &first, "processing"), 2)
            .is_empty()
    );
}

#[test]
fn withdrawn_clears_only_its_own_preview() {
    let mut s = session();
    s.spec(&spec_frame("src/app.rs", &spec_diff(""), "processing"), 1);
    let mut other = spec_frame("src/app.rs", "", "withdrawn");
    other["preview_id"] = json!("spec-other");
    assert!(s.spec(&other, 2).is_empty());
    let events = s.spec(&spec_frame("src/app.rs", "", "withdrawn"), 3);
    assert!(matches!(
        events.as_slice(),
        [Event::ProjectPreview {
            text: None,
            status: "cleared",
            ..
        }]
    ));
    // The run is dead: a late processing frame of the same preview shows nothing.
    assert!(
        s.spec(&spec_frame("src/app.rs", &spec_diff(""), "processing"), 4)
            .is_empty()
    );
}

#[test]
fn adopted_embed_stream_takes_over_with_growing_seq() {
    let mut s = session();
    s.spec(&spec_frame("src/app.rs", &spec_diff(""), "processing"), 1);
    let before = s.slots[ID].project_preview.as_ref().unwrap().seq;
    let diff = spec_diff("");
    let events = s.stream(&frame("diff", "src/app.rs", &diff, "processing"), 2);
    // Same text as the speculative preview: nothing new is shown, nothing is cleared.
    assert!(events.is_empty() || shown(events).is_some());
    let more = format!("{diff}+tail\n");
    let more = more.replacen("@@ -1,2 +1,3 @@", "@@ -1,2 +1,4 @@", 1);
    assert!(shown(s.stream(&frame("diff", "src/app.rs", &more, "processing"), 3)).is_some());
    let pending = s.slots[ID].project_preview.as_ref().unwrap();
    assert_eq!(pending.operation_id, "local-stream-embed");
    assert!(pending.seq > before);
}

#[test]
fn each_change_of_outcome_names_its_gate_once() {
    let mut s = session();
    s.slots.get_mut(ID).unwrap().dirty_since = Some(1);
    let first =
        s.on_project_preview_frame(&spec_frame("src/app.rs", &spec_diff(""), "processing"), 1);
    assert_eq!(gates(&first), ["dirty"]);
    // The same held-back outcome is not repeated.
    let again = s.on_project_preview_frame(
        &spec_frame("src/app.rs", &spec_diff(" three\n"), "processing"),
        2,
    );
    assert!(gates(&again).is_empty());
    s.slots.get_mut(ID).unwrap().dirty_since = None;
    let shown_now =
        s.on_project_preview_frame(&spec_frame("src/app.rs", &spec_diff(""), "processing"), 3);
    assert_eq!(gates(&shown_now), ["accepted"]);
    assert!(shown(without_gates(shown_now)).is_some());
}

#[test]
fn an_incomplete_hunk_or_an_unopened_path_is_named() {
    let mut s = session();
    let partial = format!("{DIFF_HEAD}@@ -1,2 +1,3 @@\n one\n");
    let events = s.on_project_preview_frame(&spec_frame("src/app.rs", &partial, "processing"), 1);
    assert_eq!(gates(&events), ["patch_incomplete"]);
    let elsewhere =
        s.on_project_preview_frame(&spec_frame("src/other.rs", &partial, "processing"), 2);
    assert_eq!(gates(&elsewhere), ["no_open_path"]);
    // A session with no open Project file reports nothing.
    let mut empty = LiveSession::default();
    assert!(
        empty
            .on_project_preview_frame(&spec_frame("src/app.rs", &partial, "processing"), 3)
            .is_empty()
    );
}
