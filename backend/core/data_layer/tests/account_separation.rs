//! Two accounts save chat drafts and reminders through the real service.
//!
//! Runs the shipped schema and every migration on a scratch database, starts the
//! service with narrowly permissioned logins and proves that each account only
//! ever gets its own chat and its own sync entries. Uses
//! `OPENMATES_TEST_POSTGRES_BASE` or a sandbox-local PostgreSQL.

use std::{
    io::{Read, Write},
    net::TcpStream,
    path::PathBuf,
    process::{Child, Command},
    thread,
    time::Duration,
};

use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{Connection, PgConnection};

const BIND: &str = "127.0.0.1:18473";
const DATABASE: &str = "om_account_separation";
const DRAFT: &str = "/internal/v1/personal-chat-draft/register";
const REMINDER: &str = "/internal/v1/reminders/create";
const REMINDER_OWNER: &str = "/internal/v1/reminders/update-owner";
const REMINDER_SYSTEM: &str = "/internal/v1/reminders/update-system";
/// Path, login, role and setting prefix of each writer under test.
const WRITERS: [(&str, &str, &str, &str); 4] = [
    (
        DRAFT,
        "sep_draft",
        "om_data_personal_chat_draft",
        "PERSONAL_CHAT_DRAFT",
    ),
    (
        REMINDER,
        "sep_create",
        "om_data_reminders_create",
        "REMINDERS_CREATE",
    ),
    (
        REMINDER_OWNER,
        "sep_owner",
        "om_data_reminders_owner_write",
        "REMINDERS_OWNER_WRITE",
    ),
    (
        REMINDER_SYSTEM,
        "sep_system",
        "om_data_reminders_system_write",
        "REMINDERS_SYSTEM_WRITE",
    ),
];

struct Service(Child);

impl Drop for Service {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn shell(script: &str) {
    let status = Command::new("bash")
        .arg("-c")
        .arg(script)
        .status()
        .expect("bash");
    assert!(status.success(), "sandbox PostgreSQL setup failed");
}

fn base() -> String {
    std::env::var("OPENMATES_TEST_POSTGRES_BASE").unwrap_or_else(|_| {
        shell("command -v pg_lsclusters >/dev/null || (sudo apt-get update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq postgresql >/dev/null)");
        shell("sudo service postgresql start; for i in $(seq 30); do sudo -u postgres psql -Atc 'select 1' >/dev/null 2>&1 && break; sleep 1; done");
        shell("sudo -u postgres psql -Atc \"DO \\$\\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='om_test') THEN CREATE ROLE om_test SUPERUSER LOGIN PASSWORD 'om_test'; END IF; END \\$\\$\"");
        "postgres://om_test:om_test@127.0.0.1:5432".to_owned()
    })
}

async fn execute(url: &str, sql: &str) {
    let mut connection = PgConnection::connect(url).await.expect("connect");
    sqlx::raw_sql(sql)
        .execute(&mut connection)
        .await
        .expect("setup statement");
}

fn hash(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}

fn token(path: &str) -> String {
    hash(&format!("test token {path}"))
}

fn send(path: &str, body: &Value) -> TcpStream {
    let body = body.to_string();
    let mut stream = TcpStream::connect(BIND).expect("service");
    stream
        .set_read_timeout(Some(Duration::from_secs(20)))
        .expect("timeout");
    write!(
        stream,
        "POST {path} HTTP/1.1\r\nHost: test\r\nAuthorization: Bearer {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        token(path),
        body.len()
    )
    .expect("request");
    stream
}

fn post(path: &str, body: &Value) -> (u16, Value) {
    let mut text = String::new();
    send(path, body)
        .read_to_string(&mut text)
        .expect("response");
    let (head, payload) = text.split_once("\r\n\r\n").expect("http");
    let status = head
        .split(' ')
        .nth(1)
        .and_then(|code| code.parse().ok())
        .expect("status");
    (status, serde_json::from_str(payload).unwrap_or(Value::Null))
}

fn draft(owner: &str, chat: &str, key: &str) -> Value {
    json!({"protocol_version": 1, "hashed_user_id": owner, "chat_id": chat,
           "encrypted_chat_key": key, "created_at": 1_767_398_500})
}

fn reminder(owner: &str, id: &str) -> Value {
    json!({"id": id, "hashed_user_id": owner, "encrypted_user_id": "opaque", "encrypted_prompt": "opaque",
           "vault_key_id": "key", "trigger_at": 1_900_000_000, "status": "pending"})
}

/// Send two requests at the same moment and return both answers.
fn together(path: &'static str, left: Value, right: Value) -> [(u16, Value); 2] {
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
    [left, right]
        .map(|body| {
            let barrier = barrier.clone();
            thread::spawn(move || {
                barrier.wait();
                post(path, &body)
            })
        })
        .map(|sender| sender.join().expect("sender"))
}

/// Every chat owned by an account, and every sync entry it can read.
async fn view(url: &str, owner: &str) -> (Vec<String>, Vec<(i64, Option<String>, i16)>) {
    let mut connection = PgConnection::connect(url).await.expect("connect");
    let chats = sqlx::query_scalar(
        "SELECT id::text FROM public.chats WHERE hashed_user_id = $1 ORDER BY 1",
    )
    .bind(owner)
    .fetch_all(&mut connection)
    .await
    .expect("chats");
    let changes = sqlx::query_as(
        "SELECT revision, chat_id, kinds FROM public.chat_sync_changes
          WHERE scope IN ('personal:' || $1, 'user:' || $1) ORDER BY scope, revision",
    )
    .bind(owner)
    .fetch_all(&mut connection)
    .await
    .expect("changes");
    (chats, changes)
}

async fn start_service() -> (Service, String) {
    let base = base();
    execute(
        &format!("{base}/postgres"),
        &format!("DROP DATABASE IF EXISTS {DATABASE}"),
    )
    .await;
    execute(
        &format!("{base}/postgres"),
        &format!("CREATE DATABASE {DATABASE}"),
    )
    .await;
    let url = format!("{base}/{DATABASE}");
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let output = Command::new(env!("CARGO_BIN_EXE_openmates-schema"))
        .arg("migrate")
        .args([
            root.join("schema/catalog.json"),
            root.join("schema/postgres-schema.sql"),
            root.join("migrations"),
        ])
        .env("OPENMATES_SCHEMA_DATABASE_URL", &url)
        .output()
        .expect("schema tool");
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );

