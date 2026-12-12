//! Hybrid chat-recovery envelopes open beside the classical ones and stay bound to their AAD.
use super::*;
use serde_json::json;

const CHAT: &str = "018f1111-1111-7111-8111-111111111111";
const KEY: [u8; 32] = [9u8; 32];

// contract-test: direct surface=sdks.rust assertions=chats.completion.post-quantum-recovery
#[test]
fn hybrid_payload_and_output_open_with_the_chat_key_only() {
    let pair = recovery_pq_keypair(&KEY, CHAT, 1).unwrap();
    assert_eq!(
        URL_SAFE_NO_PAD.decode(&pair.public_key).unwrap().len(),
        xwing::PUBLIC_KEY_LEN
    );
    for (classical, hybrid) in [(1u8, 3u8), (2, 4)] {
        let sealed = seal_for_test(hybrid, b"saved answer", &pair.public_key, b"aad").unwrap();
        let plain = open_recovery_any(&sealed, &KEY, CHAT, 1, b"aad", classical, 1024).unwrap();
        assert_eq!(plain.as_slice(), b"saved answer");
        assert!(open_recovery_any(&sealed, &KEY, CHAT, 1, b"other", classical, 1024).is_err());
        assert!(open_recovery_any(&sealed, &[8u8; 32], CHAT, 1, b"aad", classical, 1024).is_err());
        assert!(open_recovery_any(&sealed, &KEY, CHAT, 2, b"aad", classical, 1024).is_err());
    }
}

// contract-test: direct surface=sdks.rust assertions=chats.completion.post-quantum-recovery
#[test]
fn refuses_hybrid_envelopes_of_the_wrong_version_or_shape() {
    let pair = recovery_pq_keypair(&KEY, CHAT, 1).unwrap();
    let v4 = seal_for_test(4, b"x", &pair.public_key, b"aad").unwrap();
    // A v4 output is never accepted where a v3 payload is expected, and vice versa.
    assert!(open_recovery_any(&v4, &KEY, CHAT, 1, b"aad", 1, 1024).is_err());
    let mut extra = seal_for_test(3, b"x", &pair.public_key, b"aad").unwrap();
    extra["epk"] = json!("AAAA");
    assert!(open_recovery_any(&extra, &KEY, CHAT, 1, b"aad", 1, 1024).is_err());
    let mut short = seal_for_test(3, b"x", &pair.public_key, b"aad").unwrap();
    short["ct"] = json!(URL_SAFE_NO_PAD.encode([1u8; 32]));
    assert!(open_recovery_any(&short, &KEY, CHAT, 1, b"aad", 1, 1024).is_err());
    assert!(open_recovery_any(&json!({"v": 5}), &KEY, CHAT, 1, b"aad", 1, 1024).is_err());
}

// contract-test: direct surface=sdks.rust assertions=chats.completion.post-quantum-recovery
#[test]
fn the_seed_is_independent_of_the_classical_recovery_key() {
    let pq = recovery_pq_keypair(&KEY, CHAT, 1).unwrap();
    let classical = crate::crypto::recovery_keypair(&KEY, CHAT, 1).unwrap();
    // A quantum attacker can compute the X25519 private key from its public
    // half; the X-Wing seed must not be derivable from it.
    assert_ne!(*pq.seed, *classical.private_key);
    assert_ne!(*recovery_pq_keypair(&KEY, CHAT, 2).unwrap().seed, *pq.seed);
    assert!(recovery_pq_keypair(&KEY, CHAT, 0).is_err());
}

// contract-test: direct surface=sdks.rust assertions=chats.completion.post-quantum-recovery
#[test]
fn matches_the_server_vector() {
    let vector: serde_json::Value = serde_json::from_str(include_str!(
        "../../../tests/crypto_fixtures/chat_recovery_pq.json"
    ))
    .unwrap();
    let key: [u8; 32] = URL_SAFE_NO_PAD
        .decode(vector["chat_key"].as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap();
    let chat_id = vector["chat_id"].as_str().unwrap();
    let pair = recovery_pq_keypair(&key, chat_id, 1).unwrap();
    assert_eq!(
        pair.public_key,
        vector["recovery_pq_public_key"].as_str().unwrap()
    );
    let aad = URL_SAFE_NO_PAD
        .decode(vector["aad"].as_str().unwrap())
        .unwrap();
    let plain = open_recovery_any(&vector["envelope"], &key, chat_id, 1, &aad, 1, 1024).unwrap();
    assert_eq!(
        plain.as_slice(),
        vector["plaintext"].as_str().unwrap().as_bytes()
    );
}
