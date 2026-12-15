//! Whole Direct-chat and Team-rotation flows, before (OMDM1/OMTK1 sealed box)
//! against after (OMDM2/OMTK2 X-Wing), as paired, interleaved runs in one
//! process. Each flow runs everything the user-facing step does in the core:
//! identity creation, envelope sealing, opening, then the first message
//! encrypted and decrypted under the chat key. Run the `direct_pq_flow_bench`
//! tests with `--nocapture` and read the `PQ_FLOW` lines. No network (the E2E
//! timings cover round trips).
use super::*;
use crypto_box::{
    PublicKey, SalsaBox, SecretKey,
    aead::{Aead, AeadCore, OsRng},
};
use std::time::{Duration, Instant};

const PAIRS: usize = 12;
const BATCH: usize = 20;
const MEMBERS: usize = 50;
const BUDGET: Duration = Duration::from_millis(50);

fn message_round(key: &[u8; 32]) {
    let sealed = crate::crypto::chat_key_policy::encrypt_chat_content(b"Hello, first message", key)
        .expect("encrypt");
    let _ = crate::crypto::chat_key_policy::decrypt_chat_content(&sealed, key);
}

/// One v1 sealed box seal, the primitive OMDM1/OMTK1 use.
fn v1_seal(public: &PublicKey, payload: &[u8]) -> (PublicKey, crypto_box::Nonce, Vec<u8>) {
    let ephemeral = SecretKey::generate(&mut OsRng);
    let nonce = SalsaBox::generate_nonce(&mut OsRng);
    let sealed = SalsaBox::new(public, &ephemeral)
        .encrypt(&nonce, payload)
        .expect("seal");
    (ephemeral.public_key(), nonce, sealed)
}

fn v1_round(secret: &SecretKey, payload: &[u8]) {
    let (ephemeral, nonce, sealed) = v1_seal(&secret.public_key(), payload);
    SalsaBox::new(&ephemeral, secret)
        .decrypt(&nonce, sealed.as_slice())
        .expect("open");
}

fn direct_v1() {
    v1_round(&SecretKey::generate(&mut OsRng), &[7u8; 160]);
    message_round(&[5u8; 32]);
}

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

fn direct_v2() {
    let (me, public) = identity();
    let env = seal_direct(&[5u8; 32], "t", "c", "me", &me.key_id, &public).expect("seal");
    open_direct(&env, "t", "c", "me", &me).expect("open");
    message_round(&[5u8; 32]);
}

fn rotation_v1() {
    let secret = SecretKey::generate(&mut OsRng);
    let public = secret.public_key();
    for _ in 0..MEMBERS {
        v1_seal(&public, &[9u8; 160]);
    }
    v1_round(&secret, &[9u8; 160]);
}

fn rotation_v2() {
    let (me, public) = identity();
    let mut last = String::new();
    for _ in 0..MEMBERS {
        last = seal_team(&[9u8; 32], "t", 4, "me", &me.key_id, &public).expect("seal");
    }
    open_team(&last, "t", 4, "me", &me).expect("claim");
}

fn median(values: &mut [Duration]) -> Duration {
    values.sort();
    values[values.len() / 2]
}

fn paired(label: &str, before: fn(), after: fn()) {
    let time = |f: fn()| {
        let start = Instant::now();
        for _ in 0..BATCH {
            f();
        }
        start.elapsed() / BATCH as u32
    };
    let (mut b, mut a, mut d) = (Vec::new(), Vec::new(), Vec::new());
    for pair in 0..PAIRS {
        let (x, y) = if pair % 2 == 0 {
            let x = time(before);
            (x, time(after))
        } else {
            let y = time(after);
            (time(before), y)
        };
        b.push(x);
        a.push(y);
        d.push(y.saturating_sub(x));
    }
    let added = median(&mut d);
    println!(
        "PQ_FLOW {label} pairs={PAIRS} before_median={:?} after_median={:?} added_median={added:?}",
        median(&mut b),
        median(&mut a)
    );
    assert!(added < BUDGET, "{label} adds {added:?}");
}

#[test]
fn direct_pq_flow_bench_direct_chat_open_and_first_message() {
    paired(
        "direct_chat_create_open_first_message",
        direct_v1,
        direct_v2,
    );
}

#[test]
fn direct_pq_flow_bench_team_rotation_seal_all_and_claim() {
    paired(
        "team_rotation_50_members_seal_and_claim",
        rotation_v1,
        rotation_v2,
    );
}
