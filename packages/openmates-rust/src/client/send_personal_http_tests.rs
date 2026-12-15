//! Contract checks for projecting the canonical private turn onto HTTPS.
use super::*;

#[test]
fn http_body_carries_ciphertext_and_scoped_receipt() {
    let wire = json!({
        "turn_id":"turn", "privacy_receipt_id":"receipt", "privacy_generation":"generation",
        "expected_messages_v":1, "chat_key_version":1,
        "encrypted_chat_key":"wrapped", "recovery_public_key":"public-key",
        "encrypted_user_message":{
            "encrypted_content":"ciphertext", "encrypted_sender_name":"sender-cipher",
            "encrypted_pii_mappings":"mapping-cipher",
        },
        "inference_request":{
            "message":{"message_id":"message","role":"user","content":"safe to send","created_at":2},
            "message_history":[{"message_id":"earlier","role":"system","content":"prior state","created_at":1}],
        },
    });
    let body = http_admission_body(&wire).expect("canonical text wire projects to HTTP");
    assert_eq!(body["privacy_receipt_id"], "receipt");
    assert_eq!(body["privacy_generation"], "generation");
    assert_eq!(body["message"]["content"], "safe to send");
    assert_eq!(body["encrypted_content"], "ciphertext");
    assert_eq!(body["encrypted_sender_name"], "sender-cipher");
    assert_eq!(body["encrypted_pii_mappings"], "mapping-cipher");
    assert_eq!(body["history"][0]["role"], "system");
    let mut scoped = wire;
    scoped["inference_request"]["client_context_pending"] = json!(true);
    assert!(matches!(
        http_admission_body(&scoped),
        Err(Error::Invalid(_))
    ));
}

#[test]
fn http_projection_rejects_noncanonical_message_identity() {
    let message = json!({"role":"user","content":"hello","created_at":1});
    assert!(matches!(project_message(&message), Err(Error::Protocol)));
}

#[test]
fn retry_renews_only_the_receipt_for_the_same_turn_and_generation() {
    let mut body = Plain::new(json!({
        "turn_id":"turn", "privacy_receipt_id":"first", "privacy_generation":"generation",
        "encrypted_content":"original-ciphertext",
        "message":{"message_id":"message","role":"user","content":"safe to send","created_at":2},
    }));
    let mut snapshot = json!({
        "success":true,"unchanged":false,"turn_id":"turn",
        "privacy_generation":"changed","receipt_id":"second",
    });
    let original = Plain::new((*body).clone());
    assert!(matches!(
        renew_privacy_receipt(&mut body, "turn", snapshot.clone()),
        Err(Error::Conflict)
    ));
    assert_eq!(*body, *original);

    snapshot["privacy_generation"] = json!("generation");
    snapshot["turn_id"] = json!("other-turn");
    assert!(matches!(
        renew_privacy_receipt(&mut body, "turn", snapshot.clone()),
        Err(Error::Protocol)
    ));
    assert_eq!(*body, *original);

    snapshot["turn_id"] = json!("turn");
    renew_privacy_receipt(&mut body, "turn", snapshot).expect("same turn and privacy generation");
    assert_eq!(body["privacy_receipt_id"], "second");
    body["privacy_receipt_id"] = json!("first");
    assert_eq!(*body, *original);
}
