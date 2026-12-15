//! OMDM2/OMTK2 envelopes: round trips, binding checks and identity recovery.
use super::*;

fn identity() -> (PqIdentity, Vec<u8>) {
    let seed = xwing::generate_seed();
    let public = xwing::public_key(&seed).to_vec();
    (
        PqIdentity {
            key_id: pq_seal::key_id(&public),
            seed,
        },
        public,
    )
}

#[test]
fn direct_envelope_opens_only_for_its_team_chat_and_recipient() {
    let (me, public) = identity();
    let key = [7u8; 32];
    let env = seal_direct(&key, "team", "chat", "me", &me.key_id, &public).expect("seal");
    assert!(env.starts_with(DIRECT_PREFIX));
    assert_eq!(
        *open_direct(&env, "team", "chat", "me", &me).expect("open"),
        key
    );
    assert!(open_direct(&env, "team", "other", "me", &me).is_err());
    assert!(open_direct(&env, "other", "chat", "me", &me).is_err());
    assert!(open_direct(&env, "team", "chat", "peer", &me).is_err());
    assert!(open_direct(&env, "team", "chat", "me", &identity().0).is_err());
    assert!(seal_direct(&[0; 32], "team", "chat", "me", &me.key_id, &public).is_err());
    assert!(seal_direct(&key, "team", "chat", "me", &"0".repeat(64), &public).is_err());
}

#[test]
fn team_envelope_binds_epoch_and_member() {
    let (me, public) = identity();
    let key = [9u8; 32];
    let env = seal_team(&key, "team", 4, "me", &me.key_id, &public).expect("seal");
    assert!(env.starts_with(TEAM_PREFIX));
    assert_eq!(*open_team(&env, "team", 4, "me", &me).expect("open"), key);
    assert!(open_team(&env, "team", 5, "me", &me).is_err());
    assert!(open_team(&env, "team", 4, "peer", &me).is_err());
    assert!(open_direct(&env, "team", "4", "me", &me).is_err());
}

#[test]
fn identity_recovers_only_a_matching_seed() {
    let (key_id, public, seed) = new_pq_identity();
    let record = json!({"pq_key_id":key_id,"pq_public_key":public,"pq_algorithm":PQ_ALGORITHM});
    let recovered = pq_identity_from_plaintext(&record, Some(seed.as_bytes()))
        .expect("recover")
        .expect("enrolled");
    assert_eq!(recovered.key_id, key_id);
    let (_, _, other) = new_pq_identity();
    assert!(pq_identity_from_plaintext(&record, Some(other.as_bytes())).is_err());
    assert!(pq_identity_from_plaintext(&record, None).is_err());
    assert!(
        pq_identity_from_plaintext(&json!({}), None)
            .expect("absent")
            .is_none()
    );
    let (rid, rpk) = recipient_pq_key(&record).expect("valid").expect("present");
    assert_eq!(rid, key_id);
    assert_eq!(rpk.len(), xwing::PUBLIC_KEY_LEN);
    let mut short = record.clone();
    short["pq_public_key"] = json!("AAAA");
    assert!(recipient_pq_key(&short).is_err());
    assert!(pq_identity_from_plaintext(&record, Some(b"AAAA")).is_err());
    let mut bad = record.clone();
    bad["pq_key_id"] = json!("0".repeat(64));
    assert!(recipient_pq_key(&bad).is_err());
}

/// Timing probe for the report (run with `--ignored --nocapture`, release).
#[test]
#[ignore = "timing probe, not a correctness check"]
fn timing_probe_seal_open_and_v1() {
    let (me, public) = identity();
    let key = [5u8; 32];
    let n = 200u32;
    let start = std::time::Instant::now();
    let mut env = String::new();
    for _ in 0..n {
        env = seal_direct(&key, "t", "c", "me", &me.key_id, &public).expect("seal");
    }
    let seal = start.elapsed() / n;
    let start = std::time::Instant::now();
    for _ in 0..n {
        open_direct(&env, "t", "c", "me", &me).expect("open");
    }
    let open = start.elapsed() / n;
    let start = std::time::Instant::now();
    for _ in 0..n {
        let _ = new_pq_identity();
    }
    let keygen = start.elapsed() / n;
    println!(
        "PQ_TIMING seal={seal:?} open={open:?} keygen={keygen:?} env_len={}",
        env.len()
    );
}
