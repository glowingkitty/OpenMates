//! Messages of a chat with an agent on the user's computer, on a real database, through the real service.
//!
//! Runs the shipped schema and every migration on a scratch database and starts the service with
//! the one narrow login. Proves who may store what, that nothing is stored twice, and the rights.
//! Uses `OPENMATES_TEST_POSTGRES_BASE` or a sandbox-local PostgreSQL.

use std::{
    io::{Read, Write},
    net::TcpStream,
    path::PathBuf,
    process::{Child, Command},
    thread,
    time::Duration,
};

use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{Connection, PgConnection};

const BIND: &str = "127.0.0.1:18475";
const DATABASE: &str = "om_local_agent_messages";
const LOGIN: &str = "local_agent_login";
const ROLE: &str = "om_data_local_agent_messages";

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

/// Send one message to the service with the given token.
fn send(token: &str, body: &Value) -> (u16, Value) {
    let body = body.to_string();
    let mut stream = TcpStream::connect(BIND).expect("service");
    stream
        .set_read_timeout(Some(Duration::from_secs(20)))
        .expect("timeout");
    write!(
        stream,
        "POST /internal/v1/local-agent-messages/store HTTP/1.1\r\nHost: test\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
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
    execute(
        &url,
        &format!(
            "DO $$ BEGIN IF to_regrole('{LOGIN}') IS NULL THEN CREATE ROLE {LOGIN}; END IF; END $$;
             ALTER ROLE {LOGIN} LOGIN INHERIT NOSUPERUSER PASSWORD 'test'; GRANT {ROLE} TO {LOGIN};"
        ),
    )
    .await;
    command
        .env(
            "OPENMATES_DATA_LOCAL_AGENT_MESSAGES_DATABASE_URL",
            format!("postgres://{LOGIN}:test@{host}/{DATABASE}"),
        )
        .env("OPENMATES_DATA_LOCAL_AGENT_MESSAGES_TOKEN", hash("token"));
    let service = Service(command.spawn().expect("service"));
    for _ in 0..100 {
        if TcpStream::connect(BIND).is_ok() {
            return (service, url);
        }
        thread::sleep(Duration::from_millis(100));
    }
    panic!("the service did not start");
}

const CHAT: &str = "aaaaaaaa-0000-4000-8000-000000000001";
const TEAM_CHAT: &str = "aaaaaaaa-0000-4000-8000-000000000002";
const OLD_CHAT: &str = "aaaaaaaa-0000-4000-8000-000000000003";

fn cipher(mark: &[u8; 4], text: u8) -> String {
    let mut bytes = b"OM".to_vec();
    bytes.extend_from_slice(mark);
    bytes.extend_from_slice(&[text; 40]);
    STANDARD.encode(bytes)
}

/// A question as the page sends it; `answer` turns it into the agent's answer.
fn question(chat: &str, id: &str) -> Value {
    json!({"chat_id": chat, "message_id": format!("local-agent-{id}-question"), "role": "user",
           "encrypted_content": cipher(b"key1", 1), "created_at": 1_700_000_000, "revision": 1})
}

fn answer(chat: &str, id: &str, text: u8, revision: i32) -> Value {
    json!({"chat_id": chat, "message_id": format!("local-agent-{id}-answer"), "role": "assistant",
           "user_message_id": format!("local-agent-{id}-question"),
           "encrypted_content": cipher(b"key1", text), "encrypted_model_name": cipher(b"key1", 9),
           "created_at": 1_700_000_005, "revision": revision})
}

fn store(owner: &str, message: &Value) -> (u16, Value) {
    send(
        &hash("token"),
        &json!({"owner_hash": hash(owner), "message": message}),
    )
}

fn code(owner: &str, message: &Value) -> String {
    let (status, reply) = store(owner, message);
    assert!(matches!(status, 400 | 409), "{status} {reply}");
    reply["error"]["code"].as_str().expect("code").to_owned()
}

async fn number(url: &str, sql: &str) -> i64 {
    let mut connection = PgConnection::connect(url).await.expect("connect");
    sqlx::query_scalar(sql)
        .fetch_one(&mut connection)
        .await
        .expect("number")
}

// contract-test: direct surface=rest_api assertions=projects.local-agents.regular-chat
#[tokio::test(flavor = "multi_thread")]
async fn only_the_owner_stores_each_message_once() {
    let (_service, url) = start_service().await;
    let (alice, title) = (hash("alice"), cipher(b"key1", 3));
    execute(&url, &format!(
        "INSERT INTO public.chats (id, hashed_user_id, hashed_team_id, encrypted_title, messages_v) VALUES
           ('{CHAT}', '{alice}', NULL, '{title}', 4), ('{TEAM_CHAT}', '{alice}', '{alice}', NULL, 0),
           ('{OLD_CHAT}', '{alice}', NULL, NULL, NULL);
         INSERT INTO public.messages (id, client_message_id, chat_id, hashed_user_id, role, encrypted_content, created_at)
           VALUES (gen_random_uuid(), 'old-1', '{OLD_CHAT}', '{alice}', 'user', '{}', 1)", cipher(b"key2", 1))).await;

    // Without the token, for another account, and in a Team chat nothing is stored.
    let first = question(CHAT, "one");
    let body = json!({"owner_hash": alice, "message": first});
    assert_eq!(send(&hash("wrong"), &body).0, 401);
    assert_eq!(code("bob", &first), "local_agent_chat_not_owned");
    assert_eq!(
        code("alice", &question(TEAM_CHAT, "team")),
        "local_agent_chat_not_owned"
    );
    // An answer needs its question, and readable text has no field.
    assert_eq!(
        code("alice", &answer(CHAT, "one", 2, 1)),
        "local_agent_message_not_authorized"
    );
    let mut open = first.clone();
    open["content"] = json!("secret");
    assert_eq!(code("alice", &open), "invalid_local_agent_message");
    // Another key than the chat's: from its own fields, or from its oldest message.
    let mut foreign = first.clone();
    foreign["encrypted_content"] = json!(cipher(b"key2", 1));
    assert_eq!(code("alice", &foreign), "chat_key_mismatch");
    assert_eq!(
        code("alice", &question(OLD_CHAT, "old")),
        "chat_key_mismatch"
    );
    assert_eq!(
        number(&url, "SELECT count(*) FROM public.messages").await,
        1
    );

    // The same question at the same moment from several places is stored once.
    let senders: Vec<_> = (0..8)
        .map(|_| {
            let message = first.clone();
            thread::spawn(move || store("alice", &message))
        })
        .collect();
    let replies: Vec<Value> = senders
        .into_iter()
        .map(|sender| {
            let (status, reply) = sender.join().expect("sender");
            assert_eq!(status, 200, "{reply}");
            reply
        })
        .collect();
    assert_eq!(
        replies
            .iter()
            .filter(|reply| reply["outcome"] == "created")
            .count(),
        1
    );
    assert!(
        replies
            .iter()
            .all(|reply| reply["messages_v"] == 5 && reply["revision"] == 1)
    );

    // The answer is stored, repeated and corrected once; the chat version counts only changes.
    let (status, reply) = store("alice", &answer(CHAT, "one", 2, 1));
    assert_eq!(
        (status, &reply["outcome"], &reply["messages_v"]),
        (200, &json!("created"), &json!(6))
    );
    assert_eq!(reply["row"]["encrypted_content"], cipher(b"key1", 2));
    let (_, reply) = store("alice", &answer(CHAT, "one", 2, 1));
    assert_eq!(
        (&reply["outcome"], &reply["messages_v"], &reply["row"]),
        (&json!("replayed"), &json!(6), &Value::Null)
    );
    assert_eq!(
        code("alice", &answer(CHAT, "one", 5, 1)),
        "local_agent_message_revision_conflict"
    );
    assert_eq!(
        code("alice", &answer(CHAT, "one", 5, 3)),
        "local_agent_message_revision_gap"
    );
    let (_, reply) = store("alice", &answer(CHAT, "one", 5, 2));
    assert_eq!(
        (&reply["outcome"], &reply["messages_v"]),
        (&json!("updated"), &json!(7))
    );
    let (_, reply) = store("alice", &answer(CHAT, "one", 2, 1));
    assert_eq!(
        (&reply["outcome"], &reply["revision"]),
        (&json!("stale"), &json!(2))
    );
    let mut moved = answer(CHAT, "one", 5, 2);
    moved["created_at"] = json!(1_700_000_009);
    assert_eq!(
        code("alice", &moved),
        "local_agent_message_identity_conflict"
    );
    assert_eq!(
        number(&url, "SELECT count(*) FROM public.messages").await,
        3
    );

    // The login can do nothing but this.
    let login = url.replace("om_test:om_test", &format!("{LOGIN}:test"));
    let mut connection = PgConnection::connect(&login).await.expect("login");
    for sql in [
        "SELECT count(*) FROM public.messages",
        "UPDATE public.chats SET messages_v = 0",
        "DELETE FROM public.messages",
    ] {
        assert!(
            sqlx::raw_sql(sql).execute(&mut connection).await.is_err(),
            "{sql}"
        );
    }
}
