//! Supporting checks for the encrypted Watch turn journal.
use super::*;

#[test]
fn restored_prepared_record_preserves_the_original_ids_and_ciphertext() {
    let turn = PreparedHttpTurn {
        chat_id: "00000000-0000-4000-8000-000000000001".into(),
        turn_id: "00000000-0000-4000-8000-000000000002".into(),
        message_id: "00000000-0000-4000-8000-000000000003".into(),
        body: Plain::new(json!({
            "turn_id": "00000000-0000-4000-8000-000000000002",
            "encrypted_content": "ciphertext",
            "message": {
                "message_id": "00000000-0000-4000-8000-000000000003",
                "content": "synthetic input text",
            },
        })),
    };
    let record = pending_record(&turn, true, 12, "fixture-digest", "fixture-scope");
    let ciphertext = encode_record(&record, &[7; 32]).unwrap();
    assert!(!ciphertext.contains("synthetic input text"));
    assert!(matches!(
        decode_record(&ciphertext, &[8; 32]),
        Err(Error::Crypto)
    ));
    let mut decoded = decode_record(&ciphertext, &[7; 32]).unwrap();
    assert_eq!(decoded["editor_revision"], 12);
    assert_eq!(decoded["scope"], "fixture-scope");
    let recovered = read_prepared(&mut decoded).unwrap();
    assert_eq!(recovered.chat_id, turn.chat_id);
    assert_eq!(recovered.turn_id, turn.turn_id);
    assert_eq!(recovered.message_id, turn.message_id);
    assert_eq!(*recovered.body, *turn.body);
}
