//! Hybrid post-quantum sealed envelope shared by OMDM2 (Direct-chat keys) and
//! OMTK2 (rotated Team keys): X-Wing (`crypto::xwing`) to the recipient's
//! account X-Wing key, then AES-256-GCM over the caller's inner JSON. Secret as
//! long as EITHER X25519 or ML-KEM-768 holds (plan post-quantum-hybrid D-1).
//!
//! Wire: `<PREFIX>` + base64url(JSON {"v":2,"kem":"xwing-d11","key_id",
//! "ct","nonce","ciphertext"}), field order fixed. key = HKDF-SHA256(ikm = ss,
//! salt = SHA-256(prefix || ct), info = "openmates-pq-seal-v2"); AAD = prefix
//! || 0x00 || binding, where binding is the caller's canonical recipient
//! binding (kind-specific, never secret). Vectors: `pq_seal_vectors.json`.
use crate::crypto::xwing;
use crate::error::{Error, Result};
use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use hkdf::Hkdf;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

/// KEM identifier written into every v2 envelope; a new KEM gets a new value.
pub const KEM_ID: &str = "xwing-d11";
const INFO: &[u8] = b"openmates-pq-seal-v2";
/// Hard cap for an encoded envelope (X-Wing ciphertext alone is 1494 chars).
pub const MAX_ENVELOPE_LENGTH: usize = 4096;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Outer {
    v: u8,
    kem: String,
    key_id: String,
    ct: String,
    nonce: String,
    ciphertext: String,
}

/// `hex(SHA-256(public key))`: the stable ID of an account X-Wing key.
pub fn key_id(public_key: &[u8]) -> String {
    crate::crypto::hex(&Sha256::digest(public_key))
}

fn aead_key(prefix: &str, ss: &[u8; 32], ct: &[u8]) -> Zeroizing<[u8; 32]> {
    let mut salt = Sha256::new();
    salt.update(prefix.as_bytes());
    salt.update(ct);
    let hk = Hkdf::<Sha256>::new(Some(&salt.finalize()), ss);
    let mut key = Zeroizing::new([0u8; 32]);
    hk.expand(INFO, key.as_mut())
        .expect("32 bytes is a valid HKDF-SHA256 output length");
    key
}

fn aad(prefix: &str, binding: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(prefix.len() + 1 + binding.len());
    out.extend_from_slice(prefix.as_bytes());
    out.push(0);
    out.extend_from_slice(binding);
    out
}

/// Seal `plaintext` to the X-Wing `public_key` with fresh randomness.
///
/// # Errors
/// `Crypto` for an invalid public key or an envelope over the size cap.
pub fn seal(prefix: &str, public_key: &[u8], binding: &[u8], plaintext: &[u8]) -> Result<String> {
    let mut eseed = Zeroizing::new([0u8; 64]);
    let mut nonce = [0u8; 12];
    rand::RngCore::fill_bytes(&mut rand::rngs::OsRng, eseed.as_mut());
    rand::RngCore::fill_bytes(&mut rand::rngs::OsRng, &mut nonce);
    seal_with(prefix, public_key, binding, plaintext, &eseed, &nonce)
}

/// Deterministic core of [`seal`]; only vectors and tests fix eseed and nonce.
///
/// # Errors
/// As [`seal`].
pub fn seal_with(
    prefix: &str,
    public_key: &[u8],
    binding: &[u8],
    plaintext: &[u8],
    eseed: &[u8; 64],
    nonce: &[u8; 12],
) -> Result<String> {
    let (ss, ct) = xwing::encapsulate_derand(public_key, eseed)?;
    let key = aead_key(prefix, &ss, &ct);
    let ciphertext = Aes256Gcm::new_from_slice(key.as_ref())
        .map_err(|_| Error::Crypto)?
        .encrypt(
            Nonce::from_slice(nonce),
            Payload {
                msg: plaintext,
                aad: &aad(prefix, binding),
            },
        )
        .map_err(|_| Error::Crypto)?;
    let outer = serde_json::to_vec(&Outer {
        v: 2,
        kem: KEM_ID.to_owned(),
        key_id: key_id(public_key),
        ct: URL_SAFE_NO_PAD.encode(&ct),
        nonce: URL_SAFE_NO_PAD.encode(nonce),
        ciphertext: URL_SAFE_NO_PAD.encode(ciphertext),
    })?;
    let envelope = format!("{prefix}{}", URL_SAFE_NO_PAD.encode(outer));
    if envelope.len() > MAX_ENVELOPE_LENGTH {
        return Err(Error::Crypto);
    }
    Ok(envelope)
}

/// The recipient key ID named in an envelope, without opening it (lets a
/// client pick the right seed and the server validate the stored copy).
///
/// # Errors
/// `Crypto` for a malformed envelope or a different prefix.
pub fn envelope_key_id(prefix: &str, envelope: &str) -> Result<String> {
    Ok(parse(prefix, envelope)?.key_id)
}

fn parse(prefix: &str, envelope: &str) -> Result<Outer> {
    if envelope.len() > MAX_ENVELOPE_LENGTH {
        return Err(Error::Crypto);
    }
    let encoded = envelope.strip_prefix(prefix).ok_or(Error::Crypto)?;
    let bytes = URL_SAFE_NO_PAD.decode(encoded).map_err(|_| Error::Crypto)?;
    let outer: Outer = serde_json::from_slice(&bytes).map_err(|_| Error::Crypto)?;
    if outer.v != 2 || outer.kem != KEM_ID {
        return Err(Error::Crypto);
    }
    Ok(outer)
}

/// Open an envelope with the recipient's X-Wing seed. The plaintext is
/// returned only when the AEAD authenticates it under this exact binding.
///
/// # Errors
/// `Crypto` for a malformed envelope, another recipient key, a changed
/// binding or any tampering.
pub fn open(
    prefix: &str,
    seed: &[u8; xwing::SEED_LEN],
    binding: &[u8],
    envelope: &str,
) -> Result<Zeroizing<Vec<u8>>> {
    let outer = parse(prefix, envelope)?;
    if outer.key_id != key_id(&xwing::public_key(seed)) {
        return Err(Error::Crypto);
    }
    let ct = URL_SAFE_NO_PAD
        .decode(&outer.ct)
        .map_err(|_| Error::Crypto)?;
    let nonce = URL_SAFE_NO_PAD
        .decode(&outer.nonce)
        .map_err(|_| Error::Crypto)?;
    if nonce.len() != 12 {
        return Err(Error::Crypto);
    }
    let ciphertext = URL_SAFE_NO_PAD
        .decode(&outer.ciphertext)
        .map_err(|_| Error::Crypto)?;
    let ss = xwing::decapsulate(seed, &ct)?;
    let key = aead_key(prefix, &ss, &ct);
    let plain = Aes256Gcm::new_from_slice(key.as_ref())
        .map_err(|_| Error::Crypto)?
        .decrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: &ciphertext,
                aad: &aad(prefix, binding),
            },
        )
        .map_err(|_| Error::Crypto)?;
    Ok(Zeroizing::new(plain))
}

#[cfg(test)]
#[path = "pq_seal_tests.rs"]
mod tests;
