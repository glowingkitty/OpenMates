//! Read-with-plan for the sandbox host daemon: `/v1/file-ids` may carry a
//! `read_path`, and when the plan needs no hydration the daemon reads that text
//! file in the same request. The warm Project edit path (TASK-4218) then makes
//! one round trip instead of two. The read is the same `read_text` operation as
//! `/v1/op`, with the same model-facing result and refusal shape.
use super::super::ProjectTree;
use serde_json::{Value, json};

/// Adds `"read": {"result", "revisions"}` to a `/v1/file-ids` answer when the
/// request named a `read_path` and nothing has to be synced in first. A plan
/// that still needs heads, or a request without `read_path`, is left unchanged,
/// so older callers see the old response. A read that produced revisions (it
/// never should) is withheld rather than returned without being owned.
pub(super) fn attach_planned_read(tree: &mut ProjectTree, args: &Value, answer: &mut Value) {
    let Some(path) = args["read_path"].as_str() else {
        return;
    };
    let needs_sync = answer["embed_ids"].as_array().is_none_or(|ids| !ids.is_empty());
    if needs_sync || answer["scoped"] != true {
        return;
    }
    let read = match tree.run_op("read_text", &json!({"path": path})) {
        Ok(outcome) if outcome.revisions.is_empty() => json!({"result": outcome.result, "revisions": []}),
        Ok(_) => return,
        Err(e) => json!({
            "result": {"status": e.status(), "code": e.code(), "reason": e.code()},
            "revisions": [],
        }),
    };
    if let Some(object) = answer.as_object_mut() {
        object.insert("read".into(), read);
    }
}
