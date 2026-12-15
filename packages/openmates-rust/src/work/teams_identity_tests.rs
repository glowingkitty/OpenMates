// contract-test: supporting surface=sdks.rust assertions=sdk.encryption.local-only
//! Direct-chat identity enrolment: X25519 record once, X-Wing key added once.
use super::*;
use crate::work::tasks::tests::{client, mock};

#[tokio::test]
async fn direct_chat_identity_is_enrolled_once_with_a_master_key_backup() {
    // An existing X25519 identity is never replaced; only the X-Wing key is added.
    let (api, server) = mock(vec![json!({"key":{"version":1}}), json!({"key":{}})]).await;
    let mut c = client(&api);
    c.teams().ensure_direct_chat_identity().await.unwrap();
    let requests = server.await.unwrap();
    assert_eq!(requests.len(), 2);
    assert!(requests[1].starts_with("PUT /v1/account/chat-encryption-key/pq "));
    // An account that already has both keys sends nothing more.
    let enrolled = json!({"key":{"version":1,"pq_key_id":"0".repeat(64)}});
    let (api, server) = mock(vec![enrolled]).await;
    let mut c = client(&api);
    c.teams().ensure_direct_chat_identity().await.unwrap();
    assert_eq!(server.await.unwrap().len(), 1);

    let (api, server) = mock(vec![
        json!({"key":null}),
        json!({"key":{}}),
        json!({"key":{}}),
    ])
    .await;
    let mut c = client(&api);
    c.teams().ensure_direct_chat_identity().await.unwrap();
    let requests = server.await.unwrap();
    assert!(requests[1].starts_with("PUT /v1/account/chat-encryption-key "));
    let record: Value =
        serde_json::from_str(requests[1].split("\r\n\r\n").nth(1).unwrap()).unwrap();
    assert_eq!(record["algorithm"], "x25519-xsalsa20poly1305");
    let public = URL_SAFE_NO_PAD
        .decode(record["public_key"].as_str().unwrap())
        .unwrap();
    {
        use sha2::{Digest, Sha256};
        assert_eq!(record["key_id"], crypto::hex(&Sha256::digest(&public)));
    }
    let wrapped = STANDARD.encode(
        URL_SAFE_NO_PAD
            .decode(record["encrypted_private_key"].as_str().unwrap())
            .unwrap(),
    );
    let private = crypto::decrypt_combined(&wrapped, &[7; 32]).unwrap();
    let secret: [u8; 32] = URL_SAFE_NO_PAD.decode(private).unwrap().try_into().unwrap();
    let derived =
        x25519_dalek::PublicKey::from(&x25519_dalek::StaticSecret::from(secret)).to_bytes();
    assert_eq!(derived.as_slice(), public.as_slice());
    // The X-Wing seed backup opens with the master key to the enrolled key.
    assert!(requests[2].starts_with("PUT /v1/account/chat-encryption-key/pq "));
    let pq: Value = serde_json::from_str(requests[2].split("\r\n\r\n").nth(1).unwrap()).unwrap();
    let wrapped = STANDARD.encode(
        URL_SAFE_NO_PAD
            .decode(pq["pq_encrypted_seed"].as_str().unwrap())
            .unwrap(),
    );
    let plain = crypto::decrypt_combined(&wrapped, &[7; 32]).unwrap();
    let identity = crate::client::pq_identity_for_tests(&pq, plain.as_bytes());
    assert_eq!(identity, pq["pq_key_id"].as_str().unwrap());
}
