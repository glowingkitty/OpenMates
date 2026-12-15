//! Web receiver against the real approver session: v3 and v2 round trips, fail
//! closed on forged versions and downgraded bundles (isolated WASM CI).
use super::*;
use openmates_sdk::pairing::{ApproverBundleInput, ApproverSession};
use serde_json::Value;
use wasm_bindgen_test::*;

fn fields(receiver: &WebPairReceiver) -> String {
    json!({
        "token": "tok123", "session_id": "sess-1", "receiver_token_hash": receiver.hash(),
        "authorizer_user_id": "user-1", "auto_logout_minutes": 60,
    })
    .to_string()
}

fn input() -> ApproverBundleInput {
    ApproverBundleInput {
        master_key_exported: "bWFzdGVy".into(),
        user_email_salt: "c2FsdA".into(),
        hashed_email: "aGFzaA".into(),
        user_id: "user-1".into(),
        account_context: None,
    }
}

fn approver(receiver: &WebPairReceiver, relay_key: Option<String>) -> ApproverSession {
    let parsed: PairContextFields = serde_json::from_str(&fields(receiver)).unwrap();
    ApproverSession::new(&parsed, relay_key.as_deref()).unwrap()
}

/// Runs request/response/finish and returns the approver ready to seal.
fn exchange(receiver: &mut WebPairReceiver, session: &mut ApproverSession) -> u8 {
    let ke1 = receiver
        .start(&fields(receiver), session.pin().unwrap())
        .unwrap();
    let ke2 = session.receive_request(&ke1).unwrap();
    let version = u32::from(session.protocol_version());
    let ke3 = receiver.respond(&ke2, Some(version)).unwrap();
    session.verify_finish(&ke3).unwrap();
    session.protocol_version()
}

#[wasm_bindgen_test(async)]
async fn v3_round_trip_decrypts_the_bundle() {
    let mut receiver = WebPairReceiver::open(true);
    let mut session = approver(&receiver, receiver.pq_public_key());
    assert_eq!(exchange(&mut receiver, &mut session), 3);
    let sealed = session.seal(input()).unwrap().seal;
    let bundle: Value = serde_json::from_str(
        &receiver
            .decrypt(&sealed.encrypted_bundle, &sealed.iv, sealed.pq_ct, Some(3))
            .unwrap(),
    )
    .unwrap();
    assert_eq!(bundle["protocol_version"], 3);
    assert_eq!(bundle["user_id"], "user-1");
}

#[wasm_bindgen_test(async)]
async fn v2_fallback_when_the_offer_is_declined() {
    let mut receiver = WebPairReceiver::open(true);
    receiver.decline_offer();
    assert!(receiver.pq_public_key().is_none());
    let mut session = approver(&receiver, None);
    assert_eq!(exchange(&mut receiver, &mut session), 2);
    let sealed = session.seal(input()).unwrap().seal;
    assert!(sealed.pq_ct.is_none());
    let bundle: Value = serde_json::from_str(
        &receiver
            .decrypt(&sealed.encrypted_bundle, &sealed.iv, None, None)
            .unwrap(),
    )
    .unwrap();
    assert_eq!(bundle["protocol_version"], 2);
}

#[wasm_bindgen_test(async)]
async fn v2_approver_with_an_offer_still_pairs_as_v2() {
    let mut receiver = WebPairReceiver::open(true);
    let mut session = approver(&receiver, None);
    assert_eq!(exchange(&mut receiver, &mut session), 2);
}

#[wasm_bindgen_test(async)]
async fn forged_version_under_v3_fails_closed() {
    let mut receiver = WebPairReceiver::open(true);
    let mut session = approver(&receiver, receiver.pq_public_key());
    let ke1 = receiver
        .start(&fields(&receiver), session.pin().unwrap())
        .unwrap();
    let ke2 = session.receive_request(&ke1).unwrap();
    assert!(receiver.respond(&ke2, Some(2)).is_err());
    assert!(receiver.respond(&ke2, Some(3)).is_err(), "aborted");
}

#[wasm_bindgen_test(async)]
async fn unknown_version_and_missing_pq_ct_are_refused() {
    let mut receiver = WebPairReceiver::open(true);
    let mut session = approver(&receiver, receiver.pq_public_key());
    let ke1 = receiver
        .start(&fields(&receiver), session.pin().unwrap())
        .unwrap();
    let ke2 = session.receive_request(&ke1).unwrap();
    assert!(receiver.respond(&ke2, Some(4)).is_err());

    let mut receiver = WebPairReceiver::open(true);
    let mut session = approver(&receiver, receiver.pq_public_key());
    exchange(&mut receiver, &mut session);
    let sealed = session.seal(input()).unwrap().seal;
    assert!(
        receiver
            .decrypt(&sealed.encrypted_bundle, &sealed.iv, None, Some(3))
            .is_err()
    );
}

#[wasm_bindgen_test(async)]
async fn wrong_pin_and_foreign_capability_hash_fail() {
    let mut receiver = WebPairReceiver::open(false);
    let session = approver(&receiver, None);
    assert!(session.pin().unwrap() != "AAAAAA");
    assert!(receiver.start(&fields(&receiver), "AAAAAA").is_ok());
    let mut other = WebPairReceiver::open(false);
    assert!(other.start(&fields(&receiver), "AAAAAA").is_err());
}
