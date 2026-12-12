//! X-Wing hybrid KEM (X25519 + ML-KEM-768), byte-exact to
//! draft-connolly-cfrg-xwing-kem-11. The one post-quantum building block of the
//! client core: OMDM2/OMTK2 envelopes, identity v2 and pairing v3 all use it,
//! on every shell (native, wasm, Apple through UniFFI). The shared secret stays
//! secret as long as EITHER X25519 or ML-KEM-768 holds (plan post-quantum-hybrid
//! D-1). Proven by the draft's Appendix C vectors (`xwing_vectors.json`), which
//! pyca/cryptography 50 (Python SDK) reproduces independently.
use crate::error::{Error, Result};
use libcrux_ml_kem::mlkem768;
use sha3::digest::{ExtendableOutput, Update, XofReader};
use sha3::{Digest, Sha3_256, Shake256};
use x25519_dalek::{PublicKey, StaticSecret};
use zeroize::Zeroizing;

/// Encapsulation (public) key: ML-KEM-768 key (1184) || X25519 key (32).
pub const PUBLIC_KEY_LEN: usize = 1216;
/// Ciphertext: ML-KEM-768 ciphertext (1088) || X25519 ephemeral key (32).
pub const CIPHERTEXT_LEN: usize = 1120;
/// Decapsulation key: the 32-byte seed; everything else is derived from it.
pub const SEED_LEN: usize = 32;
const MLKEM_PK_LEN: usize = 1184;
const MLKEM_CT_LEN: usize = 1088;
/// `\./` `/^\`, the combiner's domain label (draft section 5.3).
const LABEL: [u8; 6] = [0x5c, 0x2e, 0x2f, 0x2f, 0x5e, 0x5c];

/// The derived private parts of one seed. Lives only for one operation.
struct Expanded {
    mlkem: mlkem768::MlKem768KeyPair,
    x25519: StaticSecret,
}

/// `expandDecapsulationKey`: SHAKE256(seed) to 96 bytes = d || z || sk_X.
fn expand(seed: &[u8; SEED_LEN]) -> Expanded {
    let mut expanded = Zeroizing::new([0u8; 96]);
    let mut xof = Shake256::default();
    xof.update(seed);
    xof.finalize_xof().read(expanded.as_mut());
    let mut dz = Zeroizing::new([0u8; 64]);
    dz.copy_from_slice(&expanded[..64]);
    let mut sk_x = Zeroizing::new([0u8; 32]);
    sk_x.copy_from_slice(&expanded[64..]);
    Expanded {
        mlkem: mlkem768::generate_key_pair(*dz),
        x25519: StaticSecret::from(*sk_x),
    }
}

fn combine(ss_m: &[u8], ss_x: &[u8], ct_x: &[u8], pk_x: &[u8]) -> Zeroizing<[u8; 32]> {
    let mut hash = Sha3_256::new();
    for part in [ss_m, ss_x, ct_x, pk_x, &LABEL] {
        Digest::update(&mut hash, part);
    }
    Zeroizing::new(hash.finalize().into())
}

/// The 1216-byte public key of `seed` (`GenerateKeyPairDerand`).
pub fn public_key(seed: &[u8; SEED_LEN]) -> [u8; PUBLIC_KEY_LEN] {
    let keys = expand(seed);
    let mut out = [0u8; PUBLIC_KEY_LEN];
    out[..MLKEM_PK_LEN].copy_from_slice(keys.mlkem.public_key().as_slice());
    out[MLKEM_PK_LEN..].copy_from_slice(PublicKey::from(&keys.x25519).as_bytes());
    out
}

/// A fresh random seed (`GenerateKeyPair`).
pub fn generate_seed() -> Zeroizing<[u8; SEED_LEN]> {
    let mut seed = Zeroizing::new([0u8; SEED_LEN]);
    rand::RngCore::fill_bytes(&mut rand::rngs::OsRng, seed.as_mut());
    seed
}

