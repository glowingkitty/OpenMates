//! Web approver session against the real receiver: v2 and v3 round trips, PIN
//! alphabet, single use and fail-closed behaviour.
use super::*;

fn fields() -> PairContextFields {
    PairContextFields {
        token: "tok123".into(),
        session_id: "sess-1".into(),
        receiver_token_hash: "ab".repeat(32),
        authorizer_user_id: "user-1".into(),
        auto_logout_minutes: Some(60),
    }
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

#[test]
fn pin_uses_the_pairing_alphabet() {
    let session = ApproverSession::new(&fields(), None).unwrap();
    let pin = session.pin().unwrap();
    assert_eq!(pin.len(), 6);
    assert!(pin.bytes().all(|c| PIN_ALPHABET.contains(&c)));
}

#[test]
fn v2_exchange_opens_in_the_receiver() {
    let mut session = ApproverSession::new(&fields(), None).unwrap();
    assert_eq!(session.protocol_version(), 2);
    let context = create_pair_context(&fields()).unwrap();
    let mut receiver = PairReceiver::new(&context, session.pin().unwrap()).unwrap();
    let ke2 = session.receive_request(receiver.request()).unwrap();
    let ke3 = receiver.receive_response(&ke2).unwrap();
    session.verify_finish(&ke3).unwrap();
    let sealed = session.seal(input()).unwrap();
    assert!(sealed.seal.pq_ct.is_none());
    let bundle = receiver
        .decrypt_bundle(&sealed.seal.encrypted_bundle, &sealed.seal.iv)
        .unwrap();
    assert_eq!(bundle.protocol_version, 2);
    assert_eq!(
        hash_pair_secret(&bundle.grant_secret).unwrap(),
        sealed.grant_hash
    );
}

#[test]
fn v3_exchange_opens_in_the_receiver() {
    let offer = PairPqOffer::generate();
    let mut session = ApproverSession::new(&fields(), Some(&offer.public_key())).unwrap();
    assert_eq!(session.protocol_version(), 3);
    let context = create_pair_context(&fields()).unwrap();
    let mut receiver =
        PairReceiver::new_with_offer(&context, session.pin().unwrap(), offer).unwrap();
    let ke2 = session.receive_request(receiver.request()).unwrap();
    let ke3 = receiver.receive_response_for_version(&ke2, 3).unwrap();
    session.verify_finish(&ke3).unwrap();
    let sealed = session.seal(input()).unwrap();
    let pq_ct = sealed.seal.pq_ct.as_deref().unwrap();
    let bundle = receiver
        .decrypt_bundle_v3(&sealed.seal.encrypted_bundle, &sealed.seal.iv, pq_ct)
        .unwrap();
    assert_eq!(bundle.protocol_version, 3);
}

#[test]
fn invalid_offered_key_is_refused_not_downgraded() {
    assert!(ApproverSession::new(&fields(), Some("AAAA")).is_err());
}

#[test]
fn steps_are_single_use_and_ordered() {
    let mut session = ApproverSession::new(&fields(), None).unwrap();
    assert!(session.seal(input()).is_err());
    assert!(session.pin().is_err());
}

#[test]
fn wrong_pin_fails_and_closes_the_exchange() {
    let mut session = ApproverSession::new(&fields(), None).unwrap();
    let context = create_pair_context(&fields()).unwrap();
    let wrong = if session.pin().unwrap().starts_with('A') {
        "BBBBBB"
    } else {
        "AAAAAA"
    };
    let mut receiver = PairReceiver::new(&context, wrong).unwrap();
    let ke2 = session.receive_request(receiver.request()).unwrap();
    assert!(receiver.receive_response(&ke2).is_err());
    assert!(session.verify_finish("AAAA").is_err());
    assert!(session.pin().is_err());
}
