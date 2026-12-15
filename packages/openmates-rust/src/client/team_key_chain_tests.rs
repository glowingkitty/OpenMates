//! Team chats older than a key rotation open with the previous-key chain.
use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};

fn client(team: Option<&str>) -> Client {
    Client::new(
        "https://api.example.com",
        Some(Session {
            api_url: "https://api.example.com".into(),
            session_id: "session".into(),
            cookies: BTreeMap::new(),
            ws_token: Some("token".into()),
            master_key: zeroize::Zeroizing::new([7; 32]),
            hashed_email: "owner".into(),
            user_email_salt: String::new(),
            email_encryption_key: None,
            created_at: 1,
            paired_session_expires_at: None,
            active_team_id: team.map(str::to_owned),
        }),
    )
    .unwrap()
}

fn team_wrapper(chat: &str, epoch: u64, chat_key: &[u8; 32], team_key: &[u8; 32]) -> Value {
    json!({"key_type":"team","hashed_team_id":sha256("team-a"),"hashed_chat_id":sha256(chat),
        "team_key_epoch":epoch,"encrypted_chat_key":crypto::encrypt_bytes(chat_key, team_key).unwrap()})
}

/// The rotation's chain shape: `[{epoch, key}]` encrypted under the new key.
fn chain_of(old_team: &[u8; 32], new_team: &[u8; 32]) -> String {
    let chain = json!([{"epoch":1,"key":STANDARD.encode(old_team)}]);
    crate::work::legacy_encrypt(&serde_json::to_vec(&chain).unwrap(), new_team).unwrap()
}

// contract-test: supporting surface=sdks.rust assertions=teams.membership.role-gated
#[test]
fn chat_from_before_a_rotation_opens_with_the_chain_key_of_its_epoch() {
    let (old_team, new_team) = ([1u8; 32], [2u8; 32]);
    let mut c = client(Some("team-a"));
    c.wrappers.push(team_wrapper("old", 1, &[8; 32], &old_team));
    c.wrappers.push(team_wrapper("new", 2, &[9; 32], &new_team));
    // Before the chain is loaded the old chat does not open with the new key.
    assert!(c.chat_key(&json!({"id":"old"}), &new_team).is_err());
    let chain = chain_of(&old_team, &new_team);
    c.remember_team_chain(
        "team-a",
        &json!({"encrypted_previous_team_keys":chain}),
        &new_team,
    )
    .unwrap();
    assert!(c.team_chain_loaded("team-a"));
    assert_eq!(
        *c.chat_key(&json!({"id":"old"}), &new_team).unwrap(),
        [8; 32]
    );
    assert_eq!(
        *c.chat_key(&json!({"id":"new"}), &new_team).unwrap(),
        [9; 32]
    );
}

// contract-test: supporting surface=sdks.rust assertions=teams.membership.role-gated
#[test]
fn chain_of_another_team_or_a_wrong_key_is_never_used() {
    let (old_team, new_team) = ([1u8; 32], [2u8; 32]);
    let mut c = client(Some("team-a"));
    c.wrappers.push(team_wrapper("old", 1, &[8; 32], &old_team));
    let chain = chain_of(&old_team, &new_team);
    // A chain that does not authenticate under the current key is an error.
    assert!(
        c.remember_team_chain(
            "team-a",
            &json!({"encrypted_previous_team_keys":chain}),
            &[3; 32]
        )
        .is_err()
    );
    c.remember_team_chain(
        "team-b",
        &json!({"encrypted_previous_team_keys":chain}),
        &new_team,
    )
    .unwrap();
    assert!(!c.team_chain_loaded("team-a"));
    assert!(c.chat_key(&json!({"id":"old"}), &new_team).is_err());
}
