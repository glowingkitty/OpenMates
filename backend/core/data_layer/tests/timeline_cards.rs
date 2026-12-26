//! The money guard of pictures and short titles on a real database, through the real service.
//!
//! Runs the shipped schema and every migration on a scratch database and starts the service with
//! the one narrow login. Proves the limits per account and per day under simultaneous requests,
//! that no chat is paid twice, that an unsettled call stays paid, and the exact rights of the role.
//! Uses `OPENMATES_TEST_POSTGRES_BASE` or a sandbox-local PostgreSQL.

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

const BIND: &str = "127.0.0.1:18474";
const DATABASE: &str = "om_timeline_cards";
const LOGIN: &str = "old_cards_login";
const ROLE: &str = "om_data_timeline_cards";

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

/// Send one operation to the service with the given token.
fn send(operation: &str, token: &str, body: &Value) -> (u16, Value) {
    let body = body.to_string();
    let mut stream = TcpStream::connect(BIND).expect("service");
    stream
        .set_read_timeout(Some(Duration::from_secs(20)))
        .expect("timeout");
    write!(
        stream,
        "POST /internal/v1/timeline-cards/{operation} HTTP/1.1\r\nHost: test\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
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

/// The account with this number; `add_accounts` creates its row.
fn account(number: u32) -> String {
    format!("bbbbbbbb-0000-4000-8000-{number:012}")
}

async fn add_accounts(url: &str) {
    let rows: Vec<String> = (0..14)
        .map(|number| format!("('{}')", account(number)))
        .collect();
    execute(
        url,
        &format!(
            "INSERT INTO public.directus_users (id) VALUES {}",
            rows.join(", ")
        ),
    )
    .await;
}

fn chat(number: u32) -> String {
    format!("aaaaaaaa-0000-4000-8000-{number:012}")
}

fn reserve(owner: &str, number: u32, upper: i64, retry: bool) -> Value {
    let body = json!({"account_id": owner, "kind": "older_chat", "entry_id": chat(number), "upper_bound_microusd": upper, "retry": retry});
    let (status, answer) = send("reserve", &hash("token"), &body);
    assert_eq!(status, 200, "{answer}");
    answer
}

fn settle(owner: &str, number: u32, attempt: i64, outcome: &str, actual: Value) -> (u16, Value) {
    let body = json!({"account_id": owner, "kind": "older_chat", "entry_id": chat(number), "attempt": attempt,
                      "outcome": outcome, "actual_microusd": actual});
    send("settle", &hash("token"), &body)
}

fn admitted(attempt: i64, left: i64) -> Value {
    json!({"admitted": true, "attempt": attempt, "left": left})
}

fn refused(reason: &str, left: i64) -> Value {
    json!({"admitted": false, "reason": reason, "left": left})
}

async fn number(url: &str, sql: &str) -> i64 {
    let mut connection = PgConnection::connect(url).await.expect("connect");
    sqlx::query_scalar(sql)
        .fetch_one(&mut connection)
        .await
        .expect("number")
}

const DAY_TOTAL: &str =
    "SELECT coalesce(sum(committed_microusd), 0)::bigint FROM public.timeline_card_days";

/// What the operator runs by hand for the new answers of one account; nothing runs it by itself.
const REPEAT: &str = "UPDATE public.timeline_card_runs SET state = 'failed', attempts = 1
      WHERE account_id = 'ACCOUNT' AND kind = 'new_answer' AND state <> 'running'";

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
            "OPENMATES_DATA_TIMELINE_CARDS_DATABASE_URL",
            format!("postgres://{LOGIN}:test@{host}/{DATABASE}"),
        )
        .env("OPENMATES_DATA_TIMELINE_CARDS_TOKEN", hash("token"))
        .env("OPENMATES_DATA_TIMELINE_CARDS_MAX_CHATS", "3")
        .env("OPENMATES_DATA_TIMELINE_CARDS_MAX_ANSWERS", "1")
        .env("OPENMATES_DATA_TIMELINE_CARDS_ACCOUNT_MICROUSD", "1000")
        .env("OPENMATES_DATA_TIMELINE_CARDS_DAY_MICROUSD", "1500");
    let service = Service(command.spawn().expect("service"));
    for _ in 0..100 {
        if TcpStream::connect(BIND).is_ok() {
            return (service, url);
        }
        thread::sleep(Duration::from_millis(100));
    }
    panic!("the service did not start");
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.money.limits-first,timeline-older-chats.money.one-retry,timeline-older-chats.money.older-once,timeline-older-chats.privacy.nothing-kept
#[tokio::test(flavor = "multi_thread")]
async fn older_chats_never_cost_more_than_allowed() {
    let (_service, url) = start_service().await;
    add_accounts(&url).await;
    let (alice, bob, carol) = (account(11), account(12), account(13));

    // A chat is reserved, paid with its real cost, and then finished.
    assert_eq!(reserve(&alice, 1, 400, false), admitted(1, 2));
    assert_eq!(reserve(&alice, 1, 400, true), refused("running", 2));
    assert_eq!(number(&url, DAY_TOTAL).await, 400);
    assert_eq!(
        settle(&alice, 1, 1, "done", json!(100)),
        (200, json!({"left": 2}))
    );
    assert_eq!(number(&url, DAY_TOTAL).await, 100);
    assert_eq!(reserve(&alice, 1, 400, false), refused("already_done", 2));
    // The same attempt cannot be settled again, nor one that never was.
    assert_eq!(settle(&alice, 1, 1, "done", json!(0)).0, 409);
    assert_eq!(settle(&bob, 1, 1, "done", json!(0)).0, 409);

    // An older chat is paid once, also when a device says that its result was lost.
    assert_eq!(reserve(&alice, 1, 400, true), refused("already_done", 2));
    assert_eq!(number(&url, DAY_TOTAL).await, 100);
    // A new answer is paid once more then, never a third time.
    let new = |attempt: Option<i64>| {
        let mut body = json!({"account_id": alice, "kind": "new_answer", "entry_id": chat(1)});
        let step = if let Some(attempt) = attempt {
            body["attempt"] = json!(attempt);
            body["outcome"] = json!("done");
            body["actual_microusd"] = json!(50);
            "settle"
        } else {
            body["upper_bound_microusd"] = json!(400);
            body["retry"] = json!(true);
            "reserve"
        };
        send(step, &hash("token"), &body)
    };
    for attempt in [1, 2] {
        assert_eq!(new(None), (200, admitted(attempt, 0)));
        assert_eq!(new(Some(attempt)).0, 200);
    }
    assert_eq!(new(None), (200, refused("already_done", 0)));

    // The chat of a new answer is paid with it, so a second device cannot have it paid as an older
    // chat. That takes no place of the older chats and costs nothing.
    let dana = account(10);
    let of_chat = |chat_id: Value| {
        let body = json!({"account_id": dana, "kind": "new_answer", "entry_id": chat(70), "chat_id": chat_id,
                          "upper_bound_microusd": 10, "retry": false});
        send("reserve", &hash("token"), &body)
    };
    assert_eq!(of_chat(json!("../x")).0, 422);
    assert_eq!(of_chat(json!(chat(71))), (200, admitted(1, 0)));
    for retry in [false, true] {
        assert_eq!(
            reserve(&dana, 71, 10, retry),
            refused("already_done", 3),
            "the first call is still running"
        );
    }
    let sent = json!({"account_id": dana, "kind": "new_answer", "entry_id": chat(70), "attempt": 1,
                      "outcome": "done", "actual_microusd": 0});
    assert_eq!(send("settle", &hash("token"), &sent).0, 200);
    assert_eq!(reserve(&dana, 71, 10, true), refused("already_done", 3));
    // A device may ask before it sends any text; that books nothing.
    let look = |number: u32| {
        let body = json!({"account_id": dana, "kind": "older_chat", "entry_id": chat(number),
                          "upper_bound_microusd": 10, "retry": false, "only_look": true});
        send("reserve", &hash("token"), &body)
    };
    assert_eq!(look(71), (200, refused("already_done", 3)));
    for _ in 0..2 {
        assert_eq!(look(72), (200, json!({"admitted": true, "left": 3})));
    }
    assert_eq!(number(&url, DAY_TOTAL).await, 200);
    assert_eq!(reserve(&dana, 72, 10, false), admitted(1, 2));
    assert_eq!(settle(&dana, 72, 1, "not_sent", json!(0)).0, 200);
    assert_eq!(number(&url, DAY_TOTAL).await, 200);

    // Nothing was sent: the attempt, its money and its place come back.
    assert_eq!(reserve(&alice, 2, 400, false), admitted(1, 1));
    assert_eq!(
        settle(&alice, 2, 1, "not_sent", json!(0)),
        (200, json!({"left": 2}))
    );
    assert_eq!(number(&url, DAY_TOTAL).await, 200);

    // An unknown cost stays at the reserved amount. 200 + 500 are used of 1000.
    assert_eq!(reserve(&alice, 2, 500, false), admitted(1, 1));
    assert_eq!(settle(&alice, 2, 1, "failed", Value::Null).0, 200);
    assert_eq!(reserve(&alice, 3, 301, false), refused("account_limit", 1));
    assert_eq!(reserve(&alice, 3, 300, false), admitted(1, 0));
    assert_eq!(reserve(&alice, 4, 1, false), refused("account_limit", 0));

    // The service died during this call: it counts as paid and is not paid again.
    execute(
        &url,
        "UPDATE public.timeline_card_runs SET started_at = now() - interval '1 hour', held_microusd = 100
          WHERE state = 'running'; UPDATE public.timeline_card_days SET committed_microusd = 800",
    )
    .await;
    assert_eq!(reserve(&alice, 3, 200, false), refused("already_done", 0));
    assert_eq!(number(&url, DAY_TOTAL).await, 800);

    // 700 are left today for everybody. Twenty requests at the same moment get exactly seven places.
    let senders: Vec<_> = (0..20_u32)
        .map(|index| {
            let owner = account(index / 2);
            thread::spawn(move || reserve(&owner, index, 100, false))
        })
        .collect();
    let answers: Vec<Value> = senders
        .into_iter()
        .map(|sender| sender.join().expect("sender"))
        .collect();
    let places = answers.iter().filter(|a| a["admitted"] == true).count();
    let stopped = answers
        .iter()
        .filter(|a| a["reason"] == "day_limit")
        .count();
    assert_eq!((places, stopped), (7, 13), "{answers:?}");
    assert_eq!(number(&url, DAY_TOTAL).await, 1500);
    assert_eq!(reserve(&carol, 1, 1, false), refused("day_limit", 3));

    // The next day has its own total; an old call still settles on its own day.
    execute(
        &url,
        "INSERT INTO public.timeline_card_days SELECT day - 1, committed_microusd FROM public.timeline_card_days;
         UPDATE public.timeline_card_runs SET held_day = held_day - 1;
         UPDATE public.timeline_card_days SET committed_microusd = 0
          WHERE day = (now() AT TIME ZONE 'UTC')::date",
    )
    .await;
    // The same chat asked twice at the same moment is paid once.
    let twice: Vec<_> = (0..2)
        .map(|_| {
            let owner = carol.clone();
            thread::spawn(move || reserve(&owner, 9, 100, false))
        })
        .collect();
    let twice: Vec<Value> = twice
        .into_iter()
        .map(|sender| sender.join().expect("sender"))
        .collect();
    assert!(
        twice.contains(&admitted(1, 2)) && twice.contains(&refused("running", 2)),
        "{twice:?}"
    );
    assert_eq!(settle(&alice, 3, 1, "done", json!(50)).0, 200);
    assert_eq!(number(&url, DAY_TOTAL).await, 1500 - 50 + 100);

    // A new answer has its own count and shares the money of the account.
    let answer = |number: u32, upper: i64| {
        let body = json!({"account_id": carol, "kind": "new_answer", "entry_id": chat(number),
                          "upper_bound_microusd": upper, "retry": false});
        send("reserve", &hash("token"), &body)
    };
    assert_eq!(answer(9, 901), (200, refused("account_limit", 1)));
    assert_eq!(answer(9, 1), (200, admitted(1, 0)));
    assert_eq!(answer(10, 1), (200, refused("account_limit", 0)));

    // The operator may let one account repeat its finished answers, for results its device has lost.
    // What was paid stays counted, so the repeat ends at the same limit.
    assert_eq!(settle(&carol, 9, 1, "done", json!(100)).0, 200);
    let finished = json!({"account_id": carol, "kind": "new_answer", "entry_id": chat(9), "attempt": 1,
                          "outcome": "done", "actual_microusd": 1});
    assert_eq!(send("settle", &hash("token"), &finished).0, 200);
    assert_eq!(answer(9, 1), (200, refused("already_done", 0)));
    execute(&url, &REPEAT.replace("ACCOUNT", &carol)).await;
    assert_eq!(answer(9, 900), (200, refused("account_limit", 0)));
    assert_eq!(answer(9, 100), (200, admitted(2, 0)));
    assert_eq!(reserve(&carol, 9, 1, true), refused("already_done", 2));

    // Deleting an account deletes its rows only, and works the same without any.
    let rows = "SELECT count(*) FROM public.timeline_card_runs";
    let before = number(&url, rows).await;
    let delete = |id: String| format!("DELETE FROM public.directus_users WHERE id = '{id}'");
    execute(&url, &delete(bob.clone())).await;
    assert_eq!(number(&url, rows).await, before);
    execute(&url, &delete(alice.clone())).await;
    assert_eq!(number(&url, rows).await, before - 4);
    // Nothing is booked for an account that is gone, and an open call ends quietly.
    let gone = json!({"account_id": alice, "kind": "older_chat", "entry_id": chat(1),
                      "upper_bound_microusd": 1, "retry": false});
    assert!(send("reserve", &hash("token"), &gone).0 >= 400);
    assert_eq!(settle(&alice, 3, 2, "done", json!(1)).0, 409);

    refuses_wrong_requests(&carol);
    the_role_knows_two_tables(&url).await;
}

fn refuses_wrong_requests(owner: &str) {
    let good = json!({"account_id": owner, "kind": "older_chat", "entry_id": chat(1), "upper_bound_microusd": 1, "retry": false});
    assert_eq!(send("reserve", &hash("other token"), &good).0, 401);
    for (field, value) in [
        ("account_id", json!("short")),
        ("entry_id", json!("x")),
        ("kind", json!("other")),
        ("upper_bound_microusd", json!(0)),
        ("title", json!("text is never accepted")),
    ] {
        let mut body = good.clone();
        body[field] = value;
        assert_eq!(send("reserve", &hash("token"), &body).0, 422, "{field}");
    }
    assert_eq!(settle(owner, 1, 1, "not_sent", json!(5)).0, 422);
    assert_eq!(settle(owner, 1, 1, "done", json!(-1)).0, 422);
}

async fn the_role_knows_two_tables(url: &str) {
    let mut connection = PgConnection::connect(url).await.expect("connect");
    let tables: Vec<String> = sqlx::query_scalar(
        "SELECT c.relname::text FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
            AND (has_any_column_privilege($1::text, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
                 OR has_table_privilege($1::text, c.oid, 'DELETE, TRUNCATE, TRIGGER'))
          ORDER BY 1",
    )
    .bind(ROLE)
    .fetch_all(&mut connection)
    .await
    .expect("tables");
    assert_eq!(tables, ["timeline_card_days", "timeline_card_runs"]);
}
