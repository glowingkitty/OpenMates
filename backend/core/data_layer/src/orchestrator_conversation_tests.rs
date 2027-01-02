//! Only a named account is switched on, and every doubt means "no consent".
use super::*;

const HOME: &str = "00000000-0000-4000-8000-000000000001";

async fn ask(token: &str, accounts: Option<PathBuf>, body: Value) -> Result<Value, StatusCode> {
    let mut headers = HeaderMap::new();
    headers.insert(
        "authorization",
        format!("Bearer {token}").parse().expect("header"),
    );
    let workload = Workload {
        token: Zeroizing::new("t".repeat(64)),
        pool: None,
        accounts,
    };
    let body = serde_json::from_value(body)
        .map(Json)
        .expect("fixture has the envelope's shape");
    answer(State(Arc::new(workload)), headers, Ok(body))
        .await
        .map(|Json(value)| value)
        .map_err(|(status, _)| status)
}

// contract-test: tooling
#[tokio::test]
async fn nothing_is_answered_while_switched_off_or_without_a_database() {
    let token = "t".repeat(64);
    let read = |enabled: bool| json!({"enabled": enabled, "user_id": "u", "operation": {"name": "read_consent"}});
    assert_eq!(
        ask(&token, None, read(false)).await,
        Err(StatusCode::FORBIDDEN)
    );
    assert_eq!(
        ask(&token, None, read(true)).await,
        Err(StatusCode::SERVICE_UNAVAILABLE)
    );
    assert_eq!(
        ask(&"x".repeat(64), None, read(true)).await,
        Err(StatusCode::UNAUTHORIZED)
    );
}

// contract-test: tooling
#[tokio::test]
async fn the_own_copy_is_answered_while_switched_off() {
    let body = json!({"enabled": false, "user_id": "u", "operation": {"name": "export_consent"}});
    // No database means no consent was ever possible: nothing to export.
    let answer = ask(&"t".repeat(64), None, body).await;
    assert_eq!(answer, Ok(Value::Null));
}

// contract-test: tooling
#[tokio::test]
async fn the_private_file_switches_on_exactly_the_named_account() {
    let owner = format!("{:x}", Sha256::digest(b"named"));
    let path = std::env::temp_dir().join(format!("timeline-accounts-{}.json", std::process::id()));
    let token = "t".repeat(64);
    let asked =
        |user: &str| json!({"enabled": false, "user_id": user, "operation": {"name": "switch"}});
    let written = [
        (json!({ SWITCH: [owner, "*"] }).to_string(), true),
        (json!({ SWITCH: ["*"] }).to_string(), false),
        (json!({ "another_switch": [owner] }).to_string(), false),
        ("not json".to_owned(), false),
    ];
    for (text, named) in written {
        std::fs::write(&path, text).expect("scratch file");
        let answer = ask(&token, Some(path.clone()), asked("named")).await;
        assert_eq!(answer, Ok(json!({ "enabled": named })));
        let answer = ask(&token, Some(path.clone()), asked("somebody else")).await;
        assert_eq!(answer, Ok(json!({ "enabled": false })));
    }
    std::fs::remove_file(&path).expect("scratch file");
    let answer = ask(&token, Some(path), asked("named")).await;
    assert_eq!(
        answer,
        Ok(json!({ "enabled": false })),
        "a missing file is off"
    );
}

// contract-test: tooling
#[test]
fn only_a_real_id_counts_as_a_chat() {
    assert_eq!(
        ChatId::parse("ABCDEF00-0000-4000-8000-000000000001").map(|id| id.0),
        Some("abcdef00-0000-4000-8000-000000000001".to_owned())
    );
    for wrong in [
        "",
        "1",
        "00000000000040008000000000000001",
        "00000000-0000-4000-8000-00000000000g",
    ] {
        assert!(ChatId::parse(wrong).is_none(), "{wrong}");
    }
}

// contract-test: tooling
#[test]
fn an_unknown_state_is_no_decision() {
    let row = |state: &str| Row {
        state: state.to_owned(),
        orchestrator_chat_id: HOME.to_owned(),
        decided_at: 5,
    };
    assert_eq!(wire(Some(&row("granted")))["state"], "granted");
    assert_eq!(wire(Some(&row("maybe")))["state"], "unknown");
    assert_eq!(wire(None)["orchestrator_chat_id"], Value::Null);
}
