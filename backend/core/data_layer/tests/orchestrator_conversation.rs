//! The consent of the timeline's conversation, through the real service.
//!
//! Runs the shipped schema and every migration on a scratch database and starts the service with
//! narrowly permissioned logins. Proves that a decision is read, changed and exported only for its
//! own account, that a withdrawal takes effect at once, and that the row leaves with its account.

use std::{
    io::{Read, Write},
    net::TcpStream,
    process::{Child, Command},
    thread,
    time::Duration,
};

use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{Connection, PgConnection};

mod scratch_database;
use scratch_database::{base, execute, fresh_database};

const BIND: &str = "127.0.0.1:18474";
const DATABASE: &str = "om_orchestrator_conversation";
/// Login, role and setting prefix of the workloads the route needs.
const LOGINS: [(&str, &str, &str); 3] = [
    (
        "conv_orchestration",
        "om_data_sub_chat_orchestration",
        "SUB_CHAT_ORCHESTRATION",
    ),
    ("conv_read", "om_data_items_read", "ITEMS"),
    ("conv_write", "om_data_items_write", "ITEMS_WRITE"),
];
const ALICE: &str = "7a1c0000-0000-4000-8000-0000000a0001";
const BOB: &str = "7a1c0000-0000-4000-8000-0000000b0001";
const TALK: &str = "7a1c0000-0000-4000-8000-0000000e0001";
struct Service(Child);

impl Drop for Service {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn hash(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}

fn ask_as(user: &str, enabled: bool, operation: Value) -> (u16, Value) {
    let body = json!({"enabled": enabled, "user_id": user, "operation": operation}).to_string();
    let mut stream = TcpStream::connect(BIND).expect("service");
    stream
        .set_read_timeout(Some(Duration::from_secs(20)))
        .expect("timeout");
    write!(
        stream,
        "POST /internal/v1/orchestrator-conversation HTTP/1.1\r\nHost: test\r\nAuthorization: Bearer {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        hash("SUB_CHAT_ORCHESTRATION"),
        body.len()
    )
    .expect("request");
    let mut text = String::new();
    stream.read_to_string(&mut text).expect("response");
    let (head, payload) = text.split_once("\r\n\r\n").expect("http");
    let status = head
        .split(' ')
        .nth(1)
        .and_then(|code| code.parse().ok())
        .expect("status");
    (status, serde_json::from_str(payload).unwrap_or(Value::Null))
}

fn ask(user: &str, operation: Value) -> Value {
    let (status, answer) = ask_as(user, true, operation);
    assert_eq!(status, 200, "{answer}");
    answer
}

fn decide(user: &str, decision: &str) -> Value {
    ask(
        user,
        json!({"name": "store_consent", "decision": decision, "orchestrator_chat_id": TALK}),
    )
}

async fn start_service() -> (Service, String) {
    let base = base();
    let url = fresh_database(&base, DATABASE).await;
    let host = base.rsplit_once('@').expect("base url").1;
    let mut command = Command::new(env!("CARGO_BIN_EXE_openmates-data-layer"));
    command.env("OPENMATES_DATA_BIND", BIND);
    for (login, role, prefix) in LOGINS {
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
            .env(format!("OPENMATES_DATA_{prefix}_TOKEN"), hash(prefix));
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

async fn rows(url: &str) -> i64 {
    let mut connection = PgConnection::connect(url).await.expect("connect");
    sqlx::query_scalar("SELECT count(*) FROM public.orchestrator_consents")
        .fetch_one(&mut connection)
        .await
        .expect("rows")
}

// contract-test: tooling
#[tokio::test(flavor = "multi_thread")]
async fn a_decision_belongs_to_one_account_and_can_be_withdrawn_and_leaves_with_it() {
    let (_service, url) = start_service().await;
    for user in [ALICE, BOB] {
        let account = format!("INSERT INTO public.directus_users (id) VALUES ('{user}')");
        execute(&url, &account).await;
    }
    // Nobody decided yet.
    let undecided = ask(ALICE, json!({"name": "read_consent"}));
    assert_eq!(undecided["state"], "unknown");

    // Granted, for the conversation it was given in.
    let stored = decide(ALICE, "granted");
    assert_eq!(
        (&stored["state"], &stored["orchestrator_chat_id"]),
        (&json!("granted"), &json!(TALK))
    );
    assert_eq!(ask(ALICE, json!({"name": "read_consent"})), stored);

    // Somebody else gets nothing out of it, and has no row.
    assert_eq!(
        ask(BOB, json!({"name": "read_consent"}))["state"],
        "unknown"
    );
    assert_eq!(ask(BOB, json!({"name": "export_consent"})), Value::Null);

    // Withdrawn: the same row changes at once.
    assert_eq!(decide(ALICE, "declined")["state"], "declined");
    assert_eq!(rows(&url).await, 1, "one row for each person");

    // Switched off, nothing is read for a use, but the own copy is still given.
    decide(BOB, "granted");
    let (status, _) = ask_as(ALICE, false, json!({"name": "read_consent"}));
    assert_eq!(status, 403);
    let (_, copy) = ask_as(ALICE, false, json!({"name": "export_consent"}));
    assert_eq!(copy["state"], "declined");

    // A deletion that does not go through keeps the row; the deleted account takes only its own.
    let delete = format!("DELETE FROM public.directus_users WHERE id = '{ALICE}'");
    execute(&url, &format!("BEGIN; {delete}; ROLLBACK;")).await;
    assert_eq!(rows(&url).await, 2);
    execute(&url, &delete).await;
    let (_, copy) = ask_as(ALICE, false, json!({"name": "export_consent"}));
    assert_eq!(copy, Value::Null);
    // Nobody can store a consent for an account that is gone.
    let late =
        json!({"name": "store_consent", "decision": "granted", "orchestrator_chat_id": TALK});
    let (status, _) = ask_as(ALICE, true, late);
    assert_eq!(status, 503);
    assert_eq!(
        ask(BOB, json!({"name": "read_consent"}))["state"],
        "granted"
    );
    assert_eq!(rows(&url).await, 1);

    // The change may run again on a table in use. Without the table there is no consent, and an
    // account can still be exported.
    let change = include_str!("../migrations/0116_orchestrator_consents.sql");
    execute(&url, &format!("BEGIN; {change} COMMIT;")).await;
    assert_eq!(rows(&url).await, 1);
    // An account that never decided is deleted as before, also while the table is empty.
    let account = |id: &str| format!("INSERT INTO public.directus_users (id) VALUES ('{id}')");
    let gone = |id: &str| format!("DELETE FROM public.directus_users WHERE id = '{id}'");
    execute(&url, &account(ALICE)).await;
    execute(&url, &gone(ALICE)).await;
    assert_eq!(rows(&url).await, 1);
    execute(&url, &gone(BOB)).await;
    assert_eq!(rows(&url).await, 0);
    execute(&url, &account(ALICE)).await;
    execute(&url, &gone(ALICE)).await;
    execute(&url, "DROP TABLE public.orchestrator_consents").await;
    let (status, _) = ask_as(BOB, true, json!({"name": "read_consent"}));
    assert_eq!(status, 503);
    assert_eq!(ask(BOB, json!({"name": "export_consent"})), Value::Null);
}
