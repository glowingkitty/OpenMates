//! Team key lifecycle (member removal, key rotation): Rust matches the pinned
//! embed-version-transaction extension on responses and resulting rows, refusals included.

use serde_json::{Value, json};

use crate::support::{Parity, assert_same};

const TEAM: &str = "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1";
const ADMIN: &str = "b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2";
const MEMBER: &str = "c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3";
const STRANGER: &str = "d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4";
const PROJECT: &str = "e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5";
const TOKEN: &str = "OPENMATES_DATA_EMBED_VERSION_TOKEN";

async fn reset(parity: &Parity, pending: bool) {
    parity
        .exec(&format!(
            "DELETE FROM project_key_wrappers WHERE hashed_team_id = '{TEAM}';
             DELETE FROM team_key_wrappers WHERE hashed_team_id = '{TEAM}';
             DELETE FROM team_memberships WHERE hashed_team_id = '{TEAM}';
             DELETE FROM teams WHERE hashed_team_id = '{TEAM}';
             INSERT INTO teams (id, hashed_team_id, status, team_key_epoch, rotation_pending, encrypted_name, updated_at)
               VALUES ('7a1c0000-0000-4000-8000-0000000e0001', '{TEAM}', 'active', 1, {pending}, 'OMTK1.name-before', 1);
             INSERT INTO team_memberships (id, hashed_team_id, hashed_user_id, role, status) VALUES
               ('7a1c0000-0000-4000-8000-0000000e0011', '{TEAM}', '{ADMIN}', 'owner', 'active'),
               ('7a1c0000-0000-4000-8000-0000000e0012', '{TEAM}', '{MEMBER}', 'member', 'active');
             INSERT INTO team_key_wrappers (id, hashed_team_id, hashed_user_id, team_key_epoch, encrypted_team_key, status, created_at) VALUES
               ('7a1c0000-0000-4000-8000-0000000e0021', '{TEAM}', '{MEMBER}', 1, 'OMTK1.old', 'active', 1);
             INSERT INTO project_key_wrappers (id, hashed_project_id, hashed_user_id, key_type, hashed_team_id, team_key_epoch, encrypted_project_key)
               VALUES ('7a1c0000-0000-4000-8000-0000000e0031', '{PROJECT}', NULL, 'team', '{TEAM}', 1, 'old-project-key');"
        ))
        .await;
}

async fn state(parity: &Parity) -> Value {
    json!({
        "teams": parity.rows(&format!("SELECT team_key_epoch, rotation_pending, encrypted_name, encrypted_previous_team_keys FROM teams WHERE hashed_team_id = '{TEAM}'")).await,
        "members": parity.rows(&format!("SELECT hashed_user_id, status, removed_at FROM team_memberships WHERE hashed_team_id = '{TEAM}' ORDER BY hashed_user_id")).await,
        "wrappers": parity.rows(&format!("SELECT hashed_user_id, team_key_epoch, encrypted_team_key, encrypted_team_key_v2, status FROM team_key_wrappers WHERE hashed_team_id = '{TEAM}' ORDER BY hashed_user_id")).await,
        "projects": parity.rows(&format!("SELECT team_key_epoch, encrypted_project_key FROM project_key_wrappers WHERE hashed_team_id = '{TEAM}'")).await,
    })
}

