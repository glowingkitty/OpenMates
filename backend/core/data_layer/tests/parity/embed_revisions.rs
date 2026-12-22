//! Parity of the embed revision routes (commit, chat diagram revision, snapshots, legacy key
//! and diff writes) with the former extension: validation and ownership refusals answered
//! identically by Directus and the Rust data layer on the same empty fixture.

use serde_json::{Value, json};

use crate::support::{Parity, assert_same};

const ACTOR: &str = "a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7";
const TOKEN: &str = "OPENMATES_DATA_EMBED_VERSION_TOKEN";
const EMBED: &str = "parity-embed-revisions-missing";

async fn same(parity: &Parity, name: &str, legacy: &str, rust: &str, body: Value, status: u16) {
    let expected = parity
        .directus(&format!("/embed-version-transaction{legacy}"), &body)
        .await;
    let actual = parity
        .rust(&format!("/internal/v1/embed-version/{rust}"), TOKEN, &body)
        .await;
    assert_same(name, &expected, &actual, status);
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn embed_revision_routes_refuse_like_the_extension() {
    let parity = Parity::connect().await;
    let row = json!({"version_number": 1, "encrypted_snapshot": "OMRV.snap", "encrypted_patch": null, "created_at": 1700000000});
    let commit = json!({
        "operation_id": "parity-op-1", "embed_id": EMBED, "project_id": "parity-missing-project",
        "chat_id": "parity-missing-chat", "proposal_digest": "0".repeat(64), "expected_revision": 0,
        "head": {"encrypted_content": "ciphertext"}, "history_rows": [row], "actor_user_hash": ACTOR,
    });
    same(
        &parity,
        "commit unknown project",
        "/",
        "commit",
        commit.clone(),
        403,
    )
    .await;
    let mut extra = commit.clone();
    extra["unexpected"] = json!(true);
    same(&parity, "commit unknown field", "/", "commit", extra, 400).await;
    let mut bad_origin = commit;
    bad_origin["origin"] = json!("elsewhere");
    same(&parity, "commit origin", "/", "commit", bad_origin, 400).await;

    let diagram = json!({
        "operation_id": "parity-op-2", "embed_id": EMBED, "chat_id": "7a1c0000-0000-4000-8000-00000000dead",
        "expected_revision": 1, "expected_content_hash": "1".repeat(64), "actor_user_hash": ACTOR,
        "head": {"encrypted_content": "ciphertext", "content_hash": "2".repeat(64), "status": "finished", "updated_at": 1700000000},
        "history_rows": [
            {"version_number": 1, "encrypted_snapshot": "snap", "encrypted_patch": null, "created_at": 1700000000},
            {"version_number": 2, "encrypted_snapshot": null, "encrypted_patch": "patch", "created_at": 1700000001}
        ],
    });
    same(
        &parity,
        "diagram unknown chat",
        "/chat-diagram-revision",
        "chat-diagram-revision",
        diagram,
        403,
    )
    .await;

    let snapshot = json!({
        "embed_id": EMBED, "version_number": 2, "expected_revision": 2, "encrypted_snapshot": "snap",
        "operation_id": "parity-op-3", "actor_user_hash": ACTOR,
    });
    same(
        &parity,
        "snapshot unknown embed",
        "/snapshots",
        "snapshots",
        snapshot.clone(),
        404,
    )
    .await;
    let mut early = snapshot;
    early["version_number"] = json!(1);
    same(
        &parity,
        "snapshot version",
        "/snapshots",
        "snapshots",
        early,
        400,
    )
    .await;

    let diff = json!({"embed_id": EMBED, "actor_user_hash": ACTOR, "row": {"version_number": 2, "encrypted_snapshot": null, "encrypted_patch": "patch"}});
    same(
        &parity,
        "diff unknown embed",
        "/legacy-embed-diff-write",
        "legacy-embed-diff-write",
        diff,
        403,
    )
    .await;
    let wrapper = json!({"embed_id": EMBED, "actor_user_hash": ACTOR, "wrapper": {
        "hashed_embed_id": "3".repeat(64), "key_type": "master", "hashed_chat_id": null,
        "hashed_user_id": ACTOR, "encrypted_embed_key": "key", "created_at": 1700000000}});
    same(
        &parity,
        "key scope",
        "/legacy-embed-key-write",
        "legacy-embed-key-write",
        wrapper,
        400,
    )
    .await;
}
