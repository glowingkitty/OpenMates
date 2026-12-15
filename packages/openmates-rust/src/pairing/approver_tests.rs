//! Approver entry point: v3 when a key is offered, v2 otherwise (byte-compatible
//! with the original native derivation), and no silent downgrade on a bad key.
use super::*;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};

const PIN: &str = "W3P4KQ";

fn fields() -> PairContextFields {
    PairContextFields {
        token: "ABCDEF".into(),
        session_id: "session-1".into(),
        receiver_token_hash: "a".repeat(64),
        authorizer_user_id: "user-1".into(),
        auto_logout_minutes: Some(60),
    }
}

fn bundle() -> PairBundle {
    PairBundle {
        protocol_version: 0,
        master_key_exported: "bWFzdGVy".into(),
        grant_secret: URL_SAFE_NO_PAD.encode([7u8; 32]),
        user_email_salt: "salt".into(),
        hashed_email: "hash".into(),
        user_id: "user-1".into(),
        account_context: None,
    }
}

fn login(
    receiver: &mut PairReceiver,
    approver: &ApproverPairing,
    version: u8,
) -> Zeroizing<String> {
    let ids = approver.identifiers().unwrap();
    let setup = create_server_setup();
    let reg = start_client_registration(PIN).unwrap();
    let user = approver.context();
    let resp =
        create_server_registration_response(&setup, user, &reg.registration_request).unwrap();
    let record =
        finish_client_registration(PIN, &reg.client_registration_state, &resp, &ids).unwrap();
    let started = start_server_login(&setup, &record, receiver.request(), user, &ids).unwrap();
    let ke3 = receiver
        .receive_response_for_version(&started.login_response, version)
        .unwrap();
    finish_server_login(&started.server_login_state, &ke3, &ids).unwrap()
}

#[test]
fn offered_key_selects_v3_and_receiver_opens_it() {
    let offer = PairPqOffer::generate();
    let approver = ApproverPairing::new(&fields(), Some(&offer.public_key())).unwrap();
    assert_eq!(approver.protocol_version(), 3);
    let mut receiver =
        PairReceiver::new_with_offer(&create_pair_context(&fields()).unwrap(), PIN, offer).unwrap();
    let session = login(&mut receiver, &approver, 3);
    let seal = approver.seal_bundle(&session, bundle()).unwrap();
    assert_eq!(seal.protocol_version, 3);
    let pq_ct = seal.pq_ct.expect("v3 carries pq_ct");
    let opened = receiver
        .decrypt_bundle_v3(&seal.encrypted_bundle, &seal.iv, &pq_ct)
        .unwrap();
    assert_eq!(opened.protocol_version, 3);
}

#[test]
fn no_key_selects_v2_and_receiver_opens_it() {
    let approver = ApproverPairing::new(&fields(), None).unwrap();
    assert_eq!(approver.protocol_version(), 2);
    assert_eq!(approver.context(), create_pair_context(&fields()).unwrap());
    let mut receiver = PairReceiver::new(approver.context(), PIN).unwrap();
    let session = login(&mut receiver, &approver, 2);
    let seal = approver.seal_bundle(&session, bundle()).unwrap();
    assert!(seal.pq_ct.is_none() && seal.protocol_version == 2);
    let opened = receiver
        .decrypt_bundle(&seal.encrypted_bundle, &seal.iv)
        .unwrap();
    assert_eq!(opened.protocol_version, 2);
}

/// Vector computed independently from the original Swift derivation
/// (HKDF-SHA256, salt SHA-256(ctx), info `openmates-pair-v2/bundle`, AES-GCM,
/// AAD ctx, ciphertext||tag), session key bytes 0..63 and iv bytes 0..11.
#[test]
fn v2_seal_is_byte_compatible_with_the_previous_swift_derivation() {
    let approver = ApproverPairing::new(&fields(), None).unwrap();
    let session = URL_SAFE_NO_PAD.encode((0u8..64).collect::<Vec<_>>());
    let mut b = bundle();
    b.protocol_version = 2;
    let iv: [u8; 12] = std::array::from_fn(|i| i as u8);
    let seal = approver.seal_v2(&session, &b, &iv).unwrap();
    assert_eq!(seal.iv, URL_SAFE_NO_PAD.encode(iv));
    assert_eq!(
        seal.encrypted_bundle,
        "udD9f4ZoDKcl6QHPvqsCZYYMLg7SxLgXM2PVlE4tMiByTOg0U8hqeE-EVHWA4a7YPm8VtttN6BHUPsyMBOtLXe9YYG75qhiE1o4FWycvdQdMSTELjlRcHSCPYrsuvKhf2US3BAwzB7Co7Bqsjcr905H1HPsFXF-3UD9fyfBl9toNj-roX9CYEJ49FZHODrI5s4f0JgZ9hC6WcK8r5xUnwSRaFI0tHgyIknUZmFyPNVm5NOfT0GEgCISsexvA5teMSaxKBTeJ"
    );
}

#[test]
fn malformed_offered_key_is_an_error_not_a_downgrade() {
    assert!(ApproverPairing::new(&fields(), Some("AAAA")).is_err());
    assert!(ApproverPairing::new(&fields(), Some("")).is_err());
}

#[test]
fn foreign_user_bundle_and_short_session_key_are_rejected() {
    let approver = ApproverPairing::new(&fields(), None).unwrap();
    let session = URL_SAFE_NO_PAD.encode([1u8; 64]);
    let mut other = bundle();
    other.user_id = "user-2".into();
    assert!(approver.seal_bundle(&session, other).is_err());
    let short = URL_SAFE_NO_PAD.encode([1u8; 32]);
    assert!(approver.seal_bundle(&short, bundle()).is_err());
}

#[test]
fn restore_round_trips_and_rejects_mismatched_key_or_context() {
    let offer = PairPqOffer::generate();
    let key = offer.public_key();
    let v3 = ApproverPairing::new(&fields(), Some(&key)).unwrap();
    assert_eq!(
        ApproverPairing::restore(v3.context(), Some(&key)).unwrap(),
        v3
    );
    let other = PairPqOffer::generate().public_key();
    assert!(ApproverPairing::restore(v3.context(), Some(&other)).is_err());
    assert!(ApproverPairing::restore(v3.context(), None).is_err());
    let v2 = ApproverPairing::new(&fields(), None).unwrap();
    assert_eq!(ApproverPairing::restore(v2.context(), None).unwrap(), v2);
    assert!(ApproverPairing::restore(v2.context(), Some(&key)).is_err());
}
