//! Pairing v3: hybrid round trip, v2 fallback, and tampering, substitution, downgrade and forged-version failures.
use super::*;
use crate::crypto::xwing;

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

fn bundle(version: u8) -> PairBundle {
    PairBundle {
        protocol_version: version,
        master_key_exported: "bWFzdGVy".into(),
        grant_secret: URL_SAFE_NO_PAD.encode([7u8; 32]),
        user_email_salt: "salt".into(),
        hashed_email: "hash".into(),
        user_id: "user-1".into(),
        account_context: None,
    }
}

/// Authorizer side of one attempt: returns (KE2, finish-closure inputs).
struct Approver {
    state: Zeroizing<String>,
    ke2: String,
    ids: OpaqueIdentifiers,
}

fn approver(ids: OpaqueIdentifiers, user: &str, ke1: &str) -> Approver {
    let setup = create_server_setup();
    let reg = start_client_registration(PIN).unwrap();
    let resp =
        create_server_registration_response(&setup, user, &reg.registration_request).unwrap();
    let record =
        finish_client_registration(PIN, &reg.client_registration_state, &resp, &ids).unwrap();
    let started = start_server_login(&setup, &record, ke1, user, &ids).unwrap();
    Approver {
        state: started.server_login_state,
        ke2: started.login_response,
        ids,
    }
}

fn v2_context() -> String {
    create_pair_context(&fields()).unwrap()
}

fn v3_ids(offer: &PairPqOffer) -> (String, OpaqueIdentifiers) {
    let ctx = create_pair_context_v3(&fields(), &offer.key_id()).unwrap();
    let ids = OpaqueIdentifiers::pairing_v3(&ctx).unwrap();
    (ctx, ids)
}

#[test]
fn v3_round_trip_between_receiver_and_authorizer_api() {
    let offer = PairPqOffer::generate();
    let (public, ctx3, ids) = (offer.public_key(), v3_ids(&offer).0, v3_ids(&offer).1);
    let mut receiver = PairReceiver::new_with_offer(&v2_context(), PIN, offer).unwrap();
    let a = approver(ids, &ctx3, receiver.request());
    let ke3 = receiver.receive_response_for_version(&a.ke2, 3).unwrap();
    let session = finish_server_login(&a.state, &ke3, &a.ids).unwrap();
    let seal = seal_pair_bundle_v3(&ctx3, &session, &public, &bundle(3)).unwrap();
    assert_eq!(
        URL_SAFE_NO_PAD.decode(&seal.pq_ct).unwrap().len(),
        xwing::CIPHERTEXT_LEN
    );
    let opened = receiver
        .decrypt_bundle_v3(&seal.encrypted_bundle, &seal.iv, &seal.pq_ct)
        .unwrap();
    assert_eq!(opened.protocol_version, 3);
    assert_eq!(opened.user_id, "user-1");
    // Single use: every secret is gone after the first attempt.
    assert!(receiver.pq.is_none() && receiver.key.is_none());
    assert!(
        receiver
            .decrypt_bundle_v3(&seal.encrypted_bundle, &seal.iv, &seal.pq_ct)
            .is_err()
    );
}

fn v3_attempt() -> (PairReceiver, String, String, PairBundleSeal) {
    let offer = PairPqOffer::generate();
    let (ctx3, ids) = v3_ids(&offer);
    let public = offer.public_key();
    let mut receiver = PairReceiver::new_with_offer(&v2_context(), PIN, offer).unwrap();
    let a = approver(ids, &ctx3, receiver.request());
    let ke3 = receiver.receive_response_for_version(&a.ke2, 3).unwrap();
    let session = finish_server_login(&a.state, &ke3, &a.ids).unwrap();
    let seal = seal_pair_bundle_v3(&ctx3, &session, &public, &bundle(3)).unwrap();
    (receiver, ctx3, public, seal)
}