    let host = base.rsplit_once('@').expect("base url").1;
    let mut command = Command::new(env!("CARGO_BIN_EXE_openmates-data-layer"));
    command.env("OPENMATES_DATA_BIND", BIND);
    for (path, login, role, prefix) in WRITERS {
        execute(
            &url,
            &format!(
            "DO $$ BEGIN IF to_regrole('{login}') IS NULL THEN CREATE ROLE {login}; END IF; END $$;
             ALTER ROLE {login} LOGIN INHERIT NOSUPERUSER PASSWORD 'test'; GRANT {role} TO {login};"
        ),
        )
        .await;
        command
            .env(
                format!("OPENMATES_DATA_{prefix}_DATABASE_URL"),
                format!("postgres://{login}:test@{host}/{DATABASE}"),
            )
            .env(format!("OPENMATES_DATA_{prefix}_TOKEN"), token(path));
    }
    let service = Service(command.spawn().expect("service"));
    for _ in 0..100 {
        if TcpStream::connect(BIND).is_ok() {
            return (service, url);
        }
        thread::sleep(Duration::from_millis(100));
    }
    panic!("the service did not start");
}

#[tokio::test(flavor = "multi_thread")]
async fn each_account_only_gets_its_own_chats_and_sync_entries() {
    let (_service, url) = start_service().await;
    let (alice, bob) = (hash("account a"), hash("account b"));
    let id = |number: u32| format!("aaaaaaaa-0000-4000-8000-{number:012}");
    let created = |number: u32, new: bool| json!({"data": {"chat_id": id(number), "created": new}});

    // Two accounts start a call at the same moment, several times.
    for round in 0..10 {
        let (a, b) = (id(round), id(100 + round));
        let answers = together(DRAFT, draft(&alice, &a, "key-a"), draft(&bob, &b, "key-b"));
        assert_eq!(
            answers,
            [
                (200, created(round, true)),
                (200, created(100 + round, true))
            ]
        );
    }
    let own = |first: u32, last: u32| (first..last).map(id).collect::<Vec<_>>();
    let entries = |first: u32, last: u32| {
        (first..last)
            .enumerate()
            .map(|(index, n)| (index as i64 + 1, Some(id(n)), 1))
            .collect::<Vec<_>>()
    };
    assert_eq!(view(&url, &alice).await, (own(0, 10), entries(0, 10)));
    assert_eq!(view(&url, &bob).await, (own(100, 110), entries(100, 110)));

    // One account names the other's chat: refused, and nothing changes for either.
    let before = (view(&url, &alice).await, view(&url, &bob).await);
    for key in ["key-a", "key-b"] {
        let (status, body) = post(DRAFT, &draft(&alice, &id(100), key));
        assert_eq!(
            (status, body["error"]["code"].as_str()),
            (404, Some("chat_not_found"))
        );
    }
    assert_eq!((view(&url, &alice).await, view(&url, &bob).await), before);

    // Without an account nothing is saved.
    let mut nobody = draft("", &id(70), "key-a");
    assert_eq!(post(DRAFT, &nobody).0, 400);
    nobody
        .as_object_mut()
        .expect("object")
        .remove("hashed_user_id");
    assert_eq!(post(DRAFT, &nobody).0, 400);
    assert_eq!(view(&url, "").await, (vec![], vec![]));

    // Both accounts claim the same new chat id at once: exactly one gets it.
    let mut statuses = together(
        DRAFT,
        draft(&alice, &id(50), "key-a"),
        draft(&bob, &id(50), "key-b"),
    )
    .map(|a| a.0);
    let winner_is_alice = statuses[0] == 200;
    statuses.sort_unstable();
    assert_eq!(statuses, [200, 404]);
    let (a, b) = (view(&url, &alice).await, view(&url, &bob).await);
    assert_eq!(
        (a.0.contains(&id(50)), b.0.contains(&id(50))),
        (winner_is_alice, !winner_is_alice)
    );
    assert_eq!(
        (a.1.len(), b.1.len()),
        if winner_is_alice { (11, 10) } else { (10, 11) }
    );

    // The connection is lost before the answer; the retry finds or creates one chat.
    let before = view(&url, &alice).await;
    drop(send(DRAFT, &draft(&alice, &id(60), "key-a")));
    let (status, body) = post(DRAFT, &draft(&alice, &id(60), "key-a"));
    assert_eq!(
        (status, body["data"]["chat_id"].as_str()),
        (200, Some(id(60).as_str()))
    );
    // The same draft sent twice at once is saved once.
    let twice = together(
        DRAFT,
        draft(&alice, &id(61), "key-a"),
        draft(&alice, &id(61), "key-a"),
    );
    assert!(
        twice.contains(&(200, created(61, true))) && twice.contains(&(200, created(61, false))),
        "{twice:?}"
    );
    let after = view(&url, &alice).await;
    assert_eq!(
        (after.0.len(), after.1.len()),
        (before.0.len() + 2, before.1.len() + 2)
    );
    assert_eq!(view(&url, &bob).await, b);

    reminders_stay_with_their_account(&url, &alice, &bob).await;
    other_writers_keep_saving(&url).await;
}

