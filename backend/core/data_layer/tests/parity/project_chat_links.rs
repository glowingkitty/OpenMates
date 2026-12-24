//! Project chat links on the real schema: owner and Team separation, chats only, paging, the
//! role's exact read rights and the time for 200 Projects. New operation, so there is no
//! Directus twin to compare with; the expected pairs come from the fixture rows.

use std::collections::BTreeSet;
use std::time::Instant;

use serde_json::{Value, json};

use crate::support::Parity;

const TOKEN: &str = "OPENMATES_DATA_PROJECT_CHAT_LINKS_TOKEN";
const ROUTE: &str = "/internal/v1/project-chat-links";
const ROLE: &str = "om_data_project_chat_links_read";

/// Fixture hash: SHA-256 of a readable name, computed by Postgres like the row values.
fn sha(name: &str) -> String {
    format!("encode(sha256(convert_to('{name}', 'UTF8')), 'hex')")
}

async fn hash_of(parity: &Parity, name: &str) -> String {
    let row = &parity.rows(&format!("SELECT {} AS hash", sha(name))).await[0];
    row["hash"].as_str().expect("fixture hash").to_owned()
}

/// Inserts `projects` x `chats` links of one owner; ids start with `prefix`.
async fn insert_links(parity: &Parity, prefix: &str, column: &str, projects: u32, chats: u32) {
    let owner = sha(&format!("{prefix}-owner"));
    parity
        .exec(&format!(
            "INSERT INTO project_items (id, project_item_id, hashed_project_id, {column}, attached_by_user_hash, item_type, target_id_hash)
             SELECT gen_random_uuid(), '{prefix}-' || p || '-' || c,
                    encode(sha256(convert_to('{prefix}-project-' || p, 'UTF8')), 'hex'), {owner}, {owner}, 'chat',
                    encode(sha256(convert_to('{prefix}-chat-' || p || '-' || c, 'UTF8')), 'hex')
             FROM generate_series(1, {projects}) AS p, generate_series(1, {chats}) AS c"
        ))
        .await;
}

async fn cleanup(parity: &Parity, prefix: &str) {
    parity
        .exec(&format!(
            "DELETE FROM project_items WHERE project_item_id LIKE '{prefix}-%'"
        ))
        .await;
}

fn pairs(body: &Value) -> Vec<(String, String)> {
    body["links"]
        .as_array()
        .expect("links")
        .iter()
        .map(|link| {
            assert_eq!(
                link.as_object().expect("link object").len(),
                2,
                "a link carries two hashes only"
            );
            let field = |name: &str| link[name].as_str().expect("hash").to_owned();
            (field("hashed_project_id"), field("target_id_hash"))
        })
        .collect()
}