#[test]
fn v2_still_works_when_the_approver_picks_v2_even_with_an_offer() {
    let offer = PairPqOffer::generate();
    let ctx = v2_context();
    let mut receiver = PairReceiver::new_with_offer(&ctx, PIN, offer).unwrap();
    let ids = OpaqueIdentifiers {
        client: format!("openmates-pair-v2/client/{ctx}"),
        server: format!("openmates-pair-v2/server/{ctx}"),
    };
    let a = approver(ids, &ctx, receiver.request());
    let ke3 = receiver.receive_response_for_version(&a.ke2, 2).unwrap();
    assert!(
        receiver.pq.is_none(),
        "unused X-Wing seed is dropped for v2"
    );
    let session = finish_server_login(&a.state, &ke3, &a.ids).unwrap();
    let raw = crypto::decode_url(&session, 64).unwrap();
    let key = crypto::hkdf_sha256(
        &raw,
        &Sha256::digest(ctx.as_bytes()),
        b"openmates-pair-v2/bundle",
    )
    .unwrap();
    let iv = [3u8; 12];
    let sealed = crypto::encrypt_aead(
        &serde_json::to_vec(&bundle(2)).unwrap(),
        &key,
        &iv,
        ctx.as_bytes(),
    )
    .unwrap();
    let opened = receiver
        .decrypt_bundle(&URL_SAFE_NO_PAD.encode(sealed), &URL_SAFE_NO_PAD.encode(iv))
        .unwrap();
    assert_eq!(opened.protocol_version, 2);
}

#[test]
fn tampered_pq_ciphertext_fails() {
    let (mut receiver, _, _, seal) = v3_attempt();
    let mut ct = URL_SAFE_NO_PAD.decode(&seal.pq_ct).unwrap();
    ct[5] ^= 1;
    assert!(
        receiver
            .decrypt_bundle_v3(
                &seal.encrypted_bundle,
                &seal.iv,
                &URL_SAFE_NO_PAD.encode(ct)
            )
            .is_err()
    );
}

#[test]
fn truncated_or_noncanonical_pq_ciphertext_fails() {
    let (mut receiver, _, _, seal) = v3_attempt();
    let ct = URL_SAFE_NO_PAD.decode(&seal.pq_ct).unwrap();
    assert!(
        receiver
            .decrypt_bundle_v3(
                &seal.encrypted_bundle,
                &seal.iv,
                &URL_SAFE_NO_PAD.encode(&ct[..1119])
            )
            .is_err()
    );
}

#[test]
fn wrong_public_key_is_rejected_by_the_key_id_binding() {
    let offer = PairPqOffer::generate();
    let (ctx3, _) = v3_ids(&offer);
    let other = PairPqOffer::generate();
    let session = URL_SAFE_NO_PAD.encode([9u8; 64]);
    assert!(seal_pair_bundle_v3(&ctx3, &session, &other.public_key(), &bundle(3)).is_err());
    assert!(pair_pq_key_id(&other.public_key()).unwrap() != offer.key_id());
}

#[test]
fn substituted_key_id_breaks_the_opaque_login() {
    let offer = PairPqOffer::generate();
    let mut receiver = PairReceiver::new_with_offer(&v2_context(), PIN, offer).unwrap();
    let attacker = PairPqOffer::generate();
    let (ctx3, ids) = v3_ids(&attacker);
    let a = approver(ids, &ctx3, receiver.request());
    assert!(receiver.receive_response_for_version(&a.ke2, 3).is_err());
    assert!(receiver.pq.is_none());
}

#[test]
fn downgraded_v2_bundle_inside_a_v3_envelope_is_refused() {
    let offer = PairPqOffer::generate();
    let (ctx3, _) = v3_ids(&offer);
    let session = URL_SAFE_NO_PAD.encode([9u8; 64]);
    assert!(seal_pair_bundle_v3(&ctx3, &session, &offer.public_key(), &bundle(2)).is_err());
}