/// Run the same request against the extension and Rust from the same fixture and compare.
async fn verify(
    parity: &Parity,
    name: &str,
    legacy_path: &str,
    rust_path: &str,
    pending: bool,
    body: Value,
    status: u16,
) {
    reset(parity, pending).await;
    let legacy = parity.directus(legacy_path, &body).await;
    let legacy_state = state(parity).await;
    reset(parity, pending).await;
    let rust = parity.rust(rust_path, TOKEN, &body).await;
    assert_same(name, &legacy, &rust, status);
    assert_eq!(legacy_state, state(parity).await, "{name}: rows differ");
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn member_removal_matches_the_extension_including_refusals() {
    let parity = Parity::connect().await;
    let (legacy, rust) = (
        "/embed-version-transaction/team-member-removal",
        "/internal/v1/embed-version/team-member-removal",
    );
    let removal = |actor: &str, target: &str| json!({"team_hash": TEAM, "actor_user_hash": actor, "target_user_hash": target, "removed_at": 1700000000});
    verify(
        &parity,
        "removal",
        legacy,
        rust,
        false,
        removal(ADMIN, MEMBER),
        200,
    )
    .await;
    verify(
        &parity,
        "owner target",
        legacy,
        rust,
        false,
        removal(ADMIN, ADMIN),
        404,
    )
    .await;
    verify(
        &parity,
        "unknown target",
        legacy,
        rust,
        false,
        removal(ADMIN, STRANGER),
        404,
    )
    .await;
    verify(
        &parity,
        "non admin actor",
        legacy,
        rust,
        false,
        removal(MEMBER, ADMIN),
        403,
    )
    .await;
    verify(
        &parity,
        "stranger actor",
        legacy,
        rust,
        false,
        removal(STRANGER, MEMBER),
        403,
    )
    .await;
    verify(&parity, "bad hash", legacy, rust, false, json!({"team_hash": "x", "actor_user_hash": ADMIN, "target_user_hash": MEMBER, "removed_at": 1}), 400).await;
    verify(&parity, "bad time", legacy, rust, false, json!({"team_hash": TEAM, "actor_user_hash": ADMIN, "target_user_hash": MEMBER, "removed_at": -1}), 400).await;
    reset(&parity, false).await;
    parity.exec(&format!("DELETE FROM project_key_wrappers WHERE hashed_team_id = '{TEAM}'; DELETE FROM team_key_wrappers WHERE hashed_team_id = '{TEAM}'; DELETE FROM team_memberships WHERE hashed_team_id = '{TEAM}'; DELETE FROM teams WHERE hashed_team_id = '{TEAM}';")).await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn key_rotation_matches_the_extension_including_refusals() {
    let parity = Parity::connect().await;
    let (legacy, rust) = (
        "/embed-version-transaction/team-key-rotation",
        "/internal/v1/embed-version/team-key-rotation",
    );
    let v2 = "OMTK2.AAAAAAAAAAAAAAAAAAAA";
    let upload = |epoch: i64, actor: &str, members: Vec<&str>, profile: Value| {
        json!({
            "team_hash": TEAM, "actor_user_hash": actor, "team_key_epoch": epoch,
            "encrypted_previous_team_keys": "previous-keys",
            "wrappers": members.iter().map(|m| json!({"hashed_user_id": m, "encrypted_team_key_v2": v2})).collect::<Vec<_>>(),
            "project_key_wrappers": [{"hashed_project_id": PROJECT, "encrypted_project_key": "new-project-key"}],
            "profile": profile,
        })
    };
    let profile =
        json!({"encrypted_name": {"before": "OMTK1.name-before", "after": "OMTK2.name-after"}});
    verify(
        &parity,
        "rotation",
        legacy,
        rust,
        true,
        upload(2, ADMIN, vec![ADMIN, MEMBER], profile.clone()),
        200,
    )
    .await;
    verify(
        &parity,
        "not pending",
        legacy,
        rust,
        false,
        upload(2, ADMIN, vec![ADMIN, MEMBER], profile.clone()),
        409,
    )
    .await;
    verify(
        &parity,
        "wrong epoch",
        legacy,
        rust,
        true,
        upload(3, ADMIN, vec![ADMIN, MEMBER], profile.clone()),
        409,
    )
    .await;
    verify(
        &parity,
        "non admin",
        legacy,
        rust,
        true,
        upload(2, MEMBER, vec![ADMIN, MEMBER], profile.clone()),
        403,
    )
    .await;
    verify(
        &parity,
        "missing member",
        legacy,
        rust,
        true,
        upload(2, ADMIN, vec![ADMIN], profile.clone()),
        409,
    )
    .await;
    verify(
        &parity,
        "extra member",
        legacy,
        rust,
        true,
        upload(2, ADMIN, vec![ADMIN, MEMBER, STRANGER], profile.clone()),
        409,
    )
    .await;
    verify(
        &parity,
        "profile changed",
        legacy,
        rust,
        true,
        upload(
            2,
            ADMIN,
            vec![ADMIN, MEMBER],
            json!({"encrypted_name": {"before": "stale", "after": "x"}}),
        ),
        409,
    )
    .await;
    verify(
        &parity,
        "profile missing",
        legacy,
        rust,
        true,
        upload(2, ADMIN, vec![ADMIN, MEMBER], json!({})),
        409,
    )
    .await;
    verify(
        &parity,
        "profile not object",
        legacy,
        rust,
        true,
        upload(2, ADMIN, vec![ADMIN, MEMBER], json!("x")),
        400,
    )
    .await;
    verify(
        &parity,
        "empty after",
        legacy,
        rust,
        true,
        upload(
            2,
            ADMIN,
            vec![ADMIN, MEMBER],
            json!({"encrypted_name": {"before": "OMTK1.name-before", "after": ""}}),
        ),
        400,
    )
    .await;
    verify(
        &parity,
        "bad epoch",
        legacy,
        rust,
        true,
        upload(1, ADMIN, vec![ADMIN, MEMBER], profile.clone()),
        400,
    )
    .await;
    let mut bad = upload(2, ADMIN, vec![ADMIN, MEMBER], profile.clone());
    bad["wrappers"][0]["encrypted_team_key_v2"] = json!("not-omtk2");
    verify(&parity, "bad wrapper", legacy, rust, true, bad, 400).await;
    let mut duplicate = upload(2, ADMIN, vec![ADMIN, MEMBER], profile.clone());
    duplicate["project_key_wrappers"] = json!([{"hashed_project_id": PROJECT, "encrypted_project_key": "a"}, {"hashed_project_id": PROJECT, "encrypted_project_key": "b"}]);
    verify(
        &parity,
        "duplicate project",
        legacy,
        rust,
        true,
        duplicate,
        400,
    )
    .await;
    parity.exec(&format!("DELETE FROM project_key_wrappers WHERE hashed_team_id = '{TEAM}'; DELETE FROM team_key_wrappers WHERE hashed_team_id = '{TEAM}'; DELETE FROM team_memberships WHERE hashed_team_id = '{TEAM}'; DELETE FROM teams WHERE hashed_team_id = '{TEAM}';")).await;
}