#[tokio::test]
#[ignore = "needs the parity workflow's data layer and fixture database"]
async fn returns_only_the_chats_of_exactly_one_owner() {
    let parity = Parity::connect().await;
    let prefix = "links-scope";
    insert_links(&parity, "links-scope-a", "hashed_user_id", 2, 2).await;
    insert_links(&parity, "links-scope-b", "hashed_user_id", 1, 1).await;
    insert_links(&parity, "links-scope-t", "hashed_team_id", 1, 3).await;
    // The same chat a second time in the same Project (another folder), and an item that is no chat.
    parity
        .exec(&format!(
            "INSERT INTO project_items (id, project_item_id, hashed_project_id, hashed_user_id, attached_by_user_hash, item_type, target_id_hash)
             SELECT gen_random_uuid(), 'links-scope-extra-' || kind, {project}, {owner}, {owner}, kind, {chat}
             FROM unnest(ARRAY['chat', 'embed', 'upload']) AS kind",
            project = sha("links-scope-a-project-1"),
            owner = sha("links-scope-a-owner"),
            chat = sha("links-scope-a-chat-1-1"),
        ))
        .await;
    for (kind, owner, projects, chats) in [
        ("personal", "links-scope-a", 2, 2),
        ("personal", "links-scope-b", 1, 1),
        ("team", "links-scope-t", 1, 3),
        // An owner hash in the wrong kind of scope finds nothing.
        ("team", "links-scope-a", 0, 0),
        ("personal", "links-scope-t", 0, 0),
    ] {
        let scope = format!(
            "{kind}:{}",
            hash_of(&parity, &format!("{owner}-owner")).await
        );
        let reply = parity.rust(ROUTE, TOKEN, &json!({ "scope": scope })).await;
        assert_eq!(reply.status, 200, "{}", reply.body);
        assert_eq!(reply.body["next_cursor"], Value::Null);
        let found = pairs(&reply.body);
        let mut expected = BTreeSet::new();
        for project in 1..=projects {
            for chat in 1..=chats {
                expected.insert((
                    hash_of(&parity, &format!("{owner}-project-{project}")).await,
                    hash_of(&parity, &format!("{owner}-chat-{project}-{chat}")).await,
                ));
            }
        }
        assert_eq!(found.len(), expected.len(), "{kind} {owner}: no pair twice");
        assert_eq!(
            found.into_iter().collect::<BTreeSet<_>>(),
            expected,
            "{kind} {owner}"
        );
    }
    cleanup(&parity, prefix).await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's data layer and fixture database"]
async fn pages_through_a_large_account_without_gaps_or_repeats() {
    let parity = Parity::connect().await;
    let prefix = "links-page";
    insert_links(&parity, prefix, "hashed_user_id", 101, 100).await;
    let scope = format!("personal:{}", hash_of(&parity, "links-page-owner").await);
    let (mut seen, mut sizes, mut cursor) = (Vec::new(), Vec::new(), Value::Null);
    loop {
        let reply = parity
            .rust(ROUTE, TOKEN, &json!({ "scope": scope, "cursor": cursor }))
            .await;
        assert_eq!(reply.status, 200, "{}", reply.body);
        let page = pairs(&reply.body);
        sizes.push(page.len());
        seen.extend(page);
        cursor = reply.body["next_cursor"].clone();
        if cursor.is_null() {
            break;
        }
    }
    assert_eq!(sizes, vec![5000, 5000, 100]);
    assert_eq!(seen.iter().collect::<BTreeSet<_>>().len(), 10_100);
    cleanup(&parity, prefix).await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's data layer and fixture database"]
async fn answers_200_projects_in_one_request() {
    let parity = Parity::connect().await;
    let prefix = "links-many";
    insert_links(&parity, prefix, "hashed_user_id", 200, 5).await;
    let scope = format!("personal:{}", hash_of(&parity, "links-many-owner").await);
    let mut times = Vec::new();
    for _ in 0..20 {
        let started = Instant::now();
        let reply = parity.rust(ROUTE, TOKEN, &json!({ "scope": scope })).await;
        times.push(started.elapsed());
        assert_eq!(reply.status, 200, "{}", reply.body);
        assert_eq!(reply.body["next_cursor"], Value::Null);
        assert_eq!(pairs(&reply.body).len(), 1000);
    }
    times.sort();
    println!(
        "project chat links, 200 projects and 1000 chats: median {:?}, slowest {:?}",
        times[times.len() / 2],
        times[times.len() - 1]
    );
    assert!(times[times.len() / 2].as_millis() < 500);
    cleanup(&parity, prefix).await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's data layer and fixture database"]
async fn refuses_a_wrong_token_scope_or_cursor() {
    let parity = Parity::connect().await;
    let scope = format!("personal:{}", "c".repeat(64));
    // A valid token of another workload must not open this one.
    let foreign = parity
        .rust(
            ROUTE,
            "OPENMATES_DATA_PROJECT_TASK_SYNC_SNAPSHOT_TOKEN",
            &json!({ "scope": scope }),
        )
        .await;
    assert_eq!(foreign.status, 401);
    for body in [
        json!({}),
        json!({ "scope": "personal:short" }),
        json!({ "scope": format!("admin:{}", "c".repeat(64)) }),
        json!({ "scope": scope, "cursor": "1" }),
        json!({ "scope": scope, "hashed_user_id": "d" }),
    ] {
        let reply = parity.rust(ROUTE, TOKEN, &body).await;
        assert_eq!(reply.status, 400, "{body}: {}", reply.body);
    }
}

#[tokio::test]
#[ignore = "needs the parity workflow's migrated fixture database"]
async fn role_reads_five_columns_of_one_table_and_nothing_else() {
    let parity = Parity::connect().await;
    let readable = parity
        .rows(&format!(
            "SELECT c.relname AS table, a.attname AS column
             FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
             JOIN pg_attribute AS a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
             WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
               AND has_column_privilege('{ROLE}', c.oid, a.attnum, 'SELECT')
             ORDER BY 1, 2"
        ))
        .await;
    let expected: Vec<Value> = [
        "hashed_project_id",
        "hashed_team_id",
        "hashed_user_id",
        "item_type",
        "target_id_hash",
    ]
    .iter()
    .map(|column| json!({ "table": "project_items", "column": column }))
    .collect();
    assert_eq!(readable, expected);
    let writable = parity
        .rows(&format!(
            "SELECT c.relname AS table FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
               AND (has_any_column_privilege('{ROLE}', c.oid, 'INSERT, UPDATE, REFERENCES')
                    OR has_table_privilege('{ROLE}', c.oid, 'DELETE, TRUNCATE, TRIGGER'))"
        ))
        .await;
    assert_eq!(writable, Vec::<Value>::new());
    let memberships = parity
        .rows(&format!(
            "SELECT 1 AS found FROM pg_auth_members WHERE member = '{ROLE}'::regrole"
        ))
        .await;
    assert_eq!(memberships, Vec::<Value>::new());
}