#[test]
fn receiver_refuses_a_v3_envelope_whose_bundle_claims_v2() {
    let offer = PairPqOffer::generate();
    let (ctx3, ids) = v3_ids(&offer);
    let public = offer.public_key();
    let mut receiver = PairReceiver::new_with_offer(&v2_context(), PIN, offer).unwrap();
    let a = approver(ids, &ctx3, receiver.request());
    let ke3 = receiver.receive_response_for_version(&a.ke2, 3).unwrap();
    let session = finish_server_login(&a.state, &ke3, &a.ids).unwrap();
    let raw = crypto::decode_url(&session, 64).unwrap();
    let pk = URL_SAFE_NO_PAD.decode(public).unwrap();
    let (ss, ct) = xwing::encapsulate(&pk).unwrap();
    let key = v3::bundle_key_v3(&ctx3, &raw, &ss, &ct).unwrap();
    let iv = [4u8; 12];
    let sealed = crypto::encrypt_aead(
        &serde_json::to_vec(&bundle(2)).unwrap(),
        &key,
        &iv,
        ctx3.as_bytes(),
    )
    .unwrap();
    assert!(
        receiver
            .decrypt_bundle_v3(
                &URL_SAFE_NO_PAD.encode(sealed),
                &URL_SAFE_NO_PAD.encode(iv),
                &URL_SAFE_NO_PAD.encode(ct)
            )
            .is_err()
    );
}

#[test]
fn forged_or_unsupported_versions_fail() {
    // Approver used v2 identities but the relay claims v3: OPAQUE fails.
    let offer = PairPqOffer::generate();
    let ctx = v2_context();
    let mut receiver = PairReceiver::new_with_offer(&ctx, PIN, offer).unwrap();
    let ids = OpaqueIdentifiers {
        client: format!("openmates-pair-v2/client/{ctx}"),
        server: format!("openmates-pair-v2/server/{ctx}"),
    };
    let a = approver(ids, &ctx, receiver.request());
    assert!(receiver.receive_response_for_version(&a.ke2, 3).is_err());
    // v3 without an offer, and an unknown version, are refused outright.
    let mut plain = PairReceiver::new(&ctx, PIN).unwrap();
    assert!(plain.receive_response_for_version("AAAA", 3).is_err());
    let mut other = PairReceiver::new_with_offer(&ctx, PIN, PairPqOffer::generate()).unwrap();
    assert!(other.receive_response_for_version("AAAA", 4).is_err());
}

#[test]
fn v2_bundle_path_is_closed_after_v3_was_negotiated() {
    let (mut receiver, _, _, seal) = v3_attempt();
    assert!(
        receiver
            .decrypt_bundle(&seal.encrypted_bundle, &seal.iv)
            .is_err()
    );
}

#[test]
fn v3_decrypt_is_refused_when_v2_was_negotiated() {
    let ctx = v2_context();
    let mut receiver = PairReceiver::new_with_offer(&ctx, PIN, PairPqOffer::generate()).unwrap();
    let ids = OpaqueIdentifiers {
        client: format!("openmates-pair-v2/client/{ctx}"),
        server: format!("openmates-pair-v2/server/{ctx}"),
    };
    let a = approver(ids, &ctx, receiver.request());
    receiver.receive_response_for_version(&a.ke2, 2).unwrap();
    assert!(receiver.decrypt_bundle_v3("AAAA", "AAAA", "AAAA").is_err());
}

#[test]
fn context_v3_is_strict_and_binds_the_key_id() {
    let offer = PairPqOffer::generate();
    let ctx = create_pair_context_v3(&fields(), &offer.key_id()).unwrap();
    assert!(ctx.starts_with("[\"openmates-pair\",3,\"ABCDEF\""));
    assert_eq!(v3::validate_context_v3(&ctx).unwrap().1, offer.key_id());
    assert!(create_pair_context_v3(&fields(), "ABC").is_err());
    assert!(create_pair_context_v3(&fields(), &"A".repeat(64)).is_err());
    assert!(v3::validate_context_v3(&ctx.replace("3,", "2,")).is_err());
    assert!(v3::validate_context_v3(&ctx.replace(",\"", ", \"")).is_err());
    assert!(v3::validate_context_v3(&v2_context()).is_err());
    assert!(OpaqueIdentifiers::pairing_v3("x").is_err());
}

#[test]
fn offer_exposes_a_1216_byte_public_key_and_matching_id() {
    let offer = PairPqOffer::generate();
    assert_eq!(
        URL_SAFE_NO_PAD.decode(offer.public_key()).unwrap().len(),
        xwing::PUBLIC_KEY_LEN
    );
    assert_eq!(pair_pq_key_id(&offer.public_key()).unwrap(), offer.key_id());
    assert!(pair_pq_key_id("AAAA").is_err());
}
