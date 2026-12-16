//! Tests for the native `server ai key openmates` / `server ai status` helpers
//! (mirrors `frontend/packages/openmates-cli/tests/serverCloudKey.test.ts`).
use super::*;
use std::os::unix::fs::PermissionsExt;

fn parsed(state: &str, credits: Value, key: Value) -> CloudKeyStatus {
    let line = json!({"configured": state != "not_configured", "state": state,
        "message": format!("msg {state}"), "credits": credits, "key": key})
    .to_string();
    parse_status(&format!("noise\n{line}\n")).unwrap()
}

#[test]
fn validates_the_sk_api_prefix() {
    assert!(is_api_key("sk-api-abc123"));
    assert!(!is_api_key("sk-api-"));
    assert!(!is_api_key("sk-or-abc"));
    assert!(!is_api_key("sk-api-a b"));
    assert!(is_api_key("sk-api-abc123.localSetupSuffix"));
}

#[test]
fn saved_key_drops_the_local_decryption_suffix() {
    assert_eq!(
        bearer_part("sk-api-abc123.localSetupSuffix").as_str(),
        "sk-api-abc123"
    );
    assert_eq!(bearer_part("sk-api-abc123").as_str(), "sk-api-abc123");
}

#[test]
fn saves_the_key_to_env_with_mode_0600() {
    let dir = tempfile::tempdir().unwrap();
    let env_path = dir.path().join(".env");
    std::fs::write(&env_path, "FOO=bar\n").unwrap();
    std::fs::set_permissions(&env_path, std::fs::Permissions::from_mode(0o600)).unwrap();
    let path = save_key(dir.path(), "sk-api-test").unwrap();
    assert_eq!(path, env_path);
    let content = std::fs::read_to_string(&env_path).unwrap();
    assert!(
        content
            .lines()
            .any(|l| l == "SECRET__OPENMATES_CLOUD__API_KEY=sk-api-test")
    );
    assert!(content.contains("FOO=bar"));
    assert_eq!(
        std::fs::metadata(&env_path).unwrap().permissions().mode() & 0o777,
        0o600
    );
}

#[test]
fn formats_each_state_from_the_json_contract() {
    for state in [
        "ok",
        "device_not_approved",
        "invalid_key",
        "missing_scope",
        "unavailable",
        "not_configured",
    ] {
        let lines = format_status(&parsed(state, Value::Null, Value::Null), &[]);
        assert_eq!(lines[0], format!("OpenMates cloud key: {state}"));
        assert!(lines.contains(&format!("msg {state}")));
        assert!(!lines.iter().any(|l| l.starts_with("Balance")));
    }
}

#[test]
fn shows_balance_key_budget_and_local_keys_taking_precedence() {
    let key = json!({"credit_limit": {"credits": 500, "period": "monthly"}, "spent_credits": 80, "remaining_credits": 420});
    let lines = format_status(
        &parsed("ok", json!(1200), key),
        &["SECRET__OPENROUTER__API_KEY".into()],
    );
    assert_eq!(lines[1], "Balance: 1200 credits");
    assert_eq!(lines[2], "Key budget: 420 of 500 credits remaining");
    assert_eq!(
        lines[4],
        "Local provider keys (take precedence over the cloud key): SECRET__OPENROUTER__API_KEY"
    );
}

#[test]
fn budget_line_handles_missing_limit_and_unknown_state() {
    let status = parsed(
        "ok",
        Value::Null,
        json!({"credit_limit": null, "remaining_credits": 7}),
    );
    assert_eq!(
        format_status(&status, &[])[1],
        "Key budget: 7 credits remaining"
    );
    assert_eq!(
        parsed("weird", Value::Null, Value::Null).state,
        "unavailable"
    );
}

#[test]
fn lists_only_real_local_provider_keys() {
    let env = "SECRET__OPENAI__API_KEY=sk-x\nSECRET__MISTRAL_AI__API_KEY=IMPORTED_TO_VAULT\n# SECRET__TOGETHER__API_KEY=x\nOTHER=1\n";
    assert_eq!(local_provider_keys(env), ["SECRET__OPENAI__API_KEY"]);
}

#[test]
fn rejects_output_without_a_status_line() {
    assert_eq!(parse_status("nothing"), Err(CloudKeyError::NoStatus));
}

#[test]
fn errors_never_contain_the_key() {
    let error: Error = CloudKeyError::NotAnApiKey.into();
    assert!(!format!("{error:?} {error}").contains("sk-api-secret"));
}
