//! The checks of one local agent message that need no database.

use super::*;

const NOW: u64 = 1_800_000_000;

fn cipher(mark: &[u8; 4], text: u8) -> String {
    let mut bytes = b"OM".to_vec();
    bytes.extend_from_slice(mark);
    bytes.extend_from_slice(&[text; 40]);
    STANDARD.encode(bytes)
}

fn answer() -> Message {
    Message {
        chat_id: "aaaaaaaa-0000-4000-8000-000000000001".into(),
        message_id: "local-agent-answer-1".into(),
        role: Role::Assistant,
        encrypted_content: cipher(b"\x01\x02\x03\xff", 7),
        encrypted_category: None,
        encrypted_model_name: Some(cipher(b"\x01\x02\x03\xff", 8)),
        encrypted_sender_name: None,
        user_message_id: Some("local-agent-question-1".into()),
        created_at: 1_799_999_999,
        revision: 1,
    }
}

// contract-test: supporting surface=rest_api assertions=projects.local-agents.regular-chat
#[test]
fn a_good_message_gives_the_mark_of_its_key() {
    assert_eq!(validate(&answer(), NOW), Ok(Some("010203ff".into())));
    let older = Message {
        encrypted_content: STANDARD.encode([9_u8; 40]),
        encrypted_model_name: None,
        ..answer()
    };
    assert_eq!(validate(&older, NOW), Ok(None));
}

// contract-test: supporting surface=rest_api assertions=projects.local-agents.regular-chat
#[test]
fn a_message_of_another_path_or_with_a_wrong_shape_is_refused() {
    let wrong = [
        Message {
            message_id: "5f0c0d0e-1111-2222-3333-444455556666".into(),
            ..answer()
        },
        Message {
            chat_id: "chat-1".into(),
            ..answer()
        },
        Message {
            role: Role::User,
            ..answer()
        },
        Message {
            created_at: 1_800_000_301,
            ..answer()
        },
        Message {
            created_at: 0,
            ..answer()
        },
        Message {
            revision: 0,
            ..answer()
        },
        Message {
            revision: 65,
            ..answer()
        },
    ];
    for message in wrong {
        assert_eq!(validate(&message, NOW), Err(INVALID));
    }
}

// contract-test: supporting surface=rest_api assertions=projects.local-agents.regular-chat
#[test]
fn readable_text_and_mixed_keys_are_refused() {
    for text in ["plain secret", "", "vault:v1:abcd", "aGVsbG8="] {
        let message = Message {
            encrypted_content: text.into(),
            ..answer()
        };
        assert_eq!(validate(&message, NOW), Err(INVALID_CIPHERTEXT));
    }
    let mixed = Message {
        encrypted_model_name: Some(cipher(b"abcd", 8)),
        ..answer()
    };
    assert_eq!(validate(&mixed, NOW), Err("chat_key_mismatch"));
    let named = json!({"owner_hash": "0", "message": {"content": "secret"}});
    assert!(serde_json::from_value::<Request>(named).is_err());
}
