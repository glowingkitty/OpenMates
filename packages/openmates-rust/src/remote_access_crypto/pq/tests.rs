//! Hybrid remote-access handshake: round trip, forgery, stripping and the window.
use super::super::*;
use super::*;

const NOW: i64 = 1_800_000_000;
const AFTER: i64 = CLASSICAL_ACCEPTED_UNTIL;

fn identity() -> Identity {
    Identity {
        owner_id: "owner".into(),
        context_type: None,
        context_id: None,
        project_id: "project".into(),
        source_id: "source".into(),
        source_session_id: "session".into(),
        requesting_client_id: "client".into(),
        host_member_id: None,
        host_device_id: None,
        requester_member_id: None,
        requester_device_id: None,
        key_epoch: 1,
    }
}

fn pair(key: &[u8; 32]) -> (HandshakeState, HandshakeState) {
    (
        HandshakeState::new(key, identity(), Role::Requester).unwrap(),
        HandshakeState::new(key, identity(), Role::Source).unwrap(),
    )
}

// contract-test: direct surface=sdks.rust assertions=projects.remote-access.post-quantum-handshake
#[test]
fn hybrid_round_trip_opens_both_directions_and_differs_from_classical() {
    let key = [7u8; 32];
    let (requester, source) = pair(&key);
    let offer = requester.post_quantum_offer().unwrap();
    let wire = serde_json::to_vec(&offer.offer()).unwrap();
    let offer_in = PqOffer::from_json(&wire).unwrap();
    let requester_hs = requester.handshake();
    let source_hs = source.handshake();
    let (mut source_session, answer) = source.finish_hybrid(&requester_hs, &offer_in).unwrap();
    let answer_in = PqAnswer::from_json(&serde_json::to_vec(&answer).unwrap()).unwrap();
    let mut requester_session = requester
        .finish_requester(&source_hs, offer, Some(&answer_in), NOW)
        .unwrap();
    assert_eq!(*requester_session.key, *source_session.key);
    let request = requester_session.seal("req-1", b"list files").unwrap();
    assert_eq!(
        &*source_session.open("req-1", &request).unwrap(),
        b"list files"
    );
    let result = source_session.seal("req-1", b"a.txt").unwrap();
    assert_eq!(
        &*requester_session.open("req-1", &result).unwrap(),
        b"a.txt"
    );
}

// contract-test: direct surface=sdks.rust assertions=projects.remote-access.post-quantum-handshake
#[test]
fn stripped_answer_never_downgrades_silently() {
    let key = [8u8; 32];
    let (requester, source) = pair(&key);
    let offer = requester.post_quantum_offer().unwrap();
    let (requester_hs, source_hs) = (requester.handshake(), source.handshake());
    let (mut source_session, _answer) =
        source.finish_hybrid(&requester_hs, &offer.offer()).unwrap();
    // The relay drops `source_pq`: the requester falls back to the classical key
    // inside the window, but cannot open what the hybrid source sealed.
    let mut requester_session = requester
        .finish_requester(&source_hs, offer, None, NOW)
        .unwrap();
    let result = source_session.seal("req-2", b"secret").unwrap();
    assert!(requester_session.open("req-2", &result).is_err());
}

// contract-test: direct surface=sdks.rust assertions=projects.remote-access.post-quantum-handshake
#[test]
fn forged_offer_or_answer_is_refused() {
    let key = [9u8; 32];
    let (requester, source) = pair(&key);
    let offer = requester.post_quantum_offer().unwrap();
    let requester_hs = requester.handshake();
    let other = HandshakeState::new(&[1u8; 32], identity(), Role::Requester).unwrap();
    let foreign = other.post_quantum_offer().unwrap().offer();
    assert!(source.finish_hybrid(&requester_hs, &foreign).is_err());

    let (requester, source) = pair(&key);
    let offer2 = requester.post_quantum_offer().unwrap();
    let (requester_hs, source_hs) = (requester.handshake(), source.handshake());
    let (_session, mut answer) = source
        .finish_hybrid(&requester_hs, &offer2.offer())
        .unwrap();
    let mut tag = URL_SAFE_NO_PAD.decode(&answer.authentication_tag).unwrap();
    tag[0] ^= 1;
    answer.authentication_tag = URL_SAFE_NO_PAD.encode(tag);
    assert!(
        requester
            .finish_requester(&source_hs, offer2, Some(&answer), NOW)
            .is_err()
    );
    drop(offer);
}

// contract-test: direct surface=sdks.rust assertions=projects.remote-access.post-quantum-handshake
#[test]
fn offer_is_bound_to_its_classical_handshake() {
    let key = [5u8; 32];
    let (requester, source) = pair(&key);
    let offer = requester.post_quantum_offer().unwrap();
    let swapped = HandshakeState::new(&key, identity(), Role::Requester)
        .unwrap()
        .handshake();
    assert!(source.finish_hybrid(&swapped, &offer.offer()).is_err());
}

// contract-test: direct surface=sdks.rust assertions=projects.remote-access.post-quantum-handshake
#[test]
fn classical_answer_is_refused_after_the_window() {
    let key = [6u8; 32];
    let (requester, source) = pair(&key);
    let offer = requester.post_quantum_offer().unwrap();
    let source_hs = source.handshake();
    assert!(
        requester
            .finish_requester(&source_hs, offer, None, AFTER)
            .is_err()
    );
    assert!(classical_allowed(NOW) && !classical_allowed(AFTER));
}

// contract-test: direct surface=sdks.rust assertions=projects.remote-access.post-quantum-handshake
#[test]
fn only_a_requester_offers_and_only_a_source_answers() {
    let key = [4u8; 32];
    let (requester, source) = pair(&key);
    assert!(source.post_quantum_offer().is_err());
    let offer = requester.post_quantum_offer().unwrap();
    let requester_hs = requester.handshake();
    assert!(
        requester
            .finish_hybrid(&requester_hs, &offer.offer())
            .is_err()
    );
}

// contract-test: direct surface=sdks.rust assertions=projects.remote-access.post-quantum-handshake
#[test]
fn oversized_or_wrong_version_wire_objects_are_rejected() {
    assert!(PqOffer::from_json(&vec![b' '; 5000]).is_err());
    let key = [3u8; 32];
    let (requester, _) = pair(&key);
    let mut offer = requester.post_quantum_offer().unwrap().offer();
    offer.version = 2;
    assert!(PqOffer::from_json(&serde_json::to_vec(&offer).unwrap()).is_err());
}
