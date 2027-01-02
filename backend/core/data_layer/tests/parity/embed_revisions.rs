//! Parity of the embed revision routes (commit, chat diagram revision, snapshots, legacy key
//! and diff writes) with the former extension: validation and ownership refusals answered
//! identically by Directus and the Rust data layer on the same empty fixture.

//! Embed revision routes: Rust matches the pinned embed-version-transaction extension on
//! responses and resulting rows, refusals and successful commits alike. Ciphertext values
//! are synthetic placeholders and must come back byte for byte.

use serde_json::{Value, json};
use sha2::{Digest, Sha256};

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

fn hash(value: &str) -> String {
    Sha256::digest(value.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

const PROJECT: &str = "parity-er-project";
const CHAT: &str = "7a1c0000-0000-4000-8000-0000000f0001";
const CREATED: &str = "7a1c0000-0000-5000-8000-0000000f0101";
const EDITED: &str = "7a1c0000-0000-5000-8000-0000000f0102";
const ITEM_CREATED: &str = "7a1c0000-0000-5000-8000-0000000f0201";
const ITEM_EDITED: &str = "7a1c0000-0000-5000-8000-0000000f0202";
const DIAGRAM: &str = "parity-er-diagram";
const PLAIN: &str = "parity-er-plain";
const EMBEDS: [&str; 4] = [CREATED, EDITED, DIAGRAM, PLAIN];

/// Removes every fixture row.
async fn clear(parity: &Parity) {
    let ids = EMBEDS.map(|id| format!("'{id}'")).join(",");
    let hashes = EMBEDS.map(|id| format!("'{}'", hash(id))).join(",");
    parity
        .exec(&format!(
            "DELETE FROM embed_keys WHERE hashed_embed_id IN ({hashes});
             DELETE FROM embed_diffs WHERE embed_id IN ({ids});
             DELETE FROM embed_version_commits WHERE embed_id IN ({ids});
             DELETE FROM chat_diagram_revision_commits WHERE embed_id IN ({ids});
             DELETE FROM project_items WHERE hashed_project_id = '{}';
             DELETE FROM embeds WHERE embed_id IN ({ids});
             DELETE FROM projects WHERE project_id = '{PROJECT}';
             DELETE FROM chats WHERE id = '{CHAT}';",
            hash(PROJECT)
        ))
        .await;
}

/// Clears the fixture, then inserts the chat, Project and `extra` rows.
async fn reset(parity: &Parity, extra: &str) {
    clear(parity).await;
    parity
        .exec(&format!(
            "INSERT INTO chats (id, hashed_user_id, messages_v) VALUES ('{CHAT}', '{ACTOR}', 1);
             INSERT INTO projects (id, project_id, hashed_user_id, created_by_user_hash, item_count)
               VALUES (gen_random_uuid(), '{PROJECT}', '{ACTOR}', '{ACTOR}', 1);
             {extra}"
        ))
        .await;
}

async fn state(parity: &Parity) -> Value {
    let ids = EMBEDS.map(|id| format!("'{id}'")).join(",");
    let hashes = EMBEDS.map(|id| format!("'{}'", hash(id))).join(",");
    json!({
        "embeds": parity.rows(&format!("SELECT embed_id, hashed_embed_id, hashed_chat_id, encrypted_type, status, hashed_user_id, is_private, is_shared, encrypted_content, encrypted_text_preview, encrypted_diff, version_number, encryption_mode, content_hash, created_at, updated_at FROM embeds WHERE embed_id IN ({ids}) ORDER BY embed_id")).await,
        "diffs": parity.rows(&format!("SELECT embed_id, version_number, hashed_user_id, encrypted_snapshot, encrypted_patch, created_at, has_snapshot, has_patch, snapshot_operation_id, snapshot_digest, archive_state FROM embed_diffs WHERE embed_id IN ({ids}) ORDER BY embed_id, version_number")).await,
        "keys": parity.rows(&format!("SELECT hashed_embed_id, key_type, hashed_chat_id, hashed_project_id, encrypted_embed_key, hashed_user_id, created_at FROM embed_keys WHERE hashed_embed_id IN ({hashes}) ORDER BY hashed_embed_id, key_type")).await,
        "items": parity.rows(&format!("SELECT project_item_id, hashed_user_id, attached_by_user_hash, item_type, target_id_hash, target_id_encrypted, encrypted_display_name, encrypted_metadata, created_at, updated_at, position FROM project_items WHERE hashed_project_id = '{}' ORDER BY project_item_id", hash(PROJECT))).await,
        "projects": parity.rows(&format!("SELECT item_count FROM projects WHERE project_id = '{PROJECT}'")).await,
        "commits": parity.rows(&format!("SELECT operation_id, commit_identity, embed_id, hashed_project_id, hashed_team_id, actor_user_hash, hashed_chat_id, proposal_digest, payload_digest, expected_revision, committed_revision FROM embed_version_commits WHERE embed_id IN ({ids}) ORDER BY operation_id")).await,
        "diagram_commits": parity.rows(&format!("SELECT operation_id, commit_identity, embed_id, hashed_chat_id, hashed_team_id, actor_user_hash, payload_digest, expected_revision, committed_revision, content_hash FROM chat_diagram_revision_commits WHERE embed_id IN ({ids}) ORDER BY operation_id")).await,
    })
}

/// Sends `steps` in order to both implementations from the same fixture; every reply and the
/// final rows must match.
async fn verify(
    parity: &Parity,
    name: &str,
    extra: &str,
    legacy: &str,
    rust: &str,
    steps: &[(Value, u16)],
) {
    reset(parity, extra).await;
    let mut expected = Vec::new();
    for (body, _) in steps {
        expected.push(
            parity
                .directus(&format!("/embed-version-transaction{legacy}"), body)
                .await,
        );
    }
    let legacy_state = state(parity).await;
    reset(parity, extra).await;
    for (index, (body, status)) in steps.iter().enumerate() {
        let actual = parity
            .rust(&format!("/internal/v1/embed-version/{rust}"), TOKEN, body)
            .await;
        assert_same(
            &format!("{name} step {index}"),
            &expected[index],
            &actual,
            *status,
        );
    }
    assert_eq!(legacy_state, state(parity).await, "{name}: rows differ");
    clear(parity).await;
}

fn head_row(embed: &str, version: u32, snapshot: Option<&str>, patch: Option<&str>) -> String {
    let text = |value: Option<&str>| value.map_or("NULL".to_owned(), |text| format!("'{text}'"));
    format!(
        "INSERT INTO embed_diffs (id, embed_id, version_number, hashed_user_id, encrypted_snapshot, encrypted_patch, created_at, has_snapshot, has_patch)
           VALUES (gen_random_uuid(), '{embed}', {version}, '{ACTOR}', {}, {}, 170000000{version}, {}, {});",
        text(snapshot),
        text(patch),
        snapshot.is_some(),
        patch.is_some()
    )
}

/// The row id is derived from the embed id: replies echo it, so both runs must store the same one.
fn embed_head(embed: &str, app: &str, skill: &str, version: u32, hash_value: &str) -> String {
    format!(
        "INSERT INTO embeds (id, embed_id, hashed_embed_id, hashed_chat_id, encrypted_type, status, hashed_user_id, app_id, skill_id,
                            is_private, is_shared, encrypted_content, version_number, encryption_mode, content_hash, created_at, updated_at)
           VALUES (md5('parity-embed:{embed}')::uuid, '{embed}', '{}', '{}', 'OMT.type', 'finished', '{ACTOR}', '{app}', '{skill}',
                   true, false, 'OMDC.head-before', {version}, 'client', '{hash_value}', 1700000000, 1700000000);",
        hash(embed),
        hash(CHAT)
    )
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn embed_commit_creates_and_advances_like_the_extension() {
    let parity = Parity::connect().await;
    let create = json!({
        "operation_id": "parity-er-create", "embed_id": CREATED, "project_id": PROJECT, "chat_id": CHAT,
        "proposal_digest": "5".repeat(64), "expected_revision": 0, "actor_user_hash": ACTOR,
        "head": {"encrypted_content": "OMDC.created-ciphertext", "encrypted_text_preview": "OMDC.preview", "status": "finished", "updated_at": 1700000000},
        "history_rows": [{"version_number": 1, "encrypted_snapshot": "OMDC.created-ciphertext", "encrypted_patch": null, "created_at": 1700000000}],
        "create": {
            "project_item_id": ITEM_CREATED, "encrypted_type": "OMT.file", "target_id_encrypted": "OMT.target",
            "encrypted_display_name": "OMT.name", "encrypted_metadata": "OMT.meta",
            "key_wrappers": [
                {"key_type": "project", "encrypted_embed_key": "OMK.project", "created_at": 1700000000},
                {"key_type": "chat", "encrypted_embed_key": "OMK.chat", "created_at": 1700000000}
            ],
        },
    });
    // Replay returns the stored receipt; a changed payload under the same operation is refused.
    let mut changed = create.clone();
    changed["head"]["encrypted_content"] = json!("OMDC.other-ciphertext");
    verify(
        &parity,
        "commit create and replay",
        "",
        "/",
        "commit",
        &[(create.clone(), 200), (create, 200), (changed, 409)],
    )
    .await;

    let edit = json!({
        "operation_id": "parity-er-edit", "embed_id": EDITED, "project_id": PROJECT, "chat_id": CHAT,
        "proposal_digest": "6".repeat(64), "expected_revision": 1, "actor_user_hash": ACTOR,
        "head": {"encrypted_content": "OMDC.edited-ciphertext", "encrypted_diff": "OMDC.diff", "status": "finished", "updated_at": 1700000100},
        "history_rows": [{"version_number": 2, "encrypted_snapshot": null, "encrypted_patch": "OMDC.patch-2", "created_at": 1700000100}],
    });
    let mut stale = edit.clone();
    stale["operation_id"] = json!("parity-er-edit-stale");
    let fixture = format!(
        "{} {}
         INSERT INTO project_items (id, project_item_id, hashed_project_id, hashed_user_id, attached_by_user_hash, item_type, target_id_hash, target_id_encrypted, encrypted_display_name, encrypted_metadata, created_at, updated_at, position)
           VALUES (gen_random_uuid(), '{ITEM_EDITED}', '{}', '{ACTOR}', '{ACTOR}', 'embed', '{}', 'OMT.target', 'OMT.name', 'OMT.meta', 1700000000, 1700000000, 0);",
        embed_head(EDITED, "docs", "file", 1, &"7".repeat(64)),
        head_row(EDITED, 1, Some("OMDC.head-before"), None),
        hash(PROJECT),
        hash(EDITED)
    );
    // Second step replays, third is a stale writer that gets the current revision back.
    verify(
        &parity,
        "commit advance, replay and stale writer",
        &fixture,
        "/",
        "commit",
        &[(edit.clone(), 200), (edit, 200), (stale, 200)],
    )
    .await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn chat_diagram_revision_commits_like_the_extension() {
    let parity = Parity::connect().await;
    let fixture = format!(
        "{} {}",
        embed_head(DIAGRAM, "diagrams", "html", 1, &"1".repeat(64)),
        head_row(DIAGRAM, 1, Some("OMDC.snap"), None)
    );
    // The fixture's version 1 row is created_at 1700000001; the request restates it unchanged.
    let request = |operation: &str, expected_hash: String| {
        json!({
            "operation_id": operation, "embed_id": DIAGRAM, "chat_id": CHAT, "expected_revision": 1,
            "expected_content_hash": expected_hash, "actor_user_hash": ACTOR,
            "head": {"encrypted_content": "OMDC.diagram-next", "encrypted_text_preview": "OMDC.preview", "content_hash": "2".repeat(64), "status": "finished", "updated_at": 1700000200},
            "history_rows": [
                {"version_number": 1, "encrypted_snapshot": "OMDC.snap", "encrypted_patch": null, "created_at": 1700000001},
                {"version_number": 2, "encrypted_snapshot": null, "encrypted_patch": "OMDC.diagram-patch", "created_at": 1700000200}
            ],
        })
    };
    let advance = request("parity-er-diagram-1", "1".repeat(64));
    let stale = request("parity-er-diagram-2", "9".repeat(64));
    verify(
        &parity,
        "diagram commit, replay and stale hash",
        &fixture,
        "/chat-diagram-revision",
        "chat-diagram-revision",
        &[(advance.clone(), 200), (advance, 200), (stale, 200)],
    )
    .await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn snapshot_publication_matches_the_extension() {
    let parity = Parity::connect().await;
    let fixture = format!(
        "{} {} {} {}",
        embed_head(PLAIN, "docs", "file", 3, &"3".repeat(64)),
        head_row(PLAIN, 1, Some("OMDC.base"), None),
        head_row(PLAIN, 2, None, Some("OMDC.patch-2")),
        head_row(PLAIN, 3, None, Some("OMDC.patch-3"))
    );
    let request = |operation: &str, snapshot: &str| {
        json!({
            "embed_id": PLAIN, "version_number": 2, "expected_revision": 3, "encrypted_snapshot": snapshot,
            "operation_id": operation, "actor_user_hash": ACTOR,
        })
    };
    let first = request("parity-er-snapshot", "OMDC.snapshot-2");
    verify(
        &parity,
        "snapshot publish, replay and mismatch",
        &fixture,
        "/snapshots",
        "snapshots",
        &[
            (first.clone(), 200),
            (first, 200),
            (
                request("parity-er-snapshot-other", "OMDC.snapshot-other"),
                409,
            ),
        ],
    )
    .await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn legacy_embed_writes_match_the_extension() {
    let parity = Parity::connect().await;
    let fixture = format!(
        "{} {}",
        embed_head(PLAIN, "docs", "file", 1, &"4".repeat(64)),
        head_row(PLAIN, 1, Some("OMDC.base"), None)
    );
    let wrapper = |key_type: &str, chat: Option<&str>, key: &str| {
        json!({
        "embed_id": PLAIN, "actor_user_hash": ACTOR, "wrapper": {
            "hashed_embed_id": hash(PLAIN), "key_type": key_type, "hashed_chat_id": chat,
            "hashed_user_id": ACTOR, "encrypted_embed_key": key, "created_at": 1700000300}})
    };
    // Create, unchanged replay, then rotation of the stored wrapper.
    verify(
        &parity,
        "master wrapper create, replay and update",
        &fixture,
        "/legacy-embed-key-write",
        "legacy-embed-key-write",
        &[
            (wrapper("master", None, "OMK.master-1"), 200),
            (wrapper("master", None, "OMK.master-1"), 200),
            (wrapper("master", None, "OMK.master-2"), 200),
        ],
    )
    .await;
    let chat_hash = hash(CHAT);
    verify(
        &parity,
        "chat wrapper create",
        &fixture,
        "/legacy-embed-key-write",
        "legacy-embed-key-write",
        &[(wrapper("chat", Some(&chat_hash), "OMK.chat-1"), 200)],
    )
    .await;
    let diff = |version: u32, patch: &str| {
        json!({
        "embed_id": PLAIN, "actor_user_hash": ACTOR,
        "row": {"version_number": version, "encrypted_snapshot": null, "encrypted_patch": patch, "created_at": 1700000400}})
    };
    verify(
        &parity,
        "history row write, replay and immutable mismatch",
        &fixture,
        "/legacy-embed-diff-write",
        "legacy-embed-diff-write",
        &[
            (diff(2, "OMDC.patch-2"), 200),
            (diff(2, "OMDC.patch-2"), 200),
            (diff(2, "OMDC.patch-changed"), 409),
        ],
    )
    .await;
}
