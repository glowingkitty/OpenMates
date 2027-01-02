//! The real program: it starts from settings, keeps tokens and words out of its output, and stops
//! on a missing setting.

use std::{
    net::TcpListener,
    process::{Command, Stdio},
    time::Duration,
};

use serde_json::Value;

const SERVICE_TOKEN: &str = "service-token-service-token-service-token";
const LIMITS_TOKEN: &str = "limits-token-limits-token-limits-token";
const CREDIT_TOKEN: &str = "credit-token-credit-token-credit-token";

fn program(bind: &str, booking: &str, account: &str) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_openmates-timeline-service"));
    command
        .env("OPENMATES_TIMELINE_BIND", bind)
        .env("OPENMATES_TIMELINE_DATA_URL", booking)
        .env("OPENMATES_TIMELINE_SERVICE_TOKEN", SERVICE_TOKEN)
        .env("OPENMATES_DATA_TIMELINE_CARDS_TOKEN", LIMITS_TOKEN)
        .env("OPENMATES_DATA_TIMELINE_CREDIT_TOKEN", CREDIT_TOKEN)
        .env("OPENMATES_TIMELINE_CARDS_ACCOUNTS", account)
        .env("OPENMATES_TIMELINE_CARDS_OLDER_ACCOUNTS", account)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    command
}

fn free_address() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").expect("a free port");
    listener.local_addr().expect("address").to_string()
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.access.service-stays-inside,timeline-older-chats.privacy.nothing-kept
#[tokio::test]
async fn neither_a_token_nor_a_word_is_ever_printed() {
    let wire: Value = serde_json::from_str(include_str!("data/wire.json")).expect("json");
    let question = wire["question"].to_string();
    let account = wire["question"]["account_id"].as_str().expect("account");
    let bind = free_address();
    // Nothing answers there, so every booking fails.
    let booking = format!("http://{}", free_address());
    let mut child = program(&bind, &booking, account).spawn().expect("start");
    let client = reqwest::Client::new();
    for _ in 0..100 {
        let health = client.get(format!("http://{bind}/healthz")).send().await;
        if health.is_ok() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let mut answers = String::new();
    for body in [question, r#"{"a private word":"#.to_owned()] {
        let response = client
            .post(format!("http://{bind}/internal/v1/cards/begin"))
            .bearer_auth(SERVICE_TOKEN)
            .header("content-type", "application/json")
            .body(body)
            .send()
            .await
            .expect("an answer");
        answers.push_str(&format!("{:?}", response.headers()));
        answers.push_str(&response.text().await.expect("text"));
    }
    child.kill().expect("stop");
    let output = child.wait_with_output().expect("output");
    let printed = String::from_utf8_lossy(&output.stdout) + String::from_utf8_lossy(&output.stderr);
    assert!(answers.contains("unavailable"), "{answers}");
    assert!(
        printed.contains("on for 1 accounts, older chats for 1"),
        "{printed}"
    );
    assert!(!printed.contains(account));
    for secret in [SERVICE_TOKEN, LIMITS_TOKEN, CREDIT_TOKEN, "private word"] {
        assert!(!printed.contains(secret), "printed: {secret}");
        assert!(!answers.contains(secret), "answered: {secret}");
    }
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.access.service-stays-inside
#[test]
fn a_missing_or_short_token_stops_the_start() {
    let bind = free_address();
    for name in [
        "OPENMATES_TIMELINE_SERVICE_TOKEN",
        "OPENMATES_DATA_TIMELINE_CARDS_TOKEN",
        "OPENMATES_DATA_TIMELINE_CREDIT_TOKEN",
    ] {
        for (value, says) in [("", "is missing"), ("short", "cannot be used")] {
            let output = program(&bind, "http://127.0.0.1:1", "")
                .env(name, value)
                .output()
                .expect("run");
            assert!(!output.status.success(), "{name}");
            let said = String::from_utf8_lossy(&output.stderr);
            assert!(said.contains(name) && said.contains(says), "{said}");
        }
    }
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.access.service-stays-inside
#[test]
fn the_container_has_no_port_and_never_starts_alone() {
    let file = include_str!("../../docker-compose.override.yml");
    let (_, from_here) = file
        .split_once("\n  timeline-service:\n")
        .expect("the service");
    // Up to the next service or comment at the same depth.
    let block: Vec<&str> = from_here
        .lines()
        .take_while(|line| line.is_empty() || line.starts_with("    "))
        .collect();
    let block = block.join("\n");
    for needed in [
        "    profiles:\n      - timeline-service",
        "read_only: true",
        "cap_drop:\n      - ALL",
        "no-new-privileges:true",
    ] {
        assert!(block.contains(needed), "{needed}");
    }
    for unwanted in ["ports:", "volumes:", "vault", "VAULT"] {
        assert!(!block.contains(unwanted), "{unwanted}");
    }
}