/// `Encapsulate` with fresh randomness: returns (shared secret, ciphertext).
///
/// # Errors
/// `Crypto` for a public key whose ML-KEM half fails the FIPS 203 modulus
/// check or whose X25519 half is a low-order point (non-contributory).
pub fn encapsulate(public: &[u8]) -> Result<(Zeroizing<[u8; 32]>, Vec<u8>)> {
    let mut eseed = Zeroizing::new([0u8; 64]);
    rand::RngCore::fill_bytes(&mut rand::rngs::OsRng, eseed.as_mut());
    encapsulate_derand(public, &eseed)
}

/// `EncapsulateDerand`: eseed[0..32] is the ML-KEM randomness, eseed[32..64]
/// the X25519 ephemeral secret. Only tests and vectors pass a fixed eseed.
///
/// # Errors
/// As [`encapsulate`].
pub fn encapsulate_derand(
    public: &[u8],
    eseed: &[u8; 64],
) -> Result<(Zeroizing<[u8; 32]>, Vec<u8>)> {
    if public.len() != PUBLIC_KEY_LEN {
        return Err(Error::Crypto);
    }
    let pk_m = mlkem768::MlKem768PublicKey::try_from(&public[..MLKEM_PK_LEN])
        .map_err(|_| Error::Crypto)?;
    if !mlkem768::validate_public_key(&pk_m) {
        return Err(Error::Crypto);
    }
    let pk_x: [u8; 32] = public[MLKEM_PK_LEN..]
        .try_into()
        .map_err(|_| Error::Crypto)?;
    let mut ek = Zeroizing::new([0u8; 32]);
    ek.copy_from_slice(&eseed[32..]);
    let ek = StaticSecret::from(*ek);
    let ct_x = PublicKey::from(&ek);
    let ss_x = ek.diffie_hellman(&PublicKey::from(pk_x));
    if !ss_x.was_contributory() {
        return Err(Error::Crypto);
    }
    let mut m_rand = Zeroizing::new([0u8; 32]);
    m_rand.copy_from_slice(&eseed[..32]);
    let (ct_m, ss_m) = mlkem768::encapsulate(&pk_m, *m_rand);
    let ss_m = Zeroizing::new(ss_m);
    let ss = combine(ss_m.as_ref(), ss_x.as_bytes(), ct_x.as_bytes(), &pk_x);
    let mut ct = Vec::with_capacity(CIPHERTEXT_LEN);
    ct.extend_from_slice(ct_m.as_slice());
    ct.extend_from_slice(ct_x.as_bytes());
    Ok((ss, ct))
}

/// `Decapsulate`. ML-KEM decapsulation is implicitly rejecting (a tampered
/// ciphertext yields an unrelated secret), so callers MUST authenticate the
/// result with an AEAD before trusting it.
///
/// # Errors
/// `Crypto` for a ciphertext of the wrong length or a low-order X25519 part.
pub fn decapsulate(seed: &[u8; SEED_LEN], ciphertext: &[u8]) -> Result<Zeroizing<[u8; 32]>> {
    if ciphertext.len() != CIPHERTEXT_LEN {
        return Err(Error::Crypto);
    }
    let keys = expand(seed);
    let ct_m = mlkem768::MlKem768Ciphertext::try_from(&ciphertext[..MLKEM_CT_LEN])
        .map_err(|_| Error::Crypto)?;
    let ct_x: [u8; 32] = ciphertext[MLKEM_CT_LEN..]
        .try_into()
        .map_err(|_| Error::Crypto)?;
    let ss_m = Zeroizing::new(mlkem768::decapsulate(keys.mlkem.private_key(), &ct_m));
    let ss_x = keys.x25519.diffie_hellman(&PublicKey::from(ct_x));
    if !ss_x.was_contributory() {
        return Err(Error::Crypto);
    }
    let pk_x = PublicKey::from(&keys.x25519);
    Ok(combine(
        ss_m.as_ref(),
        ss_x.as_bytes(),
        &ct_x,
        pk_x.as_bytes(),
    ))
}

#[cfg(test)]
#[path = "xwing_tests.rs"]
mod tests;