/// The last opened chat is saved by a function that runs as the database owner.
/// Its login belongs to neither guarded role, so the guard must leave it alone.
async fn other_writers_keep_saving(url: &str) {
    let account = "dddddddd-0000-4000-8000-000000000001";
    execute(
        url,
        &format!(
            "INSERT INTO public.directus_users (id, status) VALUES ('{account}', 'active');
             INSERT INTO public.openmates_data_audit_identity (singleton, actor) VALUES (true, '{account}')
             ON CONFLICT (singleton) DO UPDATE SET actor = excluded.actor;
             DO $$ BEGIN IF to_regrole('sep_settings') IS NULL THEN CREATE ROLE sep_settings; END IF; END $$;
             ALTER ROLE sep_settings LOGIN INHERIT NOSUPERUSER PASSWORD 'test';
             GRANT om_data_account_settings TO sep_settings;"
        ),
    )
    .await;
    let host = url.rsplit_once('@').expect("url").1;
    execute(
        &format!("postgres://sep_settings:test@{host}"),
        &format!(
            r#"SELECT public.openmates_patch_account_settings('{account}', '{{"last_opened": "/chats/example"}}')"#
        ),
    )
    .await;
    assert_eq!(view(url, &hash(account)).await.1.len(), 1);
}

async fn reminders_stay_with_their_account(url: &str, alice: &str, bob: &str) {
    let due = |entries: &[(i64, Option<String>, i16)]| {
        entries.iter().filter(|entry| entry.2 == 512).count()
    };
    let id = |number: u32| format!("cccccccc-0000-4000-8000-{number:012}");
    let answers = together(REMINDER, reminder(alice, &id(1)), reminder(bob, &id(2)));
    assert_eq!(answers.map(|answer| answer.0), [200, 200]);
    // The same reminder again, also by the other account, never overwrites it.
    for owner in [alice, bob] {
        assert_eq!(post(REMINDER, &reminder(owner, &id(1))).0, 422);
    }
    // One account cannot change the other's reminder.
    let cancel =
        |owner: &str| json!({"id": id(1), "owner_hash": owner, "patch": {"status": "cancelled"}});
    assert_eq!(
        post(REMINDER_OWNER, &cancel(bob)),
        (200, json!({"updated": 0}))
    );
    assert_eq!(
        (due(&view(url, alice).await.1), due(&view(url, bob).await.1)),
        (1, 1)
    );
    assert_eq!(
        post(REMINDER_OWNER, &cancel(alice)),
        (200, json!({"updated": 1}))
    );
    // The scheduler names no account; the entry goes to the reminder's owner.
    let fired = json!({"id": id(2), "patch": {"status": "fired"}});
    assert_eq!(post(REMINDER_SYSTEM, &fired), (200, json!({"updated": 1})));
    assert_eq!(
        (due(&view(url, alice).await.1), due(&view(url, bob).await.1)),
        (2, 2)
    );
}
